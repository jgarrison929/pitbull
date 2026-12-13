// Network-path capture and the one network-path rerun. No browser: injected rows and a Railway-format edge log.
// Run: node .cursor/skills/verify-v5/netpath-mustfail.test.mjs
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateCrawlRow } from "./checks.mjs";
import { formatCrawlLog, normalizeNavTiming } from "./page-timing.mjs";
import {
  attachEdge, formatNetworkReport, formatNoRerun, matchEdgeEntry, NETWORK_RERUN_LOG_NAME, networkRerunDecision,
  normalizeLongTasks, parseEdgeLog, settleNetworkRow,
} from "./netpath.mjs";
import { settleCheckRow } from "./stall.mjs";

const lines = [];
const dir = mkdtempSync(path.join(os.tmpdir(), "verify-netpath-"));
const BUDGET = 1500;

const good = {
  role: "superintendent", width: 390, path: "/app/jobs/24-077?category=sub", status: 200, final: "/app/jobs/24-077?category=sub",
  idleMs: 820, judgedLoadedMs: 820, responseReceivedMs: 79, navStartedAt: "2026-12-12T18:00:30.000Z",
  responses4xx5xx: [], consoleErrors: [], pageErrors: [], text: "I-5 Culverts. Superintendent notes.",
  overflowPx: 0, emptyHits: [], seededCounts: { costRows: 12, portfolioRows: 0 },
};
const NAV_START = "2026-12-12T18:00:00.000Z";
const networkPath = {
  domainLookupStart: 2, domainLookupEnd: 20, connectStart: 20, connectEnd: 260, secureConnectionStart: 120,
  requestStart: 1440, responseStart: 1500,
};
// The c7b960a2 shape: 54-63 ms at the edge, 900 ms or more before it. Judged 2081 ms, response 1519 ms, 562 ms after it.
const slowNet = {
  ...good,
  navStartedAt: NAV_START,
  idleMs: 2081, judgedLoadedMs: 2081, responseReceivedMs: 1519,
  navTiming: { responseStart: 1500, responseEnd: 1530, domContentLoadedEventEnd: 1900, loadEventEnd: 2060, bodyTransferMs: 30, clientWorkMs: 530, networkPath, resources: [] },
  edgeDurationMs: 63, edgeArrivalMs: 1437, edgeReason: null,
  longTasks: { count: 0, totalMs: 0, maxMs: 0 },
};
const fastLoad = { ...good, navStartedAt: "2026-12-12T18:01:00.000Z", idleMs: 900, judgedLoadedMs: 900, responseReceivedMs: 120 };
const stillSlow = { ...slowNet, navStartedAt: "2026-12-12T18:01:00.000Z", idleMs: 2300, judgedLoadedMs: 2300, responseReceivedMs: 1700, edgeArrivalMs: 1600 };

const judge = (row) => evaluateCrawlRow(row, { budgetMs: BUDGET });
const evidenceDir = (name) => path.join(dir, name);
async function settle(row, rerunRow, name) {
  let calls = 0;
  const settled = await settleNetworkRow(row, {
    budgetMs: BUDGET,
    judge,
    evidenceDir: evidenceDir(name),
    rerun: async () => {
      calls += 1;
      return rerunRow;
    },
  });
  return { settled, calls };
}
function recorded(name) {
  return JSON.parse(readFileSync(path.join(evidenceDir(name), NETWORK_RERUN_LOG_NAME), "utf8"));
}
function noRerun(name, row, why) {
  return settle(row, fastLoad, name).then(({ settled, calls }) => {
    assert.equal(calls, 0, name + " must not rerun");
    assert.equal(settled.reran, false);
    assert.equal(settled.row, row, "the row comes back untouched");
    assert.ok(judge(settled.row).length > 0, name + " stays a FAIL");
    assert.match(settled.decision.reason, why, name + " reason: " + settled.decision.reason);
    assert.throws(() => readFileSync(path.join(evidenceDir(name), NETWORK_RERUN_LOG_NAME), "utf8"));
    return settled;
  });
}

