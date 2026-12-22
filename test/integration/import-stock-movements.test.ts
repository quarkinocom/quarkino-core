import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { Capability } from "../../src/services/authz/capabilities.js";

/**
 * The stock ledger out as a file and back in (#758).
 *
 * M67 shipped the cost model without an import path because there was no
 * movement exporter for an importer to derive its columns from. This file
 * proves the pair against the issue's own list, through both real engines:
 *
 * - **the round trip** — export, import into an EMPTY instance, and every
 *   balance and every cost triple agrees; importing the same file again is a
 *   run of skips;
 * - **the ledger's refusals reach the file under the ledger's own keys** — a
 *   cost on stock going out, a reason filed under another kind, a sign that
 *   contradicts its kind — in the preview and in both apply modes;
 * - **a blank cost is uncosted, never zero**;
 * - **the cost columns are `inventory_cost.view`'s, both ways** — not in the
 *   file of an operator without it, refused when asked for by name, and
 *   refused when their file carries one;
 * - **a recorded movement is never changed by a file**, another tenant's is
 *   out of scope;
 * - **a serial-tracked piece moves through its own lifecycle** (#1128) — a
 *   receipt receives it, a sale or a write-off moves it, a return brings it
 *   back, and a row with no transition for the piece is refused, so no serial
 *   movement is written without its piece's state change.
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
const { parseImportFile, ImportFileError } =
  await import("../../src/services/import/parse-file.js");
const { previewImport } = await import("../../src/services/import/preview.js");
const { applyImport } = await import("../../src/services/import/apply.js");
const { resolveImportColumns } = await import("../../src/services/import/dynamic-columns.js");
const { resolveExportScope } = await import("../../src/services/export/gate.js");
const { getExporter } = await import("../../src/services/export/registry.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { recordMovement } = await import("../../src/services/inventory/ledger.js");
const { moveItem, receiveItem } = await import("../../src/services/inventory/items.js");

const KEY = "inventory.stock_movements";
/** The ledger and its costs. */
const FULL: Capability[] = ["settings:manage", "inventory_cost:manage"];
/** The ledger, and not what anything cost. */
const NO_COST: Capability[] = ["settings:manage"];

let app: FastifyInstance;
let roleSequence = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await bustCurrencyCache();
  objects.clear();
});

const jan = (day: number, hour = 9) => new Date(Date.UTC(2026, 0, day, hour));

async function operator(capabilities: Capability[]) {
  roleSequence += 1;
  const key = `w9_ledger_role_${process.pid}_${roleSequence}`;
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
    actor: {
      id: user.id,
      organizationId: ROOT_ORGANIZATION_ID,
      grants: await resolvePermissions(user.id),
    },
  };
}
type Operator = Awaited<ReturnType<typeof operator>>;

/** A base currency, and a second one with no rate unless a test adds it. */
async function currencies(): Promise<void> {
  await prisma.currency.create({
    data: { code: "AED", name: "UAE Dirham", symbol: "AED", minorUnit: 2, isDefault: true },
  });
  await prisma.currency.create({
    data: { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2 },
  });
  await bustCurrencyCache();
}

async function unit(code: string): Promise<string> {
  const piece = await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } });
  const created = await prisma.productUnit.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      translationGroupId: `grp-${code}`,
      unitOfMeasureId: piece.id,
      code,
    },
  });
  return created.id;
}

async function backRoom(): Promise<string> {
  const location = await prisma.stockLocation.create({
    data: { organizationId: ROOT_ORGANIZATION_ID, key: "back", name: "Back room" },
  });
  return location.id;
}

/** Export through the real engine and hand back the bytes it wrote. */
async function exportLedger(who: Operator, columns?: string[]) {
  const created = await app.inject({
    method: "POST",
    url: "/admin/exports/",
    headers: { cookie: who.cookie },
    payload: { definitionKey: KEY, ...(columns ? { columns } : {}) },
  });
  if (created.statusCode !== 202) return { status: created.statusCode, body: created.json() };
  await runExport(created.json().job.id, who.actor);
  const job = await prisma.transferJob.findUniqueOrThrow({
    where: { id: created.json().job.id },
  });
  return { status: 202, bytes: objects.get(job.objectKey!) ?? Buffer.alloc(0) };
}

async function exported(who: Operator, columns?: string[]): Promise<Buffer> {
  const result = await exportLedger(who, columns);
  expect(result.status, JSON.stringify(result)).toBe(202);
  return result.bytes!;
}

/** The importer as THIS operator's request resolves it, then both phases. */
async function importLedger(
  who: Operator,
  bytes: Buffer,
  mode: "all_or_nothing" | "best_effort" = "best_effort",
) {
  const scope = resolveExportScope(getExporter(KEY)!, who.actor);
  const importer = await resolveImportColumns(getImporter(KEY)!, {}, scope, who.actor.grants);
  const context = { scope, now: new Date() };
  const parsed = await parseImportFile(bytes, "csv", importer);
  const preview = await previewImport(importer, parsed, context);
  const result = await applyImport(importer, parsed, context, { mode });
  return { preview, result };
}

