#!/usr/bin/env node
// Network-path rerun through the real crawl(): fake localhost pages, real Chromium (Playwright from v5/node_modules).
// The server stands in for Railway: it sits on a request for a while (the path before the edge), answers at once,
// and appends the Railway-format http entry (end timestamp, totalDuration) to the edge log the crawl reads.
//   net-flaky     slow once, fast edge  -> reran once, passes: PASS with both attempts
//   net-bad       always slow, fast edge -> reran once, still slow: FAIL (2 hits, never a third)
//   net-slowedge  400 ms at the edge     -> no rerun, FAIL (1 hit)
//   net-longtask  slow, fast edge, a 120 ms script -> no rerun, FAIL (1 hit)
//   good          fast                    -> no edge lookup, no rerun
// Run: node .cursor/skills/verify-v5/netpath-crawl.mustfail.test.mjs
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateCrawlRow } from "./checks.mjs";
import { crawl } from "./crawl.mjs";
import { NETWORK_RERUN_LOG_NAME } from "./netpath.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, "../../../v5/package.json"));
const { chromium } = require("@playwright/test");

const dir = mkdtempSync(path.join(os.tmpdir(), "verify-netpath-crawl-"));
const edgeLog = path.join(dir, "edge.jsonl");
writeFileSync(edgeLog, "");
const HOLD_MS = 1400;
const COMPANY = '<span data-testid="company-name">Summit Highway &amp; Bridge</span>';
const STRIP = '<nav data-testid="job-strip"><a href="/app/jobs/good">25-031</a></nav>';
const page = (body) =>
  '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;font-size:16px}</style></head><body><header>' +
  COMPANY + "</header>" + STRIP + '<main><h1>Job</h1><div data-testid="cost-tree-row">03-210 Footing concrete</div>' + body + "</main></body></html>";
