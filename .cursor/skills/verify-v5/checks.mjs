// Pure evaluators for verify-v5. No network, no Playwright: every function takes observed values
// and returns failures, so checks.test.mjs can prove each one fails on bad input.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { edgeDurationClause, navTimingClause, pageTimingClause } from "./page-timing.mjs";

/** Trust-bar banned words, matched case-insensitively against visible text (innerText). */
export const BANNED_VISIBLE = [
  { id: "coming soon", re: /coming\s+soon/i },
  { id: "TODO", re: /\btodo\b/i },
  { id: "lorem", re: /lorem/i },
  { id: "placeholder", re: /placeholder/i },
  { id: "ERP", re: /\berp\b/i },
  { id: "not implemented", re: /not\s+implemented/i },
  // Word-bounded so "stubborn", "Stubbs", "wipe", "wiper" do not match.
  { id: "stub", re: /\bstub(s|bed)?\b/i },
  { id: "FIXME", re: /\bfixme\b/i },
  { id: "TBD", re: /\btbd\b/i },
  { id: "WIP", re: /\bwip\b/i },
];

/** @returns {{ id: string, match: string }[]} */
export function bannedHits(text) {
  const hits = [];
  for (const ban of BANNED_VISIBLE) {
    const m = String(text ?? "").match(ban.re);
    if (m) hits.push({ id: ban.id, match: m[0] });
  }
  return hits;
}

/** Visible error-boundary / crash wording (Next.js and app boundaries). */
export const ERROR_BOUNDARY = [
  /Application error/i,
  /Something went wrong/i,
  /Unhandled Runtime Error/i,
  /This page could not be found/i,
  /client-side exception/i,
  /Internal Server Error/i,
  // Next 16's built-in error screens (app-error / global-error) and the app's own App Router boundary
  // (v5/src/components/app/route-error-fallback.tsx, product PR #15: "Page load failed" / "Shell load failed").
  /This page couldn.t load/i,
  /A server error occurred/i,
  /Page load failed/i,
  /Shell load failed/i,
];

/**
 * Stable markers of an error boundary in the DOM: the app's route-error / global-error fallback
 * (data-testid from PR #15). Any match fails the load, whatever the text says.
 */
export const ERROR_BOUNDARY_SELECTOR = '[data-testid="route-error"], [data-testid="global-error"]';

/**
 * A leaf element whose whole text is an empty-state message. Prose that merely contains
 * the word "empty" is not an empty state, so only whole-leaf matches count.
 */
export const EMPTY_STATE = /^(no\s.{0,40}?\b(yet|found|to show|available)\b|nothing\s(here|yet|to show)\b|no data\b|0 jobs\b)/i;

/**
 * Seeded states that are legitimately empty, by name. An empty-state hit is allowed only when it
 * sits inside exactly this change-order card, with exactly this status, on exactly this job page.
 */
export const ALLOWED_EMPTY = [
  { path: "/app/jobs/24-077", coNumber: "CO-001", coStatus: "voided", text: /^No lines yet\b/ },
  { path: "/app/jobs/24-118", coNumber: "CO-001", coStatus: "draft", text: /^No lines yet\b/ },
];

/** @param {{ path: string, text: string, coNumber?: string|null, coStatus?: string|null }} hit */
export function emptyHitAllowed(hit) {
  return ALLOWED_EMPTY.some(
    (a) =>
      a.path === hit.path &&
      a.coNumber === hit.coNumber &&
      a.coStatus === hit.coStatus &&
      a.text.test(hit.text),
  );
}

export const PAGE_BUDGET_MS = 1500;

/**
 * Cost categories from the app (`v5/src/lib/cost-category.ts` `COST_CATEGORIES`), not a copied subset.
 * The array literal is the source. A missing or empty list throws so the crawl fails closed.
 */
export function parseCostCategories(source) {
  const m = String(source ?? "").match(/export const COST_CATEGORIES = \[([\s\S]*?)\]/);
  if (!m) throw new Error("COST_CATEGORIES not found in cost-category source");
  const categories = [...m[1].matchAll(/"([a-z0-9-]+)"/g)].map((hit) => hit[1]);
  if (categories.length === 0) throw new Error("COST_CATEGORIES is empty");
  return categories;
}

const costCategoryFile = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../v5/src/lib/cost-category.ts");
/** Cost-code filters the nav crawl loads on every job page. `zzz` is crawled too and is not one of these. */
export const COST_CATEGORY_FILTERS = parseCostCategories(readFileSync(costCategoryFile, "utf8"));
export const COST_CATEGORY_JUNK = "zzz";
/** Foreman CPI wording is required at these widths, plus the unfiltered job page. */
export const FOREMAN_CPI_WIDTHS = [390, 1280];

