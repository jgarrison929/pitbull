import { expect, test, type Page } from "@playwright/test";
import { SHB_FIXTURE } from "@/lib/budget";
import { usdCents, usdShort } from "@/lib/ev";

/**
 * Current-estimate category amounts on a CSV job open that job's cost codes
 * filtered to the category. Harbor 26-010 is the seeded SHB estimate.
 */

const JOB = "26-010";

async function signIn(page: Page, role = "superintendent") {
  await page.goto("/login");
  await page.getByTestId(`role-${role}`).click();
  await expect(page).toHaveURL(/\/app/);
}

function visibleRows(page: Page, code: string) {
  return page
    .locator(`[data-testid="cost-tree-row"][data-code="${code}"]`)
    .locator("visible=true");
}

test("clicking equipment opens only that category's cost codes", async ({
  page,
}) => {
  await signIn(page);
  await page.goto(`/app/jobs/${JOB}`);
  await expect(page.getByTestId("estimate-categories").locator("a")).toHaveCount(
    4,
  );

  const equipment = SHB_FIXTURE.categories.equipmentCents;
  const link = page.getByTestId("estimate-equipment");
  await expect(link).toHaveAttribute(
    "href",
    `/app/jobs/${JOB}?category=equipment#cost-codes`,
  );
  await expect(link.locator("[data-cents]")).toHaveAttribute(
    "data-cents",
    String(equipment),
  );
  await expect(link).toContainText(usdShort(equipment));

  await link.click();
  await expect(page).toHaveURL(
    new RegExp(`/app/jobs/${JOB}\\?category=equipment`),
  );
  await expect(link).toHaveAttribute("aria-current", "page");

  const filter = page.getByTestId("cost-category-filter");
  await expect(filter).toHaveAttribute("data-category", "equipment");
  await expect(filter).toContainText("Equipment");
  await expect(filter).toContainText(usdCents(equipment));
  await expect(filter).toContainText(usdShort(equipment));
  await expect(filter.locator("[data-cents]")).toHaveAttribute(
    "data-cents",
    String(equipment),
  );
  await expect(page.getByTestId("value-set")).toHaveCount(0);

  await expect(visibleRows(page, "02-100")).toHaveAttribute(
    "data-category-cents",
    "750000",
  );
  await expect(visibleRows(page, "02-200")).toHaveAttribute(
    "data-category-cents",
    "280000",
  );
  await expect(visibleRows(page, "02")).toHaveAttribute(
    "data-category-cents",
    String(equipment),
  );
  await expect(visibleRows(page, "02-100").getByTestId("category-amount")).toHaveText(
    "$7,500.00",
  );
  await expect(visibleRows(page, "02-200").getByTestId("category-amount")).toHaveText(
    "$2,800.00",
  );
  await expect(page.locator('[data-testid="cost-tree-row"][data-code="03-100"]')).toHaveCount(
    0,
  );
  await expect(page.locator('[data-testid="cost-tree-row"][data-code="03-200"]')).toHaveCount(
    0,
  );
  await expect(page.getByTestId("cost-category-total-footer").locator("[data-cents]")).toHaveAttribute(
    "data-cents",
    String(equipment),
  );

  await page.reload();
  await expect(page).toHaveURL(/category=equipment/);
  await expect(page.getByTestId("cost-category-filter")).toBeVisible();
  await expect(visibleRows(page, "02-100")).toBeVisible();
  await expect(page.locator('[data-testid="cost-tree-row"][data-code="03-100"]')).toHaveCount(
    0,
  );

  await page.getByTestId("cost-category-clear").click();
  await expect(page).not.toHaveURL(/category=/);
  await expect(page.getByTestId("cost-category-filter")).toHaveCount(0);
  await expect(page.getByTestId("value-set")).toBeVisible();
  await expect(visibleRows(page, "03-100")).toBeVisible();
  await expect(visibleRows(page, "03-200")).toBeVisible();
});

