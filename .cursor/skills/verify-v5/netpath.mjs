// Network-path timing for over-budget crawl rows, and the one network-path rerun.
//
// A row over the page budget records where the time went before the server saw the request:
// Navigation Timing (domainLookup, connect, secureConnectionStart, requestStart, responseStart) and the
// Railway edge-log entry for the same document request (arrival offset from navigation start, and the
// edge duration). Railway HTTP log timestamps mark when a request ENDS, so edge arrival is
// timestamp - totalDuration. Nothing here changes the budget (1,500 ms per page) or any pass rule except
// the rerun below.
//
// Network-path rerun. A budget-breach row qualifies for exactly ONE automatic rerun when ALL hold:
//   1. the edge duration is known and under 300 ms;
//   2. the pre-edge time is at least 500 ms (navigation start -> edge arrival; DNS + connect (TLS is inside
//      connect) from Navigation Timing when the edge arrival cannot be computed);
//   3. the time after the response is within the budget;
//   4. the row has no long task (a PerformanceObserver "longtask" entry, 50 ms or more) and the long-task
//      read succeeded;
//   5. the budget breach is the row's only failure, and the freeze rerun (stall.mjs) did not already rerun it.
// The rerun's result counts and a second failure is a FAIL. A slow edge, a slow client render, a long task,
// or missing data never qualifies; the reason is logged. Unknown is never a guess: a missing edge entry
// is null plus a reason, and a row with an unknown edge duration does not qualify.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { checkRowKind } from "./stall.mjs";
import { safeJson } from "./evidence.mjs";

export const EDGE_RERUN_MAX_MS = 300;
export const PRE_EDGE_RERUN_MIN_MS = 500;
export const NETWORK_RERUN_LOG_NAME = "network-reruns.jsonl";
export const DEFAULT_EDGE_LOG_WAIT_MS = 20_000;
/** Box and Railway clocks are not the same clock. An edge entry may start this far before the load did (r2 measured about 7 ms). */
export const EDGE_CLOCK_SLACK_MS = 500;
/** Chromium reports long tasks of 50 ms or more. */
export const LONG_TASK_MS = 50;

/** Installed on every crawl context so the observer is live before the first script of each document. */
export const LONG_TASK_INIT_SCRIPT = [
  "(() => {",
  "  try {",
  "    window.__pvLongTasks = [];",
  "    new PerformanceObserver((list) => {",
  "      for (const e of list.getEntries()) window.__pvLongTasks.push({ startTime: e.startTime, duration: e.duration });",
  "    }).observe({ type: 'longtask', buffered: true });",
  "    window.__pvLongTasksOk = true;",
  "  } catch (e) {",
  "    window.__pvLongTasksOk = false;",
  "  }",
  // Second, independent witness: a timer heartbeat. Chromium drops PerformanceObserver longtask (and
  // long-animation-frame) entries under CPU contention, so a blocked main thread can leave the observer
  // empty. A heartbeat gap of 50 ms or more is a blocked main thread. Timer callbacks are macrotasks, so
  // the heartbeat itself never spins the event loop.
  "  try {",
  "    window.__pvBeatGaps = [];",
  "    window.__pvBeats = 0;",
  "    let last = performance.now();",
  "    const beat = () => {",
  "      const now = performance.now();",
  "      const gap = now - last;",
  "      last = now;",
  "      window.__pvBeats += 1;",
  "      if (gap >= 50) window.__pvBeatGaps.push({ startTime: now - gap, duration: gap });",
  "      setTimeout(beat, 0);",
  "    };",
  "    setTimeout(beat, 0);",
  "    window.__pvBeatOk = true;",
  "  } catch (e) {",
  "    window.__pvBeatOk = false;",
  "  }",
  "})();",
].join("\n");

