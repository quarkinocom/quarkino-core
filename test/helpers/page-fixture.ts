import { createContentField } from "../../src/repositories/content/content-field.repository.js";
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
import {
  attachField,
  createContentType,
} from "../../src/repositories/content/content-type.repository.js";
import { addBlock } from "../../src/repositories/content/entry-block.repository.js";
import { createEntry } from "../../src/repositories/content/entry.repository.js";

/**
 * The composed page M46 must not change (T46.1c AC1).
 *
 * The fixture is built here rather than inside the test because it has to be
 * built the SAME way twice: once against the code as it was before the layout
 * tables existed (which is how `test/fixtures/page-payload-pre-m46.json` was
 * captured), and once after. A scenario written out twice is a scenario that
 * drifts, and a drifted scenario turns the one assertion that proves the
 * migration invisible into an assertion that proves nothing.
 *
 * Deliberately flat and deliberately boring: three blocks of two block types in
 * a fixed order, no media and no references. What is under test is the SHAPE of
 * the payload and the ORDER of the blocks, and a fixture with an asset in it
 * would fail on a proxied URL rather than on anything M46 did.
 */
export async function buildComposedPageFixture(): Promise<{ entryId: string }> {
  const landing = await createContentType({ key: "landing", name: "Landing", kind: "COLLECTION" });
  const hero = await createContentType({ key: "hero", name: "Hero", kind: "BLOCK" });
  const quote = await createContentType({ key: "quote", name: "Quote", kind: "BLOCK" });

  const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
  const body = await createContentField({ key: "body", label: "Body", type: "TEXTAREA" });
  await attachField(hero.id, {
    fieldId: headline.id,
    sortOrder: 0,
    required: true,
    labelOverride: null,
    group: null,
  });
  await attachField(quote.id, {
    fieldId: body.id,
    sortOrder: 0,
    required: true,
    labelOverride: null,
    group: null,
  });

  const entry = await createEntry({
    organizationId: ROOT_ORGANIZATION_ID,
    contentTypeId: landing.id,
    title: "Home",
    slug: "home",
    urlEncode: "home",
    data: {},
    status: "PUBLISHED",
    publishedAt: new Date("2026-01-01T00:00:00.000Z"),
  });

  await addBlock(entry.id, { blockTypeId: hero.id, data: { headline: "First" } });
  await addBlock(entry.id, { blockTypeId: quote.id, data: { body: "Second" } });
  await addBlock(entry.id, { blockTypeId: hero.id, data: { headline: "Third" } });

  return { entryId: entry.id };
}

/**
 * Strip what is generated per run so two captures of the same page compare.
 *
 * Only ids and timestamps — NOT structure, NOT ordering and NOT keys. The
 * temptation with a golden file is to normalise until it stops failing, at
 * which point it stops meaning anything; every key removed here is one M46
 * could have changed without the fixture noticing.
 */
export function normalizePagePayload(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizePagePayload);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      out[key] =
        key === "id" || key.endsWith("Id") || key === "createdAt" || key === "updatedAt"
          ? "<generated>"
          : normalizePagePayload(raw);
    }
    return out;
  }
  return value;
}
