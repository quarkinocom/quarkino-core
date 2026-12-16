import "dotenv/config";
import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cpus } from "node:os";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import autocannon from "autocannon";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../src/generated/prisma/client.js";
import {
  buildBenchRecord,
  isTrustworthy,
  type BenchEnvironment,
  type LatencyLike,
} from "./budget.js";
// One definition of the record file name, shared with the inventory generator so
// a record written here is the one the matrix reads.
import { perfFileNameFor } from "../endpoint-inventory/lib.js";
import {
  answeredShare,
  batchExitCode,
  formatBatch,
  lookupPlan,
  readPath,
  urlFor,
  validateManifest,
  withoutRecords,
  type BatchOutcome,
  type BenchEntry,
} from "./manifest.js";
import { buildApp } from "../../src/app.js";
import { ensureAdmin, findMember, PERF_ADMIN_EMAIL, sessionCookie } from "./actors.js";

/**
 * Benchmark many endpoints in one run (M30 T30.5).
 *
 *   npm run perf:bench:all -- --area catalog
 *   npm run perf:bench:all -- --tier 1 --only-missing
 *
 * Three things separate this from the single-endpoint harness it replaces.
 *
 * It resolves REAL ids before benchmarking a parameterised path. A URL filled
 * with a placeholder 404s in microseconds and reports a wonderful p95 — the
 * easiest way to produce a number that is both beautiful and meaningless. The
 * runner refuses to trust a result whose sampled responses were mostly non-2xx.
 *
 * It measures the BUILT artifact under NODE_ENV=production, because a p95 taken
 * through tsx measures the loader as much as the endpoint.
 *
 * It records the conditions — hardware, dataset size, the rate-limit ceiling the
 * target was running with — into every record, so two numbers are only ever
 * compared when they are comparable.
 *
 * Runs are serial on purpose. Concurrent benchmarks measure each other.
 */
const REPO = process.cwd();
const MANIFEST = join(REPO, "docs", "endpoints", "bench-manifest.json");
const PERF_DIR = join(REPO, "docs", "endpoints", "perf");

function run(options: autocannon.Options): Promise<autocannon.Result> {
  return new Promise((resolve, reject) => {
    autocannon(options, (err, result) => (err ? reject(err) : resolve(result)));
  });
}

function shortCommit(): string {
  try {
    return execSync("git rev-parse --short HEAD").toString().trim();
  } catch {
    return "unknown";
  }
}

/**
 * The real values an entry's path parameters take: one row per model, chosen
 * by the entry's `lookup` (#1134). Resolved per entry, because a member's
 * order is found through the member, and an unroutable draft is never a slug.
 */
async function resolveValues(
  prisma: PrismaClient,
  entry: BenchEntry,
  actorId: string | undefined,
): Promise<Record<string, string>> {
  const values: Record<string, string> = {};
  for (const plan of lookupPlan(entry, actorId)) {
    const delegate = (
      prisma as unknown as Record<string, { findFirst(a: unknown): Promise<unknown> }>
    )[plan.model];
    if (!delegate) {
      throw new Error(`${entry.id} resolves against "${plan.model}", which is not a model.`);
    }
    const row = await delegate.findFirst({
      select: plan.select,
      ...(plan.where ? { where: plan.where } : {}),
      ...(plan.orderBy ? { orderBy: plan.orderBy } : {}),
    });
    for (const [name, path] of Object.entries(plan.parameters)) {
      const value = readPath(row, path);
      if (value === undefined || value === null) {
        throw new Error(
          `${entry.id}: no ${plan.model} row to take "${name}" from` +
            (plan.where ? ` under ${JSON.stringify(plan.where)}` : "") +
            ". Seed it first: npm run perf:seed -- --member",
        );
      }
      values[name] = String(value);
    }
  }
  return values;
}

