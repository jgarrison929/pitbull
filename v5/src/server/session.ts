import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import { cache } from "react";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { requireDb } from "@/db";
import { companies, sessions, users } from "@/db/schema";
import { seedId } from "@/seed";
import { SANDBOX_TTL_MS } from "./sandbox";

export const SESSION_COOKIE = "pcs_session";
/** A long-lived random id per browser. Only its hash reaches the database. */
export const VISITOR_COOKIE = "pcs_visitor";
const VISITOR_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export type Role = (typeof users.$inferSelect)["role"];

const hash = (token: string) =>
  createHash("sha256").update(token).digest("hex");

/**
 * The action and the re-render it triggers both call getCurrentUser. React's
 * per-request cache does not cover that second render, so the lookup was a
 * second round trip on every lock. Same token within a few seconds is the
 * same sandbox user. Sign-out and role switch drop the entry.
 */
const sessionCache = new Map<string, { user: CurrentUser; at: number }>();
const SESSION_CACHE_MS = 5_000;
/** One entry per signed-in browser. Expired rows are dropped on write; the cap evicts the oldest. */
const SESSION_CACHE_MAX = 256;

function rememberSession(key: string, user: CurrentUser, at: number) {
  for (const [cachedKey, entry] of sessionCache) {
    if (at - entry.at >= SESSION_CACHE_MS) sessionCache.delete(cachedKey);
  }
  if (!sessionCache.has(key) && sessionCache.size >= SESSION_CACHE_MAX) {
    let oldestKey: string | undefined;
    let oldestAt = Infinity;
    for (const [cachedKey, entry] of sessionCache) {
      if (entry.at < oldestAt) {
        oldestAt = entry.at;
        oldestKey = cachedKey;
      }
    }
    if (oldestKey) sessionCache.delete(oldestKey);
  }
  sessionCache.set(key, { user, at });
}

export function dropSessionCache(tokenOrHash: string) {
  sessionCache.delete(tokenOrHash);
  sessionCache.delete(hash(tokenOrHash));
}

/** Reset demo changes seededAt on the same session token. Drop the cached user so the next render reads it. */
export async function invalidateSessionCache() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (token) dropSessionCache(token);
}

export type CurrentUser = {
  userId: string;
  companyId: string;
  name: string;
  title: string;
  role: Role;
  companyName: string;
  seededAt: Date;
  expiresAt: Date | null;
};

/** The signed-in user, or null. The cookie holds a random token; only its hash is stored. */
/** Deduplicated per request with React cache, so layout and page share one lookup. */
export const getCurrentUser = cache(
  async function getCurrentUser(): Promise<CurrentUser | null> {
    // Session validity depends on the clock and the database, so this always runs at request time.
    await connection();
    const token = (await cookies()).get(SESSION_COOKIE)?.value;
    if (!token) return null;
    const key = hash(token);
    const cached = sessionCache.get(key);
    if (cached) {
      if (Date.now() - cached.at < SESSION_CACHE_MS) return cached.user;
      sessionCache.delete(key);
    }
    const db = requireDb();
    const [row] = await db
      .select({
        userId: users.id,
        companyId: companies.id,
        name: users.name,
        title: users.title,
        role: users.role,
        companyName: companies.name,
        seededAt: companies.seededAt,
        expiresAt: companies.expiresAt,
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .innerJoin(companies, eq(companies.id, sessions.companyId))
      .where(
        and(eq(sessions.id, hash(token)), gt(sessions.expiresAt, sql`now()`)),
      )
      .limit(1);
    if (!row) {
      sessionCache.delete(key);
      return null;
    }
    rememberSession(key, row, Date.now());
    return row;
  },
);

export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}

/** Signs the visitor in as the seeded user for `role` in `companyId`, replacing any earlier session. */
export async function startSession(
  companyId: string,
  role: Role,
  now = new Date(),
) {
  const db = requireDb();
  const jar = await cookies();
  const previous = jar.get(SESSION_COOKIE)?.value;
  if (previous) {
    dropSessionCache(previous);
    await db.delete(sessions).where(eq(sessions.id, hash(previous)));
  }
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + SANDBOX_TTL_MS);
  await db.insert(sessions).values({
    id: hash(token),
    userId: seedId(companyId, `user:${role}`),
    companyId,
    expiresAt,
  });
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  });
}

export async function endSession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) {
    dropSessionCache(token);
    await requireDb()
      .delete(sessions)
      .where(eq(sessions.id, hash(token)));
  }
  jar.delete(SESSION_COOKIE);
}

/** This browser's visitor hash, setting the cookie on first sign-in. Call only from a server action. */
export async function visitorHash(now = new Date()) {
  const jar = await cookies();
  let token = jar.get(VISITOR_COOKIE)?.value;
  if (!token) {
    token = randomBytes(32).toString("base64url");
    jar.set(VISITOR_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      expires: new Date(now.getTime() + VISITOR_TTL_MS),
    });
  }
  return hash(token);
}
