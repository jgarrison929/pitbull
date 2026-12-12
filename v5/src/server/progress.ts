import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { requireDb, type Db } from "@/db";
import {
  costEntries,
  costItemMilestones,
  costItems,
  crews,
  dailyPlanEvents,
  dailyPlanLines,
  dailyPlans,
  milestoneLogs,
  pmPercentLogs,
  progressClaims,
} from "@/db/schema";
import { currentBudgetCents } from "@/lib/budget";
import { pluralCount } from "@/lib/prose";
import {
  laborCents,
  plannedValueCents,
  snapshotClaimPercent,
  type EvMethod,
} from "@/lib/ev";
import { validReportIdempotencyKey } from "@/lib/report-queue";
import {
  recordPlanEvent,
  type PlanActor,
} from "@/server/plan-events";
import { laborRateForPlan, planLaborRateCentsSql } from "@/server/plans";
import { jobRefPredicate } from "@/server/job-ref";
import { getSeedClock } from "@/server/seed-clock";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export type { PlanActor };

/** Per-line actuals for a daily report. Omitted lines fall back to the plan. */
export type ReportLineActual = {
  manHours: number;
  qtyMilli: number;
};

/**
 * Pending (unapproved) qty and labor cents by cost item for `reported` plans on a job.
 * Used on the job page so foreman numbers show as pending until approve.
 */
export async function getApprovalPendingByCostItem(
  companyId: string,
  jobId: string,
): Promise<Record<string, { qtyMilli: number; cents: number }>> {
  const db = requireDb();
  const rows = await db
    .select({
      costItemId: dailyPlanLines.costItemId,
      reportedQtyMilli: dailyPlanLines.reportedQtyMilli,
      reportedHoursTenths: dailyPlanLines.reportedHoursTenths,
      // INNER JOIN crews: crew_id is required after 0019.
      rateCents: planLaborRateCentsSql,
    })
    .from(dailyPlanLines)
    .innerJoin(dailyPlans, eq(dailyPlans.id, dailyPlanLines.planId))
    .innerJoin(crews, eq(crews.id, dailyPlans.crewId))
    .where(
      and(
        eq(dailyPlanLines.companyId, companyId),
        jobRefPredicate(dailyPlans.jobId, companyId, jobId),
        eq(dailyPlans.status, "reported"),
      ),
    );
  const out: Record<string, { qtyMilli: number; cents: number }> = {};
  for (const r of rows) {
    const mh = (r.reportedHoursTenths ?? 0) / 10;
    const qtyMilli = r.reportedQtyMilli ?? 0;
    const cur = out[r.costItemId] ?? { qtyMilli: 0, cents: 0 };
    cur.qtyMilli += qtyMilli;
    cur.cents += laborCents(mh, r.rateCents);
    out[r.costItemId] = cur;
  }
  return out;
}

/** Pending (unapproved) report values per plan line. */
export async function getReportedActualsForPlan(
  companyId: string,
  planId: string,
): Promise<Record<string, ReportLineActual>> {
  const byPlan = await getReportedActualsForPlans(companyId, [planId]);
  return byPlan[planId] ?? {};
}

/**
 * Pending report values for open issued/reported plans on a job.
 * Keyed by job id so the job page can start it with the plan headers
 * instead of waiting for those headers to come back first.
 */
export async function getReportedActualsForOpenPlans(
  companyId: string,
  jobId: string,
  today: string,
): Promise<Record<string, Record<string, ReportLineActual>>> {
  const db = requireDb();
  const lines = await db
    .select({
      id: dailyPlanLines.id,
      planId: dailyPlanLines.planId,
      reportedQtyMilli: dailyPlanLines.reportedQtyMilli,
      reportedHoursTenths: dailyPlanLines.reportedHoursTenths,
    })
    .from(dailyPlanLines)
    .innerJoin(dailyPlans, eq(dailyPlans.id, dailyPlanLines.planId))
    .where(
      and(
        eq(dailyPlanLines.companyId, companyId),
        jobRefPredicate(dailyPlans.jobId, companyId, jobId),
        sql`${dailyPlans.planDate} >= ${today}`,
        inArray(dailyPlans.status, ["issued", "reported"]),
      ),
    );
  const out: Record<string, Record<string, ReportLineActual>> = {};
  for (const l of lines) {
    if (l.reportedHoursTenths == null && l.reportedQtyMilli == null) continue;
    const bucket = out[l.planId] ?? (out[l.planId] = {});
    bucket[l.id] = {
      manHours: (l.reportedHoursTenths ?? 0) / 10,
      qtyMilli: l.reportedQtyMilli ?? 0,
    };
  }
  return out;
}

/**
 * Pending report values for many plans in one query (job page open rail).
 * Query count stays fixed when several issued/reported plans are open.
 */
