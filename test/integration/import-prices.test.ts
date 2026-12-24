import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import { snapshotDatabase, snapshotDiff } from "../helpers/db-snapshot.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { Capability } from "../../src/services/authz/capabilities.js";

/**
 * The price importer (M42 T42.3d).
 *
 * **AC1 is the headline and it is a real round trip.** It exports through the
 * actual export engine, feeds the produced bytes straight back through the
 * actual import engine, and expects nothing to change. It is worth more than
 * the rest of this file put together: if formatting, coercion, minor units or
 * the column pairing were corrupting a value anywhere, this is where it shows —
 * and it shows as a diff rather than as a theory.
 *
 * **AC6's honest state is recorded below rather than claimed.** The preview
 * reports the STORED figure. Showing the resolved effect through campaigns and
 * customer groups needs a per-buyer-context resolution the preview phase has no
 * shape for, and inventing one here would be a second pricing engine. The test
 * that would prove it is written and skipped, linked to a follow-up, so the gap
 * is visible in the suite rather than only in a document.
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
  delete: async (key: string) => void objects.delete(key),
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
const { getImporter } = await import("../../src/services/import/registry.js");
const { parseImportFile } = await import("../../src/services/import/parse-file.js");
const { previewImport } = await import("../../src/services/import/preview.js");
const { applyImport } = await import("../../src/services/import/apply.js");
const { resolveExportScope } = await import("../../src/services/export/gate.js");
const { getExporter } = await import("../../src/services/export/registry.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { PREVIEW_SAMPLE_SIZE } = await import("../../src/services/import/preview.js");
const { ensureImplicitUnit } =
  await import("../../src/repositories/catalog/product-unit.repository.js");

let app: FastifyInstance;
let roleSequence = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  objects.clear();
});

async function operator(capabilities: Capability[]) {
  roleSequence += 1;
  const key = `m42_price_role_${process.pid}_${roleSequence}`;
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

async function currency(code: string, minorUnit: number) {
  await prisma.currency.upsert({
    where: { code },
    update: { minorUnit },
    create: { code, name: code, symbol: code, minorUnit },
  });
}

async function pricedProduct(
  slug: string,
  amountMinor: number,
  code = "EUR",
  organizationId = ROOT_ORGANIZATION_ID,
) {
  const type = await prisma.contentType.upsert({
    where: { key: "m42_price_product" },
    update: {},
    create: { key: "m42_price_product", name: "M42 product", kind: "COLLECTION" },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: slug,
      slug,
      organizationId,
      status: "PUBLISHED",
      data: {},
    },
  });
  await prisma.entryPrice.create({
    data: { entryId: entry.id, currencyCode: code, amountMinor },
  });
  return entry;
}

/** Export prices through the real engine and hand back the bytes it wrote. */
async function exportPrices(who: Awaited<ReturnType<typeof operator>>): Promise<Buffer> {
  const created = await app.inject({
    method: "POST",
    url: "/admin/exports/",
    headers: { cookie: who.cookie },
    payload: { definitionKey: "catalog.prices" },
  });
  expect(created.statusCode).toBe(202);
  await runExport(created.json().job.id, who.actor);
  const job = await prisma.transferJob.findUniqueOrThrow({
    where: { id: created.json().job.id },
  });
  return objects.get(job.objectKey!) ?? Buffer.alloc(0);
}

/** Run a buffer through the import engine as the given operator. */
async function importPrices(
  who: Awaited<ReturnType<typeof operator>>,
  bytes: Buffer,
  mode: "all_or_nothing" | "best_effort" = "best_effort",
) {
  const importer = getImporter("catalog.prices")!;
  const exporter = getExporter("catalog.prices")!;
  const context = { scope: resolveExportScope(exporter, who.actor), now: new Date() };
  const parsed = await parseImportFile(bytes, "csv", importer);
  const preview = await previewImport(importer, parsed, context);
  const result = await applyImport(importer, parsed, context, { mode });
  return { parsed, preview, result };
}

describe("AC1 — a price export re-imported UNMODIFIED changes nothing", () => {
  it("round-trips through both real engines with zero updates", async () => {
    const who = await operator(["content:manage"]);
    await currency("EUR", 2);
    await pricedProduct("m42-widget", 123400);
    await pricedProduct("m42-gadget", 999);

    const exported = await exportPrices(who);
    expect(exported.length).toBeGreaterThan(0);

    const { preview, result } = await importPrices(who, exported);

    // AC1's own words: "the preview reports zero updates". Asserted directly,
    // because this is the half the first implementation failed — it reported
    // every row as an update, which would tell an operator that re-importing an
    // untouched export will change their whole catalogue.
    expect(preview.counts).toEqual({ create: 0, update: 0, skip: 2, error: 0 });
    // ...and applying it changes nothing, which is a stronger statement than
    // "the values match": every row is a SKIP, so the ledger stays empty and a
    // repriced catalogue is not rewritten with identical data.
    expect(result.counts).toEqual({ created: 0, updated: 0, skipped: 2, failed: 0 });
    expect(result.touched).toEqual([]);
  });

  it("survives a currency with NO minor unit, where 'cents' is wrong (AC7)", async () => {
    const who = await operator(["content:manage"]);
    await currency("JPY", 0);
    await pricedProduct("m42-yen", 5000, "JPY");

    const { result } = await importPrices(who, await exportPrices(who));
    expect(result.counts).toEqual({ created: 0, updated: 0, skipped: 1, failed: 0 });
  });
});

