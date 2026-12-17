import { AsyncLocalStorage } from "node:async_hooks";
import dns from "node:dns";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import {
  databaseConnectionString,
  databaseUrlHost,
} from "./database-url";
import { dbPoolMaxFromEnv } from "./pool-config";
import * as schema from "./schema";

export type Db = ReturnType<typeof drizzle<typeof schema>>;

export {
  containsUserinfoLeak,
  databaseConnectionString,
  databaseUrlHost,
  parsePostgresUrl,
} from "./database-url";
export {
  DEFAULT_DB_POOL_MAX,
  PROXY_DB_POOL_MAX,
  DB_POOL_MAX_SOFT_CAP,
  dbPoolMaxFromEnv,
} from "./pool-config";

let db: Db | null = null;
let sqlClient: ReturnType<typeof postgres> | null = null;
let queryCount = 0;
let dnsPreferV4Applied = false;

type DbTrack = { stmts: number; ms: number };
const dbTrack = new AsyncLocalStorage<DbTrack>();

/**
 * Count and time SQL issued while `fn` runs. Concurrent requests keep their
 * own totals. Statement time includes waiting for a pooled connection.
 */
export async function trackDbQueries<T>(
  fn: () => Promise<T>,
): Promise<{ value: T; stmts: number; ms: number }> {
  const box: DbTrack = { stmts: 0, ms: 0 };
  const value = await dbTrack.run(box, fn);
  return { value, stmts: box.stmts, ms: Math.round(box.ms) };
}

/** Count of SQL statements issued through the shared client (tests / perf). */
export function getDbQueryCount() {
  return queryCount;
}

/** Reset the query counter without tearing down the pool. */
export function resetDbQueryCount() {
  queryCount = 0;
}

/**
 * Drop the shared client so the next getDb() rebuilds it (latency options read
 * from env at construct time). Tests only — production keeps the warm singleton.
 */
export async function resetDbClient() {
  if (sqlClient) {
    await sqlClient.end({ timeout: 5 });
  }
  sqlClient = null;
  db = null;
  queryCount = 0;
}

function latencyMs() {
  const raw = process.env.V5_DB_LATENCY_MS;
  if (!raw) return 0;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Busy-wait so the postgres.js ThenableQuery API stays intact. */
function sleepSync(ms: number) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    /* spin */
  }
}

let poolMaxLogged = false;

/**
 * Classify DATABASE_URL without exposing credentials — private Railway
 * networking vs public TCP proxy. Staging must use `${{Postgres.DATABASE_URL}}`
 * (*.railway.internal), not DATABASE_PUBLIC_URL / proxy.rlwy.net.
 */
export function classifyDatabaseUrl(url = process.env.DATABASE_URL): {
  configured: boolean;
  host: string | null;
  /** Private Railway DNS (same-environment Postgres). */
  privateRailway: boolean;
  /** Public TCP proxy — adds RTT/egress on every query. */
  publicProxy: boolean;
  /** Prefer IPv4 for *.railway.internal (Node dual-stack can stall on AAAA). */
  dnsPreferIpv4: boolean;
} {
  if (!url) {
    return {
      configured: false,
      host: null,
      privateRailway: false,
      publicProxy: false,
      dnsPreferIpv4: false,
    };
  }
  // Hostname only — never substring-match the full connection string
  // (CodeQL: Incomplete URL substring sanitization). Never return userinfo.
  const host = databaseUrlHost(url);
  const privateRailway = Boolean(
    host === "railway.internal" || host?.endsWith(".railway.internal"),
  );
  // Suffix / equality on the parsed hostname — not String.includes on the URL.
  const publicProxy = Boolean(
    host &&
      (host === "proxy.rlwy.net" ||
        host.endsWith(".proxy.rlwy.net") ||
        host === "rlwy.net" ||
        host.endsWith(".rlwy.net") ||
        host === "up.railway.app" ||
        host.endsWith(".up.railway.app")),
  );
  return {
    configured: true,
    host,
    privateRailway,
    publicProxy,
    dnsPreferIpv4: privateRailway,
  };
}

function ensureRailwayDns() {
  if (dnsPreferV4Applied) return;
  const kind = classifyDatabaseUrl();
  if (!kind.dnsPreferIpv4) return;
  // Railway private DNS often returns AAAA first; Node can stall before IPv4.
  dns.setDefaultResultOrder("ipv4first");
  dnsPreferV4Applied = true;
}

