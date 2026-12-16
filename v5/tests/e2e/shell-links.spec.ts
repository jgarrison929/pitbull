import { expect, test, type Page } from "@playwright/test";
import { openAssistantRail } from "./assistant-rail";

async function signIn(page: Page, role: string) {
  await page.goto("/login");
  await page.getByTestId(`role-${role}`).click();
  await expect(page).toHaveURL(/\/app$/);
}

function escapeHref(href: string) {
  return href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("the company name in the header opens the portfolio", async ({ page }) => {
  await signIn(page, "foreman");
  await page.goto("/app/jobs/25-031");
  await expect(page).toHaveURL(/\/app\/jobs\/25-031$/);
  const company = page.getByTestId("company-name");
  await expect(company).toHaveAttribute("href", "/app");
  await expect(company).toHaveText("Summit Highway & Bridge");
  await company.click();
  await expect(page).toHaveURL(/\/app$/);
  await expect(
    page.getByRole("heading", { name: "What needs you today" }),
  ).toBeVisible();
});

test("clicking an assistant result card body opens its target", async ({
  page,
}) => {
  await signIn(page, "foreman");
  const rail = await openAssistantRail(page);
  const card = rail.getByTestId("action-result").first();
  // The transcript scrolls to the latest entry, so the first card can sit
  // above the rail's scrollport until we bring it into view.
  await card.scrollIntoViewIfNeeded();
  const link = card.getByTestId("action-open");
  const href = await link.getAttribute("href");
  expect(href).toBeTruthy();
  await expect(link).toHaveAttribute("href", href!);

  const summary = card.getByTestId("action-summary");
  const box = await summary.boundingBox();
  expect(box).toBeTruthy();
  const point = { x: box!.x + 16, y: box!.y + box!.height / 2 };
  const hit = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    const anchor = el?.closest("a");
    return {
      href: anchor?.getAttribute("href") ?? null,
      testId: anchor?.getAttribute("data-testid") ?? null,
    };
  }, point);
  expect(hit).toEqual({ href, testId: "action-open" });

  await page.mouse.click(point.x, point.y);
  await expect(page).toHaveURL(new RegExp(`${escapeHref(href!)}$`));
});

test("the assistant Open link is a keyboard control", async ({ page }) => {
  await signIn(page, "foreman");
  const link = (await openAssistantRail(page))
    .getByTestId("action-open")
    .first();
  const href = await link.getAttribute("href");
  expect(href).toBeTruthy();
  await link.scrollIntoViewIfNeeded();
  await link.focus();
  await expect(link).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`${escapeHref(href!)}$`));
});

test("a control inside the assistant card is not covered by the Open link", async ({
  page,
}) => {
  await signIn(page, "foreman");
  const card = (await openAssistantRail(page))
    .getByTestId("action-result")
    .first();
  await card.scrollIntoViewIfNeeded();
  await card.evaluate((node) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.testid = "card-inner-button";
    button.textContent = "Inner";
    node.append(button);
  });
  const button = card.getByTestId("card-inner-button");
  const box = await button.boundingBox();
  expect(box).toBeTruthy();
  const point = {
    x: box!.x + box!.width / 2,
    y: box!.y + box!.height / 2,
  };
  const hit = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    return el?.closest("button")?.getAttribute("data-testid") ?? el?.tagName;
  }, point);
  expect(hit).toBe("card-inner-button");
});
