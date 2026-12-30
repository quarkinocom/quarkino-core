import { withComposedPaths } from "./composed-address.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { prisma } from "../../database/prisma.js";
import { NotFoundError, ValidationError } from "../../utils/app-error.js";
import { isVisible } from "../membership/content-gate.js";
import { resolveEntitlements } from "../membership/entitlement.service.js";
import { PUBLIC_VIEWER, whereFor } from "../authz/visibility.js";
import { canonicalPathOf, canonicalUrlOf } from "./canonical-url.js";
import { resolveRedirect } from "./redirect-resolver.js";
import { normalisePath } from "./url-path.js";

/**
 * "What is the canonical URL for this?" — answered by the backend (M65 T65.2, #505).
 *
 * ## Why this is an ANSWER and not a tag
 *
 * D65.4: this is a headless API. The storefront writes `<link rel="canonical">`,
 * so the deliverable is not markup — it is that **for any URL we can serve or
 * redirect to, the backend can say what the canonical is, from one
 * implementation.** `canonical-url.ts` is that implementation; this is the
 * surface that exposes it, and the three ways in all end at the same function.
 *
 * ## The three addresses, and why all three exist
 *
 * An entry is reachable by its `slug` and by its per-locale `urlEncode` (M28
 * D5) — two addresses, one page, which is duplicate content unless something
 * says which one is canonical. So both may be asked, and the answer is the same
 * (AC 3). And a PATH may be asked, because that is the form a storefront
 * actually holds when it is about to render a page.
 *
 * ## 🔴 A redirect is followed FIRST
 *
 * AC 7. A canonical that names a URL which redirects is the defect this feature
 * exists to prevent — a crawler is told "the real address is here", follows it,
 * and is redirected somewhere else. So a path that redirects is resolved
 * through `resolveRedirect` before anything is looked up, and the answer says
 * so, because the storefront may want to 301 as well.
 *
 * ## 🔒 It discloses nothing the caller could not already read
 *
 * AC 4. An entry the caller may not see answers exactly as a path that does not
 * exist does: `404 content.not_found`. The gate is `isVisible` with the
 * caller's resolved entitlements — the SAME predicate the public entry read
 * uses, not a second one, because a second gate is a gate with a way round it.
 *
 * Alternates are filtered by the same rule, per sister. A locale the caller may
 * not read is absent rather than listed, since listing it would disclose that
 * the translation exists.
 */

/** How the caller named what they are asking about. Exactly one form is used. */
export interface CanonicalQuery {
  /** A path on the storefront — the form a page-render holds. */
  path?: string;
  /** A content type key, with either `slug` or `urlKey`. */
  typeKey?: string;
  slug?: string;
  urlKey?: string;
  /** The locale to resolve `urlKey` in; ignored by the other forms. */
  locale?: string;
}

export interface CanonicalAddress {
  locale: string;
  path: string;
  url: string | null;
}

export interface CanonicalAnswer {
  /** The path that was asked about, normalised — null when asked by reference. */
  requestedPath: string | null;
  /** Whether the requested path redirects to the canonical rather than being it. */
  redirected: boolean;
  canonical: CanonicalAddress;
  /** The locale sisters the caller may read, never including the canonical itself. */
  alternates: CanonicalAddress[];
  /**
   * The `hreflang="x-default"` target: what a crawler serves a reader whose
   * language matches none of the alternates (§6.8 A, #948). Never absent, so a
   * storefront has one rule rather than a branch.
   */
  xDefault: string | null;
  /**
   * The sisters share an address, so the set cannot be annotated per language
   * and `alternates` is empty (#948). A canonical path carries no locale and the
   * public read negotiates the language, so two sisters with one slug are one
   * URL — see `sitemap/contributors.ts:hreflangFor` for the same rule.
   */
  localeAmbiguous: boolean;
}

/** The columns an answer is built from. */
const ENTRY_SELECT = {
  id: true,
  contentTypeId: true,
  path: true,
  slug: true,
  seo: true,
  locale: true,
  organizationId: true,
  translationGroupId: true,
  visibleToRoleIds: true,
  data: true,
} as const;

type CanonicalEntry = Prisma.EntryGetPayload<{ select: typeof ENTRY_SELECT }>;

/**
 * What "publicly addressable" means here, and it is not this file's own opinion.
 *
 * 🔒 `whereFor(PUBLIC_VIEWER)` is the SAME predicate `entry.repository.ts`
 * applies to every published read — it contributes `visibleToRoleIds` being
 * empty and `isTemplate` being false. It is spread in rather than restated
 * because the two restrictions it carries are ones this file would otherwise
 * have had to know about, and the first draft of it did not: a role-restricted
 * entry and an authoring TEMPLATE were both answerable here while being 404s
 * from the public read that this endpoint describes.
 *
 * The membership gate (`isVisible`) is a separate question asked per row, after
 * the read, because it depends on the caller's entitlements rather than on a
 * column.
 */
