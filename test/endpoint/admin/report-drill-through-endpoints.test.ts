import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedClaimWorkflowForTest } = await import("../../helpers/db.js");
const { asAdminWithCapability } = await import("../../helpers/actors.js");
const { expectError, expectFieldValidationError } = await import("../../helpers/contract.js");
const { defineReport } = await import("../../../src/services/reports/define.js");
const { addTestReports, removeTestReports } =
  await import("../../../src/services/reports/registry.js");
const { invalidateReportDataset } = await import("../../../src/services/reports/report-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/**
 * Report drill-through and period annotations (T30.190) — four endpoints.
 *
 * ## Why this file exists, which is not the usual reason
 *
 * `test/integration/report-drill-through.test.ts` is 646 lines and 24
 * scenarios covering every acceptance criterion of M59 T59.2 — and it contains
 * **zero `app.inject`**. It builds the app and never makes a request: every
 * scenario calls `runDrillThrough()` directly. `report-annotations.test.ts` has
 * six injects across 27 scenarios.
 *
 * So the properties are proved about the FUNCTIONS. Everything between the
 * socket and those functions is unasserted, and on this surface that layer is
 * not thin:
 *
 * - the querystring becomes the input HERE — `cell.<key>=<value>` is split on a
 *   prefix, anything not in `DRILL_PARAMS` becomes a filter, and the values are
 *   left as text on purpose;
 * - `actorFrom(request)` is the single point where an organisation reaches the
 *   service, and the service tests all pass a hand-built actor;
 * - the refusal's `note` — the sentence a panel shows a user — is translated
 *   and interpolated in the CONTROLLER. `runDrillThrough` returns a `reason`
 *   and knows no language, so no test of it has ever seen the message.
 *
 * The same shape this lane found on T30.88: a test that calls the function
 * proves the function, not the caller. Here it is an entire endpoint's worth.
 *
 * ## 🔴 #1061, found while building the actors for AC 1 — and fixed
 *
 * Four reports declare a drill-through, and in THREE of them no operator could
 * be given the report and denied its records: every capability expanding to the
 * report permission also expanded to the record permission. The separation was
 * real in the code and absent from the vocabulary, so the gate ran on every
 * request and could refuse nobody. `commerce.returns_by_reason` was the one
 * where the actor existed, which is why AC 1 was asserted on it alone.
 *
 * Wave 2 minted the report-SHAPED grants — `orders:report`, `content:report`,
 * `subscriptions:report`, one verb each — because a read-shaped one cannot do
 * it: `READ_ONLY` contains `report` AND `view` together, so it hands over
 * exactly what the gate exists to withhold. `commerce.best_sellers` therefore
 * has an actor now, and the scenario below is AC 1 on the report the issue
 * named first.
 */

const BEST_SELLERS = "commerce.best_sellers";
const BY_REASON = "commerce.returns_by_reason";
const WINDOW = { from: "2026-03-01", to: "2026-03-31" };
const uid = () => Math.random().toString(36).slice(2, 10);

let app: FastifyInstance;
/** `orders.report` + `orders.view` + `users.personal.export` — the full drill. */
let full: string;
/** `orders.report` without `claims.view` — fails ONLY the record check on BY_REASON. */
let reportOnly: string;
/** `orders.report` + `claims.view` — the same caller once they hold it. */
let withClaims: string;
/** `orders.report` alone — the aggregate without the records (#1061). */
let aggregateOnly: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  await seedClaimWorkflowForTest();
  // Redis outlives the truncation, and this file's subject is which cached
  // answer a drill-through is bound to.
  await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");
  vi.clearAllMocks();
  full = (await asAdminWithCapability(app, ["orders:manage", "personal_data:export"])).cookie;
  reportOnly = (await asAdminWithCapability(app, ["orders:manage"])).cookie;
  withClaims = (await asAdminWithCapability(app, ["claims:manage"])).cookie;
  // `orders.report` and NOTHING else — not even `orders.view` (#1061).
  aggregateOnly = (await asAdminWithCapability(app, ["orders:report"])).cookie;
});