export async function getReportedActualsForPlans(
  companyId: string,
  planIds: string[],
): Promise<Record<string, Record<string, ReportLineActual>>> {
  const out: Record<string, Record<string, ReportLineActual>> = {};
  for (const id of planIds) out[id] = {};
  if (!planIds.length) return out;
  const db = requireDb();
  const lines = await db
    .select({
      id: dailyPlanLines.id,
      planId: dailyPlanLines.planId,
      reportedQtyMilli: dailyPlanLines.reportedQtyMilli,
      reportedHoursTenths: dailyPlanLines.reportedHoursTenths,
    })
    .from(dailyPlanLines)
    .where(
      and(
        eq(dailyPlanLines.companyId, companyId),
        inArray(dailyPlanLines.planId, planIds),
      ),
    );
  for (const l of lines) {
    if (l.reportedHoursTenths == null && l.reportedQtyMilli == null) continue;
    const bucket = out[l.planId] ?? (out[l.planId] = {});
    bucket[l.id] = {
      manHours: (l.reportedHoursTenths ?? 0) / 10,
      qtyMilli: l.reportedQtyMilli ?? 0,
    };
  }
  return out;
}

/**
 * Foreman report: store pending actuals on plan lines and move to `reported`.
 * Does **not** write cost_entries or installed qty — that happens on approve.
 * Allowed from `issued` (first report) or `reported` (amend before approve).
 */
export async function submitDailyReport(
  companyId: string,
  planId: string,
  actuals: Record<string, ReportLineActual> = {},
  actor: PlanActor,
  now = getSeedClock(),
  idempotencyKey?: string,
) {
  const db = requireDb();
  const namedIds = Object.keys(actuals);
  if (!namedIds.length) {
    return { ok: false as const, reason: "no-lines" as const };
  }
  const replayKey = validReportIdempotencyKey(idempotencyKey);
  return db.transaction(async (tx) => {
    const [plan] = await tx
      .select()
      .from(dailyPlans)
      .where(
        and(eq(dailyPlans.id, planId), eq(dailyPlans.companyId, companyId)),
      )
      .for("update");
    if (!plan) return { ok: false as const, reason: "not-found" as const };
    if (plan.status !== "issued" && plan.status !== "reported") {
      return { ok: false as const, reason: "wrong-status" as const, status: plan.status };
    }
    // Same client key is one report. The plan row lock makes a concurrent
    // replay wait, then see the event this transaction already wrote.
    if (replayKey) {
      const [prior] = await tx
        .select({ id: dailyPlanEvents.id })
        .from(dailyPlanEvents)
        .where(
          and(
            eq(dailyPlanEvents.companyId, companyId),
            eq(dailyPlanEvents.planId, planId),
            eq(dailyPlanEvents.kind, "reported"),
            eq(dailyPlanEvents.detail, replayKey),
          ),
        )
        .limit(1);
      if (prior) {
        return {
          ok: true as const,
          already: true as const,
          reportedMh: 0,
          reportedQtyLines: 0,
          lines: 0,
        };
      }
    }

    const lines = await tx
      .select({ id: dailyPlanLines.id })
      .from(dailyPlanLines)
      .where(
        and(
          eq(dailyPlanLines.companyId, companyId),
          eq(dailyPlanLines.planId, planId),
          inArray(dailyPlanLines.id, namedIds),
        ),
      );

    let reportedMh = 0;
    let reportedQtyLines = 0;
    for (const { id } of lines) {
      const actual = actuals[id]!;
      const hoursTenths = Math.round(actual.manHours * 10);
      await tx
        .update(dailyPlanLines)
        .set({
          reportedHoursTenths: hoursTenths,
          reportedQtyMilli: actual.qtyMilli,
        })
        .where(
          and(
            eq(dailyPlanLines.id, id),
            eq(dailyPlanLines.companyId, companyId),
          ),
        );
      reportedMh += actual.manHours;
      if (actual.qtyMilli > 0) reportedQtyLines += 1;
    }

    await tx
      .update(dailyPlans)
      .set({
        status: "reported",
        returnReason: null,
        returnedAt: null,
        reportedAt: now,
      })
      .where(
        and(eq(dailyPlans.id, planId), eq(dailyPlans.companyId, companyId)),
      );

    await recordPlanEvent(tx, {
      companyId,
      planId,
      kind: "reported",
      actor,
      at: now,
      // Reported events do not show detail in the UI. The key lives here so
      // a replay can find this row without a new column.
      detail: replayKey ?? "",
    });

    return {
      ok: true as const,
      reportedMh,
      reportedQtyLines,
      lines: lines.length,
    };
  });
}

/**
 * @deprecated Use submitDailyReport — kept name for call-site clarity during M3.
 * Does not post cost; stores pending actuals only.
 */
export async function postDailyReport(
  companyId: string,
  planId: string,
  actuals: Record<string, ReportLineActual> = {},
  actor: PlanActor,
  now = getSeedClock(),
  idempotencyKey?: string,
) {
  const result = await submitDailyReport(
    companyId,
    planId,
    actuals,
    actor,
    now,
    idempotencyKey,
  );
  if (!result.ok) {
    return { postedMh: 0, postedQtyLines: 0, lines: 0, ...result };
  }
  if ("already" in result && result.already) {
    return {
      postedMh: 0,
      postedQtyLines: 0,
      lines: 0,
      ok: true as const,
      already: true as const,
    };
  }
  return {
    postedMh: result.reportedMh,
    postedQtyLines: result.reportedQtyLines,
    lines: result.lines,
    ok: true as const,
  };
}

