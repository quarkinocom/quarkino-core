/**
 * Pure performance-budget logic (M25 T25.5): per-tier p95 targets, the
 * pass/warn/fail classifier, and the shape of a benchmark record. Kept free of
 * autocannon / app boot so it can be unit-tested. See the `performance-budget`
 * skill for the policy this encodes.
 */

export type PerfVerdict = "pass" | "warn" | "fail";

export interface PerfTarget {
  /** p95 ceiling to count as acceptable ("good"), in ms. */
  good: number;
  /** p95 at/under which the endpoint is "great", in ms. */
  great: number;
}

/**
 * p95 targets (ms) per tier band. Reads should be fast; writes and back-office
 * get headroom. Owner north-star: <100ms good, <50/<30ms great.
 */
export const TIER_TARGETS: Record<number, PerfTarget> = {
  0: { good: 30, great: 15 }, // infra
  1: { good: 50, great: 30 }, // public storefront reads
  2: { good: 80, great: 40 }, // authenticated account
  3: { good: 100, great: 50 }, // machine / webhooks
  4: { good: 100, great: 50 }, // back-office
};

export const GLOBAL_GOOD_MS = 100;

export function targetForTier(tier: number): PerfTarget {
  return TIER_TARGETS[tier] ?? { good: GLOBAL_GOOD_MS, great: 50 };
}

/** Classify a measured p95 against a tier's target. */
export function classify(p95Ms: number, tier: number): PerfVerdict {
  const t = targetForTier(tier);
  if (p95Ms <= t.good) return "pass";
  if (p95Ms <= t.good * 1.5) return "warn";
  return "fail";
}

/** True when the p95 clears the (stricter) "great" bar. */
export function isGreat(p95Ms: number, tier: number): boolean {
  return p95Ms <= targetForTier(tier).great;
}

/** The subset of an autocannon `latency` object we care about. */
export interface LatencyLike {
  mean?: number;
  p50?: number;
  p90?: number;
  p95?: number;
  p97_5?: number;
  p99?: number;
}

/**
 * autocannon reports fixed percentiles (p50/p90/p97_5/p99) but not p95. Use a
 * real p95 if present, else the next-strictest available point as a
 * conservative stand-in.
 */
export function pickP95(latency: LatencyLike): number {
  return latency.p95 ?? latency.p97_5 ?? latency.p90 ?? latency.mean ?? 0;
}

/**
 * The conditions a measurement was taken under (M30 T30.5). A latency without
 * its conditions is not a measurement — two numbers taken on different hardware,
 * different dataset sizes or with the rate limiter in different states cannot be
 * compared, and a record that omits them invites exactly that comparison.
 */
export interface BenchEnvironment {
  nodeEnv: string;
  nodeVersion: string;
  cpuModel: string;
  cpuCount: number;
  /**
   * The rate-limit ceiling the measured deployment was running with. A p95 taken
   * under the production ceiling of 100/minute is a measurement of the limiter,
   * so the number has to travel with the record.
   */
  rateLimitMax: number;
  /** Whether the built artifact was measured, rather than the sources via tsx. */
  builtArtifact: boolean;
  /** Row counts of the models that shape the query plans. */
  dataset?: Record<string, number>;
}

export interface BenchRecord {
  id: string;
  tier: number;
  p50: number;
  p90: number;
  p95: number;
  p99: number;
  mean: number;
  rps: number;
  /** Share of sampled responses that were 2xx. Below 1 means the run measured errors. */
  successRate?: number;
  target: PerfTarget;
  verdict: PerfVerdict;
  great: boolean;
  commit: string;
  date: string;
  seedProfile: string;
  environment?: BenchEnvironment;
  note?: string;
}

export interface BuildRecordArgs {
  id: string;
  tier: number;
  latency: LatencyLike;
  rps: number;
  successRate?: number;
  commit: string;
  date: string;
  seedProfile: string;
  environment?: BenchEnvironment;
  note?: string;
}

/** Assemble the JSON record written to docs/endpoints/perf/<id>.json. */
export function buildBenchRecord(args: BuildRecordArgs): BenchRecord {
  const p95 = pickP95(args.latency);
  return {
    id: args.id,
    tier: args.tier,
    p50: args.latency.p50 ?? 0,
    p90: args.latency.p90 ?? 0,
    p95,
    p99: args.latency.p99 ?? 0,
    mean: args.latency.mean ?? 0,
    rps: args.rps,
    successRate: args.successRate,
    target: targetForTier(args.tier),
    verdict: classify(p95, args.tier),
    great: isGreat(p95, args.tier),
    commit: args.commit,
    date: args.date,
    seedProfile: args.seedProfile,
    environment: args.environment,
    note: args.note,
  };
}

/**
 * A benchmark whose responses were mostly errors is measuring the error path.
 * The classic version of this is a parameterised URL filled with a placeholder
 * id: the endpoint 404s in microseconds and reports a wonderful p95.
 */
export const MIN_SUCCESS_RATE = 0.99;

export function isTrustworthy(record: Pick<BenchRecord, "successRate">): boolean {
  return record.successRate === undefined || record.successRate >= MIN_SUCCESS_RATE;
}

/** The shape of an autocannon result this module needs, without importing it. */
export interface RunCounts {
  requests?: { total?: number };
  non2xx?: number;
}

/**
 * The share of sampled responses that were 2xx.
 *
 * 🔴 `isTrustworthy` shipped with `MIN_SUCCESS_RATE` and nothing ever computed
 * the number it reads, so `successRate` was always `undefined` and the check
 * always passed. It sat that way until an admin bench arrived (#762) — the case
 * it is most needed for, because a session the route rejects answers 403 in
 * microseconds and reports a beautiful p95 for an endpoint nobody reached.
 *
 * A run that is entirely 401s still produces a latency distribution. That is the
 * trap; this is the number that springs it.
 */
export function successRateOf(result: RunCounts): number | undefined {
  const total = result.requests?.total ?? 0;
  if (total === 0) return undefined;
  return (total - (result.non2xx ?? 0)) / total;
}