/** Every column a full operator's file carries, as the export writes them. */
const HEADER = [
  "id",
  "occurredAt",
  "productUnit",
  "location",
  "kind",
  "reason",
  "quantity",
  "serial",
  "documentType",
  "documentId",
  "unitCost",
  "costCurrency",
  "costRate",
  "note",
];

function csv(rows: Record<string, string>[], header = HEADER): Buffer {
  const lines = [header.join(","), ...rows.map((row) => header.map((k) => row[k] ?? "").join(","))];
  return Buffer.from(`\ufeff${lines.join("\r\n")}\r\n`, "utf8");
}

/** A CSV the export wrote, as header plus rows of cells. */
function cells(bytes: Buffer): { header: string[]; rows: string[][] } {
  const [header, ...rows] = bytes
    .toString("utf8")
    .replace(/^\ufeff/, "")
    .split(/\r?\n/)
    .filter((line) => line !== "")
    .map((line) => line.split(","));
  return { header: header!, rows };
}

function failureKeys(result: Awaited<ReturnType<typeof importLedger>>["result"]) {
  return result.failures.flatMap((failure) =>
    failure.errors.map((error) => `${error.column}:${error.key}`),
  );
}

function previewKeys(preview: Awaited<ReturnType<typeof importLedger>>["preview"]) {
  return preview.samples.error.flatMap((row) =>
    (row.errors ?? []).map((error) => `${error.column}:${error.key}`),
  );
}

/** Per unit code: the cached figure, and what the ledger itself sums to. */
async function balances() {
  const units = await prisma.productUnit.findMany({
    where: { code: { not: null } },
    select: { id: true, code: true, quantity: true },
    orderBy: { code: "asc" },
  });
  const out: Record<string, { cached: number; ledger: number }> = {};
  for (const u of units) {
    const sum = await prisma.stockMovement.aggregate({
      where: { productUnitId: u.id },
      _sum: { quantity: true },
    });
    out[u.code!] = { cached: u.quantity, ledger: sum._sum.quantity ?? 0 };
  }
  return out;
}

/** Every movement, by id, as the columns a reader compares. */
async function ledger() {
  const rows = await prisma.stockMovement.findMany({
    include: { productUnit: true, stockLocation: true, reason: true },
    orderBy: { id: "asc" },
  });
  return Object.fromEntries(
    rows.map((m) => [
      m.id,
      {
        unit: m.productUnit.code,
        location: m.stockLocation.key,
        kind: m.kind,
        reason: m.reason.key,
        quantity: m.quantity,
        occurredAt: m.occurredAt.toISOString(),
        unitCostMinor: m.unitCostMinor,
        costCurrencyCode: m.costCurrencyCode,
        unitCostBaseMinor: m.unitCostBaseMinor,
        costRateApplied: m.costRateApplied?.toString() ?? null,
        note: m.note,
      },
    ]),
  );
}

/** A small ledger: base-currency and foreign-currency costs, an issue, an uncosted receipt. */
async function seedLedger(): Promise<void> {
  const u1 = await unit("SKU-1");
  const u2 = await unit("SKU-2");
  const back = await backRoom();
  await prisma.exchangeRate.create({
    data: { fromCode: "USD", toCode: "AED", rate: "3.6725", effectiveAt: jan(1, 0) },
  });
  await prisma.$transaction(async (tx) => {
    await recordMovement(tx, {
      productUnitId: u1,
      quantity: 10,
      kind: "stock_in",
      reasonKey: "delivery",
      occurredAt: jan(1),
      cost: { amountMinor: 1_500 },
      note: "first delivery",
    });
    await recordMovement(tx, {
      productUnitId: u1,
      quantity: 5,
      kind: "stock_in",
      reasonKey: "delivery",
      occurredAt: jan(2),
      cost: { amountMinor: 400, currencyCode: "USD" },
    });
    await recordMovement(tx, {
      productUnitId: u1,
      quantity: -3,
      kind: "sold_out",
      reasonKey: "sale",
      occurredAt: jan(3),
      documentType: "order",
      documentId: "ord_1",
    });
    await recordMovement(tx, {
      productUnitId: u2,
      quantity: 7,
      kind: "stock_in",
      reasonKey: "delivery",
      stockLocationId: back,
      occurredAt: jan(4),
    });
  });
}