try {
  // The baseline row is over budget, and the budget itself is unchanged.
  assert.ok(judge(slowNet).some((f) => /2081 ms > 1500 ms budget/.test(f)));
  assert.equal(networkRerunDecision(slowNet, { budgetMs: BUDGET, failures: judge(slowNet) }).qualifies, true);

  // (e) a qualifying row whose rerun passes counts as PASS and logs both attempts.
  {
    const { settled, calls } = await settle(slowNet, fastLoad, "e");
    assert.equal(calls, 1, "exactly one rerun");
    assert.equal(settled.reran, true);
    assert.equal(settled.row.attempts.length, 2);
    assert.equal(settled.row.attempts[0].ok, false);
    assert.equal(settled.row.attempts[1].ok, true);
    assert.equal(settled.row.rerunKind, "network-path");
    assert.deepEqual(judge(settled.row), [], "the rerun result counts");
    const text = formatNetworkReport(settled.row).join("\n");
    assert.match(text, /^attempt 1 FAIL superintendent@390 \/app\/jobs\/24-077\?category=sub \[network-path edge 63 ms, pre-edge 1437 ms \(navigation start to edge arrival\), after-response 562 ms, long tasks 0; fast edge, slow path before it, render within budget\]: 2081 ms > 1500 ms budget/m);
    assert.match(text, /^attempt 2 PASS superintendent@390 \/app\/jobs\/24-077\?category=sub \[network-path .*\]: judged-loaded 900 ms$/m);
    assert.match(text, /^PASS superintendent@390 /m);
    const rec = recorded("e");
    assert.equal(rec.verdict, "PASS");
    assert.equal(rec.kind, "network-path");
    assert.equal(rec.attempts.length, 2);
    assert.equal(rec.attempts[0].network.edgeDurationMs, 63);
    assert.equal(rec.attempts[0].network.preEdgeMs, 1437);
    assert.equal(rec.attempts[0].network.afterResponseMs, 562);
    lines.push(text);
    lines.push("PASSES: fast edge (63 ms) + 1437 ms before it, rerun passes -> PASS, both attempts logged");
  }

  // (d) a qualifying row that fails twice FAILs, and there is no third attempt.
  {
    const { settled, calls } = await settle(slowNet, stillSlow, "d");
    assert.equal(calls, 1, "never rerun more than once");
    assert.equal(settled.reran, true);
    assert.equal(settled.row.attempts[0].ok, false);
    assert.equal(settled.row.attempts[1].ok, false);
    assert.ok(judge(settled.row).some((f) => /2300 ms > 1500 ms budget/.test(f)), "the budget is not loosened");
    const text = formatNetworkReport(settled.row).join("\n");
    assert.match(text, /^attempt 1 FAIL /m);
    assert.match(text, /^attempt 2 FAIL /m);
    assert.match(text, /^FAIL superintendent@390 /m);
    assert.equal(recorded("d").verdict, "FAIL");
    lines.push("FAILS: a qualifying row that fails on the rerun is a FAIL (2 attempts, no third)");
  }

  // (a) slow edge: 400 ms at the edge, no rerun, FAIL. The edge limit is "under 300", so 300 is slow too.
  {
    const s = await noRerun("a", { ...slowNet, edgeDurationMs: 400 }, /slow edge \(400 ms, must be under 300 ms\)/);
    lines.push("FAILS with no rerun: " + formatNoRerun(s.row, s.decision));
    await noRerun("a300", { ...slowNet, edgeDurationMs: 300 }, /slow edge \(300 ms/);
    await settle({ ...slowNet, edgeDurationMs: 299 }, fastLoad, "a299").then(({ calls }) => assert.equal(calls, 1, "299 ms is fast enough"));
  }

  // (b) slow render: the time after the response is over budget, no rerun.
  {
    const slowRender = { ...slowNet, idleMs: 3300, judgedLoadedMs: 3300, responseReceivedMs: 1700, navTiming: { ...slowNet.navTiming, clientWorkMs: 1600 } };
    const s = await noRerun("b", slowRender, /slow client render \(1600 ms after the response, budget 1500 ms\)/);
    lines.push("FAILS with no rerun: " + formatNoRerun(s.row, s.decision));
    // Harness clock alone is enough: the browser clientWork read is missing.
    await noRerun("b-harness", { ...slowRender, navTiming: { ...slowNet.navTiming, clientWorkMs: undefined } }, /slow client render \(1600 ms/);
    // Exactly at the budget is within budget.
    await settle({ ...slowNet, idleMs: 3000, judgedLoadedMs: 3000, responseReceivedMs: 1500, navTiming: { ...slowNet.navTiming, clientWorkMs: 1500 } }, fastLoad, "b1500")
      .then(({ calls }) => assert.equal(calls, 1, "1500 ms after the response is within budget"));
  }

  // (c) a long task: no rerun. Unknown long-task data is not "no long task".
  {
    const s = await noRerun("c", { ...slowNet, longTasks: { count: 1, totalMs: 62, maxMs: 62 } }, /long task on the page \(1 task\(s\), max 62 ms\)/);
    lines.push("FAILS with no rerun: " + formatNoRerun(s.row, s.decision));
    await noRerun("c-unread", { ...slowNet, longTasks: null, longTasksReason: "long-task observer unavailable" }, /long-task data unavailable \(long-task observer unavailable\)/);
    await noRerun("c-absent", { ...slowNet, longTasks: undefined }, /long-task data unavailable \(not read\)/);
  }

  // Edge unknown is never a guess: no edge entry means no rerun.
  {
    await noRerun("edge-null", { ...slowNet, edgeDurationMs: null, edgeArrivalMs: null, edgeReason: "no Railway HTTP log entry for GET /app/jobs/24-077 in the load window" }, /edge duration unknown \(no Railway HTTP log entry/);
  }

  // Pre-edge: 500 ms is enough, 499 is not. Without an edge arrival, DNS + connect from Navigation Timing is the pre-edge time.
  {
    await settle({ ...slowNet, edgeArrivalMs: 500 }, fastLoad, "pre500").then(({ calls }) => assert.equal(calls, 1));
    await noRerun("pre499", { ...slowNet, edgeArrivalMs: 499 }, /pre-edge time 499 ms is under 500 ms/);
    const noArrival = { ...slowNet, edgeArrivalMs: null };
    const d = networkRerunDecision(noArrival, { budgetMs: BUDGET, failures: judge(noArrival) });
    assert.equal(d.preEdgeBasis, "domainLookup + connect (TLS is inside connect)");
    assert.equal(d.preEdgeMs, 18 + 240);
    assert.equal(d.qualifies, false, "258 ms of DNS + connect is under 500 ms");
    const slowConnect = { ...noArrival, navTiming: { ...slowNet.navTiming, networkPath: { ...networkPath, domainLookupEnd: 120, connectStart: 120, connectEnd: 680 } } };
    assert.equal(networkRerunDecision(slowConnect, { budgetMs: BUDGET, failures: judge(slowConnect) }).qualifies, true, "118 + 560 ms of DNS + connect qualifies");
    const noPath = { ...noArrival, navTiming: { ...slowNet.navTiming, networkPath: undefined } };
    await noRerun("pre-none", noPath, /pre-edge time unavailable/);
    lines.push("FAILS with no rerun: pre-edge under 500 ms (499 ms, and 258 ms of DNS + connect)");
  }

  // Only a plain budget breach qualifies: another failure on the row, a watchdog, a goto timeout, a bad status, or a row the freeze rule already reran does not.
  {
    await noRerun("also-banned", { ...slowNet, text: "Coming soon: stub panel" }, /other than the page budget/);
    await noRerun("also-500", { ...slowNet, responses4xx5xx: ["500 /api/x"] }, /other than the page budget/);
    await noRerun("watchdog", { ...slowNet, watchdog: true, loadFailed: true, status: 0, error: 'load threw: watchdog step "networkidle" exceeded 30000 ms after 30000 ms (role x, viewport 390, url /a, page.url() /a)' }, /not a plain budget breach/);
    await noRerun("goto", { ...slowNet, loadFailed: true, gotoTimeout: true, status: 0, error: "load threw: page.goto: Timeout 30000ms exceeded" }, /not a plain budget breach/);
    const already = { ...slowNet, attempts: [{ n: 1, ok: false }, { n: 2, ok: false }] };
    await noRerun("already", already, /already rerun once/);
    // The freeze rule goes first: a row that overlaps a 25 s stall is rerun once by it, not again by this rule.
    const freeze = { start: "2026-12-12T17:59:59.000Z", end: "2026-12-12T18:00:25.000Z", durationMs: 26000 };
    let calls = 0;
    const frozen = await settleCheckRow(slowNet, { stalls: [freeze], budgetMs: BUDGET, judge, rerun: async () => { calls += 1; return stillSlow; } });
    assert.equal(frozen.reran, true);
    const after = await settleNetworkRow(frozen.row, { budgetMs: BUDGET, judge, rerun: async () => { calls += 1; return fastLoad; } });
    assert.equal(after.reran, false);
    assert.equal(calls, 1, "one rerun in total, never two");
    // A passing row is not rerun and not judged as a failure.
    const pass = await settle(fastLoad, slowNet, "passing");
    assert.equal(pass.calls, 0);
    assert.equal(pass.settled.reran, false);
    lines.push("FAILS with no rerun: another failure on the row, watchdog, goto timeout, and a row the freeze rule already reran; a passing row is not rerun");
  }

  // Edge capture: Railway getLogs http entries. Timestamps are request END; arrival = end - totalDuration.
  {
    const entry = (ts, p, ms, extra = {}) => ({ timestamp: ts, method: "GET", path: p, host: "pitbull-web-staging.up.railway.app", httpStatus: 200, totalDuration: ms, ...extra });
    const logFile = path.join(dir, "edge.json");
    const entries = [
      entry("2026-12-12T17:59:00.000000000Z", "/app/jobs/24-077", 61),
      entry("2026-12-12T18:00:01.500000000Z", "/app/jobs/24-077", 63),
      entry("2026-12-12T18:00:01.520000000Z", "/_next/static/chunks/42czaq68gvcn3.js", 37),
      entry("2026-12-12T18:00:01.510000000Z", "/app/jobs/24-077", 400, { method: "POST" }),
      entry("2026-12-12T18:00:30.100000000Z", "/app/jobs/24-077", 58),
    ];
    writeFileSync(logFile, JSON.stringify({ scope: "service", http: entries }));
    const row = { ...slowNet, edgeDurationMs: undefined, edgeArrivalMs: undefined, edgeReason: undefined };
    const m = matchEdgeEntry(row, parseEdgeLog(readFileSync(logFile, "utf8")));
    assert.deepEqual(m, { edgeDurationMs: 63, edgeArrivalMs: 1437, edgeReason: null }, "GET, same path, inside the load window; arrival = end - duration - navigation start");
    // JSON array and JSONL read the same.
    writeFileSync(logFile, entries.map((e) => JSON.stringify(e)).join("\n") + "\n{torn");
    assert.deepEqual(matchEdgeEntry(row, parseEdgeLog(readFileSync(logFile, "utf8"))), m);
    // Over-budget row: filled. On-budget row: untouched. No log configured: null plus a reason, never a guess.
    const filled = await attachEdge(row, { budgetMs: BUDGET, edgeLogPath: logFile, waitMs: 0 });
    assert.equal(filled.edgeDurationMs, 63);
    assert.equal(filled.edgeArrivalMs, 1437);
    assert.equal(filled.edgeReason, null);
    assert.equal(await attachEdge(fastLoad, { budgetMs: BUDGET, edgeLogPath: logFile, waitMs: 0 }), fastLoad);
    const none = await attachEdge(row, { budgetMs: BUDGET, waitMs: 0 });
    assert.equal(none.edgeDurationMs, null);
    assert.match(none.edgeReason, /no edge log configured/);
    const unreadable = await attachEdge(row, { budgetMs: BUDGET, edgeLogPath: path.join(dir, "missing.json"), waitMs: 0 });
    assert.equal(unreadable.edgeDurationMs, null);
    assert.match(unreadable.edgeReason, /edge log unreadable/);
    const miss = await attachEdge({ ...row, path: "/app/jobs/99-999", final: "/app/jobs/99-999" }, { budgetMs: BUDGET, edgeLogPath: logFile, waitMs: 0 });
    assert.equal(miss.edgeDurationMs, null);
    assert.match(miss.edgeReason, /no Railway HTTP log entry for GET \/app\/jobs\/99-999 in the load window/);
    // Railway lands entries seconds late: the lookup waits, re-reading the file, until the entry appears.
    const lateFile = path.join(dir, "late.jsonl");
    writeFileSync(lateFile, "");
    let t = 0;
    let sleeps = 0;
    const late = await attachEdge(row, {
      budgetMs: BUDGET, edgeLogPath: lateFile, waitMs: 20000, now: () => t,
      sleep: async (ms) => { t += ms; sleeps += 1; if (sleeps === 3) appendFileSync(lateFile, JSON.stringify(entries[1]) + "\n"); },
    });
    assert.equal(late.edgeDurationMs, 63);
    assert.equal(sleeps, 3);
    t = 0;
    const never = await attachEdge(row, { budgetMs: BUDGET, edgeLogPath: lateFile.replace("late", "never"), waitMs: 3000, now: () => t, sleep: async (ms) => { t += ms; } });
    assert.equal(never.edgeDurationMs, null);
    // A rerun cannot borrow the first attempt's entry: a claimed entry is never matched twice, and a request that
    // arrived more than 500 ms before this navigation started is not this navigation's request.
    const claimed = new Set();
    writeFileSync(logFile, JSON.stringify(entries));
    const own = await attachEdge(row, { budgetMs: BUDGET, edgeLogPath: logFile, waitMs: 0, claimed });
    assert.equal(own.edgeDurationMs, 63);
    assert.equal(claimed.size, 1);
    const reuse = await attachEdge({ ...row, navStartedAt: "2026-12-12T18:00:01.000Z" }, { budgetMs: BUDGET, edgeLogPath: logFile, waitMs: 0, claimed });
    assert.equal(reuse.edgeDurationMs, null, "the first attempt's entry is not reused");
    const early = matchEdgeEntry({ ...row, navStartedAt: "2026-12-12T18:00:02.000Z" }, parseEdgeLog(JSON.stringify(entries)));
    assert.equal(early.edgeDurationMs, null, "an entry that arrived 0.5 s+ before navigation start is not this request");
    // The path-matched entry decides the rule end to end: a 400 ms edge entry in the log is a slow-edge FAIL with no rerun.
    writeFileSync(logFile, JSON.stringify([entry("2026-12-12T18:00:01.800000000Z", "/app/jobs/24-077", 400)]));
    const slow = await attachEdge(row, { budgetMs: BUDGET, edgeLogPath: logFile, waitMs: 0 });
    assert.equal(slow.edgeDurationMs, 400);
    assert.equal(networkRerunDecision(slow, { budgetMs: BUDGET, failures: judge(slow) }).qualifies, false);
    lines.push("passes: Railway http entries matched by path and time (end - duration = arrival); null plus a reason without one; waits for late entries");
  }

  // Over-budget rows print and store the new fields. On-budget rows print none of it.
  {
    const log = formatCrawlLog(slowNet, BUDGET);
    assert.match(log, /edge: 63 ms, arrived 1437 ms after navigation start/);
    assert.match(log, /network-path: domainLookup 2 ms-20 ms, connect 20 ms-260 ms, secureConnectionStart 120 ms, requestStart 1440 ms, responseStart 1500 ms/);
    assert.match(log, /long tasks: 0 \(total 0 ms, max 0 ms\)/);
    assert.match(formatCrawlLog({ ...slowNet, edgeDurationMs: null, edgeArrivalMs: null, edgeReason: "no edge log configured (--edge-log)" }, BUDGET), /edge: n\/a \(no edge log configured \(--edge-log\)\)|edge: n\/a \(no edge log configured --edge-log\)/);
    assert.doesNotMatch(formatCrawlLog(fastLoad, BUDGET), /network-path|edge:|long tasks/);
    const norm = normalizeNavTiming({ responseStart: 1500, responseEnd: 1530, domContentLoadedEventEnd: 1900, loadEventEnd: 2060, ...networkPath });
    assert.deepEqual(norm.networkPath, networkPath);
    assert.equal(normalizeNavTiming({ responseStart: 1, responseEnd: 2, domContentLoadedEventEnd: 3, loadEventEnd: 4 }).networkPath.requestStart, null, "a missing field is null, not 0");
    assert.deepEqual(normalizeLongTasks({ tasks: [{ duration: 62.4 }, { duration: 90 }], beats: [] }), { count: 2, totalMs: 152, maxMs: 90 });
    assert.equal(normalizeLongTasks({ reason: "long-task observer unavailable" }), null);
    // The heartbeat: a read without its report is unknown, never "no long task".
    assert.equal(normalizeLongTasks({ tasks: [] }), null, "no heartbeat report -> unknown");
    assert.deepEqual(normalizeLongTasks({ tasks: [], beats: [] }), { count: 0, totalMs: 0, maxMs: 0 });
    // Chromium dropped the observer entry: the heartbeat gap still counts as a long task.
    assert.deepEqual(normalizeLongTasks({ tasks: [], beats: [{ startTime: 60, duration: 121 }] }), { count: 1, totalMs: 121, maxMs: 121 });
    // Both saw the same task: counted once.
    assert.deepEqual(normalizeLongTasks({ tasks: [{ startTime: 60, duration: 119 }], beats: [{ startTime: 58, duration: 122 }] }), { count: 1, totalMs: 119, maxMs: 119 });
    // Different tasks: both counted.
    assert.deepEqual(normalizeLongTasks({ tasks: [{ startTime: 60, duration: 119 }], beats: [{ startTime: 600, duration: 80 }] }), { count: 2, totalMs: 199, maxMs: 119 });
    // The heartbeat gap alone blocks the rerun.
    await noRerun("c-heartbeat", { ...slowNet, longTasks: normalizeLongTasks({ tasks: [], beats: [{ startTime: 60, duration: 121 }] }) }, /long task on the page \(1 task\(s\), max 121 ms\)/);
    lines.push("passes: over-budget rows print edge, network-path fields and long tasks; on-budget rows print none");
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(lines.join("\n"));
console.log("netpath-mustfail ok: " + lines.length + " groups");
