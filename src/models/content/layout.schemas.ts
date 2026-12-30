import { ROW_SHAPE_KEYS } from "../../services/content/layout/row-shapes.js";
import {
  breadcrumbNodeSchema,
  publicBlockSchema,
  publicEntrySchema,
  reverseListSchema,
  specSheetSchema,
} from "./content-public.schemas.js";
import { namedSchema } from "../named-schema.js";

/**
 * The row/column editing contract (M46 T46.1a).
 *
 * A row is created and reshaped by NAMING a shape, never by supplying widths.
 * That is the grid's guarantee expressed in the schema itself: `shape` is an
 * enum built from the allow-list, so a shape outside it is refused by the
 * router before any handler runs, and adding a shape to the list adds it to the
 * contract with no second edit.
 *
 * `additionalProperties: false` throughout. Presentational keys are refused by
 * `layout-guards.ts` with a message that names them, and this is the outer
 * layer that stops anything else arriving at all.
 */

const shapeSchema = { type: "string", enum: [...ROW_SHAPE_KEYS] } as const;

export const rowBodySchema = {
  type: "object",
  required: ["shape"],
  additionalProperties: false,
  properties: {
    shape: shapeSchema,
    /**
     * The container block to nest this row inside (M46 T46.1b). Absent means a
     * top-level row of the entry. Only a block whose TYPE is declared a
     * container accepts one, and only to a depth of one.
     */
    parentBlockId: { type: "string", minLength: 1, maxLength: 64 },
  },
} as const;

/**
 * A reshape names only the new shape.
 *
 * Deliberately NOT `rowBodySchema`: re-parenting a row is moving it, which is
 * T46.1d's operation with T46.1d's validation, and letting a reshape do it
 * quietly would be a second way to move a row that skips those checks.
 */
export const reshapeRowBodySchema = {
  type: "object",
  required: ["shape"],
  additionalProperties: false,
  properties: { shape: shapeSchema },
} as const;

export const rowParamsSchema = {
  type: "object",
  required: ["id", "rowId"],
  additionalProperties: false,
  properties: {
    id: { type: "string", minLength: 1 },
    rowId: { type: "string", minLength: 1 },
  },
} as const;

export const rowDeleteQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    force: {
      type: "boolean",
      default: false,
      description: "Confirms removing a row that still holds blocks: they go with it.",
    },
  },
} as const;

const layoutColumnSchema = {
  type: "object",
  required: ["id", "width", "sortOrder", "blockIds"],
  properties: {
    id: { type: "string" },
    width: { type: "integer" },
    sortOrder: { type: "integer" },
    blockIds: { type: "array", items: { type: "string" } },
  },
} as const;

export const layoutRowSchema = namedSchema("LayoutRow", {
  type: "object",
  required: ["id", "shape", "sortOrder", "depth", "parentBlockId", "columns"],
  properties: {
    id: { type: "string" },
    shape: shapeSchema,
    sortOrder: { type: "integer" },
    depth: { type: "integer" },
    parentBlockId: { type: ["string", "null"] },
    columns: { type: "array", items: layoutColumnSchema },
  },
} as const);

export const layoutRowResponseSchema = {
  type: "object",
  required: ["row"],
  properties: { row: layoutRowSchema },
} as const;

export const layoutRowsResponseSchema = {
  type: "object",
  required: ["rows", "version"],
  properties: {
    rows: { type: "array", items: layoutRowSchema },
    /**
     * The entry's `updatedAt`, which is the composition's version. A
     * rearrangement presents it back and is refused if somebody else moved
     * first — see `reorderRowsBodySchema`.
     */
    version: { type: "string" },
  },
} as const;

/** The version an editor read. Required, because an optional one is no guard at all. */
const expectedVersion = { type: "string", minLength: 1, maxLength: 40 } as const;

export const reorderRowsBodySchema = {
  type: "object",
  required: ["rowIds", "expectedVersion"],
  additionalProperties: false,
  properties: {
    rowIds: {
      type: "array",
      minItems: 1,
      maxItems: 50,
      items: { type: "string", minLength: 1, maxLength: 64 },
    },
    /** The level being reordered: a container block's rows, or the entry's. */
    parentBlockId: { type: ["string", "null"], maxLength: 64 },
    expectedVersion,
  },
} as const;

export const arrangeBlocksBodySchema = {
  type: "object",
  required: ["columns", "expectedVersion"],
  additionalProperties: false,
  properties: {
    /**
     * The arrangement, total over the columns it names: every block currently
     * in one of them must appear exactly once, so a move cannot silently drop a
     * block by leaving it out.
     */
    columns: {
      type: "array",
      minItems: 1,
      maxItems: 50,
      items: {
        type: "object",
        required: ["columnId", "blockIds"],
        additionalProperties: false,
        properties: {
          columnId: { type: "string", minLength: 1, maxLength: 64 },
          blockIds: {
            type: "array",
            maxItems: 50,
            items: { type: "string", minLength: 1, maxLength: 64 },
          },
        },
      },
    },
    expectedVersion,
  },
} as const;

/**
 * A row inside a container block: the same shape as a top-level row, with
 * blocks that cannot nest again (T46.1b allows one level).
 */
const nestedLayoutRowSchema = {
  type: "object",
  required: ["shape", "columns"],
  additionalProperties: false,
  properties: {
    shape: { type: "string" },
    columns: {
      type: "array",
      items: {
        type: "object",
        required: ["width", "blocks"],
        additionalProperties: false,
        properties: {
          width: { type: "integer", minimum: 1, maximum: 12 },
          blocks: { type: "array", items: publicBlockSchema },
        },
      },
    },
  },
} as const;

