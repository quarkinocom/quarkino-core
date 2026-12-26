import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import { ROOT_ORGANIZATION_ID } from "../../../src/services/organization/constants.js";

/**
 * #172 — `GET /admin/inventory/locations`: where a transfer may move stock.
 *
 * The transfer took two location ids and nothing listed them. The list is the
 * operator's organisations' locations, the default first, and needs the same
 * capability as the other inventory reads.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asAdminWithout, asOperatorIn } =
  await import("../../helpers/actors.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

const list = (headers: Record<string, string>) =>
  app.inject({ method: "GET", url: "/admin/inventory/locations", headers });

async function locationsIn(organizationId: string, keys: string[]) {
  for (const [i, key] of keys.entries()) {
    await prisma.stockLocation.upsert({
      where: { organizationId_key: { organizationId, key } },
      create: { organizationId, key, name: key, isDefault: i === 0 },
      update: {},
    });
  }
}

describe("GET /admin/inventory/locations — #172", () => {
  it("🔴 S1 200 — the locations a transfer takes, the default first", async () => {
    await locationsIn(ROOT_ORGANIZATION_ID, ["default", "backroom"]);
    const admin = await asAdminWithCapability(app, ["settings:manage"]);
    const res = await list({ cookie: admin.cookie! });
    expect(res.statusCode, res.body).toBe(200);
    const { locations } = res.json() as {
      locations: { key: string; isDefault: boolean; organizationId: string }[];
    };
    const root = locations.filter((l) => l.organizationId === ROOT_ORGANIZATION_ID);
    expect(root[0]).toMatchObject({ isDefault: true });
    expect(root.map((l) => l.key).sort()).toEqual(
      (await prisma.stockLocation.findMany({ where: { organizationId: ROOT_ORGANIZATION_ID } }))
        .map((l) => l.key)
        .sort(),
    );
  });

  it("🔴 S2 200 — a company's operator is shown that company's locations only", async () => {
    await locationsIn(ROOT_ORGANIZATION_ID, ["default", "backroom"]);
    const acme = await prisma.organization.create({ data: { key: "acme", name: "Acme" } });
    await locationsIn(acme.id, ["default", "van"]);
    const operator = await asOperatorIn(app, acme, ["settings:manage"]);

    const res = await list(operator.headers);
    expect(res.statusCode, res.body).toBe(200);
    const { locations } = res.json() as { locations: { organizationId: string; key: string }[] };
    expect(new Set(locations.map((l) => l.organizationId))).toEqual(new Set([acme.id]));
    expect(locations.map((l) => l.key)).toEqual(["default", "van"]);
  });

  it("S3 403 then 401 — the capability, then the session", async () => {
    const without = await asAdminWithout(app, "settings:manage");
    expect((await list({ cookie: without.cookie! })).statusCode).toBe(403);
    expect((await list({})).statusCode).toBe(401);
  });
});

/** #341 — an organisation adds a place to keep stock, renames it, and stops using it. */
describe("POST and PATCH /admin/inventory/locations — #341", () => {
  let headers: Record<string, string>;
  beforeEach(async () => {
    await locationsIn(ROOT_ORGANIZATION_ID, ["default"]);
    headers = { cookie: (await asAdminWithCapability(app, ["settings:manage"])).cookie! };
  });
  const add = (payload: object, as = headers) =>
    app.inject({ method: "POST", url: "/admin/inventory/locations", headers: as, payload });
  const change = (id: string, payload: object, as = headers) =>
    app.inject({ method: "PATCH", url: `/admin/inventory/locations/${id}`, headers: as, payload });
  const move = (payload: object) =>
    app.inject({ method: "POST", url: "/admin/inventory/transfers", headers, payload });
  const keyOf = (res: { json: () => { error: { key: string } } }) => res.json().error.key;

  /** Ten of one counted unit, all at the default location. */
  async function stocked() {
    const type = await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Cup",
        slug: "cup",
        status: "PUBLISHED",
        data: { price_cents: 1000, availability: "in_stock" },
      },
    });
    const { ensureImplicitUnit } =
      await import("../../../src/repositories/catalog/product-unit.repository.js");
    // Made for a product that is in stock, it starts with one piece.
    const unit = await ensureImplicitUnit(entry.id);
    const { recordMovement } = await import("../../../src/services/inventory/ledger.js");
    await prisma.$transaction((tx) =>
      recordMovement(tx, {
        productUnitId: unit.id,
        kind: "stock_in",
        reasonKey: "delivery",
        quantity: 9,
      }),
    );
    const from = await prisma.stockLocation.findFirstOrThrow({
      where: { organizationId: ROOT_ORGANIZATION_ID, isDefault: true },
    });
    return { productUnitId: unit.id, fromLocationId: from.id };
  }

  it("🔴 S4 201 — a second location is added, listed, and takes a transfer; the audit names it", async () => {
    const res = await add({ key: "store-room", name: "Store room" });
    expect(res.statusCode, res.body).toBe(201);
    const { location } = res.json();
    expect(location).toMatchObject({
      organizationId: ROOT_ORGANIZATION_ID,
      key: "store-room",
      name: "Store room",
      isDefault: false,
      retiredAt: null,
    });
    expect((await list(headers)).json().locations).toContainEqual(location);
    const moved = await move({ ...(await stocked()), toLocationId: location.id, quantity: 4 });
    expect(moved.statusCode, moved.body).toBe(201);
    expect(
      await prisma.auditLog.findFirstOrThrow({ where: { action: "stock_location.write" } }),
    ).toMatchObject({
      targetId: location.id,
      metadata: { operation: "create", key: "store-room" },
    });
  });

  it("🔴 S10 — a new organisation has its default location; its operator adds others beside it and cannot take it away", async () => {
    const root = await asAdmin(app);
    const made = await app.inject({
      method: "POST",
      url: "/admin/organizations",
      headers: { cookie: root.cookie },
      payload: { key: "fresh", name: "Fresh" },
    });
    expect(made.statusCode, made.body).toBe(201);
    const fresh = await prisma.organization.findUniqueOrThrow({ where: { key: "fresh" } });
    const theirs = (await asOperatorIn(app, fresh, ["settings:manage"])).headers as never;
    const [first, ...none] = (await list(theirs)).json().locations;
    expect(none).toEqual([]);
    expect(first).toMatchObject({ key: "default", isDefault: true, retiredAt: null });

    expect(keyOf(await add({ key: "default", name: "Mine" }, theirs))).toBe(
      "inventory.location_key_taken",
    );
    expect(keyOf(await change(first.id, { retired: true }, theirs))).toBe(
      "inventory.location_is_the_default",
    );
    const shop = await add({ key: "shop", name: "Shop" }, theirs);
    expect(shop.json().location).toMatchObject({ organizationId: fresh.id, isDefault: false });
  });

  it("S5 409, 400 — a key the organisation has, two at once included; a key that is no key; another organisation's own", async () => {
    const both = await Promise.all([
      add({ key: "van", name: "Van" }),
      add({ key: "van", name: "Van" }),
    ]);
    expect(both.map((res) => res.statusCode).sort()).toEqual([201, 409]);
    expect(keyOf(await add({ key: "van", name: "Van" }))).toBe("inventory.location_key_taken");
    expect((await add({ key: "Not a key", name: "Van" })).statusCode).toBe(400);
    expect((await add({ key: "blank", name: "  " })).statusCode).toBe(400);
    const acme = await prisma.organization.create({ data: { key: "acme", name: "Acme" } });
    const operator = await asOperatorIn(app, acme, ["settings:manage"]);
    const theirs = await add({ key: "van", name: "Van" }, operator.headers as never);
    expect(theirs.json().location.organizationId).toBe(acme.id);
    // Neither sees, renames nor retires the other's.
    const mine = both.find((res) => res.statusCode === 201)!.json().location.id;
    expect((await change(mine, { name: "Mine" }, operator.headers as never)).statusCode).toBe(404);
  });

  it("🔴 S6 — renamed, retired once it is empty, refused as a destination, and brought back", async () => {
    const { id } = (await add({ key: "van", name: "Van" })).json().location;
    expect((await change(id, { name: "Blue van" })).json().location.name).toBe("Blue van");

    const stock = await stocked();
    await move({ ...stock, toLocationId: id, quantity: 4 });
    const held = await change(id, { retired: true });
    expect(held.statusCode).toBe(409);
    expect(held.json().error).toMatchObject({
      key: "inventory.location_holds_stock",
      details: { units: 1 },
    });

    await move({
      productUnitId: stock.productUnitId,
      fromLocationId: id,
      toLocationId: stock.fromLocationId,
      quantity: 4,
    });
    const retired = await change(id, { retired: true });
    expect(retired.statusCode, retired.body).toBe(200);
    expect(retired.json().location.retiredAt).not.toBeNull();
    const ids = async (query = "") =>
      (await app.inject({ method: "GET", url: `/admin/inventory/locations${query}`, headers }))
        .json()
        .locations.map((l: { id: string }) => l.id);
    expect(await ids()).not.toContain(id);
    expect(await ids("?includeRetired=true")).toContain(id);
    const refused = await move({ ...stock, toLocationId: id, quantity: 1 });
    expect([refused.statusCode, keyOf(refused)]).toEqual([409, "inventory.location_retired"]);

    await change(id, { retired: false });
    expect((await move({ ...stock, toLocationId: id, quantity: 1 })).statusCode).toBe(201);
    // A change that changes nothing is not an audit row.
    await change(id, { name: "Blue van" });
    const rows = await prisma.auditLog.findMany({
      where: { action: "stock_location.write" },
      orderBy: { createdAt: "asc" },
    });
    expect(rows.map((row) => (row.metadata as { to?: object }).to ?? "create")).toEqual([
      "create",
      { name: "Blue van", retired: false },
      { name: "Blue van", retired: true },
      { name: "Blue van", retired: false },
    ]);
  });

  it("🔴 S7 409 — the default location, and one being counted, stay in use", async () => {
    const stock = await stocked();
    const main = await change(stock.fromLocationId, { retired: true });
    expect([main.statusCode, keyOf(main)]).toEqual([409, "inventory.location_is_the_default"]);
    const { id } = (await add({ key: "van", name: "Van" })).json().location;
    await prisma.stocktake.create({
      data: { organizationId: ROOT_ORGANIZATION_ID, stockLocationId: id },
    });
    const counted = await change(id, { retired: true });
    expect([counted.statusCode, keyOf(counted)]).toEqual([409, "inventory.location_being_counted"]);
  });

  it("🔴 S8 — stock on its way in when a location is retired: the retirement waits for it and is refused", async () => {
    const { id } = (await add({ key: "van", name: "Van" })).json().location;
    const { productUnitId } = await stocked();
    const { recordMovement } = await import("../../../src/services/inventory/ledger.js");
    let retirement!: ReturnType<typeof change>;
    await prisma.$transaction(async (tx) => {
      await recordMovement(tx, {
        productUnitId,
        kind: "stock_in",
        reasonKey: "delivery",
        quantity: 2,
        stockLocationId: id,
      });
      retirement = change(id, { retired: true });
      // Commits only once the retirement is waiting on this transaction's lock.
      for (;;) {
        const [row] = await prisma.$queryRaw<{ waiting: number }[]>`
          SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query LIKE '%stock_locations%'`;
        if (row!.waiting > 0) break;
      }
    });
    expect(keyOf(await retirement)).toBe("inventory.location_holds_stock");
  });

  it("S9 403 then 401 — reading the locations is not the right to change them", async () => {
    const reader = await asAdminWithout(app, "settings:manage");
    expect((await add({ key: "van", name: "Van" }, { cookie: reader.cookie! })).statusCode).toBe(
      403,
    );
    expect((await add({ key: "van", name: "Van" }, {})).statusCode).toBe(401);
    expect((await change("x", { name: "Van" }, {})).statusCode).toBe(401);
  });
});
