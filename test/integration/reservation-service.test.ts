import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { placeReservation } from "../../src/services/cart/reservation.service.js";
import { getReservationConfig } from "../../src/services/commerce/commerce-settings.js";
import { composeFirstParty } from "../helpers/composition.js";

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

// T5.2 — the admin-tunable reservation config drives placeReservation.

async function makeProduct() {
  const type = await prisma.contentType.upsert({
    where: { key: "product" },
    update: {},
    create: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  return prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "piece",
      slug: `piece-${Math.random().toString(36).slice(2)}`,
      status: "PUBLISHED",
      data: { price_cents: 100000, availability: "in_stock" },
    },
  });
}

async function setSetting(key: string, type: "BOOLEAN" | "NUMBER", value: boolean | number) {
  await prisma.setting.create({ data: { key, group: "commerce", label: key, type, value } });
}

describe("reservation service config (T5.2)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("defaults to enabled + 48h when no settings exist", async () => {
    expect(await getReservationConfig()).toEqual({ enabled: true, ttlHours: 48 });

    const p = await makeProduct();
    const before = Date.now();
    const res = await placeReservation(p.id, null);
    const hours = (res.expiresAt.getTime() - before) / 3600_000;
    expect(hours).toBeGreaterThan(47.9);
    expect(hours).toBeLessThan(48.1);
  });

  it("honours an admin-set TTL", async () => {
    await setSetting("reserve_ttl_hours", "NUMBER", 2);
    expect((await getReservationConfig()).ttlHours).toBe(2);

    const p = await makeProduct();
    const before = Date.now();
    const res = await placeReservation(p.id, null);
    const hours = (res.expiresAt.getTime() - before) / 3600_000;
    expect(hours).toBeGreaterThan(1.9);
    expect(hours).toBeLessThan(2.1);
  });

  it("refuses to reserve when the admin disabled reservations (403)", async () => {
    await setSetting("reserve_enabled", "BOOLEAN", false);
    const p = await makeProduct();
    await expect(placeReservation(p.id, null)).rejects.toMatchObject({ statusCode: 403 });
    // Availability untouched.
    const row = await prisma.entry.findUnique({ where: { id: p.id } });
    expect((row?.data as { availability: string }).availability).toBe("in_stock");
  });

  it("refuses to reserve a piece that isn't in_stock (409)", async () => {
    const p = await makeProduct();
    await placeReservation(p.id, null); // now reserved
    await expect(placeReservation(p.id, null)).rejects.toMatchObject({ statusCode: 409 });
  });
});
