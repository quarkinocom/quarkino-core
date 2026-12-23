import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import { parseCsv } from "../helpers/csv.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { Capability } from "../../src/services/authz/capabilities.js";

/**
 * The concrete exporters (M42 T42.3a, T42.3c).
 *
 * Two properties dominate here and both are about what a file quietly gets
 * WRONG rather than about whether one is produced:
 *
 *  - the personal columns are absent for an operator who may not take them,
 *    and the export still succeeds with the rest (T42.3a AC1) — a refusal here
 *    would make the ordinary customer count unusable for everybody without the
 *    second permission;
 *  - the aggregates do not become an N+1 (AC4), asserted by COUNTING queries,
 *    because a count does not move with the machine and a timing does.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const objects = new Map<string, Buffer>();
const storage = {
  put: async ({ body, key }: { body: Buffer; key?: string }) => {
    objects.set(key ?? "media/0.bin", body);
    return key ?? "media/0.bin";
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

vi.mock("../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { runExport } = await import("../../src/services/export/export.service.js");
const { resolvePermissions } = await import("../../src/services/authz/permission-resolver.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { UTF8_BOM } = await import("../../src/lib/spreadsheet/csv-writer.js");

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

let roleSequence = 0;

/**
 * An admin holding EXACTLY these capabilities.
 *
 * `asAdmin` picks the least-privileged SYSTEM role granting what is asked, and
 * the least-privileged role granting `users:manage` is `super_admin` — which
 * also holds `personal_data:export`. Every "without the capability" assertion
 * made through it would pass without the capability being why, which is the
 * failure mode a separable capability is most vulnerable to.
 */
async function operator(capabilities: Capability[]) {
  roleSequence += 1;
  const key = `m42_def_role_${process.pid}_${roleSequence}`;
  const role = await prisma.role.create({
    data: {
      key,
      name: key,
      level: 50,
      sortOrder: 500,
      capabilities: { create: capabilities.map((capability) => ({ capability })) },
    },
  });
  const user = await prisma.user.create({
    data: {
      email: `${key}@actors.test`,
      role: "ADMIN",
      emailVerifiedAt: new Date(),
      roleAssignments: { create: { roleId: role.id } },
    },
  });
  await invalidateUser(user.id);
  return {
    cookie: `access_token=${app.jwt.sign({ userId: user.id })}`,
    id: user.id,
    actor: {
      id: user.id,
      organizationId: ROOT_ORGANIZATION_ID,
      grants: await resolvePermissions(user.id),
    },
  };
}

/** Request an export, run it, and read back the file it produced. */
async function exportToText(
  who: Awaited<ReturnType<typeof operator>>,
  body: Record<string, unknown>,
): Promise<{ status: number; text: string; header: string[]; rows: string[][] }> {
  const created = await app.inject({
    method: "POST",
    url: "/admin/exports/",
    headers: { cookie: who.cookie },
    payload: body,
  });
  if (created.statusCode !== 202)
    return { status: created.statusCode, text: "", header: [], rows: [] };

  await runExport(created.json().job.id, who.actor);
  const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: created.json().job.id } });
  const text = (objects.get(job.objectKey!) ?? Buffer.alloc(0)).toString("utf8");
  // Parsed, not split on commas: the corpora carry cells that contain one, and
  // a naive split shifts every column index after it.
  const parsed = parseCsv(text.slice(UTF8_BOM.length));
  return { status: 202, text, header: parsed[0] ?? [], rows: parsed.slice(1) };
}

async function customer(email: string, extra: Record<string, unknown> = {}) {
  return prisma.user.create({
    data: {
      email,
      role: "CUSTOMER",
      firstName: "Given",
      lastName: "Family",
      // Unique per customer: `phone` carries a unique index, and two fixtures
      // sharing one would fail as a collision rather than as anything the
      // export did.
      phone: `+39${Math.floor(Math.random() * 1e9)}`,
      ...extra,
    },
  });
}