const LOGIN = page(["executive", "pm", "superintendent", "foreman"].map((r) => '<button data-testid="role-' + r + "\" onclick=\"location.href='/app'\">" + r + "</button>").join(""));
// path -> { hold(hitNumber) ms before the answer, edgeMs reported for the request, body }
const ROUTES = {
  "/app/jobs/good": { hold: () => 0, edgeMs: 30, body: "<p>Cedar Creek. Superintendent notes.</p>" },
  "/app/jobs/net-flaky": { hold: (n) => (n === 1 ? HOLD_MS : 0), edgeMs: 55, body: "<p>Cedar Creek. Superintendent notes.</p>" },
  "/app/jobs/net-bad": { hold: () => HOLD_MS, edgeMs: 55, body: "<p>Cedar Creek. Superintendent notes.</p>" },
  "/app/jobs/net-slowedge": { hold: () => HOLD_MS, edgeMs: 400, body: "<p>Cedar Creek. Superintendent notes.</p>" },
  "/app/jobs/net-longtask": { hold: () => HOLD_MS, edgeMs: 55, body: "<p>Cedar Creek. Superintendent notes.</p><script>var t=Date.now();while(Date.now()-t<300){}<\/script>" },
  // The same 300 ms script, but the page throws away every PerformanceObserver longtask entry: only the heartbeat can see it.
  "/app/jobs/net-longtask-noobserver": { hold: () => HOLD_MS, edgeMs: 55, body: "<p>Cedar Creek. Superintendent notes.</p><script>window.__pvLongTasks=[];window.__pvLongTasks.push=function(){};var t=Date.now();while(Date.now()-t<300){}<\/script>" },
};
const hits = {};
const server = http.createServer((req, res) => {
  const p = new URL(req.url, "http://127.0.0.1").pathname;
  if (p === "/login" || p === "/app") {
    res.writeHead(200, { "content-type": "text/html" });
    return res.end(p === "/login" ? LOGIN : page("<p>Home</p>"));
  }
  const route = ROUTES[p];
  if (!route) {
    res.writeHead(404, { "content-type": "text/plain" });
    return res.end("no");
  }
  hits[p] = (hits[p] ?? 0) + 1;
  const hold = route.hold(hits[p]);
  setTimeout(() => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(route.body ? page(route.body) : "");
    appendFileSync(edgeLog, JSON.stringify({ timestamp: new Date().toISOString(), method: "GET", path: p, host: "fake", httpStatus: 200, totalDuration: route.edgeMs }) + "\n");
  }, hold);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + server.address().port;

const logged = [];
const log = { write: (line) => logged.push(line) };
let rows;
const browser = await chromium.launch();
try {
  rows = await crawl(browser, base, {
    pages: Object.keys(ROUTES),
    roles: ["superintendent"],
    widths: [1280],
    log,
    stallEvidenceDir: dir,
    edgeLog: { path: edgeLog, waitMs: 5000 },
  });
} finally {
  await browser.close();
  server.close();
}
const lines = [];
try {
  const row = (p) => rows.find((r) => r.path === p);
  const failures = (p) => evaluateCrawlRow(row(p), { budgetMs: 1500 });

  // good: on budget, so no edge lookup, no network fields, no rerun.
  assert.deepEqual(failures("/app/jobs/good"), []);
  assert.equal(row("/app/jobs/good").attempts, undefined);
  assert.equal(row("/app/jobs/good").edgeDurationMs, undefined);
  assert.equal(hits["/app/jobs/good"], 1);
  lines.push("passes: /app/jobs/good (on budget: no edge lookup, no rerun)");

  // flaky: slow before a fast edge once -> one rerun, PASS, both attempts.
  const flaky = row("/app/jobs/net-flaky");
  assert.equal(hits["/app/jobs/net-flaky"], 2, "one rerun");
  assert.equal(flaky.attempts.length, 2);
  assert.equal(flaky.attempts[0].ok, false);
  assert.equal(flaky.attempts[1].ok, true);
  assert.equal(flaky.rerunKind, "network-path");
  assert.equal(flaky.attempts[0].network.edgeDurationMs, 55);
  assert.ok(flaky.attempts[0].network.preEdgeMs >= 1000, "pre-edge " + flaky.attempts[0].network.preEdgeMs);
  assert.deepEqual(failures("/app/jobs/net-flaky"), []);
  assert.ok(logged.some((l) => /^attempt 1 FAIL superintendent@1280 \/app\/jobs\/net-flaky \[network-path edge 55 ms/.test(l)));
  assert.ok(logged.some((l) => /^attempt 2 PASS superintendent@1280 \/app\/jobs\/net-flaky /.test(l)));
  assert.ok(logged.includes("PASS superintendent@1280 /app/jobs/net-flaky"));
  lines.push("passes: /app/jobs/net-flaky (fast edge, slow path before it, rerun passes; 2 hits, both attempts logged)");

  // bad: fails twice -> FAIL, exactly two hits.
  const bad = row("/app/jobs/net-bad");
  assert.equal(hits["/app/jobs/net-bad"], 2, "exactly one rerun");
  assert.equal(bad.attempts.length, 2);
  assert.equal(bad.attempts[1].ok, false);
  assert.ok(bad.attempts[1].network.preEdgeMs >= 1000, "the rerun matched its own edge entry, not the first attempt's: " + bad.attempts[1].network.preEdgeMs);
  assert.ok(failures("/app/jobs/net-bad").some((f) => /ms > 1500 ms budget/.test(f)));
  assert.ok(logged.includes("FAIL superintendent@1280 /app/jobs/net-bad"));
  lines.push("FAILS as expected: /app/jobs/net-bad (second slow load, 2 hits, FAIL)");

  // slow edge, long task: one hit, FAIL, and the reason is logged.
  const slowEdge = row("/app/jobs/net-slowedge");
  assert.equal(hits["/app/jobs/net-slowedge"], 1);
  assert.equal(slowEdge.attempts, undefined);
  assert.equal(slowEdge.edgeDurationMs, 400);
  assert.ok(failures("/app/jobs/net-slowedge").some((f) => /ms > 1500 ms budget.*edge: 400 ms/.test(f)));
  assert.ok(logged.some((l) => /^no network-path rerun superintendent@1280 \/app\/jobs\/net-slowedge: slow edge \(400 ms/.test(l)));
  lines.push("FAILS as expected: /app/jobs/net-slowedge (edge 400 ms, no rerun, 1 hit)");

  const longTask = row("/app/jobs/net-longtask");
  assert.equal(hits["/app/jobs/net-longtask"], 1);
  assert.equal(longTask.attempts, undefined);
  assert.ok(longTask.longTasks.count >= 1, "the 120 ms script is a long task: " + JSON.stringify(longTask.longTasks));
  assert.ok(failures("/app/jobs/net-longtask").some((f) => /ms > 1500 ms budget/.test(f)));
  assert.ok(logged.some((l) => /^no network-path rerun superintendent@1280 \/app\/jobs\/net-longtask: long task on the page/.test(l)));
  lines.push("FAILS as expected: /app/jobs/net-longtask (a 300 ms script, no rerun, 1 hit)");

  const noObserver = row("/app/jobs/net-longtask-noobserver");
  assert.equal(hits["/app/jobs/net-longtask-noobserver"], 1, "observer entries dropped: the heartbeat alone must block the rerun");
  assert.equal(noObserver.attempts, undefined);
  assert.ok(noObserver.longTasks && noObserver.longTasks.count >= 1, "observer entries dropped: the heartbeat must report the long task: " + JSON.stringify(noObserver.longTasks ?? noObserver.longTasksReason));
  assert.ok(failures("/app/jobs/net-longtask-noobserver").some((f) => /ms > 1500 ms budget/.test(f)));
  assert.ok(logged.some((l) => /^no network-path rerun superintendent@1280 \/app\/jobs\/net-longtask-noobserver: long task on the page/.test(l)));
  lines.push("FAILS as expected: /app/jobs/net-longtask-noobserver (observer entries dropped, heartbeat sees the 300 ms script, no rerun, 1 hit)");

  // The over-budget row carries the Navigation Timing network-path fields and the edge fields.
  const np = slowEdge.navTiming.networkPath;
  for (const key of ["domainLookupStart", "domainLookupEnd", "connectStart", "connectEnd", "secureConnectionStart", "requestStart", "responseStart"]) {
    assert.ok(Number.isFinite(np[key]), key + " is a number: " + JSON.stringify(np));
  }
  assert.ok(Number.isFinite(slowEdge.edgeArrivalMs) && slowEdge.edgeArrivalMs >= 1000, "edge arrival " + slowEdge.edgeArrivalMs);
  assert.equal(slowEdge.edgeReason, null);
  lines.push("passes: over-budget row has all seven Navigation Timing fields, edgeDurationMs and edgeArrivalMs");

  const recs = readFileSync(path.join(dir, NETWORK_RERUN_LOG_NAME), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(recs.map((r) => [r.path, r.verdict]).sort(), [["/app/jobs/net-bad", "FAIL"], ["/app/jobs/net-flaky", "PASS"]]);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(logged.filter((l) => /network-path|no network-path/.test(l)).join("\n"));
console.log(lines.join("\n"));
console.log("netpath-crawl ok: " + lines.length + " groups");
