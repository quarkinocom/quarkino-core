import { describe, expect, it } from "vitest";
import {
  answeredShare,
  batchExitCode,
  fillPath,
  formatBatch,
  lookupPlan,
  lookupsFor,
  pathParameters,
  readPath,
  urlFor,
  validateManifest,
  withActor,
  withoutRecords,
  type BenchEntry,
} from "../../scripts/perf/manifest.js";
import { buildBenchRecord, isTrustworthy, MIN_SUCCESS_RATE } from "../../scripts/perf/budget.js";

/**
 * The performance harness's decisions (M30 T30.5), tested without autocannon or
 * a database. Two of these matter more than the rest: the benchmark profile must
 * be impossible to enable in production, and a manifest that would benchmark a
 * 404 must be rejected before it produces a beautiful, meaningless number.
 */
describe("manifest validation", () => {
  const entry = (over: Partial<BenchEntry> = {}): BenchEntry => ({
    id: "GET /x",
    method: "GET",
    path: "/x",
    tier: 1,
    ...over,
  });

  it("accepts a well-formed entry", () => {
    expect(validateManifest([entry()])).toEqual([]);
  });

  it("rejects a parameterised path with no way to resolve a real value", () => {
    const problems = validateManifest([
      entry({ id: "GET /content/{slug}", path: "/content/{slug}" }),
    ]);
    expect(problems[0]?.problem).toMatch(/would measure a 404/);
  });

  it("accepts a parameterised path once it can be resolved", () => {
    expect(
      validateManifest([
        entry({ id: "GET /c/{slug}", path: "/c/{slug}", resolve: { slug: "entry.slug" } }),
      ]),
    ).toEqual([]);
  });

  it("allows a parameterised path with no resolve rule when it is explicitly skipped", () => {
    expect(
      validateManifest([
        entry({ id: "GET /c/{slug}", path: "/c/{slug}", notBenchable: "one-time token" }),
      ]),
    ).toEqual([]);
  });

  it("insists a skip carries a real reason", () => {
    const problems = validateManifest([entry({ notBenchable: "x" })]);
    expect(problems[0]?.problem).toMatch(/must give a reason/);
  });

  it("rejects a malformed resolve rule and duplicates", () => {
    expect(
      validateManifest([entry({ path: "/c/{slug}", resolve: { slug: "nonsense" } })])[0]?.problem,
    ).toMatch(/model\.column/);
    expect(validateManifest([entry(), entry()])[0]?.problem).toBe("duplicate entry");
  });
});

describe("path handling", () => {
  it("finds every parameter in a template", () => {
    expect(pathParameters("/content/{typeKey}/{slug}/specs")).toEqual(["typeKey", "slug"]);
    expect(pathParameters("/health")).toEqual([]);
  });

  it("substitutes resolved values and encodes them", () => {
    expect(fillPath("/c/{typeKey}/{slug}", { typeKey: "article", slug: "a b" })).toBe(
      "/c/article/a%20b",
    );
  });

  it("refuses to build a URL it cannot fill, rather than leaving a placeholder", () => {
    expect(() => fillPath("/c/{slug}", {})).toThrow(/No resolved value/);
  });

  it("groups lookups by model so they can be batched", () => {
    const lookups = lookupsFor([
      { id: "a", method: "GET", path: "/a/{slug}", tier: 1, resolve: { slug: "entry.slug" } },
      { id: "b", method: "GET", path: "/b/{id}", tier: 1, resolve: { id: "entry.id" } },
      { id: "c", method: "GET", path: "/c/{code}", tier: 1, resolve: { code: "currency.code" } },
    ]);
    expect([...(lookups.get("entry") ?? [])].sort()).toEqual(["id", "slug"]);
    expect([...(lookups.get("currency") ?? [])]).toEqual(["code"]);
  });
});

describe("trustworthiness of a result", () => {
  it("distrusts a run whose responses were mostly not 2xx", () => {
    expect(isTrustworthy({ successRate: 1 })).toBe(true);
    expect(isTrustworthy({ successRate: MIN_SUCCESS_RATE })).toBe(true);
    expect(isTrustworthy({ successRate: 0.5 })).toBe(false);
    expect(isTrustworthy({ successRate: 0 })).toBe(false);
  });

  it("records the conditions a measurement was taken under", () => {
    const record = buildBenchRecord({
      id: "GET /x",
      tier: 1,
      latency: { p95: 10 },
      rps: 100,
      successRate: 1,
      commit: "abc1234",
      date: "2026-08-20T00:00:00.000Z",
      seedProfile: "large",
      environment: {
        nodeEnv: "production",
        nodeVersion: "v22.14.0",
        cpuModel: "Test CPU",
        cpuCount: 20,
        rateLimitMax: 1000000,
        builtArtifact: true,
        dataset: { entry: 20_000 },
      },
    });
    expect(record.environment?.rateLimitMax).toBe(1_000_000);
    expect(record.environment?.builtArtifact).toBe(true);
    expect(record.environment?.dataset).toEqual({ entry: 20_000 });
    expect(record.verdict).toBe("pass");
  });
});

