import { targetForTier, type PerfVerdict } from "./budget.js";

/**
 * What to benchmark, and how (M30 T30.5).
 *
 * Benchmarking 404 endpoints one manual invocation at a time was never going to
 * happen, so the runner works from a declarative manifest instead. The manifest
 * is generated from the endpoint inventory and hand-completed per bundle: the
 * inventory knows the method, path and tier; only the actor, the body and how to
 * resolve a real id need a human.
 *
 * Everything here is pure so the decisions — which entries are skipped, whether
 * a result may be trusted, what the batch's exit code should be — can be tested
 * without autocannon or a database.
 */

export type BenchActor = "guest" | "user" | "admin";

export interface BenchEntry {
  /** `GET /auth/me`, matching the inventory and the perf record file name. */
  id: string;
  method: string;
  /** Path template, `{param}` placeholders intact. */
  path: string;
  tier: number;
  actor?: BenchActor;
  /** JSON body for write endpoints. */
  body?: unknown;
  /**
   * How to fill each path parameter with something real. `{ slug: "entry.slug" }`
   * means "take the `slug` column of any entry". Benchmarking a URL that 404s
   * measures the error path, which is the single easiest way to produce a
   * beautiful and meaningless number.
   */
  resolve?: Record<string, string>;
  /**
   * Why this endpoint cannot be load-benchmarked. Present means skipped — and
   * skipped WITH a reason, which is the difference between a known gap and a
   * silent one.
   */
  notBenchable?: string;
  /** Requests in flight; lower for writes so a run does not stampede the database. */
  connections?: number;
  durationSeconds?: number;
  /**
   * A fixed number of requests instead of a duration, for an endpoint metered
   * per operator: an export allows thirty an hour, so a ten-second run measures
   * the limiter after the thirtieth. Implies no warm-up, which would spend the
   * budget before anything is measured.
   */
  requests?: number;
  /**
   * Appended to the filled path, without the `?`: `pageSize=50&sort=-createdAt`.
   * It may name `{placeholders}` too, filled like the path's.
   */
  query?: string;
  /** Path or query placeholders with a fixed value rather than a row: `{ variant: "webp" }`. */
  params?: Record<string, string>;
  /** Sent as it is, beside the actor's session: a guest cart's `cart_token=…`. */
  cookie?: string;
  /** Extra request headers, e.g. a storefront key. */
  headers?: Record<string, string>;
  /**
   * Which row a `resolve` model is taken from, keyed by model (#1134). Without
   * it the first row of the table is taken, which for `{typeKey}/{slug}` can be
   * a draft, an unroutable type, or somebody else's order. `"$actor"` anywhere
   * in a `where` is the acting user's id.
   */
  lookup?: Record<string, BenchLookup>;
  /**
   * The model whose rows a list endpoint returns. Its row count is written into
   * the record, so a list measured over three rows is not read as a list
   * measured under volume (#1134).
   */
  volume?: string;
  /** Written into the record: which request the number describes, and why. */
  note?: string;
  /**
   * The statuses that count as the endpoint answering, when that is not a 2xx:
   * a short link or an unsubscribe link answers `302` by design. Anything else
   * is the error path, and a run made of it is not trusted.
   */
  expect?: number[];
}

export interface BenchLookup {
  where?: Record<string, unknown>;
  orderBy?: Record<string, unknown> | Record<string, unknown>[];
}

const ACTORS: readonly BenchActor[] = ["guest", "user", "admin"];

/** `entry.slug`, `entry.type.key`: a model, then a path through its relations. */
const RESOLVE_SOURCE = /^[a-zA-Z]+(?:\.[a-zA-Z]+)+$/;

export interface ManifestProblem {
  id: string;
  problem: string;
}

