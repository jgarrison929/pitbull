import "server-only";
import { cache } from "react";
import { getDbQueryCount } from "@/db";
import { users } from "@/db/schema";
import { planDateToday } from "@/lib/plan-date";
import { listChangeOrders } from "@/server/change-orders";
import { laborMhMilliByCostItem } from "@/server/cost-rollups";
import {
  getJob,
  getJobEvControls,
  getJobPagePlans,
} from "@/server/data";
import { jobChanges } from "@/server/job-changes";
import { jobPagePlanSurface } from "@/server/job-page-plans";
import { listCrews } from "@/server/plans";
import {
  draftClaimForJob,
  getApprovalPendingByCostItem,
  getReportedActualsForPlans,
} from "@/server/progress";
import { seedNow } from "@/server/seed-clock";

type Role = (typeof users.$inferSelect)["role"];

/**
 * Role gates for the job page — kept local so the route does not import the
 * full assistant action table (cold module graph under crawl burst).
 * Must stay aligned with `actions` roles in assistant/actions.ts.
 */
const ROLES = {
  updateLine: new Set<Role>(["foreman", "superintendent"]),
  createPlan: new Set<Role>(["superintendent"]),
  addRemove: new Set<Role>(["superintendent"]),
  report: new Set<Role>(["foreman", "superintendent"]),
  submit: new Set<Role>(["foreman", "superintendent"]),
  approveReport: new Set<Role>(["superintendent"]),
  returnReport: new Set<Role>(["superintendent"]),
  lock: new Set<Role>(["pm", "executive"]),
  approveEstimate: new Set<Role>(["pm", "executive"]),
  importCsv: new Set<Role>(["pm"]),
  evEdit: new Set<Role>(["pm", "superintendent", "executive"]),
  coCreate: new Set<Role>(["pm", "executive"]),
  coPrice: new Set<Role>(["pm", "executive"]),
  coApprove: new Set<Role>(["pm", "executive"]),
  coReject: new Set<Role>(["pm", "executive"]),
  coVoid: new Set<Role>(["pm", "executive"]),
} as const;

export type JobPageCaps = {
  canEdit: boolean;
  canCreatePlan: boolean;
  canAddRemove: boolean;
  canReport: boolean;
  canSubmit: boolean;
  canApproveReport: boolean;
  canReturn: boolean;
  canLock: boolean;
  canApprove: boolean;
  canImport: boolean;
  canEvEdit: boolean;
  coCan: {
    create: boolean;
    price: boolean;
    approve: boolean;
    reject: boolean;
    void: boolean;
  };
};

export function jobPageCaps(role: Role): JobPageCaps {
  return {
    canEdit: ROLES.updateLine.has(role),
    canCreatePlan: ROLES.createPlan.has(role),
    canAddRemove: ROLES.addRemove.has(role),
    canReport: ROLES.report.has(role),
    canSubmit: ROLES.submit.has(role),
    canApproveReport: ROLES.approveReport.has(role),
    canReturn: ROLES.returnReport.has(role),
    canLock: ROLES.lock.has(role),
    canApprove: ROLES.approveEstimate.has(role),
    canImport: ROLES.importCsv.has(role),
    canEvEdit: ROLES.evEdit.has(role),
    coCan: {
      create: ROLES.coCreate.has(role),
      price: ROLES.coPrice.has(role),
      approve: ROLES.coApprove.has(role),
      reject: ROLES.coReject.has(role),
      void: ROLES.coVoid.has(role),
    },
  };
}

/** Per-request cache so shell + page share one getJob when both hit. */
export const getJobCached = cache(getJob);

export type JobPageTiming = {
  dbMs: number;
  queries: number;
  totalMs: number;
};

/**
 * Full job-page data path. Session-free (companyId + role) so vitest can import
 * without next/headers. Light siblings + plans overlap first; heavy CO + EV
 * wait until plans resolve so peak pool checkouts under 24-browser × pool-20
 * stay lower (Verify i2 @ 0189eca load 1046 / idle 1587). Reported-actuals
 * overlap the heavy wave. Reads stay keyed by job number where possible.
 */
export async function loadJobPage(
  companyId: string,
  number: string,
  role: Role,
) {
  const caps = jobPageCaps(role);
  const todayLA = planDateToday(seedNow());
  // Same WRITES-filtered feed as before (via job-changes, not assistant/actions).
  const changesP = jobChanges(companyId, number, 40, 0, {
    excludeCostLanguage: role === "foreman",
  });
  const laborMhP = laborMhMilliByCostItem(companyId, number);
  const pagePlansP = getJobPagePlans(companyId, number, todayLA);
  const draftP = caps.canLock
    ? draftClaimForJob(companyId, number)
    : Promise.resolve(null);
  const approvalP = getApprovalPendingByCostItem(companyId, number);
  const crewsP = caps.canCreatePlan ? listCrews(companyId) : Promise.resolve([]);
  const p = await getJobCached(companyId, number);
  if (!p) return null;

  const lightP = Promise.all([
    changesP,
    draftP,
    approvalP,
    crewsP,
    laborMhP,
  ]);

  const pagePlans = await pagePlansP;
  // Pre-surface open headers — JobNewPlanSlot receives this (same as main).
  const plans = pagePlans.openPlans;
  const { open: openPlans, today } = jobPagePlanSurface(plans);
  const historyPlans = pagePlans.historyPlans;
  const reportable = openPlans.filter(
    (pl) => pl.status === "issued" || pl.status === "reported",
  );

  const heavyP = Promise.all([
    caps.canEvEdit
      ? getJobEvControls(companyId, number)
      : Promise.resolve({ milestones: [], pmItems: [] }),
    listChangeOrders(companyId, number, {
      job: p.job,
      ledgerSums: {
        original: p.money.job.obCents,
        current: p.money.job.cbCents,
      },
      lockAt: p.lockAt,
    }),
    getReportedActualsForPlans(
      companyId,
      reportable.map((pl) => pl.id),
    ),
  ]);

  const [
    [changes, draftClaim, approvalPending, crewRows, laborMhByItem],
    [evControls, coData, reportedByPlan],
  ] = await Promise.all([lightP, heavyP]);

  return {
    p,
    caps,
    laborMhByItem,
    plans,
    openPlans,
    today,
    historyPlans,
    changes,
    draftClaim,
    evControls,
    approvalPending,
    coData,
    crewRows,
    reportedByPlan,
  };
}

export type JobPageData = NonNullable<Awaited<ReturnType<typeof loadJobPage>>>;

export async function timedLoadJobPage(
  companyId: string,
  number: string,
  role: Role,
) {
  const startedAt = performance.now();
  const q0 = getDbQueryCount();
  const data = await loadJobPage(companyId, number, role);
  const timing: JobPageTiming = {
    dbMs: Math.round(performance.now() - startedAt),
    queries: getDbQueryCount() - q0,
    totalMs: Math.round(performance.now() - startedAt),
  };
  if (process.env.V5_TIMING_LOG === "1") {
    console.info(
      `[v5-timing] ${JSON.stringify({
        route: `job:${number}`,
        ...timing,
        job: number,
        role,
      })}`,
    );
  }
  return { data, timing };
}
