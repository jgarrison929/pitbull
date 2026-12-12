// Freeze-overlap rerun and the stall sampler. No browser. Injected stalls, not a 25 s wait.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateCrawlRow } from "./checks.mjs";
import { formatCrawlLog } from "./page-timing.mjs";
import { formatFreezeReport, FREEZE_RERUN_LOG_NAME, settleCheckRow, STALL_LOG_NAME, STALL_TICK_MS, startStallSampler } from "./stall.mjs";

const lines = [];
const dir = mkdtempSync(path.join(os.tmpdir(), "verify-stall-"));

const good = {
  role: "foreman", width: 390, path: "/app/jobs/25-031", status: 200, final: "/app/jobs/25-031",
  idleMs: 820, judgedLoadedMs: 820, responseReceivedMs: 79, navStartedAt: "2026-12-11T18:00:30.000Z",
  responses4xx5xx: [], consoleErrors: [], pageErrors: [], text: "Cedar Creek bridge. Superintendent notes.",
  overflowPx: 0, emptyHits: [], seededCounts: { costRows: 12, portfolioRows: 0 },
};
const over = {
  ...good,
  idleMs: 22100, judgedLoadedMs: 22100, navStartedAt: "2026-12-11T18:00:01.000Z",
  pendingWait: { name: "networkidle", elapsedMs: 22000 },
};
const freeze = { start: "2026-12-11T18:00:00.000Z", end: "2026-12-11T18:00:25.000Z", durationMs: 25000 };
const passed = { ...good, navStartedAt: "2026-12-11T18:00:26.000Z" };

function evidenceDir(name) {
  return path.join(dir, name);
}

async function settle(row, stalls, rerun, name) {
  let calls = 0;
  const settled = await settleCheckRow(row, {
    stalls,
    budgetMs: 1500,
    evidenceDir: evidenceDir(name),
    rerun: async () => {
      calls += 1;
      return rerun();
    },
  });
  return { settled, calls };
}

