import { describe, expect, it } from "vitest";
import {
  RECENT_MIGRATIONS_LIMIT,
  formatMigrationsCountLabel,
  formatMigrationsLabel,
  journalWhenStrictlyIncreases,
  loadMigrationJournal,
  namesForAppliedRows,
  recentAppliedMigrations,
} from "./applied-migrations";

describe("namesForAppliedRows", () => {
  const journal = [
    { tag: "0000_init", when: 100 },
    { tag: "0001_sandbox_visitor", when: 200 },
  ];

  it("maps created_at to journal tags in order", () => {
    expect(
      namesForAppliedRows(
        [{ created_at: 100 }, { created_at: "200" }],
        journal,
      ),
    ).toEqual(["0000_init", "0001_sandbox_visitor"]);
  });

  it("must-fail: a foreign created_at is never silently dropped or renamed to a real tag", () => {
    const names = namesForAppliedRows([{ created_at: 999 }], journal);
    expect(names).toEqual(["unknown:999"]);
    expect(names.some((n) => journal.some((j) => j.tag === n))).toBe(false);
  });
});

describe("formatMigrationsLabel", () => {
  it("labels not-configured, empty, and joined names", () => {
    expect(formatMigrationsLabel(null)).toBe("not-configured");
    expect(formatMigrationsLabel([])).toBe("(none)");
    expect(formatMigrationsLabel(["0000_init", "0001_sandbox_visitor"])).toBe(
      "0000_init, 0001_sandbox_visitor",
    );
  });

  it("must-fail: unreadable migrations must not look like an empty DB", () => {
    expect(formatMigrationsLabel("unavailable")).toBe("unavailable");
    expect(formatMigrationsLabel("unavailable")).not.toBe("(none)");
    expect(formatMigrationsLabel([])).not.toBe("unavailable");
  });
});

describe("formatMigrationsCountLabel", () => {
  it("keeps special states and counts a readable list", () => {
    expect(formatMigrationsCountLabel(null)).toBe("not-configured");
    expect(formatMigrationsCountLabel("unavailable")).toBe("unavailable");
    expect(formatMigrationsCountLabel([])).toBe("(none)");
    expect(
      formatMigrationsCountLabel(["0000_init", "0001_sandbox_visitor"]),
    ).toBe("2 applied");
  });

  it("must-fail: count label never invents tags or hides unavailable", () => {
    expect(formatMigrationsCountLabel("unavailable")).not.toBe("(none)");
    expect(formatMigrationsCountLabel("unavailable")).not.toMatch(/\d/);
    expect(formatMigrationsCountLabel(["0000_init"])).not.toContain(
      "0000_init",
    );
  });
});

describe("recentAppliedMigrations", () => {
  const tags = [
    "0000_init",
    "0001_sandbox_visitor",
    "0002_plan_line_notes",
    "0003_real_earned_value",
    "0004_claimed_installed_and_milestone_logs",
    "0005_cost_hierarchy",
    "0006_app_settings",
  ];

  it("returns newest first and caps at the glance limit", () => {
    expect(RECENT_MIGRATIONS_LIMIT).toBe(6);
    expect(recentAppliedMigrations(tags)).toEqual([
      "0006_app_settings",
      "0005_cost_hierarchy",
      "0004_claimed_installed_and_milestone_logs",
      "0003_real_earned_value",
      "0002_plan_line_notes",
      "0001_sandbox_visitor",
    ]);
    expect(recentAppliedMigrations(tags, 2)).toEqual([
      "0006_app_settings",
      "0005_cost_hierarchy",
    ]);
  });

  it("passes through null, unavailable, and short lists", () => {
    expect(recentAppliedMigrations(null)).toBeNull();
    expect(recentAppliedMigrations("unavailable")).toBe("unavailable");
    expect(recentAppliedMigrations([])).toEqual([]);
    expect(recentAppliedMigrations(["0000_init", "0001_sandbox_visitor"])).toEqual(
      ["0001_sandbox_visitor", "0000_init"],
    );
  });

  it("must-fail: newest-first slice must not keep apply order or invent tags", () => {
    const recent = recentAppliedMigrations(tags, 3) as string[];
    expect(recent[0]).toBe("0006_app_settings");
    expect(recent).not.toEqual(tags.slice(0, 3));
    expect(recent.every((t) => tags.includes(t))).toBe(true);
  });
});

describe("loadMigrationJournal", () => {
  it("reads every committed v5 migration tag from drizzle/meta/_journal.json", () => {
    const entries = loadMigrationJournal();
    const tags = entries.map((e) => e.tag);
    expect(tags[0]).toBe("0000_init");
    expect(tags).toContain("0012_drop_average_performance");
    expect(tags).toContain("0017_average_performance");
    expect(new Set(tags).size).toBe(tags.length);
  });

  it("journal when values strictly increase with idx", () => {
    const entries = loadMigrationJournal();
    expect(journalWhenStrictlyIncreases(entries)).toBe(true);
    for (let i = 1; i < entries.length; i++) {
      expect(entries[i]!.when).toBeGreaterThan(entries[i - 1]!.when);
      if (
        typeof entries[i]!.idx === "number" &&
        typeof entries[i - 1]!.idx === "number"
      ) {
        expect(entries[i]!.idx).toBeGreaterThan(entries[i - 1]!.idx!);
      }
    }
  });
});

describe("journalWhenStrictlyIncreases", () => {
  it("accepts rising when (and idx) in order", () => {
    expect(
      journalWhenStrictlyIncreases([
        { tag: "a", when: 100, idx: 0 },
        { tag: "b", when: 200, idx: 1 },
        { tag: "c", when: 300, idx: 2 },
      ]),
    ).toBe(true);
  });

  it("must-fail: a lower stamp after a higher one is refused", () => {
    // Mirrors the #726/#728 collision: 0017 @ 1793000000000 then 0018 with a
    // smaller when would be silently skipped by the migrator.
    expect(
      journalWhenStrictlyIncreases([
        { tag: "0017_average_performance", when: 1793000000000, idx: 17 },
        { tag: "0018_daily_plan_events", when: 1792951797052, idx: 18 },
      ]),
    ).toBe(false);
  });

  it("must-fail: equal when values are refused", () => {
    expect(
      journalWhenStrictlyIncreases([
        { tag: "a", when: 100, idx: 0 },
        { tag: "b", when: 100, idx: 1 },
      ]),
    ).toBe(false);
  });

  it("must-fail: non-rising idx is refused when idx is present", () => {
    expect(
      journalWhenStrictlyIncreases([
        { tag: "a", when: 100, idx: 20 },
        { tag: "b", when: 200, idx: 20 },
      ]),
    ).toBe(false);
  });
});
