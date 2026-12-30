import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { resolved, type Json, type OpenApiFile } from "../../../scripts/openapi/lib.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import { memoryPutStream } from "../../helpers/storage.js";
import type { MediaStorage } from "../../../src/lib/storage/media-storage.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const objects = new Map<string, Buffer>();
const storage = {
  putStream: memoryPutStream(objects),
  getObject: (key: string) =>
    Promise.resolve({
      body: Readable.from(objects.get(key) ?? Buffer.alloc(0)),
      contentLength: objects.get(key)?.length,
    }),
  publicUrl: (key: string) => `/media/${key}`,
} as unknown as MediaStorage;
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability } = await import("../../helpers/actors.js");
const { expectError, expectNoPii } = await import("../../helpers/contract.js");
const { makeFiscalOrder } = await import("../../helpers/fiscal.js");
const { hit } = await import("../../../src/services/limits/limits.js");
const { reportCsvLimitKey, REPORT_CSV_LIMIT } =
  await import("../../../src/controllers/reports/report.controller.js");

/**
 * The generic report endpoints (T30.45).
 *
 * ## What is already covered, and is not repeated here
 *
 * `test/integration/reports.test.ts` holds the arithmetic — net/tax/gross from
 * the frozen snapshots, the component split, the reverse-charge and export
 * buckets, per-currency grouping, the empty window, and the EDITOR 403.
 * `test/integration/report-export.test.ts` holds the personal-column gate
 * against a report registered for the purpose, and the exported row
 * byte-identical against the writer M43 T43.3d retired.
 *
 * 🔴 ONE OF THOSE TESTS DOES NOT MAKE THE COMPARISON ITS NAME CLAIMS.
 *
 * "exports a CSV whose numbers match the JSON" asserts the CSV row against a
 * STRING LITERAL derived from its own fixture. It proves the CSV is right; it
 * cannot notice the JSON branch drifting, because it never reads the JSON
 * branch. The comparison in the title is the one added below, computed from
 * both responses.
 *
 * 🔴 AND BOTH ARE EXERCISED AT ONE ROW, WHICH IS THE ONE SIZE THAT HIDES THIS:
 *
 * `pageRows` slices AFTER the maths. `rows` is one page of twenty, `meta` is
 * the grand total over the whole window, and the CSV is never paginated. So
 * "the CSV's rows sum to the JSON branch's totals" is true against `meta` and
 * FALSE against `rows` — and only above twenty groups can a test tell.
 */

const GUEST = Symbol("guest");
type Who = string | typeof GUEST;

const TAX = "tax.vat_by_period";
const WINDOW = "from=2026-05-01&to=2026-05-31";
/** Never omit this on a seeded window: a run caches, and the next run reads it. */
const FRESH = "refresh=hard";

let app: FastifyInstance;
let adminCookie: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  objects.clear();
  adminCookie = (await asAdmin(app)).cookie;
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
});

function request(method: string, url: string, payload?: unknown, who: Who = "") {
  const cookie = who === GUEST ? undefined : who === "" ? adminCookie : (who as string);
  return app.inject({
    method: method as "GET",
    url,
    ...(cookie === undefined ? {} : { headers: { cookie } }),
    ...(payload === undefined ? {} : { payload }),
  } as never);
}

/** One settled order in the window, in its own jurisdiction so it is its own group. */
function order(n: number, countryCode: string) {
  return makeFiscalOrder({
    number: `RPT-${countryCode}-${n}`,
    paidAt: new Date("2026-05-10T10:00:00.000Z"),
    countryCode,
    lines: [{ title: "Tote", unitPriceMinor: 12200, netMinor: 10000, taxMinor: 2200 }],
  });
}

/** The CSV body, BOM stripped, as rows of cells. */
function csvRows(body: string): string[][] {
  return body
    .replace(/^\uFEFF/, "")
    .trim()
    .split("\r\n")
    .map((line) => line.split(","));
}