/** Pathname of a crawl URL. The query and hash stay on the row; page-type rules use this. */
export function crawlPathname(href) {
  const s = String(href ?? "");
  const cut = s.search(/[?#]/);
  return cut === -1 ? s : s.slice(0, cut);
}

/** Query string including `?`, or "". A hash is not part of it. */
export function crawlSearch(href) {
  const s = String(href ?? "");
  const hash = s.indexOf("#");
  const noHash = hash === -1 ? s : s.slice(0, hash);
  const q = noHash.indexOf("?");
  return q === -1 ? "" : noHash.slice(q);
}

/** A known cost category on the URL, or null when the query is absent, junk, or anything else. */
export function crawlCategory(href) {
  const search = crawlSearch(href);
  if (!search) return null;
  const value = new URLSearchParams(search.slice(1)).get("category");
  return COST_CATEGORY_FILTERS.includes(value) ? value : null;
}

/**
 * The load left the URL the crawl asked for.
 * A requested query is part of that URL. Stripping `?` off the landing path and comparing it to a
 * path that still contains the query flags a stay on `?category=labor` as a bounce. A query the
 * request did not ask for is ignored, which is the previous rule. A `#` on a path with no query
 * still fails, because the old split compared the stripped landing path to the raw path.
 */
export function crawlLandedOff(asked, landed) {
  const askedSearch = crawlSearch(asked);
  const landedPath = crawlPathname(landed);
  if (askedSearch) return landedPath !== crawlPathname(asked) || crawlSearch(landed) !== askedSearch;
  return landedPath !== String(asked ?? "");
}

function pageOf(row) {
  return crawlPathname(row?.path);
}

/** Document scrollWidth is compared to the crawl viewport only at these phone widths. */
export const PHONE_OVERFLOW_WIDTHS = [320, 390];
/** Tap targets, text size, one-tap actions, and the secondary-label clipping exception apply at and under this width. */
export const PHONE_MAX_PX = 480;
/** Any clipped text fails at and above this width. */
export const DESKTOP_MIN_PX = 768;
/** Interactive controls at phone widths must be at least this square, in CSS pixels. */
export const MIN_TAP_PX = 44;
/** Seeded company name. 5.0.4-b check 8: "\"Summit Highway & Bridge\" appears in full in its `innerText` and its accessible name". */
export const COMPANY_NAME = "Summit Highway & Bridge";
/**
 * Smallest readable text at phone widths, in CSS pixels. Every visible text node is held to this
 * floor (secondary labels included). 5.0.4-c check 2 (main 4c9d3539): "every visible text node's parent has
 * computed `font-size` ≥ 14 px" (was 12 before 5.0.4). Inputs, textareas and selects are held to MIN_INPUT_FONT_PX.
 */
export const MIN_SECONDARY_FONT_PX = 14;
/**
 * 5.0.4-c check 2 (main 4c9d3539): "Every `p`, `li`, `td`, `input`, `select`, `textarea`, and `button` has
 * `font-size` ≥ 16 px unless it carries `data-text="label"`." Inputs, textareas and selects use MIN_INPUT_FONT_PX.
 */
export const MIN_BODY_FONT_PX = 16;
export const BODY_FONT_SELECTOR = "p, li, td, button";
/** Body inputs. Below 16px, iOS Safari zooms the page on focus. */
export const MIN_INPUT_FONT_PX = 16;

/**
 * Verb-first primary action each role must be able to reach in one tap from /app on a phone.
 * The first action for that role (data-testid next-step or role-primary-action, data-role) must start with it.
 */
export const PRIMARY_ACTION_VERB = {
  executive: /^\s*Open\b/,
  pm: /^\s*Approve\b/,
  superintendent: /^\s*Submit\b/,
  foreman: /^\s*Report\b/,
};

/**
 * Kind of a clipped box. Protected content wins over a secondary label:
 * a status pill, money (`data-cents` or a `$` amount anywhere in the text), a table header, or an h1 / page title
 * in the box. Money, header and title count the element, an ancestor that is that thing, or a descendant.
 * A status pill counts only the element itself or a descendant (`statusInBox`: its own `data-status`, or a pill it
 * contains and cuts). An ancestor's `data-status` (a plan card or CO card carries one) does not make its text a status
 * pill: rc/5.0.4 at ab74c4f3 labeled the activity name "HMA binder course, north approach" inside
 * `plan-card[data-status]` a status pill. Such text is `text` (`statusAncestor`), which still fails at every width,
 * and it is never treated as a secondary label, so moving it out of `status` cannot exempt it.
 * A secondary label is only the job strip or `data-clip="secondary"`. The company name left this list with
 * 5.0.4-b check 8 (main 4c9d3539), which requires it in full.
 * Being inside `header` does not make a clip secondary.
 */
export function classifyClip({ statusInBox, statusAncestor, centsInBox, moneyText, headerInBox, titleInBox, secondaryBox }) {
  if (statusInBox) return "status";
  if (centsInBox || moneyText) return "money";
  if (headerInBox) return "header";
  if (titleInBox) return "title";
  if (secondaryBox && !statusAncestor) return "secondary";
  return "text";
}

/**
 * The standard screen-reader-only pattern (Tailwind v4 `sr-only`: position absolute, 1px × 1px, overflow hidden,
 * clip-path inset(50%); older `clip: rect(0 0 0 0)`). Such an element is never shown, so its overflow is not a visual
 * clip (/status `<dl className="sr-only">` from PR #34). Every part is required: a box that is only 1px tall, or that
 * ellipsizes, or that is not absolutely positioned, is not sr-only and is still checked.
 * Input: computed style values plus the border-box size { position, overflowX, overflowY, clip, clipPath, width, height }.
 */
export function srOnlyHidden({ position, overflowX, overflowY, clip, clipPath, width, height }) {
  const hidden = (v) => v === "hidden" || v === "clip";
  const zeroRect = /^rect\(\s*0(px)?\s*,?\s*0(px)?\s*,?\s*0(px)?\s*,?\s*0(px)?\s*\)$/.test(String(clip ?? "").trim());
  const inset50 = /^inset\(\s*50%\s*\)$/.test(String(clipPath ?? "").trim());
  return (position === "absolute" || position === "fixed") && hidden(overflowX) && hidden(overflowY) && (zeroRect || inset50)
    && Number.isFinite(width) && Number.isFinite(height) && width <= 1 && height <= 1;
}

/**
 * e-1 phone cost rows: a row is a roll-up when it holds a tree toggle. The money figures are also
 * `button[aria-expanded]` (exact-money.tsx `money-exact-toggle`, "Compact $395K. Show exact.", with data-cents), so
 * they are not toggles. Same rule as axe.mjs TOGGLE_SELECTOR. Input: one aria-expanded button's attributes.
 */
export function isRollupToggle({ ariaExpanded, dataCents, testid }) {
  return ariaExpanded != null && dataCents == null && testid !== "money-exact-toggle";
}

/** A dollar amount anywhere in the text. `$` followed by a digit (`Budget $1,234,567`). `$` alone is not money. */
export function textHasMoney(text) {
  return /\$\d[\d,]*/.test(String(text ?? ""));
}

/** Own title or aria-label must equal the full text after trimming, or a proven expansion is open. */
export function secondaryReachable({ text, title, ariaLabel, expanded }) {
  const full = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!full) return false;
  const eq = (value) => String(value ?? "").replace(/\s+/g, " ").trim() === full;
  if (eq(title) || eq(ariaLabel)) return true;
  return expanded === true;
}

/**
 * Phone layout observations from the crawl (missing fields are skipped, so a row that predates them
 * still passes). measurePage records them only when phone checks are on (`--rc` for 5.0.4 or later,
 * or `--phone-checks`). The default crawl omits them.
 * docScrollWidth / viewportWidth: max(documentElement, body) scrollWidth vs the crawl viewport (320 or 390).
 * stripPastRight: at 320 and 390, visible elements inside [data-testid=job-strip] whose
 *   getBoundingClientRect().right is greater than documentElement.clientWidth.
 *   { text, right, clientWidth }. { missing: true } means phone checks were on at 320 or 390 and
 *   [data-testid=job-strip] was absent on /app or /app/jobs/*. The field omitted means the crawl did
 *   not record the clause (phone checks off, or a width other than 320/390). An empty array means
 *   the strip was present and inside the viewport.
 * tapMisses: { tag, w, h, text } under 44×44 at phone widths.
 * textMisses: { kind: "secondary"|"input", px, text }.
 * clips: { kind: "money"|"status"|"header"|"title"|"secondary"|"text", text, reachable, ellipsis }.
 * clipCount: every clipped element. When it is greater than clips.length, a later clip was not listed.
 * primaryActions: { role, text, tag, visible, inView, blocked } from the landing page.
 */
/** 5.0.4-a check 5 (main 4c9d3539): "Every `next-step` label's first word is one of Submit, Report, Approve, Review, Decide, or Open." */
export const NEXT_STEP_VERBS = ["Submit", "Report", "Approve", "Review", "Decide", "Open"];
/** 5.0.4-a check 9: job number in every label; exact money in "Approve CO" / "Decide CO" labels. */
export const NEXT_STEP_JOB_NUMBER = /\b\d{2}-\d{3}\b/;
export const NEXT_STEP_CO_LABEL = /^(Approve|Decide) CO/;
export const NEXT_STEP_EXACT_MONEY = /\$\d{1,3}(,\d{3})*\.\d{2}/;
/** 5.0.4-a check 9 runs "at 1280×800 and 390×844"; check 1 and check 5 at every 5.0.4-a size. */
export const NEXT_STEP_LABEL_WIDTHS = [390, 1280];

/**
 * 5.0.4-a checks 1, 5, 9 on one /app row (row.nextSteps from measurePage with phone checks on).
 * Check 1: the count clause (≥ 1 next step whose top is above the viewport height) and the href clause (every next-step
 * href answers HTTP 200, row.nextStepHrefStatus from measurePage; a next step with no href or an unchecked href FAILS).
 */
export function evaluateNextSteps(row) {
  if (pageOf(row) !== "/app" || !Array.isArray(row.nextSteps)) return [];
  const f = [];
  const where = `${row.role}@${row.width} ${row.path}`;
  const above = row.nextSteps.filter((s) => s.visible && Number.isFinite(s.top) && s.top < s.viewportH).length;
  if (above < 1) f.push(`${where}: 5.0.4-a check 1: ${above} next-step above the fold (want ≥ 1; ${row.nextStepCount ?? row.nextSteps.length} on the page)`);
  for (const s of row.nextSteps) {
    const label = String(s.label ?? "");
    const first = label.trim().split(/\s+/)[0] ?? "";
    // Check 1, href clause.
    const st = row.nextStepHrefStatus;
    if (!s.href) f.push(`${where}: 5.0.4-a check 1: next-step "${clipLabel(label)}" has no href`);
    else if (!st || !(s.href in st)) f.push(`${where}: 5.0.4-a check 1: next-step "${clipLabel(label)}" href ${s.href} not requested`);
    else if (st[s.href] !== 200) f.push(`${where}: 5.0.4-a check 1: next-step "${clipLabel(label)}" href ${s.href} answered ${st[s.href]} (want 200)`);
    if (!NEXT_STEP_VERBS.includes(first)) f.push(`${where}: 5.0.4-a check 5: next-step "${clipLabel(label)}" starts with "${first}", not one of ${NEXT_STEP_VERBS.join(", ")}`);
    if (NEXT_STEP_LABEL_WIDTHS.includes(row.width)) {
      if (!NEXT_STEP_JOB_NUMBER.test(label)) f.push(`${where}: 5.0.4-a check 9: next-step "${clipLabel(label)}" has no job number`);
      if (NEXT_STEP_CO_LABEL.test(label) && !NEXT_STEP_EXACT_MONEY.test(label)) f.push(`${where}: 5.0.4-a check 9: next-step "${clipLabel(label)}" has no exact amount ($#,###.##)`);
    }
  }
  if ((row.nextStepCount ?? 0) > row.nextSteps.length) f.push(`${where}: ${row.nextStepCount} next-step elements, only ${row.nextSteps.length} read`);
  return f;
}

/** 5.0.4-b check 1: "exactly 1 `h1` with non-empty text and 1 `page-purpose` with 10 to 90 characters", at 320, 390 and 1280. */
export const TITLE_CHECK_WIDTHS = [320, 390, 1280];
export const PURPOSE_MIN_CHARS = 10;
export const PURPOSE_MAX_CHARS = 90;
/** 5.0.4-b check 6 and 7 run at 320 (×568); 5.0.4-a check 7 at 390 (×844). */
export const PURPOSE_FIT_WIDTH = 320;
export const PURPOSE_MIN_FONT_PX = 14;
export const NEXT_STEP_WRAP_WIDTH = 390;
export const JOB_STRIP_LABEL_NUMBER = /\d{2}-\d{3}/;

/** 5.0.4-b: "`/changelog`, `/status`, and `/roadmap` are prose pages". */
export const PROSE_PATHS = ["/changelog", "/status", "/roadmap"];
export const CPI_WORD = /\bCPI\b/;
export const SPI_WORD = /\bSPI\b/;
export const AT_RISK_WORD = /At risk/;
export const DOLLAR_DELTA = /[−-]\$\d/;
export const FOREMAN_PILL_STATES = ["Report due", "Reported", "No plan today"];
/** b-3: the superintendent sees `job-cpi` and `job-spi` once each on this job page. */
export const SUPER_INDEX_JOB = "/app/jobs/25-031";

/** 5.0.4-b checks 2 and 3 on one crawl row (phone checks on; every width). */
export function evaluateCostIndexes(row) {
  const f = [];
  const ix = row.indexes;
  if (!ix) return f;
  const where = `${row.role}@${row.width} ${row.path}`;
  const page = pageOf(row);
  const prose = PROSE_PATHS.includes(page);
  const text = String(row.text ?? "");
  if (row.role === "foreman") {
    if (ix.metricIds.length) f.push(`${where}: 5.0.4-b check 2: foreman sees ${ix.metricIds.length} cost index value(s) (${ix.metricIds.slice(0, 4).join(", ")})`);
    if (AT_RISK_WORD.test(text)) f.push(`${where}: 5.0.4-b check 2: foreman sees "At risk"`);
    const d = text.match(DOLLAR_DELTA);
    if (d) f.push(`${where}: 5.0.4-b check 2: foreman sees a dollar delta "${d[0]}"`);
    if (!prose && !foremanJobPage(row)) {
      if (CPI_WORD.test(text)) f.push(`${where}: 5.0.4-b check 2: foreman sees the word CPI`);
      if (SPI_WORD.test(text)) f.push(`${where}: 5.0.4-b check 2: foreman sees the word SPI`);
    }
    if (page === "/app/jobs/24-077" && row.width === 390) {
      const pill = (ix.stripPills ?? []).find((p) => p.includes("24-077"));
      if (!pill) f.push(`${where}: 5.0.4-b check 2: no 24-077 pill in job-strip`);
      else {
        if (!pill.includes("I-5 Culvert")) f.push(`${where}: 5.0.4-b check 2: 24-077 pill "${clipLabel(pill)}" lacks "I-5 Culvert"`);
        const states = FOREMAN_PILL_STATES.filter((st) => (st === "Reported" ? /\bReported\b/.test(pill) : pill.includes(st)));
        if (states.length !== 1) f.push(`${where}: 5.0.4-b check 2: 24-077 pill "${clipLabel(pill)}" shows ${states.length} of ${FOREMAN_PILL_STATES.join(" / ")} (want exactly 1)`);
      }
    }
  }
  if (row.role === "superintendent") {
    const strip = ix.stripText ?? "";
    if (CPI_WORD.test(strip) || SPI_WORD.test(strip)) f.push(`${where}: 5.0.4-b check 3: superintendent sees CPI/SPI in the job strip`);
    const stripIds = ix.stripMetricIds ?? [];
    if (stripIds.length) f.push(`${where}: 5.0.4-b check 3: superintendent sees ${stripIds.length} cost index value(s) inside JobStrip (${stripIds.slice(0, 4).join(", ")})`);
    const isJob = /^\/app\/jobs\/[^/]+$/.test(page);
    if (prose) {
      if (ix.metricIds.length) f.push(`${where}: 5.0.4-b check 3: superintendent sees ${ix.metricIds.length} cost index value(s) on a prose page`);
    } else if (!isJob && (page === "/app" || page.startsWith("/app/"))) {
      // /app, /app/assistant, cost-item pages, plan pages (and any other non-job /app page)
      if (ix.metricIds.length) f.push(`${where}: 5.0.4-b check 3: superintendent sees ${ix.metricIds.length} cost index value(s) (${ix.metricIds.slice(0, 4).join(", ")})`);
      if (CPI_WORD.test(text)) f.push(`${where}: 5.0.4-b check 3: superintendent sees the word CPI`);
      if (SPI_WORD.test(text)) f.push(`${where}: 5.0.4-b check 3: superintendent sees the word SPI`);
    }
    if (page === SUPER_INDEX_JOB) {
      for (const id of ["job-cpi", "job-spi"]) {
        const n = ix.metricIds.filter((x) => x === id).length;
        if (n !== 1) f.push(`${where}: 5.0.4-b check 3: superintendent sees ${id} ${n} time(s) on 25-031 (want 1)`);
      }
    }
  }
  return f;
}

/** Pathname is a job page (`/app/jobs/<number>`), including a `?category=` filter. */
function foremanJobPage(row) {
  return /^\/app\/jobs\/[^/]+$/.test(pageOf(row));
}

/**
 * 5.0.4-b check 2 on a foreman job page: the word CPI or SPI fails. Runs for every known cost
 * category and for the unfiltered page, at every width, whether or not phone checks are on.
 * Other foreman pages stay on evaluateCostIndexes (phone checks).
 */
export function foremanCategoryCpiWords(row) {
  if (row.role !== "foreman" || !foremanJobPage(row)) return [];
  const where = `${row.role}@${row.width} ${row.path}`;
  const text = String(row.text ?? "");
  const f = [];
  if (CPI_WORD.test(text)) f.push(`${where}: 5.0.4-b check 2: foreman sees the word CPI`);
  if (SPI_WORD.test(text)) f.push(`${where}: 5.0.4-b check 2: foreman sees the word SPI`);
  return f;
}

/**
 * Every seeded job × (each app cost category + the unfiltered page) × 390 and 1280 has a foreman
 * row whose text was actually read. A missing or unloaded row is a FAIL, not a skipped category.
 */
export function foremanCpiCoverageFailures(rows, { jobs, categories = COST_CATEGORY_FILTERS, widths = FOREMAN_CPI_WIDTHS } = {}) {
  const f = [];
  for (const job of jobs ?? []) {
    const targets = [
      { path: `/app/jobs/${job}`, label: "unfiltered" },
      ...categories.map((category) => ({ path: `/app/jobs/${job}?category=${category}`, label: category })),
    ];
    for (const width of widths) {
      for (const target of targets) {
        const row = (rows ?? []).find((r) => r.role === "foreman" && r.width === width && r.path === target.path);
        if (!row || row.loadFailed || typeof row.text !== "string") {
          f.push(`foreman@${width} ${target.path}: ${target.label} CPI wording not checked`);
        }
      }
    }
  }
  return f;
}

/** 5.0.4-a check 7, 5.0.4-b checks 1, 6 and 7 on one crawl row (phone checks on). */
export function evaluateTitlesAndLabels(row) {
  const f = [];
  const where = `${row.role}@${row.width} ${row.path}`;
  const t = row.titles;
  if (t && TITLE_CHECK_WIDTHS.includes(row.width)) {
    if (t.h1Count !== 1) f.push(`${where}: 5.0.4-b check 1: ${t.h1Count} visible h1 (want exactly 1)`);
    else if (!t.h1Texts[0]) f.push(`${where}: 5.0.4-b check 1: the h1 is empty`);
    if (t.purposeCount !== 1) f.push(`${where}: 5.0.4-b check 1: ${t.purposeCount} page-purpose (want exactly 1)`);
    else if (!(t.purpose.len >= PURPOSE_MIN_CHARS && t.purpose.len <= PURPOSE_MAX_CHARS)) f.push(`${where}: 5.0.4-b check 1: page-purpose is ${t.purpose.len} characters (want ${PURPOSE_MIN_CHARS} to ${PURPOSE_MAX_CHARS}): "${clipLabel(t.purpose.text)}"`);
  }
  if (t?.purpose && row.width === PURPOSE_FIT_WIDTH) {
    const p = t.purpose;
    if (!(p.scrollWidth <= p.clientWidth)) f.push(`${where}: 5.0.4-b check 6: page-purpose scrollWidth ${p.scrollWidth} > clientWidth ${p.clientWidth}`);
    if (p.ellipsis) f.push(`${where}: 5.0.4-b check 6: page-purpose has text-overflow: ellipsis`);
    if (!(p.fontPx >= PURPOSE_MIN_FONT_PX)) f.push(`${where}: 5.0.4-b check 6: page-purpose font-size ${p.fontPx}px < ${PURPOSE_MIN_FONT_PX}px`);
  }
  if (Array.isArray(row.jobStripLabels) && row.width === PURPOSE_FIT_WIDTH) {
    for (const l of row.jobStripLabels) {
      if (!JOB_STRIP_LABEL_NUMBER.test(l.text)) f.push(`${where}: 5.0.4-b check 7: job-strip-label "${clipLabel(l.text)}" has no job number`);
      if (!(l.scrollWidth <= l.clientWidth)) f.push(`${where}: 5.0.4-b check 7: job-strip-label "${clipLabel(l.text)}" scrollWidth ${l.scrollWidth} > clientWidth ${l.clientWidth}`);
    }
  }
  if (pageOf(row) === "/app" && row.width === NEXT_STEP_WRAP_WIDTH) {
    for (const s of row.nextSteps ?? []) {
      if (!s.visible) continue;
      if (s.w < MIN_TAP_PX || s.h < MIN_TAP_PX) f.push(`${where}: 5.0.4-a check 7: next-step "${clipLabel(s.label)}" ${Math.floor(s.w)}×${Math.floor(s.h)} < ${MIN_TAP_PX}×${MIN_TAP_PX}`);
      if (s.ellipsis) f.push(`${where}: 5.0.4-a check 7: next-step "${clipLabel(s.label)}" has text-overflow: ellipsis`);
      if (!(s.scrollWidth <= s.clientWidth)) f.push(`${where}: 5.0.4-a check 7: next-step "${clipLabel(s.label)}" scrollWidth ${s.scrollWidth} > clientWidth ${s.clientWidth}`);
    }
  }
  return f;
}

// 5.0.4-c check 1 (main 05cd947c, #80), verbatim: "A guard check also fails the card if any visible text node inside
// it, outside a `data-figure` element, still matches `/[$−-]?\d[\d,]*(\.\d+)?\s?(%|[KMB])?/` after Verify deletes the
// allowed exceptions from that text node. The exceptions are deleted in this order, each regex global and
// case-sensitive" … "Before any of these, Verify drops the whole text of every **name element** inside the card: an
// element whose `data-testid` is one of the names below, and everything inside it." … "The exemption covers only these
// elements. Verify does not match names in free text." … "Nothing else is exempt. A quantity such as "12 CY" outside a
// `data-figure` element fails the guard."
/** #80 c-1 name elements: `company-name`, `job-strip-label`, `job-name`, `crew-name`. */
export const NAME_TEST_IDS = ["company-name", "job-strip-label", "job-name", "crew-name"];
export const NAME_SELECTOR = NAME_TEST_IDS.map((id) => `[data-testid="${id}"]`).join(", ");
export const FIGURE_GUARD = /[$−-]?\d[\d,]*(\.\d+)?\s?(%|[KMB])?/;
export const FIGURE_EXCEPTIONS = [
  // 1. Dates: weekday and day; month and year; ISO
  /\b(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*, )?(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}(?:, \d{4})?(?:, \d{1,2}:\d{2}\s?[AP]M)?\b/g,
  /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4}\b/g,
  /\b\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?: UTC)?)?\b/g,
  // 2. Job numbers and leaf cost codes
  /\b\d{2}-\d{3}\b/g,
  // 3. Roll-up cost codes, only when followed by the code's name
  /\b\d{2}(?= [A-Z][a-z])/g,
  // 4. Change order numbers
  /\bCO-\d+\b/g,
];
/** c-1: the text left after deleting the exceptions in order; a guard hit on it fails the card. */
export function stripFigureExceptions(text) {
  let t = String(text ?? "");
  for (const re of FIGURE_EXCEPTIONS) t = t.replace(new RegExp(re.source, "g"), "");
  return t;
}
export const FIGURE_WIDTHS = [320, 390];
export const MAX_SECONDARY_FIGURES = 2;
export const E1_ROLES = ["pm", "executive"];
export const E1_PATHS = ["/app/jobs/25-031", "/app/jobs/24-118", "/app/jobs/24-077", "/app/jobs/25-031/cost-items/04-210"];
const ROLLUP_SHORT = /^[−-]?\$\d+(\.\d)?[KMB]?$/;