describe("AC2 — a changed amount previews old versus new and applies exactly that row", () => {
  it("updates only the row that changed", async () => {
    const who = await operator(["content:manage"]);
    await currency("EUR", 2);
    await pricedProduct("m42-widget", 123400);
    await pricedProduct("m42-gadget", 999);

    const exported = (await exportPrices(who)).toString("utf8");
    const edited = Buffer.from(exported.replace(",123400,", ",111100,"), "utf8");

    const { preview, result } = await importPrices(who, edited);
    // One row edited of two. The preview distinguishes the update from the
    // untouched row, which it could not do while it inferred the action from
    // the match — that inference is what made an unmodified round trip preview
    // as "every row will be updated".
    expect(preview.counts.update).toBe(1);
    expect(preview.counts.skip).toBe(1);
    expect(result.counts).toEqual({ created: 0, updated: 1, skipped: 1, failed: 0 });

    const widget = await prisma.entry.findFirstOrThrow({ where: { slug: "m42-widget" } });
    const price = await prisma.entryPrice.findFirstOrThrow({ where: { entryId: widget.id } });
    expect(price.amountMinor).toBe(111100);
  });

  it("states one commerce.price.changed per product, naming its currencies and no amount", async () => {
    const who = await operator(["content:manage"]);
    await currency("EUR", 2);
    await currency("USD", 2);
    const widget = await pricedProduct("m42-widget", 123400);
    await prisma.entryPrice.create({
      data: { entryId: widget.id, currencyCode: "USD", amountMinor: 130000 },
    });
    await pricedProduct("m42-gadget", 999);
    await prisma.domainEventOutbox.deleteMany();

    const exported = (await exportPrices(who)).toString("utf8");
    const edited = Buffer.from(
      exported.replace(",123400,", ",111100,").replace(",130000,", ",120000,"),
      "utf8",
    );
    // Best-effort commits row by row, which is the harder case for "one per product".
    const { result } = await importPrices(who, edited, "best_effort");
    expect(result.counts.updated).toBe(2);

    const stated = await prisma.domainEventOutbox.findMany({
      where: { eventKey: "commerce.price.changed" },
    });
    expect(stated.map((row) => row.payload)).toEqual([
      {
        entryId: widget.id,
        organizationId: ROOT_ORGANIZATION_ID,
        slug: "m42-widget",
        currencies: ["EUR", "USD"],
      },
    ]);
  });
});

