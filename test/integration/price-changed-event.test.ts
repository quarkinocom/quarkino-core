import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

vi.mock("../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess, rootReach } = await import("../helpers/access.js");
const { saveEntryPriceForAdmin, deleteEntryPriceForAdmin } =
  await import("../../src/services/catalog/entry-price-admin.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

await composeFirstParty();

/**
 * `commerce.price.changed`: a product's price saved or removed on its own, in
 * the transaction of the write, naming the product and the currencies it
 * moved in — never an amount. A later write of the same product folds into
 * its event while the event waits, so a receiver rebuilds the page once.
 * The import's half is in `import-prices.test.ts`.
 */

const stated = () =>
  prisma.domainEventOutbox
    .findMany({ where: { eventKey: "commerce.price.changed" }, orderBy: { occurredAt: "asc" } })
    .then((rows) => rows.map((row) => row.payload));

async function product() {
  await prisma.currency.createMany({
    data: [
      { code: "EUR", name: "Euro", symbol: "€", isDefault: true },
      { code: "USD", name: "Dollar", symbol: "$" },
    ],
  });
  const type = await prisma.contentType.create({
    data: { key: "product", name: "Products", kind: "COLLECTION" },
  });
  return prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "Chair",
      slug: "chair",
      locale: "en",
      status: "PUBLISHED",
      data: {},
    },
  });
}

const access = () => rootAccess(rootReach());

beforeEach(async () => {
  await resetDatabase();
});

describe("commerce.price.changed", () => {
  it("is stated for a save, with the currency and never the amount", async () => {
    const chair = await product();
    await saveEntryPriceForAdmin(chair.id, { currencyCode: "EUR", amountMinor: 1200 }, access());

    expect(await stated()).toEqual([
      {
        entryId: chair.id,
        organizationId: ROOT_ORGANIZATION_ID,
        slug: "chair",
        currencies: ["EUR"],
      },
    ]);
  });

  it("folds a second save of the same product into the waiting event, and starts a new one once it is sent", async () => {
    const chair = await product();
    await saveEntryPriceForAdmin(chair.id, { currencyCode: "EUR", amountMinor: 1200 }, access());
    await saveEntryPriceForAdmin(chair.id, { currencyCode: "USD", amountMinor: 1300 }, access());
    await saveEntryPriceForAdmin(chair.id, { currencyCode: "EUR", amountMinor: 1100 }, access());
    expect(await stated()).toEqual([expect.objectContaining({ currencies: ["EUR", "USD"] })]);

    // The dispatcher's stamp: the event has left, so the next write is a new one.
    await prisma.domainEventOutbox.updateMany({ data: { dispatchedAt: new Date() } });
    await saveEntryPriceForAdmin(chair.id, { currencyCode: "USD", amountMinor: 1400 }, access());
    expect(await stated()).toEqual([
      expect.objectContaining({ currencies: ["EUR", "USD"] }),
      expect.objectContaining({ currencies: ["USD"] }),
    ]);
  });

  it("is stated for a removal", async () => {
    const chair = await product();
    const saved = await saveEntryPriceForAdmin(
      chair.id,
      { currencyCode: "USD", amountMinor: 1300 },
      access(),
    );
    await prisma.domainEventOutbox.deleteMany();

    await deleteEntryPriceForAdmin(chair.id, saved.id, access());
    expect(await stated()).toEqual([
      expect.objectContaining({ entryId: chair.id, currencies: ["USD"] }),
    ]);
  });

  it("is not stated for a save that is refused", async () => {
    const chair = await product();
    await expect(
      saveEntryPriceForAdmin(chair.id, { currencyCode: "EUR", amountMinor: -5 }, access()),
    ).rejects.toThrow();
    expect(await stated()).toEqual([]);
  });
});
