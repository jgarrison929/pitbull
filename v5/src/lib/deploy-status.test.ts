import { afterEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db";
import {
  CI_GATE_CACHE_TTL_MS,
  ciGateRefresh,
  clearCiGateCache,
  formatCiGateLabel,
} from "./ci-gate";
import { getDeployStatus } from "./deploy-status";

afterEach(() => {
  clearCiGateCache();
});

describe("getDeployStatus ci-gate traffic", () => {
  it("does not call GitHub on every status read for the same commit", async () => {
    const fetchFn = vi.fn(async () =>
      Response.json({
        check_runs: [
          { name: "ci-gate", status: "completed", conclusion: "success" },
        ],
      }),
    );
    const full = "0123456789abcdef0123456789abcdef01234567";
    const verifyCommit = "0057a2c9b0e7ffff0057a2c9b0e7ffff0057a2c9";
    const env = {
      RAILWAY_GIT_COMMIT_SHA: full,
      // Force GitHub path (no CI_GATE_RESULT override).
      LAST_VERIFY_AT: "2026-10-20T17:00:00.000Z",
      LAST_VERIFY_COMMIT: verifyCommit,
    };

    // Pass db=null so a developer machine with DATABASE_URL set does not hit Postgres.
    const a = await getDeployStatus(env, fetchFn, null);
    const b = await getDeployStatus(env, fetchFn, null);

    expect(a.ciGate).toBe("pass");
    expect(b.ciGate).toBe("pass");
    expect(a.ciGateStale).toBe(false);
    expect(a.commit).toBe(full);
    expect(a.lastVerifyAt).toBe("2026-10-20T17:00:00.000Z");
    expect(a.lastVerifyCommit).toBe(verifyCommit);
    expect(a.lastVerifyCommit).toHaveLength(40);
    expect(b.lastVerifyCommit).toBe(verifyCommit);
    expect(a.migrations).toBeNull();
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it("exposes null lastVerifyCommit when unset", async () => {
    const status = await getDeployStatus(
      {
        RAILWAY_GIT_COMMIT_SHA: "0123456789abcdef0123456789abcdef01234567",
        CI_GATE_RESULT: "pass",
        LAST_VERIFY_AT: "2026-10-20T17:00:00.000Z",
      },
      vi.fn(),
      null,
    );
    expect(status.lastVerifyAt).toBe("2026-10-20T17:00:00.000Z");
    expect(status.lastVerifyCommit).toBeNull();
    expect(status.migrations).toBeNull();
  });

  it("a stored pass inside the TTL is not stale", async () => {
    const full = "0123456789abcdef0123456789abcdef01234567";
    const observedAt = new Date(Date.now() - 2_000);
    const fetchFn = vi.fn(async () => new Response("down", { status: 503 }));
    const writes: StoredWrite[] = [];
    const status = await getDeployStatus(
      { RAILWAY_GIT_COMMIT_SHA: full },
      fetchFn,
      mockStoredDb({ value: `${full} pass`, updatedAt: observedAt }, writes),
    );
    expect(status.ciGate).toBe("pass");
    expect(status.ciGateStale).toBe(false);
    expect(status.ciGateAgeMs).toBeGreaterThanOrEqual(1_000);
    expect(status.ciGateAgeMs).toBeLessThan(CI_GATE_CACHE_TTL_MS);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
    expect(
      formatCiGateLabel({
        result: status.ciGate,
        stale: status.ciGateStale,
        ageMs: status.ciGateAgeMs,
      }),
    ).toBe("pass");
  });

  it("an old stored pass is served stale, then the background refresh is fresh", async () => {
    const full = "0123456789abcdef0123456789abcdef01234567";
    const observedAt = new Date(Date.now() - CI_GATE_CACHE_TTL_MS - 60_000);
    const fetchFn = vi.fn(async () =>
      Response.json({
        check_runs: [
          { name: "ci-gate", status: "completed", conclusion: "success" },
        ],
      }),
    );
    const writes: StoredWrite[] = [];
    const started = Date.now();
    const status = await getDeployStatus(
      { RAILWAY_GIT_COMMIT_SHA: full },
      fetchFn,
      mockStoredDb({ value: `${full} pass`, updatedAt: observedAt }, writes),
    );
    expect(Date.now() - started).toBeLessThan(200);
    expect(status.ciGate).toBe("pass");
    expect(status.ciGateStale).toBe(true);
    expect(status.ciGateAgeMs).toBeGreaterThanOrEqual(CI_GATE_CACHE_TTL_MS);
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(fetchFn).toHaveBeenCalledWith(
      expect.stringContaining(`/commits/${full}/`),
      expect.anything(),
    );
    expect(
      formatCiGateLabel({
        result: status.ciGate,
        stale: status.ciGateStale,
        ageMs: status.ciGateAgeMs,
      }),
    ).toMatch(/^pass \(stale \d+s\)$/);

    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.value).toBe(`${full} pass`);
    expect(writes[0]!.updatedAt.getTime()).toBeGreaterThan(observedAt.getTime());

    const fresh = await getDeployStatus(
      { RAILWAY_GIT_COMMIT_SHA: full },
      fetchFn,
      mockStoredDb({ value: `${full} pass`, updatedAt: observedAt }, writes),
    );
    expect(fresh.ciGate).toBe("pass");
    expect(fresh.ciGateStale).toBe(false);
    expect(fresh.ciGateAgeMs).toBeLessThan(CI_GATE_CACHE_TTL_MS);
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(
      formatCiGateLabel({
        result: fresh.ciGate,
        stale: fresh.ciGateStale,
        ageMs: fresh.ciGateAgeMs,
      }),
    ).toBe("pass");

    // A second process seeds the row this refresh wrote. Still inside the TTL.
    clearCiGateCache();
    const againWrites: StoredWrite[] = [];
    const again = await getDeployStatus(
      { RAILWAY_GIT_COMMIT_SHA: full },
      fetchFn,
      mockStoredDb(
        { value: writes[0]!.value, updatedAt: writes[0]!.updatedAt },
        againWrites,
      ),
    );
    expect(again.ciGate).toBe("pass");
    expect(again.ciGateStale).toBe(false);
    expect(again.ciGateAgeMs).toBeLessThan(CI_GATE_CACHE_TTL_MS);
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(againWrites).toEqual([]);
  });

  it("CI_GATE_RESULT does not rewrite the stored observation", async () => {
    const full = "0123456789abcdef0123456789abcdef01234567";
    const observedAt = new Date(Date.now() - CI_GATE_CACHE_TTL_MS - 30_000);
    const writes: StoredWrite[] = [];
    const fetchFn = vi.fn();
    const status = await getDeployStatus(
      { RAILWAY_GIT_COMMIT_SHA: full, CI_GATE_RESULT: "pass" },
      fetchFn,
      mockStoredDb({ value: `${full} pass`, updatedAt: observedAt }, writes),
    );
    expect(status.ciGate).toBe("pass");
    expect(status.ciGateStale).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it("a stored pass for a different commit is not this deploy's check", async () => {
    const full = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const other = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const fetchFn = vi.fn(async () =>
      Response.json({
        check_runs: [
          { name: "ci-gate", status: "completed", conclusion: "failure" },
        ],
      }),
    );
    const writes: StoredWrite[] = [];
    const status = await getDeployStatus(
      { RAILWAY_GIT_COMMIT_SHA: full },
      fetchFn,
      mockStoredDb(
        { value: `${other} pass`, updatedAt: new Date() },
        writes,
      ),
    );
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(fetchFn).toHaveBeenCalledWith(
      expect.stringContaining(`/commits/${full}/`),
      expect.anything(),
    );
    expect(status.ciGate).toBe("fail");
    expect(status.ciGateStale).toBe(false);
    expect(writes.map((w) => w.value)).toEqual([`${full} fail`]);
  });

  it("concurrent stale reads share one upstream refresh", async () => {
    const full = "cccccccccccccccccccccccccccccccccccccccc";
    const observedAt = new Date(Date.now() - CI_GATE_CACHE_TTL_MS - 8_000);
    let release!: (response: Response) => void;
    const fetchFn = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const env = { RAILWAY_GIT_COMMIT_SHA: full };
    const db = mockStoredDb(
      { value: `${full} pass`, updatedAt: observedAt },
      [],
    );
    const started = Date.now();
    const results = await Promise.all(
      Array.from({ length: 12 }, () => getDeployStatus(env, fetchFn, db)),
    );
    expect(Date.now() - started).toBeLessThan(300);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    for (const status of results) {
      expect(status.ciGate).toBe("pass");
      expect(status.ciGateStale).toBe(true);
      expect(status.ciGateAgeMs).toBeGreaterThanOrEqual(CI_GATE_CACHE_TTL_MS);
      expect(
        formatCiGateLabel({
          result: status.ciGate,
          stale: status.ciGateStale,
          ageMs: status.ciGateAgeMs,
        }),
      ).toMatch(/^pass \(stale \d+s\)$/);
    }

    release(
      Response.json({
        check_runs: [
          { name: "ci-gate", status: "completed", conclusion: "success" },
        ],
      }),
    );
    await ciGateRefresh(full);
    const fresh = await getDeployStatus(env, fetchFn, db);
    expect(fresh.ciGate).toBe("pass");
    expect(fresh.ciGateStale).toBe(false);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("outage after a stored pass reports stale=true and pass (stale Ns)", async () => {
    const full = "abcdef0123456789abcdef0123456789abcdef01";
    const observedAt = new Date(Date.now() - CI_GATE_CACHE_TTL_MS - 4_000);
    const fetchFn = vi.fn(async () => new Response("down", { status: 503 }));
    const writes: StoredWrite[] = [];
    const db = mockStoredDb(
      { value: `${full} pass`, updatedAt: observedAt },
      writes,
    );
    const env = { RAILWAY_GIT_COMMIT_SHA: full };

    const started = Date.now();
    const status = await getDeployStatus(env, fetchFn, db);
    expect(Date.now() - started).toBeLessThan(200);
    expect(status.ciGate).toBe("pass");
    expect(status.ciGateStale).toBe(true);
    expect(status.ciGateAgeMs).toBeGreaterThanOrEqual(CI_GATE_CACHE_TTL_MS);
    expect(
      formatCiGateLabel({
        result: status.ciGate,
        stale: status.ciGateStale,
        ageMs: status.ciGateAgeMs,
      }),
    ).toMatch(/^pass \(stale \d+s\)$/);

    await vi.waitFor(() => expect(fetchFn).toHaveBeenCalled());
    const again = await getDeployStatus(env, fetchFn, db);
    expect(again.ciGate).toBe("pass");
    expect(again.ciGateStale).toBe(true);
    expect(again.ciGateAgeMs).toBeGreaterThan(0);
    expect(writes).toEqual([]);
    expect(
      formatCiGateLabel({
        result: again.ciGate,
        stale: again.ciGateStale,
        ageMs: again.ciGateAgeMs,
      }),
    ).toMatch(/^pass \(stale \d+s\)$/);
  });
});

type StoredWrite = { value: string; updatedAt: Date };

function mockStoredDb(
  row: { value: string; updatedAt: Date } | null,
  writes?: StoredWrite[],
): Db {
  return {
    select() {
      return {
        from() {
          return {
            where() {
              return {
                limit: async () => (row ? [row] : []),
              };
            },
          };
        },
      };
    },
    async execute() {
      throw new Error("no migrations table");
    },
    insert() {
      if (!writes) {
        throw new Error("stale read must not rewrite ci_gate_latest");
      }
      return {
        values(value: { value: string; updatedAt: Date }) {
          return {
            async onConflictDoUpdate() {
              writes.push({ value: value.value, updatedAt: value.updatedAt });
            },
          };
        },
      };
    },
  } as unknown as Db;
}

