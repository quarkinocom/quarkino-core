import { prisma } from "../db.js";
import { uid, type RowFactoryKit } from "./kit.js";

/**
 * One row of each of the content module's organisation-scoped tables, in the organisation it
 * is asked for (M33 T33.5b; split by owner in M72 T72.7). The leakage matrix
 * (`test/integration/organization-leakage-matrix.test.ts`) reads every unit's
 * kit, composed or not, and fails on a scoped model whose owner's kit has no
 * factory for it.
 */
export const CONTENT_ROW_FACTORIES: RowFactoryKit = {
  Entry: (organizationId, _side, parents) =>
    prisma.entry.create({
      data: {
        organizationId,
        contentTypeId: parents.contentTypeId,
        title: `E-${uid()}`,
        slug: `e-${uid()}`,
        urlEncode: `e-${uid()}`,
        data: {},
      },
    }),
  EntryFieldClaim: (organizationId) =>
    prisma.entryFieldClaim.create({
      // The same (fieldKey, value) in BOTH organisations — which is exactly what
      // T33.5a's re-key made possible, so the matrix proves the narrowing and
      // the re-key at once.
      data: { organizationId, fieldKey: "reference", value: "SHARED-1", translationGroupId: uid() },
    }),
  // M65 T65.5 — a link check is a tenant's sweep over its OWN entries. The
  // counts differ per side so a leak reads as the wrong number rather than only
  // a wrong row count, and `brokenCount` is the figure an operator acts on.
  LinkCheckRun: (organizationId, side) =>
    prisma.linkCheckRun.create({
      data: {
        organizationId,
        status: "COMPLETED",
        checkedCount: side === "A" ? 12 : 47,
        brokenCount: side === "A" ? 1 : 9,
      },
    }),
  // #1006 — a URL-target link, because that is the half that had no
  // organisation anywhere on it: an entry-target link was already narrowed
  // through its entry. The key is instance-unique, so each side's is its own.
  // The same (format, locale, index) on both sides: each organisation has its own document of it.
  OrganizationSitemapShard: (organizationId, side) =>
    prisma.organizationSitemapShard.create({
      data: { organizationId, format: "xml", locale: "en", shardIndex: 0, body: `<${side}/>` },
    }),
  ShortLink: (organizationId, side) =>
    prisma.shortLink.create({
      data: {
        organizationId,
        key: `${side.toLowerCase()}${uid()}`,
        targetType: "URL",
        targetUrl: side === "A" ? "/a-campaign" : "/b-campaign",
      },
    }),
  // M52 T52.2 — the SAME key on both sides, because `key` is unique per
  // organisation and not globally. A narrowing that happened to work only
  // because the two rails were called different things would prove nothing.
  //
  // `CollectionItem` is deliberately absent: it is `scoped("Collection")` and
  // carries no organisation column, so `scopingColumns()` does not yield it and
  // the matrix's staleness assertion would FAIL on a factory for it (measured, not
  // assumed). What covers it is
  // `test/endpoint/_meta/organization-scope-parent-reads.test.ts` (#688), the
  // guard written for parent-scoped models precisely because the matrix and
  // its sibling cannot see them.
  Collection: (organizationId) =>
    prisma.collection.create({
      data: { organizationId, key: "homepage-rail", title: "Homepage rail" },
    }),
  // Machine translation of entries' own tables, content's since M76 T76.2 (#1288).
  // M61 T61.1 AC 7 — the SAME string approved by BOTH tenants, each with its
  // own choice of words. The unit's unique key includes the organisation, so
  // both rows coexist, and a lookup narrowed wrong would serve one tenant the
  // other's phrasing — a leak even when every word is harmless.
  TranslationUnit: (organizationId, side) =>
    prisma.translationUnit.create({
      data: {
        organizationId,
        sourceLocale: "en",
        targetLocale: "fa",
        context: "product:title",
        sourceHash: "ab".repeat(16),
        sourceText: "Leather bag",
        targetText: side === "A" ? "کیف چرمی" : "کیف چرم",
        approvedVia: "human_edit",
      },
    }),
  // M61 T61.2 AC 6 — the SAME term in BOTH glossaries, with different fixed
  // targets: two tenants both protect "Quark", each as their own word.
  GlossaryTerm: (organizationId, side) =>
    prisma.glossaryTerm.create({
      data: {
        organizationId,
        term: "Quark",
        targets: { fa: side === "A" ? "کوارک" : "کوآرک" },
      },
    }),
  // M61 T61.6 — a bulk run is a tenant's SPEND decision: what one tenant was
  // quoted must never appear in another's run listing, and the figures differ
  // per side so a leak is visible as the wrong number, not just a wrong count.
  BulkTranslationRun: (organizationId, side) =>
    prisma.bulkTranslationRun.create({
      data: {
        organizationId,
        targetLocales: ["fa"],
        estimatedUnits: side === "A" ? 1200 : 3400,
        estimatedCostMinor: side === "A" ? 240 : 680,
        currencyCode: "EUR",
      },
    }),
};
