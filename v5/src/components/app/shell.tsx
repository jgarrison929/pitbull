import { Suspense } from "react";
import {
  Activity,
  ChevronDown,
  FileText,
  LayoutDashboard,
  MessageSquare,
} from "lucide-react";
import {
  AssistantRailProvider,
  AssistantRailToggle,
} from "@/components/app/assistant-rail";
import { StatusPill } from "@/components/app/format";
import { LocalTime } from "@/components/app/local-time";
import { NavLink } from "@/components/app/nav-link";
import { ThemeSwitch } from "@/components/app/theme-switch";
import { idx } from "@/lib/ev";
import { showsCostIndexes, showsStatusRiskBadge } from "@/lib/role-fit";
import { cn } from "@/lib/utils";
import { getPortfolio, getTodayPlanLabelsByJob } from "@/server/data";
import { requireUser } from "@/server/session";
import { getTheme } from "@/server/theme";
import { resetDemo, signOut } from "@/app/login/actions";

export const navItems = [
  { href: "/app", label: "Portfolio", icon: LayoutDashboard, exact: true },
  { href: "/app/assistant", label: "Assistant", icon: MessageSquare },
  { href: "/status", label: "Status", icon: Activity },
  { href: "/changelog", label: "Changelog", icon: FileText },
];

const roleLabel = {
  executive: "Executive",
  pm: "Project manager",
  superintendent: "Superintendent",
  foreman: "Foreman",
} as const;

function Brand({ className }: { className?: string }) {
  return (
    <a
      href="/app"
      aria-label="Pitbull home"
      className={cn(
        "grid size-8 shrink-0 place-items-center rounded-md bg-brand text-sm font-bold text-brand-foreground max-[640px]:size-[44px]",
        className,
      )}
    >
      P
    </a>
  );
}

/** The hybrid shell: icon rail, header, job strip, main content, and an optional assistant rail. */
export function AppShell({
  children,
  rail,
  nav = navItems,
  assistantRailDefaultOpen = false,
}: {
  children: React.ReactNode;
  rail?: React.ReactNode;
  nav?: typeof navItems;
  /** verify-v5 skill smoke only — see `assistantRailDefaultOpen()`. */
  assistantRailDefaultOpen?: boolean;
}) {
  return (
    <AssistantRailProvider defaultOpen={assistantRailDefaultOpen}>
    <div className="flex min-h-svh w-full max-w-full overflow-x-hidden bg-background">
      <aside className="sticky top-0 hidden min-h-svh w-14 shrink-0 flex-col items-center gap-1 self-stretch bg-chrome py-3 md:flex">
        <Brand className="mb-3" />
        <nav aria-label="Main" className="flex flex-col gap-1">
          {nav.map(({ href, label, icon: Icon, exact }) =>
            href === "/app/assistant" ? (
              <span key={href} className="contents">
                <NavLink
                  href={href}
                  label={label}
                  exact={exact}
                  iconOnly
                  className="grid size-9 place-items-center rounded-md text-chrome-foreground hover:bg-chrome-hover hover:text-chrome-emphasis lg:hidden"
                  activeClassName="bg-chrome-active text-chrome-emphasis"
                >
                  <Icon className="size-4" />
                </NavLink>
                <AssistantRailToggle className="hidden size-9 place-items-center rounded-md text-chrome-foreground hover:bg-chrome-hover hover:text-chrome-emphasis lg:grid" />
              </span>
            ) : (
              <NavLink
                key={href}
                href={href}
                label={label}
                exact={exact}
                iconOnly
                className="grid size-9 place-items-center rounded-md text-chrome-foreground hover:bg-chrome-hover hover:text-chrome-emphasis"
                activeClassName="bg-chrome-active text-chrome-emphasis"
              >
                <Icon className="size-4" />
              </NavLink>
            ),
          )}
        </nav>
      </aside>

      <div className="flex min-w-0 max-w-full flex-1 flex-col">
        <header className="flex min-w-0 items-center gap-3 border-b px-4 py-2.5">
          <Brand className="md:hidden" />
          <Suspense
            fallback={
              <div className="h-5 w-40 animate-pulse rounded bg-muted" />
            }
          >
            <CompanyBadge />
          </Suspense>
          <div className="ml-auto min-w-0 shrink-0">
            <Suspense
              fallback={
                <div className="h-8 w-28 animate-pulse rounded bg-muted" />
              }
            >
              <UserMenu />
            </Suspense>
          </div>
        </header>
        <Suspense fallback={<div className="h-[53px] border-b" />}>
          <JobStrip />
        </Suspense>
        <div className="flex min-h-0 min-w-0 max-w-full flex-1">
          <main className="flex min-w-0 max-w-full flex-1 flex-col gap-5 px-4 pt-4 pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))] max-[359px]:pt-2 md:p-6">
            {children}
          </main>
        </div>
      </div>
      {rail}

      <nav
        aria-label="Main"
        data-testid="phone-tab-bar"
        className="fixed inset-x-0 bottom-0 z-40 flex max-w-full border-t bg-background md:hidden"
      >
        {nav.map(({ href, label, icon: Icon, exact }) => (
          <NavLink
            key={href}
            href={href}
            label={label}
            exact={exact}
            className="tap-target flex flex-1 flex-col items-center justify-center gap-0.5 py-2 text-label text-muted-foreground"
            activeClassName="text-brand"
          >
            <Icon className="size-5" />
            {label}
          </NavLink>
        ))}
      </nav>
    </div>
    </AssistantRailProvider>
  );
}

