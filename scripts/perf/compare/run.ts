import "dotenv/config";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import autocannon from "autocannon";
import { Redis } from "ioredis";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../../src/generated/prisma/client.js";
import { buildApp } from "../../../src/app.js";
import { ensureAdmin, findMember, PERF_ADMIN_EMAIL, sessionCookie } from "../actors.js";
import { answeredShare, urlFor, type BenchEntry } from "../manifest.js";
import { resolveValues } from "../resolve.js";
import {
  compare,
  exitCodeOf,
  summaryMarkdown,
  type QueryCount,
  type Sample,
  type Side,
} from "./verdict.js";

/**
 * `npm run perf:compare`: is the head slower than the base?
 *
 *   npm run perf:compare -- --base-dir ../base --head-dir . --rounds 6
 *
 * Both directories hold a BUILT checkout (`dist/server.js`). Both servers run
 * against the one database `DATABASE_URL` names, migrated and seeded by the
 * HEAD (`npm run prisma:seed`, then `npm run perf:seed -- --products 2000
 * --orders 6000 --member --back-office`), so the base meets the head's schema;
 * a base that cannot read it is reported, not compared.
 *
 * One server is up at a time. Each round measures every endpoint on both,
 * alternating which goes first, so a slow stretch of the machine falls on
 * both halves of a round alike. The verdict is `verdict.ts`'s. Nothing is
 * recorded in `docs/endpoints/perf/`: these milliseconds are this machine's.
 *
 * Query counts per request come from `pg_stat_statements` when the database
 * has it (the workflow starts Postgres with it); otherwise they are shown as
 * not measured.
 *
 * Writes `<out>/summary.md` and `<out>/raw.json`; exits 1 on a red run.
 */

interface ListedEndpoint {
  id: string;
  nonEmpty?: string;
}

interface Target {
  id: string;
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  expect?: readonly number[];
  connections: number;
  nonEmpty?: string;
}

const run = (options: autocannon.Options): Promise<autocannon.Result> =>
  new Promise((ok, fail) => autocannon(options, (err, result) => (err ? fail(err) : ok(result))));

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

function startServer(dir: string, port: number, log: string[]): ChildProcess {
  const child = spawn(process.execPath, ["dist/server.js"], {
    cwd: dir,
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: "production",
      PERF_TARGET: "dist",
      RATE_LIMIT_MAX: "1000000",
      LOG_LEVEL: "warn",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const keep = (chunk: Buffer) => {
    log.push(chunk.toString());
    if (log.length > 200) log.shift();
  };
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);
  return child;
}

async function waitHealthy(base: string, child: ChildProcess, seconds = 90): Promise<boolean> {
  for (let i = 0; i < seconds; i += 1) {
    if (child.exitCode !== null) return false;
    try {
      const response = await fetch(`${base}/health`);
      if (response.ok) return true;
    } catch {
      // not listening yet
    }
    await sleep(1000);
  }
  return false;
}

async function stopServer(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  for (let i = 0; i < 100 && child.exitCode === null; i += 1) await sleep(100);
  if (child.exitCode === null) child.kill("SIGKILL");
}

async function flushRedis(): Promise<void> {
  const url = process.env.REDIS_URL;
  if (!url) return;
  const redis = new Redis(url, { maxRetriesPerRequest: 1, lazyConnect: true });
  try {
    await redis.connect();
    await redis.flushdb();
  } finally {
    redis.disconnect();
  }
}

async function request(base: string, target: Target): Promise<{ status: number; body: string }> {
  const response = await fetch(base + target.url, {
    method: target.method,
    headers: target.headers,
    ...(target.body !== undefined ? { body: target.body } : {}),
  });
  return { status: response.status, body: await response.text() };
}

async function hasStatements(prisma: PrismaClient): Promise<boolean> {
  const rows = await prisma.$queryRawUnsafe<unknown[]>(
    "SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements'",
  );
  return rows.length > 0;
}

/** The fewest statements one request sent, over three tries: a timer of the server's adds, never removes. */
async function countQueries(prisma: PrismaClient, base: string, target: Target): Promise<number> {
  let fewest = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 3; i += 1) {
    await prisma.$queryRawUnsafe("SELECT pg_stat_statements_reset()");
    await request(base, target);
    await sleep(150);
    const [row] = await prisma.$queryRawUnsafe<{ calls: bigint | null }[]>(
      `SELECT sum(calls) AS calls FROM pg_stat_statements
        WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
          AND query NOT ILIKE '%pg_stat_statements%'`,
    );
    fewest = Math.min(fewest, Number(row?.calls ?? 0));
  }
  return fewest;
}