/** The row count a list is measured over, for its record's note. */
async function volumeOf(prisma: PrismaClient, model: string): Promise<number> {
  const delegate = (prisma as unknown as Record<string, { count(): Promise<number> }>)[model];
  if (!delegate) throw new Error(`volume names "${model}", which is not a model.`);
  return delegate.count();
}

async function datasetShape(prisma: PrismaClient): Promise<Record<string, number>> {
  const [user, entry, order] = await Promise.all([
    prisma.user.count(),
    prisma.entry.count(),
    prisma.order.count(),
  ]);
  return { user, entry, order };
}

async function main(): Promise<void> {
  const { values: flags } = parseArgs({
    options: {
      area: { type: "string" },
      tier: { type: "string" },
      "only-missing": { type: "boolean", default: false },
      "seed-profile": { type: "string", default: "large" },
      base: { type: "string", default: "http://127.0.0.1:4000" },
    },
  });

  const manifest = JSON.parse(await readFile(MANIFEST, "utf8")) as BenchEntry[];
  const problems = validateManifest(manifest);
  if (problems.length) {
    console.error(
      `The bench manifest would produce misleading results:\n` +
        problems.map((p) => `  ${p.id}: ${p.problem}`).join("\n"),
    );
    process.exit(1);
  }

  let entries = manifest;
  if (flags.area) entries = entries.filter((e) => e.id.includes(flags.area as string));
  if (flags.tier) entries = entries.filter((e) => e.tier === Number(flags.tier));
  // Parsed and ignored until #1134: a re-run after one failure measured the
  // whole batch again.
  if (flags["only-missing"]) {
    entries = withoutRecords(entries, (id) =>
      existsSync(join(PERF_DIR, `${perfFileNameFor(id)}.json`)),
    );
  }

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });

  const environment: BenchEnvironment = {
    nodeEnv: process.env.NODE_ENV ?? "development",
    nodeVersion: process.version,
    cpuModel: cpus()[0]?.model ?? "unknown",
    cpuCount: cpus().length,
    rateLimitMax: Number(process.env.RATE_LIMIT_MAX ?? 100),
    // The server under test is started separately (see `npm run perf:serve`), so
    // this records what the operator told us they started.
    builtArtifact: process.env.PERF_TARGET === "dist",
    dataset: await datasetShape(prisma),
  };

  if (environment.nodeEnv !== "production" || !environment.builtArtifact) {
    console.warn(
      "⚠ Measuring a non-production target. Start the server with `npm run perf:serve` " +
        "for numbers worth recording; this run is exploratory.",
    );
  }

  // `--seed-profile` is a label the operator passes; the row counts are measured.
  // When they disagree the measurement wins, because a record claiming "large"
  // over an empty database is precisely the misleading number this task exists
  // to stop producing.
  const rows = Object.values(environment.dataset ?? {}).reduce((a, b) => a + b, 0);
  const seedProfile = rows === 0 ? "empty" : (flags["seed-profile"] ?? "unknown");
  if (rows === 0) {
    console.warn(
      "⚠ The target database is empty, so these numbers say nothing about behaviour at " +
        "scale. Generate data first: npm run dummy -- --profile large",
    );
  }

  // Booted in-process, never listened on, for one thing: a session minted by
  // the app's own `issueTokenPair`, so it carries a `sid` the server under test
  // checks. Both processes read the same DATABASE_URL and JWT_SECRET.
  // Every module, whatever this shell's QUARKINO_MODULES says (M70 T70.4 AC7):
  // an artifact described from a narrowed app would silently lose paths.
  const app = await buildApp({ modules: "all" });
  await app.ready();
  const needsAdmin = entries.some((e) => !e.notBenchable && e.actor === "admin");
  const needsMember = entries.some((e) => !e.notBenchable && e.actor === "user");
  const adminId = needsAdmin ? await ensureAdmin(PERF_ADMIN_EMAIL) : undefined;
  const memberId = needsMember ? await findMember() : undefined;

  const outcomes: BatchOutcome[] = [];
  const commit = shortCommit();

  await mkdir(PERF_DIR, { recursive: true });

  for (const entry of entries) {
    if (entry.notBenchable) {
      outcomes.push({ id: entry.id, skipped: entry.notBenchable });
      continue;
    }

    const actorId =
      entry.actor === "admin" ? adminId : entry.actor === "user" ? memberId : undefined;
    let url: string;
    try {
      url = `${flags.base}${urlFor(entry, await resolveValues(prisma, entry, actorId))}`;
    } catch (error) {
      outcomes.push({ id: entry.id, unresolved: (error as Error).message });
      process.stdout.write(`✖ ${entry.id} — ${(error as Error).message}\n`);
      continue;
    }

    const cookies = [
      ...(actorId ? [await sessionCookie(app, actorId)] : []),
      ...(entry.cookie ? [entry.cookie] : []),
    ];
    const headers: Record<string, string> = {
      ...(entry.headers ?? {}),
      ...(cookies.length ? { cookie: cookies.join("; ") } : {}),
      ...(entry.body !== undefined ? { "content-type": "application/json" } : {}),
    };
    const connections = entry.connections ?? 10;
    const options: autocannon.Options = {
      url,
      method: entry.method as autocannon.Request["method"],
      connections,
      headers,
      ...(entry.body !== undefined ? { body: JSON.stringify(entry.body) } : {}),
    };

    // A metered entry is measured by count and not warmed up: the warm-up would
    // spend the operator's budget before anything is recorded.
    if (entry.requests === undefined) await run({ ...options, duration: 2 }); // warm-up, discarded
    const result = await run(
      entry.requests === undefined
        ? { ...options, duration: entry.durationSeconds ?? 10 }
        : { ...options, amount: entry.requests },
    );

    const rate = answeredShare(
      result.statusCodeStats as unknown as Record<string, { count: number }>,
      result.errors ?? 0,
      entry.expect,
    );
    const rows = entry.volume ? await volumeOf(prisma, entry.volume) : undefined;
    const note = [
      entry.note,
      rows !== undefined ? `over ${rows} ${entry.volume} rows` : undefined,
      entry.query ? `?${entry.query}` : undefined,
      `${connections} connections`,
      entry.requests !== undefined ? `${entry.requests} requests, no warm-up` : undefined,
      entry.actor && entry.actor !== "guest" ? `as ${entry.actor}` : undefined,
    ]
      .filter(Boolean)
      .join("; ");
    const record = buildBenchRecord({
      id: entry.id,
      tier: entry.tier,
      latency: result.latency as unknown as LatencyLike,
      rps: result.requests.mean,
      successRate: rate,
      commit,
      date: new Date().toISOString(),
      seedProfile,
      environment,
      note,
    });

    const trusted = isTrustworthy(record);
    // An untrusted run is reported and NOT written: a committed record that
    // measured a 401 reads, in the inventory, exactly like one that did not.
    if (trusted) {
      await writeFile(
        join(PERF_DIR, `${perfFileNameFor(entry.id)}.json`),
        `${JSON.stringify(record, null, 2)}\n`,
        "utf8",
      );
    }

    outcomes.push({ id: entry.id, verdict: record.verdict, untrustworthy: !trusted });
    const statuses = Object.entries(
      result.statusCodeStats as unknown as Record<string, { count: number }>,
    )
      .map(([status, { count }]) => `${status}×${count}`)
      .join(" ");
    process.stdout.write(
      `${!trusted || record.verdict === "fail" ? "✖" : record.verdict === "warn" ? "⚠" : "✔"} ` +
        `${entry.id} p95=${record.p95}ms (${Math.round(rate * 100)}% answered; ${statuses})\n`,
    );
  }

  await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 2000))]);
  await prisma.$disconnect();

  console.log(`\n${formatBatch(outcomes)}\n`);
  const code = batchExitCode(outcomes);
  console.log(
    code === 0
      ? "All measured endpoints are within budget."
      : "Some endpoints missed their budget or produced untrustworthy results.",
  );
  process.exit(code);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
