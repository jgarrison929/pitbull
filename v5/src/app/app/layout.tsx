import type { Metadata } from "next";
import { Suspense } from "react";
import { Assistant } from "@/components/app/assistant";
import { AssistantRailSlot } from "@/components/app/assistant-rail";
import { AppShell } from "@/components/app/shell";
import { assistantRailDefaultOpen } from "@/lib/assistant-rail-default";

export const metadata: Metadata = { title: "Pitbull" };

export default function AppLayout({ children }: LayoutProps<"/app">) {
  return (
    <AppShell
      assistantRailDefaultOpen={assistantRailDefaultOpen()}
      rail={
        <AssistantRailSlot>
          <Suspense
            fallback={
              <div className="m-4 h-40 animate-pulse rounded-lg bg-muted" />
            }
          >
            <Assistant variant="rail" />
          </Suspense>
        </AssistantRailSlot>
      }
    >
      {children}
    </AppShell>
  );
}