/** Noon UTC on the plan's calendar date — cost entries carry the work day, not approve day. */
export function planDateAsTimestamp(planDate: string): Date {
  return new Date(`${planDate}T12:00:00.000Z`);
}

/**
 * Superintendent approve: post pending hours/qty to cost **once**, dated by plan date.
 * Concurrent double-approve is safe: only one transaction wins the status flip.
 */
export async function approveDailyReport(
  companyId: string,
  planId: string,
  actor: PlanActor,
  now = getSeedClock(),
) {
  const db = requireDb();
  const userId = actor.userId;
  if (!userId) return { ok: false as const, reason: "not-found" as const };
  return db.transaction(async (tx) => {
    const [plan] = await tx
      .select()
      .from(dailyPlans)
      .where(
        and(eq(dailyPlans.id, planId), eq(dailyPlans.companyId, companyId)),
      );
    if (!plan) return { ok: false as const, reason: "not-found" as const };
    if (plan.status === "approved") {
      return {
        ok: true as const,
        already: true as const,
        postedMh: 0,
        postedCents: 0,
        rateCents: 0,
        postedQtyByUnit: {} as Record<string, number>,
        lines: 0,
      };
    }
    if (plan.status !== "reported") {
      return {
        ok: false as const,
        reason: "wrong-status" as const,
        status: plan.status,
      };
    }

    // Claim the approve: only one concurrent call flips reported → approved.
    const claimed = await tx
      .update(dailyPlans)
      .set({
        status: "approved",
        approvedAt: now,
        approvedById: userId,
        returnReason: null,
        returnedAt: null,
      })
      .where(
        and(
          eq(dailyPlans.id, planId),
          eq(dailyPlans.companyId, companyId),
          eq(dailyPlans.status, "reported"),
        ),
      )
      .returning({ id: dailyPlans.id });
    if (!claimed.length) {
      // Lost the race — another approve already posted.
      return {
        ok: true as const,
        already: true as const,
        postedMh: 0,
        postedCents: 0,
        rateCents: 0,
        postedQtyByUnit: {} as Record<string, number>,
        lines: 0,
      };
    }

    await recordPlanEvent(tx, {
      companyId,
      planId,
      kind: "approved",
      actor,
      at: now,
    });

    const rateCents = await laborRateForPlan(tx, planId);
    const entryAt = planDateAsTimestamp(plan.planDate);
    const rows = await tx
      .select({
        line: dailyPlanLines,
        item: costItems,
      })
      .from(dailyPlanLines)
      .innerJoin(costItems, eq(costItems.id, dailyPlanLines.costItemId))
      .where(
        and(
          eq(dailyPlanLines.companyId, companyId),
          eq(dailyPlanLines.planId, planId),
        ),
      );

    let postedMh = 0;
    let postedCents = 0;
    const postedQtyByUnit: Record<string, number> = {};
    const touchedItems = new Set<string>();

    for (const { line, item } of rows) {
      if (line.reportedHoursTenths == null && line.reportedQtyMilli == null) {
        continue;
      }
      const manHours = (line.reportedHoursTenths ?? 0) / 10;
      const qtyMilli = line.reportedQtyMilli ?? 0;

      // Guard: never double-insert for the same plan line.
      const prior = await tx
        .select({ id: costEntries.id })
        .from(costEntries)
        .where(
          and(
            eq(costEntries.companyId, companyId),
            eq(costEntries.sourcePlanLineId, line.id),
          ),
        )
        .limit(1);
      if (prior.length) continue;

      const amount = laborCents(manHours, rateCents);
      await tx.insert(costEntries).values({
        id: randomUUID(),
        companyId,
        costItemId: item.id,
        kind: "labor",
        hoursTenths: Math.round(manHours * 10),
        rateCents,
        amountCents: amount,
        note:
          manHours > 0
            ? `Approved: ${line.activity}`
            : "approved-mh",
        sourcePlanLineId: line.id,
        at: entryAt,
      });
      postedMh += manHours;
      postedCents += amount;

      if (item.evMethod === "units") {
        if (qtyMilli !== 0) {
          await tx
            .update(costItems)
            .set({
              installedQtyMilli: sql`${costItems.installedQtyMilli} + ${qtyMilli}`,
            })
            .where(
              and(
                eq(costItems.id, item.id),
                eq(costItems.companyId, companyId),
              ),
            );
          postedQtyByUnit[item.unit] =
            (postedQtyByUnit[item.unit] ?? 0) + qtyMilli;
        }
        await tx.insert(costEntries).values({
          id: randomUUID(),
          companyId,
          costItemId: item.id,
          kind: "other",
          hoursTenths: qtyMilli,
          amountCents: 0,
          note: "approved-qty",
          sourcePlanLineId: line.id,
          at: entryAt,
        });
      }

      touchedItems.add(item.id);
    }

    for (const itemId of touchedItems) {
      await refreshCostItemActuals(tx, companyId, itemId, now);
    }

    return {
      ok: true as const,
      already: false as const,
      postedMh,
      postedCents,
      rateCents,
      postedQtyByUnit,
      lines: rows.length,
      planDate: plan.planDate,
    };
  });
}

