import { parseArgs } from "node:util";
import autocannon from "autocannon";
import { pickP95, type LatencyLike } from "./budget.js";

/**
 * The before-and-after bench of the message overrides (#20 D14, ADR D-012 E).
 *
 * D-012 E sets the target as "no change to p95 beyond the harness's run-to-run
 * noise", which only means something when the noise is measured in the same
 * sitting. So this drives two or more running servers in turn, round by round
 * (A, B, A, B, ...), and answers each target's p50/p95/p99 per path as the
 * median of its rounds. An A/A run, the same build on two ports, gives the
 * noise floor the A/B difference is read against.
 *
 *   tsx scripts/perf/messages-bench.ts \
 *     --target before=http://127.0.0.1:4710 --target after=http://127.0.0.1:4711 \
 *     --path /config/ --path /content/perf-article/no-such-entry --rounds 5
 *
 * The servers are started by hand from built artefacts (`node dist/server.js`,
 * `NODE_ENV=production`, `RATE_LIMIT_MAX=1000000`) against a perf-seeded
 * database, as the `performance-budget` skill says. Every request carries
 * `Accept-Language: fa`, so the error path resolves a Persian message.
 */

interface Sample {
  p50: number;
  p95: number;
  p99: number;
  rps: number;
  statuses: Record<string, number>;
}

function run(options: autocannon.Options): Promise<autocannon.Result> {
  return new Promise((resolve, reject) => {
    autocannon(options, (err, result) => (err ? reject(err) : resolve(result)));
  });
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

async function sample(url: string, duration: number, connections: number): Promise<Sample> {
  const result = await run({
    url,
    duration,
    connections,
    headers: { "accept-language": "fa" },
  });
  const statuses: Record<string, number> = {};
  for (const [code, stat] of Object.entries(result.statusCodeStats ?? {})) {
    statuses[code] = (stat as { count: number }).count;
  }
  return {
    p50: result.latency.p50,
    p95: pickP95(result.latency as unknown as LatencyLike),
    p99: result.latency.p99,
    rps: result.requests.average,
    statuses,
  };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      target: { type: "string", multiple: true },
      path: { type: "string", multiple: true },
      rounds: { type: "string", default: "5" },
      duration: { type: "string", default: "10" },
      warmup: { type: "string", default: "3" },
      connections: { type: "string", default: "10" },
    },
  });
  const targets = (values.target ?? []).map((spec) => {
    const at = spec.indexOf("=");
    return { name: spec.slice(0, at), base: spec.slice(at + 1) };
  });
  const paths = values.path ?? ["/config/"];
  const rounds = Number(values.rounds);
  const duration = Number(values.duration);
  const connections = Number(values.connections);
  if (targets.length === 0) throw new Error("name at least one --target name=url");

  for (const target of targets) {
    for (const path of paths) {
      await sample(`${target.base}${path}`, Number(values.warmup), connections);
    }
  }

  const samples = new Map<string, Sample[]>();
  for (let round = 0; round < rounds; round++) {
    // Alternate the order each round, so neither target always runs second.
    const order = round % 2 === 0 ? targets : [...targets].reverse();
    for (const target of order) {
      for (const path of paths) {
        const key = `${target.name} ${path}`;
        const one = await sample(`${target.base}${path}`, duration, connections);
        samples.set(key, [...(samples.get(key) ?? []), one]);
      }
    }
  }

  const report = [...samples.entries()].map(([key, list]) => ({
    key,
    p50: median(list.map((s) => s.p50)),
    p95: median(list.map((s) => s.p95)),
    p99: median(list.map((s) => s.p99)),
    rps: Math.round(median(list.map((s) => s.rps))),
    p95s: list.map((s) => s.p95),
    statuses: list[0]!.statuses,
  }));
  console.log(JSON.stringify(report, null, 2));
}

await main();
