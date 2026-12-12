import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/health/route";
import { StatusDetails } from "@/app/status/page";
import {
  CI_GATE_CACHE_TTL_MS,
  CI_GATE_COLD_WAIT_MS,
  clearCiGateCache,
  formatCiGateLabel,
  rememberCiGate,
} from "@/lib/ci-gate";

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, connection: async () => undefined };
});

vi.mock("@/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db")>();
  return {
    ...actual,
    getDb: () => null,
    dbPing: () => null,
  };
});

const sha = "dddddddddddddddddddddddddddddddddddddddd";

function hangFetch(ms: number) {
  return vi.fn((_url: unknown, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`hung ${ms}ms`)), ms);
      const signal = init?.signal;
      if (!signal) return;
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    });
  });
}

beforeEach(() => {
  clearCiGateCache();
  vi.stubEnv("RAILWAY_GIT_COMMIT_SHA", sha);
  vi.stubEnv("GIT_COMMIT_SHA", sha);
  vi.stubEnv("CI_GATE_RESULT", "");
});

afterEach(() => {
  clearCiGateCache();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("/status and /health do not wait on a hung ci-gate", () => {
  it("serves a stale cache in under 300ms while the upstream hangs for 5s", async () => {
    rememberCiGate(sha, "pass", Date.now() - CI_GATE_CACHE_TTL_MS - 4_000);
    vi.stubGlobal("fetch", hangFetch(5_000));

    const started = performance.now();
    const [healthRes, statusHtml] = await Promise.all([
      GET(),
      StatusDetails().then((el) => renderToStaticMarkup(el)),
    ]);
    const elapsed = performance.now() - started;

    expect(elapsed).toBeLessThan(300);
    const body = await healthRes.json();
    expect(body.commit).toBe(sha);
    expect(body.ciGate).toBe("pass");
    expect(body.ciGateStale).toBe(true);
    expect(body.ciGateAgeMs).toBeGreaterThanOrEqual(CI_GATE_CACHE_TTL_MS);
    const label = formatCiGateLabel({
      result: body.ciGate,
      stale: body.ciGateStale,
      ageMs: body.ciGateAgeMs,
    });
    expect(label).toMatch(/^pass \(stale \d+s\)$/);
    expect(statusHtml).toContain(`data-testid="status-ci-gate"`);
    expect(statusHtml).toContain(label);
    expect(statusHtml).toContain(sha);
    expect(statusHtml).not.toContain("Checking");
  });

  it("a cold start renders unknown once the wait is capped, and does not sit on the 5s hang", async () => {
    vi.stubGlobal("fetch", hangFetch(5_000));
    const started = performance.now();
    const [healthRes, statusHtml] = await Promise.all([
      GET(),
      StatusDetails().then((el) => renderToStaticMarkup(el)),
    ]);
    const elapsed = performance.now() - started;

    expect(elapsed).toBeGreaterThanOrEqual(CI_GATE_COLD_WAIT_MS - 50);
    expect(elapsed).toBeLessThan(CI_GATE_COLD_WAIT_MS + 400);
    expect(elapsed).toBeLessThan(5_000);
    const body = await healthRes.json();
    expect(body.commit).toBe(sha);
    expect(body.ciGate).toBe("unknown");
    expect(body.ciGateStale).toBe(false);
    expect(body.ciGateAgeMs).toBeNull();
    expect(statusHtml).toContain('data-testid="status-ci-gate"');
    expect(statusHtml).toContain(">unknown<");
    expect(statusHtml).toContain(sha);
  });
});
