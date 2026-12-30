import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

vi.mock("../../../src/lib/queue/queues.js", () => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asOperatorIn } = await import("../../helpers/actors.js");
const { recordMovement } = await import("../../../src/services/inventory/ledger.js");
const { ensureImplicitUnit } =
  await import("../../../src/repositories/catalog/product-unit.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/**
 * Stock across products, and the count of it (D5 of #1470).
 *
 * The arithmetic of a close is `test/integration/stocktake.test.ts`; this is the
 * desk in front of it, and what the close does to what is on sale.
 *
 * Scenarios: docs/endpoints/scenarios/admin-inventory/ (`units`, `stocktakes…`).
 */

const BASE = "/admin/inventory/stocktakes";

let app: FastifyInstance;
let typeId: string;
let counter: string;
let supervisor: string;
let stock: string;
let outsider: string;
let seq = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  typeId = (
    await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    })
  ).id;
  counter = (await asAdminWithCapability(app, ["stocktake:manage"])).cookie!;
  supervisor = (await asAdminWithCapability(app, ["stocktake:manage", "stocktake_review:manage"]))
    .cookie!;
  stock = (await asAdminWithCapability(app, ["settings:manage"])).cookie!;
  const other = await prisma.organization.create({ data: { key: "other", name: "Other" } });
  outsider = (
    await asOperatorIn(app, other, [
      "stocktake:manage",
      "stocktake_review:manage",
      "settings:manage",
    ])
  ).cookie!;
});

async function aUnit(
  quantity: number,
  data: { lowStockThreshold?: number; tracksQuantity?: boolean; retiredAt?: Date } = {},
) {
  seq += 1;
  const title = `Lamp ${seq}`;
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: typeId,
      title,
      slug: `lamp-${seq}`,
      locale: "en",
      status: "PUBLISHED",
      data: { availability: "in_stock", price_cents: 1000, reference: `REF-${seq}-X` },
    },
  });
  const { id } = await ensureImplicitUnit(entry.id);
  const unit = await prisma.productUnit.update({
    where: { id },
    data: {
      quantity,
      tracksQuantity: true,
      availability: quantity > 0 ? "in_stock" : "sold",
      ...data,
    },
  });
  return { id, entryId: entry.id, title, code: unit.code! };
}

const ask = (
  method: "GET" | "POST" | "PUT",
  url: string,
  cookie: string | undefined,
  payload?: object,
) =>
  app.inject({
    method,
    url,
    headers: cookie
      ? { cookie, ...(cookie === outsider ? { "x-organization": "other" } : {}) }
      : {},
    ...(payload ? { payload } : {}),
  });

async function opened(body: object = {}) {
  const res = await ask("POST", BASE, counter, body);
  expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
  return res.json().stocktake.id as string;
}
const count = (id: string, counts: [string, number][], cookie = counter) =>
  ask("PUT", `${BASE}/${id}/counts`, cookie, {
    counts: counts.map(([productUnitId, countedQuantity]) => ({ productUnitId, countedQuantity })),
  });
const complete = (id: string, cookie: string | undefined = supervisor) =>
  ask("POST", `${BASE}/${id}/complete`, cookie);
const unitNow = (id: string) => prisma.productUnit.findUniqueOrThrow({ where: { id } });
const audited = async (targetId: string) =>
  (await prisma.auditLog.findMany({ where: { targetId }, orderBy: { createdAt: "asc" } })).map(
    (row) => [row.action, row.metadata],
  );