async function CompanyBadge() {
  const user = await requireUser();
  // Wrap — truncate + title fails the strict own-text scan (titles don't count).
  return (
    <div className="flex min-w-0 items-center gap-2 text-sm">
      <a
        href="/app"
        data-testid="company-name"
        className="phone-hit min-w-0 max-w-full rounded-sm font-medium text-pretty break-words whitespace-normal underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        {user.companyName}
      </a>
      <span
        data-text="label"
        className="hidden shrink-0 rounded bg-brand/25 px-1.5 py-0.5 text-label font-medium sm:inline"
      >
        Demo sandbox
      </span>
    </div>
  );
}

async function UserMenu() {
  const user = await requireUser();
  const theme = await getTheme();
  return (
    <details className="group relative">
      <summary
        className="flex shrink-0 cursor-pointer list-none items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-muted max-[640px]:min-h-11 max-[640px]:min-w-11 [&::-webkit-details-marker]:hidden"
        data-testid="user-menu"
      >
        <span className="grid size-7 place-items-center rounded-full bg-muted text-xs font-medium max-[640px]:text-sm">
          {user.name
            .split(" ")
            .map((p) => p[0])
            .join("")}
        </span>
        <span className="hidden text-left leading-tight sm:block">
          <span className="block font-medium" data-testid="signed-in-as">
            {user.name}
          </span>
          <span className="block text-xs text-muted-foreground">
            {roleLabel[user.role]}
          </span>
        </span>
        <ChevronDown className="size-4 text-muted-foreground" />
      </summary>
      <div className="absolute right-0 z-50 mt-1 w-72 rounded-lg border bg-popover p-3 text-sm shadow-lg">
        <div className="font-medium sm:hidden">{user.name}</div>
        <div className="text-xs text-muted-foreground">{user.title}</div>
        <div className="mt-2 rounded-md bg-muted px-2 py-1.5 text-xs">
          Sandbox{" "}
          <span className="font-mono" data-testid="sandbox-id">
            {user.companyId.slice(0, 8)}
          </span>{" "}
          · seeded{" "}
          <LocalTime iso={user.seededAt.toISOString()} testId="seeded-at" />
        </div>
        <ThemeSwitch current={theme} />
        <div className="mt-3 flex flex-col gap-1">
          <a
            href="/login"
            aria-label="Switch role"
            className="flex min-h-11 items-center rounded-md px-2 py-1.5 hover:bg-muted"
          >
            Switch role
          </a>
          <form action={resetDemo}>
            <button
              type="submit"
              className="flex min-h-11 w-full items-center rounded-md px-2 py-1.5 text-left hover:bg-muted"
            >
              Reset demo
            </button>
          </form>
          <form action={signOut}>
            <button
              type="submit"
              className="flex min-h-11 w-full items-center rounded-md px-2 py-1.5 text-left hover:bg-muted"
            >
              Sign out
            </button>
          </form>
        </div>
      </div>
    </details>
  );
}