/** Reject a manifest that would produce misleading results, before anything runs. */
export function validateManifest(entries: BenchEntry[]): ManifestProblem[] {
  const problems: ManifestProblem[] = [];
  const seen = new Set<string>();

  for (const entry of entries) {
    if (seen.has(entry.id)) problems.push({ id: entry.id, problem: "duplicate entry" });
    seen.add(entry.id);

    if (!entry.method || !entry.path) {
      problems.push({ id: entry.id, problem: "needs a method and a path" });
    }
    if (!Number.isInteger(entry.tier) || entry.tier < 0) {
      problems.push({ id: entry.id, problem: "needs a numeric tier" });
    }
    if (entry.notBenchable !== undefined && entry.notBenchable.trim().length < 4) {
      problems.push({ id: entry.id, problem: "notBenchable must give a reason" });
    }

    // A parameterised path with no way to fill it would be benchmarked as a 404.
    for (const name of pathParameters(`${entry.path}?${entry.query ?? ""}`)) {
      if (!entry.notBenchable && !entry.resolve?.[name] && entry.params?.[name] === undefined) {
        problems.push({
          id: entry.id,
          problem: `path parameter "${name}" has no resolve rule, so the run would measure a 404`,
        });
      }
    }
    for (const [name, source] of Object.entries(entry.resolve ?? {})) {
      if (!RESOLVE_SOURCE.test(source)) {
        problems.push({
          id: entry.id,
          problem: `resolve.${name} must look like "model.column" or "model.relation.column", got "${source}"`,
        });
      }
    }
    // A lookup for a model nothing resolves from is a typo, and a typo here
    // silently benchmarks the first row of the table instead of the one meant.
    const resolvedModels = new Set(
      Object.values(entry.resolve ?? {}).map((source) => source.split(".")[0]),
    );
    for (const model of Object.keys(entry.lookup ?? {})) {
      if (!resolvedModels.has(model)) {
        problems.push({
          id: entry.id,
          problem: `lookup.${model} narrows a model nothing resolves`,
        });
      }
    }
    if (entry.actor !== undefined && !ACTORS.includes(entry.actor)) {
      problems.push({ id: entry.id, problem: `actor must be one of ${ACTORS.join(", ")}` });
    }
    if (entry.query?.startsWith("?")) {
      problems.push({ id: entry.id, problem: "query is appended after `?`; leave the `?` out" });
    }
    if (entry.requests !== undefined && (!Number.isInteger(entry.requests) || entry.requests < 1)) {
      problems.push({ id: entry.id, problem: "requests is a positive whole number" });
    }
    if (entry.expect !== undefined && entry.expect.some((code) => !Number.isInteger(code))) {
      problems.push({ id: entry.id, problem: "expect lists HTTP statuses, e.g. [302]" });
    }
    if (entry.volume !== undefined && !/^[a-zA-Z]+$/.test(entry.volume)) {
      problems.push({ id: entry.id, problem: "volume names a model, e.g. `order`" });
    }
  }
  return problems;
}

/**
 * One lookup per model an entry resolves from: every column it needs from that
 * model, taken from ONE row (#1134). The runner used to take each column from
 * its own `findFirst`, so `{typeKey}` and `{slug}` were free to come from two
 * different rows and the URL to name nothing.
 */
export interface ModelLookup {
  model: string;
  /** Nested Prisma `select`: `{ slug: true, type: { select: { key: true } } }`. */
  select: Record<string, unknown>;
  where?: Record<string, unknown>;
  orderBy?: BenchLookup["orderBy"];
  /** Path parameter → the dotted path inside the row it is read from. */
  parameters: Record<string, string[]>;
}

export function lookupPlan(entry: BenchEntry, actorId?: string): ModelLookup[] {
  const byModel = new Map<string, ModelLookup>();
  for (const [name, source] of Object.entries(entry.resolve ?? {})) {
    const [model, ...path] = source.split(".");
    if (!model || path.length === 0) continue;
    let plan = byModel.get(model);
    if (!plan) {
      const lookup = entry.lookup?.[model];
      plan = {
        model,
        select: {},
        where: lookup?.where ? withActor(lookup.where, actorId) : undefined,
        orderBy: lookup?.orderBy,
        parameters: {},
      };
      byModel.set(model, plan);
    }
    plan.parameters[name] = path;
    addToSelect(plan.select, path);
  }
  return [...byModel.values()];
}

function addToSelect(select: Record<string, unknown>, path: string[]): void {
  const [head, ...rest] = path;
  if (!head) return;
  if (rest.length === 0) {
    select[head] = true;
    return;
  }
  const existing = select[head];
  const nested =
    typeof existing === "object" && existing !== null
      ? (existing as { select: Record<string, unknown> }).select
      : {};
  select[head] = { select: nested };
  addToSelect(nested, rest);
}

/** Read a dotted path out of a looked-up row. */
export function readPath(row: unknown, path: readonly string[]): unknown {
  let value: unknown = row;
  for (const key of path) {
    if (value === null || typeof value !== "object") return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

/** `"$actor"` anywhere in a `where` is the acting user's id. */
export function withActor(
  where: Record<string, unknown>,
  actorId?: string,
): Record<string, unknown> {
  const walk = (value: unknown): unknown => {
    if (value === "$actor") {
      if (!actorId) throw new Error('A lookup names "$actor" but the entry has no user actor.');
      return actorId;
    }
    if (Array.isArray(value)) return value.map(walk);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]));
    }
    return value;
  };
  return walk(where) as Record<string, unknown>;
}