/** A location beside the default one, with `quantity` of the unit moved to it from there. */
async function shelfWith(unitId: string, quantity: number, key = "display") {
  const from = await prisma.stockLocation.findFirstOrThrow({
    where: { organizationId: ROOT_ORGANIZATION_ID, isDefault: true },
  });
  const shelf = await prisma.stockLocation.upsert({
    where: { organizationId_key: { organizationId: ROOT_ORGANIZATION_ID, key } },
    update: {},
    create: { organizationId: ROOT_ORGANIZATION_ID, key, name: "Display" },
  });
  const res = await ask("POST", "/admin/inventory/transfers", stock, {
    productUnitId: unitId,
    fromLocationId: from.id,
    toLocationId: shelf.id,
    quantity,
  });
  expect(res.statusCode, res.body).toBe(201);
  return { from, shelf };
}
/** A unit whose stock came in through the ledger, as a shop's does. */
async function received(quantity: number) {
  // The unit opens with its one piece on the ledger.
  const unit = await aUnit(1);
  if (quantity === 1) return unit;
  await prisma.$transaction((tx) =>
    recordMovement(tx, {
      productUnitId: unit.id,
      quantity: quantity - 1,
      kind: "stock_in",
      reasonKey: "delivery",
    }),
  );
  return unit;
}

describe("a location's units and its count (#358)", () => {
  it("lists what a location holds, each with the figure there", async () => {
    const here = await received(5);
    await received(9);
    const gone = await received(2);
    const { from, shelf } = await shelfWith(here.id, 3);
    await shelfWith(gone.id, 2);
    await ask("POST", "/admin/inventory/transfers", stock, {
      productUnitId: gone.id,
      fromLocationId: shelf.id,
      toLocationId: from.id,
      quantity: 2,
    });
    const at = async (query: string, cookie = stock) =>
      (await ask("GET", `/admin/inventory/units${query}`, cookie))
        .json()
        .units.map((u: { id: string; quantity: number; quantityAtLocation: number | null }) => [
          u.id,
          u.quantity,
          u.quantityAtLocation,
        ]);
    expect(await at(`?locationId=${shelf.id}`)).toEqual([[here.id, 5, 3]]);
    expect(await at(`?locationId=${from.id}&ids=${here.id}`)).toEqual([[here.id, 5, 2]]);
    expect(await at(`?ids=${here.id}`)).toEqual([[here.id, 5, null]]);
    expect(await at(`?locationId=${shelf.id}`, outsider), "another organisation's").toEqual([]);
  });

  it("🔴 counts one location: its figure, its movements, its correction", async () => {
    const unit = await received(10);
    await received(4);
    const { from, shelf } = await shelfWith(unit.id, 6);
    const res = await ask("POST", BASE, counter, { stockLocationId: shelf.id });
    expect(res.statusCode, res.body).toBe(201);
    const { stocktake } = res.json();
    expect(stocktake).toMatchObject({
      lines: 1,
      location: { id: shelf.id, key: "display", name: "Display" },
    });
    // Sold from the default location while the shelf is counted: no business of this count.
    await prisma.$transaction((tx) =>
      recordMovement(tx, {
        productUnitId: unit.id,
        quantity: -1,
        kind: "sold_out",
        reasonKey: "sale",
      }),
    );
    expect((await count(stocktake.id, [[unit.id, 5]])).statusCode).toBe(200);
    expect((await complete(stocktake.id)).statusCode).toBe(200);
    const line = (await ask("GET", `${BASE}/${stocktake.id}/lines`, counter)).json().lines[0];
    expect(line).toMatchObject({ expectedAtSnapshot: 6, movedSinceSnapshot: 0, adjustment: -1 });
    const held = (await ask("GET", `/admin/inventory/units/${unit.id}/locations`, stock))
      .json()
      .locations.map((l: { id: string; quantity: number }) => [l.id, l.quantity]);
    expect(held).toEqual([
      [from.id, 3],
      [shelf.id, 5],
    ]);
    expect((await unitNow(unit.id)).quantity).toBe(8);
  });

  it("🔴 left out, it is the default location's: what is elsewhere is not expected there", async () => {
    const unit = await received(10);
    const { from, shelf } = await shelfWith(unit.id, 6);
    const id = await opened();
    // The same unit is countable at the other place meanwhile, and not twice at one.
    await opened({ stockLocationId: shelf.id });
    expect((await ask("POST", BASE, counter, { stockLocationId: from.id })).statusCode).toBe(409);
    await count(id, [[unit.id, 4]]);
    const done = await complete(id);
    expect(done.json().stocktake).toMatchObject({ linesAdjusted: 0, location: { id: from.id } });
    expect((await unitNow(unit.id)).quantity).toBe(10);
  });

  it("names a unit the location is not known to hold, and refuses a place it cannot count", async () => {
    const [held, found] = [await received(2), await received(1)];
    const { shelf } = await shelfWith(held.id, 1);
    const id = await opened({ stockLocationId: shelf.id, productUnitIds: [found.id] });
    const line = (await ask("GET", `${BASE}/${id}/lines`, counter)).json().lines[0];
    expect(line).toMatchObject({ productUnitId: found.id, expectedAtSnapshot: 0 });

    const other = await prisma.organization.findUniqueOrThrow({ where: { key: "other" } });
    const theirs = await prisma.stockLocation.create({
      data: { organizationId: other.id, key: "x", name: "X" },
    });
    const retired = await prisma.stockLocation.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        key: "old",
        name: "Old",
        retiredAt: new Date(),
      },
    });
    const refused = async (stockLocationId: string) => {
      const res = await ask("POST", BASE, counter, { stockLocationId });
      return [res.statusCode, res.json().error.messageKey ?? res.body];
    };
    expect((await refused(theirs.id))[0]).toBe(404);
    expect((await refused(retired.id))[0]).toBe(409);
  });
});