describe("the round trip (#758)", () => {
  it("🔴 exports the ledger, imports it into an EMPTY instance, and every balance and cost agrees", async () => {
    await currencies();
    await seedLedger();
    const source = { balances: await balances(), ledger: await ledger() };
    const bytes = await exported(await operator(FULL));

    // The empty instance: the same catalogue — units, a location, currencies —
    // and no ledger. Deliberately NO exchange rate: the file carries the rate
    // each cost was recorded at, and the base amount must come back from THAT,
    // not from whatever the new instance's rate table says (or does not).
    await resetDatabase();
    await bustCurrencyCache();
    await currencies();
    await unit("SKU-1");
    await unit("SKU-2");
    await backRoom();
    expect(await prisma.stockMovement.count()).toBe(0);

    const { preview, result } = await importLedger(await operator(FULL), bytes);
    expect(preview.counts).toEqual({ create: 4, update: 0, skip: 0, error: 0 });
    expect(result.counts).toEqual({ created: 4, updated: 0, skipped: 0, failed: 0 });

    expect(await balances()).toEqual(source.balances);
    expect(source.balances).toEqual({
      "SKU-1": { cached: 12, ledger: 12 },
      "SKU-2": { cached: 7, ledger: 7 },
    });
    // Every movement, by its own id: kind, reason, place, time and the whole
    // cost triple. The foreign cost's base amount is 400 × 3.6725 = 1469.
    expect(await ledger()).toEqual(source.ledger);
    const foreign = Object.values(source.ledger).find((m) => m.costCurrencyCode === "USD")!;
    expect(foreign.unitCostBaseMinor).toBe(1_469);
  });

  it("importing the same file again is a run of skips — the ledger does not double", async () => {
    await currencies();
    await seedLedger();
    const who = await operator(FULL);
    const bytes = await exported(who);
    const before = await balances();

    const { preview, result } = await importLedger(who, bytes);

    expect(preview.counts).toEqual({ create: 0, update: 0, skip: 4, error: 0 });
    expect(result.counts).toEqual({ created: 0, updated: 0, skipped: 4, failed: 0 });
    expect(result.touched).toEqual([]);
    expect(await balances()).toEqual(before);
  });
});

describe("the ledger's refusals reach the file under the ledger's own keys (#758)", () => {
  const refused = [
    // A sale does not get to say what the goods cost (T67.2 AC 4).
    {
      kind: "sold_out",
      reason: "sale",
      quantity: "-1",
      unitCost: "900",
      expected: "unitCost:inventory.cost_not_on_outbound",
    },
    // A `sale` filed as stock coming in.
    {
      kind: "stock_in",
      reason: "sale",
      quantity: "2",
      unitCost: "",
      expected: "reason:inventory.reason_kind_mismatch",
    },
    // Stock coming in, with a negative quantity.
    {
      kind: "stock_in",
      reason: "delivery",
      quantity: "-2",
      unitCost: "",
      expected: "quantity:inventory.movement_sign_mismatch",
    },
  ];

  it("in the preview and in a best-effort apply, row by row", async () => {
    await currencies();
    await unit("SKU-1");
    const who = await operator(FULL);
    const file = csv([
      { productUnit: "SKU-1", kind: "stock_in", reason: "delivery", quantity: "4" },
      ...refused.map((row) => ({ productUnit: "SKU-1", ...row })),
    ]);

    const { preview, result } = await importLedger(who, file);

    const expected = refused.map((row) => row.expected).sort();
    expect(previewKeys(preview).sort()).toEqual(expected);
    expect(failureKeys(result).sort()).toEqual(expected);
    // The good row went in; the refused ones wrote nothing.
    expect(result.counts).toEqual({ created: 1, updated: 0, skipped: 0, failed: 3 });
    expect((await balances())["SKU-1"]).toEqual({ cached: 4, ledger: 4 });
  });

  it("and an all-or-nothing apply stops on the first, with its key, having written nothing", async () => {
    await currencies();
    await unit("SKU-1");
    const file = csv([
      { productUnit: "SKU-1", kind: "stock_in", reason: "delivery", quantity: "4" },
      { productUnit: "SKU-1", ...refused[0]! },
    ]);

    const { result } = await importLedger(await operator(FULL), file, "all_or_nothing");

    expect(result.abortedWithoutWriting).toBe(true);
    expect(failureKeys(result)).toEqual([refused[0]!.expected]);
    expect(await prisma.stockMovement.count()).toBe(0);
  });

  it("a row naming nothing the ledger can move is refused before the ledger is asked", async () => {
    await currencies();
    await unit("SKU-1");
    const file = csv([
      { productUnit: "NOPE", kind: "stock_in", reason: "delivery", quantity: "1" },
      {
        productUnit: "SKU-1",
        location: "attic",
        kind: "stock_in",
        reason: "delivery",
        quantity: "1",
      },
      { productUnit: "SKU-1", kind: "stock_in", reason: "delivery", quantity: "" },
      {
        productUnit: "SKU-1",
        occurredAt: "20/01/2026",
        kind: "stock_in",
        reason: "delivery",
        quantity: "1",
      },
      { id: "1", productUnit: "SKU-1", kind: "stock_in", reason: "delivery", quantity: "1" },
    ]);

    const { result } = await importLedger(await operator(FULL), file);

    expect(failureKeys(result).sort()).toEqual(
      [
        "productUnit:transfer.import.stock_movement.unknown_unit",
        "location:transfer.import.stock_movement.unknown_location",
        "quantity:transfer.import.stock_movement.quantity_required",
        "occurredAt:transfer.import.stock_movement.occurred_at_invalid",
        "id:transfer.import.stock_movement.id_malformed",
      ].sort(),
    );
    expect(await prisma.stockMovement.count()).toBe(0);
  });
});