export function readLongTasksInPage() {
  if (window.__pvLongTasksOk !== true || !Array.isArray(window.__pvLongTasks)) return { reason: "long-task observer unavailable" };
  // The heartbeat must be running and must have ticked, or "no long task" is not confirmed: unknown, no rerun.
  if (window.__pvBeatOk !== true || !Array.isArray(window.__pvBeatGaps)) return { reason: "long-task heartbeat unavailable" };
  if (!(window.__pvBeats >= 2)) return { reason: "long-task heartbeat not confirmed active" };
  const pick = (t) => ({ startTime: t.startTime, duration: t.duration });
  return { tasks: window.__pvLongTasks.map(pick), beats: window.__pvBeatGaps.map(pick), beatsSeen: window.__pvBeats };
}

/**
 * Long tasks from the PerformanceObserver plus blocked-main-thread gaps from the heartbeat. A task both saw is
 * counted once: entries overlap when their [startTime, startTime + duration] ranges overlap. Returns null when
 * the read failed or the heartbeat did not report (an unconfirmed "no long task" is unknown, never zero).
 */
export function normalizeLongTasks(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.tasks)) return null;
  if (!Array.isArray(raw.beats)) return null;
  const clean = (list) => list.map((t) => ({ start: Number(t?.startTime), duration: Number(t?.duration) })).filter((t) => Number.isFinite(t.duration) && t.duration >= 0);
  const observed = clean(raw.tasks);
  const merged = observed.slice();
  for (const beat of clean(raw.beats)) {
    const dup = Number.isFinite(beat.start) && observed.some((o) => Number.isFinite(o.start) && beat.start < o.start + o.duration && o.start < beat.start + beat.duration);
    if (!dup) merged.push(beat);
  }
  const durations = merged.map((t) => t.duration);
  return {
    count: durations.length,
    totalMs: Math.round(durations.reduce((a, b) => a + b, 0)),
    maxMs: durations.length ? Math.round(Math.max(...durations)) : 0,
  };
}

/** { longTasks } or { longTasks: null, longTasksReason }. Never throws. */
export async function readBrowserLongTasks(page) {
  try {
    const raw = await page.evaluate(readLongTasksInPage);
    const longTasks = normalizeLongTasks(raw);
    if (longTasks) return { longTasks };
    return { longTasks: null, longTasksReason: String(raw?.reason ?? "long-task read returned nothing").slice(0, 120) };
  } catch (error) {
    return { longTasks: null, longTasksReason: String(error?.message ?? error).split("\n")[0].slice(0, 120) };
  }
}

/** Railway getLogs http output: a JSON array, an object with an "http" array, or one JSON object per line. */
export function parseEdgeLog(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return [];
  let list = null;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) list = parsed;
    else if (parsed && Array.isArray(parsed.http)) list = parsed.http;
    else if (parsed && typeof parsed === "object") list = [parsed];
  } catch {
    list = [];
    for (const line of raw.split("\n")) {
      const t = line.trim();
      if (!t) continue;
      try {
        list.push(JSON.parse(t));
      } catch {
        /* a torn last line from a feeder that is still writing */
      }
    }
  }
  const out = [];
  for (const e of list ?? []) {
    const endMs = Date.parse(e?.timestamp);
    const durationMs = Number(e?.totalDuration);
    if (!Number.isFinite(endMs) || !Number.isFinite(durationMs) || typeof e?.path !== "string") continue;
    out.push({ endMs, durationMs, method: String(e.method ?? "GET").toUpperCase(), path: e.path, httpStatus: e.httpStatus ?? null, key: e.timestamp + "|" + e.path + "|" + durationMs });
  }
  return out;
}

export function readEdgeLogFile(file) {
  if (!file) return { entries: [], reason: "no edge log configured (--edge-log)" };
  try {
    return { entries: parseEdgeLog(readFileSync(file, "utf8")), reason: null };
  } catch (error) {
    return { entries: [], reason: "edge log unreadable: " + String(error?.code ?? error?.message ?? error).slice(0, 80) };
  }
}

/** --edge-log-wait-ms. A bad value is refused. 0 means look once. */
export function parseEdgeLogWaitMs(raw, fallback = DEFAULT_EDGE_LOG_WAIT_MS) {
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error("--edge-log-wait-ms must be a finite number >= 0 (got " + raw + ")");
  return n;
}

function pathnameOf(p) {
  try {
    return new URL(p, "http://x").pathname;
  } catch {
    return String(p ?? "").split("?")[0];
  }
}