const GARBAGE = { cookie: "access_token=not.a.jwt" };

function get(url: string, headers?: Record<string, string>) {
  return app.inject({ method: "GET", url, ...(headers ? { headers } : {}) } as never);
}
function send(method: string, url: string, payload?: unknown, headers?: Record<string, string>) {
  return app.inject({
    method: method as "POST",
    url,
    ...(headers ? { headers } : {}),
    ...(payload === undefined ? {} : { payload }),
  } as never);
}

const qs = (params: Record<string, string | number | undefined>) =>
  Object.entries(params)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");

/**
 * A complete, VALID cell for `commerce.returns_by_reason` — both declared keys
 * and its one drillable measure. Valid on purpose: an invalid measure is also
 * refused, so a permission scenario built on one would be proving the order of
 * two checks rather than the check it names.
 */
const BY_REASON_CELL = {
  "cell.reasonKey": "damaged",
  "cell.currency": "EUR",
  measure: "claimsRaised",
};

const runReportVia = (key: string, cookie: string) =>
  get(`/admin/reports/${key}?${qs({ ...WINDOW, refresh: "hard" })}`, { cookie });

const drillVia = (
  key: string,
  params: Record<string, string | number | undefined>,
  cookie: string,
) => get(`/admin/reports/${key}/drill-through?${qs({ ...WINDOW, ...params })}`, { cookie });

// --- fixtures ---------------------------------------------------------------

async function product(slug: string): Promise<string> {
  const type = await prisma.contentType.upsert({
    where: { key: "product" },
    update: {},
    create: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      slug,
      title: slug,
      status: "PUBLISHED",
      data: {},
      organizationId: ROOT_ORGANIZATION_ID,
    },
  });
  return entry.id;
}

async function soldOne(email = "shopper@example.com") {
  const entryId = await product(`vase-${uid()}`);
  await prisma.order.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      orderNumber: `O-${uid()}`,
      email,
      stateKey: "processing",
      paidAt: new Date("2026-03-10T10:00:00Z"),
      currency: "EUR",
      subtotalCents: 900,
      totalCents: 900,
      netCents: 900,
      vatCents: 0,
      lines: {
        create: [
          {
            productEntryId: entryId,
            title: "Vase",
            quantity: 1,
            unitPriceCents: 900,
            netCents: 900,
            taxCents: 0,
          },
        ],
      },
    },
  });
  return entryId;
}

/** Run the report through HTTP and hand back the cell plus the moment it was cached. */
async function openedCell(cookie = full) {
  const entryId = await soldOne();
  const res = await runReportVia(BEST_SELLERS, cookie);
  expect([res.statusCode, res.body]).toEqual([200, res.body]);
  const at = res.json().cache?.cachedAt;
  expect(at, "the run carried no cache.cachedAt to drill against").toBeTruthy();
  return { entryId, at: at as string };
}

// --- GET /admin/reports/{key}/drill-through ---------------------------------