// --- GET /admin/reports/ -----------------------------------------------------

describe("GET /admin/reports/ — the reports this actor may run", () => {
  it("lists every report for a super-admin, each with its filter schema", async () => {
    const res = await request("GET", "/admin/reports/");
    expect(res.statusCode).toBe(200);
    const reports = res.json().reports;
    expect(reports.length).toBeGreaterThan(0);
    expect(reports.map((r: { key: string }) => r.key)).toContain(TAX);
    for (const r of reports) expect(r).toHaveProperty("filterSchema");
  });

  it("🔴 is a projection of the actor's grants, not a catalogue", async () => {
    // Asserted in BOTH directions on one actor. A list that withheld everything
    // would satisfy the absence alone, which is why the presence is here too.
    const { cookie } = await asAdminWithCapability(app, ["stocktake:manage"]);
    const keys = (await request("GET", "/admin/reports/", undefined, cookie))
      .json()
      .reports.map((r: { key: string }) => r.key);
    expect(keys, "the stock reports this actor may run").toContain("catalog.unsold_stock");
    expect(keys, "the shop's revenue, which it may not").not.toContain(TAX);
  });

  it("🔴 the list and the run cannot disagree", async () => {
    // The property the design rests on: enforcement moved off the route and
    // into a predicate BOTH paths consult. Scenario-by-scenario assertions test
    // one direction each and pass against a list that is simply wrong in the
    // other; this takes the list the actor actually got and runs every key in
    // it.
    const { cookie } = await asAdminWithCapability(app, ["stocktake:manage"]);
    const listed = (await request("GET", "/admin/reports/", undefined, cookie))
      .json()
      .reports.map((r: { key: string }) => r.key) as string[];
    expect(listed.length, "an empty list would make this vacuous").toBeGreaterThan(0);

    const refused: string[] = [];
    for (const key of listed) {
      const res = await request("GET", `/admin/reports/${key}?${WINDOW}`, undefined, cookie);
      if (res.statusCode === 403) refused.push(key);
    }
    expect(refused, "these keys were listed to an actor who is then refused them").toEqual([]);
  });

  it("a key the list withheld is 404 — the same answer an unknown key gets (#998)", async () => {
    // INVERTED. It asserted the 403, and the 403 was the oracle: `GET
    // /admin/reports/` publishes only the definitions this caller's grants
    // cover, so a 403 here hands back the set that listing withheld, one guess
    // at a time. A surface that hides its catalogue hides it everywhere.
    //
    // Compared BODY to body, not only by status: the message interpolates the
    // key, so a refusal thrown without it would be distinguishable by its text
    // after being made indistinguishable by its code.
    const { cookie } = await asAdminWithCapability(app, ["stocktake:manage"]);
    const withheld = await request("GET", `/admin/reports/${TAX}?${WINDOW}`, undefined, cookie);
    const unknown = await request(
      "GET",
      `/admin/reports/no.such.report?${WINDOW}`,
      undefined,
      cookie,
    );

    expectError(withheld, 404);
    expectError(unknown, 404);
    expect(withheld.json().error.message.replace(TAX, "X")).toBe(
      unknown.json().error.message.replace("no.such.report", "X"),
    );

    // Not an empty 200 either: conflating "forbidden" with "no rows" teaches a
    // client that a report is empty when it is withheld.
    expect(withheld.statusCode).not.toBe(200);
  });

  it("carries no customer PII", async () => {
    expectNoPii((await request("GET", "/admin/reports/")).json());
  });

  it("401 without a cookie", async () => {
    expectError(await request("GET", "/admin/reports/", undefined, GUEST), 401);
  });
});

// --- GET /admin/reports/{key} ------------------------------------------------

