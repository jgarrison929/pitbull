import { expect, test, type Page } from "@playwright/test";

const TARGET = "/app/jobs/24-118/cost-items/91-300";
const LOADS = 50;

/**
 * Pages the verify crawl visits for one role before it opens cost-item drills.
 * Warming the async bundles this way is what lets hydration race the stream.
 */
const PREFACE = [
  "/app",
  "/app/jobs/24-077",
  "/app/jobs/24-077/changes",
  "/app/jobs/24-118",
  "/app/jobs/24-118/changes",
  "/app/jobs/25-031",
  "/app/jobs/25-031/changes",
  "/app/jobs/26-010",
  "/app/jobs/26-010/changes",
  "/app/assistant",
  "/changelog",
  "/status",
  "/roadmap",
];

test("executive cost item 91-300 stays free of page errors at 390", async ({
  browser,
}) => {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(`${new URL(page.url()).pathname}: ${error.message}`);
  });
  await signIn(page);
  for (const path of PREFACE) {
    await page.goto(path, { waitUntil: "load" });
  }
  for (let i = 0; i < LOADS; i++) {
    await page.goto(TARGET, { waitUntil: "load" });
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      "91-300",
    );
  }
  expect(errors, errors.join("\n")).toEqual([]);
  await page.close();
});

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByTestId("role-executive").click();
  await expect(page).toHaveURL(/\/app/);
}