/**
 * 5.0.4-c check 1 at 320/390: every card above the fold has exactly 1 primary and ≤ 2 secondary figures and no stray
 * number. 5.0.4-e check 1 adds, for the PM and the executive on E1_PATHS, every phone cost row in
 * cost-tree-scroll-mobile whether above the fold or not (rows the virtualizer has rendered), and roll-up rows show
 * usdShort with the exact value in title and data-cents.
 */
export function evaluateFigures(row) {
  if (!FIGURE_WIDTHS.includes(row.width) || !Array.isArray(row.cards)) return [];
  const where = `${row.role}@${row.width} ${row.path}`;
  const e1 = E1_ROLES.includes(row.role) && E1_PATHS.includes(pageOf(row));
  const f = [];
  for (const c of row.cards) {
    if (!(c.aboveFold || (e1 && c.costRow))) continue;
    const id = c.code ? `${c.testid ?? "card"} ${c.code}` : c.testid ?? `card@${Math.round(c.top)}`;
    if (c.primary !== 1) f.push(`${where}: ${id} has ${c.primary} primary figures (want 1)`);
    if (c.secondary > MAX_SECONDARY_FIGURES) f.push(`${where}: ${id} has ${c.secondary} secondary figures (want ≤ ${MAX_SECONDARY_FIGURES})`);
    for (const t of c.stray ?? []) f.push(`${where}: ${id} has a number outside data-figure: "${t}"`);
    if (e1 && c.rollup) {
      if (!c.money?.length) f.push(`${where}: roll-up ${id} has no [data-cents] money`);
      for (const m of c.money ?? []) {
        if (!ROLLUP_SHORT.test(m.text)) f.push(`${where}: roll-up ${id} "${m.text}" is not usdShort`);
        if (!m.title || m.cents == null) f.push(`${where}: roll-up ${id} "${m.text}" lacks title or data-cents`);
      }
    }
  }
  return f;
}

