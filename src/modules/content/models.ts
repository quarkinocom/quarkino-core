import { NO, global_, purgeable, retained, scoped } from "../../data/models/classify.js";
import { defineModel, type ModelDeclaration } from "../../data/models/define.js";
import { HistoryTargetType } from "../../services/history/constants.js";
import { entriesVisibleAmong } from "../../services/content/history-reach.js";

/**
 * Why a column does not move when two accounts are merged (M81 T81.12), where
 * the reason is the same for many models.
 */
const MERGE_ACTED =
  "names the operator who acted, not whose the row is: who did a thing does not change when their account is absorbed.";

/**
 * The tables the content module owns, each classified in every registry that
 * governs data (M72 T72.7): who owns a row, whether it is about a person, when
 * it may be deleted, and, where those decide so, its export section, its purge
 * job and its change history. `defineModel` refuses a declaration whose parts
 * disagree.
 *
 * The registries read these whether or not the module is enabled: its tables
 * exist either way, and hold what they hold. The comments are each registry's
 * reasoning, moved here with the decision it explains.
 */
export const CONTENT_MODELS: readonly ModelDeclaration[] = Object.freeze([
  defineModel({
    model: "Collection",
    // M52 T52.2 — a curated rail is one tenant's editorial decision; two tenants
    // may both hold the key `homepage-rail` and neither may read the other's.
    scope: scoped(),
    personalData: {
      holds: "none",
      because:
        "a key, a title and an editorial note, authored by an operator (M52 T52.2). Who is IN it is the item's question, and `CollectionItem` answers it.",
    },
    retention: retained(
      "an editorial arrangement an operator made (M52 T52.2). Nothing about it is operational or " +
        "expiring: a rail that has not been touched for a year is a rail somebody still renders. " +
        "A collection is deleted when an editor deletes it, never by a clock.",
    ),
  }),
  defineModel({
    model: "CollectionItem",
    merge: { step: "content.saved" },
    mergeBecause:
      "an entry is in a collection once per account: the absorbed account's moves unless the survivor already keeps that collection.",
    // Its organisation is its collection's. A column of its own would be a second
    // source of truth that can disagree — the `cart_lines` reasoning at the top of
    // `scoped-tables.ts`. The member it POINTS at is checked separately at write time
    // (T52.4 AC 5); that is a different question from which tenant owns the row.
    scope: scoped("Collection"),
    // A collection may hold a USER — a curated "people to follow" rail (M52
    // T52.2). The classification is stated rather than defaulted, because two of
    // the three member columns are not about anybody and the third is.
    personalData: {
      holds: "personal",
      link: { by: "column", via: "userId" },
      export: "full",
      // A curated rail is PUBLISHED: the person can already see themselves in it
      // on the storefront, so the export discloses nothing new. That is what
      // separates it from `LabelAssignment`, which is an internal mark about a
      // customer and is deliberately withheld.
      erase: "delete",
      // The FK is `onDelete: Cascade`, so the row goes with the account whether
      // the erasure walks it or not. Declared anyway: the map must say what
      // HAPPENS, and a disposition left blank because the database covers it is
      // how a later `SetNull` silently changes the answer without changing this
      // file.
      personalColumns: ["userId"],
      note: "the row is a placement, not a profile: a position in one rail. The two other member columns (`entryId`, `termId`) name content and classification, and a row carrying one of those names nobody — which is why this is classified per COLUMN rather than per table.",
    },
    retention: retained("goes with its collection."),
    // M52 T52.4 — the curated rails this person has been PLACED IN by an editor.
    // Its own section rather than folded into `publicProfile`, because it is not
    // something they wrote about themselves: somebody else decided they belong on
    // a "meet the team" rail, at a position, and a person asking what is held
    // about them is entitled to see that it was recorded and where.
    //
    // `export: "full"` rather than withheld for the same reason the disclosure is
    // safe: a curated rail is a PUBLISHED surface, so the placement is already
    // visible to anyone who loads the page. Withholding it from the one person it
    // is about would hide it only from them.
    exportSection: "curatedPlacements",
  }),
  defineModel({
    model: "DownloadGrant",
    scope: scoped("Entry"),
    personalData: {
      holds: "personal",
      link: { by: "email", via: "email" },
      export: "full",
      erase: "delete",
      note: "a captured lead: an address, a name and whatever the gate form asked. No account link at all, which is exactly why the map needs an email route.",
    },
    retention: purgeable(
      "a time-boxed permission to fetch one file. Once the grant has lapsed it authorises nothing, " +
        "and what the customer bought is recorded on the order, not here.",
      { by: "age", days: 30, floorDays: 1 },
    ),
    exportSection: "fileRequests",
    purge: {
      key: "download_grants",
      model: "DownloadGrant",
      column: "createdAt",
      description:
        "Time-boxed permissions to fetch one file. A lapsed grant authorises nothing, and what the " +
        "customer bought is recorded on the order rather than here.",
    },
  }),
  defineModel({
    model: "Entry",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    scope: scoped(),
    personalData: {
      holds: "personal",
      // M45 T45.1d added `duplicatedByUserId`: an operator who only ever COPIED a
      // piece still has a row naming them, and an erasure that followed
      // `authorId` alone would leave it behind.
      link: { by: "column", via: "authorId", and: "duplicatedByUserId" },
      export: "none",
      reason:
        "published editorial content belonging to the instance, not to the person who typed it. The authorship LINK is personal and is detached; the article is not the author's data to take away.",
      erase: "detach",
      columns: ["duplicatedByUserId"],
    },
    retention: retained(),
    history: {
      type: HistoryTargetType.Entry,
      // Who sees this record's history, answered by the module that owns it (F-037).
      visibleAmong: entriesVisibleAmong,
      model: "Entry",
      capability: "content:manage",
      reason:
        "published content. `EntryVersion` snapshots the whole entry for rollback; this answers the different question of which field changed, when, and by whom — a snapshot cannot be filtered.",
      // Instance content rather than anybody's personal data, so the editorial
      // fields record their values — which is the point: "who unpublished this
      // and when" is the question, and `changed` would answer only half of it.
      //
      // `data` is deliberately absent. It is the whole entry as JSON, it is what
      // `EntryVersion` already snapshots for rollback, and capturing it here
      // would make every content save write a second copy of the entry into the
      // table that is already expected to be largest.
      fields: {
        title: "values",
        slug: "values",
        status: "values",
        locale: "values",
        publishedAt: "values",
        scheduledPublishAt: "values",
        scheduledUnpublishAt: "values",
        sortOrder: "values",
        authorId: "values",
        deletedAt: "values",
        // M44 T44.4a — who put this at the top, when, where, and until when.
        // "Why is this still first" is exactly the question a history answers
        // better than anything else, and `changed` would answer half of it.
        pinnedAt: "values",
        pinnedBy: "values",
        pinnedOrder: "values",
        pinnedUntil: "values",
      },
      restorable: false,
      notRestorableBecause:
        "content rollback already exists and is better: `EntryVersion` snapshots the whole entry, " +
        "so a restore that put three columns back would leave the entry in a state no version ever " +
        "had. This does not duplicate it (T37.1d AC5).",
      excluded: {
        searchVector:
          "a derived tsvector. It changes on every save, is unreadable to a human, and describes nothing an operator asked about.",
        urlEncode: "a per-entry token used to address the row in a preview link.",
      },
      identify: (row) => String(row.id),
    },
  }),
  defineModel({
    model: "EntryBlock",
    scope: scoped("Entry"),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "EntryColumn",
    scope: scoped("EntryRow"),
    personalData: {
      holds: "none",
      because:
        "a width and a position in a row (M46). It is the SHAPE of a page, not anything about anybody; the block sitting in it is classified in its own right.",
    },
    retention: retained(
      "the shape of a page. It lives exactly as long as the entry it belongs to.",
    ),
  }),
  defineModel({
    model: "EntryFieldClaim",
    scope: scoped(),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "EntryReference",
    scope: scoped("Entry"),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "EntryRow",
    scope: scoped("Entry"),
    personalData: {
      holds: "none",
      because: "a row of a composed page (M46) — a shape and an ordinal, owned by the entry.",
    },
    retention: retained(
      "the shape of a page. It lives exactly as long as the entry it belongs to.",
    ),
  }),
  defineModel({
    model: "EntrySpec",
    scope: scoped("Entry"),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "EntryTerm",
    scope: scoped("Entry"),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "EntryVersion",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    scope: scoped("Entry"),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "createdById" },
      export: "none",
      reason: "the edit history of instance content — see `Entry`.",
      erase: "detach",
    },
    retention: purgeable(
      "a content snapshot, capped per entry rather than aged out. An editor rolls back to a recent " +
        "version, not to one from two years ago, and an entry edited daily would otherwise carry " +
        "thousands of them.",
      {
        by: "count",
        note: "capped to the newest N per entry by `pruneVersions` on save. Deliberately NOT age-based: an entry nobody has touched for a year must not silently lose its history.",
      },
    ),
  }),
  defineModel({
    model: "EntryVisit",
    merge: "moves",
    // M44 T44.1 — a read of an entry belongs to the organisation that entry does.
    scope: scoped("Entry"),
    /**
     * A recorded read (M44 T44.1a). The classification is the thing that decides
     * whether a deletion request reaches it, so it is worth being precise about
     * WHICH rows it reaches.
     *
     * A signed-in read carries `user_id` and is this person's row, so it goes.
     * An anonymous read carries no identifier at all — its dedupe key is an HMAC
     * under a salt that rotates, and the address it was derived from was never
     * stored — so there is nothing to match a request against and nothing to
     * erase. That is not a gap being papered over: it is the property the
     * anonymous half was built to have, and the reason the raw table is purgeable
     * on a clock as well.
     */
    personalData: {
      holds: "personal",
      link: { by: "column", via: "userId" },
      export: "full",
      erase: "delete",
      note: "reaches the signed-in rows only; an anonymous row holds no identifier that a request could be matched to, by construction. `is_bot` (M55 T55.2a) stores the VERDICT about the software, never the user-agent that produced it — a boolean about a program is not more personal than the row already was, so the classification here is unchanged. 🔴 The M66 T66.1 depth columns ARE more: the row already said THIS PERSON READ THIS, and it now says HOW FAR THEY GOT — a behavioural measurement of an individual rather than a fact about their software. The classification is unchanged because it was already `personal` with `export: full` and `erase: delete`, so the new columns are exported and erased with the row by construction; what changes is that this is now worth saying, and the retention entry is what actually holds the line.",
    },
    retention: purgeable(
      "one recorded read (M44 T44.1a). It is EVIDENCE that a visit happened, and the measurement " +
        "it feeds — `EntryVisitDaily` — is retained separately and is what any report reads. Once " +
        'a day is folded, the raw rows answer only one further question ("has this visitor been ' +
        'here inside the window"), which is meaningless after the salt has rotated past them. ' +
        "🔴 Since M66 T66.1 the row also carries HOW FAR the reader got, and that column lives here " +
        "rather than in a table of its own precisely so it purges on this clock. The daily " +
        "completion rate survives; the per-reader depth does not. A separate depth table would have " +
        "had its own lifetime, and nothing in a diff would have shown that the trade had been " +
        "abandoned.",
      { by: "age", days: 90, settingKey: "visit_retention_days", floorDays: 1 },
    ),
    // M44 T44.1a — reads attributed to this account. Beside the posts and the
    // reactions rather than in `securityActivity`: it is something the person
    // DID on the site, not a record of how they got in.
    exportSection: "contentRead",
    purge: {
      key: "entry_visits",
      model: "EntryVisit",
      column: "visitedAt",
      description:
        "Raw recorded reads (M44 T44.1a), removed once the day they belong to has been folded into " +
        "the retained daily series. What survives is the measurement; what goes is the evidence of " +
        "an individual visit, which nobody can be asked for and which the salt has already made " +
        "unlinkable.",
      settingKey: "visit_retention_days",
    },
  }),
  defineModel({
    model: "EntryVisitDaily",
    scope: scoped("Entry"),
    personalData: {
      holds: "none",
      because:
        "a count per entry per locale per day. It names nobody and cannot be narrowed to one reader.",
    },
    retention: retained(
      "the measurement itself (M44 T44.1b). The raw rows it is folded from are purgeable and this " +
        "is not — that asymmetry IS the design: the evidence a read happened is short-lived, and how " +
        "many reads there were is permanent. A clock deleting these would make last year's content " +
        "report unanswerable while adding nothing to anybody's privacy, since the row names no one.",
    ),
  }),
  defineModel({
    model: "LayoutTemplate",
    // The last clause used to be FALSE on one path, and #976 made it true again
    // rather than qualifying it. `POST /admin/layout-templates/capture` took an
    // `includeData: true` that copied a page's block DATA into this instance-wide
    // row, so an editor ticking "include the content" published their words to
    // every other tenant — and it held when the page was their own, which is why
    // scoping the SOURCE (#966) closed only half of it.
    //
    // The flag is gone. A capture is a shape BY CONSTRUCTION, which is the repair
    // that adds nothing: the alternative was a migration and a `LayoutTemplate`
    // that is global on some rows and not on others.
    //
    // Worth keeping next to the classification, because `scoped-tables.test.ts`
    // checks that a model is classified and that the classification carries prose.
    // It cannot check whether the prose is TRUE. This one was false for two
    // milestones and the registry was green throughout.
    scope: global_(
      "a reusable page SHAPE, like a content type or a field definition rather than like content. " +
        "Scoping it per organisation would mean each one rebuilding the same eight layouts, and the " +
        "template holds no organisation's data — the pages built FROM it are scoped, because entries " +
        "are, and a capture carries structure only (#976).",
    ),
    personalData: {
      holds: "none",
      because:
        "a reusable page shape (M46) — rows, widths and optional default block data the instance authored. It is instance configuration, like a menu or a content type.",
    },
    retention: retained("instance configuration — a reusable page shape, like a content type."),
  }),
  defineModel({
    model: "LayoutTemplateBlock",
    // The whole template tree is instance-wide, and it has to be: a child cannot
    // inherit an organisation from a parent that does not have one, which is
    // exactly what `scoped-tables.test.ts` refuses.
    scope: global_("part of an instance-wide layout template."),
    personalData: NO,
    retention: retained("part of the template it belongs to."),
  }),
  defineModel({
    model: "LayoutTemplateColumn",
    scope: global_("part of an instance-wide layout template."),
    personalData: NO,
    retention: retained("part of the template it belongs to."),
  }),
  defineModel({
    model: "LayoutTemplateRow",
    scope: global_("part of an instance-wide layout template."),
    personalData: NO,
    retention: retained("part of the template it belongs to."),
  }),
  defineModel({
    model: "Menu",
    scope: global_(
      "owner decision (2026-08-24): one navigation for the storefront, whichever organisation's content it leads to.",
    ),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "MenuItem",
    scope: global_("owner decision (2026-08-24): part of the instance's one navigation."),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "SpecValue",
    scope: scoped("Entry"),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "ShortLink",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    // #1006 — a short link belongs to the organisation that made it; its KEY
    // still belongs to the instance. This was `global_()` "for the reason
    // `Redirect` is: two tenants cannot each decide where `/s/spring` goes", and
    // that reason is about the namespace — which `key @unique` keeps
    // instance-wide. It never argued for a table every tenant could edit and
    // delete, which is what the admin surface had. The public resolver and the
    // collision check read across organisations on purpose, and say so in
    // `organization-scope-reads.test.ts`.
    scope: scoped(),
    personalData: {
      holds: "personal",
      // `createdById` names the operator who made the link. Detached rather than
      // deleted for the reason `Redirect` is: somebody printed the code.
      link: { by: "column", via: "createdById" },
      export: "none",
      erase: "detach",
      reason:
        "a short, shareable path and where it points (M47 T47.2a). About the LINK, not about the person who made it — and deleting it would break a code that may be printed on a box.",
    },
    retention: retained(
      "a code that may be printed on packaging (M47 T47.2a). Deleting it by age would break a " +
        "physical thing somebody is still holding; expiry is a FIELD on the row and an operator's " +
        "decision, never a sweep's.",
    ),
  }),
  defineModel({
    model: "ShortLinkClickDay",
    // Through the link it counts, on the `cart_lines` reasoning at the top of
    // `scoped-tables.ts`: a day's clicks cannot belong to anyone but the link's owner.
    scope: scoped("ShortLink"),
    personalData: {
      holds: "none",
      because:
        "how many times a short link was followed on a given DAY (M47 T47.2b) — a link id, a date and a counter. Deliberately not the precedent's `forwarder_logs`, which stores ip/os/browser/user_agent per click: there is no visitor column here and no room for one, because the grain IS the privacy control.",
    },
    retention: retained(
      "the per-day click series (M47 T47.2b). It holds nothing about anybody — a link id, a date " +
        "and a count — so there is no privacy clock on it, and a year-on-year comparison is the " +
        "main thing an operator asks of a campaign.",
    ),
  }),
  defineModel({
    model: "ShortLinkKeyClaim",
    scope: global_(
      "the registry of retired short-link keys ACROSS organisations (#1124), for the reason " +
        "`OrganizationKeyClaim` is: it answers 'has any organisation retired this key', and the " +
        "key namespace it guards is the instance's (#1006). Narrowed to the asking tenant it would " +
        "hand another organisation's printed code to whoever asked. A key and a foreign key only.",
    ),
    personalData: NO,
    retention: retained(
      "the row IS the rule that a retired short-link key is never reusable (#1124). Purging it " +
        "would free the key, and every code already printed with it would land on whoever took " +
        "it next. A row whose organisation is gone keeps its place for the reason " +
        "`OrganizationKeyClaim` does: there is nobody left to take the key back.",
    ),
  }),
  defineModel({
    model: "EntryRelatedEntry",
    // One tenant's sweep over its own entries (M65 T65.5). Its own column rather
    // than `via` the results: the run must stay readable — with its counts and
    // the reason it stopped — after every entry it looked at is gone, because it
    // is the record of an operator asking, not of the content.
    // Through the entry whose page it appears on, for the reason `EntryFieldOrigin`
    // is: a column of its own could disagree with the entry the row is about.
    scope: scoped("Entry"),
    personalData: {
      holds: "none",
      because:
        "two entry ids and a count of how many DISTINCT people saved both (M66 T66.3). It names nobody, and it cannot be narrowed to one reader by construction: a pair is not written at all until at least RELATED_SUPPORT_FLOOR distinct users support it, which is a privacy control in the computation rather than in the presentation. A row with support 1 would be a statement about one identifiable person's list, and no such row can exist \u2014 the database refuses it as well as the query.",
    },
    retention: retained(
      "derived recommendations (M66 T66.3), rebuilt from scratch on every scheduled run. Nothing " +
        "here ages: a pair that stops qualifying disappears at the next recomputation, which is " +
        "faster and more correct than any clock, and a clock deleting rows between runs would " +
        "empty the feature for whatever remained of the day.",
    ),
  }),
  defineModel({
    model: "LinkCheckRun",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    scope: scoped(),
    personalData: {
      holds: "personal",
      // `requestedById` names the operator who triggered the sweep, and nothing
      // else here is about a person: the URLs come from published entry bodies,
      // and no visitor is involved at any point.
      link: { by: "column", via: "requestedById" },
      export: "none",
      reason:
        "the instance's record of one outbound link check (M65 T65.5) — which URLs its own content points at and what answered. About the CONTENT, not the person who pressed the button; the link to them is detached.",
      erase: "detach",
    },
    retention: retained(
      "one operator-triggered link sweep and what it found (M65 T65.5). The value of a check is " +
        'entirely comparative — "this link broke since March" is the only question anybody asks of ' +
        "it — and a clock deleting old runs would erase exactly the history that makes the newest " +
        "one mean something.",
    ),
  }),
  defineModel({
    model: "LinkCheckResult",
    // Through the run, for the reason `TranslationJob` is scoped through its
    // entry: a column of its own could disagree with the run it belongs to.
    scope: scoped("LinkCheckRun"),
    personalData: {
      holds: "none",
      because:
        "a URL from a published entry body, an outcome and a status code (M65 T65.5). 🔒 Nothing a person wrote and nothing that was fetched: the model has no column that could hold either.",
    },
    retention: retained(
      "the per-URL findings of a link sweep (M65 T65.5), deleted with their run and not before. " +
        "🔒 There is no fetched content here to age out: the model holds a URL, an outcome and a " +
        "status code by deliberate omission of anything else.",
    ),
  }),
  defineModel({
    model: "EntryFieldOrigin",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    // Through the entry it describes, for the reason `TranslationJob` is: a
    // column of its own could disagree with the entry the marker is about.
    scope: scoped("Entry"),
    personalData: {
      holds: "none",
      because:
        "which FIELDS of an entry a machine wrote, and against which revision of the source (M45 T45.2d). It names a vendor and a field path, never a person — the person who asked is on the translation job.",
    },
    retention: retained(
      "which fields of a page a machine wrote and no person has since touched (M45 T45.2d). A clock " +
        "deleting these would silently declare a machine-written page reviewed, which is the exact " +
        "thing the marker exists to prevent.",
    ),
  }),
  defineModel({
    model: "ContentFieldDefinition",
    scope: global_("the reusable field vocabulary."),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "ContentType",
    scope: global_(
      "the content MODEL. Entries are scoped; the shape they are entered into is instance-wide, or two organisations could not be listed together.",
    ),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "ContentTypeField",
    scope: global_("part of the content model."),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "SitemapShard",
    scope: global_(
      "the instance's public sitemap (M47 T47.4a), served to a request with no storefront key. " +
        "An organisation's own is `OrganizationSitemapShard`.",
    ),
    personalData: {
      holds: "none",
      because:
        "a rendered shard of the public sitemap (M47 T47.4a) — a document made entirely of URLs that are already public by definition. If a person's name is in it, it is in it because it is in a published page's URL, which is the page's decision and not this table's.",
    },
    retention: purgeable(
      "a rendered sitemap shard (M47 T47.4a). Pure CACHE: every row is reproducible from the " +
        "contributors, so losing one costs a rebuild and nothing else. The window is generous " +
        "because a shard is refreshed by regeneration long before age would reach it — this " +
        "purge only collects shards of a locale or an index that no longer exists.",
      { by: "age", days: 30, floorDays: 1 },
    ),
    purge: {
      key: "sitemap_shards",
      model: "SitemapShard",
      column: "builtAt",
      description:
        "Rendered sitemap shards (M47 T47.4a) — pure cache, every row reproducible from its " +
        "contributors. Regeneration already removes shards of a locale or index that no longer " +
        "exists; this is the backstop the policy's own reason describes, for an instance whose " +
        "sitemap has stopped being regenerated at all.",
    },
  }),
  defineModel({
    model: "OrganizationSitemapShard",
    scope: scoped(),
    personalData: {
      holds: "none",
      because:
        "a rendered shard of one organisation's public sitemap, made entirely of URLs that are " +
        "already public, as `SitemapShard` is.",
    },
    retention: purgeable(
      "a rendered shard of an organisation's sitemap: pure cache, reproducible from the " +
        "contributors, as `SitemapShard` is.",
      { by: "age", days: 30, floorDays: 1 },
    ),
    purge: {
      key: "organization_sitemap_shards",
      model: "OrganizationSitemapShard",
      column: "builtAt",
      description:
        "Rendered shards of the organisations' own sitemaps. Regeneration rebuilds the ones that " +
        "are there; this collects those of a storefront nobody has asked for in a month.",
    },
  }),
  defineModel({
    model: "VisitorSalt",
    scope: global_(
      "the key the instance's own anonymous read counter is derived from (M44 T44.1a). One salt " +
        "for the deployment, because a per-organisation salt would make the same visitor hash to " +
        "different values on two tenants' pages and quietly triple every dedupe window.",
    ),
    personalData: {
      holds: "none",
      because:
        "an instance secret, not a record about anyone. It is the KEY the anonymous dedupe hash is taken under, and it is sealed with the secret box; the addresses it is applied to are never stored.",
    },
    retention: purgeable(
      "a rotated-out salt (M44 T44.1a). It is kept only so an operator can see WHEN rotation " +
        "happened; the hashes it produced are already unlinkable to the current ones, and the raw " +
        "addresses it was applied to were never stored, so an old salt unseals nothing.",
      {
        by: "count",
        // Count and NOT age, and the distinction is load-bearing. A scheduled
        // delete-by-date would remove the ACTIVE salt on any instance whose
        // rotation window is longer than the purge window, silently resetting
        // every dedupe key in the middle of a day.
        note: "capped to the newest `VISITOR_SALT_HISTORY` rows by `pruneOldVisitorSalts` on every rotation.",
      },
    ),
  }),
  defineModel({
    model: "Redirect",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    scope: global_(
      "the instance's URL routing table (M47 T47.1b). A path belongs to the site's address space, " +
        "which no organisation owns a slice of — two tenants cannot each decide where `/offer` goes.",
    ),
    personalData: {
      holds: "personal",
      // `createdById` names the operator who decided where this path goes. The
      // row is the instance's routing table, so it survives the account on the
      // `AuditLog` reasoning — but the LINK does not.
      link: { by: "column", via: "createdById" },
      export: "none",
      erase: "detach",
      reason:
        "where an old path now sends visitors (M47 T47.1b). It is about the SITE, not about the person who set it up; deleting it would break every link the redirect exists to keep working, so the row stays and the link to the operator is detached.",
    },
    retention: retained(
      "the promise that an old link still works (M47 T47.1b). Purging it by age is the exact " +
        "failure the table exists to prevent: the older a redirect is, the more accumulated " +
        "search traffic and the more printed links depend on it.",
    ),
  }),
  defineModel({
    model: "NotFoundPath",
    scope: global_(
      "which URLs of THIS SITE are broken (M47 T47.1a). A 404 is against the instance's address " +
        "space, which no organisation owns a slice of — an operator fixing a dead link is fixing it " +
        "for everybody who follows it.",
    ),
    personalData: {
      holds: "none",
      because:
        "a URL that 404ed, a counter and the referring page (M47 T47.1a). It deliberately holds no address and no user agent — the collector exists to fix broken links, and who walked into one is a different question with a consent answer attached. The referrer is a PAGE, not a person.",
    },
    retention: purgeable(
      'an aggregate of requests for a URL that does not exist (M47 T47.1a). It answers "what is ' +
        'broken now", never "what was agreed" — a dead link nobody has followed for months is ' +
        "noise in the queue an operator is trying to work. The collector's own cap bounds the table " +
        "against a scanner; this bounds it against time, and the two are different failures.",
      { by: "age", days: 90, floorDays: 1 },
    ),
    purge: {
      key: "not_found_paths",
      model: "NotFoundPath",
      column: "lastSeenAt",
      description:
        "Collected broken URLs nobody has followed lately (M47 T47.1a), so the operator queue " +
        "stays a list of what is breaking now rather than an archive of what once did.",
    },
  }),
  defineModel({
    model: "SavedSearch",
    merge: { step: "content.saved" },
    mergeBecause:
      "a saved search is named once per account: the absorbed account's moves unless the survivor has one of that name.",
    // A visitor's own kept question (M66 T66.4), keyed by owner. `SavedView`'s
    // answer for the same reason: the ENTRIES it searches are scoped, by the
    // public read gate, on every run — a person's list of questions is not a
    // tenant's data.
    scope: global_(
      "a storefront search a visitor kept (M66 T66.4), keyed by owner. What it RETURNS is " +
        "scoped and gated at execution, every time; the stored question is not a tenant's row.",
    ),
    personalData: {
      holds: "personal",
      // What somebody is looking for is about THEM. A list of saved searches is a
      // small, legible portrait — what they want, in what price range, how often
      // they came back to check — and unlike a visit row it is deliberate,
      // named, and written by the person themselves.
      link: { by: "column", via: "userId" },
      export: "full",
      note: "the searches a visitor chose to keep (M66 T66.4). Written by them, named by them, and about what they are looking for \u2014 which is why it is exported in full rather than summarised, and deleted with the account rather than detached. A saved search with its owner removed is not anonymised data, it is a question nobody asked.",
      erase: "delete",
    },
    retention: retained(
      "a search the visitor deliberately kept (M66 T66.4). It is a preference, like a saved " +
        "address: a clock deleting it would remove something somebody chose to have, without " +
        "asking, and they would find out by opening an empty list. It is bounded per user and " +
        "deleted with the account.",
    ),
    // M66 T66.4 — the searches this person chose to keep. Its own section rather
    // than folded into `savedArticles`: what somebody SAVED and what somebody is
    // LOOKING FOR are different disclosures, and the second is the more revealing
    // of the two — a standing question about price, category and availability is
    // a portrait of an intention the person may never have acted on.
    exportSection: "savedSearches",
  }),
  defineModel({
    model: "SpecForm",
    scope: global_(
      "a spec TEMPLATE — the model, not the values. `SpecValue` is scoped through its entry.",
    ),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "SpecGroup",
    scope: global_(
      "part of a spec TEMPLATE, which is the model rather than the values. `SpecValue` is scoped through its entry.",
    ),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "SpecKey",
    scope: global_(
      "part of a spec TEMPLATE, which is the model rather than the values. `SpecValue` is scoped through its entry.",
    ),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "Taxonomy",
    scope: global_(
      "a shared classification. The breakdown lists taxonomies as global; entries are scoped, the vocabulary they are filed under is not.",
    ),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "Term",
    scope: global_("a term in a shared taxonomy."),
    personalData: NO,
    retention: retained(),
  }),
  // Machine translation of entries (M45, M61), content's since M76 T76.2 (#1288):
  // the jobs, the bulk runs, the memory they serve from and the glossary they
  // keep. Each classification moved here from the kernel's registries unchanged.
  defineModel({
    model: "TranslationJob",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    // Through the entry it translates, on the `cart_lines` reasoning at the top of
    // `scoped-tables.ts`: a column of its own would be a second source of truth
    // that could disagree with the entry the job is about.
    scope: scoped("Entry"),
    personalData: {
      holds: "personal",
      // `requestedById` names the operator who asked for the run. The row is the
      // instance's record of an automated write, so it survives the account on
      // the `AuditLog` reasoning — but the LINK does not.
      link: { by: "column", via: "requestedById" },
      export: "none",
      reason:
        "the instance's record of a machine translation run and its per-field outcomes (M45 T45.2c). It is about the CONTENT, not about the person who pressed the button; the link to them is detached.",
      erase: "detach",
    },
    retention: retained(
      "the record of a machine translation run and why each field failed (M45 T45.2c). It is the " +
        'answer to "who wrote this sentence, and against which source" — deleting it by a clock ' +
        "would make a machine-written page unattributable exactly when somebody asks.",
    ),
  }),
  defineModel({
    model: "BulkTranslationRun",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    // One tenant's bulk request over its own entries (M61 T61.6). Its own column
    // rather than `via` the children: the run must stay readable — with the
    // estimate the operator confirmed — even after every child job's entry is
    // gone, because it is the record of a spend decision, not of the content.
    scope: scoped(),
    personalData: {
      holds: "personal",
      // The same shape as `TranslationJob`, one level up: `requestedById` names
      // the operator who confirmed the estimate, and that confirmation — what
      // they were told the run would cost — is the row's whole point (T61.6
      // AC 2), so it survives the account with the link detached.
      link: { by: "column", via: "requestedById" },
      export: "none",
      reason:
        "the record of one bulk translation decision (M61 T61.6): the selection's size, the frozen estimate the operator confirmed, and what was skipped. About the SPEND, not the person; the link to them is detached.",
      erase: "detach",
    },
    retention: retained(
      "the estimate an operator confirmed before a bulk spend (M61 T61.6 AC 2). In a system with " +
        "a deliberate absence of a hard spend ceiling, this row is the evidence of what the " +
        "operator was told — deleting it by a clock would erase the confirmation exactly when a " +
        "bill is questioned.",
    ),
  }),
  defineModel({
    model: "TranslationUnit",
    // A tenant's own approved translations (M61 T61.1 AC 7): which words an
    // organisation chose for its content is its language data, and serving one
    // tenant's phrasing to another is a leak even when the words are harmless.
    // Its own column, not `via` an entry: a unit deliberately OUTLIVES the entry
    // whose edit taught it — that is the reuse the memory exists for.
    scope: scoped(),
    personalData: {
      holds: "none",
      because:
        "an approved source→target pair of CONTENT text (M61 T61.1) — a product title, a label — keyed by organisation, locale pair and field kind. It records what words the tenant chose, never who chose them: the approving editor is on the entry version that carried the edit.",
    },
    retention: retained(
      "a tenant's approved translations (M61 T61.1) — the asset the memory serves from, worth more " +
        "the longer it lives. A clock deleting old units would re-buy from the vendor exactly the " +
        "strings the memory exists to stop paying for; a wrong unit is fixed by a new approval " +
        "overwriting it, not by age.",
    ),
  }),
  defineModel({
    model: "GlossaryTerm",
    // A tenant's brand vocabulary (M61 T61.2 AC 6): which words must survive
    // translation, and as what. Sharing a glossary would write one tenant's
    // brand into another's content — the same boundary as `TranslationUnit`,
    // for the same reason.
    scope: scoped(),
    personalData: {
      holds: "none",
      because:
        "a tenant's brand vocabulary (M61 T61.2) — a term that must survive machine translation, and its fixed targets per locale. Product language, never a person's: the operator who wrote it is in the audit log, not on the row.",
    },
    retention: retained(
      "a tenant's brand vocabulary (M61 T61.2). Configuration, like a shipping carrier: a clock " +
        "that deleted glossary rows would quietly let a brand name start being translated again, " +
        "which is exactly the failure the glossary exists to prevent.",
    ),
  }),
]);
