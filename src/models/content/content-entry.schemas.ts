import { expectedVersionSchema, recordVersionSchema } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { labelFilterQueryProperty } from "../labels/label.schemas.js";
import { paginationQueryProperties } from "../common.schemas.js";
import { actorSchema, OPEN_REASON, openResponse } from "../common.schemas.js";
import { COPY_CONCERNS } from "../../services/content/duplicate/scope.js";
import { MAX_COPY_COUNT } from "../../services/content/entry-duplicate.service.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";

/** What the entry versions list can be sorted and bounded by (#544 T544.4). */
export const entryVersionListContract = defineListContract({
  model: "EntryVersion",
  sortable: { createdAt: "createdAt" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const ENTRY_STATUSES = ["DRAFT", "PUBLISHED", "ARCHIVED"] as const;

// Field values are validated semantically by the content engine, so at the
// transport layer `data`/`seo` are just JSON objects.
const jsonObject = { type: "object", additionalProperties: true } as const;
const nullableJsonObject = { type: ["object", "null"], additionalProperties: true } as const;

/** An entry's (or a block's) field values, as the response carries them (#1096). */
export const authoredDataSchema = openResponse(OPEN_REASON.authoredContent);

/**
 * An entry's stored SEO overrides, as the admin reads them (#1096).
 *
 * Declared rather than open: `validateSeo` refuses any key it does not know, so
 * what is stored has a fixed shape — `SeoInput`. It was open by inheritance,
 * beside `data`, which is open for a reason `seo` does not share.
 *
 * Two LEGACY keys are declared as well. `title` and `description` are what blobs
 * written before the validator used, and it still folds them onto `metaTitle`
 * and `metaDescription` when it reads one. This is the read of what is STORED,
 * so dropping them would make an old entry look as though it had no SEO at all.
 */
export const entrySeoComponentSchema = {
  $id: "EntrySeo",
  type: ["object", "null"],
  properties: {
    metaTitle: { type: ["string", "null"] },
    metaDescription: { type: ["string", "null"] },
    ogImage: { type: ["string", "null"], description: "The Open Graph image, as an asset id." },
    ogType: { type: ["string", "null"] },
    canonicalPath: { type: ["string", "null"] },
    noindex: { type: "boolean" },
    keywords: { type: "array", items: { type: "string" } },
    twitterCard: { type: ["string", "null"], enum: ["summary", "summary_large_image", null] },
    title: {
      type: ["string", "null"],
      description: "Legacy — read as `metaTitle` when that is absent. Never written any more.",
    },
    description: {
      type: ["string", "null"],
      description:
        "Legacy — read as `metaDescription` when that is absent. Never written any more.",
    },
  },
} as const;

/**
 * An entry's SEO, by reference to the `EntrySeo` component (#1133).
 *
 * The entry shapes in this file are named components. An admin entry was
 * inlined into 16 operations, each carrying its own copies of the block, the
 * SEO and the machine-field marker, so a generated client had no `Entry`.
 */
export const entrySeoSchema = { $ref: "EntrySeo#" } as const;

export const entryIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;

/**
 * What the admin entry list can be sorted and bounded by (#544 T544.3).
 *
 * The default is COMPOSITE because the list already had one — the repository
 * ordered by `sortOrder, createdAt, id` — and adoption must not reorder a list
 * for a client that has not changed.
 *
 * A `?q` search orders by relevance, which is not a column and therefore not an
 * alias. Combining `q` with an explicit `sort` is refused rather than resolved
 * by silently dropping one of them; that silence is the defect this whole
 * contract exists to remove.
 */
export const entryListContract = defineListContract({
  model: "Entry",
  sortable: {
    sortOrder: "sortOrder",
    createdAt: "createdAt",
    updatedAt: "updatedAt",
    publishedAt: "publishedAt",
    title: "title",
  },
  defaultSort: ["sortOrder", "createdAt"],
  dateRanges: ["createdAt", "publishedAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  // Authorship, and no separate owner: an entry has a writer (#560). The same
  // column the `:own` scope already narrows by, offered as a choice rather
  // than only as a restriction.
  ownership: { createdBy: "authorId" },
  situations: {
    schedule: {
      description:
        "Only entries with a date still to come: `publish` those that will go live by themselves, " +
        "`unpublish` those that will be taken down.",
      values: {
        publish: () => ({ scheduledPublishAt: { not: null } }),
        unpublish: () => ({ scheduledUnpublishAt: { not: null } }),
      },
    },
  },
});

/**
 * What an admin entry list can be narrowed by, declared once (#1012).
 *
 * 🔴 `GET /admin/entries/filters` answered `{"filters":[]}` for every input,
 * because the filter REGISTRY was built for the two public surfaces and this
 * list was never enrolled in it — and an empty array is indistinguishable from
 * "this list supports no filtering", which is not true. These four are what it
 * supports.
 *
 * Split out so the query schema and the discovery document read the SAME
 * declaration. Naming them a second time inside discovery is how the two come
 * to disagree, and a discovery document that disagrees with the endpoint it
 * describes is worse than the empty one it replaced.
 *
 * Pagination and sort are deliberately not here: they order and page a list,
 * they do not narrow it, and a panel renders them with different controls.
 */
export const ADMIN_ENTRY_FILTER_PROPERTIES = {
  contentTypeId: { type: "string", minLength: 1 },
  status: { type: "string", enum: ENTRY_STATUSES },
  /**
   * Templates: `true` for only them, `false` for only real entries, absent
   * for both (M52 T52.8 AC 7).
   *
   * **The default is BOTH, and it is a choice rather than an omission.** The
   * alternative — hiding templates unless asked for — makes them invisible
   * to an operator who does not know the feature exists, and the first thing
   * that happens then is somebody rebuilding one that is already there. A
   * template in the list is marked by its own field; a template the list
   * never mentions is a feature nobody adopts.
   */
  isTemplate: { type: "boolean" },
  /** Entries written in one language (#93). */
  locale: { type: "string", minLength: 2, maxLength: 10 },
  q: {
    type: "string",
    description:
      "Words of an entry, the best match first. Searches every language, each by its own rules; " +
      "with `locale`, that one. Two translations of one entry are two rows.",
  },
  /**
   * The trash (#1103). `only` lists soft-deleted entries and nothing else,
   * `include` lists both; absent, a deleted entry is not listed. A value
   * here needs `content.*.destroy` as well as the list permission — whoever
   * may put an entry back is whoever may take one away — so it is a declared
   * filter with a capability behind it, not a flag anybody may pass (#858 AC5).
   */
  deleted: {
    type: "string",
    enum: ["only", "include"],
    description:
      "`only`: soft-deleted entries only (the trash); `include`: live and deleted together. " +
      "Absent, deleted entries are not listed. Requires `content.*.destroy`.",
  },
} as const;

export const listEntriesQuerySchema = {
  type: "object",
  properties: {
    ...entryListContract.queryProperties,
    label: labelFilterQueryProperty,
    ...ADMIN_ENTRY_FILTER_PROPERTIES,
    ...paginationQueryProperties,
  },
  additionalProperties: false,
} as const;

export const createEntryBodySchema = {
  type: "object",
  required: ["contentTypeId", "title", "slug", "data"],
  additionalProperties: false,
  properties: {
    contentTypeId: { type: "string", minLength: 1 },
    title: { type: "string", minLength: 1 },
    slug: { type: "string", minLength: 1, examples: ["home"] },
    locale: { type: "string", minLength: 2, maxLength: 10 },
    data: jsonObject,
    seo: nullableJsonObject,
    sortOrder: { type: "integer", minimum: 0 },
    translationOf: { type: "string", minLength: 1 },
    /**
     * Mark this entry as a TEMPLATE — a starting point to duplicate from, never
     * content (M52 T52.8).
     *
     * Not M46's `LayoutTemplate`: that captures a page's COMPOSITION, this
     * captures an entry's CONTENT. Converting a PUBLISHED entry is refused
     * rather than silently unpublishing it, because a live URL disappearing is
     * not a side effect anybody should get from a checkbox.
     */
    isTemplate: { type: "boolean" },

    /**
     * Per-entry visibility (M33 T33.3b). Role ids, deduplicated by the schema;
     * an empty array clears the restriction. Absent leaves it untouched.
     */
    visibleToRoleIds: {
      type: "array",
      // Bounded, like every other request input: a role id is a cuid.
      items: { type: "string", minLength: 1, maxLength: 64 },
      uniqueItems: true,
      maxItems: 50,
    },
  },
} as const;

export const updateEntryBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    title: { type: "string", minLength: 1 },
    slug: { type: "string", minLength: 1 },
    data: jsonObject,
    seo: nullableJsonObject,
    sortOrder: { type: "integer", minimum: 0 },
    version: expectedVersionSchema,
    /**
     * Mark this entry as a TEMPLATE — a starting point to duplicate from, never
     * content (M52 T52.8).
     *
     * Not M46's `LayoutTemplate`: that captures a page's COMPOSITION, this
     * captures an entry's CONTENT. Converting a PUBLISHED entry is refused
     * rather than silently unpublishing it, because a live URL disappearing is
     * not a side effect anybody should get from a checkbox.
     */
    isTemplate: { type: "boolean" },

    /**
     * Per-entry visibility (M33 T33.3b). Role ids, deduplicated by the schema;
     * an empty array clears the restriction. Absent leaves it untouched.
     */
    visibleToRoleIds: {
      type: "array",
      // Bounded, like every other request input: a role id is a cuid.
      items: { type: "string", minLength: 1, maxLength: 64 },
      uniqueItems: true,
      maxItems: 50,
    },
  },
} as const;

export const entryBlockComponentSchema = {
  $id: "EntryBlock",
  type: "object",
  properties: {
    id: { type: "string" },
    blockTypeId: { type: "string" },
    sortOrder: { type: "integer" },
    data: authoredDataSchema,
    // M63 T63.3 AC 7 — the ADMIN composition reports state. The public payload
    // does not carry these at all, because it does not carry the block.
    requiresEntitlement: { type: ["string", "null"] },
    visibleFrom: { type: ["string", "null"] },
    visibleUntil: { type: ["string", "null"] },
  },
} as const;

/**
 * A field a machine wrote and no person has since touched (M45 T45.2d), with
 * the source it was translated from: the `MachineWrittenField` component.
 */
export const machineWrittenFieldComponentSchema = {
  $id: "MachineWrittenField",
  type: "object",
  properties: {
    fieldPath: { type: "string" },
    sourceLocale: { type: "string" },
    sourceRevision: { type: "integer" },
    providerKey: { type: "string" },
    stale: { type: "boolean" },
  },
} as const;

/** A REFERENCE field's edge to another entry: the `EntryReference` component. */
export const entryReferenceComponentSchema = {
  $id: "EntryReference",
  type: "object",
  properties: {
    toEntryId: { type: "string" },
    fieldKey: { type: "string" },
    sortOrder: { type: "integer" },
  },
} as const;

/** An entry as the admin reads it: the `Entry` component. */
export const entryComponentSchema = {
  $id: "Entry",
  type: "object",
  properties: {
    id: { type: "string" },
    contentTypeId: { type: "string" },
    title: { type: "string" },
    slug: { type: "string" },
    urlEncode: { type: "string" },
    parentId: {
      type: ["string", "null"],
      description:
        "The entry above it (`PUT /admin/entries/{id}/parent`); null at the top, and in a type " +
        "whose entries do not nest.",
    },
    path: {
      type: ["string", "null"],
      description:
        "Its address on the site, as its canonical and the sitemap state it. On an entry that is " +
        "not published, the one it will have. Null when its type has no pages of its own " +
        "(`isRoutable` false), and on a template.",
    },
    translationGroupId: { type: "string" },
    locale: { type: "string" },
    status: { type: "string", enum: ENTRY_STATUSES },
    data: authoredDataSchema,
    seo: entrySeoSchema,
    sortOrder: { type: "integer" },
    visibleToRoleIds: { type: "array", items: { type: "string" } },
    isTemplate: { type: "boolean" },
    publishedAt: { type: ["string", "null"] },
    scheduledPublishAt: { type: ["string", "null"] },
    scheduledUnpublishAt: { type: ["string", "null"] },
    pinnedAt: {
      type: ["string", "null"],
      format: "date-time",
      description: "When the piece was pinned, in every language of it. Null: it is not pinned.",
    },
    pinnedOrder: { type: ["integer", "null"] },
    pinnedUntil: {
      type: ["string", "null"],
      format: "date-time",
      description: "When the pin ends. Null: it does not, or there is none.",
    },
    // Null on every live entry. Set only on the rows the trash view lists
    // (`?deleted=`), so a panel can say when each one went (#1103).
    deletedAt: { type: ["string", "null"] },
    authorId: { type: ["string", "null"] },
    // Beside the id, never instead of it (#545). This is the ADMIN shape — it
    // carries `visibleToRoleIds` — so the name comes from the account, not from
    // a display name its subject chose.
    author: actorSchema,
    // Provenance (M45 T45.1d). A recorded id, never a link — the origin may be
    // gone, and that is a true answer rather than a dangling one.
    duplicatedFromEntryId: { type: ["string", "null"] },
    duplicatedBy: actorSchema,
    // Which fields still need a person (M45 T45.2d, D45.3). On the entry
    // payload rather than behind a second request, because it is the question
    // an editor asks while looking at the page.
    machineFields: { type: "array", items: { $ref: "MachineWrittenField#" } },
    blocks: { type: "array", items: { $ref: "EntryBlock#" } },
    references: { type: "array", items: { $ref: "EntryReference#" } },
    createdAt: { type: "string" },
    updatedAt: { type: "string" },
    /** Moves with every change of the entry, its layout included (#95). */
    version: recordVersionSchema,
  },
} as const;

const entrySchema = { $ref: "Entry#" } as const;

export const entryResponseSchema = {
  type: "object",
  properties: { entry: entrySchema },
} as const;

/** One name a restore could not take back, and the one the entry came back under. */
const renamedToSchema = {
  type: "object",
  required: ["from", "to"],
  additionalProperties: false,
  properties: { from: { type: "string" }, to: { type: "string" } },
} as const;

/**
 * What a restore brought back, and everything it could not bring back as it
 * was (#1103).
 *
 * Each of the three is a fact an operator has to act on, which is why it is in
 * the answer rather than left for them to notice: a slug that came back as
 * `about-us-2` is a link nobody knows to fix, a page that came back somewhere
 * else in the tree has a different breadcrumb, and a page that left its
 * translation group has no sisters any more.
 */
export const restoreEntryResponseSchema = {
  type: "object",
  required: ["entry", "renamed", "reparented", "translationDetached"],
  additionalProperties: false,
  properties: {
    entry: entrySchema,
    /** Only the names that were taken meanwhile; `{}` when both came back. */
    renamed: {
      type: "object",
      additionalProperties: false,
      properties: { slug: renamedToSchema, urlEncode: renamedToSchema },
    },
    /** Set when its parent was gone, or too deep to hang from: where it was, and where it is. */
    reparented: {
      type: ["object", "null"],
      required: ["from", "to"],
      additionalProperties: false,
      properties: { from: { type: ["string", "null"] }, to: { type: ["string", "null"] } },
    },
    /** True when a sister in its locale had joined its group meanwhile, so it came back alone. */
    translationDetached: { type: "boolean" },
  },
} as const;

export const createTranslationBodySchema = {
  type: "object",
  required: ["locale"],
  additionalProperties: false,
  properties: {
    locale: { type: "string", minLength: 2, maxLength: 10 },
    slug: { type: "string", minLength: 1 },
    mode: { type: "string", enum: ["clone", "blank"] },
  },
} as const;

/**
 * What a duplication carries (M45 T45.1a/T45.1d).
 *
 * Every concern is optional and an absent one takes its default, which is ON.
 * `additionalProperties: false` matters more here than usual: a caller who
 * misspells `attachments` must be refused, not quietly given the default and
 * left thinking they excluded something.
 */
export const duplicateEntryBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    title: { type: "string", minLength: 1, maxLength: 255 },
    // Bounded here where the neighbouring slug fields are not (#544's ratchet):
    // a new input arrives with its bound rather than joining the debt.
    slug: { type: "string", minLength: 1, maxLength: 255 },
    // `MAX_COPY_COUNT`, not `20`. The service guards the same bound, and only
    // THIS copy is reachable from HTTP — AJV refuses 0 and 21 with a 400 before
    // the service's `ValidationError` can run. So the two were a bound and its
    // shadow: raising the service's was a silent no-op and lowering it produced
    // a refusal no caller could reach (#992).
    count: { type: "integer", minimum: 1, maximum: MAX_COPY_COUNT },
    scope: {
      type: "object",
      additionalProperties: false,
      properties: Object.fromEntries(
        COPY_CONCERNS.map((concern) => [concern, { type: "boolean" }]),
      ),
    },
  },
} as const;

