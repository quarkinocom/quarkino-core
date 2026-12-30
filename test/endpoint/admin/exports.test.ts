import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import { collectStream } from "../../helpers/storage.js";
import { expectError } from "../../helpers/contract.js";
import type { MediaStorage } from "../../../src/lib/storage/media-storage.js";

/**
 * The export endpoints, by scenario class (M42 T30.110).
 *
 * The integration suites drive these routes end to end — the file lands, the
 * link is bound, the sweep runs. What is asserted HERE is the contract every
 * endpoint owes regardless of what it does: who is refused, what a malformed
 * request gets, and what a missing thing answers.
 *
 * Two of these classes matter more on this surface than they usually do. A 401
 * that leaked would put an export catalogue in front of an anonymous caller —
 * a list of everything the instance can be made to hand out. And a 404 that
 * distinguished "not yours" from "does not exist" would let an operator
 * enumerate other people's export history by id.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

/**
 * One in-memory object store, shared by the runner and the download ROUTE.
 *
 * It has to be mocked at `getMediaStorage` rather than passed in: the download
 * endpoint resolves storage itself, so a fake handed only to `runExport` would
 * leave the route reaching for a real bucket — which in a test is a timeout
 * rather than an error, and therefore the most confusing possible failure.
 */
const objects = new Map<string, Buffer>();

const storage = {
  put: async ({ body, key }: { body: Buffer; key?: string }) => {
    const objectKey = key ?? `media/${objects.size}.bin`;
    objects.set(objectKey, body);
    return objectKey;
  },
  putStream: async ({ body, key }: { body: Readable; key: string }) => {
    objects.set(key, await collectStream(body));
    return key;
  },
  getObject: async (key: string) => ({
    body: Readable.from(objects.get(key) ?? Buffer.alloc(0)),
    contentLength: objects.get(key)?.length,
  }),
  delete: async (key: string) => {
    objects.delete(key);
  },
  publicUrl: (key: string) => `/media/${key}`,
} as unknown as MediaStorage;

vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asGuest, asOperatorIn, asUser } =
  await import("../../helpers/actors.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { runExport } = await import("../../../src/services/export/export.service.js");
const { resolvePermissions, permissionsForCapabilities } =
  await import("../../../src/services/authz/permission-resolver.js");
const { CAPABILITIES } = await import("../../../src/services/authz/capabilities.js");
const { AuditAction } = await import("../../../src/services/audit/audit.service.js");
const { runTransferJob } = await import("../../../src/lib/queue/workers/transfer-run.worker.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
  objects.clear();
});

/** Every route this bundle owns, with a request that would otherwise succeed. */
const ROUTES = [
  { method: "GET" as const, url: "/admin/exports/" },
  { method: "GET" as const, url: "/admin/exports/jobs" },
  { method: "GET" as const, url: "/admin/exports/quota" },
  { method: "GET" as const, url: "/admin/exports/jobs/whatever" },
  { method: "POST" as const, url: "/admin/exports/jobs/whatever/cancel" },
  { method: "GET" as const, url: `/admin/exports/download/${"a".repeat(43)}` },
  { method: "GET" as const, url: "/admin/exports/jobs/whatever/download" },
  { method: "POST" as const, url: "/admin/exports/", payload: { definitionKey: "catalog.prices" } },
];

