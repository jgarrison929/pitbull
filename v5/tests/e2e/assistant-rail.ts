import { expect, type Page } from "@playwright/test";

/**
 * Desktop rail starts closed. Open it from the nav toggle before asking.
 * The rail stays mounted while closed so `assistant-rail` remains queryable
 * after this helper runs.
 *
 * Retries the open click when the toggle has not hydrated yet (CI parallel
 * load). Only clicks while `aria-expanded` is false so a retry cannot
 * toggle an almost-open rail shut.
 */
export async function openAssistantRail(page: Page) {
  const rail = page.getByTestId("assistant-rail");
  const toggle = page.getByTestId("assistant-rail-toggle");
  await expect(toggle).toBeVisible();
  await expect(async () => {
    if (await rail.isVisible()) return;
    if ((await toggle.getAttribute("aria-expanded")) !== "true") {
      await toggle.click();
    }
    await expect(rail).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  await expect(rail.getByTestId("assistant-input")).toBeVisible();
  return rail;
}
