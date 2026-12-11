/**
 * Portfolio KPI cards drill into the jobs table on the same page.
 *
 * The table sort lives in the URL (`sort` + `dir`). These links only name
 * the breakdown. They do not sort the rows themselves.
 *
 * Contract value is the sum of job contracts, so the breakdown is the
 * largest contracts first.
 *
 * Earned to date has no dollar column. Percent complete is the share of
 * each job's budget that has been earned, so `complete` descending is the
 * closest breakdown: the furthest-along jobs come first, and draft rows
 * (which show —) stay last. It is not a ranking by earned dollars — a
 * smaller job can be further along than the job that contributed the most
 * earned value.
 *
 * Portfolio CPI and SPI are portfolio-level indices. Ascending puts the
 * worst index first, which is the job pulling that number down.
 */
export const PORTFOLIO_JOBS_ID = "jobs";

export const PORTFOLIO_KPI_LINKS = {
  contract: { sort: "contract", dir: "desc" },
  earned: { sort: "complete", dir: "desc" },
  cpi: { sort: "cpi", dir: "asc" },
  spi: { sort: "spi", dir: "asc" },
} as const;

export type PortfolioKpiKey = keyof typeof PORTFOLIO_KPI_LINKS;

export function portfolioKpiHref(key: PortfolioKpiKey): string {
  const { sort, dir } = PORTFOLIO_KPI_LINKS[key];
  return `/app?sort=${sort}&dir=${dir}#${PORTFOLIO_JOBS_ID}`;
}
