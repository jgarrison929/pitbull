import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("status chrome links", () => {
  const src = readFileSync(
    fileURLToPath(new URL("./page.tsx", import.meta.url)),
    "utf8",
  );

  it("uses plain <a> for roadmap/changelog (no next/link prefetch)", () => {
    expect(src).not.toMatch(/from ["']next\/link["']/);
    expect(src).not.toMatch(/<Link\b/);
    expect(src).toMatch(/href="\/roadmap"/);
    expect(src).toMatch(/href="\/changelog"/);
  });

  it("links the recent-migrations glance to the full migrations page", () => {
    expect(src).toMatch(/Most recent migrations/);
    expect(src).toMatch(/RecentMigrationsGrid/);
  });
});
