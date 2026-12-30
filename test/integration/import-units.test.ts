import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { Capability } from "../../src/services/authz/capabilities.js";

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
const { stateUnitOfferChanges } =
  await import("../../src/services/inventory/unit-offer-changes.service.js");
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
  const key = `m79_unit_role_${process.pid}_${roleSequence}`;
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

/**
 * Variants import and export (M79 T79.7), through both real engines.
 *
 * The file is the exporter's own, so what is asserted of a re-import is the
 * round-trip rule: an export read back unmodified writes nothing. What a file
 * may create goes through the service the operator's route uses, so the cases
 * here are the ones a FILE adds: a row outside the operator's organisation, two
 * rows of one file with the same combination, and a row that would rewrite
 * which combination an existing variant is.
 */

const CAPABILITIES: Capability[] = ["settings:manage"];
const HEADER = "reference,code,options,tracksQuantity,position,retired";
const file = (...rows: string[]) =>
  Buffer.from(`\ufeff${HEADER}\r\n${rows.join("\r\n")}\r\n`, "utf8");

async function product(slug: string, organizationId = ROOT_ORGANIZATION_ID) {
  const type = await prisma.contentType.upsert({
    where: { key: "product" },
    update: {},
    create: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  for (const [sortOrder, [key, values]] of (
    [
      ["size", ["s", "m", "l"]],
      ["colour", ["black", "white"]],
    ] as const
  ).entries()) {
    const field = await prisma.contentFieldDefinition.upsert({
      where: { key },
      update: {},
      create: {
        key,
        label: key,
        type: "SELECT",
        config: { options: values.map((value) => ({ value })), variantOption: true },
      },
    });
    await prisma.contentTypeField.upsert({
      where: { contentTypeId_fieldId: { contentTypeId: type.id, fieldId: field.id } },
      update: {},
      create: { contentTypeId: type.id, fieldId: field.id, sortOrder },
    });
  }
  return prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: slug,
      slug,
      organizationId,
      status: "PUBLISHED",
      data: { availability: "in_stock", reference: slug.toUpperCase() },
    },
  });
}

async function exportUnits(who: Awaited<ReturnType<typeof operator>>): Promise<Buffer> {
  const created = await app.inject({
    method: "POST",
    url: "/admin/exports/",
    headers: { cookie: who.cookie },
    payload: { definitionKey: "catalog.units" },
  });
  expect(created.statusCode, created.body).toBe(202);
  await runExport(created.json().job.id, who.actor);
  const job = await prisma.transferJob.findUniqueOrThrow({
    where: { id: created.json().job.id },
  });
  return objects.get(job.objectKey!) ?? Buffer.alloc(0);
}

async function importUnits(
  who: Awaited<ReturnType<typeof operator>>,
  bytes: Buffer,
  mode: "all_or_nothing" | "best_effort" = "best_effort",
) {
  const importer = getImporter("catalog.units")!;
  const exporter = getExporter("catalog.units")!;
  const context = { scope: resolveExportScope(exporter, who.actor), now: new Date() };
  const parsed = await parseImportFile(bytes, "csv", importer);
  const preview = await previewImport(importer, parsed, context);
  const result = await applyImport(importer, parsed, context, { mode });
  return { parsed, preview, result };
}

const errorsOf = (result: Awaited<ReturnType<typeof importUnits>>["result"]) =>
  result.failures.flatMap((failure) => failure.errors.map((error) => [error.key, error.value]));
const unitsOf = async (translationGroupId: string) =>
  (
    await prisma.productUnit.findMany({
      where: { translationGroupId },
      orderBy: [{ position: "asc" }, { id: "asc" }],
    })
  ).map((unit) => [
    unit.code,
    unit.optionValues,
    unit.position,
    unit.tracksQuantity,
    unit.isImplicit,
  ]);