describe("GET /admin/inventory/units", () => {
  const units = async (query = "", cookie = stock) => {
    const res = await ask("GET", `/admin/inventory/units${query}`, cookie);
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    return res.json() as { units: { id: string; product: object }[]; total: number };
  };
  const ids = async (query: string) => (await units(query)).units.map((unit) => unit.id);

  it("S1 S5 lists every unit, the emptiest first, with its product", async () => {
    const full = await aUnit(9);
    const empty = await aUnit(0);
    const low = await aUnit(2, { lowStockThreshold: 2 });
    const all = await units();
    expect(all.units.map((unit) => unit.id)).toEqual([empty.id, low.id, full.id]);
    expect(all.units[1]).toMatchObject({
      code: low.code,
      quantity: 2,
      lowStockThreshold: 2,
      product: { entryId: low.entryId, title: low.title },
    });
    const second = await units("?pageSize=1&page=2");
    expect(second.units.map((unit) => unit.id)).toEqual([low.id]);
    expect(second.total).toBe(3);
  });

  it("S2 S3 S4 narrows to low, to out, to a search, and hides what is retired", async () => {
    const full = await aUnit(9, { lowStockThreshold: 2 });
    const low = await aUnit(2, { lowStockThreshold: 2 });
    const empty = await aUnit(0);
    await aUnit(0, { tracksQuantity: false });
    const retired = await aUnit(0, { retiredAt: new Date() });
    expect(await ids("?stock=low")).toEqual([low.id]);
    expect(await ids("?stock=out")).toEqual([empty.id]);
    expect(await ids(`?q=${full.code.toLowerCase()}`)).toEqual([full.id]);
    expect(await ids(`?q=${encodeURIComponent(low.title.toUpperCase())}`)).toEqual([low.id]);
    expect((await units("?q=zqx")).total).toBe(0);
    expect(await ids("")).not.toContain(retired.id);
    expect(await ids("?includeRetired=true")).toContain(retired.id);
  });

  it("S6 S7 S8 refuses what it does not take, and whoever may not read stock", async () => {
    await aUnit(3);
    expect((await ask("GET", "/admin/inventory/units?stock=none", stock)).statusCode).toBe(400);
    expect((await ask("GET", "/admin/inventory/units?limit=5", stock)).statusCode).toBe(400);
    expect((await ask("GET", "/admin/inventory/units", undefined)).statusCode).toBe(401);
    const none = (await asAdminWithCapability(app, ["content:manage"])).cookie;
    expect((await ask("GET", "/admin/inventory/units", none)).statusCode).toBe(403);
    expect((await units("", outsider)).total).toBe(0);
  });
});

