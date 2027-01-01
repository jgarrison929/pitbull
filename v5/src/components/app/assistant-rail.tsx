"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import { MessageSquare } from "lucide-react";
import { cn } from "@/lib/utils";

type AssistantRailContextValue = {
  shown: boolean;
  toggle: () => void;
};

const AssistantRailContext = createContext<AssistantRailContextValue | null>(
  null,
);

function useAssistantRail() {
  const ctx = useContext(AssistantRailContext);
  if (!ctx) {
    throw new Error("AssistantRailProvider is required");
  }
  return ctx;
}

/**
 * Desktop rail starts closed for demos. `/app/assistant` opens it so that route
 * still shows the log. `defaultOpen` is only for verify-v5 skill smoke
 * (`V5_VERIFY_ASSISTANT_RAIL=open`) so asks can hit `assistant-rail` without a
 * toggle click — e2e and live demos leave it unset.
 */
export function AssistantRailProvider({
  children,
  defaultOpen = false,
}: {
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const pathname = usePathname();
  const [open, setOpen] = useState(defaultOpen);
  const shown = open || pathname === "/app/assistant";
  const toggle = useCallback(() => setOpen((value) => !value), []);
  const value = useMemo(() => ({ shown, toggle }), [shown, toggle]);
  return (
    <AssistantRailContext.Provider value={value}>
      {children}
    </AssistantRailContext.Provider>
  );
}

/** Icon-rail control that opens the desktop assistant rail. Stable test id for Verify. */
export function AssistantRailToggle({ className }: { className?: string }) {
  const { shown, toggle } = useAssistantRail();
  return (
    <button
      type="button"
      data-testid="assistant-rail-toggle"
      aria-label="Assistant"
      title="Assistant"
      aria-expanded={shown}
      aria-controls="assistant-rail-slot"
      onClick={toggle}
      className={cn(
        className,
        shown && "bg-chrome-active text-chrome-emphasis",
      )}
    >
      <MessageSquare className="size-4" />
    </button>
  );
}

/**
 * Keeps the rail mounted while closed so `assistant-rail` stays in the tree.
 * Hidden until the nav toggle opens it, or until `/app/assistant`.
 * CSS-only hide (no HTML `hidden`) so `flex` is not fighting UA `[hidden]`.
 */
export function AssistantRailSlot({ children }: { children: ReactNode }) {
  const { shown } = useAssistantRail();
  return (
    <aside
      id="assistant-rail-slot"
      aria-hidden={!shown}
      className={cn(
        "sticky top-0 min-h-svh w-[22rem] shrink-0 flex-col self-stretch border-l bg-card",
        shown ? "flex max-lg:hidden" : "hidden",
      )}
    >
      {children}
    </aside>
  );
}
