import { describe, expect, it } from "vitest";
import { PORTFOLIO_KPI_LINKS, portfolioKpiHref } from "./portfolio-kpi";

describe("portfolio KPI breakdown links", () => {
  it("points each card at the jobs table sorted by that metric", () => {
    expect(portfolioKpiHref("contract")).toBe(
      "/app?sort=contract&dir=desc#jobs",
    );
    // No earned-dollar column. Percent complete is the share of budget earned.
    expect(PORTFOLIO_KPI_LINKS.earned).toEqual({
      sort: "complete",
      dir: "desc",
    });
    expect(portfolioKpiHref("earned")).toBe(
      "/app?sort=complete&dir=desc#jobs",
    );
    // Worst cost and schedule performance first.
    expect(portfolioKpiHref("cpi")).toBe("/app?sort=cpi&dir=asc#jobs");
    expect(portfolioKpiHref("spi")).toBe("/app?sort=spi&dir=asc#jobs");
  });
});
