import { expect, test, type Page } from "@playwright/test";

async function signIn(page: Page, role = "executive") {
  await page.goto("/login");
  await page.getByTestId(`role-${role}`).click();
  await expect(page).toHaveURL(/\/app/);
  // Hard nav after role card — login page (and its purpose) must leave the DOM.
  await expect(page.locator('[data-testid="page-purpose"]')).toHaveCount(1);
  await expect(
    page.getByText("Each card signs you in to your own demo sandbox."),
  ).toHaveCount(0);
}

test("portfolio reads the visitor's sandbox from Postgres", async ({
  page,
}) => {
  await signIn(page);
  const main = page.locator("main");
  // One page h1 (PageHeader); NextSteps is untitled so this is not strict-mode 2.
  await expect(
    main.getByRole("heading", { level: 1, name: "What needs you today" }),
  ).toHaveCount(1);
  await expect(main.getByTestId("page-purpose")).toHaveCount(1);
  await expect(main.getByTestId("page-purpose")).toContainText(
    /next tasks across every job/i,
  );
  await expect(main.getByTestId("next-steps")).toBeVisible();
  const table = page.getByTestId("portfolio-table");
  for (const name of [
    "SR-99 / Airport Way Interchange",
    "Cedar Creek Bridge Replacement",
    "I-5 Culvert & Drainage Rehab",
  ]) {
    await expect(table.getByRole("link", { name })).toBeVisible();
  }
  // Draft 26-010 is listed but not in the active count / health roll-up.
  // Count appears in the page meta and the contract KPI — both must agree.
  await expect(page.getByText(/3 active jobs/)).toHaveCount(2);
  // Desktop table + phone list both render; assert the visible draft row.
  const draft = table.locator("[data-estimate=draft]").locator("visible=true");
  await expect(draft).toContainText("Harbor Side Abutment");
  await expect(draft.getByTestId("draft-label")).toBeVisible();
  await expect(draft.getByTestId("metric-dash").first()).toHaveText("—");
  await expect(page.getByTestId("kpi-cpi")).toHaveText(/^\d\.\d\d[+−]\$/);
  // No developer footers on product screens.
  await expect(page.getByText("Live from Postgres")).toHaveCount(0);
  await expect(page.getByText("not seed-only")).toHaveCount(0);
});

const KPI_CARDS = [
  {
    name: /Contract value/,
    testId: "kpi-contract",
    href: "/app?sort=contract&dir=desc#jobs",
    column: "contract",
    ariaSort: "descending",
    jobs: [
      "SR-99 / Airport Way Interchange",
      "Cedar Creek Bridge Replacement",
      "I-5 Culvert & Drainage Rehab",
      "Harbor Side Abutment — Phase 1",
    ],
  },
  {
    name: /Earned to date/,
    testId: "kpi-earned",
    // No earned-dollar column. Percent complete is the share of budget earned.
    href: "/app?sort=complete&dir=desc#jobs",
    column: "complete",
    ariaSort: "descending",
    jobs: [
      "I-5 Culvert & Drainage Rehab",
      "SR-99 / Airport Way Interchange",
      "Cedar Creek Bridge Replacement",
      "Harbor Side Abutment — Phase 1",
    ],
  },
  {
    name: /Portfolio CPI/,
    testId: "kpi-cpi",
    href: "/app?sort=cpi&dir=asc#jobs",
    column: "cpi",
    ariaSort: "ascending",
    jobs: [
      "Cedar Creek Bridge Replacement",
      "I-5 Culvert & Drainage Rehab",
      "SR-99 / Airport Way Interchange",
      "Harbor Side Abutment — Phase 1",
    ],
  },
  {
    name: /Portfolio SPI/,
    testId: "kpi-spi",
    href: "/app?sort=spi&dir=asc#jobs",
    column: "spi",
    ariaSort: "ascending",
    jobs: [
      "I-5 Culvert & Drainage Rehab",
      "Cedar Creek Bridge Replacement",
      "SR-99 / Airport Way Interchange",
      "Harbor Side Abutment — Phase 1",
    ],
  },
] as const;