describe("unauth (401)", () => {
  it.each(ROUTES)("$method $url refuses a caller with no session", async (route) => {
    const res = await app.inject({
      method: route.method,
      url: route.url,
      ...(route.payload ? { payload: route.payload } : {}),
      headers: asGuest().cookie ? { cookie: asGuest().cookie! } : {},
    });
    expect(res.statusCode).toBe(401);
  });

  it.each(ROUTES)("$method $url refuses a CUSTOMER session with 403", async (route) => {
    // 403, not 401, and the distinction is the codebase's throughout: a
    // customer IS authenticated, they are simply not an administrator. This is
    // the class that matters most on the catalogue route, which lists
    // everything the instance can be made to hand out.
    const user = await asUser(app);
    const res = await app.inject({
      method: route.method,
      url: route.url,
      ...(route.payload ? { payload: route.payload } : {}),
      headers: { cookie: user.cookie },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("forbidden (403)", () => {
  it("shows an operator only the exporters they may run", async () => {
    // `content:manage` grants the catalog exporter and not the customer one.
    const { cookie } = await asAdmin(app, ["content:manage"]);
    const res = await app.inject({ method: "GET", url: "/admin/exports/", headers: { cookie } });

    expect(res.statusCode).toBe(200);
    const keys = res.json().exporters.map((exporter: { key: string }) => exporter.key);
    expect(keys).toContain("catalog.prices");
    expect(keys).not.toContain("people.customers");
  });
});

describe("GET /admin/exports/ — whose saved views an exporter takes", () => {
  it("names the resource its `savedViewId` comes from, and null where it takes none", async () => {
    const { cookie } = await asAdmin(app, ["content:manage", "orders:manage"]);
    const res = await app.inject({ method: "GET", url: "/admin/exports/", headers: { cookie } });
    const of = (key: string) =>
      res.json().exporters.find((one: { key: string }) => one.key === key).savedViewResource;
    expect(of("content.entries")).toBe("entries");
    expect(of("catalog.prices")).toBeNull();
  });
});

describe("not found (404)", () => {
  it("refuses an unknown exporter key without confirming which keys exist", async () => {
    const { cookie } = await asAdmin(app, ["content:manage"]);
    const res = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie },
      payload: { definitionKey: "catalog.does_not_exist" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("refuses a WITHHELD exporter key the same way, to the byte", async () => {
    // \u{1F534} This assertion used to live in the 403 block above, and its comment
    // argued for itself: "the list and the run ask the same question, so a key
    // absent from the catalogue is a 403 rather than an empty file". The first
    // half is the objection to the second. The test right above this one pins
    // that this operator's catalogue does NOT contain `people.customers`, so a
    // 403 here is how they learn it exists \u2014 one key per request, over the whole
    // registry. #1004's rule, applied where the census found it.
    const { cookie } = await asAdmin(app, ["content:manage"]);
    const post = (definitionKey: string) =>
      app.inject({
        method: "POST",
        url: "/admin/exports/",
        headers: { cookie },
        payload: { definitionKey },
      });

    const withheld = await post("people.customers");
    const unknown = await post("people.customers_no_such_thing");

    expect(withheld.statusCode).toBe(404);
    // Byte-identical, not merely the same status: a shared code with two
    // different messages is the same oracle wearing a different hat.
    expect(withheld.body).toBe(unknown.body);

    // The premise: an operator who HOLDS the permission gets the export, so the
    // 404 above is the gate answering rather than a broken route.
    const allowed = await asAdmin(app, ["users:manage", "personal_data:export"]);
    const ok = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie: allowed.cookie },
      payload: { definitionKey: "people.customers", reason: "reconciling an invoice" },
    });
    expect(ok.statusCode).toBe(202);
  });

  it("answers 404 for ANOTHER operator's job, not 403", async () => {
    // A 403 would confirm the id exists, which is enough to walk somebody's
    // export history. Not-found is the answer that says nothing.
    const owner = await asAdmin(app, ["content:manage"]);
    const stranger = await asAdmin(app, ["content:manage"]);
    const job = await prisma.transferJob.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        direction: "EXPORT",
        format: "CSV",
        definitionKey: "catalog.prices",
        requestedById: owner.id,
      },
    });

    for (const url of [`/admin/exports/jobs/${job.id}`, `/admin/exports/jobs/${job.id}/cancel`]) {
      const res = await app.inject({
        method: url.endsWith("/cancel") ? "POST" : "GET",
        url,
        headers: { cookie: stranger.cookie },
      });
      expect(res.statusCode, url).toBe(404);
    }
  });

  it("answers 404 for a job id that never existed", async () => {
    const { cookie } = await asAdmin(app, ["content:manage"]);
    const res = await app.inject({
      method: "GET",
      url: "/admin/exports/jobs/nope",
      headers: { cookie },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("validation (400)", () => {
  it.each([
    ["no definitionKey at all", {}],
    ["a format this build cannot write", { definitionKey: "catalog.prices", format: "pdf" }],
    [
      "an EMPTY column list, which is a request for nothing",
      {
        definitionKey: "catalog.prices",
        columns: [],
      },
    ],
    ["a field the body does not declare", { definitionKey: "catalog.prices", nonsense: 1 }],
  ])("refuses %s", async (_label, payload) => {
    const { cookie } = await asAdmin(app, ["content:manage"]);
    const res = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie },
      payload,
    });
    expect(res.statusCode).toBe(400);
  });

  it("refuses a status filter the job list does not declare", async () => {
    const { cookie } = await asAdmin(app, ["content:manage"]);
    const res = await app.inject({
      method: "GET",
      url: "/admin/exports/jobs?status=BANANA",
      headers: { cookie },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("happy path and round trip", () => {
  it("queues an export, then returns it in the requester's OWN job list", async () => {
    const { cookie } = await asAdmin(app, ["content:manage"]);

    const created = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie },
      payload: { definitionKey: "catalog.prices", format: "xlsx" },
    });
    expect(created.statusCode).toBe(202);
    expect(created.json().job.status).toBe("QUEUED");
    expect(created.json().job.format).toBe("XLSX");

    // The round trip: what was written is what is read back.
    const listed = await app.inject({
      method: "GET",
      url: "/admin/exports/jobs",
      headers: { cookie },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().jobs.map((job: { id: string }) => job.id)).toEqual([
      created.json().job.id,
    ]);
    expect(listed.json().total).toBe(1);

    const read = await app.inject({
      method: "GET",
      url: `/admin/exports/jobs/${created.json().job.id}`,
      headers: { cookie },
    });
    expect(read.json().job.definitionKey).toBe("catalog.prices");
  });

  it("shows one operator nothing of another's history", async () => {
    const owner = await asAdmin(app, ["content:manage"]);
    const stranger = await asAdmin(app, ["content:manage"]);
    await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie: owner.cookie },
      payload: { definitionKey: "catalog.prices" },
    });

    const listed = await app.inject({
      method: "GET",
      url: "/admin/exports/jobs",
      headers: { cookie: stranger.cookie },
    });
    expect(listed.json().jobs).toEqual([]);
    expect(listed.json().total).toBe(0);
  });

  it("cancels a queued job, and says so on a second attempt", async () => {
    const { cookie } = await asAdmin(app, ["content:manage"]);
    const created = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie },
      payload: { definitionKey: "catalog.prices" },
    });
    const url = `/admin/exports/jobs/${created.json().job.id}/cancel`;

    expect((await app.inject({ method: "POST", url, headers: { cookie } })).json().cancelled).toBe(
      true,
    );
    // Idempotent: the second ask is not an error, because the operator asked
    // for a state the system is already in.
    const again = await app.inject({ method: "POST", url, headers: { cookie } });
    expect(again.statusCode).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// The delta this bundle adds, endpoint by endpoint (T30.110).
//
// The classes above are per-class and deliberately name no endpoint. What
// follows is per-ENDPOINT, which is also how `conventions.test.ts` learns what
// this file covers — it reads the describe titles.
// ---------------------------------------------------------------------------

/** The shape `runExport` takes: the WORKER's actor, resolved from the database. */
async function engineActor(id: string) {
  return { id, organizationId: ROOT_ORGANIZATION_ID, grants: await resolvePermissions(id) };
}

/** A paid order in some organisation. The order exporter reads `paid_at`. */
async function paidOrder(number: string, organizationId: string) {
  return prisma.order.create({
    data: {
      organizationId,
      orderNumber: number,
      email: `${number}@buyer.test`,
      currency: "EUR",
      subtotalCents: 1_000,
      totalCents: 1_220,
      netCents: 1_000,
      vatCents: 220,
      paidAt: new Date("2026-03-15T10:00:00Z"),
      paymentStatus: "PAID",
    },
  });
}

/** Request an export and run it the way the worker does; answer the stored row. */
async function runThrough(cookie: string, actorId: string, payload: Record<string, unknown>) {
  const created = await app.inject({
    method: "POST",
    url: "/admin/exports/",
    headers: { cookie },
    payload,
  });
  expect(created.statusCode, created.body.slice(0, 200)).toBe(202);
  await runExport(created.json().job.id, await engineActor(actorId));
  return prisma.transferJob.findUniqueOrThrow({ where: { id: created.json().job.id } });
}

describe("GET /admin/exports/ — the catalogue of what this operator may take", () => {
  it("says per exporter whether this caller may include the personal columns", async () => {
    // The catalogue is what the panel renders the form from. If it did not say
    // so, the operator would learn they may not take a column by having their
    // export refused after they had already composed it.
    const base = await asAdminWithCapability(app, ["users:manage"]);
    const wide = await asAdminWithCapability(app, ["users:manage", "personal_data:export"]);

    const read = async (cookie: string) => {
      const res = await app.inject({ method: "GET", url: "/admin/exports/", headers: { cookie } });
      expect(res.statusCode).toBe(200);
      return res.json().exporters.find((e: { key: string }) => e.key === "people.customers") as {
        mayIncludePersonal: boolean;
        columns: { key: string; personal: boolean }[];
      };
    };

    const forBase = await read(base.cookie);
    const forWide = await read(wide.cookie);

    expect(forBase.mayIncludePersonal, "without the second capability").toBe(false);
    expect(forWide.mayIncludePersonal, "with it").toBe(true);
    // The same exporter, the same columns, and the personal ones marked — the
    // flag is about the CALLER, the marking is about the column.
    expect(forBase.columns.map((c) => c.key)).toEqual(forWide.columns.map((c) => c.key));
    expect(
      forBase.columns.filter((c) => c.personal).map((c) => c.key).length,
      "an exporter over people must mark at least one column as a person's",
    ).toBeGreaterThan(0);
  });

  it("carries no storage key, no token and no column source", async () => {
    // The catalogue is the widest-read surface here, and the one an operator
    // with the fewest capabilities can reach. A column's `source` names the
    // model and column it is read from, which is schema detail rather than
    // something the form needs.
    const { cookie } = await asAdminWithCapability(app, ["users:manage"]);
    const res = await app.inject({ method: "GET", url: "/admin/exports/", headers: { cookie } });

    expect(res.statusCode).toBe(200);
    for (const forbidden of ["objectKey", "object_key", "tokenHash", "token_hash"]) {
      expect(res.body, `the catalogue must not carry \`${forbidden}\``).not.toContain(forbidden);
    }
    // `source` is asserted over the KEYS rather than the body text, because a
    // column legitimately called `consentSource` contains the word — a
    // substring check here passes today and would start failing on a rename,
    // which is the wrong way round for a leak assertion.
    const columns = res
      .json()
      .exporters.flatMap((e: { columns: Record<string, unknown>[] }) => e.columns);
    expect(columns.length, "the premise: there are columns to inspect").toBeGreaterThan(0);
    for (const column of columns) {
      expect(Object.keys(column).sort(), "a catalogue column names no schema detail").toEqual([
        "key",
        "label",
        // A message key (#20 D14): the word's name in the catalogue, never a table or column.
        "labelKey",
        "personal",
        "type",
      ]);
    }
  });
});

describe("GET /admin/exports/ — the surface has no querystring of its own", () => {
  it("accepts an unknown query parameter, because the route declares no schema", async () => {
    // Recorded as-behaves rather than as a defect. There are three cases on
    // this codebase and they are easy to confuse: a route with a querystring
    // schema refuses an unknown key (`additionalProperties: false`), a route
    // with a schema has `locale` injected into it by the validation plugin,
    // and a route with NO schema validates nothing at all. This is the third.
    // The catalogue takes no input, so the absence costs nothing — but a
    // reader who assumes the first case would also assume a filter parameter
    // added here would be checked, and it would not be.
    const { cookie } = await asAdminWithCapability(app, ["users:manage"]);
    const res = await app.inject({
      method: "GET",
      url: "/admin/exports/?definitelyNotAParameter=1&locale=zz",
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().exporters.length).toBeGreaterThan(0);
  });
});

describe("POST /admin/exports/ — naming a person's column is refused, never dropped", () => {
  /** The personal column keys this build classifies, read from the catalogue. */
  async function personalColumns(cookie: string): Promise<string[]> {
    const res = await app.inject({ method: "GET", url: "/admin/exports/", headers: { cookie } });
    const item = res
      .json()
      .exporters.find((e: { key: string }) => e.key === "people.customers") as {
      columns: { key: string; personal: boolean }[];
    };
    return item.columns.filter((c) => c.personal).map((c) => c.key);
  }

  it("🔴 refuses an EXPLICIT request for one, and writes no job at all", async () => {
    // AC3. The silent-drop version of this is the dangerous one: the operator
    // believes they exported addresses, they did not, and they act on the file.
    const wide = await asAdminWithCapability(app, ["users:manage", "personal_data:export"]);
    const [personal] = await personalColumns(wide.cookie);
    expect(personal, "the premise: a personal column exists to ask for").toBeTruthy();

    const { cookie } = await asAdminWithCapability(app, ["users:manage"]);
    const res = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie },
      payload: { definitionKey: "people.customers", columns: [personal], reason: "audit" },
    });

    expect(res.statusCode).toBe(403);
    expectError(res, 403);
    // The round trip of a refusal: nothing was queued, so there is no job that
    // would later produce a file with a column silently missing.
    expect(await prisma.transferJob.count()).toBe(0);
  });

  it("takes it for a holder, and persists exactly the columns that were named", async () => {
    const { cookie } = await asAdminWithCapability(app, ["users:manage", "personal_data:export"]);
    const [personal] = await personalColumns(cookie);

    const res = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie },
      payload: {
        definitionKey: "people.customers",
        columns: [personal],
        reason: "  subject access request 41  ",
      },
    });
    expect(res.statusCode).toBe(202);

    const row = await prisma.transferJob.findUniqueOrThrow({
      where: { id: res.json().job.id },
    });
    expect(row.columnKeys).toEqual([personal]);
    expect(row.includesPersonal).toBe(true);
    // AC5: stated, trimmed, and kept — not stored verbatim with the operator's
    // stray whitespace, and not dropped.
    expect(row.reason).toBe("subject access request 41");
  });

  it("🔴 omitting `columns` is not a request for the personal ones", async () => {
    // AC4. The default has to keep working for the majority who hold only the
    // base permission — refusing it would make the ordinary export unusable.
    const { cookie, id } = await asAdminWithCapability(app, ["users:manage"]);
    const personal = await personalColumns(cookie);

    const res = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie },
      payload: { definitionKey: "people.customers" },
    });
    expect(res.statusCode).toBe(202);

    const row = await prisma.transferJob.findUniqueOrThrow({
      where: { id: res.json().job.id },
    });
    const written = row.columnKeys as string[];
    expect(written.length, "the default must not be empty").toBeGreaterThan(0);
    expect(
      written.filter((key) => personal.includes(key)),
      "the default set must carry none of the personal columns",
    ).toEqual([]);
    expect(row.includesPersonal).toBe(false);
    expect(row.reason, "an ordinary export states no reason").toBeNull();
    expect(row.requestedById).toBe(id);
  });

  it("gives a HOLDER the personal columns by default, and then demands the reason", async () => {
    // The other side of AC4, and the consequence worth writing down: for an
    // operator who holds the second capability the DEFAULT export includes
    // personal columns, so the default is the case that needs a reason. An
    // operator who has just been granted the capability finds their existing
    // export request starts failing — with the right message, but it is a
    // change in what a request with an unchanged body does.
    const { cookie } = await asAdminWithCapability(app, ["users:manage", "personal_data:export"]);
    const bare = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie },
      payload: { definitionKey: "people.customers" },
    });
    expect(bare.statusCode).toBe(400);
    expect(await prisma.transferJob.count()).toBe(0);

    const stated = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie },
      payload: { definitionKey: "people.customers", reason: "quarterly compliance review" },
    });
    expect(stated.statusCode).toBe(202);
    const row = await prisma.transferJob.findUniqueOrThrow({
      where: { id: stated.json().job.id },
    });
    expect(row.includesPersonal).toBe(true);
    expect(row.reason).toBe("quarterly compliance review");
  });

  it("refuses a reason where none is required, rather than storing one nobody reads", async () => {
    // AC5's second half. A field that is sometimes recorded and sometimes
    // silently dropped is a field nobody can rely on afterwards.
    const { cookie } = await asAdminWithCapability(app, ["orders:manage"]);
    const res = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie },
      payload: { definitionKey: "commerce.orders", reason: "because I can" },
    });
    expect(res.statusCode).toBe(400);
    expect(await prisma.transferJob.count()).toBe(0);
  });
});

