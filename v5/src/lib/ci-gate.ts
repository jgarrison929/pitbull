import { after } from "next/server";

/** Looks up the GitHub Actions `ci-gate` check for a commit. Public repos need no token. */

export type CiGateResult = "pass" | "fail" | "pending" | "unknown";

export type CiGateObservation = {
  result: CiGateResult;
  /**
   * True when this value is last-good because the refresh failed, or the
   * last observation's age is unknown. A successful refresh is not stale,
   * even when the previous observation was past the TTL.
   */
  stale: boolean;
  /** ms since last successful GitHub observation; null if never observed. */
  ageMs: number | null;
};

/** /status copy. Stale with a known age is `pass (stale Ns)`. */
export function formatCiGateLabel(gate: {
  result: CiGateResult;
  stale: boolean;
  ageMs: number | null;
}): string {
  const label =
    gate.result === "pass" || gate.result === "fail" || gate.result === "pending"
      ? gate.result
      : "unknown";
  if (!gate.stale) return label;
  if (gate.ageMs == null) return `${label} (stale)`;
  return `${label} (stale ${Math.round(gate.ageMs / 1000)}s)`;
}

const DEFAULT_REPO = "jgarrison929/pitbull";

/** Server-side TTL so /health and /status do not hit GitHub on every request. */
export const CI_GATE_CACHE_TTL_MS = 5 * 60 * 1000;

/** After a GitHub transport/API error (or unknown), retry sooner. */
export const CI_GATE_ERROR_TTL_MS = 20_000;

/**
 * Cold start, when nothing has been observed yet. The response waits at most
 * this long for the first lookup, then renders unknown. A cached observation
 * is never held for this wait.
 */
export const CI_GATE_COLD_WAIT_MS = 1_000;

type CheckRunsResponse = {
  check_runs?: Array<{
    name: string;
    status: string;
    conclusion: string | null;
  }>;
};

type CacheEntry = {
  result: CiGateResult;
  expiresAt: number;
  stale: boolean;
  /** Last successful (non-error) observation — used for stale-while-error. */
  lastGood?: CiGateResult;
  /** Wall time when lastGood was observed from GitHub. */
  lastGoodAt?: number;
};

type LookupOutcome =
  | { kind: "ok"; result: CiGateResult }
  | { kind: "error" };

const cache = new Map<string, CacheEntry>();

type Flight = {
  promise: Promise<CiGateObservation>;
  startedAt: number;
};

/** One in-flight lookup per commit so a refresh does not stampede GitHub. */
const inflight = new Map<string, Flight>();

/**
 * Bumped when the cache is cleared so a refresh that is already in flight
 * cannot write back into a cache a test (or a new process) just dropped.
 */
let epoch = 0;

/** Test helper: drop cached lookups and in-flight work between cases. */
export function clearCiGateCache(): void {
  epoch += 1;
  cache.clear();
  inflight.clear();
}

/** The refresh already running for this commit, if any. Does not start one. */
export function ciGateRefresh(
  commit: string,
): Promise<CiGateObservation> | null {
  return inflight.get(commit)?.promise ?? null;
}

function observationFromEntry(
  entry: CacheEntry,
  now: number,
): CiGateObservation {
  return {
    result: entry.result,
    stale: entry.stale,
    ageMs:
      entry.lastGoodAt === undefined ? null : Math.max(0, now - entry.lastGoodAt),
  };
}

/**
 * Maps a GitHub check-run for `ci-gate` onto a short result.
 * Env override `CI_GATE_RESULT` wins (local/e2e); otherwise fetches GitHub
 * (cached per commit for {@link CI_GATE_CACHE_TTL_MS}).
 */
export async function resolveCiGate(
  commit: string,
  env: Record<string, string | undefined> = process.env,
  fetchFn: typeof fetch = fetch,
  now: () => number = Date.now,
): Promise<CiGateObservation> {
  const override = env.CI_GATE_RESULT?.trim().toLowerCase();
  if (
    override === "pass" ||
    override === "fail" ||
    override === "pending" ||
    override === "unknown"
  ) {
    return { result: override, stale: false, ageMs: 0 };
  }
  return fetchCiGate(commit, env, fetchFn, now);
}

export type CiGatePeek = {
  /** Set when the in-memory entry is still inside its TTL. */
  fresh: CiGateObservation | null;
  /** Last confirmed result, including after the TTL, so a page can answer without waiting on GitHub. */
  lastGood: CiGateResult | null;
  ageMs: number | null;
};