describe("🔴 F-194 — a price lands on the entry the reference names in ITS type and language", () => {
  const HEADER =
    "reference,typeKey,locale,productUnit,priceList,currency,amountMinor,compareAtMinor,validFrom,validTo";

  /** An entry in a given type and language, priced, in the root organisation. */
  async function twin(typeKey: string, locale: string, slug = "twin", amountMinor = 1000) {
    const type = await prisma.contentType.upsert({
      where: { key: typeKey },
      update: {},
      create: { key: typeKey, name: typeKey, kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: `${slug} ${locale}`,
        slug,
        locale,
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

  /** Every price in the database, as `type/locale/slug → amount`, so a stray write shows. */
  async function amounts() {
    const rows = await prisma.entryPrice.findMany({
      include: { entry: { include: { contentType: true } } },
    });
    return Object.fromEntries(
      rows.map((row) => [
        `${row.entry.contentType.key}/${row.entry.locale}/${row.entry.slug}`,
        row.amountMinor,
      ]),
    );
  }

  const csv = (...rows: string[]) => Buffer.from(`\ufeff${HEADER}\r\n${rows.join("\r\n")}\r\n`);

  it("🔴 exports the type and the language beside the reference", async () => {
    const who = await operator(["content:manage"]);
    await currency("EUR", 2);
    await twin("f194_a", "fa");

    const exported = (await exportPrices(who)).toString("utf8").replace(/^\ufeff/, "");
    const [header, line] = exported.split(/\r?\n/);
    expect(header).toContain("Content type");
    expect(header).toContain("Language");
    expect(line).toContain("twin");
    expect(line).toContain("f194_a");
    expect(line).toContain("fa");
  });

  it("🔴 refuses a reference that names several entries, and writes nothing", async () => {
    const who = await operator(["content:manage"]);
    await currency("EUR", 2);
    await twin("f194_a", "en");
    await twin("f194_a", "fa");
    await twin("f194_b", "en");
    const before = await amounts();

    const { preview, result } = await importPrices(who, csv("twin,,,,,EUR,5000,,,"));

    expect(preview.counts).toEqual({ create: 0, update: 0, skip: 0, error: 1 });
    expect(preview.samples.error[0]!.errors![0]).toMatchObject({
      column: "reference",
      key: "transfer.import.price.ambiguous_reference",
    });
    expect(result.counts).toEqual({ created: 0, updated: 0, skipped: 0, failed: 1 });
    expect(await amounts(), "no entry was priced").toEqual(before);
  });

  it("🔴 prices only the entry the type and language name", async () => {
    const who = await operator(["content:manage"]);
    await currency("EUR", 2);
    await twin("f194_a", "en");
    await twin("f194_a", "fa");
    await twin("f194_b", "fa");

    const { result } = await importPrices(who, csv("twin,f194_a,fa,,,EUR,5000,,,"));

    expect(result.counts).toEqual({ created: 0, updated: 1, skipped: 0, failed: 0 });
    expect(await amounts()).toEqual({
      "f194_a/en/twin": 1000,
      "f194_a/fa/twin": 5000,
      "f194_b/fa/twin": 1000,
    });
  });

  it("🔴 an export of entries that share a slug re-imports unmodified as no change", async () => {
    const who = await operator(["content:manage"]);
    await currency("EUR", 2);
    await twin("f194_a", "en", "twin", 1000);
    await twin("f194_a", "fa", "twin", 2000);
    await twin("f194_b", "en", "twin", 3000);
    const before = await amounts();

    const { preview, result } = await importPrices(who, await exportPrices(who));

    expect(preview.counts).toEqual({ create: 0, update: 0, skip: 3, error: 0 });
    expect(result.counts).toEqual({ created: 0, updated: 0, skipped: 3, failed: 0 });
    expect(await amounts()).toEqual(before);
  });

  it("still takes a file without the two columns when the reference names one entry", async () => {
    const who = await operator(["content:manage"]);
    await currency("EUR", 2);
    await twin("f194_a", "en", "only-one");

    const legacy = Buffer.from(
      "reference,productUnit,priceList,currency,amountMinor,compareAtMinor,validFrom,validTo\r\nonly-one,,,EUR,7000,,,\r\n",
    );
    const { result } = await importPrices(who, legacy);

    expect(result.counts).toEqual({ created: 0, updated: 1, skipped: 0, failed: 0 });
    expect(await amounts()).toEqual({ "f194_a/en/only-one": 7000 });
  });

  /** An entry with a price, in an organisation of its own. */
  async function twinIn(organizationId: string, typeKey: string, locale: string, slug: string) {
    const type = await prisma.contentType.upsert({
      where: { key: typeKey },
      update: {},
      create: { key: typeKey, name: typeKey, kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: `${slug} ${locale}`,
        slug,
        locale,
        organizationId,
        status: "PUBLISHED",
        data: {},
      },
    });
    await prisma.entryPrice.create({
      data: { entryId: entry.id, currencyCode: "EUR", amountMinor: 1000 },
    });
    return entry;
  }

  const legacyCsv = (...rows: string[]) =>
    Buffer.from(
      `reference,productUnit,priceList,currency,amountMinor,compareAtMinor,validFrom,validTo\r\n${rows.join("\r\n")}\r\n`,
    );

  it("🔴 F-194 — a twin in another organisation does not make a legacy row ambiguous", async () => {
    const who = await operator(["content:manage"]);
    await currency("EUR", 2);
    const other = await prisma.organization.create({
      data: { name: "Other shop", key: `f194-other-${process.pid}` },
    });
    const mine = await twinIn(ROOT_ORGANIZATION_ID, "f194_a", "en", "shared-slug");
    // Same slug and language; the unique key spans the type, so theirs sits in another type.
    const theirs = await twinIn(other.id, "f194_b", "en", "shared-slug");

    const { preview, result } = await importPrices(who, legacyCsv("shared-slug,,,EUR,7000,,,"));

    expect(JSON.stringify(preview.samples)).not.toContain(
      "transfer.import.price.ambiguous_reference",
    );
    expect(preview.counts).toEqual({ create: 0, update: 1, skip: 0, error: 0 });
    expect(result.counts).toEqual({ created: 0, updated: 1, skipped: 0, failed: 0 });
    const mineAfter = await prisma.entryPrice.findFirstOrThrow({ where: { entryId: mine.id } });
    expect(mineAfter.amountMinor).toBe(7000);
    const theirsAfter = await prisma.entryPrice.findMany({ where: { entryId: theirs.id } });
    expect(theirsAfter.map((row) => row.amountMinor)).toEqual([1000]);
  });

  it("F-194 — a twin only in another organisation is still out of scope", async () => {
    const who = await operator(["content:manage"]);
    await currency("EUR", 2);
    const other = await prisma.organization.create({
      data: { name: "Other shop", key: `f194-only-${process.pid}` },
    });
    const theirs = await twinIn(other.id, "f194_a", "en", "only-theirs");

    const { result } = await importPrices(who, legacyCsv("only-theirs,,,EUR,7000,,,"));

    expect(result.counts).toEqual({ created: 0, updated: 0, skipped: 0, failed: 1 });
    expect(result.failures[0]!.errors[0]!.key).toBe("transfer.import.row.out_of_scope");
    const after = await prisma.entryPrice.findMany({ where: { entryId: theirs.id } });
    expect(after.map((row) => row.amountMinor)).toEqual([1000]);
  });
});

describe("AC3 — bad rows are reported per row with a keyed reason", () => {
  it("reports a negative amount, an unknown currency and an unknown reference", async () => {
    const who = await operator(["content:manage"]);
    await currency("EUR", 2);
    await pricedProduct("m42-widget", 1000);

    const header =
      "reference,productUnit,priceList,currency,amountMinor,compareAtMinor,validFrom,validTo";
    const file = Buffer.from(
      `\ufeff${header}\r\n` +
        "m42-widget,,,EUR,-5,,,\r\n" +
        "m42-widget,,,ZZZ,100,,,\r\n" +
        "no-such-product,,,EUR,100,,,\r\n",
      "utf8",
    );

    const { result } = await importPrices(who, file);
    expect(result.counts.failed).toBe(3);

    const keys = result.failures.flatMap((failure) => failure.errors.map((error) => error.key));
    expect(keys).toContain("transfer.import.price.negative_amount");
    expect(keys).toContain("transfer.import.price.unknown_currency");
    expect(keys).toContain("transfer.import.price.unknown_reference");

    // The operator's own offending value is echoed back — the thing that makes
    // the failure report correctable.
    const values = result.failures.flatMap((f) => f.errors.map((e) => e.value));
    expect(values).toContain("-5");
    expect(values).toContain("ZZZ");
  });

  it("reports a real price list named by a row in another currency, and takes the matching one (#868)", async () => {
    const who = await operator(["content:manage"]);
    await currency("EUR", 2);
    await currency("USD", 2);
    await pricedProduct("m42-widget", 1000);
    await prisma.priceList.create({ data: { key: "trade", name: "Trade", currencyCode: "EUR" } });

    const header =
      "reference,productUnit,priceList,currency,amountMinor,compareAtMinor,validFrom,validTo";
    const file = Buffer.from(
      `\ufeff${header}\r\n` +
        "m42-widget,,trade,USD,100,,,\r\n" +
        "m42-widget,,trade,EUR,200,,,\r\n",
      "utf8",
    );

    const { result } = await importPrices(who, file);

    /*
     * The list EXISTS, so the check that was there had nothing to say. The
     * resolver picks a list by `(group, currency)`, so a USD row inside an EUR
     * list is a price that applies never — and an import is where a hundred of
     * them arrive at once, which is why the rule lives in
     * `price-validation.ts` and both surfaces read it.
     */
    expect(result.counts.failed).toBe(1);
    const errors = result.failures.flatMap((failure) => failure.errors);
    expect(errors.map((error) => error.key)).toContain("transfer.import.price.price_list_currency");
    expect(errors.map((error) => error.column)).toContain("priceList");
    // The second row names the same list in its own currency and is written —
    // without it, refusing every priced list would pass the assertion above.
    expect(result.counts.created).toBe(1);
    const rows = await prisma.entryPrice.findMany({ where: { priceListId: { not: null } } });
    expect(rows.map((row) => [row.currencyCode, row.amountMinor])).toEqual([["EUR", 200]]);
  });

  it("applies NOTHING in all-or-nothing mode when one row is bad", async () => {
    const who = await operator(["content:manage"]);
    await currency("EUR", 2);
    await pricedProduct("m42-widget", 1000);

    const header =
      "reference,productUnit,priceList,currency,amountMinor,compareAtMinor,validFrom,validTo";
    const file = Buffer.from(
      `\ufeff${header}\r\nm42-widget,,,EUR,2000,,,\r\nno-such-product,,,EUR,100,,,\r\n`,
      "utf8",
    );

    const { result } = await importPrices(who, file, "all_or_nothing");
    expect(result.abortedWithoutWriting).toBe(true);

    const widget = await prisma.entry.findFirstOrThrow({ where: { slug: "m42-widget" } });
    const price = await prisma.entryPrice.findFirstOrThrow({ where: { entryId: widget.id } });
    // The good row was ahead of the bad one and is still unchanged.
    expect(price.amountMinor).toBe(1000);
  });
});

describe("#1292 — a row's unit is one of its own product's", () => {
  /** The product's own unit, given a code a row can name. */
  async function unitCoded(entryId: string, code: string) {
    const unit = await ensureImplicitUnit(entryId);
    await prisma.productUnit.update({ where: { id: unit.id }, data: { code } });
    return unit.id;
  }

  it("🔒 refuses another product's unit, another organisation's included, and writes nothing", async () => {
    const who = await operator(["content:manage"]);
    await currency("EUR", 2);
    const widget = await pricedProduct("m42-widget", 1000);
    const gadget = await pricedProduct("m42-gadget", 2000);
    const elsewhere = await prisma.organization.create({
      data: { key: "m42-other", name: "Another shop" },
    });
    const foreign = await pricedProduct("m42-foreign", 3000, "EUR", elsewhere.id);
    const own = await unitCoded(widget.id, "WIDGET-1");
    await unitCoded(gadget.id, "GADGET-1");
    // Written directly: an organisation made here has no stock location for
    // the ledger's opening balance, and the unit row is all this needs.
    const { unitOfMeasureId } = await prisma.productUnit.findUniqueOrThrow({ where: { id: own } });
    await prisma.productUnit.create({
      data: {
        organizationId: elsewhere.id,
        translationGroupId: foreign.translationGroupId,
        code: "FOREIGN-1",
        unitOfMeasureId,
      },
    });

    const header =
      "reference,productUnit,priceList,currency,amountMinor,compareAtMinor,validFrom,validTo";
    const file = Buffer.from(
      `\ufeff${header}\r\n` +
        "m42-widget,GADGET-1,,EUR,1500,,,\r\n" +
        "m42-widget,FOREIGN-1,,EUR,1500,,,\r\n" +
        "m42-widget,WIDGET-1,,EUR,1500,,,\r\n",
      "utf8",
    );
    const { result } = await importPrices(who, file);

    // The two strangers are refused as units this product does not have —
    // the same answer for a code in this shop and one in another.
    expect(result.counts.failed).toBe(2);
    expect(
      result.failures.flatMap((failure) => failure.errors.map((error) => [error.key, error.value])),
    ).toEqual([
      ["transfer.import.price.unknown_unit", "GADGET-1"],
      ["transfer.import.price.unknown_unit", "FOREIGN-1"],
    ]);
    // The product's own unit takes its override beside the product's own
    // price (#1294), and it is the only override written.
    expect(
      await prisma.entryPrice.findMany({
        where: { productUnitId: { not: null } },
        select: { entryId: true, productUnitId: true, amountMinor: true },
      }),
    ).toEqual([{ entryId: widget.id, productUnitId: own, amountMinor: 1500 }]);

    // Imported again, the override is MATCHED rather than written twice.
    const again = await importPrices(
      who,
      Buffer.from(`\ufeff${header}\r\nm42-widget,WIDGET-1,,EUR,1500,,,\r\n`, "utf8"),
    );
    expect(again.result.counts.failed).toBe(0);
    expect(await prisma.entryPrice.count({ where: { productUnitId: { not: null } } })).toBe(1);
  });
});

describe("AC5 — an applied change is visible to the read path immediately", () => {
  it("resolves the NEW price with no cache to invalidate", async () => {
    const who = await operator(["content:manage"]);
    await currency("EUR", 2);
    await pricedProduct("m42-widget", 123400);

    const exported = (await exportPrices(who)).toString("utf8");
    await importPrices(who, Buffer.from(exported.replace(",123400,", ",50000,"), "utf8"));

    // Read back through the database the resolver reads, rather than through a
    // value this test kept. There is no cached price layer for EntryPrice —
    // resolution queries live rows — so "immediately" is a property of the
    // design and this asserts it rather than assuming it.
    const widget = await prisma.entry.findFirstOrThrow({ where: { slug: "m42-widget" } });
    const price = await prisma.entryPrice.findFirstOrThrow({ where: { entryId: widget.id } });
    expect(price.amountMinor).toBe(50000);
  });
});

describe("AC4 — a row outside the operator's scope is REFUSED, not skipped", () => {
  it("refuses a product belonging to another organisation", async () => {
    const who = await operator(["content:manage"]);
    await currency("EUR", 2);

    const other = await prisma.organization.create({
      data: { name: "Other shop", key: `other-${process.pid}` },
    });
    const type = await prisma.contentType.upsert({
      where: { key: "m42_price_product" },
      update: {},
      create: { key: "m42_price_product", name: "M42 product", kind: "COLLECTION" },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "theirs",
        slug: "m42-theirs",
        organizationId: other.id,
        status: "PUBLISHED",
        data: {},
      },
    });

    const header =
      "reference,productUnit,priceList,currency,amountMinor,compareAtMinor,validFrom,validTo";
    const file = Buffer.from(`\ufeff${header}\r\nm42-theirs,,,EUR,4200,,,\r\n`, "utf8");

    const { result } = await importPrices(who, file);

    // Both wrong answers look like success. A skip reports an import that did
    // less than it said; a create forks somebody else's product with a price
    // this operator invented. The row is refused and reported.
    expect(result.counts.skipped).toBe(0);
    expect(result.counts.created).toBe(0);
    expect(result.counts.failed).toBe(1);
    expect(result.failures[0]!.errors[0]!.key).toBe("transfer.import.row.out_of_scope");

    // And no price was created against their product.
    const theirs = await prisma.entry.findFirstOrThrow({ where: { slug: "m42-theirs" } });
    expect(await prisma.entryPrice.count({ where: { entryId: theirs.id } })).toBe(0);
  });
});

describe("M57 T57.9 (#673) — the preview shows the RESOLVED effect, not only the stored figure", () => {
  /**
   * M42 recorded this as its own honest debt: the preview reported what the
   * STORED row would become, and an operator repricing a catalogue is asking
   * what the shop will charge on Monday. The two differ exactly when something
   * else is deciding the price — a campaign, a price list, a conversion — which
   * is when the operator most needs to be told.
   *
   * The skipped placeholder that stood here is REPLACED rather than un-skipped:
   * its body was `expect(true).toBe(false)`, so un-skipping it would have
   * proved nothing about pricing. What follows is the specification it stood
   * in for.
   *
   * Nothing below resolves a price itself. Every expected figure comes out of
   * `resolvePrice`, which is the point: a second pricing engine in an import
   * preview is the thing M42 declined to build and this task did not build
   * either.
   */

  const HEADER =
    "reference,productUnit,priceList,currency,amountMinor,compareAtMinor,validFrom,validTo";

  /** A hand-built price file in the export's own column order. */
  function file(rows: string[]): Buffer {
    return Buffer.from(`\ufeff${HEADER}\r\n${rows.join("\r\n")}\r\n`, "utf8");
  }

  /**
   * A currency, with the config cache busted.
   *
   * `currency()` above deliberately marks none of them the instance DEFAULT —
   * M42's own cases never needed one — and without a default every price
   * resolves in ISO 4217's "no currency" and answers "not for sale", which
   * would make every assertion here true for the wrong reason.
   */
  async function money(code: string, opts: { isDefault?: boolean; minorUnit?: number } = {}) {
    const minorUnit = opts.minorUnit ?? 2;
    const isDefault = opts.isDefault ?? false;
    await prisma.currency.upsert({
      where: { code },
      update: { minorUnit, isDefault },
      create: { code, name: code, symbol: code, minorUnit, isDefault },
    });
    await bustCurrencyCache();
  }

  /** A campaign in force right now, in the shape the resolver reads. */
  async function campaign(data: {
    key: string;
    discountKind: "PERCENT" | "FIXED" | "PRICE_OVERRIDE";
    value: number;
    currencyCode?: string;
  }) {
    return prisma.campaign.create({
      data: { name: data.key, scope: "ALL", badgeLabel: data.key, ...data },
    });
  }

  /**
   * PREVIEW only — no apply.
   *
   * `importPrices` above runs both, which is right for its own cases and wrong
   * for these: the whole claim is that the preview resolves the post-import
   * figure while writing nothing, and a helper that applies afterwards would
   * make "nothing was written" unassertable.
   */
  async function previewOnly(who: Awaited<ReturnType<typeof operator>>, bytes: Buffer) {
    const importer = getImporter("catalog.prices")!;
    const exporter = getExporter("catalog.prices")!;
    const context = { scope: resolveExportScope(exporter, who.actor), now: new Date() };
    const parsed = await parseImportFile(bytes, "csv", importer);
    return previewImport(importer, parsed, context);
  }

  it("AC1 — a live campaign's 42.00 is shown beside the stored 50.00, with its source", async () => {
    const who = await operator(["content:manage"]);
    await money("EUR", { isDefault: true });
    await pricedProduct("m57-campaigned", 4200);
    await campaign({
      key: "m57-weekend",
      discountKind: "PRICE_OVERRIDE",
      value: 4200,
      currencyCode: "EUR",
    });

    const exported = (await exportPrices(who)).toString("utf8");
    const { preview } = await importPrices(
      who,
      Buffer.from(exported.replace(",4200,", ",5000,"), "utf8"),
    );

    // The stored half is unchanged and still says what the row will become.
    expect(preview.counts.update).toBe(1);

    const effect = preview.effect;
    expect(effect, "the preview carries no resolved effect at all").toBeDefined();
    const row = effect!.rows.find((r) => r.storedAfterMinor === 5000);
    expect(row, "no effect row for the changed price").toBeDefined();

    // AC1's own sentence: the resolved figure is BESIDE the stored one.
    expect(row!.storedBeforeMinor).toBe(4200);
    expect(row!.storedAfterMinor).toBe(5000);

    const charged = row!.charged[0];
    expect(charged, "an effect row with no charged context is an unlabelled number").toBeDefined();
    expect(charged!.after).toMatchObject({
      forSale: true,
      amountMinor: 4200,
      currency: "EUR",
      source: "authored",
      campaignKey: "m57-weekend",
    });
  });

  it("AC2 — every field the summary carried before is still there, in its own shape", async () => {
    const who = await operator(["content:manage"]);
    await money("EUR", { isDefault: true });
    await pricedProduct("m57-widget", 4200);

    const preview = await previewOnly(who, file(["m57-widget,,,EUR,5000,,,"]));

    // The pre-M57 shape, named rather than snapshotted: a snapshot of an object
    // this test wrote would agree with itself whatever the engine did.
    expect(preview.counts).toEqual({ create: 0, update: 1, skip: 0, error: 0 });
    expect(preview.samples.update.map((r) => r.rowNumber)).toEqual([2]);
    expect(preview.samples).toMatchObject({ create: [], skip: [], error: [] });
    expect(preview.extraColumns).toEqual([]);
    // The type and language columns are optional, so a file exported before they
    // existed still imports (F-194); the preview says they are absent.
    expect(preview.missingOptional).toEqual(["typeKey", "locale"]);
    expect(preview.totalRows).toBe(1);
    // ...and the new field is additive: one key more, nothing moved.
    expect(Object.keys(preview).sort()).toEqual([
      "counts",
      "effect",
      "extraColumns",
      "missingOptional",
      "samples",
      "totalRows",
    ]);
  });

  /** A multipart body with one file part, as the panel uploads it. */
  function multipart(content: Buffer) {
    const boundary = "----m57boundary";
    return {
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="prices.csv"\r\n` +
            "Content-Type: text/csv\r\n\r\n",
        ),
        content,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    };
  }

  it("🔴 #1313 — the effect reaches the response body, every key of it, where the panel reads it", async () => {
    // The cases above read `previewImport`, the service. The summary's schema
    // is closed, and until #1313 it declared no `effect`: the route computed
    // it and the serializer dropped it, with every one of them green.
    const who = await operator(["content:manage"]);
    await money("EUR", { isDefault: true });
    await pricedProduct("m57-http", 4200);
    await campaign({
      key: "m57-http-weekend",
      discountKind: "PRICE_OVERRIDE",
      value: 4200,
      currencyCode: "EUR",
    });
    const bytes = file(["m57-http,,,EUR,5000,,,"]);

    const part = multipart(bytes);
    const created = await app.inject({
      method: "POST",
      url: "/admin/imports/catalog.prices",
      headers: { ...part.headers, cookie: who.cookie },
      payload: part.payload,
    });
    expect(created.statusCode, created.body.slice(0, 300)).toBe(201);
    const previewed = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${created.json().job.id}/preview`,
      headers: { cookie: who.cookie },
    });
    expect(previewed.statusCode, previewed.body.slice(0, 300)).toBe(200);

    const effect = previewed.json().summary.effect;
    expect(effect, "the response carries no effect").toBeDefined();
    expect(effect.rows[0].charged[0].after).toEqual({
      forSale: true,
      amountMinor: 4200,
      currency: "EUR",
      source: "authored",
      campaignKey: "m57-http-weekend",
    });
    // Every key the service computed, and nothing it did not: a property the
    // schema forgets is dropped the same way the whole effect was.
    const computed = (await previewOnly(who, bytes)).effect;
    expect(effect).toEqual(JSON.parse(JSON.stringify(computed)));
  });

  it("AC3 — the resolution runs against the POST-import state, not today's", async () => {
    const who = await operator(["content:manage"]);
    await money("EUR", { isDefault: true });
    await pricedProduct("m57-percent", 4200);
    // 10% off, in basis points. Chosen so the two states resolve to DIFFERENT
    // figures — a campaign that pins one price would let a resolution taken
    // before the applies pass unnoticed, which is the failure this asserts.
    await campaign({ key: "m57-tenth", discountKind: "PERCENT", value: 1000 });

    const preview = await previewOnly(who, file(["m57-percent,,,EUR,5000,,,"]));
    const charged = preview.effect!.rows[0]!.charged[0]!;

    expect(charged.before).toMatchObject({ forSale: true, amountMinor: 3780 });
    expect(charged.after, "the effect resolved the PRE-import row").toMatchObject({
      forSale: true,
      amountMinor: 4500,
      campaignKey: "m57-tenth",
    });
  });

  it("AC4 — resolving the effect writes NOTHING, over every table", async () => {
    const who = await operator(["content:manage"]);
    await money("EUR", { isDefault: true });
    const entry = await pricedProduct("m57-untouched", 4200);
    await campaign({ key: "m57-quiet", discountKind: "PERCENT", value: 1000 });

    const before = await snapshotDatabase();
    const preview = await previewOnly(who, file(["m57-untouched,,,EUR,5000,,,"]));
    const after = await snapshotDatabase();

    // The effect ran — otherwise this asserts that nothing writes nothing.
    expect(preview.effect!.rows).toHaveLength(1);
    // `count(*)` alone cannot see an update in place; the `xmin` sum can.
    expect(snapshotDiff(before, after)).toEqual([]);

    // And the specific rows the resolution reads, named rather than covered by
    // the sweep: the price it resolved against is still the price it was.
    const rows = await prisma.entryPrice.findMany({ where: { entryId: entry.id } });
    expect(rows.map((row) => row.amountMinor)).toEqual([4200]);
  });

  it("AC5 — every figure carries the context it belongs to, and every context is labelled", async () => {
    const who = await operator(["content:manage"]);
    await money("EUR", { isDefault: true });
    await prisma.priceList.create({
      data: { key: "m57-trade", name: "Trade", currencyCode: "EUR" },
    });
    await pricedProduct("m57-listed", 4200);

    const effect = (await previewOnly(who, file(["m57-listed,,,EUR,5000,,,"]))).effect!;

    expect(effect.contexts.length).toBeGreaterThan(1);
    for (const context of effect.contexts) {
      expect(context.key, "a context with no key cannot be referred to").toBeTruthy();
      expect(context.labelKey, "a context with no label key renders as nothing").toBeTruthy();
      expect(context.label, "a context with no label is an unlabelled number").toBeTruthy();
    }
    expect(effect.contexts.map((c) => c.labelKey)).toContain(
      "transfer.preview.effect.context.price_list",
    );

    // Every figure names a context that is actually in the list. A resolved
    // amount whose `contextKey` is not declared is the single unlabelled number
    // this AC refuses.
    const keys = new Set(effect.contexts.map((context) => context.key));
    const charged = effect.rows.flatMap((row) => row.charged);
    expect(charged.length).toBe(effect.contexts.length);
    for (const one of charged) expect(keys).toContain(one.contextKey);
  });

  it("AC6 — beyond the bound, the effect says how many contexts it left out", async () => {
    const who = await operator(["content:manage"]);
    await money("EUR", { isDefault: true });
    for (let i = 0; i < 6; i += 1) {
      await prisma.priceList.create({
        data: { key: `m57-list-${i}`, name: `List ${i}`, currencyCode: "EUR", priority: 10 - i },
      });
    }
    await pricedProduct("m57-many", 4200);

    const effect = (await previewOnly(who, file(["m57-many,,,EUR,5000,,,"]))).effect!;

    // Seven candidates — the default plus six lists — against a bound of four.
    expect(effect.contexts).toHaveLength(4);
    expect(effect.omittedContexts, "a truncation that does not say so is worse than none").toBe(3);
  });

  it("AC7 — the effect costs the same over 24 rows as over 4", async () => {
    const who = await operator(["content:manage"]);
    await money("EUR", { isDefault: true });
    for (let i = 0; i < 24; i += 1) await pricedProduct(`m57-bulk-${i}`, 4200);

    /**
     * Counts the effect's own SINGLETON reads, which is where its per-context
     * cost lands: `prisma.entryPrice.findMany` is the pre-import read, and
     * `prisma.campaign.findMany` is one per built price context. The per-row
     * `apply` work goes through the transaction client and is invisible here,
     * which is exactly what makes these two numbers a measure of the EFFECT
     * rather than of the preview.
     */
    async function costOf(rows: number) {
      const prices = vi.spyOn(prisma.entryPrice, "findMany");
      const campaigns = vi.spyOn(prisma.campaign, "findMany");
      try {
        const preview = await previewOnly(
          who,
          file(Array.from({ length: rows }, (_, i) => `m57-bulk-${i},,,EUR,${5000 + i},,,`)),
        );
        return {
          preview,
          prices: prices.mock.calls.length,
          campaigns: campaigns.mock.calls.length,
        };
      } finally {
        prices.mockRestore();
        campaigns.mockRestore();
      }
    }

    const few = await costOf(4);
    const many = await costOf(24);

    // Bounded by the sample, and it SAYS what it left out.
    expect(many.preview.effect!.rows).toHaveLength(PREVIEW_SAMPLE_SIZE);
    expect(many.preview.effect!.omittedRows).toBe(24 - PREVIEW_SAMPLE_SIZE);
    expect(few.preview.effect!.omittedRows).toBe(0);

    // ...and six times the rows costs the same number of reads.
    expect(many.prices).toBe(few.prices);
    expect(many.campaigns).toBe(few.campaigns);
    // Not a tautology over zero: the reads happened.
    expect(few.prices).toBeGreaterThan(0);
    expect(few.campaigns).toBeGreaterThan(0);
  });

  it("AC9 — with pricing switched off the effect says 'not for sale', never zero", async () => {
    const who = await operator(["content:manage"]);
    await money("EUR", { isDefault: true });
    const entry = await pricedProduct("m57-unsold", 4200);
    await prisma.contentType.update({
      where: { id: entry.contentTypeId },
      data: { config: { sale: { enabled: true, values: { pricing_enabled: false } } } },
    });
    await bustSaleRules();

    const effect = (await previewOnly(who, file(["m57-unsold,,,EUR,5000,,,"]))).effect!;
    const charged = effect.rows[0]!.charged[0]!;

    expect(charged.after).toEqual({ forSale: false });
    expect(charged.before).toEqual({ forSale: false });
    // The stored figure is still reported — "not for sale" is a statement about
    // what a buyer pays, not a refusal to say what the file writes.
    expect(effect.rows[0]!.storedAfterMinor).toBe(5000);
  });

  it("AC10 — a converted figure is marked approximate, because it is not an offer", async () => {
    const who = await operator(["content:manage"]);
    await money("EUR", { isDefault: true });
    await money("USD");
    await prisma.exchangeRate.create({
      data: { fromCode: "EUR", toCode: "USD", rate: "2", effectiveAt: new Date(0) },
    });
    await prisma.priceList.create({
      data: { key: "m57-usa", name: "United States", currencyCode: "USD" },
    });
    await pricedProduct("m57-converted", 4200);

    const effect = (await previewOnly(who, file(["m57-converted,,,EUR,5000,,,"]))).effect!;
    const usa = effect.contexts.find((context) => context.label === "United States")!;
    const charged = effect.rows[0]!.charged.find((one) => one.contextKey === usa.key)!;

    // Nothing is authored in USD, so the figure is the EUR one converted — a
    // display courtesy (D29.3), and an import preview must not present it as a
    // price the shop has stated.
    expect(charged.after).toMatchObject({
      forSale: true,
      currency: "USD",
      source: "converted",
      approximate: true,
    });
    // ...while the shop's own currency is stated, and is not marked.
    const home = effect.rows[0]!.charged.find((one) => one.contextKey === "default")!;
    expect(home.after).toMatchObject({ forSale: true, currency: "EUR", source: "authored" });
    expect(home.after).not.toHaveProperty("approximate");
  });
});
