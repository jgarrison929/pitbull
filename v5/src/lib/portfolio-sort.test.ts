import { describe, expect, it } from "vitest";
import {
  nextPortfolioSort,
  parsePortfolioSort,
  portfolioAriaSort,
  portfolioQueryFromRecord,
  portfolioSortHref,
  sortPortfolioJobs,
  type PortfolioSortJob,
} from "./portfolio-sort";

function job(
  number: string,
  name: string,
  fields: Partial<{
    contract: number;
    percent: number;
    cpi: number | null;
    spi: number | null;
    eac: number;
    status: PortfolioSortJob["status"];
    draft: boolean;
  }> = {},
): PortfolioSortJob {
  return {
    job: {
      number,
      name,
      contractCents: fields.contract ?? 0,
    },
    percent: fields.percent ?? 0,
    cpi: fields.cpi === undefined ? null : fields.cpi,
    spi: fields.spi === undefined ? null : fields.spi,
    eacCents: fields.eac ?? 0,
    status: fields.status === undefined ? null : fields.status,
    estimateDraft: fields.draft ?? false,
  };
}

const cedar = job("25-031", "Cedar Creek Bridge Replacement", {
  contract: 14_600_000_00,
  percent: 0.5,
  cpi: 0.78,
  spi: 1.1,
  eac: 14_700_000_00,
  status: "at-risk",
});
const sr99 = job("24-118", "SR-99 / Airport Way Interchange", {
  contract: 48_600_000_00,
  percent: 0.69,
  cpi: 0.97,
  spi: 1.14,
  eac: 44_300_000_00,
  status: "watch",
});
const culvert = job("24-077", "I-5 Culvert & Drainage Rehab", {
  contract: 9_800_000_00,
  percent: 0.8,
  cpi: 0.96,
  spi: 0.91,
  eac: 9_000_000_00,
  status: "at-risk",
});
const harbor = job("26-010", "Harbor Side Abutment — Phase 1", {
  contract: 2_400_000_00,
  percent: 0,
  cpi: 0,
  spi: 0,
  eac: 0,
  draft: true,
});

const jobs = [sr99, culvert, cedar, harbor];

describe("parsePortfolioSort", () => {
  it("accepts each sort key with asc or desc", () => {
    expect(parsePortfolioSort(new URLSearchParams("sort=contract&dir=desc"))).toEqual({
      sort: "contract",
      dir: "desc",
    });
    expect(parsePortfolioSort(new URLSearchParams("sort=cpi&dir=asc"))).toEqual({
      sort: "cpi",
      dir: "asc",
    });
    expect(parsePortfolioSort(new URLSearchParams("sort=status&dir=asc"))?.sort).toBe(
      "status",
    );
  });

  it("ignores missing, unknown, and partial params", () => {
    expect(parsePortfolioSort(new URLSearchParams())).toBeNull();
    expect(parsePortfolioSort(new URLSearchParams("sort=contract"))).toBeNull();
    expect(parsePortfolioSort(new URLSearchParams("dir=desc"))).toBeNull();
    expect(parsePortfolioSort(new URLSearchParams("sort=budget&dir=desc"))).toBeNull();
    expect(parsePortfolioSort(new URLSearchParams("sort=contract&dir=down"))).toBeNull();
    expect(parsePortfolioSort(new URLSearchParams("sort=CONTRACT&dir=asc"))).toBeNull();
  });

  it("reads the first value from a Next searchParams record", () => {
    const params = portfolioQueryFromRecord({
      sort: ["eac", "job"],
      dir: "desc",
      focus: "cpi",
    });
    expect(parsePortfolioSort(params)).toEqual({ sort: "eac", dir: "desc" });
    expect(params.get("focus")).toBe("cpi");
  });
});

