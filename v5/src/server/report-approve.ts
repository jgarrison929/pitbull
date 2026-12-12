import "server-only";
import { randomUUID } from "node:crypto";
import { currentBudgetCents } from "@/lib/budget";
import { CREW_RATE_EXPAND_DEFAULT_CENTS } from "@/lib/crew-rates";
import { laborCents, plannedValueCents } from "@/lib/ev";
import type { PlanActor } from "@/server/plan-events";
import {
  asNumber,
  dollarQuote,
  jsonField,
  simpleQuery,
} from "@/server/simple-query";
import { getSeedClock } from "@/server/seed-clock";

/** Noon UTC on the plan's calendar date — cost entries carry the work day, not approve day. */
export function planDateAsTimestamp(planDate: string): Date {
  return new Date(`${planDate}T12:00:00.000Z`);
}

type ReportLine = {
  lineId: string;
  activity: string;
  reportedHoursTenths: number | null;
  reportedQtyMilli: number | null;
  itemId: string;
  evMethod: string;
  unit: string;
  cbLaborCents: number;
  cbMaterialCents: number;
  cbEquipmentCents: number;
  cbSubCents: number;
  plannedStartOn: string;
  plannedFinishOn: string;
};

type ReportRead = {
  plan: {
    id: string;
    status: string;
    planDate: string;
    rateCents: number;
    crew: string;
    jobNumber: string;
    shortName: string;
  } | null;
  lines: ReportLine[];
  priors: string[];
};

const emptyPosted = {
  postedMh: 0,
  postedCents: 0,
  rateCents: 0,
  postedQtyByUnit: {} as Record<string, number>,
  lines: 0,
};

/**
 * Superintendent approve: post pending hours and quantities to cost once.
 * Two simple-protocol statements on the success path (one read, one guarded
 * write). The status flip is the claim: a second approve inserts nothing.
 */
