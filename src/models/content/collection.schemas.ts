import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { priceSchema } from "./content-public.schemas.js";
import { assetSchema } from "../media/media.schemas.js";

/** JSON schemas for the curated-collection API (M52 T52.3, T52.4, T52.5). */

const keySchema = {
  type: "string",
  minLength: 1,
  maxLength: 64,
  pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$",
  description:
    "The stable handle a surface renders by, e.g. `homepage-rail`. Unique per organisation, " +
    "not globally: two tenants may both hold the same key.",
} as const;

export const createCollectionBodySchema = {
  type: "object",
  required: ["key", "title"],
  additionalProperties: false,
  properties: {
    key: keySchema,
    title: { type: "string", minLength: 1, maxLength: 200 },
    purpose: { type: ["string", "null"], maxLength: 1000 },
  },
} as const;

/**
 * `key` is deliberately absent.
 *
 * It is the handle a rendered surface addresses the collection by, so changing
 * it breaks whatever renders it — silently, because nothing on the server knows
 * which surfaces those are. Renaming is `title`; a new handle is a new
 * collection.
 */
export const updateCollectionBodySchema = {
  type: "object",
  minProperties: 1,
  additionalProperties: false,
  properties: {
    title: { type: "string", minLength: 1, maxLength: 200 },
    purpose: { type: ["string", "null"], maxLength: 1000 },
  },
} as const;