/**
 * Superintendent return: send reported work back to the foreman with a reason.
 * Keeps reported values; posts nothing to cost.
 */
export async function returnDailyReport(
  companyId: string,
  planId: string,
  reason: string,
  actor: PlanActor,
  now = getSeedClock(),
) {
  const why = reason.trim();
  if (!why) return { ok: false as const, reason: "need-reason" as const };
  const db = requireDb();
  return db.transaction(async (tx) => {
    const [plan] = await tx
      .select()
      .from(dailyPlans)
      .where(
        and(eq(dailyPlans.id, planId), eq(dailyPlans.companyId, companyId)),
      );
    if (!plan) return { ok: false as const, reason: "not-found" as const };
    if (plan.status !== "reported") {
      return {
        ok: false as const,
        reason: "wrong-status" as const,
        status: plan.status,
      };
    }
    await tx
      .update(dailyPlans)
      .set({
        status: "issued",
        returnReason: why,
        returnedAt: now,
      })
      .where(
        and(eq(dailyPlans.id, planId), eq(dailyPlans.companyId, companyId)),
      );
    await recordPlanEvent(tx, {
      companyId,
      planId,
      kind: "returned",
      actor,
      detail: why,
      at: now,
    });
    return { ok: true as const, returnReason: why };
  });
}

/**
 * Issue a draft plan to the field. Updates submitted_at and appends a submitted event.
 */
export async function issueDailyPlan(
  companyId: string,
  planId: string,
  actor: PlanActor,
  now = getSeedClock(),
) {
  const db = requireDb();
  return db.transaction(async (tx) => {
    const [plan] = await tx
      .select()
      .from(dailyPlans)
      .where(
        and(eq(dailyPlans.id, planId), eq(dailyPlans.companyId, companyId)),
      );
    if (!plan) return { ok: false as const, reason: "not-found" as const };
    if (plan.status !== "draft") {
      return {
        ok: false as const,
        reason: "wrong-status" as const,
        status: plan.status,
      };
    }
    await tx
      .update(dailyPlans)
      .set({ status: "issued", submittedAt: now })
      .where(
        and(eq(dailyPlans.id, planId), eq(dailyPlans.companyId, companyId)),
      );
    await recordPlanEvent(tx, {
      companyId,
      planId,
      kind: "submitted",
      actor,
      at: now,
    });
    return { ok: true as const };
  });
}

async function refreshCostItemActuals(
  tx: Tx,
  companyId: string,
  costItemId: string,
  asOf: Date,
) {
  const [sum] = await tx
    .select({
      total: sql<number>`coalesce(sum(${costEntries.amountCents}), 0)::bigint`,
    })
    .from(costEntries)
    .where(
      and(
        eq(costEntries.companyId, companyId),
        eq(costEntries.costItemId, costItemId),
      ),
    );
  const [item] = await tx
    .select()
    .from(costItems)
    .where(
      and(eq(costItems.id, costItemId), eq(costItems.companyId, companyId)),
    );
  if (!item) return;
  const plannedCents = plannedValueCents(
    currentBudgetCents(item),
    item.plannedStartOn,
    item.plannedFinishOn,
    asOf,
  );
  await tx
    .update(costItems)
    .set({
      actualCents: Number(sum?.total ?? 0),
      plannedCents,
    })
    .where(eq(costItems.id, costItemId));
}

function asNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return Number(value ?? 0);
}

function asRows<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

type LockItem = {
  id: string;
  evMethod: string;
  unit: string;
  budgetQtyMilli: number;
  installedQtyMilli: number;
  actualCents: number;
  cbLaborCents: number;
  cbMaterialCents: number;
  cbEquipmentCents: number;
  cbSubCents: number;
  plannedStartOn: string;
  plannedFinishOn: string;
};

type LockMilestone = {
  costItemId: string;
  name: string;
  weightMilli: number;
  complete: boolean;
};

type LockLog = {
  costItemId: string;
  percentMilli: number;
  reason: string;
};

type LockLine = { id: string; claimId: string; costItemId: string };

type LockAudit = {
  prompt: string;
  href: string;
  requestedJob: string;
};

/** Quote a value for a simple-protocol query (one round trip, no bind). */
function dollarQuote(value: string): string {
  let tag = "q";
  while (value.includes(`$${tag}$`)) tag += "x";
  return `$${tag}$${value}$${tag}$`;
}

/**
 * Simple protocol: one Query message, one round trip. Parameterized unnamed
 * statements are Parse/Describe then Bind/Execute, and those two legs do not
 * pipeline on a single connection.
 */
