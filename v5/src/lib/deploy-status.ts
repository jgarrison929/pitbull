import "server-only";
import { eq } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { appSettings } from "@/db/schema";
import {
  listAppliedMigrationNames,
  type AppliedMigrations,
} from "@/lib/applied-migrations";
import { getBuildInfo, type BuildInfo } from "@/lib/build-info";
import {
  ciGateForRequest,
  ciGateRefresh,
  peekCiGate,
  rememberCiGate,
  type CiGatePeek,
  type CiGateResult,
} from "@/lib/ci-gate";
import {
  readLastVerifyAt,
  readLastVerifyCommit,
} from "@/lib/last-verify";

/** One row: `${commit} ${result}`. Shared by every instance so /status does not wait on GitHub. */
const CI_GATE_CACHE_KEY = "ci_gate_latest";

function isStoredResult(value: string): value is CiGateResult {
  return (
    value === "pass" ||
    value === "fail" ||
    value === "pending" ||
    value === "unknown"
  );
}

async function readStoredCiGate(
  db: Db,
  commit: string,
): Promise<{
  result: Exclude<CiGateResult, "unknown">;
  observedAtMs: number | null;
} | null> {
  try {
    const [row] = await db
      .select({ value: appSettings.value, updatedAt: appSettings.updatedAt })
      .from(appSettings)
      .where(eq(appSettings.key, CI_GATE_CACHE_KEY))
      .limit(1);
    if (!row) return null;
    const space = row.value.indexOf(" ");
    if (space < 0) return null;
    const sha = row.value.slice(0, space);
    const result = row.value.slice(space + 1);
    if (sha !== commit || !isStoredResult(result) || result === "unknown") {
      return null;
    }
    const observedAtMs = row.updatedAt
      ? new Date(row.updatedAt).getTime()
      : null;
    return {
      result,
      observedAtMs:
        observedAtMs != null && Number.isFinite(observedAtMs)
          ? observedAtMs
          : null,
    };
  } catch {
    return null;
  }
}

async function writeStoredCiGate(db: Db, commit: string, result: CiGateResult) {
  if (result === "unknown") return;
  try {
    const now = new Date();
    await db
      .insert(appSettings)
      .values({
        key: CI_GATE_CACHE_KEY,
        value: `${commit} ${result}`,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: appSettings.key,
        set: { value: `${commit} ${result}`, updatedAt: now },
      });
  } catch {
    // A cache write must not fail /status.
  }
}

export type DeployStatus = BuildInfo & {
  /** ci-gate check for this commit: pass / fail / pending / unknown */
  ciGate: CiGateResult;
  /** True when ciGate is last-good after a failed or overdue refresh. */
  ciGateStale: boolean;
  /** ms since last successful GitHub observation; null if never observed. */
  ciGateAgeMs: number | null;
  /** ISO timestamp of the last successful verify-v5 run, or null */
  lastVerifyAt: string | null;
  /** Full SHA from that stamp, or null when never recorded */
  lastVerifyCommit: string | null;
  /**
   * Applied drizzle migration tags (e.g. `0000_init`), in order.
   * `null` when DATABASE_URL is unset; `"unavailable"` when the table can't be read;
   * `[]` when readable but none applied.
   */
  migrations: AppliedMigrations;
};

/**
 * True when this read's GitHub refresh is newer than what we already had.
 * `CI_GATE_RESULT` does not touch the cache, so an override is not stored.
 * A failed refresh stays stale and must not reset `updated_at`.
 */
function observedNewer(before: CiGatePeek, after: CiGatePeek): boolean {
  if (!after.fresh || after.fresh.stale || after.fresh.result === "unknown") {
    return false;
  }
  if (before.ageMs == null) return after.ageMs != null;
  return after.ageMs != null && after.ageMs < before.ageMs;
}

/**
 * ci-gate for a page render, keyed to this deploy's commit SHA.
 * Memory and the app_settings row answer without waiting on GitHub. Past the
 * TTL the last result is served stale, with its real age, and one refresh
 * runs in the background. A cold cache waits at most about a second.
 *
 * A successful refresh is written back so the next process does not keep the
 * previous `updatedAt`. A failed refresh keeps the last result, stays stale,
 * and does not rewrite the row — that would reset the age. The write follows
 * the refresh, so a stale response is not held open for it.
 */
async function loadCiGate(
  commit: string,
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch,
  database: Db | null,
) {
  const cached = peekCiGate(commit);
  if (!cached.fresh && !cached.lastGood && database) {
    const stored = await readStoredCiGate(database, commit);
    if (stored) {
      rememberCiGate(commit, stored.result, stored.observedAtMs);
    }
  }
  const before = peekCiGate(commit);
  const gate = await ciGateForRequest(commit, env, fetchFn);
  if (database) {
    const persist = async () => {
      const after = peekCiGate(commit);
      if (!observedNewer(before, after) || !after.fresh) return false;
      await writeStoredCiGate(database, commit, after.fresh.result);
      return true;
    };
    const wrote = await persist();
    const flight = ciGateRefresh(commit);
    if (!wrote && flight) {
      void flight.then(() => persist()).catch(() => {});
    }
  }
  return gate;
}

/** Full /status and /health payload: build + ci-gate + last verify + migrations. */
export async function getDeployStatus(
  env: Record<string, string | undefined> = process.env,
  fetchFn: typeof fetch = fetch,
  /** Override DB for tests; omit to use `getDb()`. */
  db?: Db | null,
): Promise<DeployStatus> {
  const build = getBuildInfo(env);
  const fullSha =
    env.RAILWAY_GIT_COMMIT_SHA ?? env.GIT_COMMIT_SHA ?? build.commit;
  const database = db === undefined ? getDb() : db;
  const [gate, lastVerifyAt, lastVerifyCommit, migrations] = await Promise.all([
    loadCiGate(fullSha, env, fetchFn, database),
    readLastVerifyAt(env),
    readLastVerifyCommit(env),
    listAppliedMigrationNames(database),
  ]);
  return {
    ...build,
    ciGate: gate.result,
    ciGateStale: gate.stale,
    ciGateAgeMs: gate.ageMs,
    lastVerifyAt,
    lastVerifyCommit,
    migrations,
  };
}
