// Production next start, local upstream that hangs for 5s, stale stored
// ci-gate row. /status every 0.5s across two error-TTL expiries (20s).
// Every curl time_total must stay under 300ms, and the body keeps the
// stale label. A refresh started during render holds the stream until the
// upstream aborts (~5s); this fails that shape.
import { execFile, spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import postgres from "postgres";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHA = "a".repeat(40);
const APP_PORT = 3215;
const HANG_MS = 5_000;
const ERROR_TTL_MS = 20_000;
const PACE_MS = 500;
const WINDOW_MS = ERROR_TTL_MS * 2 + HANG_MS + 8_000;
const BUDGET_S = 0.3;

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}

function curl(url, bodyPath) {
  return new Promise((resolve, reject) => {
    execFile(
      "curl",
      [
        "-sS",
        "--max-time",
        "20",
        "-o",
        bodyPath,
        "-w",
        "%{time_starttransfer} %{time_total}",
        url,
      ],
      { timeout: 25_000 },
      (err, stdout) => {
        if (err) reject(err);
        else resolve(stdout.trim());
      },
    );
  });
}

const hangCounts = { started: 0 };
const hang = createServer((_req, res) => {
  hangCounts.started += 1;
  const timer = setTimeout(() => {
    res.writeHead(503, { "content-type": "application/json" });
    res.end('{"message":"unavailable"}');
  }, HANG_MS);
  res.on("close", () => clearTimeout(timer));
});

await new Promise((resolve) => hang.listen(0, "127.0.0.1", resolve));
const hangPort = hang.address().port;
const origin = `http://127.0.0.1:${hangPort}`;

const sql = postgres(databaseUrl, { max: 1 });
await sql`
  insert into app_settings (key, value, updated_at)
  values (
    'ci_gate_latest',
    ${`${SHA} pass`},
    ${new Date(Date.now() - 10 * 60 * 1000)}
  )
  on conflict (key) do update
  set value = excluded.value, updated_at = excluded.updated_at
`;
await sql.end();

const bodyDir = await mkdtemp(path.join(tmpdir(), "status-detach-"));
const bodyPath = path.join(bodyDir, "status.html");
const env = { ...process.env };
delete env.CI_GATE_RESULT;
delete env.NODE_OPTIONS;
env.CI_GATE_API_ORIGIN = origin;
env.GIT_COMMIT_SHA = SHA;
env.RAILWAY_GIT_COMMIT_SHA = SHA;
env.PATH = process.env.PATH;

const child = spawn(path.join(root, "node_modules/.bin/next"), ["start", "-p", String(APP_PORT)], {
  cwd: root,
  env,
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
child.stdout.on("data", (chunk) => {
  log += chunk.toString();
});
child.stderr.on("data", (chunk) => {
  log += chunk.toString();
});

const stop = async () => {
  if (!child.killed) child.kill("SIGTERM");
  hang.close();
  await rm(bodyDir, { recursive: true, force: true });
};

try {
  const readyAt = Date.now();
  let ready = false;
  while (Date.now() - readyAt < 30_000) {
    if (child.exitCode != null) {
      throw new Error(`next start exited ${child.exitCode}\n${log}`);
    }
    try {
      await curl(`http://127.0.0.1:${APP_PORT}/status`, bodyPath);
      ready = true;
      break;
    } catch {
      await delay(200);
    }
  }
  if (!ready) throw new Error(`next start did not accept /status\n${log}`);

  const samples = [];
  const windowStart = Date.now();
  let n = 0;
  while (Date.now() - windowStart < WINDOW_MS) {
    n += 1;
    const started = Date.now();
    const timing = await curl(`http://127.0.0.1:${APP_PORT}/status`, bodyPath);
    const [startTransfer, total] = timing.split(/\s+/).map(Number);
    const body = await readFile(bodyPath, "utf8");
    const stale = body.includes("(stale");
    const at = (Date.now() - windowStart) / 1000;
    samples.push({ n, at, startTransfer, total, stale });
    if (total >= BUDGET_S || n === 1 || n % 20 === 0) {
      console.log(
        `${String(n).padStart(3, "0")} t=${at.toFixed(1)}s start=${startTransfer.toFixed(3)} total=${total.toFixed(3)} stale=${stale}`,
      );
    }
    const remain = PACE_MS - (Date.now() - started);
    if (remain > 0) await delay(remain);
  }

  const slow = samples.filter((s) => !(s.total < BUDGET_S));
  const unlabeled = samples.filter((s) => !s.stale);
  const max = Math.max(...samples.map((s) => s.total));
  console.log(
    `n=${samples.length} hang_hits=${hangCounts.started} max_time_total=${max.toFixed(3)} slow=${slow.length}`,
  );
  if (hangCounts.started < 3) {
    throw new Error(
      `expected at least 3 upstream hangs (start + two error-TTL expiries), saw ${hangCounts.started}`,
    );
  }
  if (unlabeled.length > 0) {
    throw new Error(
      `${unlabeled.length} /status responses were missing the stale label`,
    );
  }
  if (slow.length > 0) {
    const lines = slow
      .map((s) => `#${s.n} at ${s.at.toFixed(1)}s time_total=${s.total.toFixed(3)}`)
      .join("\n");
    throw new Error(`time_total was not under ${BUDGET_S}s:\n${lines}`);
  }
} finally {
  await stop();
}
