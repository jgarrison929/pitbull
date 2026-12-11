import { expect, test, type Page } from "@playwright/test";

const WIDTHS = [320, 390, 480] as const;
const ROLES = ["executive", "pm", "superintendent", "foreman"] as const;
const CATEGORIES = ["labor", "material", "equipment", "sub"] as const;

async function signIn(page: Page, role: string) {
  await page.goto("/login");
  await page.getByTestId(`role-${role}`).click();
  await expect(page).toHaveURL(/\/app/);
}

async function box(page: Page, testId: string) {
  const loc = page.getByTestId(testId);
  await loc.scrollIntoViewIfNeeded();
  const b = await loc.boundingBox();
  expect(b, testId).toBeTruthy();
  return b!;
}

test("the company name is at least 44px tall on phones", async ({ browser }) => {
  for (const width of WIDTHS) {
    const page = await browser.newPage({
      viewport: { width, height: 700 },
      isMobile: true,
      hasTouch: true,
    });
    await signIn(page, "executive");
    for (const path of ["/app", "/app/jobs/25-031"]) {
      await page.goto(path);
      const b = await box(page, "company-name");
      expect(b.width, `${width} ${path} width`).toBeGreaterThanOrEqual(44);
      expect(b.height, `${width} ${path} height`).toBeGreaterThanOrEqual(44);
    }
    await page.close();
  }
});

test("every role's company name stays a 44px phone target", async ({
  browser,
}) => {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  for (const role of ROLES) {
    await signIn(page, role);
    const b = await box(page, "company-name");
    expect(b.height, role).toBeGreaterThanOrEqual(44);
    expect(b.width, role).toBeGreaterThanOrEqual(44);
  }
  await page.close();
});

test("Harbor category links are at least 44px on phones", async ({
  browser,
}) => {
  for (const width of WIDTHS) {
    const page = await browser.newPage({
      viewport: { width, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    await signIn(page, "pm");
    await page.goto("/app/jobs/26-010");
    await expect(page.getByTestId("estimate-categories")).toBeVisible();
    for (const category of CATEGORIES) {
      const b = await box(page, `estimate-${category}`);
      expect(b.width, `${width} ${category} width`).toBeGreaterThanOrEqual(44);
      expect(b.height, `${width} ${category} height`).toBeGreaterThanOrEqual(44);
    }
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `${width}`).toBeLessThanOrEqual(1);
    await page.close();
  }
});

test("an at-risk sentence stays one block of prose on the phone", async ({
  browser,
}) => {
  for (const theme of ["light", "dark"] as const) {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    await page.goto("/login");
    if (theme === "dark") {
      await page.context().addCookies([
        {
          name: "pcs_theme",
          value: "dark",
          url: new URL(page.url()).origin,
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      await page.reload();
    }
    await page.getByTestId("role-executive").click();
    await expect(page).toHaveURL(/\/app/);
    const lines = page.getByTestId("at-risk-summary").getByRole("link");
    await expect(lines.first()).toBeVisible();
    const n = await lines.count();
    expect(n).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) {
      const link = lines.nth(i);
      const text = (await link.innerText()).replace(/\s+/g, " ").trim();
      expect(text, theme).toMatch(/is (over cost|behind schedule):/);
      const layout = await link.evaluate((el) => {
        const cs = getComputedStyle(el);
        const linkBox = el.getBoundingClientRect();
        const amount = el.querySelector("[data-cents]");
        const amountBox = amount?.getBoundingClientRect();
        return {
          display: cs.display,
          width: linkBox.width,
          parent: el.parentElement?.getBoundingClientRect().width ?? 0,
          amountLeft: amountBox ? amountBox.left - linkBox.left : 0,
          amountTop: amountBox ? amountBox.top - linkBox.top : 0,
        };
      });
      expect(layout.display, theme).toBe("block");
      expect(layout.width, theme).toBeGreaterThan(layout.parent * 0.9);
      // Three flex columns put the amount in a middle column, not in the prose.
      expect(layout.amountLeft, theme).toBeLessThan(layout.width * 0.75);
      expect(layout.amountTop, theme).toBeLessThan(80);
    }
    await page.close();
  }
});

test("portfolio status pills stay inside the Jobs card at 1280", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, "executive");
  const card = page.locator("#jobs");
  await card.scrollIntoViewIfNeeded();
  const cardBox = await card.boundingBox();
  expect(cardBox).toBeTruthy();
  const wrap = card.locator("[data-testid=portfolio-table] > div").first();
  const wrapBox = await wrap.boundingBox();
  expect(wrapBox).toBeTruthy();
  expect(wrapBox!.x + wrapBox!.width).toBeLessThanOrEqual(
    cardBox!.x + cardBox!.width + 1,
  );
  const pills = card.locator("table [data-status]");
  const n = await pills.count();
  expect(n).toBeGreaterThan(0);
  for (let i = 0; i < n; i++) {
    const pill = pills.nth(i);
    await pill.scrollIntoViewIfNeeded();
    const b = await pill.boundingBox();
    expect(b).toBeTruthy();
    expect(b!.x + b!.width, await pill.innerText()).toBeLessThanOrEqual(
      cardBox!.x + cardBox!.width + 1,
    );
    expect(b!.x, await pill.innerText()).toBeGreaterThanOrEqual(cardBox!.x - 1);
  }
});