describe("GET /admin/reports/{key}/drill-through — the records behind one cell", () => {
  it("🔴 the round-trip nothing had done: a cell sent as a querystring comes back as its records", async () => {
    // `cell.<key>=<value>` is split off a prefix in the controller and every
    // other parameter that is not a drill parameter becomes a FILTER. A test
    // that hands `runDrillThrough` a ready-made `cell` object exercises none of
    // that, and all 24 existing scenarios do exactly that.
    const { entryId, at } = await openedCell();
    const res = await drillVia(
      BEST_SELLERS,
      { "cell.entryId": entryId, "cell.currency": "EUR", measure: "orders", at },
      full,
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    const body = res.json();
    expect(body.reconstructed, "the querystring did not reach the engine as a cell").toBe(true);
    expect(body.records[0]).toMatchObject({ email: "shopper@example.com" });
    // Every field of a record is a declared column, so it is titled, and hidden where it is
    // personal (#358: `phone` was sent undeclared).
    const declared = body.columns.map((column: { key: string }) => column.key);
    expect(Object.keys(body.records[0]).filter((key) => !declared.includes(key))).toEqual([]);
  });

  it("🔴 a stale `at` refuses with a SENTENCE, which is assembled at the edge", async () => {
    // AC 2's status half is service-proved. The `note` is not: `runDrillThrough`
    // returns `{reconstructed: false, reason}` and knows no language, and the
    // controller translates and interpolates the moment into it. No test of the
    // service has ever seen this string, and it is what a user reads.
    const { entryId } = await openedCell();
    const res = await drillVia(
      BEST_SELLERS,
      {
        "cell.entryId": entryId,
        "cell.currency": "EUR",
        measure: "orders",
        at: "2020-01-01T00:00:00.000Z",
      },
      full,
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    const body = res.json();
    expect(body.reconstructed).toBe(false);
    expect(body.reason, "a refusal with no reason is a fresh answer in disguise").toBeTruthy();
    expect(body.records ?? []).toEqual([]);
    // A sentence, not an echoed key: it must be longer than the reason it came
    // from and must not still contain an un-interpolated placeholder.
    expect(typeof body.note).toBe("string");
    expect(body.note.length).toBeGreaterThan(String(body.reason).length);
    expect(body.note, "the message shipped a placeholder instead of a value").not.toMatch(
      /\{\{?\w+\}?\}/,
    );
  });

  it("🔴 403s an operator who may run the report and may not read its records (#1061)", async () => {
    // AC 1, and asserted on `commerce.returns_by_reason` because it is the ONLY
    // report of the four where this actor can be built: its record permission
    // is `claims.view`, which `orders:manage` does not carry. On the other
    // three the record right is implied by the report right and no operator can
    // ever be refused — #1061.
    //
    // The actor fails ONLY that check: they hold `orders.report`, the report
    // runs for them, and `commerce.returns_by_reason` declares no personal
    // column, so nothing else can be the reason for the refusal.
    const ran = await runReportVia(BY_REASON, reportOnly);
    expect([ran.statusCode, ran.body], "the actor cannot even run the report").toEqual([
      200,
      ran.body,
    ]);

    const res = await drillVia(
      BY_REASON,
      { ...BY_REASON_CELL, at: ran.json().cache?.cachedAt },
      reportOnly,
    );
    expectError(res, 403);
    // AC 1 asks for the MESSAGE, not only the code.
    expect(res.json().error.message, "a 403 with no sentence is not actionable").toBeTruthy();
  });

  it("🔴 the same, on `commerce.best_sellers` — the report #1061 named first", async () => {
    // This scenario could not be written until wave 2. Every capability that
    // reached `orders.report` also reached `orders.view`, so the record gate on
    // this report had an empty refusal set; `orders:report` is one verb and is
    // the first grant that separates them.
    //
    // 🔴 The actor's grant is REAL and reaches the report — the run below is
    // asserted 200 before the drill is asserted 403, so the refusal cannot be
    // "this actor has nothing". That distinction is #1069's whole subject.
    const { entryId, at } = await openedCell(aggregateOnly);
    const refused = await drillVia(
      BEST_SELLERS,
      { "cell.entryId": entryId, "cell.currency": "EUR", measure: "orders", at },
      aggregateOnly,
    );
    expectError(refused, 403);
    expect(refused.json().error.message).toBeTruthy();
  });

  it("🔴 the pair: one request, two actors, and the refusal CHANGES", async () => {
    // The strongest form available here, and it needs no claim fixture. The
    // same request is made by both actors and the two answers are asserted
    // together, so the pair cannot drift apart:
    //
    //   403 — "you may not read the records"     (no `claims.view`)
    //   404 — "that figure is not in the answer" (holds it; the cell is absent)
    //
    // Only the actor differs, so the gate demonstrably opened. Asserting a
    // reconstructed page instead would have meant seeding a claim, which adds a
    // second thing that could explain a change in the answer — and the variable
    // under test is the record right, not the data.
    const ranA = await runReportVia(BY_REASON, reportOnly);
    const ranB = await runReportVia(BY_REASON, withClaims);
    const refused = await drillVia(
      BY_REASON,
      { ...BY_REASON_CELL, at: ranA.json().cache?.cachedAt },
      reportOnly,
    );
    const allowed = await drillVia(
      BY_REASON,
      { ...BY_REASON_CELL, at: ranB.json().cache?.cachedAt },
      withClaims,
    );
    expect(
      [refused.statusCode, allowed.statusCode],
      "the record right made no difference to the answer",
    ).toEqual([403, 404]);
    // And the 404 is about the FIGURE, not about the report or the permission —
    // otherwise "it changed" would be satisfied by any second refusal.
    expect(allowed.json().error.message).toMatch(/figure/i);
  });

  it("404s a report that declares no drill-through, and an unknown key", async () => {
    // AC 3: absence is the default and needs no field to say so, so it is a 404
    // on the path rather than a 400 about a parameter.
    const res = await drillVia(
      "tax.vat_by_period",
      { measure: "anything", at: new Date().toISOString() },
      full,
    );
    expectError(res, 404);
    expectError(
      await drillVia("no.such_report", { measure: "x", at: new Date().toISOString() }, full),
      404,
    );
  });

  it("400s a request with no `at` and one with no `measure`", async () => {
    const { entryId } = await openedCell();
    expectError(
      await drillVia(BEST_SELLERS, { "cell.entryId": entryId, measure: "orders" }, full),
      400,
      "REQUEST_VALIDATION",
    );
    expectError(
      await drillVia(BEST_SELLERS, { "cell.entryId": entryId, at: new Date().toISOString() }, full),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("401s with no cookie and with a garbage token", async () => {
    const url = `/admin/reports/${BEST_SELLERS}/drill-through?${qs({ ...WINDOW, measure: "orders", at: new Date().toISOString() })}`;
    expectError(await get(url), 401);
    expectError(await get(url, GARBAGE), 401);
  });
});

// --- POST /admin/reports/{key}/annotations ----------------------------------

const PERIOD = { granularity: "month", periodStart: "2026-03-01", periodEnd: "2026-03-31" };

const annotate = (key: string, body: Record<string, unknown>, cookie: string) =>
  send("POST", `/admin/reports/${key}/annotations`, body, { cookie });

describe("POST /admin/reports/{key}/annotations — a note against a period", () => {
  it("writes the note and hands back a row that can be read again", async () => {
    const res = await annotate(
      BEST_SELLERS,
      { ...PERIOD, body: "The press feature was on the 12th." },
      full,
    );
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    const { annotation } = res.json();
    expect(annotation.id).toBeTruthy();
    expect(annotation.body).toBe("The press feature was on the 12th.");

    // The round-trip: it is a Remark carrying the composed period key, and it
    // is there after the request rather than only in the response.
    const stored = await prisma.remark.findUniqueOrThrow({ where: { id: annotation.id } });
    expect(stored.body).toBe("The press feature was on the 12th.");
  });

  it("🔴 400s an empty body, a granularity it does not offer, and an undeclared property", async () => {
    expectError(
      await annotate(BEST_SELLERS, { ...PERIOD, body: "" }, full),
      400,
      "REQUEST_VALIDATION",
    );
    expectError(
      await annotate(BEST_SELLERS, { ...PERIOD, granularity: "fortnight", body: "x" }, full),
      400,
      "REQUEST_VALIDATION",
    );
    expectError(
      await annotate(BEST_SELLERS, { ...PERIOD, body: "x", authorId: "someone-else" }, full),
      400,
      "REQUEST_VALIDATION",
    );
    expect(await prisma.remark.count()).toBe(0);
  });

  it("🔴 F-570: 422s a reversed, a non-existent and a misaligned period, naming the field and speaking in words", async () => {
    const reversed = expectFieldValidationError(
      await annotate(BEST_SELLERS, { ...PERIOD, periodEnd: "2026-02-01", body: "x" }, full),
      "periodEnd",
    );
    // The sentence, not the raw catalogue key.
    expect(reversed.details?.fields?.periodEnd).toBe(
      "The end of the period cannot be before its start.",
    );
    expectFieldValidationError(
      await annotate(BEST_SELLERS, { ...PERIOD, periodStart: "2026-02-30", body: "x" }, full),
      "periodStart",
    );
    expectFieldValidationError(
      await annotate(BEST_SELLERS, { ...PERIOD, periodStart: "2026-03-05", body: "x" }, full),
      "periodStart",
    );
    expect(await prisma.remark.count()).toBe(0);
    // A Persian month starts on a Gregorian 21st: the same call is accepted.
    const persian = await annotate(
      BEST_SELLERS,
      { ...PERIOD, periodStart: "2026-04-21", periodEnd: "2026-05-21", body: "x" },
      full,
    );
    expect([persian.statusCode, persian.body]).toEqual([201, persian.body]);
  });

  it("404s an unknown report, and writes nothing", async () => {
    expectError(await annotate("no.such_report", { ...PERIOD, body: "x" }, full), 404);
    expect(await prisma.remark.count()).toBe(0);
  });

  it("401s with no cookie and with a garbage token", async () => {
    expectError(
      await send("POST", `/admin/reports/${BEST_SELLERS}/annotations`, { ...PERIOD, body: "x" }),
      401,
    );
    expectError(await annotate(BEST_SELLERS, { ...PERIOD, body: "x" }, GARBAGE.cookie), 401);
    expect(await prisma.remark.count()).toBe(0);
  });
});

// --- PATCH & DELETE /admin/reports/annotations/{id} --------------------------

describe("PATCH /admin/reports/annotations/{id} — correcting your own note", () => {
  it("edits it, and the stored row changes", async () => {
    const made = await annotate(BEST_SELLERS, { ...PERIOD, body: "first" }, full);
    const id = made.json().annotation.id;
    const res = await send(
      "PATCH",
      `/admin/reports/annotations/${id}`,
      { body: "corrected" },
      { cookie: full },
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    expect((await prisma.remark.findUniqueOrThrow({ where: { id } })).body).toBe("corrected");
  });

  it("404s an id that does not exist", async () => {
    expectError(
      await send(
        "PATCH",
        "/admin/reports/annotations/no-such-annotation",
        { body: "x" },
        { cookie: full },
      ),
      404,
    );
  });

  it("400s an empty body and an undeclared property", async () => {
    const made = await annotate(BEST_SELLERS, { ...PERIOD, body: "first" }, full);
    const id = made.json().annotation.id;
    const url = `/admin/reports/annotations/${id}`;
    expectError(
      await send("PATCH", url, { body: "" }, { cookie: full }),
      400,
      "REQUEST_VALIDATION",
    );
    expectError(
      await send("PATCH", url, { authorId: "someone" }, { cookie: full }),
      400,
      "REQUEST_VALIDATION",
    );
    expect((await prisma.remark.findUniqueOrThrow({ where: { id } })).body).toBe("first");
  });

  it("401s with no cookie and with a garbage token", async () => {
    const made = await annotate(BEST_SELLERS, { ...PERIOD, body: "first" }, full);
    const url = `/admin/reports/annotations/${made.json().annotation.id}`;
    expectError(await send("PATCH", url, { body: "x" }), 401);
    expectError(await send("PATCH", url, { body: "x" }, GARBAGE), 401);
  });
});

describe("DELETE /admin/reports/annotations/{id} — removing your own note", () => {
  it("removes it and answers 204 with no body", async () => {
    const made = await annotate(BEST_SELLERS, { ...PERIOD, body: "first" }, full);
    const id = made.json().annotation.id;
    const res = await send("DELETE", `/admin/reports/annotations/${id}`, undefined, {
      cookie: full,
    });
    expect([res.statusCode, res.body]).toEqual([204, ""]);
    expect(await prisma.remark.findUnique({ where: { id } })).toBeNull();
  });

  it("404s a second delete, and an id that never existed — the same answer", async () => {
    // AC 5 asks for exactly this equivalence: a note somebody may not touch and
    // a note that does not exist are told apart by nothing.
    const made = await annotate(BEST_SELLERS, { ...PERIOD, body: "first" }, full);
    const id = made.json().annotation.id;
    const url = `/admin/reports/annotations/${id}`;
    expect((await send("DELETE", url, undefined, { cookie: full })).statusCode).toBe(204);
    expectError(await send("DELETE", url, undefined, { cookie: full }), 404);
    expectError(
      await send("DELETE", "/admin/reports/annotations/never-existed", undefined, {
        cookie: full,
      }),
      404,
    );
  });

  it("401s with no cookie and with a garbage token, and removes nothing", async () => {
    const made = await annotate(BEST_SELLERS, { ...PERIOD, body: "first" }, full);
    const id = made.json().annotation.id;
    const url = `/admin/reports/annotations/${id}`;
    expectError(await send("DELETE", url), 401);
    expectError(await send("DELETE", url, undefined, GARBAGE), 401);
    expect(await prisma.remark.findUnique({ where: { id } })).not.toBeNull();
  });
});

// --- F-569: a cell whose key is null ------------------------------------------

/** One row with a NAMED group and one whose group is null — a real bucket. */
const withNullGroup = defineReport({
  key: "commerce.test_null_group",
  label: "A null bucket",
  category: "commerce",
  permission: "orders.report",
  filterSchema: { type: "object", properties: {}, additionalProperties: false },
  defaultRangeDays: 30,
  granularities: ["month"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: 60 },
  scope: { kind: "scoped", permission: "orders.report", ownerNote: "nothing is read" },
  columns: [
    { key: "group", label: "Group", type: "text" },
    { key: "n", label: "N", type: "integer" },
  ],
  drillThrough: {
    keys: ["group"],
    measures: ["n"],
    recordPermission: "orders.view",
    columns: [{ key: "name", label: "Name", type: "text" }],
    run(ctx) {
      const named = ctx.cell.group !== null;
      return Promise.resolve({
        records: [{ name: named ? "in a group" : "in no group" }],
        total: 1,
        measure: named ? 2 : 5,
      });
    },
  },
  run() {
    return Promise.resolve({
      rows: [
        { group: "a", n: 2 },
        { group: null, n: 5 },
      ],
    });
  },
});

describe("GET /admin/reports/{key}/drill-through — F-569: the empty key is the null bucket", () => {
  beforeAll(() => addTestReports([withNullGroup]));
  afterAll(() => removeTestReports([withNullGroup.key]));

  it("🔴 F-569: `cell.group=` opens the row whose group is null, and `cell.group=a` still opens its own", async () => {
    const ran = await runReportVia(withNullGroup.key, full);
    expect([ran.statusCode, ran.body]).toEqual([200, ran.body]);
    const at = ran.json().cache?.cachedAt;

    const empty = await drillVia(withNullGroup.key, { "cell.group": "", measure: "n", at }, full);
    expect([empty.statusCode, empty.body]).toEqual([200, empty.body]);
    expect(empty.json().reconstructed).toBe(true);
    expect(empty.json().records).toEqual([{ name: "in no group" }]);

    const named = await drillVia(withNullGroup.key, { "cell.group": "a", measure: "n", at }, full);
    expect(named.json().records).toEqual([{ name: "in a group" }]);
  });
});