export const collectionIdParamsSchema = {
  type: "object",
  required: ["id"],
  additionalProperties: false,
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

/** The member types a collection can hold — one per row, per the check constraint. */
export const COLLECTION_MEMBER_TYPES = ["entry", "term", "user"] as const;
export type CollectionMemberType = (typeof COLLECTION_MEMBER_TYPES)[number];

export const collectionItemSchema = {
  type: "object",
  required: ["id", "position", "memberType", "memberId", "name", "visible"],
  properties: {
    id: { type: "string" },
    position: { type: "integer" },
    memberType: { type: "string", enum: [...COLLECTION_MEMBER_TYPES] },
    memberId: { type: "string" },
    name: {
      type: ["string", "null"],
      description:
        "An entry's title, a term's name in the request's language, a person's name. Null when " +
        "the member is gone or is not the caller's to read: an entry kept for other roles or of " +
        "another organisation, and a person without `users.view`.",
    },
    /**
     * Would a visitor see this member? (T52.6 AC 9.)
     *
     * Required rather than optional, and present on every admin path that
     * returns an item. An optional flag is one a panel cannot render without
     * checking, so it goes unrendered — and a rail full of unpublished entries
     * then looks exactly like a rail that works.
     */
    visible: { type: "boolean" },
    createdAt: { type: "string", format: "date-time" },
  },
} as const;

/**
 * The collection itself carries a COUNT of its members, never the members.
 *
 * A rail may hold a thousand things (#553 AC 11), and an array with no bound is
 * the defect #730 describes for taxonomy trees: it does not degrade gradually,
 * it is fine until the day the response and whatever caches it are both the
 * problem. The members are their own paginated read
 * (`GET /admin/collections/:id/items`), through the baseline contract with a
 * tiebreaker — which is also what the pagination guard in
 * `test/endpoint/_meta/list-pagination-contract.test.ts` is there to insist on.
 */
export const collectionSchema = {
  type: "object",
  required: ["id", "key", "title", "itemCount", "version"],
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    title: { type: "string" },
    purpose: { type: ["string", "null"] },
    itemCount: { type: "integer" },
    /**
     * The value a reorder must send back to claim the arrangement (D52.3). It
     * is `updatedAt` under another name, exposed as an opaque token so a client
     * does not start deriving meaning from it.
     */
    version: { type: "string", format: "date-time" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const;

export const collectionResponseSchema = {
  type: "object",
  required: ["collection"],
  properties: { collection: collectionSchema },
} as const;

/**
 * What the collection list can be sorted and bounded by.
 *
 * The title an operator scans for, the key a developer scripts against, and the
 * dates — with `id` as the tiebreaker, so two collections created in the same
 * millisecond cannot swap places between page 1 and page 2.
 */
export const collectionListContract = defineListContract({
  model: "Collection",
  sortable: { title: "title", key: "key", createdAt: "createdAt", updatedAt: "updatedAt" },
  defaultSort: ["title"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["key", "title"],
});

export const collectionListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...collectionListContract.queryProperties,
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
} as const;

export const collectionListResponseSchema = {
  type: "object",
  required: ["collections", "total", "page", "pageSize"],
  properties: {
    collections: { type: "array", items: collectionSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

// --- membership (M52 T52.4) -------------------------------------------------

export const collectionItemIdParamsSchema = {
  type: "object",
  required: ["id", "itemId"],
  additionalProperties: false,
  properties: {
    id: { type: "string", minLength: 1, maxLength: 64 },
    itemId: { type: "string", minLength: 1, maxLength: 64 },
  },
} as const;

/**
 * One member, named by TYPE and id.
 *
 * The type is explicit rather than inferred from which id field was sent: three
 * optional id fields would let a caller send two, and the request would then
 * have to be refused for a shape the check constraint already forbids one layer
 * down. One `memberType` cannot be ambiguous.
 */
export const addCollectionMemberBodySchema = {
  type: "object",
  required: ["memberType", "memberId"],
  additionalProperties: false,
  properties: {
    memberType: { type: "string", enum: [...COLLECTION_MEMBER_TYPES] },
    memberId: { type: "string", minLength: 1, maxLength: 64 },
  },
} as const;

export const collectionItemResponseSchema = {
  type: "object",
  required: ["item"],
  properties: { item: collectionItemSchema },
} as const;

export const collectionItemListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
} as const;

/**
 * The members, paginated.
 *
 * No `sort`: `position` IS the order, it is unique within a collection, and a
 * curated rail sorted by anything else is not the thing the editor arranged.
 * That also makes it the one ordered list in this codebase needing no
 * tiebreaker — the order is already total.
 */
export const collectionItemListResponseSchema = {
  type: "object",
  required: ["items", "total", "page", "pageSize"],
  properties: {
    items: { type: "array", items: collectionItemSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

// --- reorder (M52 T52.5) ----------------------------------------------------

/**
 * The whole arrangement, in one request (#553 AC 4).
 *
 * `itemIds` is TOTAL: it names every member of the collection exactly once, and
 * an arrangement that omits one is refused rather than applied to the rest
 * (D52.4). Partial reordering by position deltas is the failing design — it is
 * N requests, and a dropped one leaves an order nobody arranged.
 *
 * `version` is what the collection was read with. A stale one is a 409, so two
 * editors dragging at the same time produce one winner rather than a blend
 * (D52.3).
 */
export const reorderCollectionBodySchema = {
  type: "object",
  required: ["version", "itemIds"],
  additionalProperties: false,
  properties: {
    version: { type: "string", format: "date-time" },
    itemIds: {
      type: "array",
      // The same cap the members list pages by. A rail beyond this is not a
      // curated rail; it is a query wearing one (IDEA-52.2).
      maxItems: 5000,
      items: { type: "string", minLength: 1, maxLength: 64 },
    },
  },
} as const;

// --- the public read (M52 T52.6) --------------------------------------------

export const collectionKeyParamsSchema = {
  type: "object",
  required: ["key"],
  additionalProperties: false,
  properties: { key: keySchema },
} as const;

export const publicCollectionQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
    /**
     * Which locale to render entry members in (M52 T52.7).
     *
     * Declared here as well as negotiated from `Accept-Language`, because
     * #530's strict querystring refuses every undeclared key — an
     * explicit `?locale=` is the cache-friendly form the storefront uses, and
     * without this line it would be a 400 rather than a preference.
     */
    locale: { type: "string", minLength: 2, maxLength: 10 },
  },
} as const;

/**
 * One member, as a visitor sees it.
 *
 * Three optional projections rather than one polymorphic object: a term has a
 * taxonomy and an entry has a slug, and collapsing them into shared field names
 * would mean a client reading `title` cannot tell which thing it named.
 *
 * There is no `id` for the item itself, no stored `position`, and no
 * `createdAt`. `collection-read.service.ts` documents why each is absent; the
 * short version is that every one of them answers "what was removed from this
 * rail before you saw it".
 */
export const publicCollectionItemSchema = {
  type: "object",
  required: ["ordinal", "memberType"],
  properties: {
    /** 1-based place in the VISIBLE order, contiguous across pages. */
    ordinal: { type: "integer" },
    memberType: { type: "string", enum: [...COLLECTION_MEMBER_TYPES] },
    entry: {
      type: "object",
      required: ["id", "title", "slug", "locale", "typeKey", "path", "image"],
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        slug: { type: "string" },
        locale: { type: "string" },
        /** The content type's key: enough to link or to fetch the entry. */
        typeKey: { type: "string" },
        /** The entry's address on the site, as its canonical and the sitemap state it. */
        path: { type: "string" },
        /** The picture its card shows (`featured_image`), else its social image, else null. */
        image: { oneOf: [{ type: "null" }, assetSchema] },
        // On a product alone, as its card in the catalogue says them for this
        // reader; absent on an entry of any other type.
        price: priceSchema,
        priceFrom: priceSchema,
        pricesVary: { type: "boolean" },
        availability: {
          type: ["string", "null"],
          description:
            "With `price`, `priceFrom` and `pricesVary`: on a product alone, as its card in " +
            "`GET /catalog/products` says them, in the shop's currency and for this reader.",
        },
      },
    },
    term: {
      type: "object",
      required: ["id", "name", "slug", "taxonomyKey"],
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        slug: { type: "string" },
        taxonomyKey: { type: "string" },
      },
    },
    /** The shared public representation of a person — never a wider one. */
    user: {
      type: "object",
      required: ["id", "displayName", "deleted"],
      properties: {
        id: { type: "string" },
        displayName: { type: "string" },
        avatarUrl: { type: ["string", "null"] },
        deleted: { type: "boolean" },
      },
    },
  },
} as const;

export const publicCollectionResponseSchema = {
  type: "object",
  required: ["collection", "items", "total", "page", "pageSize"],
  properties: {
    collection: {
      type: "object",
      required: ["key", "title"],
      properties: {
        key: { type: "string" },
        title: { type: "string" },
      },
    },
    items: { type: "array", items: publicCollectionItemSchema },
    /**
     * 🔒 Over the VISIBLE set, never over the collection.
     *
     * A total that counts members the reader may not see is a leak with a
     * number on it — the filter's whole purpose is to refuse the question "how
     * many things are in here that you cannot see", and this field would answer
     * it in one integer (T52.6 AC 2).
     */
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;