/** Read the in-memory observation. Does not call GitHub. */
export function peekCiGate(
  commit: string,
  now: () => number = Date.now,
): CiGatePeek {
  const hit = cache.get(commit);
  const t = now();
  if (!hit) return { fresh: null, lastGood: null, ageMs: null };
  const ageMs =
    hit.lastGoodAt === undefined ? null : Math.max(0, t - hit.lastGoodAt);
  const lastGood =
    hit.lastGood && hit.lastGood !== "unknown" ? hit.lastGood : null;
  if (hit.expiresAt > t) {
    return { fresh: observationFromEntry(hit, t), lastGood, ageMs };
  }
  return { fresh: null, lastGood, ageMs };
}

/**
 * Remember a persisted observation so a cold process can answer without
 * waiting on GitHub. Does not replace an in-memory entry. `observedAtMs`
 * null means the age is unknown, so the next read is already overdue.
 */
export function rememberCiGate(
  commit: string,
  result: Exclude<CiGateResult, "unknown">,
  observedAtMs: number | null,
  now: () => number = Date.now,
): void {
  if (!commit || commit === "unknown") return;
  if (cache.has(commit)) return;
  const t = now();
  cache.set(commit, {
    result,
    expiresAt: observedAtMs == null ? t - 1 : observedAtMs + CI_GATE_CACHE_TTL_MS,
    stale: false,
    lastGood: result,
    lastGoodAt: observedAtMs ?? undefined,
  });
}

/**
 * Runs `task` only after the current response has finished.
 *
 * Starting the GitHub fetch during the render keeps Next's /status stream
 * open until that fetch settles (about 5s when the upstream hangs). `after`
 * waits for the response `close` event, then runs the task. Outside a
 * request (unit tests) there is no response to detach from, so the task
 * starts immediately.
 */