function wrapClient(client: ReturnType<typeof postgres>) {
  const delay = latencyMs();
  const originalUnsafe = client.unsafe.bind(client);
  // All drizzle-orm/postgres-js queries go through unsafe().
  client.unsafe = ((query: string, params?: unknown, opts?: unknown) => {
    queryCount += 1;
    if (process.env.V5_DB_LOG_QUERIES === "1") {
      const oneLine = String(query).replace(/\s+/g, " ").trim().slice(0, 120);
      console.log(`SQL[${queryCount}] ${oneLine}`);
    }
    // Sync RTT: serializes parallel callers (pessimistic vs real network overlap)
    // but preserves ThenableQuery (.values / transactions).
    if (delay > 0) sleepSync(delay);
    // Drizzle calls unsafe with prepare: false, so every parameterized
    // statement is Parse/Describe then Bind/Execute (two RTTs, and the
    // connection stays busy for both). Cache the statement instead: the
    // first call on a connection describes, later calls are one Bind.
    // Simple-protocol writes pass { simple: true } and must stay unprepared.
    const options = (opts ?? {}) as { simple?: boolean; prepare?: boolean };
    const simple = options.simple === true;
    const track = dbTrack.getStore();
    const started = track ? performance.now() : 0;
    const pending = originalUnsafe(
      query,
      params as never,
      { ...options, prepare: simple ? false : true } as never,
    );
    if (track) {
      track.stmts += 1;
      void Promise.resolve(pending).then(
        () => {
          track.ms += performance.now() - started;
        },
        () => {
          track.ms += performance.now() - started;
        },
      );
    }
    return pending;
  }) as typeof client.unsafe;
  return client;
}

/**
 * Build the shared client. Never passes a raw env URL with unencoded userinfo
 * to postgres.js (Invalid URL embeds the password in the error `input` field).
 */
function openDb(url: string): Db | null {
  const connectionString = databaseConnectionString(url);
  if (!connectionString) {
    // Unparseable — do not call postgres(url); do not log the raw string.
    console.error("[db] DATABASE_URL is not a usable Postgres URL (host redacted)");
    return null;
  }
  ensureRailwayDns();
  const max = dbPoolMaxFromEnv();
  if (!poolMaxLogged) {
    // Secret-free: pool size only — never log DATABASE_URL / userinfo.
    console.info(`[db] postgres pool max=${max}`);
    poolMaxLogged = true;
  }
  try {
    const raw = postgres(connectionString, {
      max,
      // 0 disables the idle and lifetime timers. Recycling a warm pool
      // under a slow link makes the next statement pay a multi-RTT handshake.
      idle_timeout: 0,
      max_lifetime: 0,
      connect_timeout: 10,
      keep_alive: 15,
    });
    // Open every slot now. postgres.js otherwise starts a new TCP session
    // whenever all live connections are busy and `max` is not reached, and
    // that handshake is several RTTs. Queries that arrive during warm-up
    // queue on those connecting sockets instead of opening more.
    const warming: Promise<unknown>[] = [];
    for (let i = 0; i < max; i++) warming.push(raw`select 1`);
    // Static text only. A failed warm (bad password, special characters) must
    // not echo the driver error — that string can carry the user or password.
    void Promise.all(warming).catch(() => {
      console.error("[db] pool warm failed");
    });
    sqlClient = wrapClient(raw);
    db = drizzle(sqlClient, { schema });
    return db;
  } catch (err) {
    // Strip any accidental URL / userinfo from thrown errors before logging.
    const msg = err instanceof Error ? err.message : "connection failed";
    const safe = msg.replace(/postgres(ql)?:\/\/\S+/gi, "postgres://[redacted]");
    console.error(`[db] failed to open pool: ${safe}`);
    sqlClient = null;
    db = null;
    return null;
  }
}

/** Returns the shared Drizzle client, or null when DATABASE_URL is not set. */
export function getDb(): Db | null {
  const url = process.env.DATABASE_URL;
  if (!url) return null;
  if (!db) return openDb(url);
  return db;
}

/** The shared client; throws when DATABASE_URL is missing, for code paths that cannot work without data. */
export function requireDb(): Db {
  const client = getDb();
  if (!client) throw new Error("DATABASE_URL is not set");
  return client;
}

/**
 * A ping for checkHealth, or null when no database is configured.
 * When DATABASE_URL is set but unparseable / open failed, returns a ping that
 * throws so health is degraded/error — not ok/not-configured.
 */
export function dbPing(): (() => Promise<void>) | null {
  const url = process.env.DATABASE_URL;
  if (!url) return null;
  const client = getDb();
  if (!client) {
    return async () => {
      throw new Error("database unavailable");
    };
  }
  return async () => {
    await client.execute(sql`select 1`);
  };
}