describe("POST /admin/inventory/stocktakes", () => {
  it("S1 S2 opens a count of every tracked unit, or of the ones named", async () => {
    const one = await aUnit(4);
    await aUnit(5);
    await aUnit(1, { tracksQuantity: false });
    const res = await ask("POST", BASE, counter, { note: "Spring" });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    const { stocktake } = res.json();
    expect(stocktake).toMatchObject({
      state: "OPEN",
      note: "Spring",
      completedAt: null,
      closedBy: null,
      lines: 2,
      linesCounted: 0,
      linesAdjusted: 0,
    });
    expect(stocktake.openedBy).not.toBeNull();
    expect(await audited(stocktake.id)).toEqual([
      ["stocktake.opened", { lines: 2, stockLocationId: stocktake.location.id }],
    ]);
    // A unit on an open count is refused a second one (#8: F-094), so the
    // narrowed count names a unit the first did not snapshot.
    const later = await aUnit(3);
    const named = await ask("POST", BASE, counter, { productUnitIds: [later.id] });
    expect(named.json().stocktake.lines).toBe(1);
    const again = await ask("POST", BASE, counter, { productUnitIds: [one.id] });
    expect(again.statusCode).toBe(409);
    const { error } = again.json();
    expect(error.key).toBe("inventory.stocktake_unit_already_counted");
    // Which count, as a person knows it; its id is for the link, not the sentence.
    expect(error.details.stocktake).toEqual({
      id: stocktake.id,
      note: "Spring",
      openedBy: { id: stocktake.openedBy.id, name: stocktake.openedBy.displayName },
      location: stocktake.location,
    });
    expect(error.message).not.toContain(stocktake.id);
  });

  it("S3 S4 S5 S6 refuses a count of nothing, and whoever may not open one", async () => {
    const untracked = await aUnit(1, { tracksQuantity: false });
    const ours = await aUnit(1);
    expect((await ask("POST", BASE, counter, { productUnitIds: [untracked.id] })).statusCode).toBe(
      422,
    );
    expect((await ask("POST", BASE, outsider, { productUnitIds: [ours.id] })).statusCode).toBe(422);
    const many = Array.from({ length: 501 }, (_, at) => `u${at}`);
    expect((await ask("POST", BASE, counter, { productUnitIds: many })).statusCode).toBe(400);
    expect((await ask("POST", BASE, counter, { productUnitIds: [] })).statusCode).toBe(400);
    expect((await ask("POST", BASE, counter, { freeze: true })).statusCode).toBe(400);
    expect((await ask("POST", BASE, undefined, {})).statusCode).toBe(401);
    expect((await ask("POST", BASE, stock, {})).statusCode).toBe(403);
    expect(await prisma.stocktake.count()).toBe(0);
  });
});

describe("POST /admin/inventory/stocktakes — the place it names (#368)", () => {
  it("is 404 for a location nobody has, and the document says so", async () => {
    await aUnit(3);
    const res = await ask("POST", BASE, counter, { stockLocationId: "nowhere" });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(404);
    expect(res.json().error.key).toBe("inventory.location_not_found");
    expect(await prisma.stocktake.count()).toBe(0);
    const { paths } = app.swagger() as unknown as {
      paths: Record<string, { post?: { responses: Record<string, unknown> } }>;
    };
    expect(Object.keys(paths[BASE]!.post!.responses)).toContain("404");
  });
});