describe("a blank cost is uncosted, never zero (#758 DoD)", () => {
  it("records no cost at all for a blank amount — not a base-currency zero", async () => {
    await currencies();
    await unit("SKU-1");
    const file = csv([
      { productUnit: "SKU-1", kind: "stock_in", reason: "delivery", quantity: "3", note: "blank" },
      {
        productUnit: "SKU-1",
        kind: "stock_in",
        reason: "delivery",
        quantity: "1",
        unitCost: "0",
        note: "free sample",
      },
      {
        productUnit: "SKU-1",
        kind: "stock_in",
        reason: "delivery",
        quantity: "2",
        unitCost: "700",
        note: "no currency",
      },
    ]);

    const { result } = await importLedger(await operator(FULL), file);
    expect(result.counts.created).toBe(3);

    const byNote = Object.fromEntries(
      (await prisma.stockMovement.findMany()).map((m) => [m.note, m]),
    );
    // Uncosted: all three facts absent, which excludes it from margin rather
    // than valuing it at nothing (T67.1 AC 6).
    expect(byNote.blank).toMatchObject({
      unitCostMinor: null,
      costCurrencyCode: null,
      unitCostBaseMinor: null,
      costRateApplied: null,
    });
    // An explicit zero IS a cost — a free sample is a real, costed receipt.
    expect(byNote["free sample"]).toMatchObject({ unitCostMinor: 0, costCurrencyCode: "AED" });
    // An amount with no currency is the base currency — the ledger's own rule
    // for an operator (D67.2, AC 3a), applied unchanged to a file.
    expect(byNote["no currency"]).toMatchObject({
      unitCostMinor: 700,
      costCurrencyCode: "AED",
      unitCostBaseMinor: 700,
    });
  });

  it("refuses half a cost — a currency or a rate with no amount", async () => {
    await currencies();
    await unit("SKU-1");
    const file = csv([
      {
        productUnit: "SKU-1",
        kind: "stock_in",
        reason: "delivery",
        quantity: "1",
        costCurrency: "USD",
      },
      {
        productUnit: "SKU-1",
        kind: "stock_in",
        reason: "delivery",
        quantity: "1",
        costRate: "3.1",
      },
      {
        productUnit: "SKU-1",
        kind: "stock_in",
        reason: "delivery",
        quantity: "1",
        unitCost: "5",
        costCurrency: "USD",
        costRate: "1e3",
      },
    ]);

    const { result } = await importLedger(await operator(FULL), file);

    expect(failureKeys(result).sort()).toEqual(
      [
        "unitCost:transfer.import.stock_movement.cost_amount_missing",
        "unitCost:transfer.import.stock_movement.cost_amount_missing",
        "costRate:transfer.import.stock_movement.rate_invalid",
      ].sort(),
    );
    expect(await prisma.stockMovement.count()).toBe(0);
  });
});

describe("the cost columns are `inventory_cost.view`'s, in both directions (#758)", () => {
  it("an operator without it exports no cost column, and naming one is refused", async () => {
    await currencies();
    await seedLedger();
    const who = await operator(NO_COST);

    const { header } = cells(await exported(who));
    expect(header).not.toContain("Unit cost (minor units)");
    expect(header).not.toContain("Cost currency");
    expect(header).toContain("Quantity");

    const asked = await exportLedger(who, ["id", "unitCost"]);
    // Refused rather than narrowed to a file without it (`gate.ts`), and said
    // in terms of the column they asked for.
    expect(asked.status).toBe(403);
    expect(asked.body.error.code).toBe("FORBIDDEN");
    expect(asked.body.error.message).toContain("unitCost");

    // The one with it gets them, by default.
    const full = cells(await exported(await operator(FULL))).header;
    expect(full).toContain("Unit cost (minor units)");
    expect(full).toContain("Base currency");
  });

  it("their own file imports, and a file carrying a cost column is refused, not ignored", async () => {
    await currencies();
    await seedLedger();
    const who = await operator(NO_COST);

    // Their export, re-imported: the cost columns are not required of them.
    const { result } = await importLedger(who, await exported(who));
    expect(result.counts).toEqual({ created: 0, updated: 0, skipped: 4, failed: 0 });

    // A full file in their hands. Ignoring the cost column would leave them
    // believing the costs in it had been imported.
    const full = await exported(await operator(FULL));
    await expect(importLedger(who, full)).rejects.toMatchObject({
      key: "transfer.import.file.column_forbidden",
    });
    await expect(importLedger(who, full)).rejects.toBeInstanceOf(ImportFileError);
  });

  it("the import catalogue and the template offer them only the columns they may write", async () => {
    const noCost = await operator(NO_COST);
    const full = await operator(FULL);
    const columnsFor = async (who: Operator) => {
      const res = await app.inject({
        method: "GET",
        url: "/admin/imports/",
        headers: { cookie: who.cookie },
      });
      expect(res.statusCode).toBe(200);
      const importer = (res.json().importers as { key: string; columns: { key: string }[] }[]).find(
        (i) => i.key === KEY,
      )!;
      return importer.columns.map((c) => c.key);
    };
    expect(await columnsFor(noCost)).not.toContain("unitCost");
    expect(await columnsFor(full)).toContain("unitCost");

    const template = await app.inject({
      method: "GET",
      url: `/admin/imports/${KEY}/template?format=csv`,
      headers: { cookie: noCost.cookie },
    });
    expect(template.statusCode).toBe(200);
    expect(template.body).toContain("Quantity");
    expect(template.body).not.toContain("Unit cost");
  });
});