describe("POST /admin/exports/ — the file holds the rows the requester could have listed", () => {
  /**
   * AC1, by COUNT. Content sampling cannot see this: an over-broad export is
   * entirely correct-looking row by row, and only the total is wrong.
   *
   * `commerce.orders` is the vehicle because `Order` is organisation-scoped in
   * `scoped-tables.ts`, so the narrowing the gate resolves reaches a real
   * predicate in a real query. The engine suite's own exporter cannot show
   * this — its source is a synthetic array whose `page()` ignores the scope
   * entirely, so its row count is the same under every scope there is.
   */
  it("🔴 counts only the acting organisation's rows, and counts more when there are more", async () => {
    const other = await prisma.organization.create({
      data: { key: `other-${Date.now()}`, name: "Other" },
    });
    const { cookie, id } = await asAdminWithCapability(app, ["orders:manage"]);

    await paidOrder("O-1", ROOT_ORGANIZATION_ID);
    await paidOrder("O-2", ROOT_ORGANIZATION_ID);
    await paidOrder("O-3", ROOT_ORGANIZATION_ID);
    await paidOrder("X-1", other.id);
    await paidOrder("X-2", other.id);

    const narrow = await runThrough(cookie, id, { definitionKey: "commerce.orders" });
    expect(narrow.status).toBe("READY");
    expect(narrow.rowCount, "the acting organisation's orders, and only those").toBe(3);
    // The premise: there WAS more to take. Without this the assertion above is
    // satisfied by an exporter that is simply broken and returns three rows.
    expect(await prisma.order.count(), "the instance holds more than the file").toBe(5);

    // The control. A fixed number would satisfy the first half too, so the
    // same operator runs the same export again with the same rows moved into
    // reach — if the count follows, it is the scope that decided it.
    await prisma.order.updateMany({
      where: { organizationId: other.id },
      data: { organizationId: ROOT_ORGANIZATION_ID },
    });
    const wide = await runThrough(cookie, id, { definitionKey: "commerce.orders" });
    expect(wide.rowCount, "the same export, once the rows are in reach").toBe(5);
  });

  /**
   * AC2, as far as it goes — and saying how far is the point.
   *
   * The gate resolves `definition.scope.listPermission`, so the rows are the
   * ones the caller could have LISTED rather than the ones their export
   * permission implies. `gate.test.ts` proves that over the predicate, with
   * grants written by hand.
   *
   * 🔴 **This scenario used to assert the opposite, and the inversion is the
   * point.** It read: "no capability in the catalogue can grant a scoped
   * permission at all", and carried the note *"if this ever fails, the scope
   * suffixes became grantable and AC1's record-level half and AC2 can finally
   * be asserted end to end — see #989"*. #989 is done, so it failed, and this
   * is the other side of it.
   *
   * What is asserted now is the thing that was missing: a capability granted
   * with a scope expands to suffixed permissions, and one granted without a
   * scope expands exactly as it always did. The second clause matters as much
   * as the first — an instance that granted nothing new must see no change —
   * and it is the half a test written only to celebrate the fix would omit.
   *
   * The end-to-end narrowing lives in `test/integration/scoped-grants.test.ts`,
   * which proves it through the wire on the entry list; AC2's own separation of
   * the list permission from the export one is still proved over the predicate
   * in `gate.test.ts`.
   */
  it("🔴 a capability granted WITH a scope expands to suffixed permissions (#989)", async () => {
    // The catalogue expansion still emits nothing suffixed on its own: a scope
    // is a property of a GRANT, and `expandAlias` describes a capability.
    const unsuffixed = CAPABILITIES.flatMap((capability) =>
      permissionsForCapabilities([capability])
        .filter((permission) => /:(own|all|all_orgs)$/.test(permission))
        .map((permission) => `${capability} → ${permission}`),
    );
    expect(unsuffixed, "an alias expansion is not where a scope comes from").toEqual([]);

    // And the writer that did not exist: a role granting `users:manage@own`
    // resolves to `users.list:own` on the wire.
    const scoped = await asAdminWithCapability(app, ["users:manage@own"]);
    const grants = await resolvePermissions(scoped.id);
    expect(grants.length, "the grant resolved to nothing at all").toBeGreaterThan(0);
    expect(grants.every((g) => g.endsWith(":own"))).toBe(true);

    // The complement, unchanged from what this file always asserted: an
    // unscoped grant carries no suffix, so nothing moved for an instance that
    // granted nothing new.
    const { id } = await asAdminWithCapability(app, ["orders:manage", "users:manage"]);
    for (const grant of await resolvePermissions(id)) {
      expect(grant, "an unscoped grant carries no scope suffix").not.toMatch(/:(own|all_orgs)$/);
    }
  });
});