describe("the reads of a stocktake", () => {
  it("lists them newest first, narrows by state, and shows one with its progress", async () => {
    const a = await aUnit(4);
    await aUnit(5);
    const first = await opened();
    await count(first, [[a.id, 4]]);
    await complete(first);
    const second = await opened();
    await count(second, [[a.id, 4]]);

    const all = (await ask("GET", BASE, counter)).json();
    expect(all.stocktakes.map((row: { id: string }) => row.id)).toEqual([second, first]);
    expect(all.total).toBe(2);
    const closed = (await ask("GET", `${BASE}?state=COMPLETED`, counter)).json();
    expect(closed.stocktakes.map((row: { id: string }) => row.id)).toEqual([first]);
    expect(closed.total).toBe(1);
    const one = (await ask("GET", `${BASE}/${second}`, counter)).json();
    expect(one.stocktake).toMatchObject({ lines: 2, linesCounted: 1, linesAdjusted: 0 });
  });

  it("refuses what it does not take, and whoever may not read it", async () => {
    await aUnit(4);
    const id = await opened();
    const codes = async (cookie: string | undefined) => [
      (await ask("GET", BASE, cookie)).statusCode,
      (await ask("GET", `${BASE}/${id}`, cookie)).statusCode,
      (await ask("GET", `${BASE}/${id}/lines`, cookie)).statusCode,
    ];
    expect(await codes(undefined)).toEqual([401, 401, 401]);
    expect(await codes(stock)).toEqual([403, 403, 403]);
    expect(await codes(outsider)).toEqual([200, 404, 404]);
    expect((await ask("GET", BASE, outsider)).json().total).toBe(0);
    expect((await ask("GET", `${BASE}/none`, counter)).statusCode).toBe(404);
    expect((await ask("GET", `${BASE}/none/lines`, counter)).statusCode).toBe(404);
    expect((await ask("GET", `${BASE}?state=DONE`, counter)).statusCode).toBe(400);
    expect((await ask("GET", `${BASE}?limit=1`, counter)).statusCode).toBe(400);
    expect((await ask("GET", `${BASE}/${id}/lines?limit=1`, counter)).statusCode).toBe(400);
  });
});

describe("GET /admin/inventory/stocktakes/{id} — #97 (3): the supervisor reads what they close", () => {
  it("🔴 #97 (3): holding stocktake_review:manage alone reads a count and closes it", async () => {
    const a = await aUnit(4);
    const id = await opened();
    await count(id, [[a.id, 4]]);
    const reviewer = (await asAdminWithCapability(app, ["stocktake_review:manage"])).cookie!;
    const one = await ask("GET", `${BASE}/${id}`, reviewer);
    expect(one.statusCode, "closing a count without being able to look at it").toBe(200);
    // 🔴 And finds it (#348): the list was 403, so a count to close came as a link.
    const listed = await ask("GET", BASE, reviewer);
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.json().stocktakes.map((row: { id: string }) => row.id)).toEqual([id]);
    expect((await complete(id, reviewer)).statusCode).toBe(200);
  });
});

