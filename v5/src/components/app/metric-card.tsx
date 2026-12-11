import { Figure } from "@/components/app/format";
import { cn } from "@/lib/utils";

/**
 * One metric tile: label, one primary Figure, at most two secondary figures,
 * and an optional native details region for the rest (5.0.4-c).
 * `href` makes the whole tile the link (portfolio KPI cards). A tile with
 * `details` stays a div so the summary is not nested inside an anchor.
 */
export function MetricCard({
  label,
  value,
  sub,
  secondary,
  details,
  detailsSummary = "Details",
  testId,
  className,
  href,
}: {
  label: string;
  value: React.ReactNode;
  /** One secondary line (wrapped as a single secondary figure). */
  sub?: React.ReactNode;
  /** Prefer this when the card needs up to two secondary figures. */
  secondary?: React.ReactNode[];
  details?: React.ReactNode;
  detailsSummary?: React.ReactNode;
  testId?: string;
  className?: string;
  /** Whole card links to the breakdown behind the number. */
  href?: string;
}) {
  const secondaries = (
    secondary != null ? secondary.slice(0, 2) : sub != null ? [sub] : []
  ).filter((n) => n != null && n !== false && n !== "");
  const linked = Boolean(href) && details == null;

  const body = (
    <>
      <div
        data-text="label"
        className={cn(
          "text-label font-medium text-muted-foreground",
          linked && "group-hover:underline group-focus-visible:underline",
        )}
      >
        {label}
      </div>
      <Figure
        variant="primary"
        className="mt-1 block"
        data-testid={testId}
      >
        {value}
      </Figure>
      {secondaries.length > 0 ? (
        <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          {secondaries.map((item, i) => (
            <Figure key={i} variant="secondary">
              {item}
            </Figure>
          ))}
        </div>
      ) : null}
      {details != null ? (
        <details className="mt-2">
          <summary
            data-text="label"
            className="tap-target flex cursor-pointer list-none items-center text-label font-medium text-muted-foreground [&::-webkit-details-marker]:hidden"
          >
            {detailsSummary}
          </summary>
          <div className="pt-2 text-body text-muted-foreground">{details}</div>
        </details>
      ) : null}
    </>
  );

  const cardClass = cn(
    "rounded-lg border bg-card px-4 py-4 lg:px-6 lg:py-6",
    className,
  );

  if (linked) {
    return (
      <a
        href={href}
        data-card
        className={cn(
          cardClass,
          "group block cursor-pointer text-foreground no-underline transition-colors",
          "hover:bg-muted",
          "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        )}
      >
        {body}
      </a>
    );
  }

  return (
    <div data-card className={cardClass}>
      {body}
    </div>
  );
}
