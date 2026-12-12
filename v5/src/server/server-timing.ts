import { AsyncLocalStorage } from "node:async_hooks";
import http from "node:http";
import type { ServerResponse } from "node:http";

/**
 * Server-Timing for the three mutating actions. Numbers only: durations in
 * milliseconds and the db statement count. No SQL and no ids.
 *
 * auth     session lookup
 * db       statements issued by the action, and how long they took
 * revalidate  from the end of the action until response headers are sent
 * total    from the HTTP request until those headers
 */

type TimingStore = {
  res: ServerResponse;
  t0: number;
  armed: boolean;
  authMs: number;
  dbMs: number;
  dbStmts: number;
  actionEnd: number;
  stamped: boolean;
};

const requestTiming = new AsyncLocalStorage<TimingStore>();
let latest: TimingStore | null = null;

export function formatServerTiming(parts: {
  authMs: number;
  dbMs: number;
  dbStmts: number;
  revalidateMs: number;
  totalMs: number;
}): string {
  const n = (ms: number) => String(Math.max(0, Math.round(ms)));
  const stmts = String(Math.max(0, Math.round(parts.dbStmts)));
  return [
    `auth;dur=${n(parts.authMs)}`,
    `db;dur=${n(parts.dbMs)};desc="${stmts}"`,
    `revalidate;dur=${n(parts.revalidateMs)}`,
    `total;dur=${n(parts.totalMs)}`,
  ].join(", ");
}

function isActionPost(res: ServerResponse) {
  const req = (res as ServerResponse & {
    req?: { method?: string; headers?: Record<string, string | string[] | undefined> };
  }).req;
  if (!req) return false;
  const header = req.headers?.["next-action"];
  return req.method === "POST" && Boolean(header);
}

function stamp(store: TimingStore, res: ServerResponse) {
  if (store.stamped || !store.armed || res.headersSent) return;
  store.stamped = true;
  if (latest === store) latest = null;
  const now = performance.now();
  const header = formatServerTiming({
    authMs: store.authMs,
    dbMs: store.dbMs,
    dbStmts: store.dbStmts,
    revalidateMs: store.actionEnd > 0 ? now - store.actionEnd : 0,
    totalMs: now - store.t0,
  });
  const prior = res.getHeader("server-timing");
  const priorText = Array.isArray(prior) ? prior.join(", ") : prior == null ? "" : String(prior);
  res.setHeader("Server-Timing", priorText ? `${priorText}, ${header}` : header);
}

/** Call once when the Node server starts. No-ops outside an HTTP request. */
export function installServerTiming() {
  const proto = http.ServerResponse.prototype as ServerResponse & {
    __v5TimingBundle?: string;
  };
  if (proto.__v5TimingBundle === "action") return;
  proto.__v5TimingBundle = "action";
  type Loose = (this: unknown, ...args: unknown[]) => unknown;
  const resProto = http.ServerResponse.prototype as unknown as {
    writeHead: Loose;
    __v5WriteHead?: boolean;
  };
  const origWriteHead = resProto.writeHead;
  resProto.writeHead = function writeHead(this: ServerResponse, ...args: unknown[]) {
    const store = requestTiming.getStore();
    if (store?.armed) stamp(store, this);
    else if (latest && isActionPost(this)) stamp(latest, this);
    return origWriteHead.apply(this, args);
  } as Loose;

  const origEnd = http.ServerResponse.prototype.end as Loose;
  http.ServerResponse.prototype.end = function end(this: ServerResponse, ...args: unknown[]) {
    const store = requestTiming.getStore();
    if (store?.armed) stamp(store, this);
    else if (latest && isActionPost(this)) stamp(latest, this);
    return origEnd.apply(this, args);
  } as typeof http.ServerResponse.prototype.end;

  const serverProto = http.Server.prototype as unknown as { emit: Loose };
  const origEmit = serverProto.emit;
  serverProto.emit = function emit(this: unknown, event: unknown, ...args: unknown[]) {
    if (event === "request") {
      const res = args[1] as ServerResponse | undefined;
      if (res && typeof res.writeHead === "function") {
        const store: TimingStore = {
          res,
          t0: performance.now(),
          armed: false,
          authMs: 0,
          dbMs: 0,
          dbStmts: 0,
          actionEnd: 0,
          stamped: false,
        };
        return requestTiming.run(store, () => origEmit.call(this, event, ...args));
      }
    }
    return origEmit.call(this, event, ...args);
  };
}

export function beginActionTiming() {
  const store = requestTiming.getStore();
  if (store) {
    store.armed = true;
    return;
  }
  latest = {
    res: undefined as unknown as ServerResponse,
    t0: performance.now(),
    armed: true,
    authMs: 0,
    dbMs: 0,
    dbStmts: 0,
    actionEnd: 0,
    stamped: false,
  };
}

if (process.env.NEXT_RUNTIME !== "edge") {
  installServerTiming();
}

function activeStore() {
  return requestTiming.getStore() ?? latest;
}

export function noteAuth(ms: number) {
  const store = activeStore();
  if (store) store.authMs = ms;
}

export function noteDb(stmts: number, ms: number) {
  const store = activeStore();
  if (!store) return;
  store.dbStmts = stmts;
  store.dbMs = ms;
}

export function noteActionEnd() {
  const store = activeStore();
  if (store && store.actionEnd === 0) store.actionEnd = performance.now();
}