describe("PUT /admin/inventory/stocktakes/{id}/counts", () => {
  it("🔴 #267 names every count the stocktake has no line for, and keeps none of the batch", async () => {
    const inside = await aUnit(4);
    const id = await opened();
    const [late, later] = [await aUnit(1), await aUnit(2)];
    const res = await count(id, [
      [late.id, 1],
      [inside.id, 4],
      [later.id, 2],
    ]);
    expect(res.statusCode, res.body.slice(0, 300)).toBe(422);
    expect(res.json().error).toMatchObject({
      code: "VALIDATION_FAILED",
      key: "inventory.stocktake_line_not_in_count",
      details: {
        lines: [
          { productUnitId: late.id, inventoryItemId: null },
          { productUnitId: later.id, inventoryItemId: null },
        ],
      },
    });
    expect(res.json().error.details.fields).toHaveProperty("productUnitId");
    const { lines } = (await ask("GET", `${BASE}/${id}/lines`, counter)).json();
    expect(lines.map((line: { countedQuantity: number | null }) => line.countedQuantity)).toEqual([
      null,
    ]);
  });

  it("S1 records what was found, and a recount replaces it", async () => {
    const a = await aUnit(4);
    const b = await aUnit(5);
    const id = await opened();
    const res = await count(id, [
      [a.id, 4],
      [b.id, 3],
    ]);
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.json()).toMatchObject({ recorded: 2, stocktake: { linesCounted: 2 } });
    await count(id, [[b.id, 5]]);
    const { lines } = (await ask("GET", `${BASE}/${id}/lines`, counter)).json();
    expect(
      Object.fromEntries(
        lines.map((line: { productUnitId: string; countedQuantity: number }) => [
          line.productUnitId,
          line.countedQuantity,
        ]),
      ),
    ).toEqual({ [a.id]: 4, [b.id]: 5 });
    expect((await audited(id)).slice(1)).toEqual([
      ["stocktake.counted", { recorded: 2 }],
      ["stocktake.counted", { recorded: 1 }],
    ]);
  });

  it("S2 S3 records none of a body that names a unit it never listed", async () => {
    const a = await aUnit(4);
    const id = await opened();
    const later = await aUnit(1);
    const res = await count(id, [
      [a.id, 4],
      [later.id, 1],
    ]);
    expect(res.statusCode).toBe(422);
    expect((await ask("GET", `${BASE}/${id}`, counter)).json().stocktake.linesCounted).toBe(0);
    expect((await count(id, [[a.id, -1]])).statusCode).toBe(400);
    expect((await count(id, [[a.id, 1.5]])).statusCode).toBe(400);
    const many = Array.from({ length: 201 }, (_, at): [string, number] => [`u${at}`, 1]);
    expect((await count(id, many)).statusCode).toBe(400);
  });

  it("S4 S5 S6 S7 refuses a closed count, and whoever may not count", async () => {
    const a = await aUnit(4);
    const id = await opened();
    expect((await count(id, [[a.id, 1]], outsider)).statusCode).toBe(404);
    expect((await count("none", [[a.id, 1]])).statusCode).toBe(404);
    expect((await count(id, [[a.id, 1]], stock)).statusCode).toBe(403);
    expect((await count(id, [[a.id, 1]], "")).statusCode).toBe(401);
    await count(id, [[a.id, 4]]);
    await complete(id);
    expect((await count(id, [[a.id, 1]])).statusCode).toBe(409);
    const { lines } = (await ask("GET", `${BASE}/${id}/lines`, counter)).json();
    expect(lines[0].countedQuantity).toBe(4);
  });
});