describe("GET /admin/exports/jobs — the requester's own history, and nobody else's", () => {
  it("takes its organisation reach from the permission that names the power (#990)", async () => {
    // The generic job list used to resolve `orgScopeFor(actor.grants,
    // "users.list")` — a permission unrelated to transfer jobs — and the reach
    // it produces is the second guard under `requestedById`. An operator with
    // no users permission at all still reads their own history, because the
    // first guard carries it; the second was keyed to the wrong resource and
    // inert only because no suffix is grantable (see the scope test above).
    //
    // It now resolves `supervision.list`, which is the permission the quota
    // read in the same controller already uses for the same question: one
    // operator reading another's export activity. This scenario cannot see the
    // difference — that is the finding, not a gap in it — so what it holds is
    // that the caller still reads their OWN history with no users permission of
    // any kind, which is the behaviour the change must not alter.
    const { cookie, id } = await asAdminWithCapability(app, ["orders:manage"]);
    await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie },
      payload: { definitionKey: "commerce.orders" },
    });

    const listed = await app.inject({
      method: "GET",
      url: "/admin/exports/jobs",
      headers: { cookie },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().total).toBe(1);
    expect(listed.json().jobs[0].definitionKey).toBe("commerce.orders");
    // The row the reach was applied to is this caller's own, so the narrowing
    // changed nothing — which is exactly why the wrong permission is invisible.
    const row = await prisma.transferJob.findFirstOrThrow();
    expect(row.requestedById).toBe(id);
    expect(row.organizationId).toBe(ROOT_ORGANIZATION_ID);
  });

  it("pages within the declared bounds and answers the empty set", async () => {
    const { cookie } = await asAdminWithCapability(app, ["orders:manage"]);
    const empty = await app.inject({
      method: "GET",
      url: "/admin/exports/jobs?page=1&pageSize=20",
      headers: { cookie },
    });
    expect(empty.statusCode).toBe(200);
    expect(empty.json().jobs).toEqual([]);
    expect(empty.json().total).toBe(0);

    for (const _ of [0, 1, 2]) {
      await app.inject({
        method: "POST",
        url: "/admin/exports/",
        headers: { cookie },
        payload: { definitionKey: "commerce.orders" },
      });
    }
    const paged = await app.inject({
      method: "GET",
      url: "/admin/exports/jobs?page=2&pageSize=2",
      headers: { cookie },
    });
    expect(paged.json().jobs).toHaveLength(1);
    expect(paged.json().total).toBe(3);

    const overflow = await app.inject({
      method: "GET",
      url: "/admin/exports/jobs?page=1&pageSize=100000",
      headers: { cookie },
    });
    expect(overflow.statusCode, "an unbounded page size must not be honoured").toBe(400);
  });
});