try {
  // (a) 25 s overlapping stall, fail once, then pass → PASS with both attempts.
  {
    const { settled, calls } = await settle(over, [freeze], () => passed, "a");
    assert.equal(calls, 1, "exactly one rerun");
    assert.equal(settled.reran, true);
    assert.equal(settled.row.attempts.length, 2);
    assert.equal(settled.row.attempts[0].ok, false);
    assert.equal(settled.row.attempts[1].ok, true);
    assert.deepEqual(settled.row.attempts[0].stall, freeze);
    assert.deepEqual(evaluateCrawlRow(settled.row, { budgetMs: 1500 }), [], "the rerun result counts");
    const text = formatFreezeReport(settled.row).join("\n");
    assert.match(text, /^attempt 1 FAIL foreman@390 \/app\/jobs\/25-031 overlap stall 2026-12-11T18:00:00\.000Z → 2026-12-11T18:00:25\.000Z \(25000 ms\):/m);
    assert.match(text, /22100 ms > 1500 ms budget/);
    assert.match(text, /response-received 79 ms/);
    assert.match(text, /client\/harness 22021 ms/);
    assert.match(text, /edge: n\/a/);
    assert.match(text, /^attempt 2 PASS foreman@390 \/app\/jobs\/25-031: judged-loaded 820 ms$/m);
    assert.match(text, /^PASS foreman@390 \/app\/jobs\/25-031$/m);
    const recorded = readFileSync(path.join(evidenceDir("a"), FREEZE_RERUN_LOG_NAME), "utf8");
    const evidence = JSON.parse(recorded);
    assert.equal(evidence.verdict, "PASS");
    assert.equal(evidence.kind, "budget breach");
    assert.equal(evidence.attempts[0].stall.durationMs, 25000);
    assert.equal(evidence.attempts[0].stall.start, freeze.start);
    assert.equal(evidence.attempts[0].stall.end, freeze.end);
    assert.equal(evidence.attempts[1].ok, true);
    assert.equal(evidence.attempts.length, 2);
    lines.push(text);
    lines.push("FAILS once then PASSes: 25 s overlap, both attempts recorded, rerun counts");
  }

  // A stall of exactly 20 s is long enough to rerun once.
  {
    const stall = { start: "2026-12-11T18:00:00.000Z", end: "2026-12-11T18:00:20.000Z", durationMs: 20000 };
    const { settled, calls } = await settle(over, [stall], () => passed, "boundary");
    assert.equal(calls, 1);
    assert.equal(settled.row.attempts[1].ok, true);
    assert.match(formatFreezeReport(settled.row).join("\n"), /20000 ms/);
    lines.push("passes: a 20 s overlap reruns once");
  }

  // (b) fails twice → FAIL. The second attempt is not rerun again, even though it still overlaps.
  {
    const again = { ...over, navStartedAt: "2026-12-11T18:00:02.000Z", idleMs: 23000, judgedLoadedMs: 23000 };
    const { settled, calls } = await settle(over, [freeze], () => again, "b");
    assert.equal(calls, 1, "never rerun more than once");
    assert.equal(settled.reran, true);
    assert.equal(settled.row.attempts[0].ok, false);
    assert.equal(settled.row.attempts[1].ok, false);
    const text = formatFreezeReport(settled.row).join("\n");
    assert.match(text, /^attempt 1 FAIL /m);
    assert.match(text, /^attempt 2 FAIL /m);
    assert.match(text, /^FAIL foreman@390 \/app\/jobs\/25-031$/m);
    assert.ok(evaluateCrawlRow(settled.row, { budgetMs: 1500 }).some((x) => /23000 ms > 1500 ms budget/.test(x)));
    const evidence = JSON.parse(readFileSync(path.join(evidenceDir("b"), FREEZE_RERUN_LOG_NAME), "utf8"));
    assert.equal(evidence.verdict, "FAIL");
    assert.equal(evidence.attempts.length, 2);
    lines.push("FAILS twice: second failure is a FAIL, no third attempt");
  }

  // (c) no overlapping stall, or an overlap under 20 s → FAIL, no rerun.
  {
    const under = { start: "2026-12-11T18:00:00.000Z", end: "2026-12-11T18:00:19.999Z", durationMs: 19999 };
    const later = { start: "2026-12-11T18:01:00.000Z", end: "2026-12-11T18:01:25.000Z", durationMs: 25000 };
    const watchdog = {
      ...good, loadFailed: true, watchdog: true, status: 0, text: "", idleMs: 30000, judgedLoadedMs: 30000,
      navStartedAt: "2026-12-11T18:00:01.000Z",
      error: 'load threw: watchdog step "goto" exceeded 30000 ms after 30000 ms (role foreman, viewport 390, url /app/jobs/25-031, page.url() http://127.0.0.1/hang)',
    };
    const goto = {
      ...good, loadFailed: true, gotoTimeout: true, status: 0, text: "", idleMs: 30000, judgedLoadedMs: 30000,
      navStartedAt: "2026-12-11T18:00:01.000Z",
      error: "load threw: page.goto: Timeout 30000ms exceeded",
    };
    for (const [name, row, stalls] of [
      ["no-stall", over, []],
      ["under-20s", over, [under]],
      ["no-overlap", over, [later]],
      ["watchdog-under", watchdog, [under]],
      ["goto-under", goto, [under]],
    ]) {
      const { settled, calls } = await settle(row, stalls, () => passed, name);
      assert.equal(calls, 0, `${name} must not rerun`);
      assert.equal(settled.reran, false);
      assert.equal(settled.row.attempts, undefined);
      assert.ok(evaluateCrawlRow(settled.row, { budgetMs: 1500 }).length > 0, `${name} stays a FAIL`);
      assert.throws(() => readFileSync(path.join(evidenceDir(name), FREEZE_RERUN_LOG_NAME), "utf8"));
    }
    // The same watchdog and goto timeout DO rerun when the stall is 25 s, and a pass on attempt 2 counts.
    for (const [name, row] of [["watchdog-25s", watchdog], ["goto-25s", goto]]) {
      const { settled, calls } = await settle(row, [freeze], () => passed, name);
      assert.equal(calls, 1);
      assert.equal(settled.row.attempts.length, 2);
      assert.equal(settled.row.attempts[1].ok, true);
      assert.match(formatFreezeReport(settled.row).join("\n"), /25000 ms/);
      assert.deepEqual(evaluateCrawlRow(settled.row, { budgetMs: 1500 }), []);
    }
    lines.push("FAILS with no rerun: no stall, a stall that misses the row, and an overlap under 20 s (budget, watchdog, goto timeout)");
  }

  // A passing row that overlaps a 25 s stall is not rerun.
  {
    const passingDuring = { ...good, navStartedAt: "2026-12-11T18:00:01.000Z" };
    const { settled, calls } = await settle(passingDuring, [freeze], () => over, "pass-overlap");
    assert.equal(calls, 0);
    assert.equal(settled.reran, false);
    assert.deepEqual(evaluateCrawlRow(settled.row, { budgetMs: 1500 }), []);
    lines.push("passes: a passing row overlapping a 25 s stall is not rerun");
  }

  // Over-budget rows name the edge duration. Missing source → edge: n/a. The response split stays.
  {
    const budgetLine = evaluateCrawlRow(over, { budgetMs: 1500 }).find((x) => /budget/.test(x));
    assert.match(budgetLine, /server\/response 79 ms, client\/harness 22021 ms after the response/);
    assert.match(budgetLine, /edge: n\/a/);
    assert.match(evaluateCrawlRow({ ...over, edgeDurationMs: 40 }, { budgetMs: 1500 }).join("\n"), /edge: 40 ms/);
    assert.match(evaluateCrawlRow({ ...over, edgeDuration: 15 }, { budgetMs: 1500 }).join("\n"), /edge: 15 ms/);
    assert.match(formatCrawlLog(over, 1500), /crawl over-budget foreman@390 \/app\/jobs\/25-031/);
    assert.match(formatCrawlLog(over, 1500), /edge: n\/a/);
    assert.match(formatCrawlLog({ ...over, edgeDurationMs: 40 }, 1500), /edge: 40 ms/);
    assert.doesNotMatch(formatCrawlLog(passed, 1500), /edge:/);
    lines.push("passes: over-budget row prints edge: n/a, or the injected edge duration, beside the response split");
  }

  // (d) the sampler logs an injected 300 ms pause, and a pause under 20 s.
  {
    assert.equal(STALL_TICK_MS, 100);
    let now = Date.parse("2026-12-11T18:00:00.000Z");
    const logPath = path.join(dir, STALL_LOG_NAME);
    const sampler = startStallSampler({ logPath, now: () => now });
    try {
      assert.equal(sampler.tickMs, 100);
      sampler.tick();
      now += 100;
      sampler.tick();
      now += 300;
      const logged = sampler.tick();
      assert.ok(logged, "a 300 ms gap is a stall");
      assert.equal(logged.durationMs, 300);
      assert.equal(logged.start, "2026-12-11T18:00:00.100Z");
      assert.equal(logged.end, "2026-12-11T18:00:00.400Z");
      assert.equal(Date.parse(logged.end) - Date.parse(logged.start), 300);
      assert.ok(logged.durationMs < 20_000, "a pause under 20 s is recorded");
      now += 19000;
      const under = sampler.tick();
      assert.equal(under.durationMs, 19000);
      assert.ok(under.durationMs < 20_000);
    } finally {
      sampler.stop();
    }
    const file = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(file.length, 2);
    assert.equal(file[0].durationMs, 300);
    assert.equal(file[1].durationMs, 19000);
    let high = Date.parse("2026-12-11T19:00:00.000Z");
    const raised = startStallSampler({ logPath: path.join(dir, "stalls-high.jsonl"), thresholdMs: 1000, now: () => high });
    try {
      raised.tick();
      high += 300;
      assert.equal(raised.tick(), null, "300 ms is under a 1000 ms threshold");
      high += 1001;
      assert.equal(raised.tick().durationMs, 1001);
    } finally {
      raised.stop();
    }
    lines.push("FAILS as expected for a silent sampler: injected 300 ms pause is logged, and a 19 s pause is logged too");
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(lines.join("\n\n"));
console.log("stall-mustfail: ok");