describe("batch outcome", () => {
  it("fails the batch on a missed budget or an untrustworthy result", () => {
    expect(batchExitCode([{ id: "a", verdict: "pass" }])).toBe(0);
    expect(batchExitCode([{ id: "a", verdict: "warn" }])).toBe(0);
    expect(batchExitCode([{ id: "a", verdict: "fail" }])).toBe(1);
    expect(batchExitCode([{ id: "a", verdict: "pass", untrustworthy: true }])).toBe(1);
  });

  it("does not fail the batch for a documented skip", () => {
    // Otherwise the incentive is to delete the reason rather than record it.
    expect(batchExitCode([{ id: "a", skipped: "one-time token" }])).toBe(0);
  });

  it("leads with the problems", () => {
    const report = formatBatch([
      { id: "ok", verdict: "pass" },
      { id: "skipped", skipped: "rate-limited by design" },
      { id: "broken", verdict: "pass", untrustworthy: true },
      { id: "slow", verdict: "fail" },
    ]);
    const lines = report.split("\n");
    expect(lines[0]).toContain("broken");
    expect(lines[1]).toContain("slow");
    expect(lines[lines.length - 1]).toContain("skipped");
  });
});

/**
 * What the batch runner could not do until #1134: act as somebody, take every
 * parameter of a URL from one row, and tell a redirect from an error.
 */
describe("🔴 one row per model, chosen on purpose (#1134)", () => {
  const entry: BenchEntry = {
    id: "GET /content/{typeKey}/{slug}",
    method: "GET",
    path: "/content/{typeKey}/{slug}",
    tier: 1,
    resolve: { typeKey: "entry.type.key", slug: "entry.slug" },
    lookup: { entry: { where: { status: "PUBLISHED" }, orderBy: { publishedAt: "desc" } } },
  };

  it("takes both parameters from ONE lookup, through a relation", () => {
    // The runner used to issue one `findFirst` per column, so `{typeKey}` and
    // `{slug}` were free to come from two different rows.
    const plan = lookupPlan(entry);
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({
      model: "entry",
      select: { slug: true, type: { select: { key: true } } },
      where: { status: "PUBLISHED" },
      orderBy: { publishedAt: "desc" },
      parameters: { typeKey: ["type", "key"], slug: ["slug"] },
    });
    const row = { slug: "a-bag", type: { key: "product" } };
    expect(readPath(row, ["type", "key"])).toBe("product");
    expect(readPath(row, ["type", "missing"])).toBeUndefined();
  });

  it("puts the acting member into a lookup, and refuses a lookup that needs one without it", () => {
    expect(withActor({ userId: "$actor", status: { in: ["A", "$actor"] } }, "usr_1")).toEqual({
      userId: "usr_1",
      status: { in: ["A", "usr_1"] },
    });
    expect(() => withActor({ userId: "$actor" })).toThrow(/no user actor/);
  });

  it("validates the new fields rather than trusting them", () => {
    const problems = (over: Partial<BenchEntry>) =>
      validateManifest([{ ...entry, ...over }]).map((p) => p.problem);
    expect(problems({})).toEqual([]);
    expect(problems({ lookup: { order: {} } })).toEqual([
      "lookup.order narrows a model nothing resolves",
    ]);
    expect(problems({ query: "?page=2" })[0]).toMatch(/leave the `\?` out/);
    expect(problems({ actor: "developer" as never })[0]).toMatch(/actor must be one of/);
    expect(problems({ volume: "order.id" })[0]).toMatch(/volume names a model/);
    expect(problems({ expect: [302.5] })[0]).toMatch(/HTTP statuses/);
    expect(problems({ requests: 0 })[0]).toMatch(/positive whole number/);
    expect(problems({ requests: 20 })).toEqual([]);
  });

  it("appends the query after the filled path, and fills the query's placeholders too", () => {
    expect(urlFor({ ...entry, query: "pageSize=50" }, { typeKey: "product", slug: "x" })).toBe(
      "/content/product/x?pageSize=50",
    );
    expect(
      urlFor(
        {
          ...entry,
          path: "/media/{id}/{variant}",
          query: "slug={slug}",
          params: { variant: "webp" },
        },
        { id: "a1", slug: "b c" },
      ),
    ).toBe("/media/a1/webp?slug=b%20c");
  });

  it("accepts a fixed value in place of a resolve, and asks for one for a query placeholder", () => {
    const fixed: BenchEntry = { id: "GET /m/{v}", method: "GET", path: "/m/{v}", tier: 1 };
    expect(validateManifest([{ ...fixed, params: { v: "webp" } }])).toEqual([]);
    expect(
      validateManifest([{ ...fixed, params: { v: "webp" }, query: "s={slug}" }])[0]?.problem,
    ).toMatch(/"slug" has no resolve rule/);
  });

  it("leaves out what already has a record, for --only-missing", () => {
    const ids = withoutRecords(
      [entry, { ...entry, id: "GET /menus/" }],
      (id) => id === "GET /menus/",
    ).map((e) => e.id);
    expect(ids).toEqual([entry.id]);
  });
});

describe("🔴 what counts as the endpoint answering (#1134)", () => {
  it("is a 2xx by default, and a failed connection counts against it", () => {
    expect(answeredShare({ "200": { count: 99 }, "500": { count: 1 } }, 0)).toBeCloseTo(0.99);
    // No response at all is not a perfect run.
    expect(answeredShare({}, 50)).toBe(0);
    expect(answeredShare({ "200": { count: 50 } }, 50)).toBe(0.5);
  });

  it("is the declared status for an endpoint that redirects by design", () => {
    expect(answeredShare({ "302": { count: 100 } }, 0)).toBe(0);
    expect(answeredShare({ "302": { count: 100 } }, 0, [302])).toBe(1);
  });

  it("fails the batch for an entry nothing could resolve", () => {
    expect(batchExitCode([{ id: "a", unresolved: "no entry row" }])).toBe(1);
    expect(
      formatBatch([
        { id: "a", verdict: "pass" },
        { id: "b", unresolved: "no row" },
      ]),
    ).toMatch(/^ {2}✖ b — not measured: no row/);
  });
});
