import { expect, type Page } from "@playwright/test";

/**
 * Desktop rail starts closed. Open it from the nav toggle before asking.
 * The rail stays mounted while closed so `assistant-rail` remains queryable
 * after this helper runs.
 */
export async function openAssistantRail(page: Page) {
  const rail = page.getByTestId("assistant-rail");
  if (!(await rail.isVisible())) {
    await page.getByTestId("assistant-rail-toggle").click();
  }
  await expect(rail).toBeVisible();
  await expect(rail.getByTestId("assistant-input")).toBeVisible();
  return rail;
}