async function JobStrip() {
  const user = await requireUser();
  const { jobs } = await getPortfolio(user.companyId);
  // Wrap + max-w-full (not overflow-x scroll): shrink-0 pills in a row were the
  // 422 px sideways spill at 390 — document grew and clipped SR-99 off the edge.
  // Spec 5.0.4-0: every visible job-strip child.right ≤ clientWidth.
  // Strict scan: no truncate/ellipsis — wrap labels; short CPI/SPI like the table.
  // Foreman keeps the strip: the job pill carries Report due / Reported / No plan today.
  const costIndexes = showsCostIndexes(user.role);
  const statusBadge = showsStatusRiskBadge(user.role);
  const todayLabels =
    user.role === "foreman"
      ? await getTodayPlanLabelsByJob(user.companyId)
      : null;
  const spelledJobId = costIndexes
    ? jobs.find((p) => !p.estimateDraft)?.job.id
    : undefined;
  return (
    <nav
      aria-label="Jobs"
      data-testid="job-strip"
      className="flex min-w-0 max-w-full flex-wrap gap-2 border-b px-4 py-2 max-sm:gap-1 max-sm:py-1"
    >
      {jobs.map((p) => {
        const foremanLabel = todayLabels?.get(p.job.id) ?? "No plan today";
        const shortIndexes = `CPI ${idx(p.cpi)} · SPI ${idx(p.spi)}`;
        // The spelled line is the first "CPI" on the page (plain-words check),
        // including at 320. The short form sits under it only at that width.
        const meta = p.estimateDraft
          ? "Estimate draft"
          : costIndexes
            ? p.job.id === spelledJobId
              ? "spelled"
              : shortIndexes
            : user.role === "foreman"
              ? foremanLabel
              : null;
        return (
          <NavLink
            key={p.job.id}
            href={`/app/jobs/${p.job.number}`}
            label={p.job.name}
            className={cn(
              "flex min-w-0 max-w-full flex-wrap items-center gap-2 rounded-lg border px-3 py-1.5 text-xs text-muted-foreground hover:border-foreground/30 max-sm:min-h-11 max-sm:text-sm sm:gap-3",
              // 320px: the spelled CPI line wraps inside the pill. A stacked
              // badge plus a second short-index line pushed the first next
              // step past 568.
              meta === "spelled" && "max-[359px]:w-full",
            )}
            activeClassName="border-foreground bg-muted/50 text-foreground"
          >
            <span className="min-w-0 flex-1">
              <span
                className="block font-medium text-pretty break-words whitespace-normal text-foreground"
                data-testid="job-strip-label"
              >
                {p.job.shortName}{" "}
                <span className="font-normal text-muted-foreground">
                  {p.job.number}
                </span>
              </span>
              {meta ? (
                <span
                  className={cn(
                    "block text-pretty break-words whitespace-normal tabular-nums",
                    // Short "CPI 0.96 · SPI …" on the other pills is a second
                    // line at 320. The spelled line above is the first CPI.
                    meta !== "spelled" &&
                      costIndexes &&
                      !p.estimateDraft &&
                      "max-[359px]:hidden",
                  )}
                  data-testid={
                    p.estimateDraft
                      ? "strip-estimate-draft"
                      : user.role === "foreman"
                        ? "strip-plan-state"
                        : "strip-cost-indexes"
                  }
                >
                  {meta === "spelled" ? (
                    <span className="block">
                      Cost performance (CPI) {idx(p.cpi)} · Schedule
                      performance (SPI) {idx(p.spi)}
                    </span>
                  ) : (
                    meta
                  )}
                </span>
              ) : null}
            </span>
            {p.estimateDraft ? (
              <span
                className="inline-flex shrink-0 items-center rounded-full bg-muted px-2 py-0.5 text-body font-medium text-muted-foreground"
                data-status="draft"
              >
                Draft
              </span>
            ) : statusBadge ? (
              <span className="max-[359px]:hidden">
                <StatusPill
                  value={p.status!}
                  varianceCents={p.costVarianceCents}
                />
              </span>
            ) : null}
          </NavLink>
        );
      })}
    </nav>
  );
}
