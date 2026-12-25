/**
 * Which endpoints owe a latency measurement, decided by who waits (#1134).
 *
 * M30 promised a p95 for every endpoint. That was the wrong target: a p95 on
 * each of four hundred low-traffic back-office writes costs a fixture per
 * endpoint and protects nobody. The SRE practice is to set latency objectives
 * on the journeys a person actually waits through, not on everything that can
 * be measured (Google SRE workbook, "Implementing SLOs":
 * https://sre.google/workbook/implementing-slos/).
 *
 * So each endpoint is either MEASURED, and owes a record or a stated reason it
 * cannot be benchmarked, or OUT OF SCOPE, and the inventory prints why. The
 * rule is a function of the document, not a list: an endpoint added tomorrow
 * is classified on the day it is added, and a new back-office list owes a
 * record without anybody remembering to say so.
 *
 * | who waits | measured |
 * | --- | --- |
 * | the public (tier 1) and infrastructure probes (tier 0) | all of it |
 * | a member (tier 2) | every read, and the writes of the flows a person waits in: checkout and sign-in |
 * | a provider's callback (tier 3) | none |
 * | an operator (tier 4) | the reads that grow with rows: a paged list, a file export, a report, a search |
 */

export type PerfScope =
  { kind: "measured"; volume: boolean } | { kind: "out-of-scope"; reason: string };

/** The facts the rule reads, all derivable from the OpenAPI document. */
export interface PerfScopeInput {
  method: string;
  path: string;
  tier: number;
  /** The operation answers with a page (`total`), a file, a report or a search. */
  volumeRead: boolean;
}

/**
 * The member writes a person waits on in a flow. Checkout and sign-in: the
 * person is looking at a spinner. Everything else a member writes — a saved
 * address, a preference, a reaction — is one row, written once. Ending a
 * support visit is under `/auth` and is an operator's, not a sign-in.
 */
const FLOW_WRITE = /^\/(checkout(\/|$)|auth\/(?!impersonate\/))/;

export const OUT_OF_SCOPE = {
  memberWrite:
    "a member's write outside the flows a person waits in (checkout, sign-in): one person, one row, " +
    "bounded by the query and write budgets rather than a latency objective (#1134)",
  callback:
    "a provider's callback: nobody waits on it, the provider retries it, and its cost is the " +
    "signature check and one row (#1134)",
  operatorWrite:
    "a back-office write: one operator, one row, bounded by the query and write budgets rather " +
    "than a latency objective (#1134)",
  operatorRecord:
    "one back-office record by its id: its cost is the row, not a volume an operator waits on (#1134)",
} as const;

export function perfScopeOf(endpoint: PerfScopeInput): PerfScope {
  const write = endpoint.method !== "GET";
  switch (endpoint.tier) {
    case 0:
    case 1:
      return { kind: "measured", volume: endpoint.volumeRead };
    case 2:
      if (!write || FLOW_WRITE.test(endpoint.path)) {
        return { kind: "measured", volume: endpoint.volumeRead };
      }
      return { kind: "out-of-scope", reason: OUT_OF_SCOPE.memberWrite };
    case 3:
      return { kind: "out-of-scope", reason: OUT_OF_SCOPE.callback };
    default:
      if (!write && endpoint.volumeRead) return { kind: "measured", volume: true };
      return {
        kind: "out-of-scope",
        reason: write ? OUT_OF_SCOPE.operatorWrite : OUT_OF_SCOPE.operatorRecord,
      };
  }
}

/**
 * Every record over its tier's good, and the issue that owns it. An entry
 * whose record has recovered, or gone, is reported by
 * `test/endpoint/_meta/perf-coverage.test.ts`, so the list shrinks as the fixes
 * land, and the inventory prints the owner beside the verdict.
 */
export const OVER_BUDGET: Readonly<Record<string, `#${number}`>> = {
  // The search box, title-only since, is a fifth of its first number; #297
  // owns the rest with the grid's search, whose 1 322 ms for the same word is
  // in `GET /catalog/products`' manifest note (a record is one per endpoint).
  "GET /catalog/suggest": "#297",
};

type Schema = Record<string, unknown>;

/**
 * A path that names a volume read whatever its response looks like: it ENDS in
 * `export`, `search`, `reports` or `drill-through`, or in `reports/{key}`. A
 * segment in the middle names a record under it instead (`/exports/jobs/{id}`
 * is one job, `/reports/runs/{id}` one stored run).
 */
const VOLUME_PATH = /\/(export|search|reports|drill-through)(\/\{[^}]+\})?\/?$/;

/**
 * Does this operation answer with something that grows with rows?
 *
 * - a page: its 200 JSON body carries `total`, the list contract's marker;
 * - a report, an export or a search, named at the end of its path.
 *
 * A file response alone is not enough: an importer's template is a file, and
 * its size is the importer's column count.
 *
 * A bare array is deliberately NOT enough. Forty-odd back-office reads answer
 * with an array inside a single record (a case with its documents, a role with
 * its grants) or with a registry bounded by the build, and neither grows with
 * traffic.
 */
export function volumeReadOf(
  method: string,
  path: string,
  operation: { responses?: Record<string, unknown> },
  components: Record<string, Schema> = {},
): boolean {
  if (method !== "GET") return false;
  if (VOLUME_PATH.test(path)) return true;
  const ok = (operation.responses?.["200"] ?? {}) as { content?: Record<string, Schema> };
  const content = ok.content ?? {};
  const schema = deref(content["application/json"]?.schema, components);
  const properties = (schema?.properties ?? {}) as Record<string, unknown>;
  return "total" in properties;
}

function deref(node: unknown, components: Record<string, Schema>): Schema | undefined {
  let current = node as Schema | undefined;
  for (let hops = 0; hops < 8 && current && typeof current.$ref === "string"; hops++) {
    current = components[(current.$ref as string).split("/").pop() ?? ""];
  }
  return current;
}
