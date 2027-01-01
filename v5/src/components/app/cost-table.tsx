"use client";

import { useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { ValueSet, WbsMoney } from "@/lib/budget";
import {
  COST_CATEGORY_LABEL,
  categoryCents,
  filterWbsByCategory,
  type CostCategory,
} from "@/lib/cost-category";
import type { CostLine } from "@/lib/ev";
import {
  mh,
  pct,
  pendingInstalledQtyMilli,
  qty,
  rollup,
  usdCents,
  usdShort,
} from "@/lib/ev";
import { categoryFilterScopeSentence } from "@/lib/role-fit";
import { varianceStatus } from "@/lib/status";
import { cn } from "@/lib/utils";
import { Figure, Money, Progress, StatusIndex } from "./format";
import { DerivationText, TreeToggleIcon } from "./ui-glyphs";

export type WbsNode = {
  id: string;
  code: string;
  description: string;
  unit: string;
  depth: number;
  isLeaf: boolean;
  path: string;
  /** Present for leaves; summaries omit EV fields and show rolled children via UI. */
  line?: CostLine;
  /** Precomputed on the server; summaries carry their leaves' sums. */
  money: WbsMoney;
  /**
   * Locked actual labor MH in milli-MH. Leaves only.
   * Same integer the cost-item page shows as `actualMhMilli`.
   */
  actualMhMilli?: number;
};

const VALUE_SETS: Record<ValueSet, { label: string; title: string }> = {
  ob: {
    label: "Original",
    title: "Original Budget: frozen when the estimate is approved",
  },
  cb: {
    label: "Current",
    title: "Current Budget: Original plus approved changes",
  },
  ce: { label: "Estimate", title: "Current Estimate: the imported estimate" },
};

const centsOf = (m: WbsMoney, set: ValueSet) => m[`${set}Cents`];

function branchDomId(variant: "desktop" | "phone", id: string) {
  return `cost-tree-${variant}-${id}`;
}

function treeToggleName(n: WbsNode, expanded: boolean) {
  return `${expanded ? "Collapse" : "Expand"} ${n.code} ${n.description}`;
}

function rowData(n: WbsNode) {
  return {
    "data-id": n.id,
    "data-code": n.code,
    "data-ob-cents": n.money.obCents,
    "data-cb-cents": n.money.cbCents,
    "data-ce-cents": n.money.ceCents,
    "data-mh-milli": n.money.mhMilli,
    "data-qty": n.money.qtyMilli ?? "",
    ...(n.isLeaf
      ? { "data-actual-mh-milli": n.actualMhMilli ?? 0 }
      : {}),
  };
}

function BudgetCell({
  money,
  set,
  exact,
}: {
  money: WbsMoney;
  set: ValueSet;
  /** Leaves show exact cents; summary roll-ups stay compact. */
  exact?: boolean;
}) {
  return (
    <div className="text-right md:whitespace-nowrap">
      <Money cents={centsOf(money, set)} exact={exact} />
      {money.mhMilli > 0 ? (
        <div
          data-text="label"
          className="text-label tabular-nums text-muted-foreground"
        >
          {mh(money.mhMilli)} MH
        </div>
      ) : null}
    </div>
  );
}

const hot = (l: CostLine) =>
  varianceStatus(l.cpi, l.varianceCents) === "at-risk";

/** Claimed installed drives the number; live above that is pending until lock. */
function InstalledCell({ l }: { l: CostLine }) {
  const pending = pendingInstalledQtyMilli(l);
  const approvalQty = l.approvalPendingQtyMilli ?? 0;
  const approvalCents = l.approvalPendingCents ?? 0;
  const shown =
    l.evMethod === "units" ? l.claimedInstalledQtyMilli : l.installedQtyMilli;
  return (
    <div className="text-right text-label tabular-nums text-muted-foreground">
      <div>
        {qty(shown)} / {qty(l.budgetQtyMilli)} {l.unit}
      </div>
      {approvalQty > 0 || approvalCents > 0 ? (
        <div
          className="text-caution"
          data-testid={`approval-pending-${l.code}`}
          data-cents={approvalCents}
        >
          +{qty(approvalQty)} {l.unit}
          {approvalCents > 0 ? (
            <>
              {" · "}
              <Money cents={approvalCents} exact /> pending
            </>
          ) : (
            " pending approval"
          )}
        </div>
      ) : null}
      {pending > 0 && (
        <div
          className="text-caution"
          data-testid={`pending-${l.code}`}
        >
          +{qty(pending)} pending lock
        </div>
      )}
      {l.overBudgetQtyMilli > 0 && (
        <div
          className="text-negative"
          data-testid={`over-qty-${l.code}`}
        >
          +{qty(l.overBudgetQtyMilli)} over budget qty
        </div>
      )}
      {l.earnedMhMilli > 0 && (
        <div data-testid={`earned-mh-${l.code}`}>{mh(l.earnedMhMilli)} MH earned</div>
      )}
    </div>
  );
}

function MetricDash() {
  return (
    <span
      className="text-muted-foreground tabular-nums"
      data-testid="metric-dash"
    >
      —
    </span>
  );
}

function BudgetFigure({
  n,
  valueSet,
  category,
  estimateDraft,
  exact,
}: {
  n: WbsNode;
  valueSet: ValueSet;
  category: CostCategory | null;
  estimateDraft: boolean;
  exact?: boolean;
}) {
  if (category) {
    return (
      <div className="text-right" data-testid="category-amount">
        <Money cents={categoryCents(n.money.ce, category)} exact />
      </div>
    );
  }
  if (estimateDraft && valueSet !== "ce") {
    return (
      <div className="text-right">
        <MetricDash />
      </div>
    );
  }
  return <BudgetCell money={n.money} set={valueSet} exact={exact} />;
}

function categoryRowProps(n: WbsNode, category: CostCategory | null) {
  if (!category) return {};
  return { "data-category-cents": categoryCents(n.money.ce, category) };
}

/** Static dollars and cents. Phone Money is a compact toggle; this drill-down figure stays exact. */
function CategoryAmount({ cents }: { cents: number }) {
  return (
    <span
      data-testid="category-amount"
      className="whitespace-nowrap tabular-nums"
      data-cents={cents}
    >
      {usdCents(cents)}
    </span>
  );
}

/**
 * Budget vs earned value by cost code. Virtualized tree for large WBS;
 * phone list stays virtualized too so 10k rows never mount all DOM nodes.
 */
export function CostTable({
  nodes,
  jobMoney,
  defaultValueSet,
  estimateDraft = false,
  jobNumber,
  showCostIndexes = true,
  category = null,
}: {
  /** Full WBS ordered by path (summaries + leaves). Leaf EV lives on node.line. */
  nodes: WbsNode[];
  jobMoney: WbsMoney;
  defaultValueSet: ValueSet;
  /** Draft estimate: money and CPI show "—" (never $0 / EAC $0). */
  estimateDraft?: boolean;
  /** When set, leaf cost codes link to the cost-item drill-down. */
  jobNumber?: string;
  /** Foreman: hide CPI / variance columns and labels (5.0.4-b). */
  showCostIndexes?: boolean;
  /** Current-estimate category from `?category=`. Null shows the whole tree. */
  category?: CostCategory | null;
}) {
  const scoped = useMemo(
    () => filterWbsByCategory(nodes, category),
    [nodes, category],
  );
  // Roll up from the rows in view — avoid a second 10k-line props list on the RSC payload.
  const lines = useMemo(
    () => scoped.flatMap((n) => (n.line ? [n.line] : [])),
    [scoped],
  );
  const t = rollup(lines);
  const [valueSet, setValueSet] = useState(defaultValueSet);
  const [q, setQ] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const categoryTotal = category ? categoryCents(jobMoney.ce, category) : 0;
  const clearHref = jobNumber
    ? `/app/jobs/${jobNumber}#cost-codes`
    : "#cost-codes";

  const visible = useMemo(() => {
    const query = q.trim().toLowerCase();
    const out: WbsNode[] = [];
    const skip = new Set<string>();
    for (const n of scoped) {
      if ([...skip].some((p) => n.path.startsWith(p))) continue;
      if (collapsed.has(n.id) && !n.isLeaf) skip.add(n.path);
      if (
        query &&
        !`${n.code} ${n.description}`.toLowerCase().includes(query) &&
        n.isLeaf
      )
        continue;
      if (query && !n.isLeaf) {
        // Keep a summary only if some descendant leaf matches.
        const has = scoped.some(
          (c) =>
            c.isLeaf &&
            c.path.startsWith(n.path) &&
            `${c.code} ${c.description}`.toLowerCase().includes(query),
        );
        if (!has) continue;
      }
      out.push(n);
    }
    return out;
  }, [scoped, q, collapsed]);

  function toggle(id: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const showTree = visible.length > 0 || !category;

  return (
    <div data-testid="cost-table">
      {category ? (
        <div
          className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-md border bg-muted px-3 py-2 text-sm max-[640px]:text-body"
          data-testid="cost-category-filter"
          data-category={category}
        >
          <p className="min-w-0">
            <span className="font-medium">{COST_CATEGORY_LABEL[category]}</span>
            {" · "}
            <span data-testid="cost-category-total">
              <Money cents={categoryTotal} exact />
            </span>
            {" current estimate. The category line shows "}
            {usdShort(categoryTotal)}.{" "}
            {categoryFilterScopeSentence(showCostIndexes)}
          </p>
          <a
            href={clearHref}
            className="tap-target shrink-0 font-medium underline underline-offset-2 hover:no-underline"
            data-testid="cost-category-clear"
          >
            Clear filter
          </a>
        </div>
      ) : null}
      <div className="mb-3 flex flex-wrap items-center gap-2 px-1">
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Filter cost codes…"
          className="w-full max-w-sm rounded-md border bg-background px-3 py-2 text-body"
          data-testid="cost-tree-filter"
          aria-label="Filter cost codes"
        />
        <span
          data-text="label"
          className="text-label text-muted-foreground tabular-nums"
        >
          {visible.length} shown
        </span>
        {category ? null : (
        <div
          role="radiogroup"
          aria-label="Budget column shows"
          className="ml-auto flex overflow-hidden rounded-md border text-label"
          data-testid="value-set"
          data-set={valueSet}
        >
          {(Object.keys(VALUE_SETS) as ValueSet[]).map((set) => (
            <button
              key={set}
              type="button"
              role="radio"
              aria-checked={valueSet === set}
              title={VALUE_SETS[set].title}
              onClick={() => setValueSet(set)}
              className={cn(
                "tap-target px-3 text-muted-foreground",
                valueSet === set && "bg-muted font-medium text-foreground",
              )}
              data-testid={`value-set-${set}`}
            >
              {VALUE_SETS[set].label}
            </button>
          ))}
        </div>
        )}
      </div>
      {category && visible.length === 0 ? (
        <p
          className="px-1 py-4 text-sm text-muted-foreground max-[640px]:text-body"
          data-testid="cost-category-empty"
        >
          No cost codes have {COST_CATEGORY_LABEL[category].toLowerCase()} on
          the current estimate.
        </p>
      ) : null}
      {/*
        Desktop grid min-width is ~56rem (5.0.4-c). Below lg the assistant rail
        is gone; scroll the tree inside the card so the page does not grow. (#671)
      */}
      <div className="hidden min-w-0 md:block">
        <div className="overflow-x-auto" tabIndex={0}>
          {showTree ? (
          <VirtualTreeDesktop
            rows={visible}
            onToggle={toggle}
            collapsed={collapsed}
            valueSet={valueSet}
            estimateDraft={estimateDraft}
            jobNumber={jobNumber}
            showCostIndexes={showCostIndexes}
            category={category}
          />
          ) : null}
        </div>
        <div
          className="mt-1 flex min-w-0 flex-wrap items-center justify-between gap-3 border-t-2 py-3 text-sm font-medium"
          data-testid="cost-job-total"
        >
          <span>
            {category
              ? `${COST_CATEGORY_LABEL[category]} on these cost codes`
              : "Job total (leaves)"}
            {category || estimateDraft ? null : ` · ${pct(t.percent)}`}
          </span>
          <span className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1 tabular-nums">
            {category ? (
              <span data-testid="cost-category-total-footer">
                <span className="mr-1 text-xs font-normal text-muted-foreground">
                  {COST_CATEGORY_LABEL[category]}
                </span>
                <Money cents={categoryTotal} exact />
              </span>
            ) : (
            (Object.keys(VALUE_SETS) as ValueSet[]).map((set) => (
              <span key={set} data-testid={`cost-total-${set}`}>
                <span className="mr-1 text-xs font-normal text-muted-foreground">
                  {VALUE_SETS[set].label}
                </span>
                {/* Draft: CE is real; OB/CB stay — until Approve (never $0). */}
                {estimateDraft && set !== "ce" ? (
                  <MetricDash />
                ) : (
                  <Money cents={centsOf(jobMoney, set)} />
                )}
              </span>
            ))
            )}
            <span>
              <span className="mr-1 text-xs font-normal text-muted-foreground">
                Earned
              </span>
              {estimateDraft ? <MetricDash /> : <Money cents={t.earnedCents} />}
            </span>
            <span>
              <span className="mr-1 text-xs font-normal text-muted-foreground">
                Actual
              </span>
              {estimateDraft ? <MetricDash /> : <Money cents={t.actualCents} />}
            </span>
            <span>
              <span className="mr-1 text-xs font-normal text-muted-foreground">
                EAC
              </span>
              {estimateDraft ? <MetricDash /> : <Money cents={t.eacCents} />}
            </span>
            <span>
              <span className="mr-1 text-xs font-normal text-muted-foreground">
                ETC
              </span>
              {estimateDraft ? <MetricDash /> : <Money cents={t.etcCents} />}
            </span>
            {showCostIndexes ? (
              estimateDraft ? (
                <MetricDash />
              ) : (
                <StatusIndex
                  index={t.cpi}
                  varianceCents={t.costVarianceCents}
                  statusWord
                />
              )
            ) : null}
          </span>
        </div>
      </div>
      <div className="md:hidden" data-testid="cost-list">
        {showTree ? (
        <VirtualTreeMobile
          rows={visible}
          onToggle={toggle}
          collapsed={collapsed}
          valueSet={valueSet}
          estimateDraft={estimateDraft}
          jobNumber={jobNumber}
          showCostIndexes={showCostIndexes}
          category={category}
        />
        ) : null}
        <div
          data-card
          className="flex flex-wrap items-baseline justify-between gap-2 border-t py-3"
        >
          <div className="min-w-0">
            <div
              data-text="label"
              className="text-label font-medium text-muted-foreground"
            >
              Job total · EAC
            </div>
            <Figure variant="primary" className="mt-0.5 block">
              {estimateDraft ? <MetricDash /> : <Money cents={t.eacCents} />}
            </Figure>
          </div>
          <div className="flex flex-wrap items-baseline gap-x-3">
            {estimateDraft ? null : (
              <Figure variant="secondary">{pct(t.percent)} complete</Figure>
            )}
            {showCostIndexes ? (
              <Figure variant="secondary">
                CPI{" "}
                {estimateDraft ? (
                  <MetricDash />
                ) : (
                  <StatusIndex
                    index={t.cpi}
                    varianceCents={t.costVarianceCents}
                    statusWord
                  />
                )}
              </Figure>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

function CostCodeLabel({
  n,
  jobNumber,
}: {
  n: WbsNode;
  jobNumber?: string;
}) {
  const codeClass =
    "mr-2 font-mono text-label text-muted-foreground";
  if (n.isLeaf && jobNumber) {
    // Plain <a>: next/link still fires ?_rsc= after paint under partialPrefetching
    // (even with prefetch={false}), and a job WBS can enqueue dozens of proxy+app
    // pool hits that hold verify networkidle under the warm 24-browser burst.
    return (
      <a
        href={`/app/jobs/${jobNumber}/cost-items/${encodeURIComponent(n.code)}`}
        className={cn(
          codeClass,
          "tap-target inline-flex items-center hover:underline hover:text-foreground",
        )}
        data-testid={`cost-code-link-${n.code}`}
      >
        {n.code}
      </a>
    );
  }
  return <span className={codeClass}>{n.code}</span>;
}

function VirtualTreeDesktop({
  rows,
  onToggle,
  collapsed,
  valueSet,
  estimateDraft,
  jobNumber,
  showCostIndexes,
  category,
}: {
  rows: WbsNode[];
  onToggle: (id: string) => void;
  collapsed: Set<string>;
  valueSet: ValueSet;
  estimateDraft: boolean;
  jobNumber?: string;
  showCostIndexes: boolean;
  category: CostCategory | null;
}) {
  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 52,
    // Measure real row height so multi-line derivations are not clipped.
    measureElement: (el) => el.getBoundingClientRect().height,
    overscan: 12,
  });
  // 5.0.4-c type scale: exact $665,000.00 needs ~9rem cols — avoid "Actu" / "$665,000.(".
  // Role-fit omits the CPI column for the foreman.
  // Exact dollars ("$2,025,400.00") need a 9rem floor. These class strings
  // stay whole so Tailwind emits them. The tree scrolls sideways in the card.
  // The row list is overflow-x hidden, so this box has to be at least as wide
  // as the column floors plus gaps. 52rem was short of that (860px of columns
  // in an 832px box), which clipped the foreman's last dollars.
  const cols = showCostIndexes
    ? "grid-cols-[minmax(12rem,1.6fr)_minmax(5.5rem,0.6fr)_minmax(5rem,0.55fr)_minmax(9rem,1fr)_minmax(9rem,1fr)_minmax(9rem,1fr)_minmax(7.5rem,0.8fr)]"
    : "grid-cols-[minmax(12rem,1.6fr)_minmax(5.5rem,0.6fr)_minmax(5rem,0.55fr)_minmax(9rem,1fr)_minmax(9rem,1fr)_minmax(9rem,1fr)]";
  return (
    <div className={showCostIndexes ? "min-w-[64rem]" : "min-w-[56rem]"}>
      <div
        className={cn(
          "grid gap-x-3 border-b px-2 pb-2 text-body font-medium text-muted-foreground",
          cols,
        )}
      >
        <div className="break-words">Cost code</div>
        <div className="break-words text-right">Installed</div>
        <div className="break-words text-right">% complete</div>
        <div
          className="break-words text-right"
          title={
            category
              ? `Current estimate ${COST_CATEGORY_LABEL[category].toLowerCase()} on this cost code`
              : VALUE_SETS[valueSet].title
          }
        >
          {category ? COST_CATEGORY_LABEL[category] : VALUE_SETS[valueSet].label}
        </div>
        {/* Whole-code columns. categoryFilterScopeSentence lists these. */}
        <div className="min-w-[9rem] whitespace-nowrap text-right">Earned</div>
        <div className="min-w-[9rem] whitespace-nowrap text-right">Actual</div>
        {showCostIndexes ? (
          <div className="break-words text-right">CPI · variance</div>
        ) : null}
      </div>
      <div
        ref={parentRef}
        className="h-[min(32rem,70vh)] overflow-y-auto overflow-x-hidden"
        tabIndex={0}
        data-testid="cost-tree-scroll"
      >
        <div
          style={{
            height: virtualizer.getTotalSize(),
            position: "relative",
            width: "100%",
          }}
        >
          {virtualizer.getVirtualItems().map((v) => {
            const n = rows[v.index]!;
            const l = n.line;
            return (
              <div
                key={n.id}
                ref={virtualizer.measureElement}
                data-index={v.index}
                className={cn(
                  "absolute left-0 grid w-full items-start gap-x-3 border-b px-2 py-1.5 text-sm",
                  cols,
                  l &&
                    !estimateDraft &&
                    showCostIndexes &&
                    hot(l) &&
                    "bg-negative-soft/60",
                )}
                style={{
                  transform: `translateY(${v.start}px)`,
                }}
                data-testid="cost-tree-row"
                {...rowData(n)}
                {...categoryRowProps(n, category)}
                id={n.isLeaf ? undefined : branchDomId("desktop", n.id)}
              >
                <div
                  className="min-w-0 break-words whitespace-normal"
                  style={{ paddingLeft: n.depth * 12 }}
                >
                  {!n.isLeaf ? (
                    <button
                      type="button"
                      className="mr-1 inline-flex size-6 items-center justify-center text-body text-muted-foreground"
                      onClick={() => onToggle(n.id)}
                      aria-expanded={!collapsed.has(n.id)}
                      aria-controls={branchDomId("desktop", n.id)}
                      aria-label={treeToggleName(n, !collapsed.has(n.id))}
                    >
                      <TreeToggleIcon expanded={!collapsed.has(n.id)} />
                    </button>
                  ) : null}
                  <CostCodeLabel n={n} jobNumber={jobNumber} />
                  <span
                    className={cn(
                      "font-medium break-words whitespace-normal",
                      !n.isLeaf && "text-muted-foreground",
                    )}
                  >
                    {n.description}
                  </span>
                  {!estimateDraft && l?.earnDerivation ? (
                    <div
                      className="text-xs text-pretty text-muted-foreground whitespace-normal"
                      data-testid="earn-derivation"
                    >
                      <DerivationText text={l.earnDerivation} />
                    </div>
                  ) : null}
                  {!estimateDraft && l?.forecastDerivation ? (
                    <div
                      className="text-xs text-pretty text-muted-foreground whitespace-normal"
                      data-testid="forecast-derivation"
                    >
                      <DerivationText text={l.forecastDerivation} />
                    </div>
                  ) : null}
                </div>
                {l ? (
                  <>
                    {estimateDraft ? (
                      <div className="text-right text-xs">
                        <MetricDash />
                      </div>
                    ) : (
                      <InstalledCell l={l} />
                    )}
                    <div className="flex items-center justify-end gap-1.5">
                      {estimateDraft ? (
                        <MetricDash />
                      ) : (
                        <>
                          <Progress
                            value={l.percent}
                            className="w-10 shrink-0"
                          />
                          <span className="w-9 shrink-0 text-right text-xs tabular-nums">
                            {pct(l.percent)}
                          </span>
                        </>
                      )}
                    </div>
                    <div className="min-w-[9rem] whitespace-nowrap text-right tabular-nums">
                      <BudgetFigure
                        n={n}
                        valueSet={valueSet}
                        category={category}
                        estimateDraft={estimateDraft}
                        exact
                      />
                    </div>
                    <div className="min-w-[9rem] whitespace-nowrap text-right tabular-nums">
                      {estimateDraft ? (
                        <MetricDash />
                      ) : (
                        <Money cents={l.earnedCents} exact />
                      )}
                    </div>
                    <div className="min-w-[9rem] whitespace-nowrap text-right tabular-nums">
                      {estimateDraft ? (
                        <MetricDash />
                      ) : (
                        <Money cents={l.actualCents} exact />
                      )}
                    </div>
                    {showCostIndexes ? (
                      <div className="text-right">
                        {estimateDraft ? (
                          <MetricDash />
                        ) : (
                          <StatusIndex
                            index={l.cpi}
                            varianceCents={l.varianceCents}
                            statusWord
                          />
                        )}
                      </div>
                    ) : null}
                  </>
                ) : (
                  <>
                    <div className="col-span-2" />
                    <BudgetFigure
                      n={n}
                      valueSet={valueSet}
                      category={category}
                      estimateDraft={estimateDraft}
                      exact={Boolean(category)}
                    />
                    <div
                      className={showCostIndexes ? "col-span-3" : "col-span-2"}
                    />
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function VirtualTreeMobile({
  rows,
  onToggle,
  collapsed,
  valueSet,
  estimateDraft,
  jobNumber,
  showCostIndexes,
  category,
}: {
  rows: WbsNode[];
  onToggle: (id: string) => void;
  collapsed: Set<string>;
  valueSet: ValueSet;
  estimateDraft: boolean;
  jobNumber?: string;
  showCostIndexes: boolean;
  category: CostCategory | null;
}) {
  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 112,
    measureElement: (el) => el.getBoundingClientRect().height,
    overscan: 8,
  });
  return (
    <div
      ref={parentRef}
      className="h-[min(28rem,65vh)] overflow-auto"
      tabIndex={0}
      data-testid="cost-tree-scroll-mobile"
    >
      <div
        style={{
          height: virtualizer.getTotalSize(),
          position: "relative",
        }}
      >
        {virtualizer.getVirtualItems().map((v) => {
          const n = rows[v.index]!;
          const l = n.line;
          const showDashBudget = estimateDraft && valueSet !== "ce";
          return (
            <div
              key={n.id}
              ref={virtualizer.measureElement}
              data-index={v.index}
              data-card
              className={cn(
                "absolute left-0 w-full border-b px-2 py-3",
                l &&
                  !estimateDraft &&
                  showCostIndexes &&
                  hot(l) &&
                  "bg-negative-soft/60",
              )}
              style={{
                transform: `translateY(${v.start}px)`,
                paddingLeft: 8 + n.depth * 10,
              }}
              data-testid="cost-tree-row"
              {...rowData(n)}
              {...categoryRowProps(n, category)}
              id={n.isLeaf ? undefined : branchDomId("phone", n.id)}
            >
              <div className="flex min-w-0 items-start gap-2 pr-1">
                {!n.isLeaf ? (
                  <button
                    type="button"
                    className="tap-target inline-flex shrink-0 items-center justify-center text-body text-muted-foreground"
                    onClick={() => onToggle(n.id)}
                    aria-expanded={!collapsed.has(n.id)}
                    aria-controls={branchDomId("phone", n.id)}
                    aria-label={treeToggleName(n, !collapsed.has(n.id))}
                  >
                    <TreeToggleIcon expanded={!collapsed.has(n.id)} />
                  </button>
                ) : null}
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <CostCodeLabel n={n} jobNumber={jobNumber} />
                    <span
                      className="min-w-0 text-body font-medium whitespace-normal"
                      data-figure="detail"
                    >
                      {n.description}
                    </span>
                  </div>
                  {l ? (
                    <>
                      <div
                        data-text="label"
                        className="mt-1 text-label text-muted-foreground"
                      >
                        {category ? COST_CATEGORY_LABEL[category] : "EAC"}
                      </div>
                      <Figure variant="primary" className="mt-0.5 block">
                        {category ? (
                          <CategoryAmount cents={categoryCents(n.money.ce, category)} />
                        ) : estimateDraft ? (
                          <MetricDash />
                        ) : (
                          <Money cents={l.eacCents} exact />
                        )}
                      </Figure>
                      <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                        <Figure variant="secondary">
                          {showDashBudget ? (
                            <MetricDash />
                          ) : (
                            <>
                              CB <Money cents={n.money.cbCents} exact />
                            </>
                          )}
                        </Figure>
                        {showCostIndexes ? (
                          <Figure variant="secondary">
                            {estimateDraft ? (
                              <MetricDash />
                            ) : (
                              <StatusIndex
                                index={l.cpi}
                                varianceCents={l.varianceCents}
                                statusWord
                              />
                            )}
                          </Figure>
                        ) : null}
                      </div>
                      {/*
                        Pending flags stay outside <details> so phone glance
                        and e2e (approve-return @ 390) see them without a tap.
                      */}
                      {!estimateDraft &&
                      ((l.approvalPendingQtyMilli ?? 0) > 0 ||
                        (l.approvalPendingCents ?? 0) > 0) ? (
                        <div
                          className="mt-1 text-body text-caution"
                          data-testid={`approval-pending-${l.code}`}
                        >
                          <span data-figure="detail">
                            +{qty(l.approvalPendingQtyMilli ?? 0)} {l.unit}
                            {(l.approvalPendingCents ?? 0) > 0 ? (
                              <>
                                {" · "}
                                <Money
                                  cents={l.approvalPendingCents!}
                                  exact
                                />{" "}
                                pending
                              </>
                            ) : (
                              " pending approval"
                            )}
                          </span>
                        </div>
                      ) : null}
                      {!estimateDraft && pendingInstalledQtyMilli(l) > 0 ? (
                        <div
                          className="mt-1 text-body text-caution"
                          data-testid={`pending-${l.code}`}
                        >
                          +{qty(pendingInstalledQtyMilli(l))} {l.unit} pending
                          lock
                        </div>
                      ) : null}
                      <details className="mt-2">
                        <summary
                          data-text="label"
                          className="tap-target flex cursor-pointer list-none items-center text-label font-medium text-muted-foreground [&::-webkit-details-marker]:hidden"
                        >
                          More
                        </summary>
                        <div className="grid grid-cols-2 gap-2 pt-2 text-body">
                          <div>
                            <div
                              data-text="label"
                              className="text-label text-muted-foreground"
                            >
                              Earned
                            </div>
                            {estimateDraft ? (
                              <MetricDash />
                            ) : (
                              <Money cents={l.earnedCents} exact />
                            )}
                          </div>
                          <div>
                            <div
                              data-text="label"
                              className="text-label text-muted-foreground"
                            >
                              Actual
                            </div>
                            {estimateDraft ? (
                              <MetricDash />
                            ) : (
                              <Money cents={l.actualCents} exact />
                            )}
                          </div>
                          <div>
                            <div
                              data-text="label"
                              className="text-label text-muted-foreground"
                            >
                              {VALUE_SETS[valueSet].label}
                            </div>
                            {showDashBudget ? (
                              <MetricDash />
                            ) : (
                              <BudgetCell
                                money={n.money}
                                set={valueSet}
                                exact
                              />
                            )}
                          </div>
                          <div>
                            <div
                              data-text="label"
                              className="text-label text-muted-foreground"
                            >
                              Installed
                            </div>
                            {estimateDraft ? (
                              <MetricDash />
                            ) : (
                              <span className="tabular-nums">
                                {qty(
                                  l.evMethod === "units"
                                    ? l.claimedInstalledQtyMilli
                                    : l.installedQtyMilli,
                                )}{" "}
                                / {qty(l.budgetQtyMilli)} {l.unit}
                              </span>
                            )}
                          </div>
                          {!estimateDraft && l.earnDerivation ? (
                            <div
                              className="col-span-2 text-label text-pretty text-muted-foreground"
                              data-testid="earn-derivation"
                              data-text="label"
                            >
                              <DerivationText text={l.earnDerivation} />
                            </div>
                          ) : null}
                          {!estimateDraft && l.forecastDerivation ? (
                            <div
                              className="col-span-2 text-label text-pretty text-muted-foreground"
                              data-testid="forecast-derivation"
                              data-text="label"
                            >
                              <DerivationText text={l.forecastDerivation} />
                            </div>
                          ) : null}
                        </div>
                      </details>
                    </>
                  ) : (
                    <>
                      <div
                        data-text="label"
                        className="mt-1 text-label text-muted-foreground"
                      >
                        {category
                          ? COST_CATEGORY_LABEL[category]
                          : VALUE_SETS[valueSet].label}
                      </div>
                      <Figure variant="primary" className="mt-0.5 block">
                        {category ? (
                          <CategoryAmount cents={categoryCents(n.money.ce, category)} />
                        ) : showDashBudget ? (
                          <MetricDash />
                        ) : (
                          <Money cents={centsOf(n.money, valueSet)} />
                        )}
                      </Figure>
                    </>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