test("portfolio KPI cards link to the jobs table sorted by that metric", async ({
  page,
}) => {
  await signIn(page, "pm");

  for (const card of KPI_CARDS) {
    const link = page.getByRole("link", { name: card.name });
    await expect(link).toHaveAttribute("href", card.href);
    await expect(link.getByTestId(card.testId)).toBeVisible();
  }

  const contract = page.getByRole("link", { name: /Contract value/ });
  const label = contract.locator("div").first();
  await expect(label).toHaveCSS("text-decoration-line", "none");
  await contract.hover();
  await expect(label).toHaveCSS("text-decoration-line", "underline");
  await page.waitForTimeout(200);
  const hoverBg = await contract.evaluate(
    (el) => getComputedStyle(el).backgroundColor,
  );
  await page.mouse.move(0, 0);
  const plainBg = await contract.evaluate(
    (el) => getComputedStyle(el).backgroundColor,
  );
  expect(hoverBg).not.toBe(plainBg);

  // Programmatic focus is not :focus-visible. A keyboard round-trip is.
  await contract.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(contract).toBeFocused();
  const ring = await contract.evaluate((el) => getComputedStyle(el).boxShadow);
  expect(ring).toContain("2px");
  await page.keyboard.press("Enter");

  for (const card of KPI_CARDS) {
    if (card.column !== "contract") {
      await page.getByRole("link", { name: card.name }).click();
    }
    await expect.poll(() => {
      const url = new URL(page.url());
      return `${url.pathname}${url.search}${url.hash}`;
    }).toBe(card.href);
    await expect.poll(() =>
      page.locator("#jobs").evaluate((el) => el.getBoundingClientRect().top),
    ).toBeLessThanOrEqual(20);
    await expect(page.getByTestId(`sort-${card.column}`)).toHaveAttribute(
      "data-sort-dir",
      card.ariaSort === "ascending" ? "asc" : "desc",
    );
    await expect(
      page.locator("th", { has: page.getByTestId(`sort-${card.column}`) }),
    ).toHaveAttribute("aria-sort", card.ariaSort);
    await expect(
      page.getByTestId("portfolio-table").getByRole("link"),
    ).toHaveText([...card.jobs]);
  }

  // Job-page KPI cards stay plain figures. Only the portfolio strip drills in.
  await page.goto("/app/jobs/25-031");
  const jobCpiInLink = await page
    .getByTestId("job-cpi")
    .evaluate((el) => el.closest("a") != null);
  expect(jobCpiInLink).toBe(false);
});

test("on a phone a portfolio KPI card scrolls to that jobs order", async ({
  browser,
}) => {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  await signIn(page, "pm");
  await page.getByRole("link", { name: /Portfolio CPI/ }).click();
  await expect.poll(() => {
    const url = new URL(page.url());
    return `${url.pathname}${url.search}${url.hash}`;
  }).toBe("/app?sort=cpi&dir=asc#jobs");
  await expect.poll(() =>
    page.locator("#jobs").evaluate((el) => el.getBoundingClientRect().top),
  ).toBeLessThanOrEqual(20);
  // The phone card link wraps the whole row. The job name is the wrapping line.
  // Other figures also wrap (5.0.4), so the name is the job-name hook.
  await expect(
    page.getByTestId("portfolio-cards").getByTestId("job-name"),
  ).toHaveText([
    "Cedar Creek Bridge Replacement",
    "I-5 Culvert & Drainage Rehab",
    "SR-99 / Airport Way Interchange",
    "Harbor Side Abutment — Phase 1",
  ]);
  await page.close();
});

test("job page shows budget vs earned value by cost code and tomorrow's plan", async ({
  page,
}) => {
  await signIn(page, "pm");
  await page
    .getByTestId("portfolio-table")
    .getByRole("link", { name: "Cedar Creek Bridge Replacement" })
    .click();
  await expect(page).toHaveURL(/\/app\/jobs\/25-031$/);
  // Virtualized tree: assert the filter count and that leaf codes mount as rows.
  await expect(page.getByTestId("cost-table")).toContainText("12 shown");
  await expect(
    page.getByTestId("cost-tree-row").filter({ hasText: "04-210" }),
  ).toBeVisible();
  await expect(
    page.getByTestId("cost-tree-row").filter({ hasText: "Mobilization" }),
  ).toBeVisible();
  await expect(page.getByTestId("job-cpi")).toHaveText(/^\d\.\d\d−\$/);
  await expect(page.getByTestId("plan-card")).toContainText("Bridge Crew 2");
  await expect(page.getByText("not seed-only")).toHaveCount(0);
  await expect(page.getByText("Live from Postgres")).toHaveCount(0);
});

test("on a phone the cost codes stack and nothing scrolls sideways", async ({
  browser,
}) => {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  await signIn(page, "pm");
  await page.goto("/app/jobs/25-031");
  await expect(page.getByTestId("cost-list")).toBeVisible();
  await expect(page.getByTestId("cost-table").locator("table")).toBeHidden();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await page.close();
});

