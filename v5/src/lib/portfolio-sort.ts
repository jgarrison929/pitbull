import type { Status } from "@/lib/status";

/**
 * Portfolio table sort, shared by the server render and header links.
 *
 * Query params (both required; anything else keeps job-number order):
 * - `sort`: job | contract | complete | cpi | spi | eac | status
 * - `dir`: asc | desc
 *
 * Example: `/app?sort=contract&dir=desc`
 *
 * CPI and SPI sort by the index (the 0.96), not the dollar variance beside it.
 * Draft rows have no complete / CPI / SPI / EAC / status, so they sort last
 * in both directions. Ties break by job number, ascending.
 * The first click on a column sorts ascending; the next click flips direction.
 */

export const PORTFOLIO_SORT_KEYS = [
  "job",
  "contract",
  "complete",
  "cpi",
  "spi",
  "eac",
  "status",
] as const;

export type PortfolioSortKey = (typeof PORTFOLIO_SORT_KEYS)[number];
export type PortfolioSortDir = "asc" | "desc";

export type PortfolioSort = {
  sort: PortfolioSortKey;
  dir: PortfolioSortDir;
};

export const PORTFOLIO_COLUMNS: {
  key: PortfolioSortKey;
  label: string;
  right: boolean;
}[] = [
  { key: "job", label: "Job", right: false },
  { key: "contract", label: "Contract", right: true },
  { key: "complete", label: "Complete", right: false },
  { key: "cpi", label: "CPI · cost var.", right: true },
  { key: "spi", label: "SPI · sched. var.", right: true },
  { key: "eac", label: "EAC", right: true },
  { key: "status", label: "Status", right: false },
];

/** Same severity order the status rule uses: on track, then watch, then at risk. */
const STATUS_RANK: Record<Status, number> = {
  "on-track": 0,
  watch: 1,
  "at-risk": 2,
};

export type PortfolioSortJob = {
  job: { number: string; name: string; contractCents: number };
  percent: number;
  cpi: number | null;
  spi: number | null;
  eacCents: number;
  status: Status | null;
  estimateDraft: boolean;
};

type SortValue = number | string | null;

function isSortKey(value: string | null): value is PortfolioSortKey {
  return (
    value != null &&
    (PORTFOLIO_SORT_KEYS as readonly string[]).includes(value)
  );
}

export function portfolioQueryFromRecord(
  raw: Record<string, string | string[] | undefined>,
): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    for (const entry of Array.isArray(value) ? value : [value]) {
      params.append(key, entry);
    }
  }
  return params;
}

/** Null when `sort` or `dir` is missing or not one of the accepted values. */
export function parsePortfolioSort(params: {
  get(name: string): string | null;
}): PortfolioSort | null {
  const sort = params.get("sort")?.trim() ?? null;
  const dir = params.get("dir")?.trim() ?? null;
  if (!isSortKey(sort)) return null;
  if (dir !== "asc" && dir !== "desc") return null;
  return { sort, dir };
}

export function nextPortfolioSort(
  current: PortfolioSort | null,
  key: PortfolioSortKey,
): PortfolioSort {
  if (current?.sort === key) {
    return { sort: key, dir: current.dir === "asc" ? "desc" : "asc" };
  }
  return { sort: key, dir: "asc" };
}

export function portfolioAriaSort(
  current: PortfolioSort | null,
  key: PortfolioSortKey,
): "ascending" | "descending" | "none" {
  if (current?.sort !== key) return "none";
  return current.dir === "asc" ? "ascending" : "descending";
}

/** `/app?sort=…&dir=…`, preserving unrelated query params. */
export function portfolioSortHref(
  current: URLSearchParams,
  next: PortfolioSort,
): string {
  const params = new URLSearchParams();
  for (const [name, value] of current.entries()) {
    if (name === "sort" || name === "dir") continue;
    params.append(name, value);
  }
  params.set("sort", next.sort);
  params.set("dir", next.dir);
  return `/app?${params.toString()}`;
}

function sortValue(job: PortfolioSortJob, key: PortfolioSortKey): SortValue {
  if (key === "job") return job.job.name;
  if (key === "contract") return job.job.contractCents;
  // Draft complete / CPI / SPI / EAC / status render as —, not as zero.
  if (job.estimateDraft) return null;
  switch (key) {
    case "complete":
      return job.percent;
    case "cpi":
      return job.cpi;
    case "spi":
      return job.spi;
    case "eac":
      return job.eacCents;
    case "status":
      return job.status == null ? null : STATUS_RANK[job.status];
    default:
      return null;
  }
}

function compareValues(a: SortValue, b: SortValue, dir: PortfolioSortDir): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  let cmp = 0;
  if (typeof a === "string" && typeof b === "string") {
    cmp = a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });
  } else if (typeof a === "number" && typeof b === "number") {
    cmp = a < b ? -1 : a > b ? 1 : 0;
  }
  return dir === "desc" ? -cmp : cmp;
}

export function sortPortfolioJobs<T extends PortfolioSortJob>(
  jobs: readonly T[],
  sort: PortfolioSort,
): T[] {
  return jobs
    .map((job, index) => ({ job, index }))
    .sort((a, b) => {
      const cmp = compareValues(
        sortValue(a.job, sort.sort),
        sortValue(b.job, sort.sort),
        sort.dir,
      );
      if (cmp !== 0) return cmp;
      const byNumber = a.job.job.number.localeCompare(b.job.job.number);
      return byNumber !== 0 ? byNumber : a.index - b.index;
    })
    .map((entry) => entry.job);
}
