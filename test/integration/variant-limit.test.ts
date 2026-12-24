import { beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createVariantWithin, MAX_LIVE_VARIANTS } =
  await import("../../src/services/inventory/variant-admin.service.js");

await composeFirstParty();

/**
 * A product has at most `MAX_LIVE_VARIANTS` variants on sale (D79.7). The cap
 * also bounds a product card's `variants[]` in every paged list
 * (`productCardSchema`, `maxItems`), so it must hold under concurrency too:
 * the count was read and then inserted, and two creations at 99 both passed.
 */
const VALUES = Array.from({ length: MAX_LIVE_VARIANTS + 2 }, (_, i) => `v${i}`);

let entry: {
  id: string;
  contentTypeId: string;
  translationGroupId: string;
  organizationId: string;
};

const outcome = <T>(promise: Promise<T>) =>
  promise.then(
    () => ({ ok: true as const }),
    (error: { statusCode?: number; messageKey?: string }) => ({ ok: false as const, error }),
  );
const create = (value: string) =>
  prisma.$transaction((tx) =>
    createVariantWithin(tx, entry, { optionValues: { code: value } }, {}),
  );
const live = () =>
  prisma.productUnit.count({
    where: { translationGroupId: entry.translationGroupId, retiredAt: null, isImplicit: false },
  });

beforeEach(async () => {
  await resetDatabase();
  const type = await prisma.contentType.create({
    data: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  const field = await prisma.contentFieldDefinition.create({
    data: {
      key: "code",
      label: "code",
      type: "SELECT",
      config: { options: VALUES.map((value) => ({ value })), variantOption: true },
    },
  });
  await prisma.contentTypeField.create({
    data: { contentTypeId: type.id, fieldId: field.id, sortOrder: 0 },
  });
  const row = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "Widget",
      slug: "widget-cap",
      locale: "en",
      status: "PUBLISHED",
      data: { availability: "in_stock", price_cents: 1000, reference: "WIDGET-CAP" },
    },
  });
  entry = {
    id: row.id,
    contentTypeId: row.contentTypeId,
    translationGroupId: row.translationGroupId,
    organizationId: row.organizationId,
  };
  // 99 on sale, in one transaction.
  await prisma.$transaction(
    async (tx) => {
      for (const value of VALUES.slice(0, MAX_LIVE_VARIANTS - 1)) {
        await createVariantWithin(tx, entry, { optionValues: { code: value } }, {});
      }
    },
    { timeout: 60_000 },
  );
}, 90_000);

describe("a product's variants on sale are capped", () => {
  it("the 100th is created and the 101st refused with inventory.variant_limit", async () => {
    expect(MAX_LIVE_VARIANTS).toBe(100);
    expect((await outcome(create(VALUES[99]!))).ok).toBe(true);
    const refused = await outcome(create(VALUES[100]!));
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error).toMatchObject({
        statusCode: 422,
        messageKey: "inventory.variant_limit",
      });
    }
    expect(await live()).toBe(100);
  });

  it("🔴 two creations at 99 at once: one is created, the other refused, never 101", async () => {
    // The first holds its transaction open after its insert. It is let go once
    // the second is either waiting for the product's lock or has finished:
    // a condition each outcome reaches, not a guessed delay.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let inserted!: () => void;
    const insertedIn = new Promise<void>((resolve) => (inserted = resolve));
    const first = prisma.$transaction(
      async (tx) => {
        await createVariantWithin(tx, entry, { optionValues: { code: VALUES[99]! } }, {});
        inserted();
        await held;
      },
      { timeout: 30_000 },
    );
    // The first's insert is in, uncommitted, before the second starts.
    await insertedIn;
    let secondDone = false;
    const second = outcome(create(VALUES[100]!)).finally(() => (secondDone = true));
    for (;;) {
      const [row] = await prisma.$queryRaw<[{ n: bigint }]>`
        SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`;
      if (row!.n > 0n || secondDone) break;
      await new Promise((resolve) => setImmediate(resolve));
    }
    release();
    await first;
    const r = await second;

    expect(r.ok, "the second creation saw 99 and went past the cap").toBe(false);
    if (!r.ok) expect(r.error.messageKey).toBe("inventory.variant_limit");
    expect(await live()).toBe(100);
  });
});
