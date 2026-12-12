import "server-only";
import { randomUUID } from "node:crypto";
import {
  coLabel,
  coTotalCents,
  decide,
  describePlanRefusal,
  planApproval,
  planRefusalField,
  type BudgetItem,
  type BudgetMove,
  type CoActor,
  type CoCommand,
  type CoCommandResult,
  type CoLine,
  type CoStatus,
  type CoRefusal,
  type PlanRefusal,
} from "@/lib/change-order";
import {
  asNumber,
  dollarQuote,
  jsonField,
  simpleQuery,
} from "@/server/simple-query";
import { getSeedClock } from "@/server/seed-clock";

type ApproveCommand = Extract<CoCommand, { kind: "approve" }>;

type ReadLine = {
  id: string;
  sort: number;
  costItemId: string | null;
  newCode: string | null;
  newDescription: string | null;
  newUnit: string | null;
  newParentId: string | null;
  laborCents: number;
  materialCents: number;
  equipmentCents: number;
  subCents: number;
  qtyDeltaMilli: number;
  note: string;
};

type ReadItem = {
  id: string;
  code: string;
  path: string;
  depth: number;
  isLeaf: boolean;
  cbLaborCents: number;
  cbMaterialCents: number;
  cbEquipmentCents: number;
  cbSubCents: number;
  budgetQtyMilli: number;
  evMethod: BudgetItem["evMethod"];
  forecastMethod: BudgetItem["forecastMethod"];
  claimedInstalledQtyMilli: number;
  claimedPercentMilli: number;
  lockedActualCents: number;
  plannedStartOn: string;
  plannedFinishOn: string;
};

type ReadJob = {
  id: string;
  number: string;
  shortName: string;
  estimateStatus: string;
  finishOn: string;
};

type ReadCo = {
  id: string;
  number: number;
  title: string;
  status: string;
  revision: number;
};

type ApproveRead = {
  job: ReadJob | null;
  co: ReadCo | null;
  lines: ReadLine[];
  items: ReadItem[];
  lockAt: string | null;
};

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

function refused(
  job: ReadJob | null,
  co: ReadCo | null,
  refusal: CoRefusal,
  errors?: Record<string, string>,
): CoCommandResult {
  return {
    ok: false,
    command: "approve",
    job: job ? { number: job.number, shortName: job.shortName } : null,
    co: co
      ? {
          id: co.id,
          number: asNumber(co.number),
          label: coLabel(asNumber(co.number)),
          title: co.title,
          status: co.status as CoStatus,
          revision: asNumber(co.revision),
        }
      : null,
    refusal,
    ...(errors ? { errors } : {}),
  };
}

function planErrors(refusal: PlanRefusal) {
  const field = planRefusalField(refusal);
  return field ? { [field]: describePlanRefusal(refusal) } : undefined;
}

function budgetItem(row: ReadItem): BudgetItem {
  return {
    id: row.id,
    code: row.code,
    path: row.path,
    depth: asNumber(row.depth),
    isLeaf: Boolean(row.isLeaf),
    cb: {
      laborCents: asNumber(row.cbLaborCents),
      materialCents: asNumber(row.cbMaterialCents),
      equipmentCents: asNumber(row.cbEquipmentCents),
      subCents: asNumber(row.cbSubCents),
    },
    budgetQtyMilli: asNumber(row.budgetQtyMilli),
    evMethod: row.evMethod,
    forecastMethod: row.forecastMethod,
    claimedInstalledQtyMilli: asNumber(row.claimedInstalledQtyMilli),
    claimedPercentMilli: asNumber(row.claimedPercentMilli),
    lockedActualCents: asNumber(row.lockedActualCents),
    plannedStartOn: String(row.plannedStartOn).slice(0, 10),
    plannedFinishOn: String(row.plannedFinishOn).slice(0, 10),
  };
}

