import { expect, test, type Locator, type Page } from "@playwright/test";
import { approveEstimateCopy, lockPeriodCopy } from "@/lib/confirm-copy";
import { usdCents } from "@/lib/ev";

async function signIn(page: Page, role: string) {
  await page.goto("/login");
  await page.getByTestId(`role-${role}`).click();
  await expect(page).toHaveURL(/\/app$/);
}

/** Overlay, Escape, and Cancel close or ignore the dialog and do not post. */
async function leaveUnconfirmed(page: Page, trigger: Locator) {
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("aria-labelledby", /.+/);
  await expect(dialog).toHaveAttribute("aria-describedby", /.+/);
  await expect(dialog.getByTestId("confirm-dialog-cancel")).toBeFocused();

  await page.locator('[data-slot="confirm-dialog-overlay"]').click({
    position: { x: 8, y: 8 },
  });
  await expect(dialog).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();

  await trigger.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("confirm-dialog-cancel")).toBeFocused();
  await dialog.getByTestId("confirm-dialog-cancel").click();
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
}

/** CSS pixels of the trigger's border box. Phone checks want at least 44×44. */
async function tapBox(locator: Locator) {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { width: r.width, height: r.height };
  });
}

for (const width of [390, 320]) {
  test(`Lock Period and Approve estimate are at least 44px at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({
      width,
      height: width === 320 ? 568 : 844,
    });
    await signIn(page, "pm");

    await page.goto("/app/jobs/25-031");
    const lock = page.getByTestId("lock-claim");
    await expect(lock).toBeVisible();
    const lockBox = await tapBox(lock);
    expect(lockBox.width).toBeGreaterThanOrEqual(44);
    expect(lockBox.height).toBeGreaterThanOrEqual(44);

    await page.goto("/app/jobs/26-010");
    const approve = page.getByTestId("approve-estimate");
    await expect(approve).toBeVisible();
    const approveBox = await tapBox(approve);
    expect(approveBox.width).toBeGreaterThanOrEqual(44);
    expect(approveBox.height).toBeGreaterThanOrEqual(44);
  });
}

test("Lock Period cannot post before the confirm handler hydrates", async ({
  page,
}) => {
  await signIn(page, "pm");
  let releaseJs = () => {};
  const chunksHeld = new Promise<void>((resolve) => {
    releaseJs = resolve;
  });
  const posts: string[] = [];
  page.on("request", (req) => {
    if (req.method() !== "POST") return;
    if (new URL(req.url()).pathname === "/app/jobs/25-031") posts.push(req.url());
  });
  await page.route("**/_next/static/chunks/**", async (route) => {
    if (route.request().resourceType() === "script") await chunksHeld;
    await route.continue();
  });
  try {
    await page.goto("/app/jobs/25-031", { waitUntil: "commit" });
    const trigger = page.getByTestId("lock-claim");
    // Revealed by the inline $RV script, still before the client bundle.
    await expect(trigger).toBeVisible();
    await expect(trigger).toBeDisabled();
    await expect(trigger).toContainText("Period 2");
    const postedWhileHeld = page
      .waitForRequest(
        (req) =>
          req.method() === "POST" &&
          new URL(req.url()).pathname === "/app/jobs/25-031",
        { timeout: 1000 },
      )
      .then(() => true, () => false);
    await trigger.click({ force: true, noWaitAfter: true });
    expect(await postedWhileHeld).toBe(false);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);

    releaseJs();
    await expect(trigger).toBeEnabled();
    await trigger.click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await expect(trigger).toContainText("Period 2");
    expect(posts).toEqual([]);
  } finally {
    releaseJs();
  }
});

test("Cancel leaves Period 2 unlocked", async ({ page }) => {
  await signIn(page, "pm");
  await page.goto("/app/jobs/25-031");
  const trigger = page.getByTestId("lock-claim");
  await expect(trigger).toContainText("Period 2");
  const copy = lockPeriodCopy({ jobNumber: "25-031", periodLabel: "Period 2" });

  await trigger.click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(copy.title);
  await expect(dialog).toContainText(copy.description);
  await expect(dialog.getByTestId("confirm-dialog-confirm")).toHaveText(
    "Lock period",
  );
  await leaveUnconfirmed(page, trigger);

  await page.reload();
  await expect(page.getByTestId("lock-claim")).toContainText("Period 2");
  await expect(page.getByTestId("lock-claim")).not.toContainText("Period 3");
  await expect(page.getByTestId("job-changes")).not.toContainText(
    "Locked Period 2",
  );
});

test("Cancel leaves the Harbor estimate unapproved", async ({ page }) => {
  await signIn(page, "pm");
  await page.goto("/app/jobs/26-010");
  await expect(page.getByTestId("estimate-status")).toHaveAttribute(
    "data-status",
    "draft",
  );
  const cents = Number(
    await page
      .getByTestId("job-estimate")
      .locator("[data-cents]")
      .getAttribute("data-cents"),
  );
  expect(cents).toBe(8_675_000);
  expect(usdCents(cents)).toBe("$86,750.00");
  const copy = approveEstimateCopy({
    jobNumber: "26-010",
    currentEstimateCents: cents,
  });

  const trigger = page.getByTestId("approve-estimate");
  await trigger.click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(copy.title);
  await expect(dialog).toContainText(copy.description);
  await expect(dialog).toContainText("$86,750.00");
  await expect(dialog.getByTestId("confirm-dialog-confirm")).toHaveText(
    "Approve estimate",
  );
  await leaveUnconfirmed(page, trigger);

  await page.reload();
  await expect(page.getByTestId("estimate-status")).toHaveAttribute(
    "data-status",
    "draft",
  );
  await expect(page.getByTestId("approve-estimate")).toBeVisible();
  await expect(page.getByTestId("draft-label")).toHaveText("Draft");
  await expect(
    page.getByTestId("job-budget").locator("[data-cents]"),
  ).toHaveAttribute("data-cents", "0");
  await expect(page.getByTestId("job-changes")).not.toContainText(
    "Approved the estimate",
  );
});

test("Lock period stays pending until the commit, then reload shows the next period", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, "executive");
  const timings: number[] = [];

  for (let i = 0; i < 20; i++) {
    await page.goto("/app/jobs/25-031");
    const trigger = page.getByTestId("lock-claim");
    await expect(trigger).toBeEnabled();
    const label = (await trigger.innerText()).trim();
    const match = label.match(/Period (\d+)/);
    expect(match, label).not.toBeNull();
    const current = Number(match![1]);

    await trigger.click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("confirm-dialog-confirm")).toHaveText(
      "Lock period",
    );

    let responded = false;
    const responsePromise = page.waitForResponse((res) => {
      const req = res.request();
      return (
        req.method() === "POST" &&
        new URL(req.url()).pathname === "/app/jobs/25-031"
      );
    });
    void responsePromise.then(() => {
      responded = true;
    });

    await page.evaluate(() => performance.clearResourceTimings());
    const wallStart = Date.now();
    await dialog.getByTestId("confirm-dialog-confirm").click();
    const pending = await dialog
      .getAttribute("data-pending")
      .catch(() => null);
    // Still open means the action has not settled. Closed means the response
    // already landed — the dialog must not dismiss before that.
    if (pending === null) expect(responded).toBe(true);
    else expect(pending).toBe("true");

    await responsePromise;
    const wallMs = Date.now() - wallStart;
    const resourceMs = await page.evaluate(() => {
      const entries = performance.getEntriesByType(
        "resource",
      ) as PerformanceResourceTiming[];
      const hit = [...entries]
        .reverse()
        .find(
          (entry) =>
            entry.initiatorType === "fetch" &&
            entry.name.includes("/app/jobs/25-031"),
        );
      if (!hit || hit.responseEnd <= 0 || hit.requestStart < 0) return null;
      return hit.responseEnd - hit.requestStart;
    });
    const serverMs = resourceMs ?? wallMs;
    expect(serverMs).toBeGreaterThan(0);
    expect(serverMs).toBeLessThan(500);
    timings.push(Math.round(serverMs));

    await expect(dialog).toBeHidden();
    await page.reload();
    await expect(page.getByTestId("lock-claim")).toContainText(
      `Period ${current + 1}`,
    );
    await expect(page.getByTestId("lock-claim")).not.toContainText(
      `Period ${current}`,
    );
  }

  console.log(
    JSON.stringify({
      loops: timings.length,
      maxMs: Math.max(...timings),
      timings,
    }),
  );
});
