import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb, requireDb } from "@/db";
import { companies, progressClaims } from "@/db/schema";
import { seedId } from "@/seed";
import { lockProgressClaim } from "@/server/progress";
import { createSandbox } from "@/server/sandbox";

const db = getDb();
const created: string[] = [];

/**
 * SQL statements lockProgressClaim sends. A per-code loop was 44.
 * The lock is two simple-protocol statements: one JSON read and one
 * data-modifying write (one round trip each, even through a proxy).
 */
function countLockStatements(
  run: () => Promise<unknown>,
): Promise<{ statements: number; ms: number }> {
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
  const started = performance.now();
  return run()
    .finally(() => {
      client.unsafe = orig;
    })
    .then(() => ({ statements, ms: performance.now() - started }));
}

describe.skipIf(!db)("lockProgressClaim statement budget", () => {
  afterAll(async () => {
    for (const id of created) {
      await db!.delete(companies).where(eq(companies.id, id));
    }
  }, 120_000);

  it("locks Cedar Period 2 in a handful of statements", async () => {
    const companyId = await createSandbox();
    created.push(companyId);
    const jobId = seedId(companyId, "job:cedar");
    const userId = seedId(companyId, "user:executive");

    const { statements, ms } = await countLockStatements(() =>
      lockProgressClaim(companyId, jobId, userId),
    );
    expect(statements).toBe(2);
    expect(ms).toBeLessThan(300);

    const rows = await requireDb()
      .select({
        periodLabel: progressClaims.periodLabel,
        status: progressClaims.status,
      })
      .from(progressClaims)
      .where(eq(progressClaims.jobId, jobId));
    expect(rows).toEqual(
      expect.arrayContaining([
        { periodLabel: "Period 1", status: "locked" },
        { periodLabel: "Period 2", status: "locked" },
        { periodLabel: "Period 3", status: "draft" },
      ]),
    );
  }, 60_000);
});
