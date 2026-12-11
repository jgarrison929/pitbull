import { Suspense } from "react";
import { Assistant } from "@/components/app/assistant";
import { Kpi, KpiStrip, PageHeader, Section } from "@/components/app/page";
import { ScrollToHash } from "@/components/app/scroll-to-hash";
import { Money, StatusIndex } from "@/components/app/format";
import { NextSteps } from "@/components/app/next-steps";
import { PortfolioTable } from "@/components/app/portfolio-table";
import { usdCents, usdShort } from "@/lib/ev";
import { PORTFOLIO_JOBS_ID, portfolioKpiHref } from "@/lib/portfolio-kpi";
import {
  parsePortfolioSort,
  portfolioQueryFromRecord,
  sortPortfolioJobs,
} from "@/lib/portfolio-sort";
import { atRiskSummaryParts, showsCostIndexes } from "@/lib/role-fit";
import { getPortfolio } from "@/server/data";
import { getNextSteps } from "@/server/next-steps";
import { requireUser } from "@/server/session";

const PURPOSE = "Your next tasks across every job, then the portfolio.";

export default function PortfolioPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <Suspense fallback={<PortfolioSkeleton />}>
      <Portfolio searchParams={searchParams} />
    </Suspense>
  );
}

async function Portfolio({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = portfolioQueryFromRecord(await searchParams);
  const sort = parsePortfolioSort(query);
  const user = await requireUser();
  const [portfolioData, nextSteps] = await Promise.all([
    getPortfolio(user.companyId),
    getNextSteps(user),
  ]);
  const { activeJobCount, totals, contractCents } = portfolioData;
  const jobs = sort
    ? sortPortfolioJobs(portfolioData.jobs, sort)
    : portfolioData.jobs;
  // PageHeader owns the page title + purpose (5.0.4-b); NextSteps is untitled.
  const next = <NextSteps data={nextSteps} titled={false} role={user.role} />;
  const costIndexes = showsCostIndexes(user.role);
  const atRiskLines =
    user.role === "executive"
      ? portfolioData.jobs
          .filter((p) => !p.estimateDraft)
          .map((p) => {
            const parts = atRiskSummaryParts({
              shortName: p.job.shortName,
              number: p.job.number,
              cpi: p.cpi,
              spi: p.spi,
              costVarianceCents: p.costVarianceCents,
              scheduleVarianceCents: p.scheduleVarianceCents,
            });
            return parts
              ? { href: `/app/jobs/${p.job.number}`, ...parts }
              : null;
          })
          .filter(
            (row): row is { href: string; text: string; cents: number } =>
              row != null,
          )
      : [];

  if (user.role === "foreman") {
    // One PageHeader for all widths — phone/desktop must not each mount purpose.
    return (
      <>
        <PageHeader
          title="What needs you today"
          purpose={PURPOSE}
          meta={user.title}
        />
        <div
          className="flex flex-col gap-3 md:hidden"
          data-testid="foreman-phone"
        >
          {next}
          <Assistant variant="page" compact />
        </div>
        <div className="hidden md:contents">
          {next}
          <Section
            className="min-w-0 max-w-full"
            title="Jobs"
            meta="Active jobs and percent complete"
          >
            <PortfolioTable
              jobs={jobs}
              role={user.role}
              sort={sort}
              query={query}
            />
          </Section>
        </div>
      </>
    );
  }

  return (
    <>
      <ScrollToHash id={PORTFOLIO_JOBS_ID} />
      {/*
        Next steps sit above the title at every width. On a 320×568 phone the
        job strip plus the title pushed the first task past the bottom edge
        (exec bottom 663, PM bottom 615). The h1 stays on the page; the task
        is what has to be fully in view.
      */}
      {next}
      <PageHeader
        title="What needs you today"
        purpose={PURPOSE}
        meta={`${activeJobCount} active jobs · earned value to date`}
      />
      {atRiskLines.length > 0 ? (
        <ul
          className="flex flex-col gap-2 text-sm max-[640px]:text-body"
          data-testid="at-risk-summary"
        >
          {atRiskLines.map((row) => (
            <li key={row.href}>
              <a
                href={row.href}
                className="tap-target block w-full min-w-0 underline-offset-2 hover:underline max-[640px]:min-h-11"
              >
                <span className="whitespace-normal">
                  <AtRiskAmount text={row.text} cents={row.cents} />
                </span>
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      <KpiStrip>
        <Kpi
          label="Contract value"
          value={<Money cents={contractCents} />}
          sub={`${activeJobCount} active jobs`}
          testId="kpi-contract"
          href={portfolioKpiHref("contract")}
        />
        <Kpi
          label="Earned to date"
          value={<Money cents={totals.earnedCents} />}
          sub={`vs ${usdShort(totals.plannedCents)} planned`}
          testId="kpi-earned"
          href={portfolioKpiHref("earned")}
        />
        {costIndexes ? (
          <>
            <Kpi
              label="Portfolio CPI"
              value={
                <StatusIndex
                  index={totals.cpi}
                  varianceCents={totals.costVarianceCents}
                />
              }
              sub="earned ÷ actual · cost variance"
              testId="kpi-cpi"
              href={portfolioKpiHref("cpi")}
            />
            <Kpi
              label="Portfolio SPI"
              value={
                <StatusIndex
                  index={totals.spi}
                  varianceCents={totals.scheduleVarianceCents}
                />
              }
              sub="earned ÷ planned · schedule variance"
              testId="kpi-spi"
              href={portfolioKpiHref("spi")}
            />
          </>
        ) : null}
      </KpiStrip>
      <Section
        id={PORTFOLIO_JOBS_ID}
        className="min-w-0 max-w-full"
        title="Jobs"
        meta={
          costIndexes
            ? "EAC is the sum of each job's per-item forecasts · EV/AC/PV at last lock"
            : "Active jobs and percent complete"
        }
      >
        <PortfolioTable
          jobs={jobs}
          role={user.role}
          sort={sort}
          query={query}
        />
      </Section>
    </>
  );
}

function AtRiskAmount({ text, cents }: { text: string; cents: number }) {
  const short = usdShort(Math.abs(cents));
  const at = text.indexOf(short);
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <span className="tabular-nums" title={usdCents(cents)} data-cents={cents}>
        {short}
      </span>
      {text.slice(at + short.length)}
    </>
  );
}

function PortfolioSkeleton() {
  return (
    <div className="flex flex-col gap-5" aria-busy="true">
      <div className="h-7 w-40 animate-pulse rounded bg-muted" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-20 animate-pulse rounded-lg bg-muted" />
        ))}
      </div>
      <div className="h-64 animate-pulse rounded-lg bg-muted" />
    </div>
  );
}
