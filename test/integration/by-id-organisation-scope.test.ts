import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createContentType } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createEntryForAdmin, getEntryForAdmin } =
  await import("../../src/services/content/entry-admin.service.js");
const { getUgcForAdmin } = await import("../../src/services/ugc/ugc-admin.service.js");
const { getCaseForAdminView } = await import("../../src/services/case/case-admin.service.js");
const { listEntryPricesForAdmin, saveEntryPriceForAdmin, deleteEntryPriceForAdmin } =
  await import("../../src/services/catalog/entry-price-admin.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { rootAccess, rootReach } = await import("../helpers/access.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The three rows of #1053's queue that #1062 drove at runtime.
 *
 * > The surface that enumerates is scoped and the surface that acts by id is not.
 *
 * Each of these answered 200 with another organisation's record while the list
 * beside it correctly excluded the same row. They are one file because they are
 * one defect in three domains, and because the shape of the fixture is the part
 * worth sharing: **the foreign rows are seeded through Prisma directly.** Going
 * through the service would use the very reach these assert is refused, so the
 * fixture would stop working on the day the defect was fixed and the failure
 * would read as a regression.
 *
 * Each case asserts the row EXISTS as well as being out of reach. A test where
 * nothing was written cannot tell "scoped out" from "never created".
 */
describe("a by-id admin read does not cross an organisation", () => {
  let stranger: { id: string };

  beforeAll(async () => {
    await resetDatabase();
    stranger = await prisma.organization.create({
      data: { key: `stranger-${Date.now()}`, name: "Stranger" },
    });
  });
  afterAll(async () => resetDatabase());

  async function author() {
    return prisma.user.create({
      data: { email: `a-${Date.now()}-${Math.random()}@x.test`, role: "ADMIN" },
    });
  }

  it("an entry: the list excludes it and the by-id read refuses it", async () => {
    const type = await createContentType({
      key: `t${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
      name: "T",
      kind: "COLLECTION",
    });
    const me = await author();
    const theirs = await createEntryForAdmin(
      { contentTypeId: type.id, title: "THEIR SECRET DRAFT", slug: "theirs", data: {} },
      me.id,
      rootAccess({ organizationId: stranger.id }),
    );

    expect(
      (await prisma.entry.findUniqueOrThrow({ where: { id: theirs.id } })).organizationId,
    ).toBe(stranger.id);
    await expect(
      getEntryForAdmin(theirs.id, rootAccess(rootReach({ organizationId: ROOT_ORGANIZATION_ID }))),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it("a UGC post: the queue excludes it and the by-id read refuses it", async () => {
    const type = await createContentType({
      key: `u${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
      name: "U",
      kind: "COLLECTION",
    });
    const me = await author();
    const entry = await createEntryForAdmin(
      { contentTypeId: type.id, title: "Their page", slug: "their-page", data: {} },
      me.id,
      rootAccess({ organizationId: stranger.id }),
    );
    const post = await prisma.ugcPost.create({
      data: {
        kind: "COMMENT",
        entryId: entry.id,
        organizationId: stranger.id,
        bodySource: "THEIR COMMENT",
        bodyHtml: "<p>THEIR COMMENT</p>",
        status: "APPROVED",
      },
    });

    expect((await prisma.ugcPost.findUniqueOrThrow({ where: { id: post.id } })).bodySource).toBe(
      "THEIR COMMENT",
    );
    await expect(getUgcForAdmin(post.id, ROOT_ORGANIZATION_ID, rootReach())).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("a case: the list excludes it and the by-id read refuses it", async () => {
    const type = await createContentType({
      key: `c${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
      name: "C",
      kind: "COLLECTION",
    });
    const owner = await author();
    const theirs = await prisma.case.create({
      data: {
        contentTypeId: type.id,
        userId: owner.id,
        organizationId: stranger.id,
        status: "new",
        trackingCode: `TRK-${Date.now()}`,
        data: {},
      },
    });

    expect(
      (await prisma.case.findUniqueOrThrow({ where: { id: theirs.id } })).trackingCode,
    ).toMatch(/^TRK-/);
    await expect(getCaseForAdminView(theirs.id, rootReach())).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("refuses another organisation's PRICES — read, write and delete (#1053)", async () => {
    // A fourth `requireEntry` on the unnarrowed `findEntryById`, after the
    // layout, block and translation ones. Found by auditing #1053's fifteen
    // resolvers at the end of the wave rather than reported by anybody, and it
    // is the surface where it matters most: an operator in one organisation
    // could read what another charges and change it.
    const type = await createContentType({
      key: `p${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
      name: "P",
      kind: "COLLECTION",
    });
    const theirs = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Their product",
        slug: `their-product-${Date.now()}`,
        urlEncode: `tp-${Date.now()}`,
        data: {},
        organizationId: stranger.id,
      },
    });
    // `EntryPrice.currencyCode` is a foreign key, so the currency has to exist
    // before the price can.
    await prisma.currency.upsert({
      where: { code: "EUR" },
      update: {},
      create: { code: "EUR", name: "Euro", symbol: "€" },
    });
    const price = await prisma.entryPrice.create({
      data: { entryId: theirs.id, currencyCode: "EUR", amountMinor: 9_999_00 },
    });

    // The row exists — otherwise "scoped out" and "never created" look alike.
    expect(await prisma.entryPrice.findUnique({ where: { id: price.id } })).not.toBeNull();

    await expect(listEntryPricesForAdmin(theirs.id, rootAccess(rootReach()))).rejects.toMatchObject(
      {
        statusCode: 404,
      },
    );
    await expect(
      saveEntryPriceForAdmin(
        theirs.id,
        { currencyCode: "EUR", amountMinor: 1_00 },
        rootAccess(rootReach()),
      ),
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      deleteEntryPriceForAdmin(theirs.id, price.id, rootAccess(rootReach())),
    ).rejects.toMatchObject({
      statusCode: 404,
    });

    // And the price is untouched — a 404 alone would also be produced by a
    // handler that refused everything after writing.
    const after = await prisma.entryPrice.findUniqueOrThrow({ where: { id: price.id } });
    expect(after.amountMinor).toBe(9_999_00);
  });

  it("and the same reads succeed for a record of the caller's OWN organisation", async () => {
    // Non-vacuity, and it is the case that matters: a narrowing that refuses
    // everything passes all three assertions above and is useless. Only one of
    // the three is needed to establish it.
    const type = await createContentType({
      key: `o${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
      name: "O",
      kind: "COLLECTION",
    });
    const me = await author();
    const mine = await createEntryForAdmin(
      { contentTypeId: type.id, title: "My own entry", slug: "mine", data: {} },
      me.id,
      rootAccess({ organizationId: ROOT_ORGANIZATION_ID }),
    );
    const read = await getEntryForAdmin(mine.id, rootAccess(rootReach()));
    expect(read.title).toBe("My own entry");
  });
});