describe("the customer export gates its personal columns (T42.3a AC1)", () => {
  it("omits them for an operator without the capability, and still succeeds", async () => {
    const who = await operator(["users:manage"]);
    await customer("one@example.test");

    const file = await exportToText(who, { definitionKey: "people.customers" });

    expect(file.status).toBe(202);
    // The account's SHAPE is there; who it belongs to is not.
    expect(file.header).toContain("Registered at");
    expect(file.header).toContain("Orders");
    expect(file.header).not.toContain("Email");
    expect(file.header).not.toContain("First name");
    expect(file.text).not.toContain("one@example.test");
  });

  it("includes them for a holder of the capability, with a stated reason", async () => {
    const who = await operator(["users:manage", "personal_data:export"]);
    await customer("two@example.test");

    const file = await exportToText(who, {
      definitionKey: "people.customers",
      reason: "quarterly reconciliation with the CRM",
    });

    expect(file.header).toContain("Email");
    expect(file.text).toContain("two@example.test");
  });

  it("refuses a holder who names a personal column and gives no reason", async () => {
    const who = await operator(["users:manage", "personal_data:export"]);
    const res = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie: who.cookie },
      payload: { definitionKey: "people.customers", columns: ["createdAt", "email"] },
    });
    expect(res.statusCode).toBe(400);
  });

  it("refuses a NON-holder who names a personal column, rather than dropping it", async () => {
    const who = await operator(["users:manage"]);
    const res = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie: who.cookie },
      payload: { definitionKey: "people.customers", columns: ["createdAt", "email"] },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("customer aggregates and consent (T42.3a AC3, AC4)", () => {
  it("reports consent including an UNSUBSCRIBED customer, and `none` for no record", async () => {
    const who = await operator(["users:manage"]);
    const gone = await customer("gone@example.test");
    await customer("never@example.test");
    await prisma.newsletterSubscriber.create({
      data: { email: gone.email!, userId: gone.id, consentStatus: "UNSUBSCRIBED" },
    });

    const file = await exportToText(who, { definitionKey: "people.customers" });
    const consent = file.header.indexOf("Newsletter consent");
    const values = file.rows
      .filter((row) => row.length === file.header.length)
      .map((row) => row[consent]);

    // A refusal is a recorded decision, not an absent row. Showing only
    // subscribers would be evidence for a claim nobody can check later.
    expect(values).toContain("UNSUBSCRIBED");
    expect(values).toContain("none");
  });

  /**
   * AC4, asserted by counting statements.
   *
   * The aggregates are where a streaming export quietly becomes an N+1: the
   * flat-memory guarantee survives and the runtime does not. A per-customer
   * query would make this grow with the page; a `groupBy` does not.
   */
  it("reads its aggregates once per PAGE, not once per customer", async () => {
    const who = await operator(["users:manage"]);
    for (let index = 0; index < 12; index += 1) await customer(`agg-${index}@example.test`);

    // The aggregate read itself, counted. A statement counter would need the
    // client's query log, which this build does not enable; spying on the call
    // asserts the same property more directly — one `groupBy` for the page,
    // whatever the page holds.
    const spy = vi.spyOn(prisma.order, "groupBy");
    await exportToText(who, { definitionKey: "people.customers" });
    const withTwelve = spy.mock.calls.length;

    for (let index = 12; index < 60; index += 1) await customer(`agg-${index}@example.test`);
    spy.mockClear();
    await exportToText(who, { definitionKey: "people.customers" });
    const withSixty = spy.mock.calls.length;

    // One page either way — the batch is 500 — so ONE aggregate read either
    // way. A per-customer implementation would be 12 and then 60.
    expect(withTwelve).toBe(1);
    expect(withSixty).toBe(1);
    spy.mockRestore();
  });
});

describe("the price export is the importer's column contract (T42.3c)", () => {
  async function pricedProduct(slug: string, amountMinor: number) {
    // Created here rather than taken from a seed: `resetDatabase` truncates
    // content types, so a `findFirst` would be null and the failure would read
    // as a broken exporter rather than as a missing fixture.
    const type = await prisma.contentType.upsert({
      where: { key: "m42_product" },
      update: {},
      create: { key: "m42_product", name: "M42 product", kind: "COLLECTION" },
    });
    await prisma.currency.upsert({
      where: { code: "EUR" },
      update: {},
      create: { code: "EUR", name: "Euro", symbol: "EUR" },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: slug,
        slug,
        organizationId: ROOT_ORGANIZATION_ID,
        status: "PUBLISHED",
        data: {},
      },
    });
    await prisma.entryPrice.create({
      data: { entryId: entry.id, currencyCode: "EUR", amountMinor },
    });
    return entry;
  }

  it("writes amounts as MINOR UNITS, unformatted and unguarded", async () => {
    const who = await operator(["content:manage"]);
    await pricedProduct("m42-widget", 123400);

    const file = await exportToText(who, { definitionKey: "catalog.prices" });
    const amount = file.header.indexOf("Amount (minor units)");
    const row = file.rows.find((cells) => cells[0] === "m42-widget");

    // `123400`, not `1234.00` and not `'1234.00`. A formatted decimal is what a
    // spreadsheet reformats; a guarded cell is what stops it summing.
    expect(row?.[amount]).toBe("123400");
  });

  it("declares exactly the columns the importer will expect", async () => {
    const { PRICE_COLUMNS } =
      await import("../../src/services/export/definitions/prices.export.js");
    const who = await operator(["content:manage"]);
    await pricedProduct("m42-contract", 100);

    const file = await exportToText(who, { definitionKey: "catalog.prices" });

    // The FILE's header against the shared array. T42.3d reads the same array,
    // so this is what makes "the export's columns are exactly the importer's"
    // true by construction rather than by two lists agreeing.
    expect(file.header).toEqual(PRICE_COLUMNS.map((column) => column.label));
  });

  it("leaves the price-list cell empty for a base price, which is a third state", async () => {
    const who = await operator(["content:manage"]);
    await pricedProduct("m42-base", 500);

    const file = await exportToText(who, { definitionKey: "catalog.prices" });
    const list = file.header.indexOf("Price list");
    const row = file.rows.find((cells) => cells[0] === "m42-base");

    expect(row?.[list]).toBe("");
  });

  it("carries no personal column, so it needs no reason and no second capability", async () => {
    const { pricesExport } = await import("../../src/services/export/definitions/prices.export.js");
    expect(pricesExport.personalColumnPermission).toBeUndefined();
  });
});