/** Tablet: cards below lg so the 7-col table cannot expand the page. */
for (const width of [768, 800, 820] as const) {
  test(`portfolio at ${width}px uses cards and does not scroll sideways`, async ({
    browser,
  }) => {
    const page = await browser.newPage({
      viewport: { width, height: 900 },
    });
    await signIn(page, "pm");
    await page.goto("/app");
    await expect(page.getByTestId("portfolio-cards")).toBeVisible();
    await expect(page.getByTestId("portfolio-table").locator("table")).toBeHidden();
    const { scrollWidth, viewportWidth } = await page.evaluate(() => {
      const vv = window.visualViewport;
      return {
        scrollWidth: document.documentElement.scrollWidth,
        viewportWidth: vv?.width ?? window.innerWidth,
      };
    });
    expect(scrollWidth).toBeLessThanOrEqual(Math.ceil(viewportWidth));
    await page.close();
  });
}

test("an unknown job returns HTTP 404, not someone else's data", async ({
  page,
}) => {
  await signIn(page);
  const res = await page.goto("/app/jobs/99-999");
  expect(res?.status()).toBe(404);
  await expect(page.getByText("This page could not be found")).toBeVisible();
  await expect(page.getByTestId("cost-table")).toHaveCount(0);
});

const SEEDED_JOBS = {
  culvert: "I-5 Culvert & Drainage Rehab",
  sr99: "SR-99 / Airport Way Interchange",
  cedar: "Cedar Creek Bridge Replacement",
  harbor: "Harbor Side Abutment — Phase 1",
} as const;

/** Job-number order from the portfolio query, before any sort param. */
const NUMBER_ORDER = [
  SEEDED_JOBS.culvert,
  SEEDED_JOBS.sr99,
  SEEDED_JOBS.cedar,
  SEEDED_JOBS.harbor,
];

const SORT_ASC: Record<string, readonly string[]> = {
  job: [SEEDED_JOBS.cedar, SEEDED_JOBS.harbor, SEEDED_JOBS.culvert, SEEDED_JOBS.sr99],
  contract: [SEEDED_JOBS.harbor, SEEDED_JOBS.culvert, SEEDED_JOBS.cedar, SEEDED_JOBS.sr99],
  complete: [SEEDED_JOBS.cedar, SEEDED_JOBS.sr99, SEEDED_JOBS.culvert, SEEDED_JOBS.harbor],
  cpi: [SEEDED_JOBS.cedar, SEEDED_JOBS.culvert, SEEDED_JOBS.sr99, SEEDED_JOBS.harbor],
  spi: [SEEDED_JOBS.culvert, SEEDED_JOBS.cedar, SEEDED_JOBS.sr99, SEEDED_JOBS.harbor],
  eac: [SEEDED_JOBS.culvert, SEEDED_JOBS.cedar, SEEDED_JOBS.sr99, SEEDED_JOBS.harbor],
  status: [SEEDED_JOBS.sr99, SEEDED_JOBS.culvert, SEEDED_JOBS.cedar, SEEDED_JOBS.harbor],
};

const SORT_DESC: Record<string, readonly string[]> = {
  job: [SEEDED_JOBS.sr99, SEEDED_JOBS.culvert, SEEDED_JOBS.harbor, SEEDED_JOBS.cedar],
  contract: [SEEDED_JOBS.sr99, SEEDED_JOBS.cedar, SEEDED_JOBS.culvert, SEEDED_JOBS.harbor],
  complete: [SEEDED_JOBS.culvert, SEEDED_JOBS.sr99, SEEDED_JOBS.cedar, SEEDED_JOBS.harbor],
  cpi: [SEEDED_JOBS.sr99, SEEDED_JOBS.culvert, SEEDED_JOBS.cedar, SEEDED_JOBS.harbor],
  spi: [SEEDED_JOBS.sr99, SEEDED_JOBS.cedar, SEEDED_JOBS.culvert, SEEDED_JOBS.harbor],
  eac: [SEEDED_JOBS.sr99, SEEDED_JOBS.cedar, SEEDED_JOBS.culvert, SEEDED_JOBS.harbor],
  status: [SEEDED_JOBS.culvert, SEEDED_JOBS.cedar, SEEDED_JOBS.sr99, SEEDED_JOBS.harbor],
};

