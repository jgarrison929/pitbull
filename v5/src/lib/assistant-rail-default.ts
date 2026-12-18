/**
 * When set to `open`, the desktop assistant rail starts visible.
 * Used by verify-v5 skill smoke (ci.yml) so asks can target `assistant-rail`
 * without clicking `assistant-rail-toggle`. Demo and e2e leave this unset so
 * the rail stays closed until the nav control opens it.
 */
export const ASSISTANT_RAIL_DEFAULT_ENV = "V5_VERIFY_ASSISTANT_RAIL";

export function assistantRailDefaultOpen(
  env: NodeJS.Dict<string | undefined> = process.env,
): boolean {
  return env[ASSISTANT_RAIL_DEFAULT_ENV]?.trim() === "open";
}
