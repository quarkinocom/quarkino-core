import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { ROOT_ORGANIZATION_ID } from "../../../src/services/organization/constants.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asAdminWithout, asGuest, asOperatorIn } =
  await import("../../helpers/actors.js");
const { expectError, expectFieldValidationError } = await import("../../helpers/contract.js");
const { ensureImplicitUnit, listUnitsForGroup } =
  await import("../../../src/repositories/catalog/product-unit.repository.js");
const { runCommerceOpsAlerts } =
  await import("../../../src/services/commerce/ops-alerts.service.js");
const { STOCK_LOW_ALERT_KEY } =
  await import("../../../src/services/settings/notification-settings.js");
const { reserveProduct } = await import("../../../src/repositories/cart/reservation.repository.js");

/**
 * A product's units, and the two stock thresholds an operator sets on one
 * (#1280, M38 T38.4a).
 *
 * The thresholds were read from the day they were added, by the low-stock
 * alert and by the stop-sell rule, and written by nothing: neither ever armed.
 * The scenarios end at what they arm, not at the stored number, because a
 * stored number nothing reads is the state this issue was.
 */

let app: FastifyInstance;
let productTypeId: string;
let seq = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  productTypeId = (
    await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    })
  ).id;
});

/** The capability the inventory permissions expand from. */
const operator = () => asAdminWithCapability(app, ["settings:manage"]);

async function product() {
  seq += 1;
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: productTypeId,
      title: `Lamp ${seq}`,
      slug: `lamp-${seq}`,
      locale: "en",
      status: "PUBLISHED",
      data: { availability: "in_stock", price_cents: 1000, reference: `LAMP-${seq}` },
    },
  });
  const unit = await ensureImplicitUnit(entry.id);
  return { entryId: entry.id, unitId: unit.id };
}

const listUnits = (entryId: string, cookie?: string) =>
  app.inject({
    method: "GET",
    url: `/admin/inventory/products/${entryId}/units`,
    headers: cookie ? { cookie } : {},
  });

const setThresholds = (unitId: string, payload: Record<string, unknown>, cookie?: string) =>
  app.inject({
    method: "PATCH",
    url: `/admin/inventory/units/${unitId}/thresholds`,
    headers: cookie ? { cookie } : {},
    payload,
  });

describe("GET /admin/inventory/products/{entryId}/units", () => {
  it("S1 200 — the product's own unit, with its stock and no thresholds yet", async () => {
    const { entryId, unitId } = await product();
    const res = await listUnits(entryId, (await operator()).cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      units: [
        {
          id: unitId,
          // #222: whose stock it is, so a transfer offers that organisation's locations.
          organizationId: ROOT_ORGANIZATION_ID,
          code: expect.stringMatching(/^LAMP-/),
          isImplicit: true,
          position: 0,
          availability: "in_stock",
          quantity: 1,
          tracksQuantity: false,
          lowStockThreshold: null,
          stopSellThreshold: null,
          maxPerOrder: null,
          retiredAt: null,
          optionValues: {},
          saleFrom: null,
          saleTo: null,
          heightMm: null,
          widthMm: null,
          lengthMm: null,
          weightGrams: null,
        },
      ],
    });
  });

  it("S2 404 — an entry that does not exist", async () => {
    expectError(await listUnits("no-such-entry", (await operator()).cookie), 404, "NOT_FOUND");
  });

  it("S3 401/403 — a guest, and an admin without the inventory permissions", async () => {
    const { entryId } = await product();
    expectError(await listUnits(entryId, asGuest().cookie), 401, "UNAUTHORIZED");
    expectError(
      await listUnits(entryId, (await asAdminWithout(app, "settings:manage")).cookie),
      403,
      "FORBIDDEN",
    );
  });
});