export function evaluatePhoneUx(row) {
  const f = [];
  const where = `${row.role}@${row.width} ${row.path}`;
  const width = row.width;
  if (PHONE_OVERFLOW_WIDTHS.includes(width) && Number.isFinite(row.docScrollWidth) && Number.isFinite(row.viewportWidth)) {
    if (!(row.docScrollWidth <= row.viewportWidth)) {
      f.push(`${where}: document scrollWidth ${px(row.docScrollWidth)}px > viewport ${px(row.viewportWidth)}px`);
    }
  }
  // 5.0.4-0 clause 2. Same widths as clause 1. A missing field is the crawl not recording it.
  // { missing: true } is the strip required and absent. An empty array is a strip inside the viewport.
  if (PHONE_OVERFLOW_WIDTHS.includes(width) && Array.isArray(row.stripPastRight)) {
    for (const hit of row.stripPastRight) {
      if (hit?.missing === true) {
        f.push(`${where}: job-strip missing`);
        continue;
      }
      f.push(`${where}: job-strip element "${clipLabel(hit.text)}" right ${px(hit.right)} > clientWidth ${px(hit.clientWidth)}`);
    }
  }
  // 5.0.4-0 right edge, whole page (lead review of #84): at 320 and 390 every visible element under body ends at or
  // before clientWidth, outside [data-scroll-x]; and no visible [data-scroll-x] on a phone. Not recorded is a FAIL.
  if (PHONE_OVERFLOW_WIDTHS.includes(width)) {
    if (!row.pastRight || !Array.isArray(row.pastRight.items)) f.push(`${where}: right-edge scan not recorded`);
    else {
      for (const hit of row.pastRight.items) {
        f.push(`${where}: ${hit.tag}${hit.testid ? `[data-testid="${hit.testid}"]` : ""} "${clipLabel(hit.text)}" right ${px(hit.right)} > clientWidth ${px(hit.clientWidth)}`);
      }
      if (row.pastRight.count > row.pastRight.items.length) f.push(`${where}: ${row.pastRight.count} elements past the right edge, ${row.pastRight.items.length} listed`);
    }
    if (!Array.isArray(row.scrollX)) f.push(`${where}: [data-scroll-x] scan not recorded`);
    else for (const s of row.scrollX) f.push(`${where}: visible [data-scroll-x] ${s.tag}${s.testid ? `[data-testid="${s.testid}"]` : ""} "${clipLabel(s.text)}" (no sideways scrolling on phones)`);
  }
  if (Number.isFinite(width) && width <= PHONE_MAX_PX) {
    for (const t of row.tapMisses ?? []) {
      f.push(`${where}: tap target ${t.tag} ${px(t.w)}×${px(t.h)}px < ${MIN_TAP_PX}×${MIN_TAP_PX} ("${clipLabel(t.text)}")`);
    }
    const tapShown = row.tapMisses?.length ?? 0;
    if ((row.tapMissCount ?? tapShown) > tapShown) f.push(`${where}: ${row.tapMissCount} tap targets under ${MIN_TAP_PX}×${MIN_TAP_PX}`);
    for (const t of row.textMisses ?? []) {
      if (t.kind === "input") f.push(`${where}: input text ${px(t.px)}px < ${MIN_INPUT_FONT_PX}px ("${clipLabel(t.text)}")`);
      else if (t.kind === "body") f.push(`${where}: body text ${t.tag ?? ""} ${px(t.px)}px < ${MIN_BODY_FONT_PX}px ("${clipLabel(t.text)}")`);
      else f.push(`${where}: secondary text ${px(t.px)}px < ${MIN_SECONDARY_FONT_PX}px ("${clipLabel(t.text)}")`);
    }
    const textShown = row.textMisses?.length ?? 0;
    if ((row.textMissCount ?? textShown) > textShown) f.push(`${where}: ${row.textMissCount} text nodes under the phone size floor`);
  }
  // 5.0.4-b check 8 (main 1381687f, #78): `header [data-testid="company-name"]` "has `scrollWidth` ≤ `clientWidth`",
  // "has computed `text-overflow` other than `ellipsis`", "has `innerText`, with whitespace collapsed, equal to
  // "Summit Highway & Bridge"", and "neither it nor an ancestor has `aria-hidden="true"`, and
  // `page.locator("header").getByText("Summit Highway & Bridge", { exact: true })` is visible".
  // "For each role at 320×568, light and dark, on every `/app` page".
  if (width === 320 && row.companyName) {
    const cn = row.companyName;
    if (cn.missing) f.push(`${where}: 5.0.4-b check 8: header company-name missing`);
    else {
      if (cn.text !== COMPANY_NAME) f.push(`${where}: 5.0.4-b check 8: company name innerText "${clipLabel(cn.text)}" ≠ "${COMPANY_NAME}"`);
      if (!(cn.scrollWidth <= cn.clientWidth)) f.push(`${where}: 5.0.4-b check 8: company name scrollWidth ${px(cn.scrollWidth)} > clientWidth ${px(cn.clientWidth)}`);
      if (cn.textOverflow === "ellipsis") f.push(`${where}: 5.0.4-b check 8: company name text-overflow is ellipsis`);
      if (cn.ariaHidden) f.push(`${where}: 5.0.4-b check 8: company name (or an ancestor) is aria-hidden`);
      if (!cn.exactVisible) f.push(`${where}: 5.0.4-b check 8: header has no visible exact "${COMPANY_NAME}" text`);
    }
  }
  f.push(...evaluateNextSteps(row));
  f.push(...evaluateTitlesAndLabels(row));
  f.push(...evaluateCostIndexes(row));
  f.push(...evaluateFigures(row));
  const clipShown = row.clips?.length ?? 0;
  if ((row.clipCount ?? clipShown) > clipShown) f.push(`${where}: ${row.clipCount} clipped elements, only ${clipShown} listed`);
  const phone = Number.isFinite(width) && width <= PHONE_MAX_PX;
  const desktop = Number.isFinite(width) && width >= DESKTOP_MIN_PX;
  for (const c of row.clips ?? []) {
    const label = clipLabel(c.text);
    if (c.kind === "money") f.push(`${where}: clipped money "${label}"`);
    else if (c.kind === "status") f.push(`${where}: clipped status pill "${label}"`);
    else if (c.kind === "header") f.push(`${where}: clipped table header "${label}"`);
    else if (c.kind === "title") f.push(`${where}: clipped page title "${label}"`);
    else if (desktop) f.push(`${where}: clipped text at ${width}px "${label}"`);
    else if (c.kind === "secondary" && phone && c.ellipsis === true && c.reachable === true) {
      // At ≤480 only, a secondary label may ellipsize when its own title or aria-label equals the full text, or a proven expansion is open.
    } else if (c.kind === "secondary" && phone && c.ellipsis !== true) f.push(`${where}: clipped secondary label "${label}" is a hard clip`);
    else if (c.kind === "secondary") f.push(`${where}: clipped secondary label "${label}" with no reachable full text`);
    else f.push(`${where}: clipped text "${label}"`);
  }
  if (pageOf(row) === "/app" && Number.isFinite(width) && width <= PHONE_MAX_PX && Array.isArray(row.primaryActions)) {
    const verb = PRIMARY_ACTION_VERB[row.role];
    const first = verb ? (row.primaryActions ?? []).find((a) => a.role === row.role) : null;
    const text = clipLabel(first?.text);
    if (!first || !verb.test(String(first.text ?? ""))) f.push(`${where}: no one-tap primary action for ${row.role} on the landing page`);
    else if (!(first.visible && first.inView && !first.blocked && (first.tag === "A" || first.tag === "BUTTON"))) {
      f.push(`${where}: primary action for ${row.role} is not one tap ("${text}")`);
    }
  }
  return f;
}

