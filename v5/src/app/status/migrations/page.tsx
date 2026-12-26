import { Suspense } from "react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { PageHeader } from "@/components/app/page";
import { MigrationsTable } from "@/components/app/migrations-panel";
import { formatMigrationsLabel } from "@/lib/applied-migrations";
import { getDeployStatus } from "@/lib/deploy-status";

export const metadata: Metadata = { title: "Migrations · Status · Pitbull" };

export default function StatusMigrationsPage() {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-6 px-6 py-16">
      <div>
        <a
          href="/status"
          className="tap-target inline-flex min-h-11 min-w-11 items-center text-body text-muted-foreground underline hover:no-underline"
        >
          ← Status
        </a>
        <div className="mt-2">
          <PageHeader
            title="Migrations"
            purpose="Every applied migration on this deploy."
          />
        </div>
      </div>
      <Suspense
        fallback={
          <p className="text-body text-muted-foreground">Checking…</p>
        }
      >
        <MigrationsDetails />
      </Suspense>
    </main>
  );
}

async function MigrationsDetails() {
  await connection();
  const deploy = await getDeployStatus();
  const migrationsLabel = formatMigrationsLabel(deploy.migrations);

  return (
    <>
      <MigrationsTable migrations={deploy.migrations} />
      {/* Full apply-order label for the same contract as /status. */}
      <dl className="sr-only">
        <div>
          <dt>Migrations</dt>
          <dd data-testid="status-migrations">{migrationsLabel}</dd>
        </div>
      </dl>
    </>
  );
}
