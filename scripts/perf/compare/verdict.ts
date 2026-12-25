/**
 * The pure half of `npm run perf:compare`: from paired measurements of a base
 * and a head build, the ratio per endpoint, its spread, and a verdict.
 *
 * ## Why ratios of paired rounds
 *
 * A hosted runner, or a workstation with other work on it, gives numbers that
 * cannot be compared with a recorded p95. Two builds measured in alternation,
 * one server up at a time, are hit by the same noise within a round, so the
 * ratio head ÷ base of one round mostly cancels it. Each round gives one ratio
 * per endpoint; the spread over the rounds is what the noise left.
 *
 * ## The verdict
 *
 * - **red**: the endpoint's spread of p50 ratios lies wholly above the
 *   threshold. The spread is the rounds' ratios without the most extreme one
 *   at each end, once there are four rounds or more: one round in which the
 *   machine stalled for one build can reach 1.23 with nothing changed, or hide a
 *   real slowdown, and must not decide alone. So red means the second-smallest
 *   ratio is above the threshold. p95 is shown, not judged: on a shared
 *   machine its spread is several times wider.
 * - **inconclusive**: the control (`GET /health`, a read no change should
 *   move) is itself above the threshold over its whole spread. Then the
 *   environment moved between the halves of a round, or the whole server did,
 *   and no single endpoint can be blamed. The run is not red; the table says
 *   so. The median ratio over all endpoints is shown beside it, not divided
 *   out, because dividing would hide a slowdown that touched everything.
 * - **head-only**: the base answered 404 on every round, so the operation is
 *   new since the base and has no ratio.
 * - **base cannot run**: the base answered a 5xx, or nothing, where the head
 *   answered: it cannot run on the head's schema. That is a message, not a
 *   red comparison.
 * - **untrusted**: the head itself answered fewer than nine in ten requests
 *   with a success, so its latency describes an error path; or the base was
 *   refused (401, 403) in a round. The endpoint was not measured, so the check
 *   itself is broken: the run fails, and its headline names the endpoint.
 *
 * The headline names every problem the run has, a red beside a base that
 * cannot run included; it says nothing is slower only when there is none.
 */

export type Side = "base" | "head";

export interface Sample {
  side: Side;
  round: number;
  id: string;
  p50: number;
  /** The harness's p95: autocannon's p97.5, as `scripts/perf/budget.ts` takes it. */
  p95: number;
  /** Share of answers that were the expected success, 0..1. */
  ok: number;
  /** The status codes seen, with counts. */
  statuses: Record<string, number>;
}

export interface QueryCount {
  id: string;
  base: number | null;
  head: number | null;
}

export type Verdict = "ok" | "red" | "inconclusive" | "head-only" | "base-cannot-run" | "untrusted";

export interface Spread {
  median: number;
  min: number;
  max: number;
  /** The spread the verdict reads: without the most extreme round at each end, from four rounds. */
  low: number;
  high: number;
}

export interface Row {
  id: string;
  verdict: Verdict;
  baseP50: number | null;
  headP50: number;
  ratioP50: Spread | null;
  ratioP95: Spread | null;
  queries: QueryCount | null;
  note?: string;
}

export interface Comparison {
  threshold: number;
  rounds: number;
  control: { id: string; ratio: Spread | null; outsideBand: boolean };
  /** Per round, the median ratio over every compared endpoint; then its spread. */
  overall: Spread | null;
  rows: Row[];
  red: boolean;
  inconclusive: boolean;
  baseCannotRun: string[];
  /** Endpoints not measured: the head erred, or the base was refused. */
  untrusted: string[];
}

export const MIN_SUCCESS_SHARE = 0.9;

