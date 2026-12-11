"use client";

import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";

/** Header control. The URL is the sort state, so reload and deep links match. */
export function PortfolioSortButton({
  href,
  label,
  column,
  right,
  state,
}: {
  href: string;
  label: string;
  column: string;
  right: boolean;
  state: "asc" | "desc" | "none";
}) {
  const router = useRouter();
  const Icon =
    state === "asc" ? ArrowUp : state === "desc" ? ArrowDown : ArrowUpDown;
  return (
    <button
      type="button"
      data-testid={`sort-${column}`}
      data-sort-dir={state}
      className={cn(
        "flex w-full cursor-pointer items-center gap-0.5 border-0 bg-transparent p-0 text-xs font-medium uppercase tracking-wide [font-family:inherit]",
        "rounded-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        right ? "justify-end" : "justify-start",
        state === "none" ? "text-inherit" : "text-foreground",
      )}
      onClick={() => router.push(href, { scroll: false })}
    >
      {label}
      <Icon
        className={cn("size-3 shrink-0", state === "none" && "opacity-40")}
        aria-hidden
        strokeWidth={2.25}
      />
    </button>
  );
}