export async function approveDailyReport(
  companyId: string,
  planId: string,
  actor: PlanActor,
  now = getSeedClock(),
  expectJob?: string,
) {
  const userId = actor.userId;
  if (!userId) return { ok: false as const, reason: "not-found" as const };
  const companyLit = dollarQuote(companyId);
  const planLit = dollarQuote(planId);
  const readRows = await simpleQuery(`
    with p as (
      select pl.id, pl.status, pl.plan_date,
             coalesce(cr.labor_rate_cents, ${CREW_RATE_EXPAND_DEFAULT_CENTS}) as rate_cents,
             coalesce(cr.name, '') as crew,
             j.number as job_number,
             j.short_name
      from daily_plans pl
      join jobs j on j.id = pl.job_id
      left join crews cr on cr.id = pl.crew_id
      where pl.id = ${planLit}::uuid
        and pl.company_id = ${companyLit}::uuid
    )
    select json_build_object(
      'plan', (
        select json_build_object(
          'id', p.id,
          'status', p.status,
          'planDate', p.plan_date,
          'rateCents', p.rate_cents,
          'crew', p.crew,
          'jobNumber', p.job_number,
          'shortName', p.short_name
        )
        from p
      ),
      'lines', coalesce((
        select json_agg(json_build_object(
          'lineId', l.id,
          'activity', l.activity,
          'reportedHoursTenths', l.reported_hours_tenths,
          'reportedQtyMilli', l.reported_qty_milli,
          'itemId', i.id,
          'evMethod', i.ev_method,
          'unit', i.unit,
          'cbLaborCents', i.cb_labor_cents,
          'cbMaterialCents', i.cb_material_cents,
          'cbEquipmentCents', i.cb_equipment_cents,
          'cbSubCents', i.cb_sub_cents,
          'plannedStartOn', i.planned_start_on,
          'plannedFinishOn', i.planned_finish_on
        ) order by l.sort)
        from daily_plan_lines l
        join cost_items i on i.id = l.cost_item_id
        where l.plan_id = (select id from p)
          and l.company_id = ${companyLit}::uuid
      ), '[]'::json),
      'priors', coalesce((
        select json_agg(distinct e.source_plan_line_id)
        from cost_entries e
        where e.company_id = ${companyLit}::uuid
          and e.source_plan_line_id in (
            select l.id from daily_plan_lines l
            where l.plan_id = (select id from p)
          )
      ), '[]'::json)
    ) as payload
  `);
  const payload = jsonField<ReportRead>(readRows[0]?.payload);
  const plan = payload?.plan ?? null;
  if (!plan) return { ok: false as const, reason: "not-found" as const };
  if (expectJob && plan.jobNumber !== expectJob) {
    return { ok: false as const, reason: "not-found" as const };
  }
  const identity = {
    crew: plan.crew,
    shortName: plan.shortName,
    number: plan.jobNumber,
    planDate: String(plan.planDate).slice(0, 10),
  };
  if (plan.status === "approved") {
    return { ok: true as const, already: true as const, ...emptyPosted, ...identity };
  }
  if (plan.status !== "reported") {
    return {
      ok: false as const,
      reason: "wrong-status" as const,
      status: plan.status,
      ...identity,
    };
  }

  const lines = (Array.isArray(payload.lines) ? payload.lines : []).map((line) => ({
    ...line,
    reportedHoursTenths:
      line.reportedHoursTenths == null ? null : asNumber(line.reportedHoursTenths),
    reportedQtyMilli:
      line.reportedQtyMilli == null ? null : asNumber(line.reportedQtyMilli),
    cbLaborCents: asNumber(line.cbLaborCents),
    cbMaterialCents: asNumber(line.cbMaterialCents),
    cbEquipmentCents: asNumber(line.cbEquipmentCents),
    cbSubCents: asNumber(line.cbSubCents),
    plannedStartOn: String(line.plannedStartOn).slice(0, 10),
    plannedFinishOn: String(line.plannedFinishOn).slice(0, 10),
  }));
  const priors = new Set(
    (Array.isArray(payload.priors) ? payload.priors : []).map((id) => String(id)),
  );
  const rateCents = asNumber(plan.rateCents);
  const entryAt = planDateAsTimestamp(identity.planDate).toISOString();
  const laborRows: Record<string, unknown>[] = [];
  const qtyRows: Record<string, unknown>[] = [];
  const bumpRows: Record<string, unknown>[] = [];
  const touched = new Map<string, ReportLine>();

  for (const line of lines) {
    if (line.reportedHoursTenths == null && line.reportedQtyMilli == null) continue;
    if (priors.has(line.lineId)) continue;
    const manHours = (line.reportedHoursTenths ?? 0) / 10;
    const qtyMilli = line.reportedQtyMilli ?? 0;
    const amount = laborCents(manHours, rateCents);
    laborRows.push({
      id: randomUUID(),
      line_id: line.lineId,
      cost_item_id: line.itemId,
      hours_tenths: Math.round(manHours * 10),
      rate_cents: rateCents,
      amount_cents: amount,
      note: manHours > 0 ? `Approved: ${line.activity}` : "approved-mh",
    });
    if (line.evMethod === "units") {
      qtyRows.push({
        id: randomUUID(),
        line_id: line.lineId,
        cost_item_id: line.itemId,
        hours_tenths: qtyMilli,
      });
      if (qtyMilli !== 0) {
        bumpRows.push({
          line_id: line.lineId,
          cost_item_id: line.itemId,
          qty_milli: qtyMilli,
          unit: line.unit,
        });
      }
    }
    touched.set(line.itemId, line);
  }

  const itemRows = [...touched.values()].map((line) => ({
    id: line.itemId,
    planned_cents: plannedValueCents(
      currentBudgetCents({
        cbLaborCents: line.cbLaborCents,
        cbMaterialCents: line.cbMaterialCents,
        cbEquipmentCents: line.cbEquipmentCents,
        cbSubCents: line.cbSubCents,
      }),
      line.plannedStartOn,
      line.plannedFinishOn,
      now,
    ),
  }));

  const writtenRows = await simpleQuery(`
    with claimed as (
      update daily_plans
      set status = 'approved',
          approved_at = ${dollarQuote(now.toISOString())}::timestamptz,
          approved_by_id = ${dollarQuote(userId)}::uuid,
          return_reason = null,
          returned_at = null
      where id = ${planLit}::uuid
        and company_id = ${companyLit}::uuid
        and status = 'reported'
      returning id
    ),
    evt as (
      insert into daily_plan_events (
        company_id, plan_id, kind, actor_role, actor_id, detail, at
      )
      select ${companyLit}::uuid, ${planLit}::uuid, 'approved',
             ${dollarQuote(actor.role)}, ${dollarQuote(userId)}::uuid, '',
             ${dollarQuote(now.toISOString())}::timestamptz
      where exists (select 1 from claimed)
      returning id
    ),
    prior as (
      select source_plan_line_id as line_id
      from cost_entries
      where company_id = ${companyLit}::uuid
        and source_plan_line_id in (
          select id from daily_plan_lines where plan_id = ${planLit}::uuid
        )
    ),
    labor_ins as (
      insert into cost_entries (
        id, company_id, cost_item_id, kind, hours_tenths, rate_cents,
        amount_cents, note, source_plan_line_id, at
      )
      select v.id, ${companyLit}::uuid, v.cost_item_id, 'labor',
             v.hours_tenths, v.rate_cents, v.amount_cents, v.note,
             v.line_id, ${dollarQuote(entryAt)}::timestamptz
      from jsonb_to_recordset(${dollarQuote(JSON.stringify(laborRows))}::jsonb) as v(
        id uuid,
        line_id uuid,
        cost_item_id uuid,
        hours_tenths integer,
        rate_cents integer,
        amount_cents bigint,
        note text
      )
      where exists (select 1 from claimed)
        and not exists (select 1 from prior p where p.line_id = v.line_id)
      returning id, hours_tenths, amount_cents, source_plan_line_id, cost_item_id
    ),
    qty_ins as (
      insert into cost_entries (
        id, company_id, cost_item_id, kind, hours_tenths, amount_cents,
        note, source_plan_line_id, at
      )
      select v.id, ${companyLit}::uuid, v.cost_item_id, 'other',
             v.hours_tenths, 0, 'approved-qty', v.line_id,
             ${dollarQuote(entryAt)}::timestamptz
      from jsonb_to_recordset(${dollarQuote(JSON.stringify(qtyRows))}::jsonb) as v(
        id uuid,
        line_id uuid,
        cost_item_id uuid,
        hours_tenths integer
      )
      where exists (select 1 from claimed)
        and not exists (select 1 from prior p where p.line_id = v.line_id)
        and exists (select 1 from labor_ins li where li.source_plan_line_id = v.line_id)
      returning id
    ),
    item_upd as (
      update cost_items as c
      set installed_qty_milli = c.installed_qty_milli + coalesce((
            select sum(b.qty_milli)
            from jsonb_to_recordset(${dollarQuote(JSON.stringify(bumpRows))}::jsonb) as b(
              line_id uuid,
              cost_item_id uuid,
              qty_milli bigint,
              unit text
            )
            where b.cost_item_id = c.id
              and exists (
                select 1 from labor_ins li where li.source_plan_line_id = b.line_id
              )
          ), 0),
          actual_cents = coalesce((
            select sum(e.amount_cents)
            from cost_entries e
            where e.company_id = c.company_id
              and e.cost_item_id = c.id
          ), 0) + coalesce((
            select sum(li.amount_cents)
            from labor_ins li
            where li.cost_item_id = c.id
          ), 0),
          planned_cents = v.planned_cents
      from jsonb_to_recordset(${dollarQuote(JSON.stringify(itemRows))}::jsonb) as v(
        id uuid,
        planned_cents bigint
      )
      where c.id = v.id
        and c.company_id = ${companyLit}::uuid
        and exists (select 1 from claimed)
      returning c.id
    )
    select
      (select count(*) from claimed) as claimed_n,
      (select count(*) from evt) as evt_n,
      (select count(*) from qty_ins) as qty_n,
      (select count(*) from item_upd) as item_n,
      (select coalesce(sum(hours_tenths), 0) from labor_ins) as posted_tenths,
      (select coalesce(sum(amount_cents), 0) from labor_ins) as posted_cents,
      coalesce((
        select json_agg(json_build_object('unit', b.unit, 'qty', b.qty_milli))
        from jsonb_to_recordset(${dollarQuote(JSON.stringify(bumpRows))}::jsonb) as b(
          line_id uuid,
          cost_item_id uuid,
          qty_milli bigint,
          unit text
        )
        where exists (
          select 1 from labor_ins li where li.source_plan_line_id = b.line_id
        )
      ), '[]'::json) as bumps
  `);

  const written = writtenRows[0] ?? {};
  if (asNumber(written.claimed_n) !== 1) {
    return { ok: true as const, already: true as const, ...emptyPosted, ...identity, rateCents };
  }
  const postedQtyByUnit: Record<string, number> = {};
  const bumps = jsonField<{ unit: string; qty: number }[]>(written.bumps) ?? [];
  for (const bump of Array.isArray(bumps) ? bumps : []) {
    const qty = asNumber(bump.qty);
    if (!bump.unit || qty === 0) continue;
    postedQtyByUnit[bump.unit] = (postedQtyByUnit[bump.unit] ?? 0) + qty;
  }
  return {
    ok: true as const,
    already: false as const,
    postedMh: asNumber(written.posted_tenths) / 10,
    postedCents: asNumber(written.posted_cents),
    rateCents,
    postedQtyByUnit,
    lines: lines.length,
    ...identity,
  };
}