/** Request, run, and keep the plaintext token the run issued. */
async function runForToken(cookie: string, actorId: string, payload: Record<string, unknown>) {
  const created = await app.inject({
    method: "POST",
    url: "/admin/exports/",
    headers: { cookie },
    payload,
  });
  expect(created.statusCode, created.body.slice(0, 200)).toBe(202);
  const jobId = created.json().job.id as string;
  const result = await runExport(jobId, await engineActor(actorId));
  expect(result.status).toBe("READY");
  return { jobId, token: result.token as string };
}

describe("GET /admin/exports/jobs/{id} — polling one, without it becoming a way to fetch it", () => {
  it("🔴 returns neither the token nor the object key, at any stage of the job", async () => {
    // AC7's other half. A status read is polled every second by an open panel;
    // if it carried the collection credential the binding would be pointless,
    // because the credential would be handed to whoever could read the status.
    const { cookie, id } = await asAdminWithCapability(app, ["orders:manage"]);
    await paidOrder("O-1", ROOT_ORGANIZATION_ID);
    const { jobId, token } = await runForToken(cookie, id, { definitionKey: "commerce.orders" });

    const res = await app.inject({
      method: "GET",
      url: `/admin/exports/jobs/${jobId}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const row = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(row.objectKey, "the premise: there IS an object key to leak").toBeTruthy();

    expect(res.body).not.toContain(token);
    expect(res.body).not.toContain(row.tokenHash!);
    expect(res.body).not.toContain(row.objectKey!);
    for (const key of ["tokenHash", "objectKey", "errorDetail"]) {
      expect(res.body, `the status read must not carry \`${key}\``).not.toContain(key);
    }
    // What it DOES carry, so the assertions above are not passing on an empty body.
    expect(res.json().job.status).toBe("READY");
    expect(res.json().job.rowCount).toBe(1);
    expect(res.json().job.progress).toBeGreaterThanOrEqual(0);
    expect(res.json().job.progress).toBeLessThanOrEqual(100);
  });

  it("🔴 the audit records the count and the personal flag, and none of the values", async () => {
    // AC12, against a recognisably unique value: an assertion over a generic
    // fixture cannot tell "the audit carries no data" from "the data happened
    // to look like everything else".
    const NEEDLE = `zqx-${Date.now()}-unmistakable@subject.test`;
    await prisma.user.create({ data: { email: NEEDLE, role: "CUSTOMER" } });

    const { cookie, id } = await asAdminWithCapability(app, [
      "users:manage",
      "personal_data:export",
    ]);
    const { jobId } = await runForToken(cookie, id, {
      definitionKey: "people.customers",
      reason: "subject access request",
    });

    const row = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(row.includesPersonal, "the premise: this export took a person's columns").toBe(true);
    expect(row.rowCount, "the premise: it took rows").toBeGreaterThan(0);

    const entries = await prisma.auditLog.findMany({ where: { targetId: jobId } });
    expect(entries.length, "request and completion are separate entries").toBeGreaterThan(0);
    const serialised = JSON.stringify(entries);
    expect(serialised, "the audit must not carry an exported value").not.toContain(NEEDLE);
    expect(
      entries.some((entry) => JSON.stringify(entry.metadata).includes("includesPersonal")),
      "the audit must say whether a person's columns were taken",
    ).toBe(true);
  });
});