/**
 * The composition as the storefront reads it (M46 T46.3a AC5).
 *
 * Described rather than left as a free object, because the payload IS the
 * contract the storefront renders — and the one thing a description has to
 * carry here is what a `width` MEANS. It is grid units out of twelve and it is
 * the DESKTOP shape; where the storefront collapses a `4-4-4` into three
 * stacked bands is the storefront's decision. No pixel, breakpoint or media
 * query is stored server-side, and a client that reads `width: 4` as "a third
 * of the screen, always" is relying on a promise this payload does not make.
 *
 * A block is the SAME `PublicBlock` the entry payload's flat `blocks` list
 * carries (`layout-view.ts` arranges those objects, it does not re-resolve
 * them), so it is declared with the same schema. Its `fields` are open, for the
 * reason that schema gives; the block itself is not (#1096). It was, and the
 * reason written here was the one for `fields` — a block that CONTAINS rows
 * carries them under `rows`, which is the one nesting level T46.1b allows, and
 * those rows are declared below rather than passed through.
 */
export const publicLayoutSchema = {
  type: "array",
  description:
    "The page's rows. Each column's `width` is grid units out of twelve and is a DESKTOP " +
    "shape the storefront may collapse — never an absolute width. A block may carry its own " +
    "`rows`, to one level of nesting.",
  items: {
    type: "object",
    required: ["shape", "columns"],
    additionalProperties: false,
    properties: {
      shape: { type: "string", description: "The row's shape key, e.g. `6-6`." },
      columns: {
        type: "array",
        items: {
          type: "object",
          required: ["width", "blocks"],
          additionalProperties: false,
          properties: {
            width: {
              type: "integer",
              minimum: 1,
              maximum: 12,
              description: "Grid units out of twelve. Responsive intent, not an absolute.",
            },
            blocks: {
              type: "array",
              items: {
                type: "object",
                required: ["id", "type", "fields"],
                properties: {
                  ...publicBlockSchema.properties,
                  rows: {
                    type: "array",
                    description: "Rows this block contains — one level of nesting only.",
                    items: nestedLayoutRowSchema,
                  },
                },
              },
            },
          },
        },
      },
    },
  },
} as const;

/**
 * The composed-page response — `ContentPage` in `content-page.service.ts`.
 *
 * 🔴 This was `additionalProperties: true` with `layout` as its only described
 * property, and the reason given was that the open root "keeps every section
 * the page already carried … as it was". It did, and it also kept every
 * section any of FOUR services might add to it later: the page is assembled
 * from an entry, a breadcrumb trail, a reverse-relation map, a spec sheet and
 * a UGC aggregate, and a column added to any one of them left through here
 * undescribed. Describing what M46 added and leaving the rest open is the
 * shape #922 was filed about.
 *
 * `layout`, `specs` and `ugc` are absent — not null — for a type that has not
 * turned each on, which is why none of them is required.
 */
export const contentPageResponseSchema = namedSchema("ContentPage", {
  type: "object",
  required: ["entry", "breadcrumbs", "reverse"],
  properties: {
    entry: publicEntrySchema,
    breadcrumbs: { type: "array", items: breadcrumbNodeSchema },
    // Keyed by relation key, so the keys come from the content type — but a
    // typed `additionalProperties` still filters each list behind them.
    reverse: { type: "object", additionalProperties: reverseListSchema },
    layout: publicLayoutSchema,
    specs: specSheetSchema,
    ugc: {
      type: "object",
      required: ["reviews", "comments"],
      properties: {
        reviews: {
          type: "object",
          required: ["average", "count", "breakdown"],
          properties: {
            average: { type: ["number", "null"] },
            count: { type: "integer" },
            breakdown: { type: "object", additionalProperties: { type: "integer" } },
          },
        },
        comments: {
          type: "object",
          required: ["count"],
          properties: { count: { type: "integer" } },
        },
      },
    },
  },
} as const);

// --- copying a row between pages (M52 T52.9) --------------------------------

/**
 * Copy a row from another page into THIS one.
 *
 * `:id` is the DESTINATION, deliberately: the write happens here, so the
 * capability check and the organisation narrowing on the path parameter are the
 * ones that matter, and a caller who may not write here is refused before the
 * source is even looked for.
 *
 * `position` is the place in the destination level, not the source's
 * `sortOrder` — which means "third row of that page" and means nothing here.
 * Absent appends.
 */
export const copyRowBodySchema = {
  type: "object",
  required: ["sourceRowId", "version"],
  additionalProperties: false,
  properties: {
    sourceRowId: { type: "string", minLength: 1, maxLength: 64 },
    /**
     * The destination's version, as its layout read handed it out. Bounded at
     * 40 like `expectedVersion` next door — `format` alone is not a bound, and
     * an unbounded string is an unbounded string whatever it is meant to hold.
     */
    version: { type: "string", format: "date-time", minLength: 1, maxLength: 40 },
    /**
     * Capped at the same 50 the reorder allows in one level: a paste beyond the
     * end is clamped to the end anyway, so the bound costs no legitimate call
     * and refuses the request that exists only to make the server allocate.
     */
    position: { type: "integer", minimum: 0, maximum: 50 },
    /** Paste inside a container block of this page rather than at the top level. */
    targetBlockId: { type: "string", minLength: 1, maxLength: 64 },
  },
} as const;

export const copyRowResponseSchema = {
  type: "object",
  required: ["rowId", "rowsCreated", "blocksCreated"],
  properties: {
    rowId: { type: "string" },
    /** Including the rows nested inside any container block that came across. */
    rowsCreated: { type: "integer" },
    blocksCreated: { type: "integer" },
  },
} as const;