/**
 * The Railway entry for this row's document request, matched by method, path (no query) and time.
 * Candidates end inside [navStart - slack, navStart + judged + slack]. The one whose arrival is closest to
 * where the browser says the request left (requestStart) wins; without requestStart, the earliest arrival. The
 * request must arrive no earlier than the slack before navigation start, and an entry already matched to an
 * earlier load (the claimed set) is never matched twice, so a rerun cannot borrow the first attempt's entry.
 * Result is { edgeDurationMs, edgeArrivalMs, edgeReason: null } or nulls plus a reason.
 */
export function matchEdgeEntry(row, entries, { slackMs = EDGE_CLOCK_SLACK_MS, claimed = null } = {}) {
  const none = (edgeReason) => ({ edgeDurationMs: null, edgeArrivalMs: null, edgeReason });
  const navStart = Date.parse(row?.navStartedAt);
  if (!Number.isFinite(navStart)) return none("row has no navigation start time");
  const judged = [row.judgedLoadedMs, row.idleMs].find((n) => Number.isFinite(n));
  if (!Number.isFinite(judged)) return none("row has no judged-loaded time");
  const wanted = new Set([pathnameOf(row.path)]);
  if (typeof row.final === "string" && row.final) wanted.add(pathnameOf(row.final));
  const requestStart = row?.navTiming?.networkPath?.requestStart;
  const candidates = entries.filter(
    (e) =>
      e.method === "GET" && wanted.has(pathnameOf(e.path)) && !claimed?.has(e.key) &&
      e.endMs - e.durationMs >= navStart - slackMs && e.endMs <= navStart + judged + slackMs,
  );
  if (!candidates.length) return none("no Railway HTTP log entry for GET " + pathnameOf(row.path) + " in the load window");
  const arrival = (e) => e.endMs - e.durationMs - navStart;
  if (Number.isFinite(requestStart)) candidates.sort((a, b) => Math.abs(arrival(a) - requestStart) - Math.abs(arrival(b) - requestStart));
  else candidates.sort((a, b) => arrival(a) - arrival(b));
  const best = candidates[0];
  claimed?.add(best.key);
  return { edgeDurationMs: Math.round(best.durationMs), edgeArrivalMs: Math.round(arrival(best)), edgeReason: null };
}