test("each category deep link shows only that category and matches its total", async ({
  page,
}) => {
  await signIn(page);
  const cases = [
    {
      category: "labor",
      cents: SHB_FIXTURE.categories.laborCents,
      present: ["02-100", "02-200", "03-100"],
      absent: ["03-200"],
    },
    {
      category: "material",
      cents: SHB_FIXTURE.categories.materialCents,
      present: ["02-200", "03-100"],
      absent: ["02-100", "03-200"],
    },
    {
      category: "sub",
      cents: SHB_FIXTURE.categories.subCents,
      present: ["03-200"],
      absent: ["02-100", "02-200", "03-100"],
    },
  ] as const;

  for (const c of cases) {
    await page.goto(`/app/jobs/${JOB}?category=${c.category}`);
    await expect(page.getByTestId("cost-category-filter")).toHaveAttribute(
      "data-category",
      c.category,
    );
    await expect(
      page.getByTestId("cost-category-filter").locator("[data-cents]"),
    ).toHaveAttribute("data-cents", String(c.cents));
    let leafSum = 0;
    for (const code of c.present) {
      const row = visibleRows(page, code);
      await expect(row).toBeVisible();
      leafSum += Number(await row.getAttribute("data-category-cents"));
    }
    expect(leafSum).toBe(c.cents);
    for (const code of c.absent) {
      await expect(
        page.locator(`[data-testid="cost-tree-row"][data-code="${code}"]`),
      ).toHaveCount(0);
    }
  }

  await page.goto(`/app/jobs/${JOB}?category=nope`);
  await expect(page.getByTestId("cost-category-filter")).toHaveCount(0);
  await expect(visibleRows(page, "03-100")).toBeVisible();
  await expect(visibleRows(page, "02-100")).toBeVisible();
});

test("foreman category banner never says CPI; executive keeps the CPI sentence", async ({
  page,
}) => {
  // 5.0.4-b check 2: the foreman has no CPI column. Word match is case-sensitive.
  const foremanSentence =
    "Earned and actual are for the whole cost code, not this category.";
  const executiveSentence =
    "Earned, actual, and CPI are the whole cost code, not this category.";
  const categories = ["labor", "material", "equipment", "sub", "junk"] as const;

  await signIn(page, "foreman");
  for (const category of categories) {
    await page.goto(`/app/jobs/${JOB}?category=${category}`);
    const banner = page.getByTestId("cost-category-filter");
    const text = (await banner.count()) > 0 ? await banner.innerText() : "";
    expect(text, `foreman ?category=${category}`).not.toMatch(/\bCPI\b/);
    if (category === "junk") {
      await expect(banner).toHaveCount(0);
    } else {
      await expect(banner).toBeVisible();
      await expect(banner).toContainText(foremanSentence);
    }
  }

  await signIn(page, "executive");
  await page.goto(`/app/jobs/${JOB}?category=labor`);
  const executiveBanner = page.getByTestId("cost-category-filter");
  await expect(executiveBanner).toBeVisible();
  await expect(executiveBanner).toContainText(executiveSentence);
  expect(await executiveBanner.innerText()).toMatch(/\bCPI\b/);
});

test("equipment filter on a phone survives in the URL and does not scroll sideways", async ({
  browser,
}) => {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  await signIn(page);
  await page.goto(`/app/jobs/${JOB}`);
  const equipmentLink = page.getByTestId("estimate-equipment");
  await equipmentLink.scrollIntoViewIfNeeded();
  const box = await equipmentLink.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  await equipmentLink.click();
  await expect(page).toHaveURL(/category=equipment/);
  await expect(page.getByTestId("cost-category-filter")).toBeVisible();
  await expect(visibleRows(page, "02-100").getByTestId("category-amount")).toHaveText(
    "$7,500.00",
  );
  await expect(
    page.locator('[data-testid="cost-tree-row"][data-code="03-200"]'),
  ).toHaveCount(0);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await page.getByTestId("cost-category-clear").click();
  await expect(page).not.toHaveURL(/category=/);
  await expect(visibleRows(page, "03-200")).toBeVisible();
  await page.close();
});