describe("a recorded movement is never changed by a file (#758)", () => {
  it("🔴 refuses an edited row on the column that changed, and skips the rest", async () => {
    await currencies();
    await seedLedger();
    const who = await operator(FULL);
    const { header, rows } = cells(await exported(who));
    const quantity = header.indexOf("Quantity");
    const edited = rows.map((row, index) =>
      index === 0 ? row.map((cell, i) => (i === quantity ? "11" : cell)) : row,
    );
    const file = Buffer.from(
      `\ufeff${[header, ...edited].map((r) => r.join(",")).join("\r\n")}\r\n`,
    );

    const { result } = await importLedger(who, file);

    expect(failureKeys(result)).toEqual(["quantity:transfer.import.stock_movement.recorded"]);
    expect(result.counts).toEqual({ created: 0, updated: 0, skipped: 3, failed: 1 });
    expect((await balances())["SKU-1"]).toEqual({ cached: 12, ledger: 12 });
  });

  it("🔒 refuses another organisation's movement id rather than recording it here", async () => {
    await currencies();
    await seedLedger();
    const bytes = await exported(await operator(FULL));
    // Another tenant with the SAME catalogue handles — unit codes and a
    // location key — so every row resolves there and reaches the matcher. Only
    // the movement ids are ours.
    const other = await prisma.organization.create({
      data: { key: "elsewhere", name: "Elsewhere" },
    });
    const piece = await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } });
    for (const code of ["SKU-1", "SKU-2"]) {
      await prisma.productUnit.create({
        data: {
          organizationId: other.id,
          translationGroupId: `grp-other-${code}`,
          unitOfMeasureId: piece.id,
          code,
        },
      });
    }
    await prisma.stockLocation.createMany({
      data: [
        { organizationId: other.id, key: "default", name: "Default", isDefault: true },
        { organizationId: other.id, key: "back", name: "Back room" },
      ],
    });
    const who = await operator(FULL);
    const elsewhere = { ...who, actor: { ...who.actor, organizationId: other.id } };

    const { result } = await importLedger(elsewhere, bytes);

    expect(result.counts.failed).toBe(4);
    expect(new Set(failureKeys(result))).toEqual(new Set(["id:transfer.import.row.out_of_scope"]));
    expect(await prisma.stockMovement.count()).toBe(4);
  });
});

/** Every piece, by serial, as the columns a reader compares (#1128). */
async function pieces() {
  const items = await prisma.inventoryItem.findMany({
    include: { productUnit: { select: { code: true } } },
    orderBy: { serial: "asc" },
  });
  return Object.fromEntries(
    items.map((item) => [
      item.serial,
      {
        unit: item.productUnit.code,
        state: item.state,
        acquisitionCostMinor: item.acquisitionCostMinor,
        acquisitionCurrencyCode: item.acquisitionCurrencyCode,
        acquisitionCostBaseMinor: item.acquisitionCostBaseMinor,
        acquisitionRateApplied: item.acquisitionRateApplied?.toString() ?? null,
      },
    ]),
  );
}

/** Which piece each movement moved, by movement id. */
async function movedPieces() {
  const rows = await prisma.stockMovement.findMany({
    select: { id: true, inventoryItem: { select: { serial: true } } },
    orderBy: { id: "asc" },
  });
  return Object.fromEntries(rows.map((m) => [m.id, m.inventoryItem?.serial ?? null]));
}

/**
 * The DoD's sentence, as a check over the whole database: every piece is in the
 * state its own movements put it in. A movement written without its state
 * change — or a state change without its movement — fails it.
 */
async function everyPieceAgreesWithItsLedger() {
  const items = await prisma.inventoryItem.findMany({
    select: { serial: true, state: true, movements: { select: { quantity: true } } },
  });
  return items
    .map((item) => ({
      serial: item.serial,
      state: item.state,
      onHand: item.movements.reduce((sum, m) => sum + m.quantity, 0),
    }))
    .filter((item) => item.onHand !== (item.state === "AVAILABLE" ? 1 : 0));
}

