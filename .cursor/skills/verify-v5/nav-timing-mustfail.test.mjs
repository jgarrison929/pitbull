// Over-budget crawl rows print Navigation Timing. No browser: injected rows, the crawl line,
// the budget failure, and the evidence record. Run: node .cursor/skills/verify-v5/nav-timing-mustfail.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateCrawlRow } from "./checks.mjs";
import { crawlTimingEvidence, formatCrawlLog } from "./page-timing.mjs";

const lines = [];
const dir = mkdtempSync(path.join(os.tmpdir(), "verify-nav-timing-"));

const passed = {
  role: "foreman",
  width: 390,
  path: "/app/jobs/25-031",
  status: 200,
  final: "/app/jobs/25-031",
  idleMs: 820,
  judgedLoadedMs: 820,
  responseReceivedMs: 79,
  navStartedAt: "2026-12-11T18:00:30.000Z",
  responses4xx5xx: [],
  consoleErrors: [],
  pageErrors: [],
  text: "Cedar Creek bridge. Superintendent notes.",
  overflowPx: 0,
  emptyHits: [],
  seededCounts: { costRows: 12, portfolioRows: 0 },
};

// Six resources, slowest last in the input. Precomputed transfer/client numbers are wrong on purpose:
// the printed and stored numbers have to come from the four timestamps.
const resources = [
  { name: "https://cdn.example/tiny.css", initiatorType: "css", startTime: 10, duration: 5, transferSize: 100 },
  { name: "https://cdn.example/img.png", initiatorType: "img", startTime: 30, duration: 250, transferSize: 8000 },
  { name: "https://cdn.example/font.woff", initiatorType: "font", startTime: 50, duration: 300, transferSize: 20000 },
  { name: "https://cdn.example/mid.js", initiatorType: "script", startTime: 140, duration: 400, transferSize: 9000 },
  { name: "https://app.example/api/hold", initiatorType: "fetch", startTime: 220, duration: 800, transferSize: 1204 },
  { name: "https://cdn.example/slow.js", initiatorType: "script", startTime: 100, duration: 900, transferSize: 48211 },
];

const over = {
  ...passed,
  idleMs: 22100,
  judgedLoadedMs: 22100,
  edgeDurationMs: 40,
  pendingWait: { name: "networkidle", elapsedMs: 22000 },
  navTiming: {
    responseStart: 40,
    responseEnd: 210,
    domContentLoadedEventEnd: 480,
    loadEventEnd: 960,
    bodyTransferMs: 1,
    clientWorkMs: 1,
    resources,
  },
};

function evidenceFile(name, row) {
  const file = path.join(dir, name);
  const record = {
    role: row.role,
    width: row.width,
    path: row.path,
    idleMs: row.idleMs,
    responseReceivedMs: row.responseReceivedMs ?? null,
    edgeDurationMs: row.edgeDurationMs ?? null,
    ...crawlTimingEvidence(row, 1500),
  };
  writeFileSync(file, `${JSON.stringify(record)}\n`);
  return JSON.parse(readFileSync(file, "utf8"));
}