describe("POST /admin/inventory/stocktakes/{id}/complete", () => {
  it("S1 adjusts what disagrees after what moved, and the lines say why", async () => {
    const a = await aUnit(10);
    const b = await aUnit(5);
    const id = await opened();
    await prisma.$transaction((tx) =>
      recordMovement(tx, {
        productUnitId: a.id,
        quantity: -2,
        kind: "sold_out",
        reasonKey: "sale",
      }),
    );
    await count(id, [[a.id, 7]]);
    const res = await complete(id);
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.json().stocktake).toMatchObject({
      state: "COMPLETED",
      lines: 2,
      linesCounted: 1,
      linesAdjusted: 1,
    });
    expect(res.json().stocktake.closedBy).not.toBeNull();
    expect((await unitNow(a.id)).quantity).toBe(7);
    expect((await unitNow(b.id)).quantity).toBe(5);

    const lines = (query: string) =>
      ask("GET", `${BASE}/${id}/lines${query}`, counter).then((answer) => answer.json().lines);
    expect(await lines("?adjusted=true")).toMatchObject([
      {
        productUnitId: a.id,
        product: { entryId: a.entryId, title: a.title },
        code: a.code,
        expectedAtSnapshot: 10,
        countedQuantity: 7,
        movedSinceSnapshot: -2,
        adjustment: -1,
        movementId: expect.any(String),
      },
    ]);
    expect(await lines("?counted=false")).toMatchObject([
      { productUnitId: b.id, countedQuantity: null, adjustment: null },
    ]);
    expect((await audited(id)).at(-1)).toEqual([
      "stocktake.completed",
      { linesCounted: 1, linesAdjusted: 1 },
    ]);
  });

  it("S2 takes an empty shelf off sale, and puts found stock on it", async () => {
    const gone = await aUnit(3);
    const found = await aUnit(0);
    const held = await aUnit(2);
    // A real hold of the two, which is what keeps a counted unit `reserved`
    // (#8: F-092).
    const hold = await prisma.reservation.create({
      data: {
        productEntryId: held.entryId,
        productUnitId: held.id,
        exclusive: false,
        quantity: 2,
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    await prisma.productUnit.update({ where: { id: held.id }, data: { availability: "reserved" } });
    const id = await opened();
    await count(id, [
      [gone.id, 0],
      [found.id, 4],
      [held.id, 0],
    ]);
    expect((await complete(id)).statusCode).toBe(200);
    expect(await unitNow(gone.id)).toMatchObject({ quantity: 0, availability: "sold" });
    expect(await unitNow(found.id)).toMatchObject({ quantity: 4, availability: "in_stock" });
    // Nothing is left for the hold to keep, so the unit is sold out; the hold
    // itself ends by its own path.
    expect(await unitNow(held.id)).toMatchObject({ quantity: 0, availability: "sold" });
    expect((await prisma.reservation.findUniqueOrThrow({ where: { id: hold.id } })).status).toBe(
      "ACTIVE",
    );
    const entry = await prisma.entry.findUniqueOrThrow({ where: { id: found.entryId } });
    expect(entry.data).toMatchObject({ availability: "in_stock" });
  });

  it("🔒 S3 posts a count once, of two closes at once", async () => {
    const a = await aUnit(4);
    const id = await opened();
    await count(id, [[a.id, 1]]);
    const both = await Promise.all([complete(id), complete(id)]);
    expect(both.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    expect((await unitNow(a.id)).quantity).toBe(1);
    expect(
      await prisma.stockMovement.count({ where: { documentType: "stocktake", documentId: id } }),
    ).toBe(1);
    expect((await complete(id)).statusCode).toBe(409);
  });

  it("🔒 S4 S5 S6 is the supervisor's: whoever counts may not close", async () => {
    const a = await aUnit(4);
    const id = await opened();
    await count(id, [[a.id, 1]]);
    expect((await complete(id, "")).statusCode).toBe(401);
    expect((await complete(id, counter)).statusCode).toBe(403);
    expect((await complete(id, outsider)).statusCode).toBe(404);
    expect((await complete("none")).statusCode).toBe(404);
    expect((await unitNow(a.id)).quantity).toBe(4);
  });
});

describe("POST /admin/inventory/stocktakes/{id}/abandon", () => {
  it("S1 S2 closes it without touching the stock", async () => {
    const a = await aUnit(4);
    const id = await opened();
    await count(id, [[a.id, 1]]);
    const res = await ask("POST", `${BASE}/${id}/abandon`, counter);
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.json().stocktake).toMatchObject({ state: "ABANDONED", linesAdjusted: 0 });
    expect(res.json().stocktake.closedBy).not.toBeNull();
    expect((await unitNow(a.id)).quantity).toBe(4);
    expect(await prisma.stockMovement.count({ where: { documentId: id } })).toBe(0);
    expect((await audited(id)).at(-1)).toEqual(["stocktake.abandoned", {}]);
    expect((await ask("POST", `${BASE}/${id}/abandon`, counter)).statusCode).toBe(409);
    expect((await complete(id)).statusCode).toBe(409);
  });

  it("S3 S4 S5 refuses an id nobody has, and whoever may not", async () => {
    await aUnit(4);
    const id = await opened();
    expect((await ask("POST", `${BASE}/none/abandon`, counter)).statusCode).toBe(404);
    expect((await ask("POST", `${BASE}/${id}/abandon`, undefined)).statusCode).toBe(401);
    expect((await ask("POST", `${BASE}/${id}/abandon`, stock)).statusCode).toBe(403);
    expect((await ask("POST", `${BASE}/${id}/abandon`, outsider)).statusCode).toBe(404);
    expect((await prisma.stocktake.findUniqueOrThrow({ where: { id } })).state).toBe("OPEN");
  });

  it("belongs to the organisation that opened it", async () => {
    await aUnit(4);
    const id = await opened();
    expect((await prisma.stocktake.findUniqueOrThrow({ where: { id } })).organizationId).toBe(
      ROOT_ORGANIZATION_ID,
    );
  });
});