function px(n) {
  const x = Number(n);
  return Number.isInteger(x) ? String(x) : String(Math.floor(x * 10) / 10);
}
function clipLabel(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
}

/**
 * One crawled page load → list of failure strings (empty = pass).
 * row: { role, width, path, status, final, idleMs, responses4xx5xx: [{url,status}], consoleErrors: [],
 *        pageErrors: [], text, overflowPx, emptyHits: [{text, coNumber, coStatus}], seededCounts,
 *        errorBoundaryMarkers: [selector-matched testids], docScrollWidth, viewportWidth, tapMisses,
 *        textMisses, clips, primaryActions }
 */
export function evaluateCrawlRow(row, { budgetMs = PAGE_BUDGET_MS, phoneChecks = false } = {}) {
  const f = [];
  // `where` and the stored row keep the full URL, query included. Page-type rules use the pathname.
  const where = `${row.role}@${row.width} ${row.path}`;
  const page = pageOf(row);
  // S1: a load that threw is a FAIL row with its error, never a silent pass. Nothing else on it was measured.
  if (row.loadFailed) {
    const judged = Number.isFinite(row.judgedLoadedMs) ? row.judgedLoadedMs : row.idleMs;
    const over = Number.isFinite(judged) && Number.isFinite(budgetMs) && judged > budgetMs;
    const base = `${where}: ${row.error ?? "load failed"}`;
    return [over ? `${base}; ${navTimingClause(row)}` : base];
  }
  if (row.error) f.push(`${where}: ${row.error}`);
  if (row.status !== 200) f.push(`${where}: navigation HTTP ${row.status}`);
  if (row.final && crawlLandedOff(row.path, row.final)) f.push(`${where}: landed on ${row.final}`);
  for (const r of row.responses4xx5xx ?? []) f.push(`${where}: HTTP ${r.status} ${r.url}`);
  for (const e of row.consoleErrors ?? []) f.push(`${where}: console error ${e}`);
  for (const e of row.pageErrors ?? []) f.push(`${where}: page error ${e}`);
  for (const re of ERROR_BOUNDARY) if (re.test(row.text ?? "")) f.push(`${where}: error boundary "${(row.text.match(re) ?? [])[0]}"`);
  for (const m of row.errorBoundaryMarkers ?? []) f.push(`${where}: error boundary marker ${m}`);
  for (const h of bannedHits(row.text)) f.push(`${where}: banned "${h.match}" (${h.id})`);
  if (!(row.overflowPx <= 0)) f.push(`${where}: horizontal overflow ${row.overflowPx}px`);
  // The budget is judged-loaded time (idleMs, goto → network idle). The timing clause is diagnostic.
  // Over-budget rows also name the edge/server duration (`edge: n/a` when no source supplied one)
  // and the Navigation Timing split (`nav-timing: n/a` when the entries were not collected).
  if (!(row.idleMs <= budgetMs)) {
    const clause = pageTimingClause(row);
    f.push(`${where}: ${row.idleMs} ms > ${budgetMs} ms budget${clause ? `; ${clause}` : ""}; ${edgeDurationClause(row)}; ${navTimingClause(row)}`);
  }
  f.push(...foremanCategoryCpiWords(row));
  for (const h of row.emptyHits ?? []) {
    if (!emptyHitAllowed({ path: page, ...h })) {
      f.push(`${where}: empty state "${h.text}"${h.coNumber ? ` in ${h.coNumber} (${h.coStatus})` : ""}`);
    }
  }
  const c = row.seededCounts ?? {};
  if (page === "/app" && !(c.portfolioRows > 0)) f.push(`${where}: portfolio has no job rows`);
  // Cost-item drill-downs (#706) render the item's tiles, not the job cost tree; every other job path keeps the cost-rows rule.
  // Plan pages (#706, read-only) render the plan's status and lines.
  // A job schedule (5.1.0-c) is crawled with the same 1.5 s budget and the other per-load checks. It renders
  // the Gantt (`gantt-activity`), not the cost tree, the way a plan page renders plan status.
  const costItemPage = /^\/app\/jobs\/[^/]+\/cost-items\/[^/]+$/.test(page);
  const planPage = /^\/app\/jobs\/[^/]+\/plans\/[^/]+$/.test(page);
  // /changes renders the changes list (job-changes-full li), not the cost tree. ≥1 item is the seeded-row rule.
  const changesPage = /^\/app\/jobs\/[^/]+\/changes$/.test(page);
  const schedulePage = /^\/app\/jobs\/[^/]+\/schedule$/.test(page);
  // A known category whose current estimate is zero renders no cost rows and the named empty
  // `cost-category-empty`. That is the only case a job page may have zero cost rows. An unfiltered
  // job page, `?category=zzz`, and a filtered page with neither rows nor that empty still fail.
  const namedCategoryEmpty = crawlCategory(row.path) != null && (c.categoryEmpty > 0);
  if (page.startsWith("/app/jobs/") && !costItemPage && !planPage && !changesPage && !schedulePage && !(c.costRows > 0) && !namedCategoryEmpty) f.push(`${where}: job has no cost rows`);
  if (costItemPage && !(c.costItemTiles > 0)) f.push(`${where}: cost item page has no budget tile`);
  if (planPage && !(c.planStatus > 0)) f.push(`${where}: plan page has no plan status`);
  if (changesPage && !(c.changeItems > 0)) f.push(`${where}: changes page has 0 items`);
  if (schedulePage && !(c.activityRows > 0)) f.push(`${where}: schedule page has no activities`);
  // Phone layout is off for the default crawl and for 5.0.2 / 5.0.3 per-PR verifies.
  // --rc (5.0.4 or later) and --phone-checks turn it on. The must-fail tests call evaluatePhoneUx directly.
  if (phoneChecks) f.push(...evaluatePhoneUx(row));
  return f;
}

