import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb, requireDb } from "@/db";
import { companies, dailyPlans, jobs } from "@/db/schema";
import { formatServerTiming } from "@/server/server-timing";
import { run } from "@/server/assistant/actions";
import { jobRollupSql } from "@/server/cost-rollups";
import { createSandbox } from "@/server/sandbox";
import { seedId } from "@/seed";
import type { CurrentUser } from "@/server/session";

const db = getDb();
const created: string[] = [];

function countStatements(runAction: () => Promise<unknown>) {
  const client = (
    requireDb() as unknown as {
      session: { client: { unsafe: (...args: unknown[]) => unknown } };
    }
  ).session.client;
  const orig = client.unsafe.bind(client);
  let statements = 0;
  client.unsafe = (...args: unknown[]) => {
    statements += 1;
    return orig(...args);
  };
  return runAction()
    .finally(() => {
      client.unsafe = orig;
    })
    .then((value) => ({ value, statements }));
}

function user(companyId: string, role: CurrentUser["role"]): CurrentUser {
  return {
    userId: seedId(companyId, `user:${role}`),
    companyId,
    name: role,
    title: role,
    role,
    companyName: "Summit",
    seededAt: new Date("2026-10-20T17:00:00.000Z"),
    expiresAt: null,
  };
}

describe("server timing header", () => {
  it("is durations and a statement count, with no sql or ids", () => {
    const header = formatServerTiming({
      authMs: 1.4,
      dbMs: 96.2,
      dbStmts: 2,
      revalidateMs: 40.8,
      totalMs: 150.1,
    });
    expect(header).toBe(
      'auth;dur=1, db;dur=96;desc="2", revalidate;dur=41, total;dur=150',
    );
    expect(header).not.toMatch(/select|insert|update|uuid|[0-9a-f]{8}-/i);
  });
});

describe.skipIf(!db)("mutation round trips", () => {
  afterAll(async () => {
    for (const id of created) {
      await db!.delete(companies).where(eq(companies.id, id));
    }
  }, 120_000);

  it("lock, report approve, and change-order approve stay within three statements and keep the money", async () => {
    process.env.V5_SEED_NOW = "2026-10-20T17:00:00.000Z";
    const companyId = await createSandbox();
    created.push(companyId);
    const cedar = seedId(companyId, "job:cedar");
    const before = await jobRollupSql(companyId, cedar);
    expect(before.eacCents).toBe(1_472_078_625);

    const pm = user(companyId, "pm");
    const superintendent = user(companyId, "superintendent");
    const reported = await requireDb()
      .select({ id: dailyPlans.id })
      .from(dailyPlans)
      .where(and(eq(dailyPlans.companyId, companyId), eq(dailyPlans.status, "reported")))
      .limit(1);
    expect(reported).toHaveLength(1);

    const locked = await countStatements(() =>
      run(pm, "Lock period (button)", "progressClaim.lock", { job: "25-031" }),
    );
    expect(locked.statements).toBe(2);

    const approved = await countStatements(() =>
      run(superintendent, "Approve report (button)", "dailyPlan.approve", {
        planId: reported[0]!.id,
        job: "24-118",
      }),
    );
    expect(approved.statements).toBe(3);

    const co = await countStatements(() =>
      run(pm, "Approve CO (button)", "changeOrder.approve", {
        job: "25-031",
        changeOrder: "CO-001",
      }),
    );
    expect(co.statements).toBe(3);

    const after = await jobRollupSql(companyId, cedar);
    expect(after.budgetCents - before.budgetCents).toBe(6_000_000);
    expect(after.eacCents - before.eacCents).toBe(6_000_000);

    const jobRows = await requireDb()
      .select({ id: jobs.id })
      .from(jobs)
      .where(eq(jobs.id, cedar));
    expect(jobRows).toHaveLength(1);
  }, 120_000);
});