async function simpleQuery(query: string): Promise<Record<string, unknown>[]> {
  const client = (
    requireDb() as unknown as {
      session: {
        client: {
          unsafe: (
            query: string,
            params: unknown[],
            options: { simple: boolean },
          ) => Promise<Record<string, unknown>[]>;
        };
      };
    }
  ).session.client;
  return client.unsafe(query, [], { simple: true });
}

/**
 * Lock the open draft progress claim for a job.
 *
 * Two simple-protocol statements: one JSON read, then one data-modifying
 * statement. The write is atomic. Percent math stays in snapshotClaimPercent
 * and plannedValueCents. `jobId` may be the job id or the job number.
 * When `audit` is set, the action-run row is inserted in that same statement.
 */
export async function lockProgressClaim(
  companyId: string,
  jobId: string,
  userId: string,
  nowOrAudit?: Date | LockAudit,
  maybeAudit?: LockAudit,
) {
  const now = nowOrAudit instanceof Date ? nowOrAudit : getSeedClock();
  const audit = nowOrAudit instanceof Date ? maybeAudit : nowOrAudit;
  const companyLit = dollarQuote(companyId);
  const jobLit = dollarQuote(jobId);
  const readRows = await simpleQuery(`
    with target as (
      select id, number, short_name, estimate_status
      from jobs
      where company_id = ${companyLit}::uuid
        and (id::text = ${jobLit} or number = ${jobLit})
    )
    select json_build_object(
      'job', (
        select json_build_object(
          'id', j.id,
          'number', j.number,
          'shortName', j.short_name,
          'estimateStatus', j.estimate_status
        )
        from target j
      ),
      'claim', (
        select json_build_object('id', c.id, 'periodLabel', c.period_label)
        from progress_claims c
        where c.company_id = ${companyLit}::uuid
          and c.job_id = (select id from target)
          and c.status = 'draft'
        order by c.period_label desc
        limit 1
      ),
      'items', coalesce((
        select json_agg(json_build_object(
          'id', i.id,
          'evMethod', i.ev_method,
          'unit', i.unit,
          'budgetQtyMilli', i.budget_qty_milli,
          'installedQtyMilli', i.installed_qty_milli,
          'actualCents', i.actual_cents,
          'cbLaborCents', i.cb_labor_cents,
          'cbMaterialCents', i.cb_material_cents,
          'cbEquipmentCents', i.cb_equipment_cents,
          'cbSubCents', i.cb_sub_cents,
          'plannedStartOn', i.planned_start_on,
          'plannedFinishOn', i.planned_finish_on
        ) order by i.code)
        from cost_items i
        where i.company_id = ${companyLit}::uuid
          and i.job_id = (select id from target)
      ), '[]'::json),
      'milestones', coalesce((
        select json_agg(json_build_object(
          'costItemId', m.cost_item_id,
          'name', m.name,
          'weightMilli', m.weight_milli,
          'complete', m.complete
        ) order by m.sort, m.name)
        from cost_item_milestones m
        join cost_items i on i.id = m.cost_item_id
        where m.company_id = ${companyLit}::uuid
          and i.job_id = (select id from target)
      ), '[]'::json),
      'logs', coalesce((
        select json_agg(json_build_object(
          'costItemId', l.cost_item_id,
          'percentMilli', l.percent_milli,
          'reason', l.reason
        ) order by l.at desc)
        from pm_percent_logs l
        join cost_items i on i.id = l.cost_item_id
        where l.company_id = ${companyLit}::uuid
          and i.job_id = (select id from target)
      ), '[]'::json),
      'lines', coalesce((
        select json_agg(json_build_object(
          'id', l.id,
          'claimId', l.claim_id,
          'costItemId', l.cost_item_id
        ))
        from progress_claim_lines l
        join progress_claims c on c.id = l.claim_id
        where l.company_id = ${companyLit}::uuid
          and c.job_id = (select id from target)
          and c.status = 'draft'
      ), '[]'::json)
    ) as payload
  `);
  const read = readRows[0] as { payload?: unknown } | undefined;
  const rawPayload = read?.payload;
  const payload = (
    typeof rawPayload === "string" ? JSON.parse(rawPayload) : rawPayload
  ) as {
    job: { id: string; number: string; shortName: string; estimateStatus: string } | null;
    claim: { id: string; periodLabel: string } | null;
    items: LockItem[];
    milestones: LockMilestone[];
    logs: LockLog[];
    lines: LockLine[];
  };
  const job = payload?.job ?? null;
  if (!job) return { ok: false as const, reason: "unknown" as const };
  if (job.estimateStatus === "draft") {
    return {
      ok: false as const,
      reason: "draft-estimate" as const,
      shortName: job.shortName,
      number: job.number,
    };
  }
  const claim = payload.claim;
  if (!claim) {
    return {
      ok: false as const,
      reason: "no-draft" as const,
      shortName: job.shortName,
      number: job.number,
    };
  }

  const items = asRows<LockItem>(payload.items).map((item) => ({
    ...item,
    budgetQtyMilli: asNumber(item.budgetQtyMilli),
    installedQtyMilli: asNumber(item.installedQtyMilli),
    actualCents: asNumber(item.actualCents),
    cbLaborCents: asNumber(item.cbLaborCents),
    cbMaterialCents: asNumber(item.cbMaterialCents),
    cbEquipmentCents: asNumber(item.cbEquipmentCents),
    cbSubCents: asNumber(item.cbSubCents),
  }));
  const milestones = asRows<LockMilestone>(payload.milestones).map((m) => ({
    ...m,
    weightMilli: asNumber(m.weightMilli),
    complete: Boolean(m.complete),
  }));
  const logs = asRows<LockLog>(payload.logs).map((l) => ({
    ...l,
    percentMilli: asNumber(l.percentMilli),
  }));
  const lines = asRows<LockLine>(payload.lines);
  const milestonesByItem = new Map<string, LockMilestone[]>();
  for (const milestone of milestones) {
    const list = milestonesByItem.get(milestone.costItemId);
    if (list) list.push(milestone);
    else milestonesByItem.set(milestone.costItemId, [milestone]);
  }
  const latestLogByItem = new Map<string, LockLog>();
  for (const log of logs) {
    if (!latestLogByItem.has(log.costItemId)) latestLogByItem.set(log.costItemId, log);
  }
  const lineByItem = new Map(
    lines.filter((line) => line.claimId === claim.id).map((line) => [line.costItemId, line]),
  );

  const lineUpdates: Record<string, unknown>[] = [];
  const lineInserts: Record<string, unknown>[] = [];
  const itemUpdates: Record<string, unknown>[] = [];
  const nextLines: Record<string, unknown>[] = [];
  const nextLabel = nextPeriodLabel(claim.periodLabel);
  const nextId = randomUUID();

  for (const item of items) {
    const ms = milestonesByItem.get(item.id) ?? [];
    const completeWeight = ms
      .filter((m) => m.complete)
      .reduce((sum, m) => sum + m.weightMilli, 0);
    const latestLog = latestLogByItem.get(item.id);
    const snap = snapshotClaimPercent({
      method: item.evMethod as EvMethod,
      budgetQtyMilli: item.budgetQtyMilli,
      installedQtyMilli: item.installedQtyMilli,
      unit: item.unit,
      milestoneCompleteWeightMilli: completeWeight,
      pmPercentMilli: latestLog?.percentMilli ?? 0,
      milestones: ms.map((m) => ({
        name: m.name,
        weightMilli: m.weightMilli,
        complete: m.complete,
      })),
    });
    const derivation =
      item.evMethod === "pm_percent" && latestLog
        ? `${snap.derivation} — ${latestLog.reason}`
        : snap.derivation;
    const lockedDerivation = `${derivation} (locked ${claim.periodLabel})`;
    const claimedInstalled = item.evMethod === "units" ? item.installedQtyMilli : 0;
    const existing = lineByItem.get(item.id);
    if (existing) {
      lineUpdates.push({
        id: existing.id,
        claimed_percent_milli: snap.percentMilli,
        installed_qty_milli: item.installedQtyMilli,
        derivation,
      });
    } else {
      lineInserts.push({
        id: randomUUID(),
        cost_item_id: item.id,
        claimed_percent_milli: snap.percentMilli,
        installed_qty_milli: item.installedQtyMilli,
        derivation,
      });
    }
    itemUpdates.push({
      id: item.id,
      claimed_percent_milli: snap.percentMilli,
      claimed_installed_qty_milli: claimedInstalled,
      locked_actual_cents: item.actualCents,
      earn_derivation: lockedDerivation,
      planned_cents: plannedValueCents(
        currentBudgetCents(item),
        item.plannedStartOn,
        item.plannedFinishOn,
        now,
      ),
    });
    nextLines.push({
      id: randomUUID(),
      cost_item_id: item.id,
      claimed_percent_milli: snap.percentMilli,
      installed_qty_milli: claimedInstalled,
      derivation: "Draft — will refresh from field on lock",
    });
  }

  const itemIds = items.map((item) => item.id);
  const summary = `Locked ${claim.periodLabel} on ${job.shortName}: ${pluralCount(items.length, "cost code")}. ${nextLabel} is now open as a draft.`;
  const runArgs = audit
    ? {
        requested: audit.requestedJob,
        job: job.number,
        href: audit.href,
      }
    : null;
  const auditCte = audit
    ? `,
    logged_run as (
      insert into action_runs (company_id, user_id, prompt, action, args, summary, created_at)
      select ${companyLit}::uuid, ${dollarQuote(userId)}::uuid, ${dollarQuote(audit.prompt)},
             'progressClaim.lock', ${dollarQuote(JSON.stringify(runArgs))}::jsonb, ${dollarQuote(summary)},
             ${dollarQuote(now.toISOString())}::timestamptz
      where exists (select 1 from locked)
      returning id
    )`
    : "";
  const writtenRows = await simpleQuery(`
    with locked as (
      update progress_claims
      set status = 'locked', locked_at = ${dollarQuote(now.toISOString())}::timestamptz, locked_by_id = ${dollarQuote(userId)}::uuid
      where id = ${dollarQuote(claim.id)}::uuid
        and company_id = ${companyLit}::uuid
        and status = 'draft'
      returning id
    ),
    line_upd as (
      update progress_claim_lines as l
      set claimed_percent_milli = v.claimed_percent_milli,
          installed_qty_milli = v.installed_qty_milli,
          derivation = v.derivation
      from jsonb_to_recordset(${dollarQuote(JSON.stringify(lineUpdates))}::jsonb) as v(
        id uuid,
        claimed_percent_milli bigint,
        installed_qty_milli bigint,
        derivation text
      )
      where l.id = v.id
        and l.company_id = ${companyLit}::uuid
        and exists (select 1 from locked)
      returning l.id
    ),
    line_ins as (
      insert into progress_claim_lines (
        id, company_id, claim_id, cost_item_id,
        claimed_percent_milli, installed_qty_milli, derivation
      )
      select v.id, ${companyLit}::uuid, ${dollarQuote(claim.id)}::uuid, v.cost_item_id,
             v.claimed_percent_milli, v.installed_qty_milli, v.derivation
      from jsonb_to_recordset(${dollarQuote(JSON.stringify(lineInserts))}::jsonb) as v(
        id uuid,
        cost_item_id uuid,
        claimed_percent_milli bigint,
        installed_qty_milli bigint,
        derivation text
      )
      where exists (select 1 from locked)
      returning id
    ),
    item_upd as (
      update cost_items as c
      set claimed_percent_milli = v.claimed_percent_milli,
          claimed_installed_qty_milli = v.claimed_installed_qty_milli,
          locked_actual_cents = v.locked_actual_cents,
          earn_derivation = v.earn_derivation,
          planned_cents = v.planned_cents
      from jsonb_to_recordset(${dollarQuote(JSON.stringify(itemUpdates))}::jsonb) as v(
        id uuid,
        claimed_percent_milli bigint,
        claimed_installed_qty_milli bigint,
        locked_actual_cents bigint,
        earn_derivation text,
        planned_cents bigint
      )
      where c.id = v.id
        and c.company_id = ${companyLit}::uuid
        and exists (select 1 from locked)
      returning c.id
    ),
    stamped as (
      update cost_entries
      set locked_in_at = ${dollarQuote(now.toISOString())}::timestamptz
      where company_id = ${companyLit}::uuid
        and locked_in_at is null
        and cost_item_id in (
          select value::uuid
          from jsonb_array_elements_text(${dollarQuote(JSON.stringify(itemIds))}::jsonb)
        )
        and exists (select 1 from locked)
      returning id
    ),
    next_claim as (
      insert into progress_claims (
        id, company_id, job_id, period_label, status, locked_at, locked_by_id
      )
      select ${dollarQuote(nextId)}::uuid, ${companyLit}::uuid, ${dollarQuote(job.id)}::uuid,
             ${dollarQuote(nextLabel)}, 'draft', null, null
      where exists (select 1 from locked)
      returning id
    ),
    next_lines as (
      insert into progress_claim_lines (
        id, company_id, claim_id, cost_item_id,
        claimed_percent_milli, installed_qty_milli, derivation
      )
      select v.id, ${companyLit}::uuid, ${dollarQuote(nextId)}::uuid, v.cost_item_id,
             v.claimed_percent_milli, v.installed_qty_milli, v.derivation
      from jsonb_to_recordset(${dollarQuote(JSON.stringify(nextLines))}::jsonb) as v(
        id uuid,
        cost_item_id uuid,
        claimed_percent_milli bigint,
        installed_qty_milli bigint,
        derivation text
      )
      where exists (select 1 from next_claim)
      returning id
    )${auditCte}
    select
      (select count(*) from locked) as locked_n,
      (select count(*) from line_upd) as line_upd_n,
      (select count(*) from line_ins) as line_ins_n,
      (select count(*) from item_upd) as item_upd_n,
      (select count(*) from stamped) as stamped_n,
      (select count(*) from next_claim) as next_claim_n,
      (select count(*) from next_lines) as next_lines_n
      ${audit ? ", (select id from logged_run) as run_id" : ""}
  `);
  const written = writtenRows[0] as { locked_n?: unknown; run_id?: unknown } | undefined;
  if (asNumber(written?.locked_n) !== 1) {
    return {
      ok: false as const,
      reason: "no-draft" as const,
      shortName: job.shortName,
      number: job.number,
    };
  }
  return {
    ok: true as const,
    claimId: claim.id,
    periodLabel: claim.periodLabel,
    nextPeriodLabel: nextLabel,
    lines: items.length,
    shortName: job.shortName,
    number: job.number,
    summary,
    ...(audit && written?.run_id
      ? {
          logged: true as const,
          runId: String(written.run_id),
          runArgs,
          createdAt: now.toISOString(),
        }
      : {}),
  };
}