const PUBLISHED = {
  status: "PUBLISHED",
  deletedAt: null,
  contentType: { isRoutable: true },
  ...whereFor(PUBLIC_VIEWER),
} as const;

export interface CanonicalContext {
  userId: string | null;
  storefrontUrl: string;
  /** The storefront's organisation, or null for the whole instance (#1106), as the entry read's. */
  storefront: string | null;
}

/** On a storefront, another shop's page is not there (F-420): its address would be this shop's. */
const inStorefront = (storefront: string | null) =>
  storefront ? { organizationId: storefront } : {};

/**
 * Answer the question, whichever way it was asked.
 *
 * The refusal for an unusable question is a 422 rather than a 404: "you did not
 * name anything" and "what you named does not exist" are different facts, and
 * an integration that conflated them would retry forever.
 */
export async function resolveCanonical(
  query: CanonicalQuery,
  context: CanonicalContext,
): Promise<CanonicalAnswer> {
  const byPath = typeof query.path === "string" && query.path.trim() !== "";
  const byReference = typeof query.typeKey === "string" && query.typeKey.trim() !== "";

  if (byPath === byReference) {
    throw new ValidationError({ path: "seo.canonical.one_address_required" });
  }

  return byPath
    ? await answerForPath(query.path!, context)
    : await answerForReference(query, context);
}

/**
 * A path: follow any redirect, then find what lives there.
 *
 * The redirect is followed once and the ANSWER is the destination's canonical,
 * not the destination itself — a redirect can point at a path whose entry
 * declares a different canonical, and the client wants the end of that.
 */
async function answerForPath(raw: string, context: CanonicalContext): Promise<CanonicalAnswer> {
  const requestedPath = normalisePath(raw);
  if (!requestedPath) throw new ValidationError({ path: "seo.canonical.not_a_path" });

  const redirect = await resolveRedirect(requestedPath);
  // An EXTERNAL redirect leaves our address space, so there is nothing of ours
  // to be canonical. A 404 is more honest than answering about the path the
  // visitor never reaches.
  const target = redirect ? normalisePath(redirect.target) : requestedPath;
  if (!target) throw new NotFoundError({ messageKey: "content.not_found" });

  const entry = await findEntryByPath(target, context.storefront);
  if (!entry) throw new NotFoundError({ messageKey: "content.not_found" });

  return build(entry, context, { requestedPath, redirected: redirect !== null });
}

/** A reference: type plus one of the two addresses an entry answers on. */
async function answerForReference(
  query: CanonicalQuery,
  context: CanonicalContext,
): Promise<CanonicalAnswer> {
  const hasSlug = typeof query.slug === "string" && query.slug !== "";
  const hasUrlKey = typeof query.urlKey === "string" && query.urlKey !== "";
  if (hasSlug === hasUrlKey) {
    throw new ValidationError({ slug: "seo.canonical.one_address_required" });
  }

  const type = await prisma.contentType.findUnique({
    where: { key: query.typeKey! },
    select: { id: true },
  });
  if (!type) throw new NotFoundError({ messageKey: "content.not_found" });

  const entry = await prisma.entry.findFirst({
    where: {
      ...PUBLISHED,
      ...inStorefront(context.storefront),
      contentTypeId: type.id,
      ...(hasSlug ? { slug: query.slug! } : { urlEncode: query.urlKey! }),
      ...(query.locale ? { locale: query.locale } : {}),
    },
    select: ENTRY_SELECT,
  });
  if (!entry) throw new NotFoundError({ messageKey: "content.not_found" });

  return build(entry, context, { requestedPath: null, redirected: false });
}

/**
 * The entry that lives at a path.
 *
 * Two branches because a path is either an entry's slug or its declared
 * canonical, and only the first is a column. Both are then confirmed through
 * `canonicalPathOf`, so a row whose declared value disagrees with what it
 * matched on cannot be returned.
 *
 * 🔴 A `canonicalPath` written BEFORE M65 T65.2 may not be normalised — the
 * write only started normalising it in this task. Such a row is still answered
 * correctly when it is found (the answer goes through `canonicalPathOf`), but
 * it cannot be found by the normalised form of its own path. Rewriting existing
 * operator content is a bigger decision than this task, so it is stated rather
 * than done.
 */
