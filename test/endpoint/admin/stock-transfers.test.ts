import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

/**
 * #132 — `POST /admin/inventory/transfers`: stock from one location to another.
 *
 * One transaction writes the pair of movements. It refuses below zero at the
 * source location as an adjustment does, is audited and idempotent, and needs
 * the stock capability.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asAdminWithout, asOperatorIn, giveSystemRole } =
  await import("../../helpers/actors.js");
const { logger } = await import("../../../src/lib/logger.js");
const { expectError } = await import("../../helpers/contract.js");
const { ensureImplicitUnit } =
  await import("../../../src/repositories/catalog/product-unit.repository.js");

let app: FastifyInstance;
let cookie: string;
let slug = 0;
const KEY = "5d3c0a9e-1a2b-4c3d-8e4f-5a6b7c8d9e01";

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  const admin = await prisma.user.create({ data: { email: "stock@x.com", role: "ADMIN" } });
  await giveSystemRole(admin.id, "super_admin");
  cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
});

/** A unit holding `stock` at the default location, and a second location. */
async function world(stock = 10) {
  const type = await prisma.contentType.upsert({
    where: { key: "product" },
    update: {},
    create: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  slug += 1;
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: `p${slug}`,
      slug: `p${slug}`,
      status: "PUBLISHED",
      data: { price_cents: 1000, availability: "in_stock" },
    },
  });
  const unit = await ensureImplicitUnit(entry.id);
  const from = await prisma.stockLocation.findFirstOrThrow({
    where: { organizationId: unit.organizationId, isDefault: true },
  });
  const to = await prisma.stockLocation.create({
    data: { organizationId: unit.organizationId, key: `shop${slug}`, name: "Shop floor" },
  });
  // A unit made for a product that is in stock starts with one piece.
  if (stock > 1) {
    const res = await app.inject({
      method: "POST",
      url: `/admin/inventory/units/${unit.id}/movements`,
      headers: { cookie },
      payload: { quantity: stock - 1, reasonKey: "delivery" },
    });
    expect(res.statusCode, res.body).toBe(201);
  }
  return { unit, from, to };
}

const transfer = (payload: unknown, headers: Record<string, string> = { cookie }) =>
  app.inject({
    method: "POST",
    url: "/admin/inventory/transfers",
    headers,
    payload: payload as object,
  });
const heldAt = async (unitId: string, locationId: string) =>
  (
    await prisma.stockMovement.aggregate({
      where: { productUnitId: unitId, stockLocationId: locationId },
      _sum: { quantity: true },
    })
  )._sum.quantity ?? 0;