describe("PATCH /admin/inventory/units/{id}/thresholds", () => {
  it("S1 200 — both set, stored, audited with both sides, and the alert arms", async () => {
    const { unitId } = await product();
    const admin = await operator();
    const res = await setThresholds(
      unitId,
      { lowStockThreshold: 3, stopSellThreshold: 1 },
      admin.cookie,
    );
    expect(res.statusCode).toBe(200);
    expect(res.json().unit).toMatchObject({
      id: unitId,
      lowStockThreshold: 3,
      stopSellThreshold: 1,
    });

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { targetType: "product_unit", targetId: unitId },
    });
    expect(audit).toMatchObject({ action: "product_unit.thresholds", actorId: admin.id });
    expect(audit.metadata).toEqual({
      before: { lowStockThreshold: null, stopSellThreshold: null, maxPerOrder: null },
      after: { lowStockThreshold: 3, stopSellThreshold: 1, maxPerOrder: null },
    });

    // What it is for: with the alert on, a counted unit holding one piece is at or
    // below three. A unit nobody counts is never reported low (F-472).
    await prisma.productUnit.update({ where: { id: unitId }, data: { tracksQuantity: true } });
    await prisma.setting.upsert({
      where: { key: STOCK_LOW_ALERT_KEY },
      update: { value: true },
      create: {
        key: STOCK_LOW_ALERT_KEY,
        group: "notifications",
        label: "Low stock alert",
        type: "BOOLEAN",
        value: true,
      },
    });
    expect((await runCommerceOpsAlerts()).lowStock).toBe(1);
  });

  it("S2 200 — the stop-sell threshold refuses the sale it names", async () => {
    const { entryId, unitId } = await product();
    await setThresholds(unitId, { stopSellThreshold: 1 }, (await operator()).cookie);
    // One piece, and the shop stops selling at one.
    expect(await reserveProduct(entryId, null, new Date(Date.now() + 3_600_000))).toBeNull();
  });

  it("S3 200 — one at a time, and null clears", async () => {
    const { unitId } = await product();
    const cookie = (await operator()).cookie;
    await setThresholds(unitId, { lowStockThreshold: 5, stopSellThreshold: 2 }, cookie);
    const cleared = await setThresholds(unitId, { stopSellThreshold: null }, cookie);
    expect(cleared.json().unit).toMatchObject({ lowStockThreshold: 5, stopSellThreshold: null });
  });

  it("S4 422 — a stop above the warning, measured against what the unit will hold", async () => {
    const { unitId } = await product();
    const cookie = (await operator()).cookie;
    await setThresholds(unitId, { lowStockThreshold: 2 }, cookie);
    // The body alone is valid: it is the unit's stored warning that it passes.
    expectFieldValidationError(
      await setThresholds(unitId, { stopSellThreshold: 3 }, cookie),
      "stopSellThreshold",
    );
    expect(
      (await prisma.productUnit.findUniqueOrThrow({ where: { id: unitId } })).stopSellThreshold,
    ).toBeNull();
  });

  it("S5 400 — negative, fractional, empty, or unknown", async () => {
    const { unitId } = await product();
    const cookie = (await operator()).cookie;
    for (const payload of [
      { lowStockThreshold: -1 },
      { stopSellThreshold: 1.5 },
      {},
      { quantity: 10 },
    ]) {
      expect(
        (await setThresholds(unitId, payload, cookie)).statusCode,
        JSON.stringify(payload),
      ).toBe(400);
    }
  });

  it("S6 404 — a unit that does not exist", async () => {
    expectError(
      await setThresholds("no-such-unit", { lowStockThreshold: 1 }, (await operator()).cookie),
      404,
      "NOT_FOUND",
    );
  });

  it("S7 401/403 — a guest, and an admin without the inventory permissions", async () => {
    const { unitId } = await product();
    expectError(await setThresholds(unitId, { lowStockThreshold: 1 }), 401, "UNAUTHORIZED");
    expectError(
      await setThresholds(
        unitId,
        { lowStockThreshold: 1 },
        (await asAdminWithout(app, "settings:manage")).cookie,
      ),
      403,
      "FORBIDDEN",
    );
  });
});

