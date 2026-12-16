import { readFileSync } from "node:fs";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { buildTranslationSourceFixture, captureSister } =
  await import("../helpers/sister-fixture.js");
const { createTranslation } =
  await import("../../src/services/content/entry-translation.service.js");
const { updateContentType } =
  await import("../../src/repositories/content/content-type.repository.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * One copier: the translation path now goes through the duplication service
 * (M45 T45.1c).
 *
 * Two copiers drift, and one of them was already written — `createTranslation`
 * cloned blocks and spec values itself, so every field type had to be honoured
 * twice and the second place was the one nobody would remember. The evidence
 * that the refactor changed nothing is the EXISTING translation suite, passing
 * unmodified (AC1); the evidence that it changed nothing SUBTLE is the golden
 * file below, captured against the code before the change.
 */
describe("translation through the one copier", () => {
  beforeEach(async () => resetDatabase());
  afterAll(async () => resetDatabase());

  /** AC2 — field by field against a fixture captured before the refactor. */
  it("produces a sister identical to the one the old path produced", async () => {
    const { entryId, authorId } = await buildTranslationSourceFixture();
    const sister = await createTranslation(entryId, { locale: "fa" }, authorId, rootAccess());

    const expected: unknown = JSON.parse(
      readFileSync("test/fixtures/translation-sister-pre-m45.json", "utf8"),
    );
    expect(await captureSister(sister.id)).toEqual(expected);
  });

  /**
   * The one thing that DID change, asserted so it is a decision rather than a
   * surprise: the old path pushed every cloned block through `addBlock`, which
   * gives a block with no column a full-width row of its own. A two-column
   * source therefore came back as a stack — the failure M46's `EntryRow`
   * declaration describes, reached by the translation path rather than by a
   * duplication.
   */
  it("carries the source's row structure, which the old clone flattened", async () => {
    const { entryId, authorId, typeId } = await buildTranslationSourceFixture();
    await updateContentType(typeId, { config: { layout: { enabled: true } } });

    // Put the two blocks side by side in one row.
    const blocks = await prisma.entryBlock.findMany({
      where: { parentEntryId: entryId },
      orderBy: { sortOrder: "asc" },
    });
    const row = await prisma.entryRow.create({
      data: { parentEntryId: entryId, shape: "6-6", sortOrder: 0, depth: 0 },
    });
    const left = await prisma.entryColumn.create({
      data: { rowId: row.id, width: 6, sortOrder: 0 },
    });
    const right = await prisma.entryColumn.create({
      data: { rowId: row.id, width: 6, sortOrder: 1 },
    });
    await prisma.entryBlock.update({ where: { id: blocks[0]!.id }, data: { columnId: left.id } });
    await prisma.entryBlock.update({ where: { id: blocks[1]!.id }, data: { columnId: right.id } });
    await prisma.entryRow.deleteMany({
      where: { parentEntryId: entryId, id: { not: row.id } },
    });

    const sister = await createTranslation(entryId, { locale: "fa" }, authorId, rootAccess());

    const rows = await prisma.entryRow.findMany({
      where: { parentEntryId: sister.id },
      include: { columns: { include: { blocks: true }, orderBy: { sortOrder: "asc" } } },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.shape).toBe("6-6");
    expect(rows[0]!.columns.map((c) => c.blocks.length)).toEqual([1, 1]);
  });

  /** A sister is the SAME thing, so it keeps the group's identifying values. */
  it("keeps a shared unique value on a sister, where a duplicate drops it", async () => {
    const { entryId, authorId } = await buildTranslationSourceFixture();
    const sister = await createTranslation(entryId, { locale: "fa" }, authorId, rootAccess());

    const row = await prisma.entry.findUniqueOrThrow({ where: { id: sister.id } });
    expect((row.data as Record<string, unknown>).reference).toBe("REF-1");
    const source = await prisma.entry.findUniqueOrThrow({ where: { id: entryId } });
    expect(row.translationGroupId).toBe(source.translationGroupId);
  });

  /** AC3 — one copier, asserted by the absence of the second one. */
  it("leaves no second copier in the translation service", () => {
    const source = readFileSync("src/services/content/entry-translation.service.ts", "utf8");
    for (const gone of [
      "cloneComposition",
      "listBlocksByEntry",
      "replaceEntrySpecValues",
      "syncEntryAttachments",
    ]) {
      expect(source, `${gone} is the old copier; it should be gone, not deprecated`).not.toContain(
        gone,
      );
    }
    expect(source).toContain("duplicateEntry");
  });

  /** One act, one audit entry — not two describing it in different words. */
  it("records the translation event and not a second duplication event", async () => {
    const { entryId, authorId } = await buildTranslationSourceFixture();
    await createTranslation(entryId, { locale: "fa" }, authorId, rootAccess());

    const actions = (await prisma.auditLog.findMany({ select: { action: true } })).map(
      (a) => a.action,
    );
    expect(actions).toContain("content.translation_created");
    expect(actions).not.toContain("content.entry_duplicated");
  });

  /** A sister takes no children of its own — translating one is its own act. */
  it("does not translate the source's children as a side effect", async () => {
    const { entryId, authorId, typeId } = await buildTranslationSourceFixture();
    const { createContentField } =
      await import("../../src/repositories/content/content-field.repository.js");
    const { attachField } =
      await import("../../src/repositories/content/content-type.repository.js");
    const parent = await createContentField({
      key: "parent",
      label: "Parent",
      type: "REFERENCE",
      config: { referenceTypeKey: "article" },
    });
    await attachField(typeId, {
      fieldId: parent.id,
      sortOrder: 9,
      required: false,
      labelOverride: null,
      group: null,
    });
    await updateContentType(typeId, { config: { inheritsFrom: { fieldKey: "parent" } } });
    const { createEntryForAdmin } =
      await import("../../src/services/content/entry-admin.service.js");
    await createEntryForAdmin(
      {
        contentTypeId: typeId,
        title: "A Chapter",
        slug: "a-chapter",
        data: { headline: "A Chapter", parent: entryId },
      },
      authorId,
      rootAccess(),
    );

    await createTranslation(entryId, { locale: "fa" }, authorId, rootAccess());
    expect(await prisma.entry.count({ where: { locale: "fa" } })).toBe(1);
  });
});
