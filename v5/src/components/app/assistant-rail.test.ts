import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("desktop assistant rail chrome", () => {
  const rail = readFileSync(
    fileURLToPath(new URL("./assistant-rail.tsx", import.meta.url)),
    "utf8",
  );
  const shell = readFileSync(
    fileURLToPath(new URL("./shell.tsx", import.meta.url)),
    "utf8",
  );
  const panel = readFileSync(
    fileURLToPath(new URL("./assistant-panel.tsx", import.meta.url)),
    "utf8",
  );

  it("opens from a stable nav toggle and keeps the rail mounted", () => {
    expect(rail).toMatch(/data-testid="assistant-rail-toggle"/);
    expect(rail).toMatch(/id="assistant-rail-slot"/);
    expect(rail).toMatch(/aria-hidden=\{!shown\}/);
    expect(rail).toMatch(/flex max-lg:hidden/);
    expect(rail).not.toMatch(/[^-\w]hidden=\{!shown\}/);
    expect(rail).toMatch(/defaultOpen/);
    expect(shell).toMatch(/AssistantRailToggle/);
    expect(shell).toMatch(/assistantRailDefaultOpen/);
    expect(shell).not.toMatch(/Sparkles/);
    expect(panel).not.toMatch(/Sparkles/);
  });

  it("uses a plain icon and squared composer chips", () => {
    expect(panel).toMatch(/MessageSquare/);
    expect(panel).toMatch(/rounded-md border text-muted-foreground/);
    expect(panel).toMatch(/rounded-md border bg-background/);
    expect(panel).not.toMatch(/rounded-full/);
    expect(panel).not.toMatch(/rounded-2xl/);
  });
});