export function slowestRow(rows) {
  return rows.reduce((a, r) => (a && a.idleMs >= r.idleMs ? a : r), null);
}

/** M2: after import + approve on 26-010, OB = CB = CE = expected total and every code matches. */
export function evaluateM2(observed, expected) {
  const f = [];
  for (const k of ["original", "current", "estimate"]) {
    if (observed[k] !== expected.total) f.push(`${k} ${observed[k]}¢ ≠ ${expected.total}¢`);
  }
  const mismatches = [];
  for (const [code, v] of Object.entries(expected.tree)) {
    const r = observed.rows?.[code];
    if (!r || r.ob !== v.cents || r.cb !== v.cents || r.ce !== v.cents || r.mh !== v.mhMilli) {
      mismatches.push({ code, expected: v, got: r ?? null });
    }
  }
  if (mismatches.length) f.push(`${mismatches.length} per-code mismatches: ${mismatches.slice(0, 4).map((m) => m.code).join(", ")}`);
  return { failures: f, mismatches };
}

/** M4: EAC == AC + (CB − EV), exact integer cents. */
export function evaluateM4({ ev, ac, cb, eac }) {
  const all = [ev, ac, cb, eac].every(Number.isSafeInteger);
  const expectEac = all ? ac + (cb - ev) : null;
  const f = [];
  if (!all) f.push(`missing value: EV ${ev}, AC ${ac}, CB ${cb}, EAC ${eac}`);
  else if (eac !== expectEac) f.push(`EAC ${eac}¢ ≠ AC + (CB − EV) = ${expectEac}¢ (off by ${eac - expectEac}¢)`);
  return { failures: f, expectEac };
}

export const M5_CO_CENTS = 6_000_000;