export function median(values: readonly number[]): number {
  if (values.length === 0) throw new Error("median of nothing");
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function spreadOf(values: readonly number[]): Spread {
  const sorted = [...values].sort((a, b) => a - b);
  const trim = sorted.length >= 4 ? 1 : 0;
  return {
    median: median(sorted),
    min: sorted[0]!,
    max: sorted[sorted.length - 1]!,
    low: sorted[trim]!,
    high: sorted[sorted.length - 1 - trim]!,
  };
}

/** A latency of 0 ms (an answer under the timer's grain) counts as 0.5 ms. */
const floor = (ms: number) => Math.max(ms, 0.5);

function successfulOnly(samples: readonly Sample[]): boolean {
  return samples.every((sample) => sample.ok >= MIN_SUCCESS_SHARE);
}

function answeredOnlyWith(samples: readonly Sample[], prefix: string): boolean {
  return samples.every((sample) =>
    Object.keys(sample.statuses).every((status) => status.startsWith(prefix)),
  );
}

/** A 401 or a 403 in any round: the session the run minted, not the build, answered. */
function refused(samples: readonly Sample[]): boolean {
  return samples.some((sample) =>
    Object.keys(sample.statuses).some((s) => s === "401" || s === "403"),
  );
}

/** The paired ratios head ÷ base, one per round both sides measured. */
function pairedRatios(
  base: readonly Sample[],
  head: readonly Sample[],
  pick: (sample: Sample) => number,
): number[] {
  const byRound = new Map(base.map((sample) => [sample.round, sample]));
  return head.flatMap((sample) => {
    const other = byRound.get(sample.round);
    return other ? [floor(pick(sample)) / floor(pick(other))] : [];
  });
}

export function compare(
  samples: readonly Sample[],
  options: { threshold: number; controlId: string; queries?: readonly QueryCount[] },
): Comparison {
  const ids = [...new Set(samples.map((sample) => sample.id))];
  const rounds = new Set(samples.map((sample) => sample.round)).size;
  const queries = new Map((options.queries ?? []).map((count) => [count.id, count]));
  const ratiosByRound = new Map<number, number[]>();
  const rows: Row[] = [];
  const baseCannotRun: string[] = [];

  for (const id of ids) {
    const base = samples.filter((sample) => sample.id === id && sample.side === "base");
    const head = samples.filter((sample) => sample.id === id && sample.side === "head");
    const headP50 = head.length ? median(head.map((sample) => sample.p50)) : 0;
    const shared = { id, headP50, queries: queries.get(id) ?? null };
    if (head.length === 0 || !successfulOnly(head)) {
      rows.push({
        ...shared,
        verdict: "untrusted",
        baseP50: null,
        ratioP50: null,
        ratioP95: null,
        note: "the head did not answer with a success, so its latency is an error path's",
      });
      continue;
    }
    if (base.length > 0 && answeredOnlyWith(base, "404")) {
      rows.push({
        ...shared,
        verdict: "head-only",
        baseP50: null,
        ratioP50: null,
        ratioP95: null,
        note: "new since the base: the base answers 404",
      });
      continue;
    }
    if (refused(base)) {
      rows.push({
        ...shared,
        verdict: "untrusted",
        baseP50: null,
        ratioP50: null,
        ratioP95: null,
        note: "the base was refused (401 or 403) in a round: a session that expired, not the schema",
      });
      continue;
    }
    if (base.length === 0 || !successfulOnly(base)) {
      baseCannotRun.push(id);
      rows.push({
        ...shared,
        verdict: "base-cannot-run",
        baseP50: null,
        ratioP50: null,
        ratioP95: null,
        note: "the base did not answer with a success on the head's schema",
      });
      continue;
    }
    const r50 = pairedRatios(base, head, (sample) => sample.p50);
    const r95 = pairedRatios(base, head, (sample) => sample.p95);
    const byRound = new Map(base.map((sample) => [sample.round, sample]));
    for (const sample of head) {
      const other = byRound.get(sample.round);
      if (!other) continue;
      const list = ratiosByRound.get(sample.round) ?? [];
      list.push(floor(sample.p50) / floor(other.p50));
      ratiosByRound.set(sample.round, list);
    }
    const ratioP50 = r50.length ? spreadOf(r50) : null;
    rows.push({
      ...shared,
      verdict: ratioP50 && ratioP50.low > options.threshold ? "red" : "ok",
      baseP50: median(base.map((sample) => sample.p50)),
      ratioP50,
      ratioP95: r95.length ? spreadOf(r95) : null,
    });
  }

  const controlRow = rows.find((row) => row.id === options.controlId);
  const controlRatio = controlRow?.ratioP50 ?? null;
  const outsideBand = controlRatio !== null && controlRatio.low > options.threshold;
  const perRound = [...ratiosByRound.values()].map((list) => median(list));
  const inconclusive = outsideBand;
  if (inconclusive) {
    for (const row of rows) if (row.verdict === "red") row.verdict = "inconclusive";
  }
  return {
    threshold: options.threshold,
    rounds,
    control: { id: options.controlId, ratio: controlRatio, outsideBand },
    overall: perRound.length ? spreadOf(perRound) : null,
    rows,
    red: rows.some((row) => row.verdict === "red"),
    inconclusive,
    baseCannotRun,
    untrusted: rows.filter((row) => row.verdict === "untrusted").map((row) => row.id),
  };
}

const fmt = (value: number) => value.toFixed(2);
const fmtSpread = (spread: Spread | null) =>
  spread ? `${fmt(spread.median)} [${fmt(spread.min)}–${fmt(spread.max)}]` : "—";
const fmtMs = (value: number | null) => (value === null ? "—" : `${Math.round(value)} ms`);
const fmtQueries = (count: QueryCount | null) =>
  !count || (count.base === null && count.head === null)
    ? "—"
    : `${count.base ?? "—"} → ${count.head ?? "—"}`;

const VERDICT_LABEL: Record<Verdict, string> = {
  ok: "ok",
  red: "🔴 slower",
  inconclusive: "inconclusive",
  "head-only": "new",
  "base-cannot-run": "base cannot run",
  untrusted: "untrusted",
};

export interface RunMeta {
  base: string;
  head: string;
  seconds: number;
  connections: number;
}

/** The job summary: a headline, the table, and how to read it. */
export function summaryMarkdown(result: Comparison, meta: RunMeta): string {
  // Every problem the run has is named, each in its own sentence; "nothing is
  // slower" is said only when there is none, so no row can hide another.
  const named = (verdict: Verdict) =>
    result.rows
      .filter((row) => row.verdict === verdict)
      .map((row) => `\`${row.id}\``)
      .join(", ");
  const problems = [
    ...(result.red ? [`🔴 Slower than ${meta.base}: ${named("red")}.`] : []),
    ...(result.untrusted.length
      ? [
          `❌ The check itself failed: ${named("untrusted")} not measured (the head erred, or a session was refused).`,
        ]
      : []),
    ...(result.baseCannotRun.length
      ? [
          `⚠️ The base (${meta.base}) cannot run on the head's schema for ${named("base-cannot-run")}; not compared.`,
        ]
      : []),
    ...(result.inconclusive
      ? [
          `⚠️ Inconclusive: the control ${result.control.id} moved too (${fmtSpread(result.control.ratio)}), so no endpoint is blamed.`,
        ]
      : []),
  ];
  const headline = problems.length
    ? problems.join(" ")
    : `✅ Nothing is slower than ${meta.base} beyond the threshold.`;
  const lines = [
    `## Performance: ${meta.head} against ${meta.base}`,
    "",
    headline,
    "",
    `${result.rounds} rounds, alternating which build goes first; ${meta.seconds} s per endpoint per build at ${meta.connections} connections. ` +
      `A ratio is head ÷ base within one round; shown as median [min–max] over the rounds. ` +
      `Red when the p50 ratios, less the most extreme round at each end, all lie above ${fmt(result.threshold)}. ` +
      `Control ${result.control.id}: ${fmtSpread(result.control.ratio)}; median over all endpoints: ${fmtSpread(result.overall)}.`,
    "",
    "| endpoint | base p50 | head p50 | ratio p50 | ratio p95 | queries base → head | verdict |",
    "| --- | ---: | ---: | --- | --- | --- | --- |",
    ...result.rows.map(
      (row) =>
        `| \`${row.id}\` | ${fmtMs(row.baseP50)} | ${fmtMs(row.headP50)} | ${fmtSpread(row.ratioP50)} | ${fmtSpread(row.ratioP95)} | ${fmtQueries(row.queries)} | ${VERDICT_LABEL[row.verdict]}${row.note ? ` (${row.note})` : ""} |`,
    ),
    "",
    "The absolute milliseconds are this runner's and are not comparable with the recorded ones in `docs/endpoints/perf/`. " +
      'The query counts are, as noise does not touch them. See `docs/performance-budget.md`, "The paired comparison on GitHub".',
    "",
  ];
  return lines.join("\n");
}

/**
 * 1 for a red run, and for one with an endpoint not measured (the check itself
 * is broken then); 0 otherwise: inconclusive and a base that cannot run are
 * messages.
 */
export function exitCodeOf(result: Comparison): number {
  return result.red || result.untrusted.length > 0 ? 1 : 0;
}
