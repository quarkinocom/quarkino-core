/** JSON schemas for the admin menu CRUD (T12.2–T12.4) + the public read (T12.6). */
import { pictureProperties } from "../media/media.schemas.js";
import { defaultAscendingListContract } from "../../utils/list-query.js";
import {
  openResponse,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";

const SLUG_PATTERN = "^[a-z0-9]+(?:-[a-z0-9]+)*$";
const LAYOUTS = ["STANDARD", "MEGA", "MULTI_COLUMN"] as const;
const LINK_TYPES = ["INTERNAL", "EXTERNAL", "NONE"] as const;

export const idParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string" } },
  additionalProperties: false,
} as const;

export const menuListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...defaultAscendingListContract.queryProperties,
    ...paginationQueryProperties,
    isActive: {
      type: "boolean",
      description: "`true`: only the menus that are on. `false`: only the ones that are off.",
    },
  },
} as const;

export const menuItemParamsSchema = {
  type: "object",
  required: ["id", "itemId"],
  properties: { id: { type: "string" }, itemId: { type: "string" } },
  additionalProperties: false,
} as const;

// --- response shapes -------------------------------------------------------

const menuSummarySchema = {
  type: "object",
  required: ["id", "slug", "name", "layout", "isActive"],
  properties: {
    id: { type: "string" },
    slug: { type: "string" },
    name: { type: "string" },
    location: { type: ["string", "null"] },
    layout: { type: "string", enum: LAYOUTS },
    locale: { type: ["string", "null"] },
    isActive: { type: "boolean" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const;

/**
 * An item's presentation options (#1096) — open, and the reason is the theme's.
 */
const menuItemConfigSchema = openResponse(
  "a menu item's presentation options (mega-menu columns, badges, highlights) belong to the " +
    "storefront theme that renders them",
);

/**
 * A menu item and, recursively, its children — a shared component (#1096).
 *
 * 🔴 The tree was typed at its first level only, and every nested `children`
 * was `{ type: "object", additionalProperties: true }`, on the stated ground
 * that "the service already returns correctly-shaped nodes". That is the
 * sentence #922 was filed about: a schema that trusts the mapper is not a
 * schema, and three levels (`MAX_MENU_DEPTH`) meant two thirds of a mega menu
 * was filtered by nothing. The recursion is a `$ref` to the component itself,
 * registered as content's shared schema, for the reason
 * `src/models/shared.schemas.ts` gives.
 */
export const menuItemNodeSchema = {
  $id: "MenuItemNode",
  type: "object",
  required: ["id", "label", "linkType", "isActive", "sortOrder", "children"],
  properties: {
    id: { type: "string" },
    label: { type: "string" },
    linkType: { type: "string", enum: LINK_TYPES },
    href: { type: ["string", "null"] },
    /**
     * False when the stored href would be refused by today's write (#939) — so
     * the panel can mark the item instead of the operator learning it from a
     * visitor. The public read serves `href: null` for these.
     */
    hrefNavigable: { type: "boolean" },
    target: { type: ["string", "null"] },
    rel: { type: ["string", "null"] },
    iconSlug: { type: ["string", "null"] },
    iconAssetId: { type: ["string", "null"] },
    config: menuItemConfigSchema,
    isActive: { type: "boolean" },
    sortOrder: { type: "integer" },
    children: { type: "array", items: { $ref: "MenuItemNode#" } },
  },
} as const;

const menuItemNodeRef = { $ref: "MenuItemNode#" } as const;

const menuDetailSchema = {
  type: "object",
  required: ["id", "slug", "name", "layout", "isActive", "items"],
  properties: {
    ...menuSummarySchema.properties,
    items: { type: "array", items: menuItemNodeRef },
  },
} as const;

export const menuListResponseSchema = {
  type: "object",
  required: ["menus", "total", "page", "pageSize"],
  properties: { menus: { type: "array", items: menuSummarySchema }, ...paginationMetaProperties },
} as const;

export const menuResponseSchema = {
  type: "object",
  properties: { menu: menuSummarySchema },
} as const;

export const menuDetailResponseSchema = {
  type: "object",
  properties: { menu: menuDetailSchema },
} as const;

export const menuItemResponseSchema = {
  type: "object",
  properties: { item: menuItemNodeRef },
} as const;

// --- menu bodies -----------------------------------------------------------

export const createMenuBodySchema = {
  type: "object",
  required: ["slug", "name"],
  properties: {
    slug: { type: "string", pattern: SLUG_PATTERN, minLength: 1, maxLength: 120 },
    name: { type: "string", minLength: 1, maxLength: 160 },
    location: { type: ["string", "null"], maxLength: 60 },
    layout: { type: "string", enum: LAYOUTS, default: "STANDARD" },
    locale: { type: ["string", "null"], maxLength: 10 },
    isActive: { type: "boolean", default: true },
  },
  additionalProperties: false,
} as const;

// slug is immutable after creation (the frontend fetches by it).
export const updateMenuBodySchema = {
  type: "object",
  minProperties: 1,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 160 },
    location: { type: ["string", "null"], maxLength: 60 },
    layout: { type: "string", enum: LAYOUTS },
    locale: { type: ["string", "null"], maxLength: 10 },
    isActive: { type: "boolean" },
  },
  additionalProperties: false,
} as const;

// --- item bodies -----------------------------------------------------------

const itemConfigSchema = { type: "object", additionalProperties: true } as const;

export const createMenuItemBodySchema = {
  type: "object",
  required: ["label"],
  properties: {
    parentId: { type: ["string", "null"] },
    label: { type: "string", minLength: 1, maxLength: 160 },
    linkType: { type: "string", enum: LINK_TYPES, default: "INTERNAL" },
    href: { type: ["string", "null"], maxLength: 2048 },
    target: { type: ["string", "null"], maxLength: 20 },
    rel: { type: ["string", "null"], maxLength: 120 },
    iconSlug: { type: ["string", "null"], maxLength: 120 },
    iconAssetId: { type: ["string", "null"] },
    config: itemConfigSchema,
    isActive: { type: "boolean", default: true },
  },
  additionalProperties: false,
} as const;

export const updateMenuItemBodySchema = {
  type: "object",
  minProperties: 1,
  properties: {
    parentId: { type: ["string", "null"] },
    label: { type: "string", minLength: 1, maxLength: 160 },
    linkType: { type: "string", enum: LINK_TYPES },
    href: { type: ["string", "null"], maxLength: 2048 },
    target: { type: ["string", "null"], maxLength: 20 },
    rel: { type: ["string", "null"], maxLength: 120 },
    iconSlug: { type: ["string", "null"], maxLength: 120 },
    iconAssetId: { type: ["string", "null"] },
    config: itemConfigSchema,
    isActive: { type: "boolean" },
  },
  additionalProperties: false,
} as const;

export const reorderItemsBodySchema = {
  type: "object",
  required: ["orderedItemIds"],
  properties: {
    parentId: { type: ["string", "null"] },
    orderedItemIds: {
      type: "array",
      minItems: 1,
      maxItems: 500,
      items: { type: "string", minLength: 1, maxLength: 64 },
    },
  },
  additionalProperties: false,
} as const;

// --- public read -----------------------------------------------------------

export const slugParamsSchema = {
  type: "object",
  required: ["slug"],
  properties: { slug: { type: "string" } },
  additionalProperties: false,
} as const;

/**
 * The character bound on the slug list (#938).
 *
 * Ten slugs of 120 characters, which is the `maxLength` a menu slug is created
 * under, plus their separators. Belt and braces with `MAX_MENU_SLUGS`, and
 * deliberately so: this one bounds how many BYTES the parser handles before any
 * code of ours runs, and the count bounds how much WORK the handler does. A
 * megabyte of commas passes a count check having already been parsed, and ten
 * one-character slugs pass a length check having done ten lookups. Neither is
 * the other's substitute.
 */
const MAX_MENU_SLUGS_CHARS = 10 * (120 + 1);

export const menusQuerySchema = {
  type: "object",
  properties: {
    slugs: {
      type: "string",
      maxLength: MAX_MENU_SLUGS_CHARS,
      description:
        'Comma-separated menu slugs, at most 10 distinct ones (e.g. "header,footer"). ' +
        "Omitted or empty answers `{}` rather than every menu — a storefront asks for what it " +
        "renders, and a list of everything is not a thing this endpoint offers.",
    },
  },
  additionalProperties: false,
} as const;

const publicIconSchema = {
  type: ["object", "null"],
  properties: { slug: { type: "string" }, url: { type: "string" }, ...pictureProperties },
} as const;

/**
 * The PUBLIC item tree — the same recursion, as a component of its own (#1096).
 *
 * This is the unauthenticated read that drops a `javascript:` href (#939), and
 * the admin node carries fields — `isActive`, `iconAssetId`, `hrefNavigable` —
 * that this one does not. A nested level that was open would have passed
 * any of them the moment a mapper spread the admin node into a child.
 */
export const publicMenuItemSchema = {
  $id: "PublicMenuItem",
  type: "object",
  required: ["label", "linkType", "children"],
  properties: {
    label: { type: "string" },
    linkType: { type: "string", enum: LINK_TYPES },
    href: { type: ["string", "null"] },
    target: { type: ["string", "null"] },
    rel: { type: ["string", "null"] },
    icon: publicIconSchema,
    config: menuItemConfigSchema,
    children: { type: "array", items: { $ref: "PublicMenuItem#" } },
  },
} as const;

export const publicMenuSchema = {
  type: "object",
  required: ["slug", "name", "layout", "items"],
  properties: {
    slug: { type: "string" },
    name: { type: "string" },
    location: { type: ["string", "null"] },
    layout: { type: "string", enum: LAYOUTS },
    locale: { type: ["string", "null"] },
    items: { type: "array", items: { $ref: "PublicMenuItem#" } },
  },
} as const;

/** Multi-slug: a keyed object { header: {...}, footer: {...} } (misses omitted). */
export const publicMenusResponseSchema = {
  type: "object",
  additionalProperties: publicMenuSchema,
} as const;
