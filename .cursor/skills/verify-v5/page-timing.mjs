// Per-page clock for the nav crawl. The 1,500 ms budget stays on judged-loaded time (goto → network
// idle), the same instant idleMs has always measured. response-received is diagnostic: it is when
// the main document response arrived, so a stall after a fast response is visible as client/harness
// time. Nothing here changes a pass rule.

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
 * Race `fn` against a hard timer. The timer does not use Playwright, so a frozen browser cannot
 * hold it. A late rejection from `fn` is swallowed once the timer has won.
 */
export function withPageDeadline(fn, deadlineMs) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve({ watchdog: true });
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
  if (raw == null || raw === "") return "edge: n/a";
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n < 0) return "edge: n/a";
  return `edge: ${Math.round(n)} ms`;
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
  if (row.responseReceivedMs === undefined && !Number.isFinite(row.judgedLoadedMs) && !watchdog) {
    const base = `crawl ${where}${row.error ? ` ${row.error}` : ""}`;
    return over ? `${base}${edge}` : base;
  }
  const showSplit = over || watchdog;
  const clause = showSplit
    ? pageTimingClause({ ...row, judgedLoadedMs: Number.isFinite(judged) ? judged : row.judgedLoadedMs })
    : `response-received ${row.responseReceivedMs == null ? "none" : ms(row.responseReceivedMs)}, judged-loaded ${ms(judged)}`;
  const tag = watchdog ? "watchdog " : over ? "over-budget " : "";
  return `crawl ${tag}${where} ${clause}${edge}`.replace(/[ \t]+/g, " ").trim();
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
