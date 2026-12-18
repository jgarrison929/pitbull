import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("status migrations chrome links", () => {
  const src = readFileSync(
    fileURLToPath(new URL("./page.tsx", import.meta.url)),
    "utf8",
  );

  it("uses plain <a> back to /status (no next/link prefetch)", () => {
    expect(src).not.toMatch(/from ["']next\/link["']/);
    expect(src).not.toMatch(/<Link\b/);
    expect(src).toMatch(/href="\/status"/);
  });

  it("renders the full migrations table from deploy status", () => {
    expect(src).toMatch(/MigrationsTable/);
    expect(src).toMatch(/getDeployStatus/);
    expect(src).toMatch(/status-migrations/);
  });
});
