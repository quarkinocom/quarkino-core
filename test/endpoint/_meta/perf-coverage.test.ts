import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import {
  extractEndpoints,
  parseScenarioDoc,
  type EndpointRow,
  type OpenApiSpec,
} from "../../../scripts/endpoint-inventory/lib.js";
import { OVER_BUDGET, perfScopeOf } from "../../../scripts/endpoint-inventory/perf-scope.js";

vi.mock("../../../src/lib/queue/queues.js", () => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");

/**
 * Every endpoint a person waits on has a latency record, or says why it cannot
 * (#1134).
 *
 * 🔴 M30 promised a p95 for every endpoint. Two years of bundles later, 43 of
 * the 45 public endpoints had neither a record nor a reason. The rule that
 * should have caught it, "a bench record or a stated not-benchable reason",
 * lived only in skill files. And nineteen of the reasons that did exist said
 * "pending — the coordinator benches per area after merge": a missing record,
 * written as a reason.
 *
 * `perfScopeOf` says who waits on each endpoint and so which ones owe a
 * measurement. This is what makes that a rule rather than a sweep. The corpus
 * is the document the app builds, so an endpoint added tomorrow is judged on
 * the day it is added.
 *
 * - A MEASURED endpoint has a record in `docs/endpoints/perf`, or a
 *   `perf.notBenchable` reason in its scenario document.
 * - A back-office volume read (a page, an export, a report, a search) has a
 *   RECORD. A reason is admitted only when it is named in
 *   `VOLUME_NOT_BENCHABLE`, with why.
 * - No reason may be a promise. A reason that starts with "pending" is a
 *   missing record.
 * - No reason may sit beside a record. One of the two is wrong, and the
 *   inventory would print the record and hide the reason.
 * - A record that misses its budget (`warn` or `fail`) names the issue that
 *   owns the miss, in `OVER_BUDGET` (`perf-scope.ts`, so the inventory prints
 *   it too). A number nobody is answerable for is how
 *   #11 found two missed budgets that had been sitting in the records.
 */

/**
 * Back-office volume reads that cannot be benchmarked, and why. Each one is
 * checked to still be a volume read with no record, so an entry cannot outlive
 * its reason.
 */
const VOLUME_NOT_BENCHABLE: Readonly<Record<string, string>> = {
  "GET /admin/cases/{id}/assignees":
    "a dialog's feed (#349): one cached permission read for each operator, and what it costs follows " +
    "how many operators an instance has, which a benchmark's row-count fixture does not shape.",
  "GET /admin/organizations/{id}/assignable-roles":
    "a dialog's feed (#349) over the roles of the instance, a handful of rows read once and judged " +
    "in memory: there is no volume to seed.",
  "GET /admin/system/queues/{queue}/failed":
    "reads BullMQ's failed set from Redis and no table: a seeded volume would measure Redis, and " +
    "the set holds seven days of failures",
  "GET /admin/media/folders":
    "a picker's feed (#1470 D3): the distinct folder labels of one organisation's assets with " +
    "their counts, sliced in memory. It is a grouped read, not a page of rows, so the " +
    "benchmark's row-count fixture does not describe it; the library page beside it, which " +
    "does, is measured by `GET /admin/media/`.",
  "GET /admin/form-fields/{id}/forms":
    "the forms of one organisation that carry one question, bounded at 200 rows by an indexed join on `(field_id)`; " +
    "what it costs follows how many forms use one question, which a benchmark's row-count fixture does not shape.",
  "GET /admin/orders/deliveries":
    "the benchmark's fixtures seed no delivery slot and no booked seat, so a measurement would page an " +
    "empty table; the read is one page of seats and their count, indexed on `(slot_date, status)`, over " +
    "at most 92 days",
  "GET /admin/cases/documents":
    "the benchmark's fixtures seed no case documents, so a measurement would page an empty table; the read is the badge's count plus one page of the same join, indexed on `(case_id, status)`",
  "GET /admin/reports/{key}/drill-through":
    "opens the records behind a figure the caller holds: `at` must be the `cachedAt` of that " +
    "exact cached answer, which no static request can carry. Its cost is the report's own " +
    "record query, measured by `GET /admin/reports/{key}`.",
};

export interface PerfCoverageFindings {
  measured: number;
  outOfScope: number;
  recorded: number;
  /** Measured, with neither a record nor a reason. */
  unaccounted: string[];
  /** A volume read settling for a reason it is not allowed. */
  volumeWithoutRecord: string[];
  /** A reason that is a promise to measure later. */
  promises: string[];
  /** An exemption that no longer applies. */
  staleExemptions: string[];
  /** A reason it cannot be measured, beside the record that measured it. */
  contradicted: string[];
  /** A `warn` or `fail` record no issue owns. */
  unownedMisses: string[];
  /** An `OVER_BUDGET` entry whose record is within budget now, or gone. */
  staleMisses: string[];
}

export type RecordVerdicts = ReadonlyMap<string, string>;

export function perfCoverageFindings(
  rows: readonly EndpointRow[],
  reasons: ReadonlyMap<string, string>,
  records: RecordVerdicts,
  exempt: Readonly<Record<string, string>> = VOLUME_NOT_BENCHABLE,
  overBudget: Readonly<Record<string, string>> = OVER_BUDGET,
): PerfCoverageFindings {
  const found: PerfCoverageFindings = {
    measured: 0,
    outOfScope: 0,
    recorded: 0,
    unaccounted: [],
    volumeWithoutRecord: [],
    promises: [],
    staleExemptions: [],
    contradicted: [],
    unownedMisses: [],
    staleMisses: [],
  };
  const volumeReads = new Set<string>();
  for (const row of rows) {
    const scope = perfScopeOf({ ...row, volumeRead: row.volumeRead ?? false });
    const reason = reasons.get(row.id);
    const recorded = records.has(row.id);
    if (recorded) found.recorded += 1;
    if (recorded && reason !== undefined) found.contradicted.push(`${row.id}: "${reason}"`);
    if (reason !== undefined && /^pending\b/i.test(reason.trim())) {
      found.promises.push(`${row.id}: "${reason}"`);
    }
    if (scope.kind === "out-of-scope") {
      found.outOfScope += 1;
      continue;
    }
    found.measured += 1;
    const volume = row.tier === 4 && scope.volume;
    if (volume) volumeReads.add(row.id);
    if (recorded) continue;
    if (reason === undefined) found.unaccounted.push(row.id);
    else if (volume && exempt[row.id] === undefined) found.volumeWithoutRecord.push(row.id);
  }
  for (const id of Object.keys(exempt)) {
    if (!volumeReads.has(id)) found.staleExemptions.push(`${id}: no longer a volume read`);
    else if (records.has(id)) found.staleExemptions.push(`${id}: has a record now`);
    else if (!reasons.has(id))
      found.staleExemptions.push(`${id}: its scenario document gives no reason`);
  }
  const missed = (verdict: string | undefined) => verdict === "warn" || verdict === "fail";
  for (const [id, verdict] of records) {
    if (missed(verdict) && overBudget[id] === undefined)
      found.unownedMisses.push(`${id}: ${verdict}`);
  }
  for (const [id, issue] of Object.entries(overBudget)) {
    const verdict = records.get(id);
    if (!missed(verdict)) found.staleMisses.push(`${id} (${issue}): ${verdict ?? "no record"}`);
  }
  return found;
}

const REPO = process.cwd();

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

function committedReasons(): Map<string, string> {
  const reasons = new Map<string, string>();
  for (const file of walk(join(REPO, "docs/endpoints/scenarios"))) {
    if (!file.endsWith(".md")) continue;
    const { frontMatter } = parseScenarioDoc(readFileSync(file, "utf8"), file);
    const reason = frontMatter.perf?.notBenchable;
    if (reason) reasons.set(frontMatter.id, reason);
  }
  return reasons;
}

function committedRecords(): Map<string, string> {
  const verdicts = new Map<string, string>();
  for (const file of walk(join(REPO, "docs/endpoints/perf"))) {
    if (!file.endsWith(".json")) continue;
    const { id, verdict } = JSON.parse(readFileSync(file, "utf8")) as {
      id?: unknown;
      verdict?: unknown;
    };
    if (typeof id === "string") verdicts.set(id, typeof verdict === "string" ? verdict : "");
  }
  return verdicts;
}

describe("every endpoint a person waits on is measured, or says why not (#1134)", () => {
  let app: FastifyInstance;
  let found: PerfCoverageFindings;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    const rows = extractEndpoints(app.swagger() as unknown as OpenApiSpec);
    found = perfCoverageFindings(rows, committedReasons(), committedRecords());
  });
  afterAll(async () => app.close());

  it("sees the whole population, on both sides of the rule", () => {
    // 230 measured, 533 out of scope and 216 records when this was written.
    // Floors, not pins: endpoints are added weekly.
    expect(found.measured).toBeGreaterThan(200);
    expect(found.outOfScope).toBeGreaterThan(450);
    expect(found.recorded).toBeGreaterThan(200);
  });

  it("leaves no measured endpoint with neither a record nor a reason", () => {
    expect(found.unaccounted).toEqual([]);
  });

  it("gives every back-office volume read a record, unless it is a named exception", () => {
    expect(found.volumeWithoutRecord).toEqual([]);
  });

  it("accepts no promise in place of a reason", () => {
    expect(found.promises).toEqual([]);
  });

  it("keeps no exception its endpoint has outgrown", () => {
    expect(found.staleExemptions).toEqual([]);
  });

  it("keeps no reason an endpoint's own record contradicts", () => {
    expect(found.contradicted).toEqual([]);
  });

  it("names the issue that owns every record over its budget", () => {
    expect(found.unownedMisses).toEqual([]);
  });

  it("keeps no owner for a miss that has recovered", () => {
    expect(found.staleMisses).toEqual([]);
  });
});

