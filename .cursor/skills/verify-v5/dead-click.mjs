// #130: the company name and the assistant result card are real links. The tab walk stops at 80
// Tab presses. Hitting the cap is one FAIL line. It does not throw, and the rest of the section runs.

export const TAB_CAP = 80;
const TARGETS = new Set(["company-name", "action-open"]);

async function defaultFocus(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body || el === document.documentElement) return { testId: null, tag: el ? el.tagName : "NONE" };
    return { testId: el.getAttribute("data-testid"), tag: el.tagName };
  });
}

async function defaultCompany(page) {
  return page.evaluate(() => document.querySelector('[data-testid="company-name"]')?.getAttribute("href") ?? null);
}

/**
 * The foreman home mounts two transcripts. The phone one (`assistant-page`) is `display: none` at
 * 1280 and is first in the DOM. The desktop one is `assistant-rail`. A hit on the hidden card's
 * empty box lands on the page chrome (`elementFromPoint` → no anchor). The e2e in
 * `shell-links.spec.ts` scopes to the rail, scrolls that card into view, and hits the summary's
 * vertical center. Same point here. The pass rule is still `action-open`.
 */
async function defaultCard(page) {
  if (page.locator) {
    const railCard = page.locator('[data-testid="assistant-rail"] [data-testid="action-result"]:has([data-testid="action-open"])').first();
    const anyCard = page.locator('[data-testid="action-result"]:has([data-testid="action-open"])').first();
    const card = (await railCard.count()) ? railCard : anyCard;
    if (await card.count()) await card.scrollIntoViewIfNeeded().catch(() => {});
  }
  return page.evaluate(() => {
    const shown = (el) => {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const panels = [...document.querySelectorAll('[data-testid="assistant-rail"], [data-testid="assistant-page"]')].filter(shown);
    const root = panels.find((el) => el.getAttribute("data-testid") === "assistant-rail") ?? panels[0] ?? document;
    const node = root.querySelector('[data-testid="action-result"]:has([data-testid="action-open"])');
    if (!node) return { missing: true };
    const summary = node.querySelector('[data-testid="action-summary"]') ?? node;
    const rect = summary.getBoundingClientRect();
    const x = rect.left + Math.min(16, Math.max(1, rect.width / 2));
    const y = rect.top + rect.height / 2;
    const el = document.elementFromPoint(x, y);
    const anchor = el?.closest?.("a") ?? null;
    const open = node.querySelector('[data-testid="action-open"]');
    return {
      missing: false,
      testId: anchor?.getAttribute("data-testid") ?? null,
      href: anchor?.getAttribute("href") ?? null,
      open: open?.getAttribute("href") ?? null,
    };
  });
}

function pageUrl(page) {
  try {
    return typeof page.url === "function" ? page.url() : String(page.url ?? "(unavailable)");
  } catch {
    return "(unavailable)";
  }
}

/**
 * One #130 section. `readFocus` / `readCompany` / `readCard` default to the live page and exist so
 * a must-fail can hit the cap without a browser. The function always returns the check list.
 */
export async function runDeadClick130(page, { cap = TAB_CAP, readFocus = defaultFocus, readCompany = defaultCompany, readCard = defaultCard } = {}) {
  const checks = [];
  const url = pageUrl(page);
  let focused = null;
  let tabs = 0;
  try {
    focused = await readFocus(page);
    while (tabs < cap && !TARGETS.has(focused?.testId)) {
      await page.keyboard.press("Tab");
      tabs += 1;
      focused = await readFocus(page);
    }
    if (!TARGETS.has(focused?.testId)) {
      checks.push({
        name: "#130 tab cap",
        ok: false,
        detail: `#130 tab cap: ${tabs} Tab presses without reaching company-name or action-open (focused ${focused?.testId ?? focused?.tag ?? "none"}, url ${url})`,
      });
    } else {
      checks.push({
        name: "#130 tab cap",
        ok: true,
        detail: `reached ${focused.testId} in ${tabs} Tab presses (${url})`,
      });
    }
  } catch (error) {
    checks.push({
      name: "#130 tab cap",
      ok: false,
      detail: `#130 tab walk failed: ${String(error?.message ?? error).split("\n")[0]} (url ${url})`,
    });
  }
  try {
    const href = await readCompany(page);
    checks.push({
      name: "#130 company name",
      ok: href === "/app",
      detail: href === "/app" ? `company-name href /app (${url})` : `company-name href ${href ?? "missing"} (${url})`,
    });
  } catch (error) {
    checks.push({ name: "#130 company name", ok: false, detail: String(error?.message ?? error).split("\n")[0] });
  }
  try {
    const hit = await readCard(page);
    if (hit?.missing) checks.push({ name: "#130 assistant card", ok: false, detail: `no action-result (${url})` });
    else if (hit?.testId !== "action-open") checks.push({ name: "#130 assistant card", ok: false, detail: `card body hit ${hit?.testId ?? "none"}, want action-open (${url})` });
    else checks.push({ name: "#130 assistant card", ok: true, detail: `action-open ${hit.href} (${url})` });
  } catch (error) {
    checks.push({ name: "#130 assistant card", ok: false, detail: String(error?.message ?? error).split("\n")[0] });
  }
  return checks;
}