function toLine(row: ReadLine): CoLine {
  return {
    sort: asNumber(row.sort),
    target:
      row.newCode !== null
        ? {
            kind: "new",
            code: row.newCode,
            description: row.newDescription ?? "",
            unit: row.newUnit ?? "",
            parentId: row.newParentId,
          }
        : { kind: "existing", costItemId: row.costItemId! },
    delta: {
      laborCents: asNumber(row.laborCents),
      materialCents: asNumber(row.materialCents),
      equipmentCents: asNumber(row.equipmentCents),
      subCents: asNumber(row.subCents),
    },
    qtyDeltaMilli: asNumber(row.qtyDeltaMilli),
    note: row.note ?? "",
  };
}

/**
 * Approve one priced change order in two simple-protocol statements.
 * The write flips status only while it is still the revision we read, and
 * rolls the statement back if Current Budget no longer matches approved lines.
 */
export async function approveChangeOrderFast(
  companyId: string,
  actor: CoActor,
  jobNumber: string,
  command: ApproveCommand,
  now = getSeedClock(),
): Promise<CoCommandResult> {
  const companyLit = dollarQuote(companyId);
  const jobLit = dollarQuote(jobNumber);
  const coPred =
    "id" in command.co
      ? `c.id = ${dollarQuote(command.co.id)}::uuid`
      : `c.number = ${asNumber(command.co.number)}`;
  const readRows = await simpleQuery(`
    with target_job as (
      select id, number, short_name, estimate_status, finish_on
      from jobs
      where company_id = ${companyLit}::uuid
        and number = ${jobLit}
    ),
    target_co as (
      select c.id, c.number, c.title, c.status, c.revision
      from change_orders c
      where c.company_id = ${companyLit}::uuid
        and c.job_id = (select id from target_job)
        and ${coPred}
      limit 1
    )
    select json_build_object(
      'job', (
        select json_build_object(
          'id', j.id, 'number', j.number, 'shortName', j.short_name,
          'estimateStatus', j.estimate_status, 'finishOn', j.finish_on
        ) from target_job j
      ),
      'co', (
        select json_build_object(
          'id', c.id, 'number', c.number, 'title', c.title,
          'status', c.status, 'revision', c.revision
        ) from target_co c
      ),
      'lines', coalesce((
        select json_agg(json_build_object(
          'id', l.id, 'sort', l.sort, 'costItemId', l.cost_item_id,
          'newCode', l.new_code, 'newDescription', l.new_description,
          'newUnit', l.new_unit, 'newParentId', l.new_parent_id,
          'laborCents', l.labor_cents, 'materialCents', l.material_cents,
          'equipmentCents', l.equipment_cents, 'subCents', l.sub_cents,
          'qtyDeltaMilli', l.qty_delta_milli, 'note', l.note
        ) order by l.sort)
        from change_order_lines l
        where l.change_order_id = (select id from target_co)
      ), '[]'::json),
      'items', coalesce((
        select json_agg(json_build_object(
          'id', i.id, 'code', i.code, 'path', i.path, 'depth', i.depth,
          'isLeaf', i.is_leaf,
          'cbLaborCents', i.cb_labor_cents, 'cbMaterialCents', i.cb_material_cents,
          'cbEquipmentCents', i.cb_equipment_cents, 'cbSubCents', i.cb_sub_cents,
          'budgetQtyMilli', i.budget_qty_milli,
          'evMethod', i.ev_method, 'forecastMethod', i.forecast_method,
          'claimedInstalledQtyMilli', i.claimed_installed_qty_milli,
          'claimedPercentMilli', i.claimed_percent_milli,
          'lockedActualCents', i.locked_actual_cents,
          'plannedStartOn', i.planned_start_on, 'plannedFinishOn', i.planned_finish_on
        ))
        from cost_items i
        where i.company_id = ${companyLit}::uuid
          and i.job_id = (select id from target_job)
          and (
            i.id in (
              select x from (
                select l.cost_item_id as x from change_order_lines l
                where l.change_order_id = (select id from target_co) and l.cost_item_id is not null
                union
                select l.new_parent_id from change_order_lines l
                where l.change_order_id = (select id from target_co) and l.new_parent_id is not null
              ) ids
            )
            or i.code in (
              select l.new_code from change_order_lines l
              where l.change_order_id = (select id from target_co) and l.new_code is not null
            )
          )
      ), '[]'::json),
      'lockAt', (
        select max(locked_at)
        from progress_claims
        where company_id = ${companyLit}::uuid
          and job_id = (select id from target_job)
          and status = 'locked'
      )
    ) as payload
  `);
  const payload = jsonField<ApproveRead>(readRows[0]?.payload);
  const job = payload?.job ?? null;
  if (!job) {
    return refused(null, null, { kind: "job_not_found", number: jobNumber });
  }
  if (job.estimateStatus !== "approved") {
    return refused(job, null, { kind: "estimate_not_approved" });
  }
  const co = payload.co;
  if (!co) {
    return refused(job, null, { kind: "co_not_found", ref: command.co });
  }
  const status = co.status as Parameters<typeof decide>[0];
  const decision = decide(status, "approve");
  if (decision.kind === "already") {
    return refused(job, co, { kind: "already", status: decision.status });
  }
  if (decision.kind === "illegal") {
    return refused(job, co, {
      kind: "illegal",
      from: decision.from,
      allowed: decision.allowed,
    });
  }
  const revision = asNumber(co.revision);
  if (command.expectRevision !== undefined && command.expectRevision !== revision) {
    return refused(job, co, {
      kind: "stale_revision",
      saw: command.expectRevision,
      current: revision,
    });
  }

  const rawLines = (Array.isArray(payload.lines) ? payload.lines : []).map(toLine);
  const items = (Array.isArray(payload.items) ? payload.items : []).map(budgetItem);
  const newCodes = new Set(
    rawLines.flatMap((l) => (l.target.kind === "new" ? [l.target.code] : [])),
  );
  const ctxItems = new Map(items.map((item) => [item.id, item]));
  const today = isoDay(now);
  const lockAt = payload.lockAt ? new Date(payload.lockAt) : null;
  const planned = planApproval(
    {
      items: ctxItems,
      codesOnJob: new Set(items.filter((item) => newCodes.has(item.code)).map((item) => item.code)),
      today,
      lockCutoffOn: isoDay(lockAt ?? now),
      jobFinishOn: String(job.finishOn).slice(0, 10),
    },
    rawLines,
  );
  if (!planned.ok) {
    return refused(job, co, planned.refusal, planErrors(planned.refusal));
  }

  const lineBySort = new Map(
    (Array.isArray(payload.lines) ? payload.lines : []).map((line) => [asNumber(line.sort), line.id]),
  );
  const leaves = planned.plan.inserts.map((leaf) => {
    const id = randomUUID();
    return { ...leaf, id, lineId: lineBySort.get(leaf.sort)! };
  });
  const writes = [...planned.plan.writes].sort((a, b) =>
    a.costItemId < b.costItemId ? -1 : a.costItemId > b.costItemId ? 1 : 0,
  );
  const totalCents = coTotalCents(rawLines);
  const move: BudgetMove = planned.plan.move;
  const coLit = dollarQuote(co.id);
  const label = coLabel(asNumber(co.number));

  let writtenRows: Record<string, unknown>[];
  try {
    writtenRows = await simpleQuery(`
      with claimed as (
        update change_orders
        set status = 'approved'
        where id = ${coLit}::uuid
          and company_id = ${companyLit}::uuid
          and status = 'priced'
          and revision = ${revision}
        returning id
      ),
      leaf_ins as (
        insert into cost_items (
          id, company_id, job_id, parent_id, path, depth, is_leaf,
          code, description, unit, ev_method, forecast_method,
          budget_qty_milli, installed_qty_milli, claimed_installed_qty_milli,
          ob_labor_cents, ob_material_cents, ob_equipment_cents, ob_sub_cents,
          cb_labor_cents, cb_material_cents, cb_equipment_cents, cb_sub_cents,
          ce_labor_cents, ce_material_cents, ce_equipment_cents, ce_sub_cents,
          planned_start_on, planned_finish_on, planned_cents,
          actual_cents, locked_actual_cents, claimed_percent_milli,
          earn_derivation, budget_mh_per_unit_milli
        )
        select v.id, ${companyLit}::uuid, ${dollarQuote(job.id)}::uuid, v.parent_id,
               v.path, v.depth, true,
               v.code, v.description, v.unit, v.ev_method::ev_method, 'current_budget'::forecast_method,
               v.budget_qty_milli, 0, 0,
               0, 0, 0, 0,
               v.cb_labor_cents, v.cb_material_cents, v.cb_equipment_cents, v.cb_sub_cents,
               0, 0, 0, 0,
               v.planned_start_on, v.planned_finish_on, v.planned_cents,
               0, 0, 0,
               v.earn_derivation, 0
        from jsonb_to_recordset(${dollarQuote(JSON.stringify(leaves.map((leaf) => ({
          id: leaf.id,
          parent_id: leaf.parentId,
          path: leaf.path,
          depth: leaf.depth,
          code: leaf.code,
          description: leaf.description,
          unit: leaf.unit,
          ev_method: leaf.evMethod,
          budget_qty_milli: leaf.budgetQtyMilli,
          cb_labor_cents: leaf.cbLaborCents,
          cb_material_cents: leaf.cbMaterialCents,
          cb_equipment_cents: leaf.cbEquipmentCents,
          cb_sub_cents: leaf.cbSubCents,
          planned_start_on: leaf.plannedStartOn,
          planned_finish_on: leaf.plannedFinishOn,
          planned_cents: leaf.plannedCents,
          earn_derivation: `Added by ${label}; nothing claimed yet.`,
        }))))}::jsonb) as v(
          id uuid, parent_id uuid, path text, depth integer,
          code text, description text, unit text, ev_method text,
          budget_qty_milli bigint,
          cb_labor_cents bigint, cb_material_cents bigint,
          cb_equipment_cents bigint, cb_sub_cents bigint,
          planned_start_on date, planned_finish_on date, planned_cents bigint,
          earn_derivation text
        )
        where exists (select 1 from claimed)
        returning id, ob_labor_cents, ob_material_cents, ob_equipment_cents, ob_sub_cents
      ),
      line_upd as (
        update change_order_lines as l
        set cost_item_id = v.cost_item_id
        from jsonb_to_recordset(${dollarQuote(JSON.stringify(leaves.map((leaf) => ({
          line_id: leaf.lineId,
          cost_item_id: leaf.id,
        }))))}::jsonb) as v(line_id uuid, cost_item_id uuid)
        where l.id = v.line_id
          and l.company_id = ${companyLit}::uuid
          and exists (select 1 from claimed)
        returning l.id
      ),
      item_upd as (
        update cost_items as c
        set cb_labor_cents = v.cb_labor_cents,
            cb_material_cents = v.cb_material_cents,
            cb_equipment_cents = v.cb_equipment_cents,
            cb_sub_cents = v.cb_sub_cents,
            budget_qty_milli = v.budget_qty_milli,
            planned_cents = v.planned_cents
        from jsonb_to_recordset(${dollarQuote(JSON.stringify(writes.map((w) => ({
          id: w.costItemId,
          cb_labor_cents: w.cbLaborCents,
          cb_material_cents: w.cbMaterialCents,
          cb_equipment_cents: w.cbEquipmentCents,
          cb_sub_cents: w.cbSubCents,
          budget_qty_milli: w.budgetQtyMilli,
          planned_cents: w.plannedCents,
        }))))}::jsonb) as v(
          id uuid,
          cb_labor_cents bigint, cb_material_cents bigint,
          cb_equipment_cents bigint, cb_sub_cents bigint,
          budget_qty_milli bigint, planned_cents bigint
        )
        where c.id = v.id
          and c.job_id = ${dollarQuote(job.id)}::uuid
          and exists (select 1 from claimed)
        returning c.id, c.code,
          c.cb_labor_cents, c.cb_material_cents, c.cb_equipment_cents, c.cb_sub_cents,
          c.ob_labor_cents, c.ob_material_cents, c.ob_equipment_cents, c.ob_sub_cents
      ),
      evt as (
        insert into change_order_events (
          company_id, change_order_id, command, from_status, to_status, revision,
          actor_id, actor_role, reason, total_cents, cb_delta_cents, eac_delta_cents
        )
        select ${companyLit}::uuid, ${coLit}::uuid, 'approve', 'priced', 'approved', ${revision},
               ${dollarQuote(actor.userId)}::uuid, ${dollarQuote(actor.role)}::role, '',
               ${totalCents}, ${move.cbDeltaCents}, ${move.eacDeltaCents}
        where exists (select 1 from claimed)
        returning id
      ),
      bad as (
        select u.id
        from item_upd u
        where (u.cb_labor_cents - u.ob_labor_cents) is distinct from (
            select coalesce(sum(l.labor_cents) filter (
              where o.status = 'approved' or o.id = (select id from claimed)
            ), 0)
            from change_order_lines l
            join change_orders o on o.id = l.change_order_id
            where l.cost_item_id = u.id
          )
          or (u.cb_material_cents - u.ob_material_cents) is distinct from (
            select coalesce(sum(l.material_cents) filter (
              where o.status = 'approved' or o.id = (select id from claimed)
            ), 0)
            from change_order_lines l
            join change_orders o on o.id = l.change_order_id
            where l.cost_item_id = u.id
          )
          or (u.cb_equipment_cents - u.ob_equipment_cents) is distinct from (
            select coalesce(sum(l.equipment_cents) filter (
              where o.status = 'approved' or o.id = (select id from claimed)
            ), 0)
            from change_order_lines l
            join change_orders o on o.id = l.change_order_id
            where l.cost_item_id = u.id
          )
          or (u.cb_sub_cents - u.ob_sub_cents) is distinct from (
            select coalesce(sum(l.sub_cents) filter (
              where o.status = 'approved' or o.id = (select id from claimed)
            ), 0)
            from change_order_lines l
            join change_orders o on o.id = l.change_order_id
            where l.cost_item_id = u.id
          )
        union all
        select n.id from leaf_ins n
        where n.ob_labor_cents <> 0 or n.ob_material_cents <> 0
           or n.ob_equipment_cents <> 0 or n.ob_sub_cents <> 0
      )
      select
        (select count(*) from claimed) as claimed_n,
        (select count(*) from leaf_ins) as leaf_n,
        (select count(*) from line_upd) as line_n,
        (select count(*) from evt) as evt_n,
        (select count(*) from bad) as bad_n,
        case
          when (select count(*) from claimed) = 1
          then 1 / (1 - sign(
            (select count(*) from bad)
            + abs((select count(*) from leaf_ins) - (select count(*) from line_upd))
          ))
          else 1
        end as ok
    `);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "22012") {
      throw new Error("change-order approve failed its post-write check");
    }
    throw err;
  }

  const written = writtenRows[0] ?? {};
  if (asNumber(written.claimed_n) !== 1) {
    const again = await simpleQuery(`
      select status, revision
      from change_orders
      where id = ${coLit}::uuid and company_id = ${companyLit}::uuid
    `);
    const row = again[0] ?? {};
    const current = asNumber(row.revision);
    const nowStatus = String(row.status ?? co.status);
    if (command.expectRevision !== undefined && current !== command.expectRevision) {
      return refused(job, { ...co, status: nowStatus, revision: current }, {
        kind: "stale_revision",
        saw: command.expectRevision,
        current,
      });
    }
    const known: CoStatus[] = ["draft", "priced", "approved", "rejected", "voided"];
    const seen = (known.includes(nowStatus as CoStatus) ? nowStatus : status) as CoStatus;
    return refused(job, { ...co, status: seen, revision: current }, {
      kind: "already",
      status: seen,
    });
  }

  return {
    ok: true,
    command: "approve",
    job: { number: job.number, shortName: job.shortName },
    co: {
      id: co.id,
      number: asNumber(co.number),
      label,
      title: co.title,
      status: "approved",
      revision,
    },
    from: "priced",
    to: "approved",
    reason: "",
    totalCents,
    lineCount: rawLines.length,
    unchanged: false,
    move,
  };
}
