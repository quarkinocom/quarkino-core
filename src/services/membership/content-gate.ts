import { Prisma } from "../../generated/prisma/client.js";
import { isEntitlementKey } from "./entitlement-registry.js";
import type { HeldEntitlements, ResolvedEntitlements } from "./entitlement.service.js";

/**
 * The ONE predicate every gated read path composes (M48 T48.2b).
 *
 * #114's argument is that a gate checked in four places is a gate with four
 * bugs. `entitlement.service.ts` answers "what does this person hold";
 * this answers "may this person see this thing", and every read path — content,
 * fields, media, albums, catalogue, search, sitemap, page payloads — calls it
 * rather than re-deriving the rule.
 *
 * Pure, and takes an already-resolved entitlement set. That is what makes
 * gating a listing one resolution and fifty comparisons rather than fifty
 * resolutions (T48.2a AC4), and it is why this file has no database access at
 * all.
 *
 * ## Restricted content is ABSENT, not unrendered
 *
 * A gate that returns a 403 confirms the thing exists. Every caller of
 * {@link isVisible} treats `false` as "not there" — filtered out of a list,
 * 404 from a direct read — which is T48.2b AC7 and the reason the predicate
 * returns a boolean rather than a reason.
 *
 * ## Grace gives REDUCED access (D48.2)
 *
 * Content the member could reach BEFORE their expiry stays reachable; content
 * published AFTER it does not. That is enforced by comparing the item's
 * publication date against the grace boundary the resolver returns — no
 * per-item bookkeeping, no record of what anybody had seen, and explainable to
 * a customer in one sentence (AC8, AC9).
 */

/** The entry-data key declaring which entitlement an entry requires. */
export const ENTRY_ENTITLEMENT_FIELD = "requires_entitlement";

/**
 * The entry-data key declaring an early-access window.
 *
 * Published, but not visible to non-members until this moment passes. A
 * TIMING privilege over content that becomes public anyway, which is why it is
 * a separate key from the one above and a separate entitlement from
 * `content.read`: a plan may sell either without the other.
 */
export const ENTRY_EARLY_ACCESS_FIELD = "early_access_until";

/** The field-config key declaring which entitlement ONE field requires. */
export const FIELD_ENTITLEMENT_CONFIG = "requiresEntitlement";

/**
 * What the gate actually needs to know — three facts, and nothing about where
 * they are stored (M63 T63.2, #522).
 *
 * This is the generalisation, and the thing it removes is the assumption that
 * a gated thing has an entry's `data` blob. A block keeps its declarations in
 * typed columns; a rail may compute them; an entry reads them out of JSON by
 * string key. All three present THIS, and the decision below is asked once.
 *
 * `requires` is the RAW declared key rather than a validated one, deliberately.
 * The fail-open rule that used to live in the entry reader now applies to every
 * caller — see {@link normaliseEntitlement} — because a rule that protected
 * only the surface that happened to be written first is the shape #114 argues
 * against.
 */
export interface VisibilityDeclaration {
  /** The entitlement this thing requires, as declared. Null or absent = public. */
  requires?: string | null;
  /** Published, but not visible to non-members until this moment passes. */
  earlyAccessUntil?: Date | null;
  /** When it went public. Null for anything unpublished. */
  publishedAt?: Date | null;
  /**
   * A plain window, closed to EVERYBODY outside it (M63 T63.3, #475).
   *
   * Distinct from {@link earlyAccessUntil}, and the distinction is the whole
   * point of having both: an early-access window is a TIMING PRIVILEGE — the
   * content becomes public anyway, and a member with `content.early_access`
   * sees it sooner. This is a SCHEDULE — before it opens and after it closes
   * there is nobody who may see the thing, entitlement or not.
   *
   * Collapsing the two would have been the tempting shortcut when blocks
   * arrived, and it would have made a scheduled block visible early to any
   * member holding the early-access key, which nobody asked for and which
   * reads as the schedule not working.
   */
  visibleFrom?: Date | null;
  visibleUntil?: Date | null;
}