function scheduleDetached(task: () => Promise<void>): void {
  const run = () => {
    void task().catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[ci-gate] background refresh failed: ${message}`);
    });
  };
  try {
    after(() => {
      run();
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("outside a request scope")) {
      run();
      return;
    }
    console.error(`[ci-gate] background refresh failed: ${message}`);
  }
}

/**
 * Page path for /status and /health.
 *
 * A fresh cache entry is returned as-is. Past the TTL, the last observation
 * is returned immediately, marked stale with its real age. The refresh is
 * not started until the response has closed, and only one runs at a time.
 *
 * With no observation yet, the first lookup is awaited for at most
 * {@link CI_GATE_COLD_WAIT_MS}. If it has not landed, the response is
 * unknown and the lookup keeps running. The next read sees the result
 * when that lookup finishes. Concurrent callers share the one lookup.
 */
export async function ciGateForRequest(
  commit: string,
  env: Record<string, string | undefined> = process.env,
  fetchFn: typeof fetch = fetch,
  now: () => number = Date.now,
  onSettled?: (observation: CiGateObservation) => Promise<void> | void,
): Promise<CiGateObservation> {
  const override = env.CI_GATE_RESULT?.trim().toLowerCase();
  if (
    override === "pass" ||
    override === "fail" ||
    override === "pending" ||
    override === "unknown"
  ) {
    return { result: override, stale: false, ageMs: 0 };
  }
  const peeked = peekCiGate(commit, now);
  if (peeked.fresh) return peeked.fresh;

  if (peeked.lastGood) {
    const stale = {
      result: peeked.lastGood,
      stale: true,
      ageMs: peeked.ageMs,
    };
    // Do not call fetch, and do not touch its promise, while rendering.
    scheduleDetached(async () => {
      const observation = await beginRefresh(commit, env, fetchFn, now).promise;
      if (onSettled) await onSettled(observation);
    });
    return stale;
  }

  const flight = beginRefresh(commit, env, fetchFn, now);
  const elapsed = Math.max(0, now() - flight.startedAt);
  const remaining = CI_GATE_COLD_WAIT_MS - elapsed;
  if (remaining <= 0) {
    return { result: "unknown", stale: false, ageMs: null };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), remaining);
  });
  try {
    const outcome = await Promise.race([
      flight.promise.then((obs) => ({ kind: "done" as const, obs })),
      timeout.then(() => ({ kind: "timeout" as const })),
    ]);
    if (outcome.kind === "done") {
      if (onSettled) await onSettled(outcome.obs);
      return outcome.obs;
    }
    scheduleDetached(async () => {
      const observation = await flight.promise;
      if (onSettled) await onSettled(observation);
    });
    return { result: "unknown", stale: false, ageMs: null };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function fetchCiGate(
  commit: string,
  env: Record<string, string | undefined> = process.env,
  fetchFn: typeof fetch = fetch,
  now: () => number = Date.now,
): Promise<CiGateObservation> {
  if (!commit || commit === "unknown") {
    return { result: "unknown", stale: false, ageMs: null };
  }

  const t = now();
  const hit = cache.get(commit);
  if (hit && hit.expiresAt > t) return observationFromEntry(hit, t);

  return beginRefresh(commit, env, fetchFn, now).promise;
}

function beginRefresh(
  commit: string,
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch,
  now: () => number,
): Flight {
  const existing = inflight.get(commit);
  if (existing) return existing;
  const startedAt = now();
  const promise = refreshCiGate(commit, env, fetchFn, now).finally(() => {
    if (inflight.get(commit)?.promise === promise) inflight.delete(commit);
  });
  // The page returns before this settles. A rejection must not become
  // an unhandled rejection. Awaiters still see the original failure.
  void promise.catch(() => {});
  const flight: Flight = { promise, startedAt };
  inflight.set(commit, flight);
  return flight;
}

async function refreshCiGate(
  commit: string,
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch,
  now: () => number,
): Promise<CiGateObservation> {
  const myEpoch = epoch;
  const t = now();
  const prev = cache.get(commit);
  const outcome = await lookupCiGate(commit, env, fetchFn);
  if (myEpoch !== epoch) {
    return { result: "unknown", stale: false, ageMs: null };
  }

  if (outcome.kind === "error") {
    const kept = prev?.lastGood;
    // Prefer last good over flipping to unknown under traffic / rate limits.
    if (kept && kept !== "unknown") {
      const entry: CacheEntry = {
        result: kept,
        expiresAt: t + CI_GATE_ERROR_TTL_MS,
        stale: true,
        lastGood: kept,
        lastGoodAt: prev?.lastGoodAt,
      };
      cache.set(commit, entry);
      return observationFromEntry(entry, t);
    }
    // Never cache unknown for the full success TTL.
    const entry: CacheEntry = {
      result: "unknown",
      expiresAt: t + CI_GATE_ERROR_TTL_MS,
      stale: false,
      lastGood: prev?.lastGood,
      lastGoodAt: prev?.lastGoodAt,
    };
    cache.set(commit, entry);
    return observationFromEntry(entry, t);
  }

  const result = outcome.result;
  // Successful HTTP but unknown/pending/fail/pass — unknown still uses short TTL
  // so we do not lock "unknown" for 5 minutes after a transient empty check list.
  const ttl =
    result === "unknown" ? CI_GATE_ERROR_TTL_MS : CI_GATE_CACHE_TTL_MS;
  const lastGood = result === "unknown" ? prev?.lastGood : result;
  const lastGoodAt =
    result === "unknown" ? prev?.lastGoodAt : t;
  const entry: CacheEntry = {
    result,
    expiresAt: t + ttl,
    stale: false,
    lastGood,
    lastGoodAt,
  };
  cache.set(commit, entry);
  return observationFromEntry(entry, t);
}

async function lookupCiGate(
  commit: string,
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch,
): Promise<LookupOutcome> {
  const repo = env.GITHUB_REPOSITORY ?? DEFAULT_REPO;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "pitbull-v5-status",
  };
  const token = env.GITHUB_TOKEN ?? env.GH_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;

  try {
    const origin = (env.CI_GATE_API_ORIGIN ?? "https://api.github.com").replace(
      /\/$/,
      "",
    );
    const url = `${origin}/repos/${repo}/commits/${encodeURIComponent(commit)}/check-runs?check_name=ci-gate&filter=latest&per_page=5`;
    const res = await fetchFn(url, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return { kind: "error" };
    const body = (await res.json()) as CheckRunsResponse;
    const run =
      body.check_runs?.find((r) => r.name === "ci-gate") ??
      body.check_runs?.[0];
    if (!run) return { kind: "ok", result: "unknown" };
    if (run.status !== "completed") return { kind: "ok", result: "pending" };
    if (run.conclusion === "success") return { kind: "ok", result: "pass" };
    if (
      run.conclusion === "failure" ||
      run.conclusion === "cancelled" ||
      run.conclusion === "timed_out" ||
      run.conclusion === "startup_failure" ||
      run.conclusion === "action_required"
    ) {
      return { kind: "ok", result: "fail" };
    }
    return { kind: "ok", result: "unknown" };
  } catch {
    return { kind: "error" };
  }
}