describe("a file of variants creates them through the operator's own service", () => {
  it("promotes the product's own unit with the first row, and adds the rest", async () => {
    const who = await operator(CAPABILITIES);
    const shirt = await product("m79-shirt");
    const own = await ensureImplicitUnit(shirt.id);

    const { preview, result } = await importUnits(
      who,
      file(
        "m79-shirt,SHIRT-M,size=m; colour=black,false,0,",
        "m79-shirt,SHIRT-L,colour=black; size=l,true,1,",
      ),
    );
    expect(preview.counts).toEqual({ create: 1, update: 1, skip: 0, error: 0 });
    expect(result.counts).toEqual({ created: 1, updated: 1, skipped: 0, failed: 0 });
    expect(await unitsOf(shirt.translationGroupId)).toEqual([
      ["SHIRT-M", { size: "m", colour: "black" }, 0, false, false],
      ["SHIRT-L", { size: "l", colour: "black" }, 1, true, false],
    ]);
    // The first variant IS the unit the product had: its id, and its piece of stock.
    const [first] = await prisma.productUnit.findMany({ where: { code: "SHIRT-M" } });
    expect(first).toMatchObject({ id: own.id, quantity: 1 });
    // A file is one of the ways a unit is written (#295): the page is told of both, in one event.
    expect(await stateUnitOfferChanges()).toBe(1);
    const [event] = await prisma.domainEventOutbox.findMany({
      where: { eventKey: "commerce.unit.availabilityChanged" },
    });
    expect(event!.payload).toMatchObject({
      slug: "m79-shirt",
      units: [{ productUnitId: own.id }, { productUnitId: expect.any(String) }],
    });
  });

  it("refuses what the form refuses: an unknown option or value, a narrower set, a missing code", async () => {
    const who = await operator(CAPABILITIES);
    const shirt = await product("m79-shirt");
    await importUnits(who, file("m79-shirt,SHIRT-M,size=m; colour=black,,,"));

    const { result } = await importUnits(
      who,
      file(
        "m79-shirt,A,size=xxl; colour=black,,,",
        "m79-shirt,B,size=l; sleeve=long,,,",
        "m79-shirt,C,size=l,,,",
        "m79-shirt,,size=l; colour=white,,,",
        "m79-shirt,D,size l,,,",
        "m79-nobody,E,size=l; colour=white,,,",
      ),
    );
    expect(result.counts).toEqual({ created: 0, updated: 0, skipped: 0, failed: 6 });
    expect(errorsOf(result).map(([key]) => key)).toEqual([
      "transfer.import.unit.options_refused",
      "transfer.import.unit.options_refused",
      "transfer.import.unit.options_refused",
      "transfer.import.unit.code_required",
      "transfer.import.unit.options_unreadable",
      "transfer.import.unit.unknown_reference",
    ]);
    expect(await unitsOf(shirt.translationGroupId)).toHaveLength(1);
  });
});

describe("AC1 — an export re-imported UNMODIFIED changes nothing", () => {
  it("round-trips through both real engines with zero writes, retired variants included", async () => {
    const who = await operator(CAPABILITIES);
    const shirt = await product("m79-shirt");
    await product("m79-lamp");
    await importUnits(
      who,
      file(
        "m79-shirt,SHIRT-M,size=m; colour=black,false,0,",
        "m79-shirt,SHIRT-L,size=l; colour=black,true,1,",
        "m79-shirt,SHIRT-S,size=s; colour=black,false,2,",
      ),
    );
    await prisma.productUnit.updateMany({
      where: { code: "SHIRT-S" },
      data: { retiredAt: new Date() },
    });
    const before = await prisma.productUnit.findMany({ orderBy: { id: "asc" } });

    const exported = await exportUnits(who);
    const text = exported.toString("utf8");
    // One row per variant, the combination in one cell, keys in byte order;
    // the lamp has no variant and is not a row.
    expect(text).toContain("m79-shirt,SHIRT-M,colour=black; size=m,false,0,false");
    expect(text).toContain("m79-shirt,SHIRT-S,colour=black; size=s,false,2,true");
    expect(text).not.toContain("m79-lamp");

    // Read back as written, the retired row with the rest.
    const { preview, result } = await importUnits(who, exported);
    expect(preview.counts).toEqual({ create: 0, update: 0, skip: 3, error: 0 });
    expect(result.counts).toEqual({ created: 0, updated: 0, skipped: 3, failed: 0 });
    expect(result.touched).toEqual([]);
    expect(await prisma.productUnit.findMany({ orderBy: { id: "asc" } })).toEqual(before);
    expect(shirt.slug).toBe("m79-shirt");
  });

  it("neither retires a variant nor brings one back: a retired row that matches nothing is refused", async () => {
    const who = await operator(CAPABILITIES);
    const shirt = await product("m79-shirt");
    await importUnits(who, file("m79-shirt,SHIRT-M,size=m,false,0,"));
    const { result } = await importUnits(
      who,
      file("m79-shirt,SHIRT-M,size=m,false,0,true", "m79-shirt,SHIRT-L,size=l,false,1,true"),
    );
    expect(result.counts).toEqual({ created: 0, updated: 0, skipped: 0, failed: 2 });
    expect(errorsOf(result)).toEqual([
      ["transfer.import.unit.retired_row", "SHIRT-M"],
      ["transfer.import.unit.retired_row", "SHIRT-L"],
    ]);
    expect(await unitsOf(shirt.translationGroupId)).toEqual([
      ["SHIRT-M", { size: "m" }, 0, false, false],
    ]);
    expect(await prisma.productUnit.count({ where: { retiredAt: { not: null } } })).toBe(0);
  });

  it("writes only what a row changed: a position, whether it is counted", async () => {
    const who = await operator(CAPABILITIES);
    const shirt = await product("m79-shirt");
    await importUnits(
      who,
      file("m79-shirt,SHIRT-M,size=m,false,0,", "m79-shirt,SHIRT-L,size=l,false,1,"),
    );
    const { result } = await importUnits(
      who,
      file("m79-shirt,SHIRT-M,size=m,false,0,", "m79-shirt,SHIRT-L,size=l,true,5,"),
    );
    expect(result.counts).toEqual({ created: 0, updated: 1, skipped: 1, failed: 0 });
    expect(await unitsOf(shirt.translationGroupId)).toEqual([
      ["SHIRT-M", { size: "m" }, 0, false, false],
      ["SHIRT-L", { size: "l" }, 5, true, false],
    ]);
  });
});

