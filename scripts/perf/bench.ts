import { execSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import autocannon from "autocannon";
import { buildApp } from "../../src/app.js";
import { prisma } from "../../src/database/prisma.js";
import {
  buildBenchRecord,
  isTrustworthy,
  MIN_SUCCESS_RATE,
  successRateOf,
  type LatencyLike,
} from "./budget.js";
import { ensureAdmin, sessionCookie } from "./actors.js";

/**
 * Real latency benchmark for a single endpoint (M25 T25.5). Boots the app on an
 * ephemeral port, warms up, drives it with autocannon, and writes
 * docs/endpoints/perf/<id>.json (p50/p90/p95/p99 + rps + verdict). Measure
 * against a realistic dataset (`npm run perf:seed`) — vitest inject timings are
 * NOT latency. See the `performance-budget` skill.
 *
 *   npm run perf:bench -- --id "GET /health/ready" --method GET --path /health/ready --tier 0
 *   npm run perf:bench -- --id "GET /me" --method GET --path /me --cookie "access_token=…" --tier 2
 *   npm run perf:bench -- --id "GET /admin/settings" --path /admin/settings --tier 4 \
 *     --as-admin bench-admin@example.test
 *
 * `--note` is written into the record. A record is keyed by the endpoint, not
 * by the request, so when the path carries a query string, a cache bypass or a
 * non-default connection count, the note is the only place the matrix learns
 * which request the number describes (#11).
 */
function run(opts: autocannon.Options): Promise<autocannon.Result> {
  return new Promise((resolve, reject) => {
    autocannon(opts, (err, result) => (err ? reject(err) : resolve(result)));
  });
}

function shortCommit(): string {
  try {
    return execSync("git rev-parse --short HEAD").toString().trim();
  } catch {
    return "unknown";
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      id: { type: "string" },
      method: { type: "string", default: "GET" },
      path: { type: "string" },
      cookie: { type: "string" },
      body: { type: "string" },
      tier: { type: "string", default: "2" },
      connections: { type: "string", default: "10" },
      duration: { type: "string", default: "10" },
      "seed-profile": { type: "string", default: "default" },
      // Mint an access-token cookie for this user (find-or-create) so
      // cookie-gated endpoints like GET /auth/me can be benchmarked.
      "as-user": { type: "string" },
      // The same, for an admin: the account is given a system role so its
      // capabilities resolve (#762). Defaults to super_admin; pass another key
      // to measure the path a narrower role takes through authorisation.
      "as-admin": { type: "string" },
      "as-role": { type: "string", default: "super_admin" },
      note: { type: "string" },
    },
  });
  if (!values.id || !values.path) {
    throw new Error('Required: --id "<ID>" --path <path> (and usually --tier).');
  }

  // Every module, whatever this shell's QUARKINO_MODULES says (M70 T70.4 AC7):
  // an artifact described from a narrowed app would silently lose paths.
  const app = await buildApp({ modules: "all" });
  await app.ready();
  const address = (await app.listen({ port: 0, host: "127.0.0.1" })) as string;

  const headers: Record<string, string> = {};
  if (values.cookie) headers.cookie = values.cookie;
  if (values["as-user"]) {
    const user = await prisma.user.upsert({
      where: { email: values["as-user"] },
      update: {},
      create: { email: values["as-user"], role: "CUSTOMER", emailVerifiedAt: new Date() },
    });
    headers.cookie = await sessionCookie(app, user.id);
  }
  if (values["as-admin"]) {
    const adminId = await ensureAdmin(values["as-admin"], values["as-role"] ?? "super_admin");
    headers.cookie = await sessionCookie(app, adminId);
  }
  if (values.body) headers["content-type"] = "application/json";

  const base: autocannon.Options = {
    url: `${address}${values.path}`,
    method: values.method as autocannon.Request["method"],
    headers,
    body: values.body,
    connections: Number(values.connections),
  };

  // Warm up (discarded) so JIT/connection-pool effects don't skew the sample.
  await run({ ...base, duration: 2 });
  const result = await run({ ...base, duration: Number(values.duration) });

  const latency = result.latency as unknown as LatencyLike;
  const record = buildBenchRecord({
    id: values.id,
    tier: Number(values.tier),
    latency,
    rps: result.requests.mean,
    successRate: successRateOf(result),
    commit: shortCommit(),
    date: new Date().toISOString(),
    seedProfile: values["seed-profile"] ?? "default",
    ...(values.note ? { note: values.note } : {}),
  });

  // 🔴 The guard existed in budget.ts and nothing ever fed it, so `successRate`
  // was always undefined and `isTrustworthy` always true (#762). It matters most
  // for the feature that arrived with it: an admin session that fails to resolve
  // answers 403 in microseconds and reports a beautiful p95 for an endpoint
  // nobody reached. Refuse rather than write it.
  if (!isTrustworthy(record)) {
    const percent = ((record.successRate ?? 0) * 100).toFixed(1);
    throw new Error(
      `only ${percent}% of responses were 2xx (floor ${MIN_SUCCESS_RATE * 100}%) — this run measured ` +
        `the error path, not ${record.id}. Check the path's parameters resolve to real rows, and ` +
        `for an /admin endpoint that --as-admin minted a session the route accepts.`,
    );
  }

  const outDir = join(process.cwd(), "docs", "endpoints", "perf");
  await mkdir(outDir, { recursive: true });
  const safe = record.id.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "");
  await writeFile(join(outDir, `${safe}.json`), JSON.stringify(record, null, 2) + "\n", "utf8");

  console.log(
    `${record.id}: p95=${record.p95.toFixed(1)}ms (p50=${record.p50.toFixed(1)}, ` +
      `p99=${record.p99.toFixed(1)}, ${record.rps.toFixed(0)} rps) → ` +
      `${record.verdict}${record.great ? " (great)" : ""} vs good≤${record.target.good}ms`,
  );

  await Promise.race([app.close(), new Promise((r) => setTimeout(r, 2000))]);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