describe("the rule can fail", () => {
  const row = (id: string, tier: number, volumeRead = false): EndpointRow => {
    const [method, path] = id.split(" ") as [string, string];
    return {
      id,
      method,
      path,
      area: "x",
      auth: "public",
      featureFlag: "?",
      tier,
      rateLimitTier: "",
      volumeRead,
    };
  };
  const passed = (...ids: string[]) => new Map(ids.map((id) => [id, "pass"]));

  it("reports a measured endpoint with nothing, and passes one out of scope", () => {
    const found = perfCoverageFindings(
      [row("GET /catalog/x", 1), row("POST /admin/x", 4)],
      new Map(),
      passed(),
      {},
    );
    expect(found.unaccounted).toEqual(["GET /catalog/x"]);
    expect(found.outOfScope).toBe(1);
  });

  it("refuses a reason on a back-office volume read, unless it is named", () => {
    const rows = [row("GET /admin/orders/", 4, true)];
    const reasons = new Map([["GET /admin/orders/", "a small list"]]);
    expect(perfCoverageFindings(rows, reasons, passed(), {}).volumeWithoutRecord).toEqual([
      "GET /admin/orders/",
    ]);
    expect(
      perfCoverageFindings(rows, reasons, passed(), { "GET /admin/orders/": "why" })
        .volumeWithoutRecord,
    ).toEqual([]);
  });

  it("refuses a promise, even on a row that needs nothing", () => {
    const found = perfCoverageFindings(
      [row("POST /admin/x", 4)],
      new Map([["POST /admin/x", "pending — benched after merge"]]),
      passed(),
      {},
    );
    expect(found.promises).toHaveLength(1);
  });

  it("reports an exception that is no longer a volume read, or now has a record", () => {
    const rows = [row("GET /admin/a", 4, true), row("GET /admin/b/{id}", 4)];
    const found = perfCoverageFindings(
      rows,
      new Map([["GET /admin/a", "why"]]),
      passed("GET /admin/a"),
      { "GET /admin/a": "why", "GET /admin/b/{id}": "why" },
    );
    expect(found.staleExemptions).toEqual([
      "GET /admin/a: has a record now",
      "GET /admin/b/{id}: no longer a volume read",
    ]);
  });

  it("reports a reason beside a record, in scope or not", () => {
    const found = perfCoverageFindings(
      [row("GET /catalog/x", 1), row("POST /admin/x", 4)],
      new Map([
        ["GET /catalog/x", "a short list"],
        ["POST /admin/x", "one row"],
      ]),
      passed("GET /catalog/x", "POST /admin/x"),
      {},
    );
    expect(found.contradicted).toEqual([
      'GET /catalog/x: "a short list"',
      'POST /admin/x: "one row"',
    ]);
    expect(found.unaccounted).toEqual([]);
  });

  it("reports a miss no issue owns, and an owner whose miss has recovered or gone", () => {
    const records = new Map([
      ["GET /catalog/a", "fail"],
      ["GET /catalog/b", "warn"],
      ["GET /catalog/c", "pass"],
    ]);
    const found = perfCoverageFindings(
      [],
      new Map(),
      records,
      {},
      {
        "GET /catalog/a": "#1",
        "GET /catalog/c": "#2",
        "GET /catalog/d": "#3",
      },
    );
    expect(found.unownedMisses).toEqual(["GET /catalog/b: warn"]);
    expect(found.staleMisses).toEqual([
      "GET /catalog/c (#2): pass",
      "GET /catalog/d (#3): no record",
    ]);
  });
});
