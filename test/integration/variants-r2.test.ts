import { beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { ensureImplicitUnit } =
  await import("../../src/repositories/catalog/product-unit.repository.js");
const { createVariantWithin, updateUnit } =
  await import("../../src/services/inventory/variant-admin.service.js");

await composeFirstParty();

/** Round 2 of the variants: two first variants at once, and an edit against a retire (F-479, F-480). */
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const outcome = <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ ok: true as const, value }),
    (error: { statusCode?: number; messageKey?: string; details?: Record<string, unknown> }) => ({
      ok: false as const,
      error,
    }),
  );

let entry: {
  id: string;
  contentTypeId: string;
  translationGroupId: string;
  organizationId: string;
};
let actorId: string;

beforeEach(async () => {
  await resetDatabase();
  const type = await prisma.contentType.create({
    data: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  const axes: [string, string[]][] = [
    ["size", ["s", "m", "l"]],
    ["colour", ["black", "white"]],
  ];
  for (const [sortOrder, [key, values]] of axes.entries()) {
    const field = await prisma.contentFieldDefinition.create({
      data: {
        key,
        label: key,
        type: "SELECT",
        config: { options: values.map((value) => ({ value })), variantOption: true },
      },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: type.id, fieldId: field.id, sortOrder },
    });
  }
  const row = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "Shirt",
      slug: "shirt-r2",
      locale: "en",
      status: "PUBLISHED",
      data: { availability: "in_stock", price_cents: 1000, reference: "SHIRT-R2" },
    },
  });
  entry = {
    id: row.id,
    contentTypeId: row.contentTypeId,
    translationGroupId: row.translationGroupId,
    organizationId: row.organizationId,
  };
  actorId = (await prisma.user.create({ data: { email: "op@example.com" } })).id;
});

describe("two first variants at once (F-479)", () => {
  // The product has been used, so its own unit exists and both callers meet it.
  beforeEach(async () => {
    await ensureImplicitUnit(entry.id);
  });

  it("🔴 the loser is held to the winner's option set, not created with its own", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    // The winner has promoted the product's own unit and not yet committed.
    const winner = prisma.$transaction(async (tx) => {
      await createVariantWithin(tx, entry, { optionValues: { size: "m" } }, {});
      await held;
    });
    await pause(200);
    const loser = outcome(
      prisma.$transaction((tx) =>
        createVariantWithin(tx, entry, { optionValues: { colour: "black" } }, {}),
      ),
    );
    await pause(300);
    release();
    await winner;
    const r = await loser;
    expect(r.ok, "a Colour variant beside a Size one must be refused").toBe(false);
    if (!r.ok) expect(r.error.statusCode, String(r.error)).toBe(422);
    const live = await prisma.productUnit.findMany({
      where: { translationGroupId: entry.translationGroupId, retiredAt: null },
    });
    expect(live.map((u) => u.optionValues)).toEqual([{ size: "m" }]);
  });

  it("the loser that names the same axes is created beside the winner", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const winner = prisma.$transaction(async (tx) => {
      await createVariantWithin(tx, entry, { optionValues: { size: "m" } }, {});
      await held;
    });
    await pause(200);
    const loser = outcome(
      prisma.$transaction((tx) =>
        createVariantWithin(tx, entry, { optionValues: { size: "l" } }, {}),
      ),
    );
    await pause(300);
    release();
    await winner;
    const second = await loser;
    expect(second.ok, JSON.stringify(second)).toBe(true);
    expect(
      await prisma.productUnit.count({ where: { translationGroupId: entry.translationGroupId } }),
    ).toBe(2);
  });
});

describe("a combination edited while a retire is in flight (F-480)", () => {
  it("🔴 an edit that a retire overtakes lands on nothing: the retired unit is refused", async () => {
    await prisma.$transaction(async (tx) => {
      await createVariantWithin(tx, entry, { optionValues: { size: "m" } }, {});
      await createVariantWithin(tx, entry, { optionValues: { size: "l" } }, {});
    });
    const unit = await prisma.productUnit.findFirstOrThrow({
      where: { translationGroupId: entry.translationGroupId, optionSignature: { contains: "m" } },
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const retiring = prisma.$transaction(async (tx) => {
      await tx.productUnit.update({ where: { id: unit.id }, data: { retiredAt: new Date() } });
      await held;
    });
    await pause(200);
    const editing = outcome(
      updateUnit(unit.id, { optionValues: { size: "s" } }, rootAccess(), actorId),
    );
    await pause(300);
    release();
    await retiring;
    const r = await editing;
    expect(r.ok, "an edit of a retired unit must be refused").toBe(false);
    if (!r.ok)
      expect(r.error).toMatchObject({ statusCode: 409, messageKey: "inventory.unit_retired" });
    expect(
      (await prisma.productUnit.findUniqueOrThrow({ where: { id: unit.id } })).optionValues,
    ).toEqual({
      size: "m",
    });
  });

  it("an edit with no retire in flight still lands", async () => {
    await prisma.$transaction(async (tx) => {
      await createVariantWithin(tx, entry, { optionValues: { size: "m" } }, {});
    });
    const unit = await prisma.productUnit.findFirstOrThrow({
      where: { translationGroupId: entry.translationGroupId },
    });
    const r = await updateUnit(unit.id, { optionValues: { size: "s" } }, rootAccess(), actorId);
    expect(r.unit.optionValues).toEqual({ size: "s" });
  });
});