describe("POST /admin/inventory/transfers — #132", () => {
  it("S1 201 — writes the movement out and the movement in, and the unit's total does not move", async () => {
    const { unit, from, to } = await world(10);
    const before = (await prisma.productUnit.findUniqueOrThrow({ where: { id: unit.id } }))
      .quantity;

    const res = await transfer({
      productUnitId: unit.id,
      fromLocationId: from.id,
      toLocationId: to.id,
      quantity: 4,
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().transfer).toMatchObject({ quantity: 4, balances: { from: 6, to: 4 } });

    expect(await heldAt(unit.id, from.id)).toBe(6);
    expect(await heldAt(unit.id, to.id)).toBe(4);
    const pair = await prisma.stockMovement.findMany({
      where: { documentType: "stock_transfer", documentId: res.json().transfer.id },
    });
    expect(pair.map((row) => row.quantity).sort((a, b) => a - b)).toEqual([-4, 4]);
    expect((await prisma.productUnit.findUniqueOrThrow({ where: { id: unit.id } })).quantity).toBe(
      before,
    );
  });

  it("S2 422 — more than the source location holds is refused, and nothing is written", async () => {
    const { unit, from, to } = await world(3);
    const movements = await prisma.stockMovement.count({ where: { productUnitId: unit.id } });
    const res = await transfer({
      productUnitId: unit.id,
      fromLocationId: from.id,
      toLocationId: to.id,
      quantity: 4,
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.fields.quantity).toBeTruthy();
    expect(await prisma.stockMovement.count({ where: { productUnitId: unit.id } })).toBe(movements);
  });

  it("S3 422 — the same location twice; 404 — a location that is not there", async () => {
    const { unit, from, to } = await world(3);
    const same = await transfer({
      productUnitId: unit.id,
      fromLocationId: from.id,
      toLocationId: from.id,
      quantity: 1,
    });
    expect(same.statusCode).toBe(422);
    const missing = await transfer({
      productUnitId: unit.id,
      fromLocationId: from.id,
      toLocationId: "nope",
      quantity: 1,
    });
    expectError(missing, 404, "NOT_FOUND");
    expect(to.id).toBeTruthy();
  });

  it("S4 — a repeat with the same key moves the stock once", async () => {
    const { unit, from, to } = await world(10);
    const body = {
      productUnitId: unit.id,
      fromLocationId: from.id,
      toLocationId: to.id,
      quantity: 4,
    };
    const first = await transfer(body, { cookie, "idempotency-key": KEY });
    const again = await transfer(body, { cookie, "idempotency-key": KEY });
    expect([first.statusCode, again.statusCode]).toEqual([201, 201]);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(await heldAt(unit.id, to.id)).toBe(4);
  });

  it("S5 — two transfers that each fit alone but not together: one is refused", async () => {
    const { unit, from, to } = await world(5);
    const body = {
      productUnitId: unit.id,
      fromLocationId: from.id,
      toLocationId: to.id,
      quantity: 4,
    };
    const both = await Promise.all([transfer(body), transfer(body)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 422]);
    expect(await heldAt(unit.id, from.id)).toBe(1);
  });

  it("S5b 🔴 — the balance is read under the unit's lock: stock taken by a write in flight is not transferred", async () => {
    const { recordMovement } = await import("../../../src/services/inventory/ledger.js");
    const { unit, from, to } = await world(10);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));

    // Another write holds the unit and takes eight of the ten from the source.
    const writer = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM product_units WHERE id = ${unit.id} FOR UPDATE`;
      await recordMovement(tx, {
        productUnitId: unit.id,
        quantity: -8,
        kind: "written_off",
        reasonKey: "lost",
        stockLocationId: from.id,
      });
      locked();
      await held;
    });
    await lockTaken;

    const racing = transfer({
      productUnitId: unit.id,
      fromLocationId: from.id,
      toLocationId: to.id,
      quantity: 4,
    });
    await vi.waitFor(async () => {
      const waiting = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM pg_stat_activity
        WHERE wait_event_type = 'Lock' AND datname = current_database()`;
      expect(Number(waiting[0]!.n)).toBeGreaterThan(0);
    });
    release();
    await writer;

    const res = await racing;
    expect(res.statusCode, res.body).toBe(422);
    expect(await heldAt(unit.id, from.id)).toBe(2);
    expect(await heldAt(unit.id, to.id)).toBe(0);
  });

  it("S6 — is audited, with both ends and the quantity", async () => {
    const { unit, from, to } = await world(10);
    await transfer({
      productUnitId: unit.id,
      fromLocationId: from.id,
      toLocationId: to.id,
      quantity: 2,
    });
    const [row] = await prisma.auditLog.findMany({ where: { action: "stock.transfer" } });
    expect(row).toMatchObject({ targetId: unit.id });
    expect(row!.metadata).toMatchObject({
      fromLocationId: from.id,
      toLocationId: to.id,
      quantity: 2,
    });
  });

  it("S7 — needs a session and the stock capability", async () => {
    const { unit, from, to } = await world(10);
    const body = {
      productUnitId: unit.id,
      fromLocationId: from.id,
      toLocationId: to.id,
      quantity: 1,
    };
    expect((await transfer(body, {})).statusCode).toBe(401);
    const weak = await asAdminWithCapability(app, ["coupons:manage"]);
    expect((await transfer(body, { cookie: weak.cookie })).statusCode).toBe(403);
    const holder = await asAdminWithCapability(app, ["inventory_config:manage"]);
    expect((await transfer(body, { cookie: holder.cookie })).statusCode).toBe(201);
  });

  it("S8 400 — a body with a zero quantity or a missing field is refused", async () => {
    const { unit, from, to } = await world(10);
    const ok = {
      productUnitId: unit.id,
      fromLocationId: from.id,
      toLocationId: to.id,
      quantity: 1,
    };
    expect((await transfer({ ...ok, quantity: 0 })).statusCode).toBe(400);
    expect((await transfer({ ...ok, toLocationId: undefined })).statusCode).toBe(400);
  });

  it("S9 422 — the transfer reason is not an operator's to write by hand", async () => {
    const { unit } = await world(10);
    const res = await app.inject({
      method: "POST",
      url: `/admin/inventory/units/${unit.id}/movements`,
      headers: { cookie },
      payload: { quantity: 1, reasonKey: "transfer" },
    });
    expect(res.statusCode).toBe(422);
  });
});