describe("AC2 — a row outside the operator's organisation is REFUSED", () => {
  it("refuses another organisation's product, and creates nothing in either", async () => {
    const who = await operator(CAPABILITIES);
    const other = await prisma.organization.create({
      data: { name: "Other shop", key: `other-${process.pid}` },
    });
    const theirs = await product("m79-theirs", other.id);

    const { result } = await importUnits(who, file("m79-theirs,THEIRS-M,size=m,,,"));
    expect(result.counts).toEqual({ created: 0, updated: 0, skipped: 0, failed: 1 });
    expect(errorsOf(result)[0]![0]).toBe("transfer.import.row.out_of_scope");
    expect(
      await prisma.productUnit.count({ where: { translationGroupId: theirs.translationGroupId } }),
    ).toBe(0);
  });
});

describe("AC3 — a combination is one variant, in a file as in a form", () => {
  it("refuses the second row of one file with the same combination, naming the first", async () => {
    const who = await operator(CAPABILITIES);
    const shirt = await product("m79-shirt");
    const { result } = await importUnits(
      who,
      file(
        "m79-shirt,SHIRT-M,size=m,,,",
        "m79-shirt,SHIRT-M2,size=m,,,",
        "m79-shirt,SHIRT-L,size=l,,,",
      ),
    );
    expect(result.counts).toEqual({ created: 1, updated: 1, skipped: 0, failed: 1 });
    // Both are named: the row by its failure, the variant that holds the
    // combination by the value of the error.
    expect(
      result.failures.map((failure) => failure.errors.map((error) => [error.key, error.value])),
    ).toEqual([[["transfer.import.unit.duplicate_combination", "SHIRT-M"]]]);
    expect((await unitsOf(shirt.translationGroupId)).map(([code]) => code)).toEqual([
      "SHIRT-M",
      "SHIRT-L",
    ]);
  });

  it("refuses a row that would change which combination an existing variant is", async () => {
    const who = await operator(CAPABILITIES);
    const shirt = await product("m79-shirt");
    await importUnits(who, file("m79-shirt,SHIRT-M,size=m,,,"));
    const { result } = await importUnits(who, file("m79-shirt,SHIRT-M,size=l,,,"));
    expect(errorsOf(result)).toEqual([["transfer.import.unit.options_changed", "size=l"]]);
    expect(await unitsOf(shirt.translationGroupId)).toEqual([
      ["SHIRT-M", { size: "m" }, 0, false, false],
    ]);
  });

  it("refuses a code another product's unit carries", async () => {
    const who = await operator(CAPABILITIES);
    await product("m79-shirt");
    await product("m79-coat");
    await importUnits(who, file("m79-shirt,SAME,size=m,,,"));
    const { result } = await importUnits(who, file("m79-coat,SAME,size=m,,,"));
    expect(errorsOf(result)).toEqual([["transfer.import.unit.code_taken", "SAME"]]);
  });
});
