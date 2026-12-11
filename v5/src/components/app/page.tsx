import { cn } from "@/lib/utils";

/** Fixed page anatomy: header, KPI strip, sections. Every screen uses these so they read as one product. */
export function PageHeader({
  title,
  meta,
  actions,
}: {
  title: string;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
        {meta && <div className="text-sm text-muted-foreground">{meta}</div>}
      </div>
      {actions && <div className="flex gap-2">{actions}</div>}
    </div>
  );
}

export function KpiStrip({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{children}</div>
  );
}

export function Kpi({
  label,
  value,
  sub,
  testId,
  href,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  testId?: string;
  /** Whole card links to the breakdown behind the number. */
  href?: string;
}) {
  const body = (
    <>
      <div
        className={cn(
          "text-xs font-medium text-muted-foreground",
          href && "group-hover:underline group-focus-visible:underline",
        )}
      >
        {label}
      </div>
      <div
        className="mt-1 text-xl font-semibold tracking-tight tabular-nums"
        data-testid={testId}
      >
        {value}
      </div>
      {sub && <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div>}
    </>
  );
  if (!href) {
    return <div className="rounded-lg border bg-card px-4 py-3">{body}</div>;
  }
  // Plain <a>, not next/link: partial prefetch still fires ?_rsc= on Link
  // and these four cards sit in the viewport on every portfolio load.
  return (
    <a
      href={href}
      className={cn(
        "group block cursor-pointer rounded-lg border bg-card px-4 py-3 text-foreground no-underline transition-colors",
        "hover:bg-muted",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
      )}
    >
      {body}
    </a>
  );
}

export function Section({
  title,
  meta,
  actions,
  children,
  className,
  id,
}: {
  title: string;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section
      id={id}
      className={cn(
        "rounded-lg border bg-card",
        id && "scroll-mt-4",
        className,
      )}
    >
      <header className="flex items-start justify-between gap-3 border-b px-4 py-2.5">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">{title}</h2>
          {meta && (
            <div className="text-xs leading-snug text-muted-foreground">
              {meta}
            </div>
          )}
        </div>
        {actions}
      </header>
      <div className="px-4 py-1">{children}</div>
    </section>
  );
}

export function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex flex-col items-center gap-1 py-10 text-center">
      <div className="text-sm font-medium">{title}</div>
      <p className="max-w-sm text-sm text-muted-foreground">{body}</p>
    </div>
  );
}

export function Th({
  children,
  right,
  className,
  sort,
}: {
  children?: React.ReactNode;
  right?: boolean;
  className?: string;
  /** Set on sortable columns so the header exposes the current direction. */
  sort?: "ascending" | "descending" | "none";
}) {
  return (
    <th
      scope="col"
      aria-sort={sort}
      className={cn(
        "whitespace-nowrap px-2.5 py-2 text-xs font-medium uppercase tracking-wide text-muted-foreground first:pl-0 last:pr-0",
        right ? "text-right" : "text-left",
        className,
      )}
    >
      {children}
    </th>
  );
}

export function Td({
  children,
  right,
  className,
}: {
  children?: React.ReactNode;
  right?: boolean;
  className?: string;
}) {
  return (
    <td
      className={cn(
        "px-2.5 py-2.5 first:pl-0 last:pr-0",
        right && "text-right",
        className,
      )}
    >
      {children}
    </td>
  );
}