/** M5: approving CO-001 on 25-031 moves CB and EAC by exactly +6,000,000¢, OB by 0; reset restores seed. */
export function evaluateM5({ before, after, afterReset, coCents }, expectedDelta = M5_CO_CENTS) {
  const f = [];
  if (coCents !== expectedDelta) f.push(`CO-001 total ${coCents}¢ ≠ ${expectedDelta}¢`);
  const d = (k) => after?.[k] - before?.[k];
  if (d("cb") !== expectedDelta) f.push(`current budget moved ${d("cb")}¢, want +${expectedDelta}¢`);
  if (d("eac") !== expectedDelta) f.push(`EAC moved ${d("eac")}¢, want +${expectedDelta}¢`);
  if (d("ob") !== 0) f.push(`original budget moved ${d("ob")}¢, want 0`);
  for (const k of ["ob", "cb", "eac"]) {
    if (afterReset?.[k] !== before?.[k]) f.push(`reset left ${k} ${afterReset?.[k]}¢, seed ${before?.[k]}¢`);
  }
  return { failures: f, deltas: { cb: d("cb"), eac: d("eac"), ob: d("ob") } };
}

const HEX = /^[0-9a-f]+$/;
/**
 * Deployed commit as shown (40 chars, or a 12-char prefix) vs the expected full 40-char SHA.
 * A prefix must also resolve, via git, to exactly the expected commit (unambiguous).
 * @param {string} shown
 * @param {string} expectedFull
 * @param {(prefix: string) => string|null} resolve git rev-parse of the prefix; null when unknown or ambiguous
 */
export function shaMatches(shown, expectedFull, resolve) {
  const s = String(shown ?? "").trim().toLowerCase();
  const e = String(expectedFull ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(e)) return { ok: false, detail: `expected is not a full 40-char SHA: "${e}"` };
  if (!HEX.test(s) || s.length < 7) return { ok: false, detail: `shown "${s}" is not a commit SHA` };
  if (s.length === 40) return { ok: s === e, full: s, detail: s === e ? s : `${s} ≠ ${e}` };
  if (!e.startsWith(s)) return { ok: false, detail: `${s} is not a prefix of ${e}` };
  const full = resolve(s);
  if (!full) return { ok: false, detail: `${s} does not resolve to one commit (unknown or ambiguous)` };
  return { ok: full === e, full, detail: full === e ? `${s} → ${full}` : `${s} → ${full} ≠ ${e}` };
}

export const MAX_GREEN_AGE_HOURS = 24;

/**
 * Red-main handling. v5Commits newest first: [{ sha, committedAt (ISO), gate: "success"|"failure"|"pending"|"missing" }].
 * Returns the last green v5 commit and results with severity PASS | WARN | FAIL. A red main HEAD is WARN and stays
 * in the summary; staging ≠ last green, or last green older than the limit while newer v5 commits wait, is FAIL.
 */
export function evaluateMain({ head, v5Commits, deployedFull, now = Date.now(), maxAgeHours = MAX_GREEN_AGE_HOURS }) {
  const results = [];
  const add = (severity, name, detail) => results.push({ severity, name, detail });
  const lastGreen = v5Commits.find((c) => c.gate === "success") ?? null;
  const reds = [head, v5Commits[0]].filter((c, i, a) => c && a.findIndex((x) => x?.sha === c.sha) === i);
  for (const c of reds) {
    const label = c === head ? "main HEAD" : "newest v5 commit";
    if (c.gate === "failure") add("WARN", `${label} red: ${c.sha}, CI failing`, `ci-gate failure on ${c.sha}`);
    else if (c.gate !== "success") add("WARN", `${label} CI not green yet: ${c.sha}`, `ci-gate ${c.gate}`);
  }
  if (!lastGreen) {
    add("FAIL", "last green main commit found", `no ci-gate success among ${v5Commits.length} newest v5 commits`);
    return { lastGreen, results };
  }
  add("PASS", "last green main commit found", `${lastGreen.sha} (${lastGreen.committedAt})`);
  // Age = how long the last green has been superseded by v5 work that is not green: time since the oldest
  // v5 commit newer than last green. A quiet main (last green is the newest v5 commit) never goes stale.
  const idx = v5Commits.indexOf(lastGreen);
  const firstNewer = idx > 0 ? v5Commits[idx - 1] : null;
  const ageH = firstNewer ? (now - Date.parse(firstNewer.committedAt)) / 3_600_000 : 0;
  const stale = Boolean(firstNewer) && !(ageH <= maxAgeHours);
  add(
    stale ? "FAIL" : "PASS",
    `last green not superseded by red/pending v5 work for over ${maxAgeHours} h`,
    firstNewer
      ? `${lastGreen.sha.slice(0, 12)} superseded ${ageH.toFixed(1)} h ago by ${firstNewer.sha.slice(0, 12)} (${idx} newer v5 commit(s) not green)`
      : `${lastGreen.sha.slice(0, 12)} is the newest v5 commit`,
  );
  if (deployedFull !== undefined) {
    add(
      deployedFull === lastGreen.sha ? "PASS" : "FAIL",
      "staging serves the last green main commit",
      `deployed ${deployedFull ?? "(unresolved)"} vs last green ${lastGreen.sha}`,
    );
  }
  return { lastGreen, results };
}

/** Stress seed job the V5_SEED_STRESS=1 path appends (v5/src/seed/stress.ts STRESS_JOB_NUMBER). */
export const STRESS_JOB_NUMBER = "99-010";

/**
 * V5_SEED_STRESS=1 seed → failure strings (empty = pass). Guards the 0013 regression where stress crews
 * were not copied and createSandbox threw on daily_plans_crew_id_crews_id_fk.
 * observed: { error, landedOn, http5xx: string[], orphanPlans, stressJobs, stressCrews, stressPlansOnStressCrew }
 */
export function evaluateStressSeed(o) {
  const f = [];
  if (o.error) f.push(`stress seed sign-in threw: ${o.error}`);
  for (const r of o.http5xx ?? []) f.push(`stress seed sign-in got ${r}`);
  if (!o.error && !/^\/app(\?|$)/.test(o.landedOn ?? "")) f.push(`stress seed sign-in landed on ${o.landedOn ?? "(nothing)"}, not /app`);
  if (!(o.orphanPlans === 0)) f.push(`${o.orphanPlans ?? "?"} daily_plans.crew_id reference a missing crew`);
  if (!(o.stressJobs === 1)) f.push(`stress job ${STRESS_JOB_NUMBER} rows in the new sandbox: ${o.stressJobs ?? "?"} (want 1)`);
  if (!(o.stressCrews === 1)) f.push(`"Stress Crew" rows in the new sandbox: ${o.stressCrews ?? "?"} (want 1)`);
  if (!(o.stressPlansOnStressCrew > 0)) f.push(`no stress plan points at "Stress Crew" (${o.stressPlansOnStressCrew ?? "?"})`);
  return f;
}

/**
 * Runs one verify flow; a thrown error becomes a FAIL via `check(name, false, firstLine)` instead of
 * ending the run (verify.mjs's step()). Never swallows: every throw is recorded.
 */
export async function runStep(check, name, fn) {
  try {
    await fn();
  } catch (error) {
    check(name, false, String(error?.message ?? error).split("\n")[0]);
  }
}

/**
 * S2: checks recorded only inside a step that can die. Every name in `names` that `checks` does not hold yet becomes
 * a FAIL marked NOT EXECUTED, so a crashed step can never shrink the result list and leave the run verified.
 */
export function notExecutedChecks(checks, names, reason) {
  const have = new Set((checks ?? []).map((c) => c.name));
  return (names ?? []).filter((n) => !have.has(n)).map((n) => ({ name: n, ok: false, notExecuted: true, detail: `NOT EXECUTED: ${reason}` }));
}