function nonEmptyProblem(target: Target, body: string): string | null {
  if (!target.nonEmpty) return null;
  try {
    // A dotted path: `cart.lines` is the array inside the answer's `cart`.
    const value = target.nonEmpty
      .split(".")
      .reduce<unknown>(
        (node, key) =>
          node && typeof node === "object" ? (node as Record<string, unknown>)[key] : undefined,
        JSON.parse(body),
      );
    return Array.isArray(value) && value.length > 0
      ? null
      : `${target.id} answers an empty "${target.nonEmpty}": the seed gives it nothing, so its latency would be the path that builds nothing`;
  } catch {
    return `${target.id} did not answer JSON`;
  }
}

async function main(): Promise<void> {
  const { values: flags } = parseArgs({
    options: {
      "base-dir": { type: "string" },
      "head-dir": { type: "string", default: "." },
      "base-label": { type: "string" },
      "head-label": { type: "string" },
      endpoints: { type: "string", default: "scripts/perf/compare/endpoints.json" },
      rounds: { type: "string", default: "6" },
      seconds: { type: "string", default: "5" },
      warmup: { type: "string", default: "2" },
      threshold: { type: "string", default: "1.10" },
      out: { type: "string", default: "perf-compare" },
      port: { type: "string", default: "4710" },
    },
  });
  if (!flags["base-dir"]) throw new Error("--base-dir is required: a built checkout of the base.");
  const dirs: Record<Side, string> = {
    base: resolve(flags["base-dir"]),
    head: resolve(flags["head-dir"]!),
  };
  const labels: Record<Side, string> = {
    base: flags["base-label"] ?? dirs.base,
    head: flags["head-label"] ?? dirs.head,
  };
  const rounds = Number(flags.rounds);
  const seconds = Number(flags.seconds);
  const warmup = Number(flags.warmup);
  const threshold = Number(flags.threshold);
  const port = Number(flags.port);
  const origin = `http://127.0.0.1:${port}`;
  const out = resolve(flags.out!);
  await mkdir(out, { recursive: true });

  const listed = JSON.parse(await readFile(flags.endpoints!, "utf8")) as {
    control: string;
    endpoints: ListedEndpoint[];
  };
  const manifest = new Map(
    (
      JSON.parse(
        await readFile(join(dirs.head, "docs/endpoints/bench-manifest.json"), "utf8"),
      ) as BenchEntry[]
    ).map((entry) => [entry.id, entry]),
  );

  // Ids, sessions and URLs once, through the head's own code, before any
  // server is measured; the in-process app is closed again at once.
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  // A run outlasts the default access token (15 minutes): the sessions minted
  // here must still be good in its last round, or the admin reads measure a 401.
  // Only this process's issuing reads it; the servers check the token's own expiry.
  process.env.ACCESS_TOKEN_TTL = "6h";
  const app = await buildApp({ modules: "all" });
  await app.ready();
  const entries = listed.endpoints.map((item) => {
    const entry = manifest.get(item.id);
    if (!entry) throw new Error(`${item.id} is not in the bench manifest.`);
    if (entry.notBenchable) throw new Error(`${item.id} is not benchable: ${entry.notBenchable}`);
    return { entry, nonEmpty: item.nonEmpty };
  });
  const adminId = entries.some(({ entry }) => entry.actor === "admin")
    ? await ensureAdmin(PERF_ADMIN_EMAIL)
    : undefined;
  const memberId = entries.some(({ entry }) => entry.actor === "user")
    ? await findMember()
    : undefined;
  const targets: Target[] = [];
  for (const { entry, nonEmpty } of entries) {
    const actorId =
      entry.actor === "admin" ? adminId : entry.actor === "user" ? memberId : undefined;
    const cookies = [
      ...(actorId ? [await sessionCookie(app, actorId)] : []),
      ...(entry.cookie ? [entry.cookie] : []),
    ];
    targets.push({
      id: entry.id,
      url: urlFor(entry, await resolveValues(prisma, entry, actorId)),
      method: entry.method,
      headers: {
        ...(entry.headers ?? {}),
        ...(cookies.length ? { cookie: cookies.join("; ") } : {}),
        ...(entry.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(entry.body !== undefined ? { body: JSON.stringify(entry.body) } : {}),
      ...(entry.expect ? { expect: entry.expect } : {}),
      connections: entry.connections ?? 10,
      ...(nonEmpty ? { nonEmpty } : {}),
    });
  }
  await Promise.race([app.close(), sleep(2000)]);
  const statements = await hasStatements(prisma);

  const samples: Sample[] = [];
  const queries = new Map<string, QueryCount>(
    targets.map((target) => [target.id, { id: target.id, base: null, head: null }]),
  );
  const log: Record<Side, string[]> = { base: [], head: [] };

  async function withServer<T>(side: Side, work: () => Promise<T>): Promise<T | "no-start"> {
    await flushRedis();
    const child = startServer(dirs[side], port, log[side]);
    try {
      if (!(await waitHealthy(origin, child))) return "no-start";
      return await work();
    } finally {
      await stopServer(child);
    }
  }

  // The probe: one answer from each server for each endpoint, the query
  // counts, and the head's non-empty answers.
  const problems: string[] = [];
  for (const side of ["head", "base"] as const) {
    const started = await withServer(side, async () => {
      for (const target of targets) {
        const { status, body } = await request(origin, target);
        if (side === "head") {
          const problem =
            status >= 200 && status < 300
              ? nonEmptyProblem(target, body)
              : `${target.id} answered ${status} on the head`;
          if (problem) problems.push(problem);
        }
        if (statements && status >= 200 && status < 300) {
          queries.get(target.id)![side] = await countQueries(prisma, origin, target);
        }
      }
      return true;
    });
    if (started === "no-start") {
      const tail = log[side].join("").split("\n").slice(-20).join("\n");
      if (side === "head") throw new Error(`The head's server did not start:\n${tail}`);
      const message =
        `⚠️ The base (${labels.base}) did not start against the head's database, so nothing ` +
        `is compared. Most often its code cannot read the head's schema. Its last lines:\n\n` +
        "```\n" +
        tail +
        "\n```\n";
      await writeFile(
        join(out, "summary.md"),
        `## Performance: ${labels.head} against ${labels.base}\n\n${message}`,
      );
      await writeFile(
        join(out, "raw.json"),
        JSON.stringify({ labels, baseDidNotStart: true }, null, 2),
      );
      console.log(message);
      await prisma.$disconnect();
      return;
    }
  }
  if (problems.length) {
    await prisma.$disconnect();
    throw new Error(`The head cannot be measured as listed:\n  ${problems.join("\n  ")}`);
  }

  for (let round = 1; round <= rounds; round += 1) {
    const order: Side[] = round % 2 === 1 ? ["base", "head"] : ["head", "base"];
    for (const side of order) {
      const done = await withServer(side, async () => {
        for (const target of targets) {
          const options: autocannon.Options = {
            url: origin + target.url,
            method: target.method as autocannon.Request["method"],
            connections: target.connections,
            headers: target.headers,
            ...(target.body !== undefined ? { body: target.body } : {}),
          };
          await run({ ...options, duration: warmup });
          const result = await run({ ...options, duration: seconds });
          const stats = result.statusCodeStats as unknown as Record<string, { count: number }>;
          samples.push({
            side,
            round,
            id: target.id,
            p50: result.latency.p50,
            p95: result.latency.p97_5,
            ok: answeredShare(stats, result.errors ?? 0, target.expect),
            statuses: Object.fromEntries(
              Object.entries(stats).map(([status, { count }]) => [status, count]),
            ),
          });
        }
        return true;
      });
      if (done === "no-start")
        throw new Error(`The ${side} server stopped starting in round ${round}.`);
      console.log(`round ${round}/${rounds}: ${side} measured`);
    }
  }
  await prisma.$disconnect();

  const result = compare(samples, {
    threshold,
    controlId: listed.control,
    queries: [...queries.values()],
  });
  const summary = summaryMarkdown(result, {
    base: labels.base,
    head: labels.head,
    seconds,
    connections: 10,
  });
  await writeFile(join(out, "summary.md"), summary);
  await writeFile(
    join(out, "raw.json"),
    JSON.stringify(
      {
        labels,
        rounds,
        seconds,
        warmup,
        threshold,
        samples,
        queries: [...queries.values()],
        result,
      },
      null,
      2,
    ),
  );
  console.log(summary);
  process.exitCode = exitCodeOf(result);
}

main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(2);
  });