/** The URL an entry measures: its filled path, then its query. */
export function urlFor(entry: BenchEntry, values: Record<string, string>): string {
  const all = { ...entry.params, ...values };
  const path = fillPath(entry.path, all);
  return entry.query ? `${path}?${fillPath(entry.query, all)}` : path;
}

/**
 * Entries that already have a record, for `--only-missing`: a batch re-run
 * after one failure should not re-measure the hundred that passed.
 */
export function withoutRecords(
  entries: readonly BenchEntry[],
  hasRecord: (id: string) => boolean,
): BenchEntry[] {
  return entries.filter((entry) => !hasRecord(entry.id));
}

export function pathParameters(path: string): string[] {
  return [...path.matchAll(/\{([^}]+)\}/g)].flatMap((m) => (m[1] ? [m[1]] : []));
}

/** Substitute resolved values into the path template. */
export function fillPath(path: string, values: Record<string, string>): string {
  return path.replace(/\{([^}]+)\}/g, (_match, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`No resolved value for path parameter "${name}"`);
    return encodeURIComponent(value);
  });
}

/** Group the resolve rules of a manifest by model, so lookups can be batched. */
export function lookupsFor(entries: BenchEntry[]): Map<string, Set<string>> {
  const byModel = new Map<string, Set<string>>();
  for (const entry of entries) {
    for (const source of Object.values(entry.resolve ?? {})) {
      const [model, ...path] = source.split(".");
      // `validateManifest` has already rejected anything not shaped
      // `model.column`, so a half-formed source here means it was skipped.
      if (!model || path.length === 0) continue;
      if (!byModel.has(model)) byModel.set(model, new Set());
      byModel.get(model)?.add(path.join("."));
    }
  }
  return byModel;
}

export interface BatchOutcome {
  id: string;
  verdict?: PerfVerdict;
  skipped?: string;
  /** Set when the run was not trustworthy — too many non-2xx responses. */
  untrustworthy?: boolean;
  /** Set when no row could fill the path: the manifest or the seed is wrong. */
  unresolved?: string;
}

/**
 * A batch fails when something is actually wrong: a budget was missed, or a
 * measurement cannot be believed. Skipped-with-a-reason is a documented gap,
 * not a failure, and treating it as one would push people to delete the reason.
 */
export function batchExitCode(outcomes: BatchOutcome[]): number {
  const bad = outcomes.filter((o) => o.verdict === "fail" || o.untrustworthy || o.unresolved);
  return bad.length > 0 ? 1 : 0;
}

/** A one-line-per-endpoint summary, ordered worst first so the problems lead. */
export function formatBatch(outcomes: BatchOutcome[]): string {
  const rank = (o: BatchOutcome) =>
    o.unresolved || o.untrustworthy
      ? 0
      : o.verdict === "fail"
        ? 1
        : o.verdict === "warn"
          ? 2
          : o.skipped
            ? 4
            : 3;
  return [...outcomes]
    .sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id))
    .map((o) => {
      if (o.unresolved) return `  ✖ ${o.id} — not measured: ${o.unresolved}`;
      if (o.untrustworthy)
        return `  ✖ ${o.id} — result not trustworthy (too many non-2xx responses)`;
      if (o.skipped) return `  – ${o.id} — skipped: ${o.skipped}`;
      const mark = o.verdict === "fail" ? "✖" : o.verdict === "warn" ? "⚠" : "✔";
      return `  ${mark} ${o.id} — ${o.verdict}`;
    })
    .join("\n");
}

/** The tier budget an entry is measured against, for display alongside a result. */
export const budgetFor = (entry: BenchEntry) => targetForTier(entry.tier);

/**
 * The share of a run's responses that were the endpoint answering.
 *
 * A 2xx by default, or one of `expect`. Transport errors count against it, as
 * `non2xx` alone would not: a run whose connections all failed has no non-2xx
 * responses and would otherwise read as a perfect one.
 */
export function answeredShare(
  stats: Readonly<Record<string, { count: number }>>,
  errors: number,
  expected?: readonly number[],
): number {
  let answered = 0;
  let total = errors;
  for (const [status, { count }] of Object.entries(stats)) {
    total += count;
    const code = Number(status);
    if (expected ? expected.includes(code) : code >= 200 && code < 300) answered += count;
  }
  return total === 0 ? 0 : answered / total;
}
