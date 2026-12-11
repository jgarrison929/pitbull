"use client";

import { useRouter } from "next/navigation";
import type { MouseEvent, ReactNode } from "react";

const INTERACTIVE =
  "a, button, input, select, textarea, summary, label, [role='button'], [role='link']";

function interactiveTarget(
  target: EventTarget | null,
  current: EventTarget | null,
): boolean {
  if (!(target instanceof Element)) return false;
  const hit = target.closest(INTERACTIVE);
  return hit != null && hit !== current;
}

/**
 * The job name stays a real link (keyboard, middle-click, cmd-click).
 * A click on the rest of the row opens the same job, and skips any other
 * control that shows up in the row later.
 */
export function PortfolioJobRow({
  href,
  estimateStatus,
  children,
}: {
  href: string;
  estimateStatus: string;
  children: ReactNode;
}) {
  const router = useRouter();

  function open(event: MouseEvent<HTMLTableRowElement>, newTab: boolean) {
    if (event.defaultPrevented) return;
    if (interactiveTarget(event.target, event.currentTarget)) return;
    if (newTab) {
      window.open(href, "_blank", "noopener,noreferrer");
      return;
    }
    router.push(href);
  }

  return (
    <tr
      className="cursor-pointer border-b last:border-0 hover:bg-muted/40"
      data-estimate={estimateStatus}
      data-testid="job-row"
      onClick={(event) => {
        open(event, event.metaKey || event.ctrlKey || event.shiftKey);
      }}
      onAuxClick={(event) => {
        if (event.button === 1) open(event, true);
      }}
    >
      {children}
    </tr>
  );
}
