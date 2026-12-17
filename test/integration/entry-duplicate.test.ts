import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { createContentType, attachField, updateContentType } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");
const { createEntryForAdmin } = await import("../../src/services/content/entry-admin.service.js");
const { duplicateEntry, nextCopySlug, MAX_COPY_DEPTH } =
  await import("../../src/services/content/entry-duplicate.service.js");
const entryCopyRepo = await import("../../src/repositories/content/entry-copy.repository.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Duplicating an entry carries everything (M45 T45.1a).
 *
 * Every assertion here names ONE concern. The precedent's bug is a feature
 * absent from every copy with nothing noticing, and "the duplicate looks right"
 * is exactly the assertion that would not have noticed it — so the fixture is
 * populated with all seven concerns and each is checked on its own.
 */
describe("entry duplication", () => {
  let landingTypeId: string;
  let heroTypeId: string;
  let authorId: string;
  let sourceId: string;
  let imageAssetId: string;
  let termId: string;
  let specKeyId: string;
  let referencedEntryId: string;

  beforeAll(async () => {
    // Nothing global — the whole fixture is per-test, because a duplication
    // test that shares state cannot tell a copied row from a leftover one.
  });

  afterAll(async () => resetDatabase());

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();

    const author = await prisma.user.create({
      data: { email: "editor@example.test", role: "ADMIN" },
    });
    authorId = author.id;

    const asset = await prisma.asset.create({
      data: {
        kind: "IMAGE",
        storageKey: "media/hero.png",
        mimeType: "image/png",
        sizeBytes: 128,
        originalName: "hero.png",
        checksum: "hero-checksum",
        width: 800,
        height: 600,
      },
    });
    imageAssetId = asset.id;

    const taxonomy = await prisma.taxonomy.create({
      data: { key: "collection", name: "Collection", hierarchical: false },
    });
    const term = await prisma.term.create({
      data: { taxonomyId: taxonomy.id, name: "Autumn", slug: "autumn" },
    });
    termId = term.id;

    await prisma.currency.createMany({
      data: [{ code: "EUR", name: "Euro", symbol: "€", isDefault: true }],
      skipDuplicates: true,
    });

    // --- the content types ---------------------------------------------------
    const referenced = await createContentType({
      key: "designer",
      name: "Designer",
      kind: "COLLECTION",
    });
    const landing = await createContentType({ key: "piece", name: "Piece", kind: "COLLECTION" });
    await updateContentType(landing.id, { config: { layout: { enabled: true } } });
    landingTypeId = landing.id;
    const hero = await createContentType({ key: "hero", name: "Hero", kind: "BLOCK" });
    heroTypeId = hero.id;

    const title = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
    const cover = await createContentField({ key: "cover", label: "Cover", type: "IMAGE" });
    const designer = await createContentField({
      key: "designer",
      label: "Designer",
      type: "REFERENCE",
      config: { referenceTypeKey: "designer" },
    });
    const tags = await createContentField({
      key: "tags",
      label: "Tags",
      type: "TAXONOMY",
      config: { taxonomyKey: "collection", multiple: true },
    });
    const sku = await createContentField({
      key: "reference",
      label: "Reference",
      type: "TEXT",
      config: { shared: true, unique: true },
    });
    for (const [index, field] of [title, cover, designer, tags, sku].entries()) {
      await attachField(landing.id, {
        fieldId: field.id,
        sortOrder: index,
        required: false,
        labelOverride: null,
        group: null,
      });
    }
    await attachField(hero.id, {
      fieldId: title.id,
      sortOrder: 0,
      required: false,
      labelOverride: null,
      group: null,
    });

    const referencedEntry = await createEntryForAdmin(
      { contentTypeId: referenced.id, title: "Anna", slug: "anna", data: {} },
      authorId,
      rootAccess(),
    );
    referencedEntryId = referencedEntry.id;

    const source = await createEntryForAdmin(
      {
        contentTypeId: landing.id,
        title: "Coat",
        slug: "coat",
        data: {
          headline: "A coat",
          cover: { assetId: imageAssetId },
          designer: referencedEntryId,
          tags: [termId],
          reference: "SKU-1",
        },
        seo: { title: "Coat" },
      },
      authorId,
      rootAccess(),
    );
    sourceId = source.id;
    await prisma.entry.update({ where: { id: sourceId }, data: { status: "PUBLISHED" } });

    // --- the composed body ---------------------------------------------------
    const row = await prisma.entryRow.create({
      data: { parentEntryId: sourceId, shape: "6-6", sortOrder: 0, depth: 0 },
    });
    const [left, right] = await Promise.all([
      prisma.entryColumn.create({ data: { rowId: row.id, width: 6, sortOrder: 0 } }),
      prisma.entryColumn.create({ data: { rowId: row.id, width: 6, sortOrder: 1 } }),
    ]);
    await prisma.entryBlock.create({
      data: {
        parentEntryId: sourceId,
        blockTypeId: heroTypeId,
        columnId: left.id,
        sortOrder: 0,
        data: { headline: "Left" },
      },
    });
    await prisma.entryBlock.create({
      data: {
        parentEntryId: sourceId,
        blockTypeId: heroTypeId,
        columnId: right.id,
        sortOrder: 1,
        data: { headline: "Right" },
      },
    });

    // --- the spec sheet ------------------------------------------------------
    const specForm = await prisma.specForm.create({ data: { key: "piece-specs", name: "Specs" } });
    const specGroup = await prisma.specGroup.create({
      data: { formId: specForm.id, name: "Materials", sortOrder: 0 },
    });
    const key = await prisma.specKey.create({
      data: {
        groupId: specGroup.id,
        formId: specForm.id,
        key: "fabric",
        label: "Fabric",
        type: "TEXT",
        sortOrder: 0,
      },
    });
    specKeyId = key.id;
    await prisma.entrySpec.create({ data: { entryId: sourceId, specFormId: specForm.id } });
    await prisma.specValue.create({
      data: { entryId: sourceId, specKeyId: key.id, value: "Wool" },
    });

    // --- an authored price ---------------------------------------------------
    await prisma.entryPrice.create({
      data: { entryId: sourceId, currencyCode: "EUR", amountMinor: 129_00 },
    });
  });

  /** AC1 — every concern, asserted one at a time. */
  it("carries fields, blocks, terms, specs, attachments, references and prices", async () => {
    const result = await duplicateEntry(sourceId, {}, authorId, rootAccess());
    const copy = result.entries[0]!;

    // fields
    const copyRow = await prisma.entry.findUniqueOrThrow({ where: { id: copy.id } });
    const data = copyRow.data as Record<string, unknown>;
    expect(data.headline).toBe("A coat");
    expect(copyRow.seo).toEqual({ metaTitle: "Coat" });

    // blocks, and the rows and columns they sit in
    const rows = await prisma.entryRow.findMany({
      where: { parentEntryId: copy.id },
      include: { columns: { include: { blocks: true } } },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.shape).toBe("6-6");
    expect(rows[0]!.columns.map((c) => c.width)).toEqual([6, 6]);
    const copiedBlocks = await prisma.entryBlock.findMany({
      where: { parentEntryId: copy.id },
      orderBy: { sortOrder: "asc" },
    });
    expect(copiedBlocks.map((b) => (b.data as { headline: string }).headline)).toEqual([
      "Left",
      "Right",
    ]);
    // A copied block sits in a copied column, never in the source's.
    const sourceColumnIds = new Set(
      (
        await prisma.entryColumn.findMany({
          where: { row: { parentEntryId: sourceId } },
          select: { id: true },
        })
      ).map((c) => c.id),
    );
    for (const block of copiedBlocks) expect(sourceColumnIds.has(block.columnId)).toBe(false);

    // terms
    const terms = await prisma.entryTerm.findMany({ where: { entryId: copy.id } });
    expect(terms.map((t) => t.termId)).toEqual([termId]);

    // specs
    const spec = await prisma.entrySpec.findUnique({ where: { entryId: copy.id } });
    expect(spec).not.toBeNull();
    const values = await prisma.specValue.findMany({ where: { entryId: copy.id } });
    expect(values).toHaveLength(1);
    expect(values[0]!.specKeyId).toBe(specKeyId);
    expect(values[0]!.value).toBe("Wool");

    // attachments
    const attachments = await prisma.attachment.findMany({
      where: { ownerType: "entry", ownerId: copy.id },
    });
    expect(attachments.map((a) => a.assetId)).toEqual([imageAssetId]);

    // references
    const refs = await prisma.entryReference.findMany({ where: { fromEntryId: copy.id } });
    expect(refs.map((r) => r.toEntryId)).toEqual([referencedEntryId]);

    // prices
    const prices = await prisma.entryPrice.findMany({ where: { entryId: copy.id } });
    expect(prices.map((p) => p.amountMinor)).toEqual([129_00]);
  });

  /** F-052 — a members-only or scheduled block stays gated on the copy. */
  it("carries each block's visibility, so a gated block is not made public by the copy", async () => {
    const from = new Date("2099-01-01T00:00:00.000Z");
    const until = new Date("2099-02-01T00:00:00.000Z");
    await prisma.entryBlock.updateMany({
      where: { parentEntryId: sourceId, sortOrder: 0 },
      data: { requiresEntitlement: "content.read", visibleFrom: from, visibleUntil: until },
    });

    const copy = (await duplicateEntry(sourceId, {}, authorId, rootAccess())).entries[0]!;
    const blocks = await prisma.entryBlock.findMany({
      where: { parentEntryId: copy.id },
      orderBy: { sortOrder: "asc" },
      select: { requiresEntitlement: true, visibleFrom: true, visibleUntil: true },
    });
    expect(blocks).toEqual([
      { requiresEntitlement: "content.read", visibleFrom: from, visibleUntil: until },
      { requiresEntitlement: null, visibleFrom: null, visibleUntil: null },
    ]);
  });

  /** AC2 — a scope excluding prices leaves everything else in place. */
  it("honours a copy scope that excludes prices, and nothing else", async () => {
    const result = await duplicateEntry(
      sourceId,
      { scope: { prices: false } },
      authorId,
      rootAccess(),
    );
    const copy = result.entries[0]!;

    expect(await prisma.entryPrice.findMany({ where: { entryId: copy.id } })).toEqual([]);
    expect(await prisma.entryBlock.count({ where: { parentEntryId: copy.id } })).toBe(2);
    expect(await prisma.entryTerm.count({ where: { entryId: copy.id } })).toBe(1);
    expect(await prisma.specValue.count({ where: { entryId: copy.id } })).toBe(1);
    expect(result.scope.prices).toBe(false);
    expect(result.scope.blocks).toBe(true);
  });

  /** AC3 — a failure after the blocks leaves NO entry behind. */
  it("leaves no partial entry when the copy fails after the blocks are written", async () => {
    const before = await prisma.entry.count();
    const spy = vi
      .spyOn(entryCopyRepo, "copyEntryTerms")
      .mockRejectedValueOnce(new Error("injected failure after the blocks"));

    await expect(duplicateEntry(sourceId, {}, authorId, rootAccess())).rejects.toThrow(
      "injected failure",
    );

    expect(await prisma.entry.count()).toBe(before);
    // And nothing the earlier steps wrote survived either.
    expect(await prisma.entryRow.count({ where: { parentEntryId: { not: sourceId } } })).toBe(0);
    spy.mockRestore();
  });

  /** AC4 — a published source yields a draft. */
  it("makes a draft even when the source is published", async () => {
    const result = await duplicateEntry(sourceId, {}, authorId, rootAccess());
    expect(result.entries[0]!.status).toBe("DRAFT");
    expect(result.entries[0]!.publishedAt ?? null).toBeNull();
  });

  /** AC5 — the slug rule is documented and deterministic. */
  it("applies the documented slug rule, deterministically, on repeated copies", async () => {
    const first = await duplicateEntry(sourceId, {}, authorId, rootAccess());
    const second = await duplicateEntry(sourceId, {}, authorId, rootAccess());
    const third = await duplicateEntry(sourceId, { count: 2 }, authorId, rootAccess());

    expect(first.entries[0]!.slug).toBe("coat-copy");
    expect(second.entries[0]!.slug).toBe("coat-copy-2");
    expect(third.entries.map((e) => e.slug)).toEqual(["coat-copy-3", "coat-copy-4"]);
    // The suffix is built from the SOURCE's slug, never from the last copy's.
    expect(nextCopySlug("coat", new Set(["coat-copy"]), "latin")).toBe("coat-copy-2");
  });

  /** AC6 — the asset is shared, not re-uploaded. */
  it("shares the attachment's asset rather than duplicating it in storage", async () => {
    const before = await prisma.asset.count();
    const result = await duplicateEntry(sourceId, {}, authorId, rootAccess());
    expect(await prisma.asset.count()).toBe(before);

    const attachments = await prisma.attachment.findMany({
      where: { ownerType: "entry", ownerId: result.entries[0]!.id },
    });
    expect(attachments).toHaveLength(1);
    expect(attachments[0]!.assetId).toBe(imageAssetId);
  });

  /** AC7 / D45.2 — children are carried, and the rule is in the response. */
  it("carries the entry's children and states the rule in the response", async () => {
    await updateContentType(landingTypeId, {
      config: { layout: { enabled: true }, inheritsFrom: { fieldKey: "designer" } },
    });
    const child = await createEntryForAdmin(
      {
        contentTypeId: landingTypeId,
        title: "Coat lining",
        slug: "coat-lining",
        data: { headline: "Lining", designer: sourceId },
      },
      authorId,
      rootAccess(),
    );

    const result = await duplicateEntry(sourceId, {}, authorId, rootAccess());

    expect(result.children).toEqual({ rule: "carried", copied: 1, depth: 1 });
    const copies = await prisma.entry.findMany({
      where: { slug: "coat-lining-copy" },
    });
    expect(copies).toHaveLength(1);
    // The child copy points at the COPIED parent, not at the original — a child
    // that kept the old reference would make the duplicate's subtree a second
    // view of the source's.
    expect((copies[0]!.data as { designer: string }).designer).toBe(result.entries[0]!.id);
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: child.id } })).data).toMatchObject({
      designer: sourceId,
    });
  });

  it("excludes children when the scope says so, and says that too", async () => {
    await updateContentType(landingTypeId, {
      config: { layout: { enabled: true }, inheritsFrom: { fieldKey: "designer" } },
    });
    await createEntryForAdmin(
      {
        contentTypeId: landingTypeId,
        title: "Coat lining",
        slug: "coat-lining",
        data: { headline: "Lining", designer: sourceId },
      },
      authorId,
      rootAccess(),
    );

    const result = await duplicateEntry(
      sourceId,
      { scope: { children: false } },
      authorId,
      rootAccess(),
    );
    expect(result.children).toEqual({ rule: "excluded", copied: 0, depth: 0 });
    expect(await prisma.entry.count({ where: { slug: "coat-lining-copy" } })).toBe(0);
  });

  /** D45.2 — a tree deeper than the bound is refused NAMING the depth. */
  it("refuses a subtree deeper than the bound rather than truncating it", async () => {
    await updateContentType(landingTypeId, {
      config: { layout: { enabled: true }, inheritsFrom: { fieldKey: "designer" } },
    });
    let parentId = sourceId;
    for (let level = 0; level <= MAX_COPY_DEPTH; level += 1) {
      const node = await createEntryForAdmin(
        {
          contentTypeId: landingTypeId,
          title: `Level ${level}`,
          slug: `level-${level}`,
          data: { headline: `Level ${level}`, designer: parentId },
        },
        authorId,
        rootAccess(),
      );
      parentId = node.id;
    }

    const before = await prisma.entry.count();
    await expect(duplicateEntry(sourceId, {}, authorId, rootAccess())).rejects.toMatchObject({
      messageKey: "entry.duplicate_too_deep",
    });
    expect(await prisma.entry.count()).toBe(before);
  });

  /** The copy is a different THING: it takes no shared unique claim. */
  it("does not carry a shared unique value, so the copy claims no reference code", async () => {
    const result = await duplicateEntry(sourceId, {}, authorId, rootAccess());
    const copy = await prisma.entry.findUniqueOrThrow({ where: { id: result.entries[0]!.id } });
    expect((copy.data as Record<string, unknown>).reference).toBeUndefined();

    const claims = await prisma.entryFieldClaim.findMany({ where: { value: "SKU-1" } });
    expect(claims).toHaveLength(1);
    const source = await prisma.entry.findUniqueOrThrow({ where: { id: sourceId } });
    expect(claims[0]!.translationGroupId).toBe(source.translationGroupId);
  });

  it("starts a translation group of its own", async () => {
    const result = await duplicateEntry(sourceId, {}, authorId, rootAccess());
    const copy = await prisma.entry.findUniqueOrThrow({ where: { id: result.entries[0]!.id } });
    const source = await prisma.entry.findUniqueOrThrow({ where: { id: sourceId } });
    expect(copy.translationGroupId).not.toBe(source.translationGroupId);
  });

  it("refuses a count outside the documented range", async () => {
    await expect(
      duplicateEntry(sourceId, { count: 0 }, authorId, rootAccess()),
    ).rejects.toMatchObject({
      messageKey: "entry.duplicate_count_out_of_range",
    });
    await expect(
      duplicateEntry(sourceId, { count: 99 }, authorId, rootAccess()),
    ).rejects.toMatchObject({
      messageKey: "entry.duplicate_count_out_of_range",
    });
  });
});