describe("header toggle", () => {
  it("starts at ascending and then flips", () => {
    expect(nextPortfolioSort(null, "contract")).toEqual({
      sort: "contract",
      dir: "asc",
    });
    const asc = { sort: "contract" as const, dir: "asc" as const };
    expect(nextPortfolioSort(asc, "contract").dir).toBe("desc");
    expect(nextPortfolioSort({ sort: "contract", dir: "desc" }, "contract").dir).toBe(
      "asc",
    );
    expect(nextPortfolioSort(asc, "cpi")).toEqual({ sort: "cpi", dir: "asc" });
  });

  it("maps the active column to aria-sort", () => {
    const current = { sort: "complete" as const, dir: "desc" as const };
    expect(portfolioAriaSort(current, "complete")).toBe("descending");
    expect(portfolioAriaSort(current, "job")).toBe("none");
    expect(portfolioAriaSort(null, "job")).toBe("none");
    expect(portfolioAriaSort({ sort: "job", dir: "asc" }, "job")).toBe("ascending");
  });

  it("builds a deep link and keeps unrelated params", () => {
    const current = new URLSearchParams("focus=earned&sort=job&dir=asc");
    expect(
      portfolioSortHref(current, { sort: "contract", dir: "desc" }),
    ).toBe("/app?focus=earned&sort=contract&dir=desc");
  });
});

describe("sortPortfolioJobs", () => {
  it("sorts every column and keeps drafts last when the cell is blank", () => {
    const names = (sort: Parameters<typeof sortPortfolioJobs>[1]) =>
      sortPortfolioJobs(jobs, sort).map((j) => j.job.number);

    expect(names({ sort: "job", dir: "asc" })).toEqual([
      "25-031",
      "26-010",
      "24-077",
      "24-118",
    ]);
    expect(names({ sort: "job", dir: "desc" })).toEqual([
      "24-118",
      "24-077",
      "26-010",
      "25-031",
    ]);
    expect(names({ sort: "contract", dir: "asc" })).toEqual([
      "26-010",
      "24-077",
      "25-031",
      "24-118",
    ]);
    expect(names({ sort: "contract", dir: "desc" })).toEqual([
      "24-118",
      "25-031",
      "24-077",
      "26-010",
    ]);
    expect(names({ sort: "complete", dir: "asc" })).toEqual([
      "25-031",
      "24-118",
      "24-077",
      "26-010",
    ]);
    expect(names({ sort: "complete", dir: "desc" })).toEqual([
      "24-077",
      "24-118",
      "25-031",
      "26-010",
    ]);
    expect(names({ sort: "cpi", dir: "asc" })).toEqual([
      "25-031",
      "24-077",
      "24-118",
      "26-010",
    ]);
    expect(names({ sort: "cpi", dir: "desc" })).toEqual([
      "24-118",
      "24-077",
      "25-031",
      "26-010",
    ]);
    expect(names({ sort: "spi", dir: "asc" })).toEqual([
      "24-077",
      "25-031",
      "24-118",
      "26-010",
    ]);
    expect(names({ sort: "eac", dir: "desc" })).toEqual([
      "24-118",
      "25-031",
      "24-077",
      "26-010",
    ]);
    expect(names({ sort: "status", dir: "asc" })).toEqual([
      "24-118",
      "24-077",
      "25-031",
      "26-010",
    ]);
    expect(names({ sort: "status", dir: "desc" })).toEqual([
      "24-077",
      "25-031",
      "24-118",
      "26-010",
    ]);
  });

  it("does not treat a draft's hidden zeros as a real CPI or EAC", () => {
    const sorted = sortPortfolioJobs([harbor, cedar], {
      sort: "cpi",
      dir: "asc",
    });
    expect(sorted.map((j) => j.job.number)).toEqual(["25-031", "26-010"]);
    const eac = sortPortfolioJobs([harbor, cedar], { sort: "eac", dir: "asc" });
    expect(eac.map((j) => j.job.number)).toEqual(["25-031", "26-010"]);
  });

  it("breaks ties by job number and does not mutate the input", () => {
    const watchA = job("25-100", "Alpha", { status: "watch", cpi: 1 });
    const watchB = job("24-050", "Beta", { status: "watch", cpi: 1 });
    const input = [watchA, watchB];
    expect(
      sortPortfolioJobs(input, { sort: "status", dir: "asc" }).map(
        (j) => j.job.number,
      ),
    ).toEqual(["24-050", "25-100"]);
    expect(input.map((j) => j.job.number)).toEqual(["25-100", "24-050"]);
  });
});