async function findEntryByPath(
  path: string,
  storefront: string | null,
): Promise<CanonicalEntry | null> {
  const published = { ...PUBLISHED, ...inStorefront(storefront) };
  const bySlug = await prisma.entry.findFirst({
    where: { ...published, slug: path.slice(1) },
    select: ENTRY_SELECT,
    orderBy: { createdAt: "asc" },
  });
  if (bySlug && canonicalPathOf(bySlug) === path) return bySlug;

  const byDeclared = await prisma.entry.findFirst({
    where: { ...published, seo: { path: ["canonicalPath"], equals: path } },
    select: ENTRY_SELECT,
    orderBy: { createdAt: "asc" },
  });
  if (byDeclared && canonicalPathOf(byDeclared) === path) return byDeclared;

  // A composed address (F-419): `/hub/section/piece` is not any one entry's
  // slug, so it is found by its last segment and confirmed against the address
  // the entry composes.
  const last = path.split("/").pop();
  if (last && path.lastIndexOf("/") > 0) {
    const candidates = await prisma.entry.findMany({
      where: { ...published, slug: last },
      select: ENTRY_SELECT,
      orderBy: { createdAt: "asc" },
    });
    for (const candidate of await withComposedPaths(candidates)) {
      if (canonicalPathOf(candidate) === path) return candidate;
    }
  }

  // The slug matched but the entry declares a different canonical: the path is
  // real and is NOT the canonical, so the entry is still the right answer.
  return bySlug ?? null;
}

/**
 * Build the answer, gated.
 *
 * AC 5: the alternates are the locale sisters, grouped by `translationGroupId`
 * exactly as `sitemap/contributors.ts` groups them — the same grouping, not a
 * second one, because two groupings would eventually disagree about what a
 * sister is.
 */
async function build(
  entry: CanonicalEntry,
  context: CanonicalContext,
  meta: { requestedPath: string | null; redirected: boolean },
): Promise<CanonicalAnswer> {
  const entitlements = await resolveEntitlements(context.userId, {
    organizationId: entry.organizationId,
  });
  // 🔒 The same 404 a path that does not exist gets. A distinct status, or a
  // message naming the restriction, would confirm the entry exists.
  if (!isVisible(entry, entitlements)) {
    throw new NotFoundError({ messageKey: "content.not_found" });
  }

  // The composed address where the type has one (F-419), for the entry and for
  // each sister: the same address moving a page redirects to.
  const [composedEntry] = await withComposedPaths([entry]);
  const canonical = addressOf(composedEntry!, context.storefrontUrl);
  if (!canonical) throw new NotFoundError({ messageKey: "content.not_found" });

  const sisters = await prisma.entry.findMany({
    where: {
      ...PUBLISHED,
      ...inStorefront(context.storefront),
      translationGroupId: entry.translationGroupId,
      id: { not: entry.id },
    },
    select: ENTRY_SELECT,
  });

  const composedSisters = await withComposedPaths(sisters);
  const alternates: CanonicalAddress[] = [];
  for (const sister of composedSisters) {
    // Per sister, and with the sister's OWN organisation — a translation the
    // caller may not read is absent rather than listed, because listing it
    // discloses that it exists.
    const sisterEntitlements = await resolveEntitlements(context.userId, {
      organizationId: sister.organizationId,
    });
    if (!isVisible(sister, sisterEntitlements)) continue;
    const address = addressOf(sister, context.storefrontUrl);
    if (address) alternates.push(address);
  }
  alternates.sort((a, b) => a.locale.localeCompare(b.locale));

  // 🔴 The second surface #948 names, and it had the same defect for the same
  // reason. A canonical path is `/{slug}` and carries no locale, and
  // `createTranslation` defaults a sister's slug to its source's — so a sister's
  // address is very often the canonical's OWN address, and a storefront building
  // `hreflang` from this list emitted a tag pointing at the page it was on.
  //
  // The two are indistinguishable as URLs, so they are not annotated as two.
  // The whole set is dropped rather than only the colliding member: a set where
  // one locale is silently missing is a reciprocity failure from that locale's
  // side, which is the same "no return tags" verdict by another route.
  const paths = [canonical.path, ...alternates.map((address) => address.path)];
  const ambiguous = new Set(paths).size !== paths.length;
  const defaultLocale = await getDefaultLocale();

  return {
    ...meta,
    canonical,
    alternates: ambiguous ? [] : alternates,
    /**
     * What a crawler serves a reader whose language matches none of them
     * (§6.8 A). The default locale's sister when there is one, else the
     * canonical itself — never absent, so a storefront has one rule.
     */
    xDefault: alternates.find((address) => address.locale === defaultLocale)?.url ?? canonical.url,
    /** Whether the sisters share an address and therefore cannot be annotated. */
    localeAmbiguous: ambiguous,
  };
}

function addressOf(
  entry: CanonicalEntry & { composedPath?: string | null },
  storefrontUrl: string,
): CanonicalAddress | null {
  const path = canonicalPathOf(entry);
  if (!path) return null;
  return { locale: entry.locale, path, url: canonicalUrlOf(entry, storefrontUrl) };
}