test("portfolio column headers sort the jobs and the URL keeps it", async ({
  page,
}) => {
  await signIn(page, "pm");
  const table = page.getByTestId("portfolio-table").locator("table");
  await table.scrollIntoViewIfNeeded();
  const names = table.getByTestId("job-link");
  await expect(names).toHaveText([...NUMBER_ORDER]);

  for (const key of Object.keys(SORT_ASC)) {
    await page.getByTestId(`sort-${key}`).click();
    await expect(page).toHaveURL(new RegExp(`[?&]sort=${key}&dir=asc`));
    await expect(page.getByTestId(`sort-${key}`)).toHaveAttribute(
      "data-sort-dir",
      "asc",
    );
    await expect(table.locator(`[aria-sort="ascending"]`)).toHaveCount(1);
    await expect(table.getByRole("columnheader", { name: headerName(key) })).toHaveAttribute(
      "aria-sort",
      "ascending",
    );
    await expect(names).toHaveText([...SORT_ASC[key]]);

    await page.getByTestId(`sort-${key}`).click();
    await expect(page).toHaveURL(new RegExp(`[?&]sort=${key}&dir=desc`));
    await expect(page.getByTestId(`sort-${key}`)).toHaveAttribute(
      "data-sort-dir",
      "desc",
    );
    await expect(table.getByRole("columnheader", { name: headerName(key) })).toHaveAttribute(
      "aria-sort",
      "descending",
    );
    await expect(page.getByTestId(`sort-${key}`).locator("svg")).toBeVisible();
    await expect(names).toHaveText([...SORT_DESC[key]]);
  }

  await page.reload();
  await expect(page).toHaveURL(/sort=status&dir=desc/);
  await expect(names).toHaveText([...SORT_DESC.status]);

  await page.goto("/app?sort=contract&dir=desc");
  await expect(names).toHaveText([...SORT_DESC.contract]);
  await expect(table.getByRole("columnheader", { name: "Contract" })).toHaveAttribute(
    "aria-sort",
    "descending",
  );

  await page.goto("/app?sort=nope&dir=desc");
  await expect(names).toHaveText([...NUMBER_ORDER]);
  await expect(table.locator('[aria-sort="none"]')).toHaveCount(7);
});

function headerName(key: string): string {
  switch (key) {
    case "job":
      return "Job";
    case "contract":
      return "Contract";
    case "complete":
      return "Complete";
    case "cpi":
      return "CPI · cost var.";
    case "spi":
      return "SPI · sched. var.";
    case "eac":
      return "EAC";
    case "status":
      return "Status";
    default:
      return key;
  }
}

test("clicking a job row outside the name opens that job", async ({ page }) => {
  await signIn(page, "pm");
  const table = page.getByTestId("portfolio-table").locator("table");
  const cedar = table
    .getByTestId("job-row")
    .filter({ hasText: "Cedar Creek Bridge Replacement" });
  await cedar.getByText("25-031 · PM Marcus Lee").click();
  await expect(page).toHaveURL(/\/app\/jobs\/25-031$/);

  await page.goto("/app");
  const culvert = table
    .getByTestId("job-row")
    .filter({ hasText: "I-5 Culvert & Drainage Rehab" });
  await culvert.getByText("$9.8M").click();
  await expect(page).toHaveURL(/\/app\/jobs\/24-077$/);
});

test("the job name stays a real link for the keyboard and ctrl-click", async ({
  page,
}) => {
  await signIn(page, "pm");
  const link = page
    .getByTestId("portfolio-table")
    .getByRole("link", { name: "Cedar Creek Bridge Replacement", exact: true });
  await expect(link).toHaveAttribute("href", "/app/jobs/25-031");
  await link.focus();
  await expect(link).toBeFocused();

  const popupPromise = page.context().waitForEvent("page");
  await link.click({ modifiers: ["Control"] });
  const popup = await popupPromise;
  await expect(popup).toHaveURL(/\/app\/jobs\/25-031$/);
  await popup.close();
  await expect(page).toHaveURL(/\/app\/?$/);

  await link.press("Enter");
  await expect(page).toHaveURL(/\/app\/jobs\/25-031$/);
});

test("a sorted portfolio URL reorders the phone cards", async ({ browser }) => {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  await signIn(page, "pm");
  await page.goto("/app?sort=contract&dir=asc");
  const cards = page.getByTestId("portfolio-cards").getByRole("link");
  await expect(cards.nth(0)).toContainText("Harbor Side Abutment");
  await expect(cards.nth(1)).toContainText("I-5 Culvert");
  await expect(cards.nth(2)).toContainText("Cedar Creek");
  await expect(cards.nth(3)).toContainText("SR-99");
  await page.reload();
  await expect(cards.nth(0)).toContainText("Harbor Side Abutment");
  await page.close();
});

test("a cost overrun is never green: Mobilization with CPI under 1 and lost money shows amber", async ({
  page,
}) => {
  await signIn(page, "pm");
  await page.goto("/app/jobs/25-031");
  const mob = page
    .getByTestId("cost-tree-row")
    .filter({ hasText: "Mobilization" });
  await expect(mob).toBeVisible();
  const cell = mob.locator("[data-status]");
  // Seed builds forward from invoices (not target CPI 0.98); overrun must stay amber.
  await expect(cell).toHaveAttribute("data-status", "watch");
  await expect(cell).toContainText("−$");
});