export const duplicateEntryResponseSchema = {
  type: "object",
  properties: {
    entries: { type: "array", items: entrySchema },
    // The children rule travels in the RESPONSE because "did it take the
    // sub-pages?" is the question asked immediately afterwards, and answering
    // it in a document is answering it in the wrong place.
    children: {
      type: "object",
      properties: {
        rule: { type: "string", enum: ["carried", "excluded"] },
        copied: { type: "integer" },
        depth: { type: "integer" },
      },
    },
    scope: {
      type: "object",
      properties: Object.fromEntries(
        COPY_CONCERNS.map((concern) => [concern, { type: "boolean" }]),
      ),
    },
  },
} as const;

/**
 * Asking for a machine translation (M45 T45.2c).
 *
 * There is no prompt here and never will be. The caller names entry, locales
 * and (optionally) which fields — nothing that puts words in front of a model.
 */
export const requestTranslationBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    targetLocales: {
      type: "array",
      maxItems: 50,
      items: { type: "string", minLength: 2, maxLength: 10 },
    },
    force: {
      type: "boolean",
      description:
        "Overwrite a locale that already has a sister. Without it, such a locale is skipped. " +
        "It has NO effect on `staleOnly`, which needs an existing sister by definition and can " +
        "only rewrite machine-written fields nobody has edited.",
    },
    only: {
      type: "array",
      maxItems: 500,
      items: { type: "string", maxLength: 255 },
      description: "Limit the run to these field paths. Ignored when `staleOnly` is set.",
    },
    /** Re-translate only what has gone stale (T45.2e) — resolved to `only`. */
    staleOnly: {
      type: "boolean",
      description:
        "Re-translate only the fields a machine wrote and that the source has moved past, in the " +
        "locales that actually have one. Independent of `force` (#993): a sister is what this " +
        "needs, not what it must be allowed past. Refused when nothing is translated yet, and " +
        "separately when nothing has gone stale — two different answers.",
    },
  },
} as const;

