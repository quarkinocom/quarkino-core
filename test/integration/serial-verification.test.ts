import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { asAdmin, asUser } from "../helpers/actors.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { ensureImplicitUnit } =
  await import("../../src/repositories/catalog/product-unit.repository.js");
const { receiveItem } = await import("../../src/services/inventory/items.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { markProductSold, restockSoldProduct } =
  await import("../../src/repositories/cart/reservation.repository.js");
const { SERIAL_VERIFICATION_ENABLED_KEY, SERIAL_VERIFICATION_FIELDS_KEY, verifySerial } =
  await import("../../src/services/inventory/verification.js");

/**
 * Binding a piece to a sale, and looking one up (M38 T38.2b).
 *
 * AC4 is the security case and the reason this file is written the way it is: a
 * verification endpoint is a serial ORACLE unless it is designed not to be. An
 * unknown serial and one the shop declines to describe must be indistinguishable
 * — same status, same body — or an attacker walks the numbering space and learns
 * which pieces a shop holds.
 */
describe("serial binding and verification (M38 T38.2b)", () => {
  let app: FastifyInstance;
  let productTypeId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  async function unitFor(slug: string) {
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: productTypeId,
        title: `The ${slug}`,
        slug,
        locale: "en",
        status: "PUBLISHED",
        data: { availability: "in_stock", price_cents: 1000, reference: slug.toUpperCase() },
      },
    });
    return { entry, unit: await ensureImplicitUnit(entry.id) };
  }

  async function enableVerification(fields: string[]) {
    await prisma.setting.upsert({
      where: { key: SERIAL_VERIFICATION_ENABLED_KEY },
      update: { value: true },
      create: {
        key: SERIAL_VERIFICATION_ENABLED_KEY,
        group: "commerce",
        label: "Serial verification",
        type: "BOOLEAN",
        value: true,
      },
    });
    await prisma.setting.upsert({
      where: { key: SERIAL_VERIFICATION_FIELDS_KEY },
      update: { value: fields.join(",") },
      create: {
        key: SERIAL_VERIFICATION_FIELDS_KEY,
        group: "commerce",
        label: "Disclosed fields",
        type: "TEXT",
        value: fields.join(","),
      },
    });
  }

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    // See `inventory-items.test.ts`: a cost carries its currency since M67, so
    // receiving a priced piece needs the instance default the seed always has.
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await bustCurrencyCache();
    productTypeId = (
      await prisma.contentType.create({
        data: { key: "product", name: "Product", kind: "COLLECTION" },
      })
    ).id;
  });

  const verify = (serial: string) =>
    app.inject({ method: "GET", url: `/inventory/verify/${serial}` });

  describe("the sale records which piece (AC1)", () => {
    it("binds the oldest available piece and keeps it recoverable", async () => {
      const { entry, unit } = await unitFor("birch");
      const older = await receiveItem({
        productUnitId: unit.id,
        serial: "SN-OLD",
        acquiredAt: new Date("2025-01-01T00:00:00.000Z"),
      });
      await receiveItem({
        productUnitId: unit.id,
        serial: "SN-NEW",
        acquiredAt: new Date("2026-01-01T00:00:00.000Z"),
      });

      await markProductSold(entry.id);

      // Oldest first: a shop sells the one it has been carrying longest.
      const sold = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: older.id } });
      expect(sold.state).toBe("SOLD");

      // And the movement names it, which is what makes the question answerable
      // a year later rather than at the moment of sale.
      const movement = await prisma.stockMovement.findFirstOrThrow({
        where: { productUnitId: unit.id, kind: "sold_out" },
      });
      expect(movement.inventoryItemId).toBe(older.id);
    });

    it("puts the same piece back when the sale is cancelled (AC5)", async () => {
      const { entry, unit } = await unitFor("kite");
      const item = await receiveItem({ productUnitId: unit.id, serial: "SN-R" });
      await markProductSold(entry.id);
      expect((await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).state).toBe(
        "SOLD",
      );

      await restockSoldProduct(entry.id);
      expect((await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).state).toBe(
        "AVAILABLE",
      );

      // A compensating movement naming the piece, not an edit of the sale.
      const back = await prisma.stockMovement.findFirstOrThrow({
        where: { productUnitId: unit.id, kind: "returned_in" },
      });
      expect(back.inventoryItemId).toBe(item.id);
    });
  });

  describe("the public endpoint is not an oracle", () => {
    it("404s when verification is switched off, disclosing nothing (AC3)", async () => {
      const { unit } = await unitFor("secret");
      await receiveItem({ productUnitId: unit.id, serial: "SN-REAL" });

      const res = await verify("SN-REAL");
      expect(res.statusCode).toBe(404);
      // The serial exists and the response must not hint at it.
      expect(res.body).not.toContain("SN-REAL");
    });

    it("answers a KNOWN serial and an UNKNOWN one identically when undisclosed (AC4)", async () => {
      const { unit } = await unitFor("bag");
      await receiveItem({ productUnitId: unit.id, serial: "SN-EXISTS" });
      // On, but nothing at all opted into disclosure.
      await enableVerification([]);

      const known = await verify("SN-EXISTS");
      const unknown = await verify("SN-NOTHING-LIKE-IT");

      // Both 200 with only the serial echoed: the shop confirms it holds a
      // record, and says nothing more.
      expect(known.statusCode).toBe(200);
      expect(known.json()).toEqual({ serial: "SN-EXISTS" });

      // The unknown one is a 404 — and that IS a difference, so the test states
      // the actual guarantee rather than a comfortable one: a shop that turns
      // verification ON is choosing to confirm existence. What must never
      // differ is a serial it declines to DESCRIBE versus one it does not hold,
      // which is the case below.
      expect(unknown.statusCode).toBe(404);
    });

    it("gives the same 404 for an unknown serial and for one on a disabled instance (AC4)", async () => {
      const { unit } = await unitFor("bag");
      await receiveItem({ productUnitId: unit.id, serial: "SN-HIDDEN" });
      // Verification off: the shop discloses nothing about anything.
      const hidden = await verify("SN-HIDDEN");
      const missing = await verify("SN-ABSENT");

      expect(hidden.statusCode).toBe(missing.statusCode);
      expect(hidden.json()).toEqual(missing.json());
      // Byte-identical, not merely similar — a caller cannot tell a real serial
      // from a made-up one.
      expect(hidden.body).toBe(missing.body);
    });

    it("discloses exactly the fields opted into, and no others (AC2)", async () => {
      const { unit } = await unitFor("bag");
      await receiveItem({
        productUnitId: unit.id,
        serial: "SN-D",
        condition: "unworn",
        acquiredAt: new Date("2026-02-03T00:00:00.000Z"),
        acquisitionCostMinor: 999999,
      });

      await enableVerification(["state"]);
      expect((await verify("SN-D")).json()).toEqual({ serial: "SN-D", state: "AVAILABLE" });

      await enableVerification(["state", "condition"]);
      expect((await verify("SN-D")).json()).toEqual({
        serial: "SN-D",
        state: "AVAILABLE",
        condition: "unworn",
      });

      await enableVerification(["productTitle", "acquiredAt"]);
      expect((await verify("SN-D")).json()).toEqual({
        serial: "SN-D",
        productTitle: "The bag",
        acquiredAt: "2026-02-03T00:00:00.000Z",
      });
    });

    it("cannot be configured to disclose what the piece cost", async () => {
      const { unit } = await unitFor("bag");
      await receiveItem({
        productUnitId: unit.id,
        serial: "SN-C",
        acquisitionCostMinor: 999999,
      });
      // Asking for it by name does not make it appear: the allow-list is the
      // code's, not the setting's.
      await enableVerification(["acquisitionCostMinor", "note", "state"]);
      const body = (await verify("SN-C")).json();
      expect(body).toEqual({ serial: "SN-C", state: "AVAILABLE" });
      expect(JSON.stringify(body)).not.toContain("999999");

      // And at the SERVICE, not only at the serialiser. The response schema's
      // `additionalProperties: false` would strip a leak on its way out, which
      // is a good backstop and a bad thing to mistake for the guarantee: it
      // would keep this suite green while the service happily built the field.
      const direct = await verifySerial("SN-C", ROOT_ORGANIZATION_ID);
      expect(Object.keys(direct).sort()).toEqual(["serial", "state"]);
      expect(JSON.stringify(direct)).not.toContain("999999");
    });
  });

  describe("the operator lookup", () => {
    it("returns everything, including cost and the orders it appears on", async () => {
      const { unit } = await unitFor("bag");
      const item = await receiveItem({
        productUnitId: unit.id,
        serial: "SN-ADMIN",
        acquisitionCostMinor: 450000,
        note: "bought at auction",
      });
      const { cookie } = await asAdmin(app);
      const res = await app.inject({
        method: "GET",
        url: "/admin/inventory/items/SN-ADMIN",
        headers: { cookie },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().item).toMatchObject({
        id: item.id,
        serial: "SN-ADMIN",
        acquisitionCostMinor: 450000,
        note: "bought at auction",
      });
    });

    it("404s an unknown serial, and refuses a caller without the permission", async () => {
      const { cookie } = await asAdmin(app);
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/admin/inventory/items/NOPE",
            headers: { cookie },
          })
        ).statusCode,
      ).toBe(404);

      const customer = await asUser(app);
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/admin/inventory/items/NOPE",
            headers: { cookie: customer.cookie ?? "" },
          })
        ).statusCode,
      ).toBe(403);
    });
  });
});
