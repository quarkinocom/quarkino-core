import { rootAccess } from "./access.js";
import { createContentField } from "../../src/repositories/content/content-field.repository.js";
import {
  attachField,
  createContentType,
} from "../../src/repositories/content/content-type.repository.js";
import { createEntryForAdmin } from "../../src/services/content/entry-admin.service.js";
import { prisma } from "../../src/database/prisma.js";

/**
 * The entry a translation is made FROM, and the shape a sister is compared in
 * (M45 T45.1c AC2).
 *
 * Built here rather than inside the test because it has to be built the SAME
 * way twice: once against the translation path as it was before it moved onto
 * the duplication service (which is how `test/fixtures/translation-sister-pre-m45.json`
 * was captured), and once after.
 *
 * Deliberately FLAT — blocks placed without a row of their own, no media, no
 * references. The refactor genuinely improves one thing: the old path put every
 * cloned block into its own full-width row, so a two-column source came back as
 * a stack. Comparing a flat source keeps AC2 an assertion about what must not
 * change, rather than one that would fail on the thing that had to.
 */
export async function buildTranslationSourceFixture(): Promise<{
  entryId: string;
  authorId: string;
  typeId: string;
}> {
  const author = await prisma.user.create({
    data: { email: "sister@example.test", role: "ADMIN" },
  });
  const article = await createContentType({ key: "article", name: "Article", kind: "COLLECTION" });
  const quote = await createContentType({ key: "quote", name: "Quote", kind: "BLOCK" });

  const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
  const body = await createContentField({ key: "body", label: "Body", type: "TEXTAREA" });
  const code = await createContentField({
    key: "reference",
    label: "Reference",
    type: "TEXT",
    config: { shared: true, unique: true },
  });
  for (const [index, field] of [headline, code].entries()) {
    await attachField(article.id, {
      fieldId: field.id,
      sortOrder: index,
      required: false,
      labelOverride: null,
      group: null,
    });
  }
  await attachField(quote.id, {
    fieldId: body.id,
    sortOrder: 0,
    required: false,
    labelOverride: null,
    group: null,
  });

  const entry = await createEntryForAdmin(
    {
      contentTypeId: article.id,
      title: "A Guide",
      slug: "a-guide",
      data: { headline: "A Guide", reference: "REF-1" },
      seo: { metaTitle: "A Guide" },
    },
    author.id,
    rootAccess(),
  );

  const { addBlock } = await import("../../src/repositories/content/entry-block.repository.js");
  await addBlock(entry.id, { blockTypeId: quote.id, data: { body: "First" } });
  await addBlock(entry.id, { blockTypeId: quote.id, data: { body: "Second" } });

  return { entryId: entry.id, authorId: author.id, typeId: article.id };
}

/**
 * A sister, reduced to what must not change.
 *
 * Ids and timestamps are dropped because they are generated per run; NOTHING
 * else is. Every key kept here is one the refactor could have changed without
 * the fixture noticing, which is the only reason a golden file is worth having.
 */
export async function captureSister(sisterId: string): Promise<unknown> {
  const entry = await prisma.entry.findUniqueOrThrow({ where: { id: sisterId } });
  const blocks = await prisma.entryBlock.findMany({
    where: { parentEntryId: sisterId },
    orderBy: { sortOrder: "asc" },
    include: { blockType: { select: { key: true } } },
  });
  const terms = await prisma.entryTerm.findMany({
    where: { entryId: sisterId },
    include: { term: { select: { slug: true } } },
  });
  const spec = await prisma.entrySpec.findUnique({ where: { entryId: sisterId } });
  const values = await prisma.specValue.findMany({
    where: { entryId: sisterId },
    orderBy: { specKeyId: "asc" },
    include: { specKey: { select: { key: true } } },
  });
  const references = await prisma.entryReference.findMany({
    where: { fromEntryId: sisterId },
    orderBy: { fieldKey: "asc" },
    select: { fieldKey: true, sortOrder: true },
  });

  return {
    title: entry.title,
    slug: entry.slug,
    urlEncode: entry.urlEncode,
    locale: entry.locale,
    status: entry.status,
    data: entry.data,
    seo: entry.seo,
    sortOrder: entry.sortOrder,
    visibleToRoleIds: entry.visibleToRoleIds,
    blocks: blocks.map((b) => ({ type: b.blockType.key, sortOrder: b.sortOrder, data: b.data })),
    terms: terms.map((t) => t.term.slug).sort(),
    spec: spec ? { disabledGroupIds: spec.disabledGroupIds } : null,
    specValues: values.map((v) => ({ key: v.specKey.key, value: v.value })),
    references,
  };
}
