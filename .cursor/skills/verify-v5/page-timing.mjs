// Per-page clock for the nav crawl. The 1,500 ms budget stays on judged-loaded time (goto → network
// idle), the same instant idleMs has always measured. response-received is diagnostic: it is when
// the main document response arrived, so a stall after a fast response is visible as client/harness
// time. Over-budget rows also print Navigation Timing and the slowest resource entries. Nothing
// here changes a pass rule.

export const DEFAULT_PAGE_DEADLINE_MS = 30_000;
export const CRAWL_PROGRESS_EVERY = 1;

/** `--page-deadline-ms`. A bad value is refused. It does not read or change the page budget. */
export function parsePageDeadlineMs(raw, fallback = DEFAULT_PAGE_DEADLINE_MS) {
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`--page-deadline-ms must be a finite number > 0 (got ${raw})`);
  return n;
}

export function parseProgressEvery(raw, fallback = CRAWL_PROGRESS_EVERY) {
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--crawl-progress-every must be an integer ≥ 1 (got ${raw})`);
  return n;
}

export function createNavTiming() {
  return {
    navStartedAt: null,
    responseAt: null,
    step: null,
    stepStartedAt: null,
    steps: [],
    pending: new Map(),
    slowestFinished: null,
  };
}

/** Listen for the main document response and in-flight requests. Call the return to detach. */
export function bindNavTiming(page, timing) {
  const onRequest = (req) => {
    timing.pending.set(req, Date.now());
  };
  const finish = (req) => {
    const started = timing.pending.get(req);
    timing.pending.delete(req);
    if (started == null) return;
    const elapsedMs = Date.now() - started;
    let method = "GET";
    let url = "";
    try {
      method = req.method();
      url = req.url();
    } catch {
      url = "(request)";
    }
    if (!timing.slowestFinished || elapsedMs > timing.slowestFinished.elapsedMs) {
      timing.slowestFinished = { method, url, elapsedMs };
    }
  };
  const onResponse = (res) => {
    if (timing.responseAt != null) return;
    try {
      const req = res.request();
      if (req.resourceType() === "document" && res.frame() === page.mainFrame()) timing.responseAt = Date.now();
    } catch {
      /* a detached response is not the document clock */
    }
  };
  page.on("request", onRequest);
  page.on("requestfinished", finish);
  page.on("requestfailed", finish);
  page.on("response", onResponse);
  return () => {
    page.off("request", onRequest);
    page.off("requestfinished", finish);
    page.off("requestfailed", finish);
    page.off("response", onResponse);
  };
}

function requestLabel(req, now) {
  const elapsedMs = now - req.started;
  return { method: req.method, url: req.url, elapsedMs };
}

/** Clock reading. `now` is the moment the harness is judging or the watchdog fired. */
export function snapshotTiming(timing, now = Date.now()) {
  const start = timing.navStartedAt ?? now;
  const responseReceivedMs = timing.responseAt == null ? null : Math.max(0, timing.responseAt - start);
  let slowestPending = null;
  for (const [req, started] of timing.pending) {
    let method = "GET";
    let url = "(request)";
    try {
      method = req.method();
      url = req.url();
    } catch {
      /* request went away mid-read */
    }
    const item = requestLabel({ method, url, started }, now);
    if (!slowestPending || item.elapsedMs > slowestPending.elapsedMs) slowestPending = item;
  }
  let pendingWait = timing.step
    ? { name: timing.step, elapsedMs: Math.max(0, now - (timing.stepStartedAt ?? now)) }
    : null;
  for (const step of timing.steps ?? []) {
    if (!pendingWait || step.elapsedMs > pendingWait.elapsedMs) pendingWait = step;
  }
  return {
    responseReceivedMs,
    pendingWait,
    slowestPending,
    slowestRequest: slowestPending ?? timing.slowestFinished ?? null,
  };
}

/**
 * Whole milliseconds on `performance.now()` from `armedAt`, taken in the same turn
 * the deadline timer is armed. Ceil keeps a sub-millisecond early wake from reading
 * as deadline-1. A shorter timer still records that shorter time.
 */
export function deadlineElapsedMs(armedAt) {
  return Math.max(0, Math.ceil(performance.now() - armedAt));
}

/**
 * Race `fn` against a hard timer. The timer does not use Playwright, so a frozen browser cannot
 * hold it. A late rejection from `fn` is swallowed once the timer has won. When the timer wins,
 * `elapsedMs` is `deadlineElapsedMs` from the instant the timer was armed.
 */
export function withPageDeadline(fn, deadlineMs) {
  return new Promise((resolve) => {
    let done = false;
    const armedAt = performance.now();
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve({ watchdog: true, elapsedMs: deadlineElapsedMs(armedAt) });
    }, deadlineMs);
    Promise.resolve()
      .then(fn)
      .then(
        (value) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve({ watchdog: false, value });
        },
        (error) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve({ watchdog: false, error });
        },
      );
  });
}

function ms(n) {
  return Number.isFinite(n) ? `${Math.round(n)} ms` : "none";
}

/**
 * Edge/server duration printed next to an over-budget row. An injected source may set
 * `edgeDurationMs` (or `edgeDuration`). Missing or not a finite number is `edge: n/a`.
 * The response-received vs client/harness split is unchanged.
 */
export function edgeDurationClause(row) {
  const raw = row?.edgeDurationMs ?? row?.edgeDuration;
  const reason = typeof row?.edgeReason === "string" && row.edgeReason.trim() ? " (" + sanitizeReason(row.edgeReason) + ")" : "";
  if (raw == null || raw === "") return "edge: n/a" + reason;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n < 0) return "edge: n/a" + reason;
  const arrival = Number.isFinite(row?.edgeArrivalMs) ? ", arrived " + Math.round(row.edgeArrivalMs) + " ms after navigation start" : "";
  return "edge: " + Math.round(n) + " ms" + arrival;
}

const NAV_FIELDS = ["responseStart", "responseEnd", "domContentLoadedEventEnd", "loadEventEnd"];
// Network-path fields, ms from navigation start. A browser that omits one gives null, never a guess.
const NETWORK_PATH_FIELDS = ["domainLookupStart", "domainLookupEnd", "connectStart", "connectEnd", "secureConnectionStart", "requestStart", "responseStart"];

export function normalizeNetworkPath(raw) {
  // Raw Navigation Timing is flat; an already-normalized navTiming carries the same fields under networkPath.
  const src = raw && typeof raw === "object" && raw.networkPath && typeof raw.networkPath === "object" ? raw.networkPath : raw;
  const out = {};
  for (const key of NETWORK_PATH_FIELDS) {
    const n = src && typeof src === "object" && src[key] != null ? Number(src[key]) : NaN;
    out[key] = Number.isFinite(n) ? n : null;
  }
  return out;
}

function sanitizeReason(reason) {
  const text = String(reason ?? "").replace(/[()]/g, " ").replace(/\s+/g, " ").trim().slice(0, 180);
  return text || "timing entries unavailable";
}

/** Top 5 resource entries by duration. Incomplete entries are dropped. */
export function slowestResources(list) {
  if (!Array.isArray(list)) return [];
  const clean = [];
  for (const r of list) {
    if (!r || typeof r.name !== "string" || !r.name.trim()) continue;
    const duration = Number(r.duration);
    const startTime = Number(r.startTime);
    const transferSize = Number(r.transferSize);
    if (!Number.isFinite(duration) || !Number.isFinite(startTime) || !Number.isFinite(transferSize)) continue;
    const initiator = String(r.initiatorType ?? "none").replace(/\s+/g, " ").trim() || "none";
    clean.push({
      name: r.name.replace(/\s+/g, " ").trim(),
      initiatorType: initiator,
      startTime,
      duration,
      transferSize,
    });
  }
  clean.sort((a, b) => b.duration - a.duration || a.startTime - b.startTime || a.name.localeCompare(b.name));
  return clean.slice(0, 5);
}

/**
 * Navigation Timing numbers for one load. Derived body transfer and client work come from the
 * four timestamps (responseEnd − responseStart, loadEventEnd − responseEnd), not from any
 * precomputed fields on the object. Returns null when any of the four is missing.
 */
export function normalizeNavTiming(raw) {
  if (!raw || typeof raw !== "object") return null;
  const nums = {};
  for (const key of NAV_FIELDS) {
    const n = Number(raw[key]);
    if (!Number.isFinite(n)) return null;
    nums[key] = n;
  }
  return {
    responseStart: nums.responseStart,
    responseEnd: nums.responseEnd,
    domContentLoadedEventEnd: nums.domContentLoadedEventEnd,
    loadEventEnd: nums.loadEventEnd,
    bodyTransferMs: nums.responseEnd - nums.responseStart,
    clientWorkMs: nums.loadEventEnd - nums.responseEnd,
    networkPath: normalizeNetworkPath(raw),
    resources: slowestResources(raw.resources),
  };
}

function reasonForMissingNavTiming(row) {
  const explicit = row?.navTimingReason ?? (typeof row?.navTiming?.reason === "string" ? row.navTiming.reason : "");
  if (typeof explicit === "string" && explicit.trim()) return sanitizeReason(explicit);
  if (row?.navTiming && typeof row.navTiming === "object") return "navigation timing entry incomplete";
  if (row?.loadFailed || row?.watchdog || /watchdog/.test(String(row?.error ?? ""))) return "page never loaded";
  return "timing entries unavailable";
}

/** Normalized timing, or null plus the reason the entries are missing. */
export function presentedNavTiming(row) {
  const timing = normalizeNavTiming(row?.navTiming);
  if (timing) return { navTiming: timing, navTimingReason: null };
  return { navTiming: null, navTimingReason: reasonForMissingNavTiming(row) };
}

function formatResource(r) {
  return `name ${r.name}, initiatorType ${r.initiatorType}, startTime ${ms(r.startTime)}, duration ${ms(r.duration)}, transferSize ${Math.round(r.transferSize)}`;
}

/**
 * Navigation Timing block for an over-budget row. Four timestamps from
 * performance.getEntriesByType("navigation"), body transfer, client work, and the five slowest
 * resource entries. Missing entries print `nav-timing: n/a` and the reason.
 */
export function navTimingClause(row) {
  const presented = presentedNavTiming(row);
  if (!presented.navTiming) return `nav-timing: n/a (${presented.navTimingReason})`;
  const t = presented.navTiming;
  const resources = t.resources.length ? t.resources.map(formatResource).join(" | ") : "none";
  const np = t.networkPath;
  const path = np
    ? "; network-path: domainLookup " + ms(np.domainLookupStart) + "-" + ms(np.domainLookupEnd) + ", connect " + ms(np.connectStart) + "-" + ms(np.connectEnd) + ", secureConnectionStart " + ms(np.secureConnectionStart) + ", requestStart " + ms(np.requestStart) + ", responseStart " + ms(np.responseStart)
    : "";
  const lt = row?.longTasks ? "; long tasks: " + row.longTasks.count + " (total " + row.longTasks.totalMs + " ms, max " + row.longTasks.maxMs + " ms)" : row?.longTasksReason ? "; long tasks: n/a (" + sanitizeReason(row.longTasksReason) + ")" : "";
  return `nav-timing: responseStart ${ms(t.responseStart)}, responseEnd ${ms(t.responseEnd)}, domContentLoadedEventEnd ${ms(t.domContentLoadedEventEnd)}, loadEventEnd ${ms(t.loadEventEnd)}; body transfer ${ms(t.bodyTransferMs)}; client work ${ms(t.clientWorkMs)}${path}${lt}; slowest resources: ${resources}`;
}

/** Fields merged into pages.jsonl and failure-capture JSON. Empty for an on-budget row. */
export function crawlTimingEvidence(row, budgetMs) {
  const judged = Number.isFinite(row?.judgedLoadedMs) ? row.judgedLoadedMs : row?.idleMs;
  if (!(Number.isFinite(judged) && Number.isFinite(budgetMs) && judged > budgetMs)) return {};
  const presented = presentedNavTiming(row);
  // Edge and long-task fields: present when read, null plus a reason when not. Never a guess.
  const extra = {
    edgeDurationMs: Number.isFinite(row?.edgeDurationMs) ? row.edgeDurationMs : null,
    edgeArrivalMs: Number.isFinite(row?.edgeArrivalMs) ? row.edgeArrivalMs : null,
    edgeReason: Number.isFinite(row?.edgeDurationMs) ? null : sanitizeReason(row?.edgeReason ?? "no edge source supplied"),
    longTasks: row?.longTasks ?? null,
    longTasksReason: row?.longTasks ? null : sanitizeReason(row?.longTasksReason ?? "long tasks not read"),
  };
  if (presented.navTiming) return { navTiming: presented.navTiming, ...extra };
  return { navTiming: null, navTimingReason: presented.navTimingReason, ...extra };
}

/** Attach a missing-timing reason only when this load is already over the budget. */
export function navTimingMiss(elapsedMs, budgetMs, reason = "page never loaded") {
  if (!(Number.isFinite(elapsedMs) && Number.isFinite(budgetMs) && elapsedMs > budgetMs)) return {};
  return { navTiming: null, navTimingReason: sanitizeReason(reason) };
}

/** Why a load that never returned timing entries has none. */
export function navTimingMissReason({ step, responseReceivedMs } = {}) {
  if (step === "nav-timing") return "navigation timing read did not finish";
  if (responseReceivedMs == null || step === "goto" || step === "navigation" || step === "sign-in") return "page never loaded";
  return "timing entries unavailable";
}

/**
 * One page.evaluate. Reads navigation timing and resource entries. Sorting to the five slowest
 * happens in Node so an injected row and a live page share one rule.
 */
export function collectNavigationTimingInPage() {
  const nav = performance.getEntriesByType("navigation")[0];
  if (!nav) return { reason: "no navigation timing entry" };
  const resources = [];
  for (const r of performance.getEntriesByType("resource")) {
    resources.push({
      name: r.name,
      initiatorType: r.initiatorType,
      startTime: r.startTime,
      duration: r.duration,
      transferSize: r.transferSize,
    });
  }
  return {
    domainLookupStart: nav.domainLookupStart,
    domainLookupEnd: nav.domainLookupEnd,
    connectStart: nav.connectStart,
    connectEnd: nav.connectEnd,
    secureConnectionStart: nav.secureConnectionStart,
    requestStart: nav.requestStart,
    responseStart: nav.responseStart,
    responseEnd: nav.responseEnd,
    domContentLoadedEventEnd: nav.domContentLoadedEventEnd,
    loadEventEnd: nav.loadEventEnd,
    resources,
  };
}

export async function readBrowserNavTiming(page) {
  try {
    const raw = await page.evaluate(collectNavigationTimingInPage);
    if (!raw || typeof raw !== "object" || raw.reason) {
      return { navTiming: null, navTimingReason: sanitizeReason(raw?.reason || "no navigation timing entry") };
    }
    const timing = normalizeNavTiming(raw);
    if (!timing) return { navTiming: null, navTimingReason: "navigation timing entry incomplete" };
    return { navTiming: timing };
  } catch (error) {
    return { navTiming: null, navTimingReason: sanitizeReason(String(error?.message ?? error).split("\n")[0]) };
  }
}

/**
 * Diagnostic clause. Empty when the row has no timing fields, so older rows keep their wording.
 * Over-budget and watchdog rows that carry the fields name server time, client/harness time, and
 * the slowest wait or request. The clause does not decide pass or fail.
 */
export function pageTimingClause(row) {
  const hasJudged = Number.isFinite(row.judgedLoadedMs);
  const hasResponse = row.responseReceivedMs === null || Number.isFinite(row.responseReceivedMs);
  if (!hasJudged && row.responseReceivedMs === undefined) return "";
  const judged = hasJudged ? row.judgedLoadedMs : row.idleMs;
  const response = row.responseReceivedMs;
  let clause = `response-received ${response == null ? "none" : ms(response)}, judged-loaded ${ms(judged)}`;
  if (hasResponse || hasJudged) {
    if (response == null) clause += ` (no document response; client/harness ${ms(judged)})`;
    else if (Number.isFinite(judged)) clause += ` (server/response ${ms(response)}, client/harness ${ms(judged - response)} after the response)`;
  }
  if (row.pendingWait?.name) clause += `; slowest pending wait: ${row.pendingWait.name} ${ms(row.pendingWait.elapsedMs)}`;
  const req = row.slowestPending ?? null;
  if (req) clause += `; slowest pending request: ${req.method} ${req.url} ${ms(req.elapsedMs)}`;
  else if (row.slowestRequest) clause += `; slowest request: ${row.slowestRequest.method} ${row.slowestRequest.url} ${ms(row.slowestRequest.elapsedMs)}`;
  else clause += `; slowest pending request: none`;
  return clause;
}

/** One streaming crawl line. Over-budget and watchdog lines include the split. */
export function formatCrawlLog(row, budgetMs) {
  const where = `${row.role}@${row.width} ${row.path}`;
  const judged = Number.isFinite(row.judgedLoadedMs) ? row.judgedLoadedMs : row.idleMs;
  const over = Number.isFinite(judged) && Number.isFinite(budgetMs) && judged > budgetMs;
  const watchdog = Boolean(row.watchdog) || /watchdog/.test(row.error ?? "");
  const edge = over ? `; ${edgeDurationClause(row)}` : "";
  const nav = over ? `; ${navTimingClause(row)}` : "";
  if (row.responseReceivedMs === undefined && !Number.isFinite(row.judgedLoadedMs) && !watchdog) {
    const base = `crawl ${where}${row.error ? ` ${row.error}` : ""}`;
    return over ? `${base}${edge}${nav}` : base;
  }
  const showSplit = over || watchdog;
  const clause = showSplit
    ? pageTimingClause({ ...row, judgedLoadedMs: Number.isFinite(judged) ? judged : row.judgedLoadedMs })
    : `response-received ${row.responseReceivedMs == null ? "none" : ms(row.responseReceivedMs)}, judged-loaded ${ms(judged)}`;
  const tag = watchdog ? "watchdog " : over ? "over-budget " : "";
  return `crawl ${tag}${where} ${clause}${edge}${nav}`.replace(/[ \t]+/g, " ").trim();
}

export function watchdogMessage({ role, width, url, elapsedMs, step, pageUrl, deadlineMs, snap }) {
  const clause = pageTimingClause({
    responseReceivedMs: snap.responseReceivedMs,
    judgedLoadedMs: elapsedMs,
    pendingWait: snap.pendingWait ?? { name: step, elapsedMs },
    slowestPending: snap.slowestPending,
    slowestRequest: snap.slowestRequest,
  });
  return `load threw: watchdog step "${step ?? "navigation"}" exceeded ${deadlineMs} ms after ${elapsedMs} ms (role ${role}, viewport ${width}, url ${url}, page.url() ${pageUrl ?? "(unavailable)"}); ${clause}`;
}

/** Fields copied onto a crawl row and into per-page evidence JSON. */
export function timingFields(timing, judgedLoadedMs) {
  const snap = snapshotTiming(timing);
  const start = timing.navStartedAt;
  const responseReceivedMs = timing.responseAt == null || start == null ? snap.responseReceivedMs : Math.max(0, timing.responseAt - start);
  return {
    navStartedAt: start == null ? null : new Date(start).toISOString(),
    responseReceivedMs,
    judgedLoadedMs,
    pendingWait: snap.pendingWait,
    slowestPending: snap.slowestPending,
    slowestRequest: snap.slowestPending ?? timing.slowestFinished ?? null,
  };
}
