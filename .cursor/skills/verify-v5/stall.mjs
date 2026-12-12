// In-harness event-loop stall sampler and the one-shot freeze-overlap rerun.
//
// The sampler ticks every STALL_TICK_MS. A gap between ticks longer than the threshold
// (default 250 ms, configurable) is a stall. Every such gap is written, including pauses
// under 20 s. A stall of 20 s or more is a freeze: a failing page load, watchdog, goto
// timeout, or budget breach whose time window overlaps that freeze is rerun once.
// The rerun's result is the verdict. A second failure is a FAIL. A row with no
// overlapping freeze of 20 s or more is left as it is.
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { evaluateCrawlRow } from "./checks.mjs";
import { safeJson } from "./evidence.mjs";

export const STALL_TICK_MS = 100;
export const STALL_THRESHOLD_MS = 250;
/** A logged stall at least this long can excuse one rerun of an overlapping failed row. */
export const FREEZE_RERUN_MS = 20_000;
export const STALL_LOG_NAME = "stalls.jsonl";
export const FREEZE_RERUN_LOG_NAME = "freeze-reruns.jsonl";

/** `--stall-threshold-ms`. A bad value is refused. It does not change the 100 ms tick. */
export function parseStallThresholdMs(raw, fallback = STALL_THRESHOLD_MS) {
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`--stall-threshold-ms must be a finite number > 0 (got ${raw})`);
  return n;
}

/**
 * Tick every 100 ms and append each gap over `thresholdMs` to the stall log.
 * `now` defaults to Date.now. Tests inject a clock and call `tick` (the same step the
 * interval runs) so a 300 ms pause is logged without waiting out a 20 s freeze.
 * The timer is unref'd so it cannot hold the process open after `stop`.
 */
export function startStallSampler({ logPath, tickMs = STALL_TICK_MS, thresholdMs = STALL_THRESHOLD_MS, now = Date.now } = {}) {
  if (logPath) mkdirSync(path.dirname(logPath), { recursive: true });
  let last = now();
  const stalls = [];
  const tick = () => {
    const t = now();
    const gap = t - last;
    const start = last;
    last = t;
    if (!(gap > thresholdMs)) return null;
    const stall = {
      start: new Date(start).toISOString(),
      end: new Date(t).toISOString(),
      durationMs: gap,
    };
    stalls.push(stall);
    if (logPath) appendFileSync(logPath, `${JSON.stringify(stall)}\n`);
    return stall;
  };
  const timer = setInterval(tick, tickMs);
  if (typeof timer.unref === "function") timer.unref();
  return {
    tick,
    tickMs,
    thresholdMs,
    stalls,
    logPath,
    stop() {
      clearInterval(timer);
    },
  };
}

function stallDurationMs(stall) {
  if (Number.isFinite(stall?.durationMs)) return stall.durationMs;
  const start = Date.parse(stall?.start);
  const end = Date.parse(stall?.end);
  if (Number.isFinite(start) && Number.isFinite(end)) return end - start;
  return NaN;
}

/** [startMs, endMs] of a check row. Null when the row has no start or no duration. */
export function rowWindow(row) {
  const startRaw = row?.navStartedAt ?? row?.startedAt ?? null;
  if (startRaw == null) return null;
  const startMs = typeof startRaw === "number" ? startRaw : Date.parse(startRaw);
  if (!Number.isFinite(startMs)) return null;
  // A later step (drill discovery, plan links) can extend the window without changing judged-loaded.
  if (row.windowEndAt != null) {
    const endMs = typeof row.windowEndAt === "number" ? row.windowEndAt : Date.parse(row.windowEndAt);
    if (Number.isFinite(endMs)) return { startMs, endMs };
  }
  const dur = [row.judgedLoadedMs, row.idleMs, row.elapsedMs].find((n) => Number.isFinite(n));
  if (!Number.isFinite(dur) || dur < 0) return null;
  return { startMs, endMs: startMs + dur };
}