try {
  const logLine = formatCrawlLog(over, 1500);
  const budgetLine = evaluateCrawlRow(over, { budgetMs: 1500 }).find((x) => /budget/.test(x));
  const stored = evidenceFile("over.jsonl", over);
  assert.ok(budgetLine, "over-budget row fails the budget");
  for (const text of [logLine, budgetLine]) {
    assert.match(text, /response-received 79 ms, judged-loaded 22100 ms \(server\/response 79 ms, client\/harness 22021 ms after the response\)/);
    assert.match(text, /edge: 40 ms/);
    assert.match(text, /responseStart 40 ms/);
    assert.match(text, /responseEnd 210 ms/);
    assert.match(text, /domContentLoadedEventEnd 480 ms/);
    assert.match(text, /loadEventEnd 960 ms/);
    assert.match(text, /body transfer 170 ms/);
    assert.match(text, /client work 750 ms/);
    assert.doesNotMatch(text, /body transfer 1 ms/);
    assert.doesNotMatch(text, /client work 1 ms/);
  }
  assert.match(logLine, /crawl over-budget foreman@390 \/app\/jobs\/25-031/);
  const printedResources = logLine.split("slowest resources:")[1] ?? "";
  const budgetResources = budgetLine.split("slowest resources:")[1] ?? "";
  for (const block of [printedResources, budgetResources]) {
    const order = [
      "name https://cdn.example/slow.js, initiatorType script, startTime 100 ms, duration 900 ms, transferSize 48211",
      "name https://app.example/api/hold, initiatorType fetch, startTime 220 ms, duration 800 ms, transferSize 1204",
      "name https://cdn.example/mid.js, initiatorType script, startTime 140 ms, duration 400 ms, transferSize 9000",
      "name https://cdn.example/font.woff, initiatorType font, startTime 50 ms, duration 300 ms, transferSize 20000",
      "name https://cdn.example/img.png, initiatorType img, startTime 30 ms, duration 250 ms, transferSize 8000",
    ];
    let at = 0;
    for (const piece of order) {
      const found = block.indexOf(piece, at);
      assert.ok(found >= at, `missing or out of order: ${piece}`);
      at = found + piece.length;
    }
    assert.equal(block.includes("tiny.css"), false, "the sixth resource is not in the top 5");
  }
  assert.equal(stored.navTiming.responseStart, 40);
  assert.equal(stored.navTiming.responseEnd, 210);
  assert.equal(stored.navTiming.domContentLoadedEventEnd, 480);
  assert.equal(stored.navTiming.loadEventEnd, 960);
  assert.equal(stored.navTiming.bodyTransferMs, 170);
  assert.equal(stored.navTiming.clientWorkMs, 750);
  assert.equal(stored.navTiming.resources.length, 5);
  assert.deepEqual(
    stored.navTiming.resources.map((r) => [r.name, r.initiatorType, r.startTime, r.duration, r.transferSize]),
    [
      ["https://cdn.example/slow.js", "script", 100, 900, 48211],
      ["https://app.example/api/hold", "fetch", 220, 800, 1204],
      ["https://cdn.example/mid.js", "script", 140, 400, 9000],
      ["https://cdn.example/font.woff", "font", 50, 300, 20000],
      ["https://cdn.example/img.png", "img", 30, 250, 8000],
    ],
  );
  lines.push(logLine);
  lines.push("FAILS as expected: injected over-budget row prints the four nav-timing fields, body transfer 170 ms, client work 750 ms, and the five slowest resources");

  const missing = { ...over, navTiming: undefined, navTimingReason: "page never loaded" };
  const missingLog = formatCrawlLog(missing, 1500);
  const missingBudget = evaluateCrawlRow(missing, { budgetMs: 1500 }).find((x) => /budget/.test(x));
  const missingStored = evidenceFile("missing.jsonl", missing);
  for (const text of [missingLog, missingBudget]) {
    assert.match(text, /nav-timing: n\/a \(page never loaded\)/);
    assert.match(text, /response-received 79 ms/);
    assert.match(text, /edge: 40 ms/);
    assert.doesNotMatch(text, /responseStart \d/);
  }
  assert.equal(missingStored.navTiming, null);
  assert.equal(missingStored.navTimingReason, "page never loaded");
  lines.push(missingLog);
  lines.push("FAILS as expected: missing timing prints nav-timing: n/a (page never loaded)");

  const unnamed = { ...over, navTiming: undefined, navTimingReason: undefined, edgeDurationMs: undefined };
  const unnamedLog = formatCrawlLog(unnamed, 1500);
  assert.match(unnamedLog, /nav-timing: n\/a \(timing entries unavailable\)/);
  assert.match(evaluateCrawlRow(unnamed, { budgetMs: 1500 }).join("\n"), /nav-timing: n\/a \(timing entries unavailable\)/);
  assert.equal(evidenceFile("unnamed.jsonl", unnamed).navTimingReason, "timing entries unavailable");
  lines.push("FAILS as expected: an over-budget row with no timing and no reason prints nav-timing: n/a (timing entries unavailable)");

  const never = {
    ...passed,
    loadFailed: true,
    watchdog: true,
    status: 0,
    text: "",
    idleMs: 30000,
    judgedLoadedMs: 30000,
    responseReceivedMs: null,
    error: 'load threw: watchdog step "goto" exceeded 30000 ms after 30000 ms (role foreman, viewport 390, url /app/jobs/25-031, page.url() http://127.0.0.1/hang)',
  };
  const neverLog = formatCrawlLog(never, 1500);
  const neverFail = evaluateCrawlRow(never, { budgetMs: 1500 }).join("\n");
  const neverStored = evidenceFile("never.jsonl", never);
  assert.match(neverLog, /nav-timing: n\/a \(page never loaded\)/);
  assert.match(neverFail, /nav-timing: n\/a \(page never loaded\)/);
  assert.match(neverLog, /response-received none/);
  assert.match(neverLog, /edge: n\/a/);
  assert.equal(neverStored.navTiming, null);
  assert.equal(neverStored.navTimingReason, "page never loaded");
  lines.push("FAILS as expected: a page that never loaded prints nav-timing: n/a (page never loaded)");

  const onBudget = { ...passed, navTiming: over.navTiming, edgeDurationMs: 40 };
  const onLog = formatCrawlLog(onBudget, 1500);
  const onFails = evaluateCrawlRow(onBudget, { budgetMs: 1500 });
  const onStored = evidenceFile("on-budget.jsonl", onBudget);
  assert.deepEqual(onFails, [], `on-budget row must pass; got ${JSON.stringify(onFails)}`);
  assert.doesNotMatch(onLog, /nav-timing/);
  assert.doesNotMatch(onLog, /responseStart|body transfer|slowest resources|loadEventEnd/);
  assert.doesNotMatch(onLog, /edge:/);
  assert.equal(onStored.navTiming, undefined);
  assert.equal(onStored.navTimingReason, undefined);
  assert.equal(JSON.stringify(onStored).includes("navTiming"), false);
  lines.push(onLog);
  lines.push("passes: an on-budget row prints no nav-timing block and stores none");
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(lines.join("\n\n"));
console.log("nav-timing-mustfail: ok");