/**
 * S3: the banned-strings check names exactly the pages it scanned. `scanned` are the labels scanBannedVisible read,
 * `hits` its hits. `navRows` are the nav-crawl rows (null when the crawl never returned rows): their visible text is
 * scanned here too, and a row with no text (a load that threw) is listed as not scanned. Nothing unscanned is called
 * clean: an unscanned nav crawl, or any unscanned row, fails the check.
 */
export function bannedStringsCheck({ scanned = [], hits = [], navRows = null }) {
  const all = [...hits];
  const notScanned = [];
  let navScanned = 0;
  if (navRows) {
    for (const r of navRows) {
      if (r.loadFailed || typeof r.text !== "string") { notScanned.push(`${r.role}@${r.width} ${r.path}`); continue; }
      navScanned += 1;
      for (const h of bannedHits(r.text)) all.push(`nav ${r.role}@${r.width} ${r.path}: "${h.match}" (${h.id})`);
    }
  }
  const pages = `${scanned.length} page(s) scanned (${scanned.join(", ") || "none"})`;
  const nav = navRows ? `${navScanned} nav-crawl load(s) scanned` : "nav-crawl pages NOT scanned (the nav crawl returned no rows)";
  const gaps = notScanned.length ? `; ${notScanned.length} nav-crawl load(s) NOT scanned (load threw): ${notScanned.slice(0, 6).join(", ")}` : "";
  const ok = all.length === 0 && navRows != null && notScanned.length === 0;
  const head = all.length ? `${all.length} hit(s): ${all.slice(0, 8).join("; ")}` : ok ? "clean" : "no hits on the scanned pages only";
  return { name: "no banned visible strings on crawled pages", ok, detail: `${head} — ${pages}; ${nav}${gaps}` };
}

/** S12: the run's target line. A loopback --url is a local run whatever the staging/production rule resolved to. */
export function targetLabel({ baseUrl, isLocal, target, production, rc }) {
  const what = isLocal ? `local loopback ${baseUrl}` : `${target} ${baseUrl}`;
  if (rc) return `target ${what} (RC ${rc.branch} head ${rc.sha})`;
  return `target ${what} (${production ? "expects the newest v5 release tag" : isLocal ? "expects the commit from --commit or the last origin/main commit that touches v5/" : "expects the last green main commit"})`;
}

// ---- Production: the deployed commit must be the newest v5 release tag ----
// Production (demo.pcserp.app, app.pcserp.app) runs a release tag, not main. Staging keeps the
// last-green-main rule above. Production has no skip path: no tag, a red tag, a tag off main, or any
// other deployed commit is a FAIL, and it never falls back to last green main.

/** Hosts that are production: pcserp.app and every subdomain of it (demo., app.). */
export const PRODUCTION_HOST = /(^|\.)pcserp\.app$/i;

/**
 * Which rule a run uses. `flag` is --target: "auto" (host decides), "production" or "staging".
 * Returns { target, error }. --target staging on a production host and --main-ci off on a production
 * target are errors, so neither can skip the release check.
 */
export function resolveTarget(url, flag = "auto", mainCi = "auto") {
  if (!["auto", "production", "staging"].includes(flag)) return { target: null, error: `--target must be auto, production or staging (got ${flag})` };
  let host;
  try {
    host = new URL(url).hostname;
  } catch {
    return { target: null, error: `--url is not a URL: ${url}` };
  }
  const prodHost = PRODUCTION_HOST.test(host);
  if (flag === "staging" && prodHost) return { target: null, error: `${host} is production; --target staging cannot be used against it` };
  const target = flag === "auto" ? (prodHost ? "production" : "staging") : flag;
  if (target === "production" && mainCi === "off") return { target: null, error: "production always reads main CI and the release tag's ci-gate; --main-ci off is not allowed" };
  return { target, error: null };
}

/** "v5.MINOR.PATCH" (no leading zeros, no suffix) → [5, minor, patch]; anything else → null. */
export function parseV5Tag(name) {
  const m = /^v5\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(String(name ?? ""));
  return m ? [5, Number(m[1]), Number(m[2])] : null;
}

/**
 * Newest v5 release tag by semver (never by creation date or listing order). Non-v5 and malformed
 * tags are ignored. tags: [{ name, sha }]. Returns { name, sha } or null.
 */
export function newestV5Tag(tags) {
  let best = null;
  for (const t of tags ?? []) {
    const v = parseV5Tag(t?.name);
    if (!v || !/^[0-9a-f]{40}$/.test(String(t.sha ?? ""))) continue;
    if (!best || v[1] > best.v[1] || (v[1] === best.v[1] && v[2] > best.v[2])) best = { v, name: t.name, sha: t.sha };
  }
  return best ? { name: best.name, sha: best.sha } : null;
}

/**
 * Production release rule → [{ severity: PASS|FAIL, name, detail }].
 * newest: newestV5Tag(...) or null; gate: ci-gate conclusion on the tag commit; onMain: tag commit is
 * an ancestor of main (true/false/null when unknown); deployedFull: the deployed full SHA (null if unresolved).
 */
export function evaluateRelease({ newest, gate, onMain, deployedFull }) {
  if (!newest) {
    return [{ severity: "FAIL", name: "newest v5 release tag found", detail: "no v5.MINOR.PATCH tag on origin; production never falls back to last green main" }];
  }
  const short = newest.sha.slice(0, 12);
  return [
    { severity: "PASS", name: "newest v5 release tag found", detail: `${newest.name} → ${newest.sha}` },
    { severity: gate === "success" ? "PASS" : "FAIL", name: "release tag ci-gate green", detail: `ci-gate ${gate ?? "unknown"} on ${newest.name} (${short})` },
    { severity: onMain === true ? "PASS" : "FAIL", name: "release tag commit is on main", detail: `${newest.name} (${short}) ${onMain === true ? "is an ancestor of main" : onMain === false ? "is NOT an ancestor of main" : "ancestry unknown"}` },
    {
      severity: deployedFull === newest.sha ? "PASS" : "FAIL",
      name: "production serves the newest v5 release tag",
      detail: `deployed ${deployedFull ?? "(unresolved)"} vs ${newest.name} ${newest.sha}`,
    },
  ];
}

/**
 * Expected deployed commit. A pinned --commit wins (the release/last-green rules below still apply).
 * Production: the newest v5 release tag's commit, or "" when there is none (every commit check then
 * fails); it never falls back to last green main. Staging: last green v5 commit, else `fallback()`.
 */
export function expectedCommitFor({ target, pinned, release, mainCi, fallback }) {
  if (pinned) return pinned;
  if (target === "production") return release?.newest?.sha ?? "";
  return mainCi?.v5Commits?.find((c) => c.gate === "success")?.sha || fallback();
}

/**
 * Commit-rule results for a staging or production run → [{ severity, name, detail }].
 * Staging: evaluateMain with the deployed commit (unchanged last-green rule). Production: evaluateMain's
 * main-health results (last green found, staleness, red HEAD WARN) without the staging comparison,
 * plus evaluateRelease. mainCi / release are null when their read failed (`mainCiError` / `releaseError`).
 */
export function commitResults({ target, mainCi, mainCiError, release, releaseError, deployedFull, now = Date.now(), maxAgeHours = MAX_GREEN_AGE_HOURS }) {
  const results = [];
  if (mainCiError || !mainCi) results.push({ severity: "FAIL", name: "main CI read (ci-gate per v5 commit)", detail: mainCiError ?? "no data" });
  else {
    const production = target === "production";
    results.push(...evaluateMain({ head: mainCi.head, v5Commits: mainCi.v5Commits, deployedFull: production ? undefined : deployedFull, now, maxAgeHours }).results);
  }
  if (target === "production") {
    if (releaseError || !release) results.push({ severity: "FAIL", name: "release tags read (git ls-remote, ci-gate, ancestry)", detail: releaseError ?? "no data" });
    else results.push(...evaluateRelease({ ...release, deployedFull }));
  }
  return results;
}