describe("a serial-tracked piece moves through its own lifecycle (#1128)", () => {
  it("a receipt naming a new serial receives the piece, and the piece and its receipt carry one cost", async () => {
    await currencies();
    await unit("SKU-S");
    const file = csv([
      {
        occurredAt: jan(5).toISOString(),
        productUnit: "SKU-S",
        kind: "stock_in",
        reason: "delivery",
        quantity: "1",
        serial: "SER-1",
        unitCost: "2500",
      },
      {
        occurredAt: jan(6).toISOString(),
        productUnit: "SKU-S",
        kind: "stock_in",
        reason: "delivery",
        quantity: "1",
        serial: "SER-2",
        unitCost: "400",
        costCurrency: "USD",
        costRate: "3.6725",
      },
    ]);

    const { preview, result } = await importLedger(await operator(FULL), file);

    expect(preview.counts).toEqual({ create: 2, update: 0, skip: 0, error: 0 });
    expect(result.counts).toEqual({ created: 2, updated: 0, skipped: 0, failed: 0 });
    expect(await pieces()).toEqual({
      "SER-1": {
        unit: "SKU-S",
        state: "AVAILABLE",
        acquisitionCostMinor: 2_500,
        acquisitionCurrencyCode: "AED",
        acquisitionCostBaseMinor: 2_500,
        acquisitionRateApplied: "1",
      },
      "SER-2": {
        unit: "SKU-S",
        state: "AVAILABLE",
        acquisitionCostMinor: 400,
        acquisitionCurrencyCode: "USD",
        acquisitionCostBaseMinor: 1_469,
        acquisitionRateApplied: "3.6725",
      },
    });
    // The receipt is the piece's, and says what the piece says it cost.
    const receipts = await prisma.stockMovement.findMany({
      include: { inventoryItem: true },
      orderBy: { occurredAt: "asc" },
    });
    expect(
      receipts.map((m) => ({
        serial: m.inventoryItem?.serial,
        kind: m.kind,
        quantity: m.quantity,
        occurredAt: m.occurredAt.toISOString(),
        cost: [m.unitCostMinor, m.costCurrencyCode, m.unitCostBaseMinor],
        acquiredAt: m.inventoryItem?.acquiredAt?.toISOString(),
      })),
    ).toEqual([
      {
        serial: "SER-1",
        kind: "stock_in",
        quantity: 1,
        occurredAt: jan(5).toISOString(),
        cost: [2_500, "AED", 2_500],
        acquiredAt: jan(5).toISOString(),
      },
      {
        serial: "SER-2",
        kind: "stock_in",
        quantity: 1,
        occurredAt: jan(6).toISOString(),
        cost: [400, "USD", 1_469],
        acquiredAt: jan(6).toISOString(),
      },
    ]);
    expect((await balances())["SKU-S"]).toEqual({ cached: 2, ledger: 2 });
  });

  const outbound = [
    { kind: "sold_out", reason: "sale", state: "SOLD" },
    { kind: "written_off", reason: "damaged", state: "WITHDRAWN" },
    { kind: "returned_to_supplier", reason: "faulty_to_supplier", state: "WITHDRAWN" },
  ] as const;

  it.each(outbound)(
    "a $kind row moves the existing piece to $state, with the movement that explains it",
    async ({ kind, reason, state }) => {
      await currencies();
      const unitId = await unit("SKU-S");
      await receiveItem({ productUnitId: unitId, serial: "SER-9", acquisitionCostMinor: 900 });
      const file = csv([
        { productUnit: "SKU-S", kind, reason, quantity: "-1", serial: "SER-9", note: "by file" },
      ]);

      const { result } = await importLedger(await operator(FULL), file);

      expect(result.counts).toEqual({ created: 1, updated: 0, skipped: 0, failed: 0 });
      const item = await prisma.inventoryItem.findFirstOrThrow({ where: { serial: "SER-9" } });
      expect(item.state).toBe(state);
      const movement = await prisma.stockMovement.findUniqueOrThrow({
        where: { id: result.touched[0]!.recordId },
        include: { reason: true },
      });
      expect([
        movement.inventoryItemId,
        movement.kind,
        movement.reason.key,
        movement.quantity,
        movement.note,
      ]).toEqual([item.id, kind, reason, -1, "by file"]);
      expect((await balances())["SKU-S"]).toEqual({ cached: 0, ledger: 0 });
      expect(await everyPieceAgreesWithItsLedger()).toEqual([]);
    },
  );

  it("a return brings a sold piece back on the shelf", async () => {
    await currencies();
    const unitId = await unit("SKU-S");
    const item = await receiveItem({ productUnitId: unitId, serial: "SER-R" });
    await moveItem(item.id, "SOLD", { kind: "sold_out", reasonKey: "sale" });
    const file = csv([
      {
        productUnit: "SKU-S",
        kind: "returned_in",
        reason: "customer_return",
        quantity: "1",
        serial: "SER-R",
        documentType: "claim",
        documentId: "clm_1",
      },
    ]);

    const { result } = await importLedger(await operator(FULL), file);

    expect(result.counts.created).toBe(1);
    expect((await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).state).toBe(
      "AVAILABLE",
    );
    const movement = await prisma.stockMovement.findUniqueOrThrow({
      where: { id: result.touched[0]!.recordId },
    });
    expect([movement.kind, movement.quantity, movement.documentType, movement.documentId]).toEqual([
      "returned_in",
      1,
      "claim",
      "clm_1",
    ]);
    expect(await everyPieceAgreesWithItsLedger()).toEqual([]);
  });

  // Each refused with its own key, on the column to correct — and each leaves
  // nothing behind: no movement, no piece, no state change. A lifecycle that
  // moved the piece before the ledger refused would fail the last check.
  const refused: { name: string; row: Record<string, string>; expected: string }[] = [
    {
      name: "an adjustment, which moves the count and never the piece",
      row: { kind: "adjustment", reason: "stocktake", quantity: "-1", serial: "SER-9" },
      expected: "serial:transfer.import.stock_movement.serial_no_transition",
    },
    {
      name: "a quantity that is not one piece",
      row: { kind: "sold_out", reason: "sale", quantity: "-2", serial: "SER-9" },
      expected: "quantity:transfer.import.stock_movement.serial_quantity",
    },
    {
      name: "a quantity against its kind's direction",
      row: { kind: "stock_in", reason: "delivery", quantity: "-1", serial: "SER-NEW" },
      expected: "quantity:transfer.import.stock_movement.serial_quantity",
    },
    {
      name: "a receipt of a serial the shop already holds",
      row: { kind: "stock_in", reason: "delivery", quantity: "1", serial: "SER-9" },
      expected: "serial:inventory.serial_taken",
    },
    {
      name: "a sale of a piece the unit never received",
      row: { kind: "sold_out", reason: "sale", quantity: "-1", serial: "SER-GHOST" },
      expected: "serial:transfer.import.stock_movement.serial_unknown",
    },
    {
      name: "a sale of a piece already sold",
      row: { kind: "sold_out", reason: "sale", quantity: "-1", serial: "SER-SOLD" },
      expected: "kind:inventory.item_state_unchanged",
    },
    {
      name: "a cost on a sale, the ledger's own refusal, after the piece was moved",
      row: { kind: "sold_out", reason: "sale", quantity: "-1", serial: "SER-9", unitCost: "5" },
      expected: "unitCost:inventory.cost_not_on_outbound",
    },
    {
      name: "a receipt under a sale's reason, after the piece was created",
      row: { kind: "stock_in", reason: "sale", quantity: "1", serial: "SER-NEW" },
      expected: "reason:inventory.reason_kind_mismatch",
    },
    {
      name: "a kind nobody declared",
      row: { kind: "teleported", reason: "sale", quantity: "-1", serial: "SER-9" },
      expected: "kind:inventory.movement_kind_unknown",
    },
  ];

  it.each(refused)(
    "refuses $name, in the preview and the apply, and writes nothing",
    async ({ row, expected }) => {
      await currencies();
      const unitId = await unit("SKU-S");
      await receiveItem({ productUnitId: unitId, serial: "SER-9" });
      const sold = await receiveItem({ productUnitId: unitId, serial: "SER-SOLD" });
      await moveItem(sold.id, "SOLD", { kind: "sold_out", reasonKey: "sale" });
      const before = {
        pieces: await pieces(),
        ledger: await ledger(),
        balances: await balances(),
      };

      const { preview, result } = await importLedger(
        await operator(FULL),
        csv([{ productUnit: "SKU-S", ...row }]),
      );

      expect(previewKeys(preview)).toEqual([expected]);
      expect(failureKeys(result)).toEqual([expected]);
      expect({
        pieces: await pieces(),
        ledger: await ledger(),
        balances: await balances(),
      }).toEqual(before);
    },
  );

  it("previews a mixed serial file: the receipt is a create, the rest are refused, and nothing moves", async () => {
    await currencies();
    const unitId = await unit("SKU-S");
    await receiveItem({ productUnitId: unitId, serial: "SER-9" });
    const before = { pieces: await pieces(), ledger: await ledger() };
    const file = csv([
      {
        productUnit: "SKU-S",
        kind: "stock_in",
        reason: "delivery",
        quantity: "1",
        serial: "SER-N",
      },
      {
        productUnit: "SKU-S",
        kind: "adjustment",
        reason: "stocktake",
        quantity: "-1",
        serial: "SER-9",
      },
      { productUnit: "SKU-S", kind: "sold_out", reason: "sale", quantity: "-1", serial: "SER-X" },
    ]);
    const who = await operator(FULL);
    const scope = resolveExportScope(getExporter(KEY)!, who.actor);
    const importer = await resolveImportColumns(getImporter(KEY)!, {}, scope, who.actor.grants);
    const preview = await previewImport(importer, await parseImportFile(file, "csv", importer), {
      scope,
      now: new Date(),
    });

    expect(preview.counts).toEqual({ create: 1, update: 0, skip: 0, error: 2 });
    expect(previewKeys(preview)).toEqual([
      "serial:transfer.import.stock_movement.serial_no_transition",
      "serial:transfer.import.stock_movement.serial_unknown",
    ]);
    expect({ pieces: await pieces(), ledger: await ledger() }).toEqual(before);
  });

  it("🔒 a serial of another organisation's is unknown here, and their piece does not move", async () => {
    await currencies();
    await unit("SKU-S");
    const other = await prisma.organization.create({
      data: { key: "elsewhere", name: "Elsewhere" },
    });
    await prisma.stockLocation.create({
      data: { organizationId: other.id, key: "default", name: "Default", isDefault: true },
    });
    const piece = await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } });
    const theirUnit = await prisma.productUnit.create({
      data: {
        organizationId: other.id,
        translationGroupId: "grp-other-SKU-S",
        unitOfMeasureId: piece.id,
        code: "SKU-S",
      },
    });
    await receiveItem({ productUnitId: theirUnit.id, serial: "SER-THEIRS" });

    const { result } = await importLedger(
      await operator(FULL),
      csv([
        {
          productUnit: "SKU-S",
          kind: "sold_out",
          reason: "sale",
          quantity: "-1",
          serial: "SER-THEIRS",
        },
      ]),
    );

    expect(failureKeys(result)).toEqual(["serial:transfer.import.stock_movement.serial_unknown"]);
    const theirs = await prisma.inventoryItem.findFirstOrThrow({ where: { serial: "SER-THEIRS" } });
    expect(theirs.state).toBe("AVAILABLE");
  });

  /**
   * A serial-tracked shop's ledger: pieces costed in the base and a foreign
   * currency and one uncosted, one sold, one written off, one sold and brought
   * back — beside a counted unit, so the two kinds of stock share the file.
   */
  async function seedPieces(): Promise<void> {
    const serialUnit = await unit("SKU-S");
    const counted = await unit("SKU-1");
    await backRoom();
    const a = await receiveItem({
      productUnitId: serialUnit,
      serial: "SER-A",
      acquisitionCostMinor: 1_500,
      receipt: { occurredAt: jan(1) },
    });
    const b = await receiveItem({
      productUnitId: serialUnit,
      serial: "SER-B",
      acquisitionCostMinor: 400,
      acquisitionCurrencyCode: "USD",
      acquisitionRateOverride: "3.6725",
      receipt: { occurredAt: jan(1, 10) },
    });
    const c = await receiveItem({
      productUnitId: serialUnit,
      serial: "SER-C",
      receipt: { occurredAt: jan(1, 11) },
    });
    await receiveItem({
      productUnitId: serialUnit,
      serial: "SER-D",
      acquisitionCostMinor: 1_700,
      receipt: { occurredAt: jan(1, 12) },
    });
    await moveItem(a.id, "SOLD", {
      kind: "sold_out",
      reasonKey: "sale",
      occurredAt: jan(2),
      documentType: "order",
      documentId: "ord_1",
    });
    await moveItem(b.id, "WITHDRAWN", {
      kind: "written_off",
      reasonKey: "damaged",
      occurredAt: jan(3),
    });
    await moveItem(c.id, "SOLD", { kind: "sold_out", reasonKey: "sale", occurredAt: jan(4) });
    await moveItem(c.id, "AVAILABLE", {
      kind: "returned_in",
      reasonKey: "customer_return",
      occurredAt: jan(5),
    });
    await prisma.$transaction((tx) =>
      recordMovement(tx, {
        productUnitId: counted,
        quantity: 6,
        kind: "stock_in",
        reasonKey: "delivery",
        occurredAt: jan(2, 8),
        cost: { amountMinor: 300 },
      }),
    );
  }

  it("🔴 exports a serial-tracked ledger, imports it into an EMPTY instance, and every piece, state, cost and balance agrees", async () => {
    await currencies();
    await seedPieces();
    const source = {
      pieces: await pieces(),
      moved: await movedPieces(),
      balances: await balances(),
      ledger: await ledger(),
    };
    expect(Object.values(source.pieces).map((p) => p.state)).toEqual([
      "SOLD",
      "WITHDRAWN",
      "AVAILABLE",
      "AVAILABLE",
    ]);
    const bytes = await exported(await operator(FULL));

    // The empty instance: the catalogue, no ledger, no pieces — and no rate
    // table, so a foreign cost's base amount comes from the file's rate.
    await resetDatabase();
    await bustCurrencyCache();
    await currencies();
    await unit("SKU-S");
    await unit("SKU-1");
    await backRoom();
    expect(await prisma.inventoryItem.count()).toBe(0);

    const { preview, result } = await importLedger(await operator(FULL), bytes);

    expect(preview.counts).toEqual({ create: 9, update: 0, skip: 0, error: 0 });
    expect(result.counts).toEqual({ created: 9, updated: 0, skipped: 0, failed: 0 });
    expect(await pieces()).toEqual(source.pieces);
    expect(await movedPieces()).toEqual(source.moved);
    expect(await balances()).toEqual(source.balances);
    expect(source.balances).toEqual({
      "SKU-1": { cached: 6, ledger: 6 },
      "SKU-S": { cached: 2, ledger: 2 },
    });
    expect(await ledger()).toEqual(source.ledger);
    expect(await everyPieceAgreesWithItsLedger()).toEqual([]);

    // And again: every row is recorded, so every row is a skip.
    const again = await importLedger(await operator(FULL), bytes);
    expect(again.result.counts).toEqual({ created: 0, updated: 0, skipped: 9, failed: 0 });
    expect(await pieces()).toEqual(source.pieces);
  });
});
