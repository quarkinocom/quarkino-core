import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

/**
 * M28 T28.6 — mapping i18n for taxonomy/term: public reads hydrate name/
 * description for the negotiated locale (fallback default→base), breadcrumb
 * ancestors localize, and the admin translate endpoint round-trips.
 */

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
/** The instance's own team: vocabularies are the instance's to change. */
const INSTANCE = { organizationId: ROOT_ORGANIZATION_ID, orgScope: "own_org" } as const;
const read = await import("../../src/services/taxonomy/taxonomy-read.service.js");
const termAdmin = await import("../../src/services/taxonomy/term-admin.service.js");
// The write's allow-list is the composed translatable types (M76 T76.2): this
// file calls the service with no app, so it composes them.
const { composeFirstParty } = await import("../helpers/composition.js");
await composeFirstParty();

async function makeTaxonomy() {
  const key = `cat-${randomUUID().slice(0, 8)}`;
  const taxonomy = await prisma.taxonomy.create({
    data: { key, name: "Category", hierarchical: true, contentTypeKeys: [] },
  });
  return taxonomy;
}

async function makeTerm(taxonomyId: string, name: string, slug: string, parent?: { id: string }) {
  return prisma.term.create({
    data: {
      taxonomyId,
      name,
      slug,
      parentId: parent?.id ?? null,
      path: parent ? `/${parent.id}/` : "/",
      depth: parent ? 1 : 0,
    },
  });
}

describe("taxonomy/term mapping i18n (M28 T28.6)", () => {
  beforeEach(async () => resetDatabase());
  afterAll(async () => resetDatabase());

  it("hydrates a term's name for the locale, falling back to base otherwise (AC1)", async () => {
    const tax = await makeTaxonomy();
    const term = await makeTerm(tax.id, "Shoes", "shoes");
    await termAdmin.translateTermForAdmin(tax.id, term.id, "fa", { name: "کفش" }, INSTANCE);

    const fa = await read.getPublicTermPage(tax.key, "shoes", "", {}, "fa");
    expect(fa?.term.name).toBe("کفش");

    const de = await read.getPublicTermPage(tax.key, "shoes", "", {}, "de");
    expect(de?.term.name).toBe("Shoes"); // default→base fallback

    const en = await read.getPublicTermPage(tax.key, "shoes", "", {}, "en");
    expect(en?.term.name).toBe("Shoes");
  });

  it("localizes the taxonomy tree terms (AC2)", async () => {
    const tax = await makeTaxonomy();
    const term = await makeTerm(tax.id, "Shoes", "shoes");
    await termAdmin.translateTermForAdmin(tax.id, term.id, "fa", { name: "کفش" }, INSTANCE);

    const tree = await read.getPublicTaxonomy(tax.key, "", "fa");
    expect(JSON.stringify(tree)).toContain("کفش");
    expect(JSON.stringify(tree)).not.toContain("Shoes");
  });

  it("localizes breadcrumb ancestor names (AC3)", async () => {
    const tax = await makeTaxonomy();
    const parent = await makeTerm(tax.id, "Clothing", "clothing");
    const child = await makeTerm(tax.id, "Shoes", "shoes", parent);
    await termAdmin.translateTermForAdmin(tax.id, parent.id, "fa", { name: "پوشاک" }, INSTANCE);
    await termAdmin.translateTermForAdmin(tax.id, child.id, "fa", { name: "کفش" }, INSTANCE);

    const fa = await read.getPublicTermPage(tax.key, "shoes", "", {}, "fa");
    expect(fa?.term.name).toBe("کفش");
    expect(fa?.breadcrumb.map((b) => b.name)).toEqual(["پوشاک"]);
  });

  it("the admin translate write busts the cache so the localized read is immediate (AC4)", async () => {
    const tax = await makeTaxonomy();
    const term = await makeTerm(tax.id, "Bags", "bags");

    // Populate the fa cache with the base value (no translation yet).
    const before = await read.getPublicTermPage(tax.key, "bags", "", {}, "fa");
    expect(before?.term.name).toBe("Bags");

    await termAdmin.translateTermForAdmin(tax.id, term.id, "fa", { name: "کیف" }, INSTANCE);
    const after = await read.getPublicTermPage(tax.key, "bags", "", {}, "fa");
    expect(after?.term.name).toBe("کیف");
  });
});
