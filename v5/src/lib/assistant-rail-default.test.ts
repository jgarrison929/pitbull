import { describe, expect, it } from "vitest";
import {
  ASSISTANT_RAIL_DEFAULT_ENV,
  assistantRailDefaultOpen,
} from "./assistant-rail-default";

describe("assistantRailDefaultOpen", () => {
  it("is closed for demo and e2e (env unset)", () => {
    expect(assistantRailDefaultOpen({})).toBe(false);
    expect(assistantRailDefaultOpen({ [ASSISTANT_RAIL_DEFAULT_ENV]: "" })).toBe(
      false,
    );
    expect(
      assistantRailDefaultOpen({ [ASSISTANT_RAIL_DEFAULT_ENV]: "closed" }),
    ).toBe(false);
  });

  it("opens only for the verify skill smoke opt-in", () => {
    expect(
      assistantRailDefaultOpen({ [ASSISTANT_RAIL_DEFAULT_ENV]: "open" }),
    ).toBe(true);
    expect(
      assistantRailDefaultOpen({ [ASSISTANT_RAIL_DEFAULT_ENV]: " open " }),
    ).toBe(true);
  });
});
