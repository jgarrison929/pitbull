import "server-only";
import { eq, sql, type AnyColumn, type SQL } from "drizzle-orm";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Match a job by id or by number without a prior lookup.
 * A number is not cast to uuid (that throws); it filters through jobs.number.
 */
export function jobRefPredicate(
  column: AnyColumn,
  companyId: string,
  jobRef: string,
): SQL {
  if (UUID_RE.test(jobRef)) return eq(column, jobRef);
  return sql`${column} in (select id from jobs where company_id = ${companyId} and number = ${jobRef})`;
}