export const translationJobResponseSchema = {
  type: "object",
  properties: {
    job: {
      type: "object",
      properties: {
        id: { type: "string" },
        entryId: { type: "string" },
        sourceLocale: { type: "string" },
        targetLocales: { type: "array", items: { type: "string" } },
        status: { type: "string" },
        force: { type: "boolean" },
        onlyFields: { type: "array", items: { type: "string" } },
        results: {
          type: "array",
          items: {
            type: "object",
            properties: {
              locale: { type: "string" },
              path: { type: "string" },
              ok: { type: "boolean" },
              errorClass: { type: ["string", "null"] },
            },
          },
        },
        usageUnits: { type: "integer" },
        createdAt: { type: "string" },
        finishedAt: { type: ["string", "null"] },
      },
    },
  },
} as const;

/**
 * Coverage in THREE states (M45 T45.2e).
 *
 * `covered`, `stale` and `missing`. Two states would count a sister whose
 * source has moved on as done — a green number that says a page is finished
 * when it is not, which is worse than no coverage at all.
 */
export const entryCoverageResponseSchema = {
  type: "object",
  properties: {
    entryId: { type: "string" },
    groupId: { type: "string" },
    sourceLocale: { type: "string" },
    sourceRevision: { type: "integer" },
    covered: { type: "integer" },
    stale: { type: "integer" },
    missing: { type: "integer" },
    locales: {
      type: "array",
      items: {
        type: "object",
        properties: {
          locale: { type: "string" },
          state: { type: "string", enum: ["covered", "stale", "missing"] },
          entryId: { type: ["string", "null"] },
          humanAuthored: { type: "boolean" },
          reviewNeeded: { type: "boolean" },
          machineFields: {
            type: "array",
            items: {
              type: "object",
              properties: {
                fieldPath: { type: "string" },
                sourceLocale: { type: "string" },
                sourceRevision: { type: "integer" },
                providerKey: { type: "string" },
                stale: { type: "boolean" },
              },
            },
          },
          staleFields: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
} as const;

export const linkTranslationBodySchema = {
  type: "object",
  required: ["targetEntryId"],
  additionalProperties: false,
  properties: { targetEntryId: { type: "string", minLength: 1 } },
} as const;

export const translationGroupResponseSchema = {
  type: "object",
  properties: {
    groupId: { type: "string" },
    entries: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          locale: { type: "string" },
          slug: { type: "string" },
          urlEncode: { type: "string" },
          status: { type: "string" },
          title: { type: "string" },
          updatedAt: { type: "string" },
        },
      },
    },
    missingLocales: { type: "array", items: { type: "string" } },
  },
} as const;

// 422 envelope that keeps the per-field error map (the shared ErrorResponse
// component omits `fields`, and response serialization would strip it).
export const entryListResponseSchema = {
  type: "object",
  properties: {
    entries: { type: "array", items: entrySchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

/**
 * The result of a pin or an unpin (M44 T44.4a).
 *
 * `affected` is on the wire deliberately: the pin applies to every locale of
 * the piece, and an operator who pinned an article in English should be able to
 * see from the response that three rows moved rather than one.
 */
export const pinResultSchema = {
  type: "object",
  required: ["affected", "pinnedAt", "pinnedOrder", "pinnedUntil"],
  additionalProperties: false,
  properties: {
    affected: { type: "integer" },
    pinnedAt: { type: ["string", "null"], format: "date-time" },
    pinnedOrder: { type: ["integer", "null"] },
    pinnedUntil: { type: ["string", "null"], format: "date-time" },
  },
} as const;