describe("POST /admin/exports/jobs/{id}/cancel — a cancelled export leaves nothing behind", () => {
  it("🔴 leaves no token and no object, so there is nothing for a link to serve", async () => {
    // AC9. The engine suite asserts the failure path at the SERVICE and then
    // reads the status endpoint; what is missing there is the download
    // attempt, so "downloads nothing" was stated in a title and never asked of
    // the route. A job that never reached READY holds no token at all, which
    // is the structural form of the guarantee: there is no credential to
    // present, not merely a refusal if you present one.
    const { cookie } = await asAdminWithCapability(app, ["orders:manage"]);
    const created = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie },
      payload: { definitionKey: "commerce.orders" },
    });
    const jobId = created.json().job.id as string;

    const cancelled = await app.inject({
      method: "POST",
      url: `/admin/exports/jobs/${jobId}/cancel`,
      headers: { cookie },
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().cancelled).toBe(true);

    // The round trip, in the database rather than in the response.
    const row = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(row.cancelRequestedAt).not.toBeNull();
    expect(row.tokenHash, "a cancelled job holds no collection credential").toBeNull();
    expect(row.objectKey, "and no object was written").toBeNull();
    expect(objects.size, "nothing reached storage").toBe(0);
  });
});

describe("GET /admin/exports/download/{token} — the link is the operator's, not the file's", () => {
  it("serves the finished file to its requester, as an attachment that is never cached", async () => {
    const { cookie, id } = await asAdminWithCapability(app, ["orders:manage"]);
    await paidOrder("O-1", ROOT_ORGANIZATION_ID);
    const { token } = await runForToken(cookie, id, { definitionKey: "commerce.orders" });

    const res = await app.inject({
      method: "GET",
      url: `/admin/exports/download/${token}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(String(res.headers["content-disposition"])).toContain("attachment");
    expect(String(res.headers["cache-control"])).toBe("private, no-store");
    expect(res.rawPayload.length, "the body is the file, not an empty stream").toBeGreaterThan(0);
  });

  it("🔴 stores the token as its SHA-256, so a leaked row cannot fetch the file", async () => {
    // AC7. `tokenHash !== token` is the weak form of this — a truncation or a
    // reversible encoding satisfies it. What has to hold is that the column is
    // a one-way digest of that exact token, and that the token itself is
    // nowhere on the row.
    const { cookie, id } = await asAdminWithCapability(app, ["orders:manage"]);
    await paidOrder("O-1", ROOT_ORGANIZATION_ID);
    const { jobId, token } = await runForToken(cookie, id, { definitionKey: "commerce.orders" });

    const row = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(row.tokenHash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(JSON.stringify(row), "the plaintext token is stored nowhere").not.toContain(token);
  });

  it("🔴 refuses the same link presented by another operator", async () => {
    // AC6, and the whole difference between a signed link and a long one.
    const owner = await asAdminWithCapability(app, ["orders:manage"]);
    const stranger = await asAdminWithCapability(app, ["orders:manage"]);
    await paidOrder("O-1", ROOT_ORGANIZATION_ID);
    const { token } = await runForToken(owner.cookie, owner.id, {
      definitionKey: "commerce.orders",
    });

    const mine = await app.inject({
      method: "GET",
      url: `/admin/exports/download/${token}`,
      headers: { cookie: owner.cookie },
    });
    expect(mine.statusCode, "the premise: the link works for its requester").toBe(200);

    const theirs = await app.inject({
      method: "GET",
      url: `/admin/exports/download/${token}`,
      headers: { cookie: stranger.cookie },
    });
    expect(theirs.statusCode).toBe(403);
  });

  it("🔴 says EXPIRED only for an expiry, and answers everything else identically", async () => {
    // AC8. Telling "not yours" apart from "never existed" is how a token space
    // gets probed: a prober who can distinguish the two learns which tokens
    // are real. So the three refusals are compared BYTE for byte rather than
    // by status code, which would not notice a differing message.
    const owner = await asAdminWithCapability(app, ["orders:manage"]);
    const stranger = await asAdminWithCapability(app, ["orders:manage"]);
    await paidOrder("O-1", ROOT_ORGANIZATION_ID);
    const { jobId, token } = await runForToken(owner.cookie, owner.id, {
      definitionKey: "commerce.orders",
    });

    const get = (cookie: string, value: string) =>
      app.inject({
        method: "GET",
        url: `/admin/exports/download/${value}`,
        headers: { cookie },
      });

    const wrongOperator = await get(stranger.cookie, token);
    const neverWas = await get(owner.cookie, "n".repeat(43));
    // A cancelled job holds no token, so presenting one for it IS the
    // never-existed case — which is the guarantee stated as a fact about the
    // data rather than as a branch in the resolver.
    const cancelledJob = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie: owner.cookie },
      payload: { definitionKey: "commerce.orders" },
    });
    await app.inject({
      method: "POST",
      url: `/admin/exports/jobs/${cancelledJob.json().job.id}/cancel`,
      headers: { cookie: owner.cookie },
    });
    const afterCancel = await get(owner.cookie, "c".repeat(43));

    expect(wrongOperator.statusCode).toBe(403);
    expect(neverWas.statusCode).toBe(403);
    expect(afterCancel.statusCode).toBe(403);
    expect(neverWas.body, "a wrong operator must look like a token that never was").toBe(
      wrongOperator.body,
    );
    expect(afterCancel.body, "and so must a job that produced no file").toBe(wrongOperator.body);

    // The one refusal that is allowed to differ, and must: an operator whose
    // link has aged out needs to know the file is gone rather than that they
    // are looking at the wrong thing.
    await prisma.transferJob.update({
      where: { id: jobId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const expired = await get(owner.cookie, token);
    expect(expired.statusCode).toBe(404);
    expectError(expired, 404);
    expect(expired.body).not.toBe(wrongOperator.body);
  });

  it("records the collection as its own audit entry, separate from the request", async () => {
    // An export downloaded three times is three disclosures of the same file,
    // and an entry on the request alone could not say that.
    const { cookie, id } = await asAdminWithCapability(app, ["orders:manage"]);
    await paidOrder("O-1", ROOT_ORGANIZATION_ID);
    const { jobId, token } = await runForToken(cookie, id, { definitionKey: "commerce.orders" });

    for (const _ of [0, 1]) {
      const res = await app.inject({
        method: "GET",
        url: `/admin/exports/download/${token}`,
        headers: { cookie },
      });
      expect(res.statusCode).toBe(200);
    }

    const downloads = await prisma.auditLog.findMany({
      where: { targetId: jobId, action: AuditAction.TransferDownloaded },
    });
    expect(downloads).toHaveLength(2);
  });
});

describe("GET /admin/exports/jobs/{id}/download — a file the worker built can be collected (F-249)", () => {
  /** Requested through the panel's own endpoint and built by the WORKER's function. */
  async function builtByTheWorker(cookie: string) {
    const created = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie },
      payload: { definitionKey: "commerce.orders" },
    });
    expect(created.statusCode, created.body.slice(0, 200)).toBe(202);
    const jobId = created.json().job.id as string;
    // The worker is the only runner a panel export has, and it keeps no token:
    // the row has a hash, the job answer has none, and download was by token.
    await runTransferJob({ jobId });
    const row = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(row.status, "the premise: the worker built it").toBe("READY");
    return jobId;
  }

  /** Asked for by an operator acting in `shop`, and handed to the worker. */
  async function askedIn(headers: Record<string, string>) {
    const res = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers,
      payload: { definitionKey: "commerce.orders" },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(202);
    return res.json().job.id as string;
  }
  const jobOf = (id: string) => prisma.transferJob.findUniqueOrThrow({ where: { id } });

  it("🔴 builds the file of somebody an organisation invited, who holds nothing at the root", async () => {
    const shop = await prisma.organization.create({ data: { key: "shop", name: "Shop" } });
    await paidOrder("O-IN", shop.id);
    await paidOrder("O-OUT", ROOT_ORGANIZATION_ID);
    const { headers } = await asOperatorIn(app, shop, ["orders:manage"]);
    const jobId = await askedIn(headers);
    await runTransferJob({ jobId });
    expect(await jobOf(jobId)).toMatchObject({ status: "READY", rowCount: 1 });
  });

  it("🔴 builds nothing for somebody who left the organisation meanwhile, whatever they hold at the root", async () => {
    const shop = await prisma.organization.create({ data: { key: "shop", name: "Shop" } });
    await paidOrder("O-IN", shop.id);
    const { headers, id } = await asOperatorIn(app, shop, ["orders:manage"], { allOrgs: true });
    const jobId = await askedIn(headers);
    await prisma.membership.deleteMany({ where: { userId: id, organizationId: shop.id } });
    await expect(runTransferJob({ jobId })).rejects.toThrow();
    expect(await jobOf(jobId)).toMatchObject({
      status: "FAILED",
      objectKey: null,
      errorKey: "transfer.export_forbidden",
    });
  });

  it("🔴 keeps the file to the organisation it was asked in, whatever its requester reaches at the root", async () => {
    const shop = await prisma.organization.create({ data: { key: "shop", name: "Shop" } });
    await paidOrder("O-IN", shop.id);
    await paidOrder("O-OUT", ROOT_ORGANIZATION_ID);
    const { headers, id } = await asOperatorIn(app, shop, ["orders:manage"]);
    const wide = await asAdminWithCapability(app, ["orders:manage@all_orgs"]);
    const { roleId } = await prisma.roleAssignment.findFirstOrThrow({ where: { userId: wide.id } });
    await prisma.roleAssignment.create({ data: { userId: id, roleId } });
    const jobId = await askedIn(headers);
    await runTransferJob({ jobId });
    expect(await jobOf(jobId)).toMatchObject({ status: "READY", rowCount: 1 });
  });

  const collect = (cookie: string, jobId: string) =>
    app.inject({
      method: "GET",
      url: `/admin/exports/jobs/${jobId}/download`,
      headers: { cookie },
    });

  it("🔴 serves the file to its requester, as an attachment never cached, and audits the collection", async () => {
    const { cookie, id } = await asAdminWithCapability(app, ["orders:manage"]);
    await paidOrder("O-249", ROOT_ORGANIZATION_ID);
    const jobId = await builtByTheWorker(cookie);

    const res = await collect(cookie, jobId);

    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(String(res.headers["content-disposition"])).toContain("attachment");
    expect(String(res.headers["cache-control"])).toBe("private, no-store");
    expect(res.body).toContain("O-249");
    const collected = await prisma.auditLog.count({
      where: { action: AuditAction.TransferDownloaded, targetId: jobId, actorId: id },
    });
    expect(collected, "each collection is a disclosure of its own").toBe(1);
  });

  it("🔴 a file with personal columns is not sent while the collection cannot be recorded", async () => {
    const { cookie } = await asAdminWithCapability(app, ["orders:manage"]);
    await paidOrder("O-251", ROOT_ORGANIZATION_ID);
    const jobId = await builtByTheWorker(cookie);
    for (const includesPersonal of [true, false]) {
      await prisma.transferJob.update({ where: { id: jobId }, data: { includesPersonal } });
      const lost = vi
        .spyOn(prisma.auditLog, "create")
        .mockRejectedValueOnce(new Error("the row is lost"));
      const res = await collect(cookie, jobId);
      lost.mockRestore();
      expect(res.body.includes("O-251")).toBe(!includesPersonal);
      if (includesPersonal) {
        expect(expectError(res, 503).key).toBe("transfer.download_not_recorded");
      }
    }
  });

  it("🔴 is the requester's alone: another operator's job is the 404 an unknown id gets", async () => {
    const owner = await asAdminWithCapability(app, ["orders:manage"]);
    const stranger = await asAdminWithCapability(app, ["orders:manage"]);
    await paidOrder("O-250", ROOT_ORGANIZATION_ID);
    const jobId = await builtByTheWorker(owner.cookie);
    expect(
      (await collect(owner.cookie, jobId)).statusCode,
      "the premise: its owner collects it",
    ).toBe(200);

    const theirs = await collect(stranger.cookie, jobId);
    const never = await collect(stranger.cookie, "cmxnotajob0000000000000000");

    expect(theirs.statusCode).toBe(404);
    expect(theirs.body, "not yours and never existed cannot be told apart").toBe(never.body);
  });

  it("refuses a job that is not finished, and says EXPIRED once its file has aged out", async () => {
    const { cookie } = await asAdminWithCapability(app, ["orders:manage"]);
    await paidOrder("O-251", ROOT_ORGANIZATION_ID);
    const queued = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie },
      payload: { definitionKey: "commerce.orders" },
    });
    const early = await collect(cookie, queued.json().job.id);
    expect(early.statusCode).toBe(403);
    expect(early.json().error.key).toBe("transfer.download_refused");

    const jobId = await builtByTheWorker(cookie);
    await prisma.transferJob.update({
      where: { id: jobId },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });
    const late = await collect(cookie, jobId);
    expect(late.statusCode).toBe(404);
    expect(late.json().error.key).toBe("transfer.download_expired");
  });
});