function nextPeriodLabel(current: string) {
  const m = current.match(/Period\s+(\d+)/i);
  const n = m ? Number(m[1]) + 1 : 2;
  return `Period ${n}`;
}

/** Draft claim on the job, if any (for Lock button). */
export async function draftClaimForJob(companyId: string, jobId: string) {
  const db = requireDb();
  const [row] = await db
    .select({ id: progressClaims.id, periodLabel: progressClaims.periodLabel })
    .from(progressClaims)
    .where(
      and(
        eq(progressClaims.companyId, companyId),
        jobRefPredicate(progressClaims.jobId, companyId, jobId),
        eq(progressClaims.status, "draft"),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Record a PM percent-complete entry (who/why). Latest log is the working percent. */
export async function setPmPercent(
  companyId: string,
  costItemId: string,
  userId: string,
  percentMilli: number,
  reason: string,
  now = getSeedClock(),
) {
  const db = requireDb();
  const clamped = Math.max(0, Math.min(1000, Math.round(percentMilli)));
  const why = reason.trim();
  if (!why) return { ok: false as const, reason: "need-reason" as const };
  const [item] = await db
    .select()
    .from(costItems)
    .where(
      and(eq(costItems.id, costItemId), eq(costItems.companyId, companyId)),
    );
  if (!item) return { ok: false as const, reason: "not-found" as const };
  if (item.evMethod !== "pm_percent")
    return { ok: false as const, reason: "wrong-method" as const };
  await db.insert(pmPercentLogs).values({
    id: randomUUID(),
    companyId,
    costItemId,
    userId,
    percentMilli: clamped,
    reason: why,
    at: now,
  });
  return {
    ok: true as const,
    percentMilli: clamped,
    code: item.code,
    description: item.description,
  };
}

/** Set a milestone complete/open and record who/why on its own milestone_logs row. */
export async function setMilestoneComplete(
  companyId: string,
  milestoneId: string,
  complete: boolean,
  userId: string,
  reason?: string,
) {
  const db = requireDb();
  const [row] = await db
    .select({
      ms: costItemMilestones,
      item: costItems,
    })
    .from(costItemMilestones)
    .innerJoin(costItems, eq(costItems.id, costItemMilestones.costItemId))
    .where(
      and(
        eq(costItemMilestones.id, milestoneId),
        eq(costItemMilestones.companyId, companyId),
      ),
    );
  if (!row) return { ok: false as const, reason: "not-found" as const };
  if (row.item.evMethod !== "milestones")
    return { ok: false as const, reason: "wrong-method" as const };
  await db
    .update(costItemMilestones)
    .set({ complete })
    .where(eq(costItemMilestones.id, milestoneId));
  const why =
    reason?.trim() ||
    (complete ? "Marked complete" : "Marked incomplete");
  await db.insert(milestoneLogs).values({
    id: randomUUID(),
    companyId,
    milestoneId,
    costItemId: row.item.id,
    userId,
    complete,
    reason: why,
    at: getSeedClock(),
  });
  return {
    ok: true as const,
    code: row.item.code,
    name: row.ms.name,
    complete,
  };
}

export type SetForecastMethod = "current_budget" | "average_performance";

export function parseForecastMethod(
  raw: string | undefined | null,
): SetForecastMethod | null {
  if (!raw) return null;
  const n = raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (n === "current_budget" || n === "currentbudget") return "current_budget";
  if (
    n === "average_performance" ||
    n === "averageperformance" ||
    n === "avg_performance" ||
    n === "avgperformance"
  ) {
    return "average_performance";
  }
  // Spoken forms without underscores.
  const spoken = raw.trim().toLowerCase();
  if (spoken === "current budget") return "current_budget";
  if (spoken === "average performance") return "average_performance";
  return null;
}

export function forecastMethodLabel(m: SetForecastMethod) {
  return m === "average_performance"
    ? "Average Performance"
    : "Current Budget";
}

/** Set a leaf cost item's EAC forecast method. PM-owned; change is audited via run(). */
export async function setForecastMethod(
  companyId: string,
  costItemId: string,
  method: SetForecastMethod,
) {
  const db = requireDb();
  const [item] = await db
    .select()
    .from(costItems)
    .where(
      and(eq(costItems.id, costItemId), eq(costItems.companyId, companyId)),
    );
  if (!item) return { ok: false as const, reason: "not-found" as const };
  if (!item.isLeaf)
    return { ok: false as const, reason: "not-leaf" as const };
  const previous = (item.forecastMethod ??
    "current_budget") as SetForecastMethod;
  if (previous === method) {
    return {
      ok: true as const,
      code: item.code,
      description: item.description,
      method,
      previous,
      unchanged: true as const,
    };
  }
  await db
    .update(costItems)
    .set({ forecastMethod: method })
    .where(
      and(eq(costItems.id, costItemId), eq(costItems.companyId, companyId)),
    );
  return {
    ok: true as const,
    code: item.code,
    description: item.description,
    method,
    previous,
    unchanged: false as const,
  };
}