describe("GET /admin/inventory/units/{id}/locations — #172", () => {
  const locations = (unitId: string, headers: Record<string, string> = { cookie }) =>
    app.inject({ method: "GET", url: `/admin/inventory/units/${unitId}/locations`, headers });
  const held = async (unitId: string, headers?: Record<string, string>) => {
    const res = await locations(unitId, headers);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().productUnitId).toBe(unitId);
    return Object.fromEntries(
      (res.json().locations as { id: string; quantity: number }[]).map((l) => [l.id, l.quantity]),
    );
  };

  it("🔴 S1 200 — every location of the unit's organisation with what it holds, before and after a move", async () => {
    const { unit, from, to } = await world(10);
    // Another unit at the same location is not counted in.
    await world(3);
    expect(await held(unit.id)).toMatchObject({ [from.id]: 10, [to.id]: 0 });

    const moved = await transfer({
      productUnitId: unit.id,
      fromLocationId: from.id,
      toLocationId: to.id,
      quantity: 4,
    });
    expect(moved.json().transfer.balances).toEqual({ from: 6, to: 4 });
    expect(await held(unit.id)).toMatchObject({ [from.id]: 6, [to.id]: 4 });
    const [first] = (await locations(unit.id)).json().locations;
    expect(first).toMatchObject({ id: from.id, isDefault: true });
  });

  it("🔴 S2 — a unit of another organisation is not found, and its own operator sees its locations only", async () => {
    const { unit, from } = await world(2);
    const acme = await prisma.organization.create({ data: { key: "acme", name: "Acme" } });
    const theirs = await prisma.stockLocation.create({
      data: { organizationId: acme.id, key: "van", name: "Van", isDefault: true },
    });
    const operator = await asOperatorIn(app, acme, ["settings:manage"]);
    expectError(await locations(unit.id, operator.headers), 404, "NOT_FOUND");

    await prisma.stockMovement.create({
      data: {
        productUnitId: unit.id,
        stockLocationId: theirs.id,
        quantity: 2,
        kind: "stock_in",
        reasonId: (await prisma.stockReason.findUniqueOrThrow({ where: { key: "delivery" } })).id,
      },
    });
    await prisma.productUnit.update({
      where: { id: unit.id },
      data: { organizationId: acme.id },
    });
    const seen = await held(unit.id, operator.headers);
    expect(seen).toEqual({ [theirs.id]: 2 });
    expect(seen).not.toHaveProperty(from.id);
  });

  it("S3 404, S4 401 and 403 — an id nobody has, no session, no permission", async () => {
    const { unit } = await world(1);
    expectError(await locations("no-such-unit"), 404, "NOT_FOUND");
    expect((await locations(unit.id, {})).statusCode).toBe(401);
    const without = await asAdminWithout(app, "settings:manage");
    expect((await locations(unit.id, { cookie: without.cookie! })).statusCode).toBe(403);
  });

  it("🔴 an audit row that cannot be written is said in the log, and the stock has moved all the same", async () => {
    const { unit, from, to } = await world(3);
    const warned = vi.spyOn(logger, "warn");
    const write = vi
      .spyOn(prisma.auditLog, "create")
      .mockRejectedValueOnce(new Error("no room for the audit row"));
    const res = await app.inject({
      method: "POST",
      url: "/admin/inventory/transfers",
      headers: { cookie },
      payload: {
        productUnitId: unit.id,
        fromLocationId: from.id,
        toLocationId: to.id,
        quantity: 2,
      },
    });
    write.mockRestore();
    expect(res.statusCode, res.body).toBe(201);
    expect(await prisma.auditLog.count({ where: { action: "stock.transfer" } })).toBe(0);
    expect(
      warned.mock.calls.filter(([about]) => JSON.stringify(about).includes("stock.transfer")),
    ).toHaveLength(1);
    warned.mockRestore();
  });
});