describe("GET /admin/reports/{key} — running one report", () => {
  it("returns rows grouped by period, jurisdiction and bucket", async () => {
    await order(1, "IT");
    const body = (await request("GET", `/admin/reports/${TAX}?${WINDOW}&${FRESH}`)).json();
    expect(body.rows).toHaveLength(1);
    expect(body.rows[0]).toMatchObject({
      period: "2026-05",
      jurisdiction: "IT",
      bucket: "taxable",
    });
    expect(body.meta).toMatchObject({ netMinor: 10000, taxMinor: 2200, grossMinor: 12200 });
  });

  it("🔴 the CSV's figures equal the JSON response's own, not a fixture literal", async () => {
    await order(1, "IT");
    await order(2, "FR");

    const json = (await request("GET", `/admin/reports/${TAX}?${WINDOW}&${FRESH}`)).json();
    const csv = await request("GET", `/admin/reports/${TAX}?${WINDOW}&${FRESH}&format=csv`);
    expect(csv.statusCode).toBe(200);

    const rows = csvRows(csv.body);
    const header = rows[0]!;
    // Labels, not the retired writer's snake_case keys.
    expect(header.slice(0, 3)).toEqual(["Period", "Jurisdiction", "Bucket"]);
    expect(header).toContain("Component %");

    const col = (name: string) => header.indexOf(name);
    const sum = (name: string) =>
      rows.slice(1).reduce((total, r) => total + Number(r[col(name)]), 0);

    // Computed from BOTH responses. If the JSON branch drifts, this fails; a
    // literal copied out of the fixture could not notice.
    expect(sum("Net")).toBe(json.meta.netMinor);
    expect(sum("Tax")).toBe(json.meta.taxMinor);
    expect(sum("Gross")).toBe(json.meta.grossMinor);
    expect(rows.length - 1).toBe(json.rows.length);
  });

  it("🔴 above one page, the CSV agrees with meta and NOT with the page", async () => {
    // Twenty-five jurisdictions, so twenty-five groups: one page of twenty and
    // five more. The existing coverage runs at one row, which is the one size
    // at which this asymmetry cannot appear.
    const codes =
      "AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE".split(" ");
    for (const [i, code] of codes.entries()) await order(i, code);

    const json = (await request("GET", `/admin/reports/${TAX}?${WINDOW}&${FRESH}`)).json();
    expect(json.rows, "one page").toHaveLength(20);
    expect(json.total, "the row count over the whole window").toBe(25);

    const rows = csvRows(
      (await request("GET", `/admin/reports/${TAX}?${WINDOW}&${FRESH}&format=csv`)).body,
    );
    expect(rows.length - 1, "the CSV is never paginated").toBe(25);

    const header = rows[0]!;
    const netCol = header.indexOf("Net");
    const csvNet = rows.slice(1).reduce((t, r) => t + Number(r[netCol]), 0);
    const pageNet = json.rows.reduce((t: number, r: { netMinor: number }) => t + r.netMinor, 0);

    expect(csvNet, "the CSV sums to the grand total").toBe(json.meta.netMinor);
    expect(
      csvNet,
      "and NOT to the page — a reconciliation written the obvious way is wrong here",
    ).not.toBe(pageNet);
  });

  it("⚙️ the CSV body is a file, not a JSON-serialised string", async () => {
    // ⚙️ A REGRESSION GUARD, NOT A PROOF — and the difference was measured.
    //
    // `runCsvExport` overrides the reply serializer, with a comment saying that
    // is what lets the file "pass through untouched". Deleting that line changes
    // nothing: the CSV comes back identical and this test stays green. Fastify
    // chooses its serializer by content-type, so `.header("content-type",
    // "text/csv")` is what takes the reply out of the 200 schema's reach.
    //
    // Sabotaging the header does redden this test, but on the content-type
    // assertion, before the body is read — so it proves that line and not this
    // one. No sabotage mangles the body while the header stays right, because
    // the header is the mechanism. This assertion earns its place by catching a
    // future reply that sends CSV inside a JSON envelope; it is not evidence
    // that something today is holding the line.
    await order(1, "IT");
    const res = await request("GET", `/admin/reports/${TAX}?${WINDOW}&${FRESH}&format=csv`);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["content-disposition"]).toContain("attachment");
    expect(() => JSON.parse(res.body), "a CSV file must not parse as JSON").toThrow();
    expect(res.body.startsWith("{"), "nor begin as an object").toBe(false);
  });

  it("🔴 AC4 — a heavy CSV hands back a job instead of building the file inline", async () => {
    // D42.2's shape has two halves and only one of them is the common case.
    // The scenarios above cover the first: a small window enqueues, waits
    // briefly and returns the file, which is what this URL has always served.
    // This is the other: a window the report declares heavy must NOT be built
    // inline, because the caller cannot wait for a second process.
    //
    // `people.cohort_retention` is the only definition that queues at all
    // (`heavyAboveDays: 400`), so it is the only subject this half has.
    const heavy = "people.cohort_retention";
    const res = await request(
      "GET",
      `/admin/reports/${heavy}?from=2024-01-01&to=2026-05-31&format=csv`,
    );
    expect(res.statusCode, "a heavy report is never built inline").toBe(202);
    expect(res.headers["content-type"]).toContain("application/json");
    const job = res.json().job;
    expect(job, "the answer is a job to poll, not a file").toMatchObject({
      id: expect.any(String),
    });

    // And it is the same handle every other export uses — the claim being that
    // a report export IS an export, tested by crossing between the surfaces.
    const polled = await request("GET", `/admin/exports/jobs/${job.id}`);
    expect(polled.statusCode).toBe(200);
  });

  it("🔴 the CSV is a file, and is counted like one: the metered tier's 30 an hour, the JSON read untouched (F-080)", async () => {
    // `POST /admin/reports/{key}/export` is in METERED_ENDPOINTS; this URL
    // produced the same file with no budget of its own. The tier is chosen per
    // route, and the JSON read on this route must stay a read, so the CSV
    // branch counts in its own key. Spend 29 the way the branch does, then ask
    // for the 30th and the 31st through the URL: only the URL can prove it counts.
    const admin = await asAdmin(app);
    for (let i = 0; i < 29; i += 1) {
      await hit(reportCsvLimitKey(admin.id), REPORT_CSV_LIMIT);
    }
    await order(1, "IT");
    const url = `/admin/reports/${TAX}?${WINDOW}&${FRESH}&format=csv`;

    const thirtieth = await request("GET", url, undefined, admin.cookie);
    expect(thirtieth.statusCode, "the thirtieth file of the hour is served").toBe(200);

    const refused = await request("GET", url, undefined, admin.cookie);
    expectError(refused, 429, "RATE_LIMITED");
    expect(Number(refused.headers["retry-after"]), "it says when to come back").toBeGreaterThan(0);

    const json = await request(
      "GET",
      `/admin/reports/${TAX}?${WINDOW}&${FRESH}`,
      undefined,
      admin.cookie,
    );
    expect(json.statusCode, "the JSON read is not the file and is not counted with it").toBe(200);
  });

  it("🔴 a CSV whose job settled without a file is not a 202: failed is 500, cancelled 409 (#1143)", async () => {
    // A worker reaches the job before the inline run can claim it, and leaves
    // it settled. Both used to answer 202, which sends the caller to poll for a
    // file that will never exist.
    await order(1, "IT");
    const settle = (status: "FAILED" | "CANCELLED") =>
      (queues.transferRunQueue as { add: ReturnType<typeof vi.fn> }).add.mockImplementationOnce(
        async (_name: string, data: { jobId: string }) => {
          await prisma.transferJob.updateMany({
            where: { id: data.jobId },
            data: { status, startedAt: new Date(), finishedAt: new Date() },
          });
        },
      );
    const url = `/admin/reports/${TAX}?${WINDOW}&${FRESH}&format=csv`;

    settle("FAILED");
    const failed = await request("GET", url);
    const failedJob = await prisma.transferJob.findFirstOrThrow({ orderBy: { createdAt: "desc" } });
    expectError(failed, 500, "INTERNAL_SERVER_ERROR");
    expect(failed.json().error.details).toEqual({ jobId: failedJob.id });

    settle("CANCELLED");
    const cancelled = await request("GET", url);
    expectError(cancelled, 409, "CONFLICT");
  });

  it("🔴 AC2 — editing a tax rate does not move a past period's figures", async () => {
    const taxClass = await prisma.taxClass.create({
      data: { key: "standard", name: "Standard", isDefault: true },
    });
    const zone = await prisma.taxZone.create({
      data: { key: "world", name: "Everywhere", isDefault: true },
    });
    const rate = await prisma.taxRate.create({
      data: {
        taxClassId: taxClass.id,
        taxZoneId: zone.id,
        name: "IT 22%",
        components: [{ key: "vat", percent: 22 }],
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
    });
    await order(1, "IT");

    const before = (await request("GET", `/admin/reports/${TAX}?${WINDOW}&${FRESH}`)).json();

    await prisma.taxRate.update({
      where: { id: rate.id },
      data: { components: [{ key: "vat", percent: 5 }] },
    });

    const after = (await request("GET", `/admin/reports/${TAX}?${WINDOW}&${FRESH}`)).json();
    expect(after.meta).toEqual(before.meta);
    expect(after.rows[0].componentPercent, "the snapshot's rate, not today's").toBe(22);
  });

  it("a filter the report does not declare is refused, not ignored — and 400 is declared (#973)", async () => {
    const res = await request("GET", `/admin/reports/${TAX}?${WINDOW}&madeUpFilter=7`);
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain("madeUpFilter");

    // 🔴 The route used to declare 200/202/401/403/404 and no 400, and this is
    // the endpoint where that costs most: the querystring is deliberately
    // `additionalProperties: true` so a report's own filters can ride in, which
    // makes the 400 the normal answer to a normal mistake rather than an edge
    // case — and its body is the only thing that names the filter that was
    // wrong. A client treating it as an unknown failure shows "something went
    // wrong" over a message that names the field.
    const spec = (
      app as unknown as {
        swagger: () => {
          paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
        };
      }
    ).swagger();
    expect(Object.keys(spec.paths["/admin/reports/{key}"]!.get!.responses)).toContain("400");
  });

  it("🔴 a closed period is SERVED FROM CACHE, and a raw fixture write does not retire it", async () => {
    // The hazard every test author on this endpoint will meet, stated once.
    //
    // A closed period is cached for 24 hours by design — `CLOSED_PERIOD_TTL` is
    // "a housekeeping bound on entries nobody will ask for again, not a
    // freshness control". Correctness rests entirely on the enumerated
    // invalidation hooks in `invalidation.ts`, and those hang off the ORDER
    // REPOSITORY. A fixture that writes with `prisma.order.create` bumps no
    // epoch, so the second run in a file answers from the first run's cache —
    // and `resetDatabase()` truncates tables without touching Redis, so it can
    // answer from a PREVIOUS RUN's cache.
    //
    // That is why every seeded scenario in this file carries `refresh=hard`.
    // Without it a green assertion may be about somebody else's fixture.
    const first = await request("GET", `/admin/reports/${TAX}?${WINDOW}&${FRESH}`);
    expect(first.json().cache).toMatchObject({ cached: false });
    expect(first.json().rowCount).toBe(0);

    await order(1, "IT");

    const stale = await request("GET", `/admin/reports/${TAX}?${WINDOW}`);
    expect(stale.json().cache.cached, "served from the entry the first call wrote").toBe(true);
    expect(stale.json().rowCount, "the order is real and this answer predates it").toBe(0);

    const fresh = await request("GET", `/admin/reports/${TAX}?${WINDOW}&${FRESH}`);
    expect(fresh.json().cache.cached).toBe(false);
    expect(fresh.json().rowCount, "the data was right all along").toBe(1);
  });

  it("🔴 every answer says when its figures are from, and the document REQUIRES it (#407)", async () => {
    // The panel shows "as at 09:14" beside every figure. It can only do that
    // reliably if the client generated from this document types the moment as
    // always there — an optional `cachedAt` is one a screen eventually drops.
    const before = Date.now();
    const fresh = (await request("GET", `/admin/reports/${TAX}?${WINDOW}&${FRESH}`)).json();
    expect(fresh.cache.cached).toBe(false);
    expect(fresh.cache.ageSeconds).toBe(0);
    expect(Date.parse(fresh.cache.cachedAt)).toBeGreaterThanOrEqual(before - 1000);

    // Served from the store: the SAME moment, not the moment of the read.
    const cached = (await request("GET", `/admin/reports/${TAX}?${WINDOW}`)).json();
    expect(cached.cache.cached).toBe(true);
    expect(cached.cache.cachedAt).toBe(fresh.cache.cachedAt);

    type Schema = {
      required?: string[];
      format?: string;
      properties?: Record<string, Schema>;
    };
    const spec = (
      app as unknown as {
        swagger: () => {
          paths: Record<
            string,
            Record<
              string,
              { responses: Record<string, { content: Record<string, { schema: Schema }> }> }
            >
          >;
        };
      }
    ).swagger();
    const run = resolved(
      spec.paths["/admin/reports/{key}"]!.get!.responses["200"]!.content["application/json"]!
        .schema as unknown as Json,
      (spec as unknown as OpenApiFile).components.schemas,
    ) as Schema;
    expect(run.required).toContain("cache");
    expect(run.properties!.cache!.required).toEqual(
      expect.arrayContaining(["cached", "cachedAt", "ageSeconds", "periodClosed"]),
    );
    expect(run.properties!.cache!.properties!.cachedAt!.format).toBe("date-time");
  });

  it("404s for an unregistered key", async () => {
    expectError(await request("GET", `/admin/reports/no.such.report?${WINDOW}`), 404);
  });

  it("401 without a cookie", async () => {
    expectError(await request("GET", `/admin/reports/${TAX}?${WINDOW}`, undefined, GUEST), 401);
  });

  it("🔴 AC6 — the aggregate carries no customer identity", async () => {
    // `expectNoPii` guards secret material. The report's own claim is narrower
    // and stricter: "No PII (name, email, VAT id) is selected: the aggregate
    // rows must never carry it." The buyer's address is in the fixture, so the
    // body is searched for the values themselves, not for key names — a mapper
    // that renamed the column would pass a key-name check.
    await order(1, "IT");
    const res = await request("GET", `/admin/reports/${TAX}?${WINDOW}&${FRESH}`);
    expectNoPii(res.json());
    for (const value of ["buyer@example.test", "Giulia", "Rossi", "Corso Buenos Aires"]) {
      expect(res.body, `the aggregate leaked ${value}`).not.toContain(value);
    }
  });

  it("🔴 #963 — a refund that wrote no `refunded` order event still reaches the report", async () => {
    // issue #963
    //
    // `refundedMinor` used to be gated on `refundAt`, which the repository
    // derived from an `OrderEvent` of type "refunded". Only the order workflow's
    // refund transition writes that event; the claim path calls
    // `refundOrderPayment` directly and writes none. So a return or a statutory
    // withdrawal moved the money, incremented `Order.refundedCents`, and never
    // appeared in the tax or sales report — and the VAT return filed from it
    // overstated the tax owed.
    //
    // The fixture here is that shape exactly — an `OrderRefundAttempt` and NO
    // `refunded` event — because it is what distinguishes the two sources. The
    // whole claim is driven end to end in
    // `test/integration/claim-refund-reporting.test.ts`; this asserts the DOOR
    // answers with it, which is where an accountant meets the figure.
    const settled = await order(1, "IT");
    await prisma.order.update({ where: { id: settled.id }, data: { refundedCents: 4_000 } });
    await prisma.orderRefundAttempt.create({
      data: {
        orderId: settled.id,
        outcome: "SUCCEEDED",
        amountMinor: 4_000,
        currencyCode: "EUR",
        refundedBeforeMinor: 0,
        providerKey: "stripe",
        providerRef: "pi_963",
        idempotencyKey: `refund:order:${settled.id}:0:4000`,
        claimedAt: new Date("2026-05-20T10:00:00.000Z"),
        answeredAt: new Date("2026-05-20T10:00:00.000Z"),
      },
    });
    expect(
      await prisma.orderEvent.count({ where: { orderId: settled.id, type: "refunded" } }),
      "the fixture must reproduce the claim path — no `refunded` event",
    ).toBe(0);

    const res = await request("GET", `/admin/reports/${TAX}?${WINDOW}&${FRESH}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().meta.refundedMinor).toBe(4_000);
    const rows = res.json().rows as { refundedMinor: number }[];
    expect(rows.reduce((total, row) => total + row.refundedMinor, 0)).toBe(4_000);
  });

  it("🔴 #963 — refunded money no attempt can date is reported, not dropped", async () => {
    // An order refunded before `OrderRefundAttempt` existed. The old shape gave
    // it no period and said nothing; an absence in a VAT return is not a small
    // error but an invisible one.
    const settled = await order(2, "IT");
    await prisma.order.update({ where: { id: settled.id }, data: { refundedCents: 1_200 } });

    const res = await request("GET", `/admin/reports/${TAX}?${WINDOW}&${FRESH}`);
    expect(res.json().meta.refundedMinor, "it has no period, so it is in none").toBe(0);
    expect(res.json().meta.undatedRefundedMinor, "but it is on the report").toBe(1_200);
  });
});

// --- POST /admin/reports/{key}/export ----------------------------------------

describe("POST /admin/reports/{key}/export — queueing a report as an export", () => {
  const jobsFor = (key: string) =>
    prisma.transferJob.count({ where: { definitionKey: `report:${key}` } });

  it("202s with a job, and writes the export row", async () => {
    await order(1, "IT");
    const res = await request("POST", `/admin/reports/${TAX}/export`, {
      from: "2026-05-01",
      to: "2026-05-31",
    });
    expect(res.statusCode).toBe(202);
    const jobId = res.json().job.id;
    const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job).toMatchObject({ direction: "EXPORT", definitionKey: `report:${TAX}` });
  });

  it("🔴 the job is polled through /admin/exports — one export mechanism", async () => {
    // The milestone's claim is that a report export IS an export. The way to
    // test a claim about two surfaces is to cross between them: take the id one
    // returned and hand it to the other.
    await order(1, "IT");
    const jobId = (
      await request("POST", `/admin/reports/${TAX}/export`, {
        from: "2026-05-01",
        to: "2026-05-31",
      })
    ).json().job.id;

    const polled = await request("GET", `/admin/exports/jobs/${jobId}`);
    expect(polled.statusCode).toBe(200);
    expect(polled.json().job?.id ?? polled.json().id).toBe(jobId);
  });

  it("🔴 a refused caller leaves no job behind", async () => {
    // A refusal that still enqueued would have done the work and written the
    // row. The status alone cannot tell the two apart, so the rows are counted.
    // 404 since #998 — the export route runs the same `assertMayRun`.
    const { cookie } = await asAdminWithCapability(app, ["stocktake:manage"]);
    const before = await jobsFor(TAX);
    expectError(
      await request("POST", `/admin/reports/${TAX}/export`, { from: "2026-05-01" }, cookie),
      404,
    );
    expect(await jobsFor(TAX)).toBe(before);
  });

  it("400s on a filter the report does not declare", async () => {
    const res = await request("POST", `/admin/reports/${TAX}/export`, {
      filters: { madeUpFilter: 7 },
    });
    expect(res.statusCode).toBe(400);
  });

  it("400s on more columns than the bound allows", async () => {
    const res = await request("POST", `/admin/reports/${TAX}/export`, {
      columns: Array.from({ length: 201 }, (_, i) => `c${i}`),
    });
    expect(res.statusCode).toBe(400);
  });

  it("404s for an unregistered key", async () => {
    expectError(await request("POST", "/admin/reports/no.such.report/export", {}), 404);
  });

  it("🔴 AC5 — the personal-column gate, on the one real report that has one", async () => {
    // `report-export.test.ts` proves the gate thoroughly, against a report it
    // registers for the purpose with the three-segment `users.personal.export`.
    // This asks the question that file cannot: on a report that actually ships,
    // is there an actor the gate applies to?
    //
    // `people.customer_value` declares `permission: "users.report"` and
    // `personalColumnPermission: "users.export"`. Both are actions on the
    // `users` resource, and `users:manage` is the only capability that reaches
    // it — with MANAGE, which is every action. So the two arrive together.
    const PEOPLE = "people.customer_value";
    const { cookie } = await asAdminWithCapability(app, ["users:manage"]);

    const listed = (await request("GET", "/admin/reports/", undefined, cookie))
      .json()
      .reports.map((r: { key: string }) => r.key) as string[];
    expect(listed, "this actor can run the report").toContain(PEOPLE);

    const csv = await request(
      "GET",
      `/admin/reports/${PEOPLE}?from=2026-05-01&to=2026-05-31&${FRESH}&format=csv`,
      undefined,
      cookie,
    );
    expect(csv.statusCode).toBe(200);
    const header = csvRows(csv.body)[0]!;

    // Recorded as the behaviour, not asserted as a wrong: the gate is correct
    // and unreachable. Whatever this header contains is what EVERY actor who
    // can run this report sees, because no role holds `users.report` without
    // `users.export`.
    expect(
      header.includes("Email"),
      "if this ever goes false, a role separating the two has appeared and the gate has become reachable",
    ).toBe(true);
  });

  it("401 without a cookie", async () => {
    expectError(await request("POST", `/admin/reports/${TAX}/export`, {}, GUEST), 401);
  });
});

// --- GET /admin/reports/runs/{id} --------------------------------------------

describe("GET /admin/reports/runs/{id} — polling a heavy run", () => {
  it("404s for an id that was never a handle", async () => {
    expectError(await request("GET", "/admin/reports/runs/not-a-handle"), 404);
  });

  it("401 without a cookie", async () => {
    expectError(await request("GET", "/admin/reports/runs/anything", undefined, GUEST), 401);
  });

  it("🔴 a REAL handle, in another actor's hands, is still refused", async () => {
    // `handleIdFor` is a hash of the cache key, and the cache key carries the
    // organisation, the scope and the personal-column flag — which makes a
    // handle look shareable and it must not be. An operator who may read the
    // stock report, handed a customer report's handle, has to stay refused.
    //
    // A made-up id cannot test this: it 404s for everybody, which is the
    // neighbouring scenario and proves nothing about authorisation. So the
    // handle here is a genuine one, taken from the 202 of the only report that
    // queues — `people.cohort_retention`, heavy above 400 days.
    const heavy = "people.cohort_retention";
    const queued = await request("GET", `/admin/reports/${heavy}?from=2024-01-01&to=2026-05-31`);
    expect(queued.statusCode, "this window must be heavy enough to queue").toBe(202);
    const handle = queued.json().handle.id;

    // The owner can poll it.
    expect((await request("GET", `/admin/reports/runs/${handle}`)).statusCode).toBe(200);

    // The stranger cannot, holding the same id.
    const { cookie } = await asAdminWithCapability(app, ["stocktake:manage"]);
    const res = await request("GET", `/admin/reports/runs/${handle}`, undefined, cookie);
    expect(
      res.statusCode,
      "a handle is not a bearer token: this actor may not run that report",
    ).not.toBe(200);
    expect([403, 404]).toContain(res.statusCode);
  });
});