/** Longest logged stall of at least `minMs` whose closed window overlaps the row. */
export function overlappingFreeze(row, stalls, minMs = FREEZE_RERUN_MS) {
  const window = rowWindow(row);
  if (!window) return null;
  let best = null;
  let bestDur = -1;
  for (const stall of stalls ?? []) {
    const durationMs = stallDurationMs(stall);
    if (!(durationMs >= minMs)) continue;
    const start = Date.parse(stall.start);
    const end = Date.parse(stall.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    if (window.startMs <= end && start <= window.endMs && durationMs > bestDur) {
      best = { start: stall.start, end: stall.end, durationMs };
      bestDur = durationMs;
    }
  }
  return best;
}

export function checkRowKind(row, budgetMs) {
  const error = String(row?.error ?? "");
  if (row?.watchdog || /watchdog step/.test(error)) return "watchdog";
  if (row?.gotoTimeout || (/timeout/i.test(error) && /goto|load threw/i.test(error))) return "goto timeout";
  const judged = Number.isFinite(row?.judgedLoadedMs) ? row.judgedLoadedMs : row?.idleMs;
  if (Number.isFinite(judged) && Number.isFinite(budgetMs) && judged > budgetMs) return "budget breach";
  return "page load";
}

function whereOf(row) {
  return `${row.role}@${row.width} ${row.path}`;
}

function detailOf(row, failures) {
  if (failures.length) {
    const where = whereOf(row);
    const prefix = `${where}: `;
    return failures.map((d) => (d.startsWith(prefix) ? d.slice(prefix.length) : d)).join("; ");
  }
  const judged = Number.isFinite(row.judgedLoadedMs) ? row.judgedLoadedMs : row.idleMs;
  return Number.isFinite(judged) ? `judged-loaded ${Math.round(judged)} ms` : "ok";
}

/** Both attempts, then the verdict line. The last attempt is the result that counts. */
export function formatFreezeReport(row) {
  const where = whereOf(row);
  const attempts = row.attempts ?? [];
  const lines = attempts.map((attempt) => {
    const stall = attempt.stall
      ? ` overlap stall ${attempt.stall.start} → ${attempt.stall.end} (${attempt.stall.durationMs} ms)`
      : "";
    return `attempt ${attempt.n} ${attempt.ok ? "PASS" : "FAIL"} ${where}${stall}: ${attempt.detail}`;
  });
  const verdictOk = attempts.length ? attempts[attempts.length - 1].ok : false;
  lines.push(`${verdictOk ? "PASS" : "FAIL"} ${where}`);
  return lines;
}

/**
 * One failing check row. When its window overlaps a logged stall of at least 20 s,
 * `rerun` is called once and that result counts. Otherwise the row is returned unchanged
 * and `rerun` is not called. A passing row is not rerun.
 */
export async function settleCheckRow(row, { stalls = [], budgetMs, phoneChecks = false, judge, rerun, evidenceDir, secrets = [] } = {}) {
  const stall = overlappingFreeze(row, stalls);
  if (!stall) return { reran: false, row };
  const decide = judge ?? ((candidate) => evaluateCrawlRow(candidate, { budgetMs, phoneChecks }));
  const firstFailures = decide(row);
  if (!firstFailures.length) return { reran: false, row };
  if (typeof rerun !== "function") return { reran: false, row };
  let second;
  try {
    second = await rerun();
  } catch (error) {
    second = {
      ...row,
      loadFailed: true,
      status: 0,
      idleMs: undefined,
      judgedLoadedMs: undefined,
      error: `load threw: ${String(error?.message ?? error).split("\n")[0]}`,
      text: "",
    };
  }
  const secondFailures = decide(second);
  const attempts = [
    {
      n: 1,
      ok: false,
      detail: detailOf(row, firstFailures),
      stall: { start: stall.start, end: stall.end, durationMs: stall.durationMs },
    },
    { n: 2, ok: secondFailures.length === 0, detail: detailOf(second, secondFailures) },
  ];
  const settled = { ...second, attempts };
  const record = {
    role: row.role ?? null,
    width: row.width ?? null,
    path: row.path ?? null,
    kind: checkRowKind(row, budgetMs),
    verdict: attempts[1].ok ? "PASS" : "FAIL",
    attempts,
  };
  if (evidenceDir) {
    mkdirSync(evidenceDir, { recursive: true });
    appendFileSync(path.join(evidenceDir, FREEZE_RERUN_LOG_NAME), `${safeJson(record, secrets, 0)}\n`);
  }
  return { reran: true, row: settled, record };
}