describe("POST /admin/inventory/units/{id}/movements — from the place the stock is in (#341)", () => {
  const record = (unitId: string, payload: object) =>
    app.inject({
      method: "POST",
      url: `/admin/inventory/units/${unitId}/movements`,
      headers: { cookie },
      payload,
    });
  const at = async (unitId: string, stockLocationId: string) =>
    (
      await prisma.stockMovement.aggregate({
        where: { productUnitId: unitId, stockLocationId },
        _sum: { quantity: true },
      })
    )._sum.quantity ?? 0;

  /** Ten pieces, eight of them moved out of the default place. */
  async function moved() {
    const made = await world(10);
    const res = await app.inject({
      method: "POST",
      url: "/admin/inventory/transfers",
      headers: { cookie },
      payload: {
        productUnitId: made.unit.id,
        fromLocationId: made.from.id,
        toLocationId: made.to.id,
        quantity: 8,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return made;
  }

  it("🔴 a write-off that names no place does not take the default one below nought", async () => {
    const { unit, from, to } = await moved();
    const refused = await record(unit.id, { quantity: -3, reasonKey: "damaged" });
    expect(refused.statusCode, refused.body).toBe(422);
    expect(refused.json().error).toMatchObject({
      key: "inventory.location_holds_less",
      details: { units: [{ productUnitId: unit.id, quantity: -1 }] },
    });
    expect([await at(unit.id, from.id), await at(unit.id, to.id)]).toEqual([2, 8]);

    // The place it left is named, and what the default does hold needs no name.
    const named = await record(unit.id, {
      quantity: -3,
      reasonKey: "damaged",
      stockLocationId: to.id,
    });
    expect(named.statusCode, named.body).toBe(201);
    expect((await record(unit.id, { quantity: -2, reasonKey: "damaged" })).statusCode).toBe(201);
    expect([await at(unit.id, from.id), await at(unit.id, to.id)]).toEqual([0, 5]);

    // Out of the whole stock is still what it was called.
    const over = await record(unit.id, { quantity: -6, reasonKey: "damaged" });
    expect(over.json().error.key).toBe("inventory.stock_below_zero");
  });

  it("🔴 two write-offs at once never take more than the place holds", async () => {
    const { unit, from } = await moved();
    const both = await Promise.all([
      record(unit.id, { quantity: -2, reasonKey: "damaged" }),
      record(unit.id, { quantity: -2, reasonKey: "damaged" }),
    ]);
    expect(both.map((res) => res.statusCode).sort()).toEqual([201, 422]);
    expect(await at(unit.id, from.id)).toBe(0);
  });

  it("a delivery lands in the place it names; not in a retired one, nor in another organisation's", async () => {
    const { unit, to } = await world(1);
    const deliver = (stockLocationId: string) =>
      record(unit.id, { quantity: 4, reasonKey: "delivery", stockLocationId });
    expect((await deliver(to.id)).statusCode).toBe(201);
    expect(await at(unit.id, to.id)).toBe(4);

    const acme = await prisma.organization.create({ data: { key: "acme", name: "Acme" } });
    const theirs = await prisma.stockLocation.create({
      data: { organizationId: acme.id, key: "van", name: "Van" },
    });
    expectError(await deliver(theirs.id), 404, "NOT_FOUND");
    const closed = await prisma.stockLocation.create({
      data: {
        organizationId: unit.organizationId,
        key: "closed",
        name: "Closed",
        retiredAt: new Date(),
      },
    });
    const late = await deliver(closed.id);
    expect([late.statusCode, late.json().error.key]).toEqual([409, "inventory.location_retired"]);
  });
});
