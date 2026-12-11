import {
  RECENT_MIGRATIONS_LIMIT,
  formatMigrationsCountLabel,
  recentAppliedMigrations,
  type AppliedMigrations,
} from "@/lib/applied-migrations";
import { Th, Td } from "@/components/app/page";

function isMigrationsList(
  migrations: AppliedMigrations,
): migrations is string[] {
  return Array.isArray(migrations);
}

/** Honest empty / error copy for applied migrations. */
export function MigrationsEmptyState({
  migrations,
}: {
  migrations: AppliedMigrations;
}) {
  if (migrations === null) {
    return (
      <p
        data-testid="migrations-empty"
        className="text-body text-muted-foreground"
      >
        Database not configured.
      </p>
    );
  }
  if (migrations === "unavailable") {
    return (
      <p
        data-testid="migrations-empty"
        className="text-body text-muted-foreground"
      >
        Migrations unavailable.
      </p>
    );
  }
  if (migrations.length === 0) {
    return (
      <p
        data-testid="migrations-empty"
        className="text-body text-muted-foreground"
      >
        No migrations applied.
      </p>
    );
  }
  return null;
}

/**
 * Glance grid of the newest applied migrations (default 6).
 * Full list lives on /status/migrations.
 */
export function RecentMigrationsGrid({
  migrations,
  limit = RECENT_MIGRATIONS_LIMIT,
}: {
  migrations: AppliedMigrations;
  limit?: number;
}) {
  const recent = recentAppliedMigrations(migrations, limit);
  if (!isMigrationsList(recent) || recent.length === 0) {
    return (
      <div className="min-w-0" data-testid="recent-migrations">
        <MigrationsEmptyState migrations={recent} />
        {isMigrationsList(migrations) && migrations.length > 0 ? (
          <p className="mt-1">
            <a
              href="/status/migrations"
              data-testid="view-all-migrations"
              className="tap-target inline-flex min-h-11 min-w-11 items-center underline hover:no-underline"
            >
              View all migrations
            </a>
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="min-w-0" data-testid="recent-migrations">
      <ul className="card-stack grid grid-cols-1 sm:grid-cols-2">
        {recent.map((tag) => (
          <li
            key={tag}
            data-testid="recent-migration"
            className="min-w-0 rounded-lg border bg-card px-4 py-3 font-mono text-body break-all"
          >
            {tag}
          </li>
        ))}
      </ul>
      <p className="mt-3 text-body text-muted-foreground">
        Showing {recent.length} of {formatMigrationsCountLabel(migrations)}.
      </p>
      <p className="mt-1">
        <a
          href="/status/migrations"
          data-testid="view-all-migrations"
          className="tap-target inline-flex min-h-11 min-w-11 items-center underline hover:no-underline"
        >
          View all migrations
        </a>
      </p>
    </div>
  );
}

/** Full applied-migrations table. Newest first. Phone wraps; no sideways scroll. */
export function MigrationsTable({
  migrations,
}: {
  migrations: AppliedMigrations;
}) {
  if (!isMigrationsList(migrations) || migrations.length === 0) {
    return (
      <div className="min-w-0" data-testid="migrations-table">
        <MigrationsEmptyState migrations={migrations} />
      </div>
    );
  }
  const tags = [...migrations].reverse();

  return (
    <div className="min-w-0 overflow-x-hidden" data-testid="migrations-table">
      <table className="w-full min-w-0 table-fixed text-body">
        <thead>
          <tr className="border-b">
            <Th className="w-12">#</Th>
            <Th>Tag</Th>
          </tr>
        </thead>
        <tbody>
          {tags.map((tag, i) => (
            <tr key={tag} className="border-b last:border-b-0">
              <Td className="align-top text-muted-foreground tabular-nums">
                {tags.length - i}
              </Td>
              <Td>
                <span
                  data-testid="migration-tag"
                  className="block min-w-0 font-mono break-all"
                >
                  {tag}
                </span>
              </Td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