describe("a product nobody has sold yet (#1280)", () => {
  it("S9 200 — lists its own unit, minted once, and its thresholds can then be set", async () => {
    // No cart has touched it, so nothing has minted the unit: the state of
    // every product created since M38's migration, until its first sale.
    seq += 1;
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: productTypeId,
        title: `Lamp ${seq}`,
        slug: `lamp-${seq}`,
        locale: "en",
        status: "DRAFT",
        data: { availability: "in_stock", reference: `LAMP-${seq}` },
      },
    });
    const cookie = (await operator()).cookie;
    const first = await listUnits(entry.id, cookie);
    expect(first.statusCode).toBe(200);
    expect(first.json().units).toEqual([
      expect.objectContaining({ isImplicit: true, code: `LAMP-${seq}`, quantity: 1 }),
    ]);
    const unitId = first.json().units[0].id as string;

    // Read again, the same unit: minting is idempotent.
    expect(
      (await listUnits(entry.id, cookie)).json().units.map((u: { id: string }) => u.id),
    ).toEqual([unitId]);
    expect(
      await prisma.productUnit.count({ where: { translationGroupId: entry.translationGroupId } }),
    ).toBe(1);
    expect((await setThresholds(unitId, { lowStockThreshold: 2 }, cookie)).statusCode).toBe(200);
  });

  it("S10 404 — an entry that is not a product has no units, and none is made", async () => {
    const page = await prisma.contentType.create({
      data: { key: "page", name: "Page", kind: "COLLECTION" },
    });
    const about = await prisma.entry.create({
      data: { contentTypeId: page.id, title: "About", slug: "about", locale: "en", data: {} },
    });
    expectError(await listUnits(about.id, (await operator()).cookie), 404, "NOT_FOUND");
    expect(
      await prisma.productUnit.count({ where: { translationGroupId: about.translationGroupId } }),
    ).toBe(0);
  });
});

describe("a retired unit (M79 T79.2)", () => {
  it("S11 200 — is listed, marked with when, and is offered to nobody", async () => {
    const { entryId, unitId } = await product();
    const group = (await prisma.productUnit.findUniqueOrThrow({ where: { id: unitId } }))
      .translationGroupId;
    const retiredAt = new Date("2026-10-01T08:00:00.000Z");
    await prisma.productUnit.update({ where: { id: unitId }, data: { retiredAt } });

    const res = await listUnits(entryId, (await operator()).cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().units).toEqual([
      expect.objectContaining({ id: unitId, retiredAt: retiredAt.toISOString() }),
    ]);

    // In stock, and still not for sale: neither read as a live unit nor held.
    expect(await listUnitsForGroup(group)).toEqual([]);
    expect(await reserveProduct(entryId, null, new Date(Date.now() + 3_600_000))).toBeNull();
    expect(
      (await prisma.productUnit.findUniqueOrThrow({ where: { id: unitId } })).availability,
    ).toBe("in_stock");
  });
});

describe("a code another product's unit still holds (M79 T79.2)", () => {
  it("S12 200 — the product is given its unit without the code, and can be sold", async () => {
    const first = await product();
    const code = (await prisma.productUnit.findUniqueOrThrow({ where: { id: first.unitId } }))
      .code!;
    // The first product's reference moved on; its unit kept the copy.
    seq += 1;
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: productTypeId,
        title: `Lamp ${seq}`,
        slug: `lamp-${seq}`,
        locale: "en",
        status: "DRAFT",
        data: { availability: "in_stock", reference: code },
      },
    });
    const res = await listUnits(entry.id, (await operator()).cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().units).toEqual([
      expect.objectContaining({ isImplicit: true, code: null, quantity: 1 }),
    ]);
    expect(await reserveProduct(entry.id, null, new Date(Date.now() + 3_600_000))).not.toBeNull();
  });
});

describe("🔒 a unit is reached only from its own organisation", () => {
  it("S8 404 — an operator of another organisation can neither list nor set this one's", async () => {
    const { entryId, unitId } = await product();
    const other = await prisma.organization.create({
      data: { key: `other-${seq}`, name: "Another tenant" },
    });
    const outsider = await asOperatorIn(app, other, ["settings:manage"]);

    const listed = await app.inject({
      method: "GET",
      url: `/admin/inventory/products/${entryId}/units`,
      headers: outsider.headers,
    });
    expectError(listed, 404, "NOT_FOUND");
    // Refused before anything is minted, so no unit appears in the other
    // organisation's name either.
    expect(await prisma.productUnit.count()).toBe(1);
    const set = await app.inject({
      method: "PATCH",
      url: `/admin/inventory/units/${unitId}/thresholds`,
      headers: outsider.headers,
      payload: { stopSellThreshold: 0 },
    });
    expectError(set, 404, "NOT_FOUND");
    expect(
      (await prisma.productUnit.findUniqueOrThrow({ where: { id: unitId } })).stopSellThreshold,
    ).toBeNull();
  });
});