/** What a gated read needs to know about the thing it is gating. */
export interface GatedItem {
  /** The entry's stored `data`, which carries both declarations. */
  data: unknown;
  /** When it went public. Null for anything unpublished. */
  publishedAt?: Date | null;
}

function readString(data: unknown, key: string): string | null {
  if (typeof data !== "object" || data === null) return null;
  const raw = (data as Record<string, unknown>)[key];
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

/**
 * 🔒 A declared key, or null when it is not one the registry knows.
 *
 * An UNDECLARED key reads as null — public — rather than as a gate nobody can
 * satisfy. That direction is deliberate and is the one place this file fails
 * open: a typo would otherwise make content permanently unreachable with no
 * error anywhere, and an operator would have no way to tell that from "the gate
 * is working". A plan cannot confer an undeclared key (T48.1a AC3), so a typo
 * here can never be satisfied by accident either.
 *
 * 🔴 **Do not "fix" this.** The comment is the reason, and T63.2 AC 5 exists
 * because a refactor is exactly when a deliberate fail-open loses its
 * explanation and then loses the argument.
 *
 * Moved here from `requiredEntitlement` in T63.2 so that EVERY caller gets it,
 * not only the one that reads its declaration out of an entry's JSON.
 */
export function normaliseEntitlement(raw: string | null | undefined): string | null {
  const key = typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
  return key !== null && isEntitlementKey(key) ? key : null;
}

/** Which entitlement this ENTRY requires, or null when it is public. */
export function requiredEntitlement(item: GatedItem): string | null {
  return normaliseEntitlement(readString(item.data, ENTRY_ENTITLEMENT_FIELD));
}

/**
 * An entry's declaration, read out of `data` by string key.
 *
 * The adapter, and the only thing in this file that knows an entry stores its
 * declarations in JSON (AC 4). The generalisation changes who may ask, not how
 * entries answer — so no migration and no content change.
 */
export function entryDeclaration(item: GatedItem): VisibilityDeclaration {
  return {
    requires: readString(item.data, ENTRY_ENTITLEMENT_FIELD),
    earlyAccessUntil: earlyAccessUntil(item),
    publishedAt: item.publishedAt ?? null,
  };
}

/** The moment an early-access window opens to everybody, or null. */
export function earlyAccessUntil(item: GatedItem): Date | null {
  const raw = readString(item.data, ENTRY_EARLY_ACCESS_FIELD);
  if (!raw) return null;
  const at = new Date(raw);
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * May this reader see this item?
 *
 * The single question. Three ways to be refused, in the order they are cheapest
 * to answer:
 *
 *   0. the item is outside its own schedule — refused for everybody (T63.3);
 *   1. the item requires an entitlement the reader does not hold;
 *   2. the item is inside an early-access window and the reader has no
 *      early-access entitlement;
 *   3. the reader is in GRACE and the item was published after their expiry
 *      (D48.2).
 */
export function isVisibleDeclared(
  declaration: VisibilityDeclaration,
  entitlements: ResolvedEntitlements,
  at: Date = new Date(),
): boolean {
  // 0. The schedule, before anything else: outside its window there is nobody
  //    who may see it, so no entitlement needs resolving to answer. `from` is
  //    inclusive and `until` exclusive, which makes two adjacent windows tile
  //    — the same half-open convention the report periods use.
  const from = declaration.visibleFrom ?? null;
  if (from !== null && at < from) return false;
  const until = declaration.visibleUntil ?? null;
  if (until !== null && at >= until) return false;

  const required = normaliseEntitlement(declaration.requires);
  if (required !== null && !entitlements.keys.has(required)) return false;

  const window = declaration.earlyAccessUntil ?? null;
  if (window !== null && at < window && !entitlements.keys.has("content.early_access")) {
    return false;
  }

  // D48.2, and it applies to content the reader IS otherwise entitled to. A
  // lapsing member keeps what they could already reach and gains nothing new,
  // which needs only these two dates and no record of what they had seen.
  if (entitlements.graceBoundary !== null && required !== null) {
    const published = declaration.publishedAt ?? null;
    if (published === null || published > entitlements.graceBoundary) return false;
  }

  return true;
}

/**
 * The entry-shaped call. An ADAPTER, not a second implementation.
 *
 * 🔴 T63.2 AC 3: there is exactly one implementation of the visibility
 * decision, and `test/unit/visibility-rule.test.ts` asserts it structurally.
 * The risk the task names is a generalisation that goes one step further into a
 * "visibility engine" both callers bend to — so this is one function forwarding
 * to another, and there is deliberately no abstraction between them.
 */
export function isVisible(
  item: GatedItem,
  entitlements: ResolvedEntitlements,
  at: Date = new Date(),
): boolean {
  return isVisibleDeclared(entryDeclaration(item), entitlements, at);
}

/**
 * A COMPOSITION BLOCK's declaration, read off its own typed columns
 * (M63 T63.3, #475).
 *
 * The second adapter, and the one T63.2 was generalised for. Where an entry
 * keeps its declarations in a JSON blob, a block keeps them in columns — which
 * is D63.3's decision, because `data` is validated against the block type's own
 * fields and a visibility key there would either fail that validation or force
 * every block type to declare three fields it never asked for.
 *
 * `visibleUntil` has no counterpart in the entry declaration and is expressed
 * here rather than added to {@link VisibilityDeclaration}: an expiry is a fact
 * about a placement on a page, not about a piece of content, and a block whose
 * window has closed is simply not visible. Collapsing it into `publishedAt`
 * would make the grace rule mean something it does not.
 */
export function blockDeclaration(block: {
  requiresEntitlement?: string | null;
  visibleFrom?: Date | null;
  visibleUntil?: Date | null;
}): VisibilityDeclaration {
  return {
    requires: block.requiresEntitlement ?? null,
    visibleFrom: block.visibleFrom ?? null,
    visibleUntil: block.visibleUntil ?? null,
  };
}

/**
 * Which of an entry's FIELDS this reader may not see (T48.2b AC3).
 *
 * A members-only gallery on an otherwise public page: the entry is readable and
 * the field is absent. Returns the keys to strip rather than stripping them, so
 * the caller decides what "absent" means for its own payload shape — a content
 * read deletes them, a page payload omits the block.
 */
export function hiddenFieldKeys(
  // `config` is `unknown` rather than the content layer's own type: this module
  // must not import the content model, or the one predicate every read path
  // shares would depend on the shape of one of them.
  fields: readonly { key: string; config?: unknown }[],
  entitlements: ResolvedEntitlements,
): string[] {
  const hidden: string[] = [];
  for (const field of fields) {
    const config = field.config;
    if (typeof config !== "object" || config === null) continue;
    const raw = (config as Record<string, unknown>)[FIELD_ENTITLEMENT_CONFIG];
    if (typeof raw !== "string" || raw.trim().length === 0) continue;
    const key = raw.trim();
    // Same fail-open-on-a-typo rule as `requiredEntitlement`, and the same
    // reason: an undeclared key would hide a field for everybody, for ever,
    // with nothing to say why.
    if (!isEntitlementKey(key)) continue;
    if (!entitlements.keys.has(key)) hidden.push(field.key);
  }
  return hidden;
}

/**
 * The read paths this gate must reach (T48.2b AC1, AC6).
 *
 * An explicit list in the CODE, because "every read path" is the part that gets
 * forgotten — and the two most commonly forgotten are named here for that
 * reason. `test/integration/content-gate-coverage.test.ts` asserts each one
 * actually composes the predicate, so a future read path fails a test rather
 * than quietly shipping ungated.
 *
 * ## Why each path says what composing means FOR IT (#741)
 *
 * `applies` used to be one list shared by every path: any of six gate exports
 * counted, for all of them. One of the six was `resolveEntitlements(`, which
 * answers *what does this person hold* — not *may this person see this thing*.
 * A path that resolved the reader's entitlements and never applied them
 * satisfied the guard, and that is not a hypothetical shape: it is the exact
 * half-built state a gated read path passes through while it is being written.
 * The only difference between it and a leak is the line nobody wrote yet.
 *
 * So the requirement is per path, and it is an AND — every token a path names
 * must appear in its file. The list now carries information it did not before:
 * *how* this particular surface restricts. A list query restricts in SQL, a
 * single-record read re-checks the row in hand, the sitemap has no reader at
 * all and can only read the declaration.
 *
 * `resolveEntitlements(` is not a legal requirement for any path, and
 * `no path may treat resolving as applying` in the coverage test fails the day
 * somebody adds it back.
 *
 * ## What this still cannot see
 *
 * A token search proves the gate is composed somewhere in the file; it cannot
 * prove EVERY query in that file composes it. A path that grows a second,
 * ungated query still reads as green here. That gap belongs to the behavioural
 * tests, and it is the reason this guard is a floor rather than a ceiling.
 */
export const GATED_READ_PATHS = [
  {
    key: "content.entry",
    file: "src/services/content/content-read.service.ts",
    // The three shapes the entry reader needs, because it serves all three:
    // the list query restricts in SQL, the single-record read re-checks the row
    // it already has, and the field gate hides parts of a row the reader may
    // otherwise see.
    applies: ["entitlementWhere(", "isVisible(", "hiddenFieldKeys("],
  },
  {
    key: "content.page",
    file: "src/services/content/content-page.service.ts",
    // The one path that gates by DELEGATION, and legitimately: it assembles a
    // page out of the entry read path, which gates, so a restricted entry
    // throws NotFound before anything is assembled. What it must do ITSELF is
    // the pair below — pass the reader down, and put the audience in the cache
    // key. A page cached without the audience is the disclosure, committed by
    // the write rather than by the read: one member's rendering handed to the
    // next anonymous visitor.
    applies: ["getPublishedEntry(", "audienceFor("],
  },
  {
    key: "content.album",
    file: "src/services/content/album-download.service.ts",
    // A download is a single record already in hand by the time it is checked.
    applies: ["isVisible("],
  },
  // F-054 — one entry, named by type and slug, on a surface beside its page.
  // `findReadableEntry` is the one resolver (published, role, storefront,
  // entitlement); each surface below must read its entry through it, so a new
  // one that reaches for `findEntryBySlug` alone fails this list. Its storefront
  // and entitlement half is `entryReaderCheck`, which a trail also applies to
  // every parent it names (F-653).
  {
    key: "content.one-entry",
    file: "src/services/content/content-read.service.ts",
    applies: ["return isVisible(row, await entitlements);"],
  },
  {
    key: "content.breadcrumb",
    file: "src/services/content/content-breadcrumb.service.ts",
    // The entry through `findReadableEntry`, and each parent through
    // `entryReaderCheck`: a trail prints its parents' titles.
    applies: ["findReadableEntry(", "entryReaderCheck("],
  },
  // #336 — two gates: the entry asked about, and in the query every row that
  // points at it. The first alone named members-only referrers to anybody.
  {
    key: "content.reverse",
    file: "src/services/content/content-reverse.service.ts",
    applies: ["findReadableEntry(", "gate.sql("],
  },
  // A term's page lists entries too. One answer is kept for everybody, so it
  // asks for a guest.
  {
    key: "taxonomy.term",
    file: "src/services/taxonomy/taxonomy-read.service.ts",
    applies: ["GUEST_GATE.sql("],
  },
  ...[
    ["content.reaction", "src/services/content/entry-reaction.service.ts"],
    ["content.album-lead", "src/services/content/album-lead.service.ts"],
    ["spec.sheet", "src/services/spec/spec-read.service.ts"],
    ["spec.compare", "src/services/spec/spec-compare.service.ts"],
    ["ugc.thread", "src/services/ugc/ugc-read.service.ts"],
    ["ugc.form", "src/services/ugc/ugc-config.service.ts"],
    ["ugc.post", "src/services/ugc/ugc-post.service.ts"],
    ["ugc.attachment", "src/services/ugc/ugc-attachment.service.ts"],
    ["case.form", "src/services/case/case-config.service.ts"],
    ["case.open", "src/services/case/case.service.ts"],
  ].map(([key, file]) => ({ key: key!, file: file!, applies: ["findReadableEntry("] })),
  {
    key: "catalog.product",
    file: "src/services/catalog/product-query.service.ts",
    applies: ["entitlementSql("],
  },
  // The two that leak, because they are built from a DIFFERENT query than the
  // read path and so do not inherit its filtering by accident.
  {
    key: "search",
    file: "src/services/search/search.service.ts",
    applies: ["entitlementSql("],
  },
  {
    key: "seo.sitemap",
    file: "src/services/seo/sitemap/contributors.ts",
    // The sitemap has no reader — there is nobody whose entitlements could be
    // resolved — so the only question it can ask is whether the entry declares
    // one at all. This is why the shared list carried `resolveEntitlements(`
    // in the first place, and naming the real token here is what let it go.
    applies: ["requiredEntitlement("],
  },
  // A third built from its own query, for the same reason (M52 T52.6): a
  // curated rail names entries directly, so it reaches them without going
  // through the content read path and inherits none of its filtering.
  {
    key: "content.collection",
    file: "src/services/content/collection-read.service.ts",
    applies: ["entitlementSql("],
  },
] as const;

/**
 * The same rule as a QUERY fragment, for the list read paths.
 *
 * ## Why this exists as well as {@link isVisible}
 *
 * Filtering after fetching passes a naive list test and leaks through
 * pagination: the `total` counts rows the reader may not see, `skip`/`take`
 * paginate over them, and a page can come back short or empty for a reader who
 * is entitled to plenty. `visibility.ts` says the same thing about
 * `visibleToRoleIds`, and #531 is the issue where it was learned. So the
 * restriction is enforced in the QUERY, and {@link isVisible} is for the
 * single-record paths where the row is already in hand.
 *
 * ## The predicate
 *
 * An entry is visible when it declares no entitlement, or declares one the
 * reader holds — read from `requires_entitlement`, the stored column Postgres
 * derives from the document as `data->>'requires_entitlement'` (#1140). It
 * covers both an absent key and a JSON null, which is what an entry written
 * before M48 looks like.
 *
 * It was the same expression against the document, evaluated per candidate row:
 * one page of `GET /content/product` over 2 006 products spent 22 ms deciding
 * this, against 0.8 ms for the same page without the gate.
 *
 * It is deliberately NOT indexed: a text comparison in a filter is already
 * cheap, and an index on it measured 0.67 ms against 0.75 ms unindexed on the
 * catalogue's 2 006 products — inside the noise, against a write cost on every
 * entry saved. What was expensive was extracting a jsonb value per row, and
 * that is what the column removes.
 *
 * The early-access window and D48.2's grace boundary are deliberately NOT here:
 * both are date comparisons that would need the request's `at` and the reader's
 * expiry inside the SQL, and both narrow further rather than wider. The list
 * paths apply {@link isVisible} to the page they fetched for those two, which
 * is safe precisely because it can only REMOVE rows the query already allowed —
 * never add one.
 */
export function entitlementSql(
  entitlements: ResolvedEntitlements,
  /** The column, qualified where the query joins more than one table. */
  column = Prisma.raw(`"requires_entitlement"`),
): Prisma.Sql {
  const held = [...entitlements.keys];
  if (held.length === 0) {
    return Prisma.sql`(${column} IS NULL)`;
  }
  return Prisma.sql`(${column} IS NULL OR ${column} = ANY(${held}::text[]))`;
}

/**
 * The Prisma `where` form, for the ORM list paths.
 *
 * The same predicate as {@link entitlementSql}, on the same column, so the two
 * dialects cannot mean different things.
 *
 * 🔴 They did (#1140). This read the JSON directly — `path equals DbNull`,
 * which Prisma emits as `(data #> ARRAY['requires_entitlement'])::jsonb IS
 * NULL`. That says "the key is absent" and calls an explicit
 * `"requires_entitlement": null` GATED, while the raw form's `->>` calls the
 * same row PUBLIC. Two answers to "may this reader see this row", decided by
 * which branch of one list read the request happened to take.
 */
export function entitlementWhere(entitlements: ResolvedEntitlements): {
  OR: Prisma.EntryWhereInput[];
} {
  const absent: Prisma.EntryWhereInput = { requiresEntitlement: null };
  const held = [...entitlements.keys].map((key): Prisma.EntryWhereInput => ({
    requiresEntitlement: key,
  }));
  return { OR: [absent, ...held] };
}

/**
 * Whether an early-access window has opened by `at`, over the declaration's
 * JSON value: {@link earlyAccessUntil} and the comparison after it, as SQL.
 *
 * The value is free, and what is no text or no date is no window there, so
 * `pg_input_is_valid` comes first, inside a CASE: a bad value must not fail the
 * whole list. A year or a year and a month are dates to JavaScript and not to
 * Postgres, and a text with no offset is read as UTC. `OFFSET 0` keeps the
 * document's text read once per row, since the CASE names it several times.
 */
function windowOpenedSql(raw: Prisma.Sql, at: Date): Prisma.Sql {
  return Prisma.sql`COALESCE((
    SELECT CASE
      WHEN NOT pg_input_is_valid(w.t, 'timestamptz') THEN TRUE
      WHEN w.t ~ '[Tt ][0-9:.]+ *([Zz]|[+-][0-9]{2}(:?[0-9]{2})?)$'
        THEN w.t::timestamptz <= ${at.toISOString()}::timestamptz
      ELSE w.t::timestamp AT TIME ZONE 'UTC' <= ${at.toISOString()}::timestamptz END
    FROM (
      SELECT CASE
        WHEN r.t ~ '^[0-9]{4}$' THEN r.t || '-01-01'
        WHEN r.t ~ '^[0-9]{4}-[0-9]{2}$' THEN r.t || '-01'
        ELSE r.t END AS t
      FROM (
        SELECT CASE WHEN jsonb_typeof(d.v) = 'string' THEN btrim(d.v #>> '{}') END AS t
        FROM (SELECT ${raw} AS v OFFSET 0) d
      ) r
      WHERE r.t <> ''
      OFFSET 0
    ) w
  ), TRUE)`;
}

/**
 * {@link isVisible}, whole, as SQL over an `entries` row (#336, #265).
 *
 * {@link entitlementSql} asks one of its three questions and leaves the two that
 * need dates to the caller, on the page it fetched. A list that counts cannot
 * do that: the total counts rows the page then drops, and a page comes back
 * short. This asks all three in the query:
 *
 *   1. the entry requires nothing, or an entitlement the reader holds;
 *   2. its early-access window has opened, or the reader holds `content.early_access`;
 *   3. a reader in grace reaches only what was published before their expiry.
 *
 * Each organisation's rows are judged by what the reader holds FROM that
 * organisation, as the entry's own page judges them.
 *
 * The one difference from {@link isVisible} is {@link entitlementSql}'s own: an
 * entry that requires a key the registry does not know is not listed, though its
 * page opens. A list that is too short is noticed; the other way round is not.
 *
 * `alias` is how the query names `entries`.
 */
export function readableEntrySql(
  held: HeldEntitlements,
  alias: string,
  at: Date = new Date(),
): Prisma.Sql {
  const column = (name: string) => Prisma.raw(`"${alias}"."${name}"`);
  const requires = column("requires_entitlement");
  const opened = windowOpenedSql(
    Prisma.sql`(${column("data")} -> ${ENTRY_EARLY_ACCESS_FIELD}::text)`,
    at,
  );

  const forAnybody = Prisma.sql`(${requires} IS NULL AND ${opened})`;
  const ways = [...held].map(([organizationId, entitlements]) => {
    const rules = [
      Prisma.sql`${column("organization_id")} = ${organizationId}`,
      entitlementSql(entitlements, requires),
    ];
    if (!entitlements.keys.has("content.early_access")) rules.push(opened);
    if (entitlements.graceBoundary !== null) {
      const boundary = entitlements.graceBoundary.toISOString();
      rules.push(
        Prisma.sql`(${requires} IS NULL OR ${column("published_at")} <= ${boundary}::timestamptz AT TIME ZONE 'UTC')`,
      );
    }
    return Prisma.sql`(${Prisma.join(rules, " AND ")})`;
  });
  return Prisma.sql`(${Prisma.join([forAnybody, ...ways], " OR ")})`;
}

/**
 * Everything {@link isVisible} reads of a reader, as one string: two readers
 * with the same fingerprint are answered the same by every gate here (#336).
 *
 * For a cache that keeps one answer per audience. The keys alone are not enough:
 * a key bought from one organisation opens nothing of another's, and a reader in
 * grace holds the same keys as a paying member and may see less.
 */
export function entitlementFingerprint(held: HeldEntitlements): string[] {
  return [...held].map(([organizationId, { keys, graceBoundary }]) => {
    const grace = graceBoundary === null ? "" : `~${graceBoundary.getTime()}`;
    return `${organizationId}=${[...keys].sort().join(",")}${grace}`;
  });
}

// --- the non-member experience (T48.2c) -------------------------------------

/**
 * What a non-member gets when a gate refuses them.
 *
 * A gate that returns nothing is a broken page, and what a non-member sees is a
 * PRODUCT decision that should be made per gate rather than improvised. Two
 * modes, and `absent` is the default because it is the safe one: a teaser is an
 * opt-in disclosure, and defaulting to it would turn every gate added later
 * into one nobody chose.
 */
export type GateMode = "absent" | "teaser";

/** The entry-data key choosing the mode for this entry. */
export const ENTRY_GATE_MODE_FIELD = "gate_mode";

/** The field-config key marking ONE field safe to show in a teaser. */
export const FIELD_TEASER_SAFE_CONFIG = "teaserSafe";

/** This entry's mode. Anything unrecognised is `absent` — the safe direction. */
export function gateMode(item: GatedItem): GateMode {
  return readString(item.data, ENTRY_GATE_MODE_FIELD) === "teaser" ? "teaser" : "absent";
}

/**
 * The fields a teaser may show — an ALLOW-LIST, never a redaction (AC1, AC5).
 *
 * The difference is the whole design. A redaction starts from everything and
 * removes what somebody remembered to mark; the field added next year is
 * included by default, and the disclosure is silent. An allow-list starts from
 * nothing, so the field added next year is absent until somebody decides
 * otherwise — and the failure mode is a teaser that is too thin, which somebody
 * notices, rather than one that is too generous, which nobody does.
 */
export function teaserSafeKeys(fields: readonly { key: string; config?: unknown }[]): string[] {
  const safe: string[] = [];
  for (const field of fields) {
    const config = field.config;
    if (typeof config !== "object" || config === null) continue;
    if ((config as Record<string, unknown>)[FIELD_TEASER_SAFE_CONFIG] === true) {
      safe.push(field.key);
    }
  }
  return safe;
}

/**
 * Reduce a resolved payload to its teaser.
 *
 * Builds a NEW object from the allow-list rather than deleting from the full
 * one. Deleting would mean the full payload existed in memory beside the
 * response and one `return` away from being sent — and every future field would
 * be in it until somebody remembered to delete that too.
 */
export function toTeaser(
  fields: Record<string, unknown>,
  safeKeys: readonly string[],
): Record<string, unknown> {
  const teaser: Record<string, unknown> = {};
  for (const key of safeKeys) {
    if (Object.hasOwn(fields, key)) teaser[key] = fields[key];
  }
  return teaser;
}
