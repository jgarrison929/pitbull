import "server-only";
import { requireDb } from "@/db";

/** Quote a value for a simple-protocol query (one round trip, no bind). */
export function dollarQuote(value: string): string {
  let tag = "q";
  while (value.includes(`$${tag}$`)) tag += "x";
  return `$${tag}$${value}$${tag}$`;
}

/**
 * Simple protocol: one Query message, one round trip. Parameterized unnamed
 * statements are Parse/Describe then Bind/Execute, and those two legs do not
 * pipeline on a single connection.
 */
export async function simpleQuery(
  query: string,
): Promise<Record<string, unknown>[]> {
  const client = (
    requireDb() as unknown as {
      session: {
        client: {
          unsafe: (
            query: string,
            params: unknown[],
            options: { simple: boolean },
          ) => Promise<Record<string, unknown>[]>;
        };
      };
    }
  ).session.client;
  return client.unsafe(query, [], { simple: true });
}

export function jsonField<T>(value: unknown): T {
  return (typeof value === "string" ? JSON.parse(value) : value) as T;
}

export function asNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return Number(value ?? 0);
}