export function isOverBudget(row, budgetMs) {
  const judged = Number.isFinite(row?.judgedLoadedMs) ? row.judgedLoadedMs : row?.idleMs;
  return Number.isFinite(judged) && Number.isFinite(budgetMs) && judged > budgetMs;
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Fill edgeDurationMs / edgeArrivalMs / edgeReason on an over-budget row. Railway logs land a few seconds
 * after the request, so a missing entry is retried until waitMs. On-budget rows are returned as they are.
 */
export async function attachEdge(row, { budgetMs, edgeLogPath = null, waitMs = DEFAULT_EDGE_LOG_WAIT_MS, sleep = defaultSleep, now = Date.now, claimed = null } = {}) {
  if (!isOverBudget(row, budgetMs)) return row;
  if (Number.isFinite(row.edgeDurationMs)) return row;
  if (!edgeLogPath) return { ...row, edgeDurationMs: null, edgeArrivalMs: null, edgeReason: "no edge log configured (--edge-log)" };
  const deadline = now() + Math.max(0, waitMs);
  let result;
  for (;;) {
    const log = readEdgeLogFile(edgeLogPath);
    result = log.reason ? { edgeDurationMs: null, edgeArrivalMs: null, edgeReason: log.reason } : matchEdgeEntry(row, log.entries, { claimed });
    if (Number.isFinite(result.edgeDurationMs) || now() >= deadline) break;
    await sleep(1000);
  }
  return { ...row, ...result };
}

function finite(n) {
  return Number.isFinite(n) ? n : null;
}

/** Pre-edge time and what it was measured from, or null ms when neither basis is available. */
export function preEdgeTime(row) {
  if (Number.isFinite(row?.edgeArrivalMs)) return { ms: row.edgeArrivalMs, basis: "navigation start to edge arrival" };
  const np = row?.navTiming?.networkPath;
  if (np) {
    const dns = finite(np.domainLookupEnd) != null && finite(np.domainLookupStart) != null ? np.domainLookupEnd - np.domainLookupStart : null;
    const connect = finite(np.connectEnd) != null && finite(np.connectStart) != null ? np.connectEnd - np.connectStart : null;
    if (dns != null && connect != null) return { ms: dns + connect, basis: "domainLookup + connect (TLS is inside connect)" };
  }
  return { ms: null, basis: "unavailable" };
}

/** Time after the document response, from the harness clock and, when read, the browser's own load event. */
export function afterResponseTime(row) {
  const judged = Number.isFinite(row?.judgedLoadedMs) ? row.judgedLoadedMs : row?.idleMs;
  const harness = Number.isFinite(judged) && Number.isFinite(row?.responseReceivedMs) ? judged - row.responseReceivedMs : null;
  const browser = Number.isFinite(row?.navTiming?.clientWorkMs) ? row.navTiming.clientWorkMs : null;
  if (harness == null) return null;
  return browser == null ? harness : Math.max(harness, browser);
}

const BUDGET_FAILURE = /\d+(?:\.\d+)? ms > \d+(?:\.\d+)? ms budget/;

/**
 * Does this failing row get its one network-path rerun? Pure. failures are the judge's failure strings for the row.
 * Returns { qualifies, reason, ...numbers }. reason is the first rule that said no.
 */
export function networkRerunDecision(row, { budgetMs, failures = [] } = {}) {
  const pre = preEdgeTime(row);
  const base = {
    qualifies: false,
    reason: "",
    edgeDurationMs: finite(row?.edgeDurationMs),
    edgeArrivalMs: finite(row?.edgeArrivalMs),
    preEdgeMs: pre.ms,
    preEdgeBasis: pre.basis,
    afterResponseMs: afterResponseTime(row),
    longTasks: row?.longTasks ?? null,
  };
  const no = (reason) => ({ ...base, reason });
  if (Array.isArray(row?.attempts) && row.attempts.length) return no("already rerun once");
  if (checkRowKind(row, budgetMs) !== "budget breach") return no("not a plain budget breach");
  if (!failures.length || !failures.every((f) => BUDGET_FAILURE.test(f))) return no("the row fails for a reason other than the page budget");
  if (!row.longTasks || typeof row.longTasks !== "object") return no("long-task data unavailable (" + (row?.longTasksReason ?? "not read") + ")");
  if (row.longTasks.count > 0) return no("long task on the page (" + row.longTasks.count + " task(s), max " + row.longTasks.maxMs + " ms)");
  if (base.edgeDurationMs == null) return no("edge duration unknown (" + (row?.edgeReason ?? "no edge entry") + ")");
  if (!(base.edgeDurationMs < EDGE_RERUN_MAX_MS)) return no("slow edge (" + base.edgeDurationMs + " ms, must be under " + EDGE_RERUN_MAX_MS + " ms)");
  if (base.preEdgeMs == null) return no("pre-edge time unavailable");
  if (!(base.preEdgeMs >= PRE_EDGE_RERUN_MIN_MS)) return no("pre-edge time " + base.preEdgeMs + " ms is under " + PRE_EDGE_RERUN_MIN_MS + " ms");
  if (base.afterResponseMs == null) return no("time after the response unavailable");
  if (!(base.afterResponseMs <= budgetMs)) return no("slow client render (" + Math.round(base.afterResponseMs) + " ms after the response, budget " + budgetMs + " ms)");
  return { ...base, qualifies: true, reason: "fast edge, slow path before it, render within budget" };
}

function whereOf(row) {
  return row.role + "@" + row.width + " " + row.path;
}

function detailOf(row, failures, where) {
  if (failures.length) {
    const prefix = where + ": ";
    return failures.map((d) => (d.startsWith(prefix) ? d.slice(prefix.length) : d)).join("; ");
  }
  const judged = Number.isFinite(row.judgedLoadedMs) ? row.judgedLoadedMs : row.idleMs;
  return Number.isFinite(judged) ? "judged-loaded " + Math.round(judged) + " ms" : "ok";
}

function networkNumbers(d) {
  return {
    edgeDurationMs: d.edgeDurationMs,
    edgeArrivalMs: d.edgeArrivalMs,
    preEdgeMs: d.preEdgeMs,
    preEdgeBasis: d.preEdgeBasis,
    afterResponseMs: d.afterResponseMs == null ? null : Math.round(d.afterResponseMs),
    longTasks: d.longTasks,
  };
}

/**
 * One failing check row. If it qualifies, rerun is called once and that result counts (both attempts are
 * logged). Otherwise the row comes back unchanged with the decision (and its reason). A passing row is not
 * rerun. enrich fills the edge fields on the second attempt when it is over budget too.
 */
export async function settleNetworkRow(row, { budgetMs, judge, rerun, enrich, evidenceDir, secrets = [] } = {}) {
  const firstFailures = judge(row);
  if (!firstFailures.length) return { reran: false, row, decision: null };
  const decision = networkRerunDecision(row, { budgetMs, failures: firstFailures });
  if (!decision.qualifies || typeof rerun !== "function") return { reran: false, row, decision };
  const where = whereOf(row);
  let second;
  try {
    second = await rerun();
    if (enrich) second = await enrich(second);
  } catch (error) {
    second = {
      ...row,
      loadFailed: true,
      status: 0,
      idleMs: undefined,
      judgedLoadedMs: undefined,
      error: "load threw: " + String(error?.message ?? error).split("\n")[0],
      text: "",
    };
  }
  const secondFailures = judge(second);
  const secondDecision = networkRerunDecision({ ...second, attempts: undefined }, { budgetMs, failures: secondFailures });
  const attempts = [
    { n: 1, ok: false, detail: detailOf(row, firstFailures, where), network: networkNumbers(decision), rule: decision.reason },
    { n: 2, ok: secondFailures.length === 0, detail: detailOf(second, secondFailures, where), network: networkNumbers(secondDecision) },
  ];
  const settled = { ...second, attempts, rerunKind: "network-path" };
  const record = {
    role: row.role ?? null,
    width: row.width ?? null,
    path: row.path ?? null,
    kind: "network-path",
    verdict: attempts[1].ok ? "PASS" : "FAIL",
    attempts,
  };
  if (evidenceDir) {
    mkdirSync(evidenceDir, { recursive: true });
    appendFileSync(path.join(evidenceDir, NETWORK_RERUN_LOG_NAME), safeJson(record, secrets, 0) + "\n");
  }
  return { reran: true, row: settled, record, decision };
}

function netText(n) {
  const edge = n.edgeDurationMs == null ? "edge n/a" : "edge " + n.edgeDurationMs + " ms";
  const pre = n.preEdgeMs == null ? "pre-edge n/a" : "pre-edge " + Math.round(n.preEdgeMs) + " ms (" + n.preEdgeBasis + ")";
  const after = n.afterResponseMs == null ? "after-response n/a" : "after-response " + n.afterResponseMs + " ms";
  const lt = n.longTasks ? "long tasks " + n.longTasks.count : "long tasks n/a";
  return edge + ", " + pre + ", " + after + ", " + lt;
}

/** Both attempts, then the verdict line. The last attempt is the result that counts. */
export function formatNetworkReport(row) {
  const where = whereOf(row);
  const attempts = row.attempts ?? [];
  const lines = attempts.map(
    (a) => "attempt " + a.n + " " + (a.ok ? "PASS" : "FAIL") + " " + where + " [network-path " + netText(a.network ?? {}) + (a.rule ? "; " + a.rule : "") + "]: " + a.detail,
  );
  const ok = attempts.length ? attempts[attempts.length - 1].ok : false;
  lines.push((ok ? "PASS " : "FAIL ") + where);
  return lines;
}

/** Why an over-budget row that failed did not get the rerun. One line for the log. */
export function formatNoRerun(row, decision) {
  return "no network-path rerun " + whereOf(row) + ": " + decision.reason;
}
