import { beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { optionSignature } = await import("../../src/services/inventory/options.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

/**
 * A variant's identity (M79 T79.2, D79.4, D79.5): the combination and the code
 * are unique among LIVE units, in the database, and a retired variant frees
 * both.
 *
 * It asks the worker's own database, which the harness builds from the
 * migration files and rebuilds when one changes (lane contract, as amended by
 * M73 T73.6): the indexes it finds are the ones the baseline creates.
 *
 * The cases that ran `20261006151623_product_unit_identity` over units as they
 * were before it went with that file at the final squash (M75 T75.2): the
 * baseline carries the indexes and no backfill, and no database was ever
 * released between the two.
 */

const uid = () => Math.random().toString(36).slice(2, 10);

describe("the combination and the code, among a product's live units", () => {
  let unitOfMeasureId: string;
  beforeEach(async () => {
    await resetDatabase();
    unitOfMeasureId = (await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } })).id;
  });

  const unit = (over: {
    group: string;
    options?: Record<string, string>;
    code?: string | null;
    organizationId?: string;
    retiredAt?: Date | null;
  }) => ({
    organizationId: over.organizationId ?? ROOT_ORGANIZATION_ID,
    translationGroupId: over.group,
    unitOfMeasureId,
    isImplicit: false,
    optionValues: over.options ?? {},
    optionSignature: optionSignature(over.options ?? {}),
    code: over.code ?? null,
    retiredAt: over.retiredAt ?? null,
  });
  const violation = (index: string) =>
    expect.objectContaining({ code: "P2002", message: expect.stringContaining(index) });

  it("AC1 — two concurrent creates of one combination leave exactly one row", async () => {
    const group = `tg-${uid()}`;
    const options = { size: "M", colour: "black" };
    // Two transactions at once, not two calls in a row: the second of a pair
    // run in sequence would be refused by any check at all.
    const outcomes = await Promise.allSettled([
      prisma.$transaction((tx) => tx.productUnit.create({ data: unit({ group, options }) })),
      prisma.$transaction((tx) => tx.productUnit.create({ data: unit({ group, options }) })),
    ]);
    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(["fulfilled", "rejected"]);
    const refused = outcomes.find((outcome) => outcome.status === "rejected");
    expect((refused as PromiseRejectedResult).reason).toEqual(
      violation("product_units_one_live_combination"),
    );
    expect(await prisma.productUnit.count({ where: { translationGroupId: group } })).toBe(1);

    // The same values in another key order are the same combination.
    await expect(
      prisma.productUnit.create({ data: unit({ group, options: { colour: "black", size: "M" } }) }),
    ).rejects.toEqual(violation("product_units_one_live_combination"));
    // Another product's unit may hold it.
    await prisma.productUnit.create({ data: unit({ group: `tg-${uid()}`, options }) });
  });

  it("AC2 — a retired variant frees its combination and its code for a new one", async () => {
    const group = `tg-${uid()}`;
    const options = { size: "L" };
    const first = await prisma.productUnit.create({
      data: unit({ group, options, code: "SHIRT-L" }),
    });
    await prisma.productUnit.update({ where: { id: first.id }, data: { retiredAt: new Date() } });

    const second = await prisma.productUnit.create({
      data: unit({ group, options, code: "SHIRT-L" }),
    });
    expect(second.id).not.toBe(first.id);
    // …and only one of them is live, so the retired one cannot come back beside it.
    await expect(
      prisma.productUnit.update({ where: { id: first.id }, data: { retiredAt: null } }),
    ).rejects.toEqual(expect.objectContaining({ code: "P2002" }));
  });

  it("AC3 — a code names one live unit of an organisation, and may be another organisation's too", async () => {
    await prisma.productUnit.create({ data: unit({ group: `tg-${uid()}`, code: "SKU-1" }) });
    await expect(
      prisma.productUnit.create({ data: unit({ group: `tg-${uid()}`, code: "SKU-1" }) }),
    ).rejects.toEqual(violation("product_units_one_live_code"));

    const other = await prisma.organization.create({
      data: { key: `other-${uid()}`, name: "Other" },
    });
    await prisma.productUnit.create({
      data: unit({ group: `tg-${uid()}`, code: "SKU-1", organizationId: other.id }),
    });
    // No code is no claim: any number of units carry none.
    await prisma.productUnit.create({ data: unit({ group: `tg-${uid()}` }) });
    await prisma.productUnit.create({ data: unit({ group: `tg-${uid()}` }) });
  });

  it("AC5 — a unit with no options has the empty signature, and a product has one such live unit", async () => {
    const group = `tg-${uid()}`;
    const implicit = await prisma.productUnit.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        translationGroupId: group,
        unitOfMeasureId,
      },
    });
    expect(implicit).toMatchObject({ optionSignature: "", retiredAt: null, isImplicit: true });
    expect(optionSignature({})).toBe("");
    await expect(prisma.productUnit.create({ data: unit({ group }) })).rejects.toEqual(
      violation("product_units_one_live_combination"),
    );
  });
});
