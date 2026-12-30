import { defineListContract } from "../../utils/list-query.js";
import { TYPE_KEY_PATTERN } from "./type-key.js";
import { ROW_SHAPE_KEYS } from "../../services/content/layout/row-shapes.js";
import { OPEN_REASON, openResponse } from "../common.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

/** JSON schemas for the layout-template API (M46 T46.2a, T46.2b). */

const shapeSchema = { type: "string", enum: [...ROW_SHAPE_KEYS] } as const;

/**
 * How a template's structure is written.
 *
 * A row names a SHAPE, exactly as a composition's row does, and its columns are
 * derived from it — so a template cannot describe a row that a page could not
 * legally have. The one thing a caller supplies per column is which blocks go
 * in it, and the widths are never theirs to state.
 */
const templateRowInputSchema = {
  type: "object",
  required: ["shape"],
  additionalProperties: false,
  properties: {
    shape: shapeSchema,
    columns: {
      type: "array",
      maxItems: 4,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          blocks: {
            type: "array",
            maxItems: 50,
            items: {
              type: "object",
              required: ["blockTypeId"],
              additionalProperties: false,
              properties: {
                blockTypeId: { type: "string", minLength: 1, maxLength: 64 },
                /** Optional default data, validated against the block type at save. */
                data: { type: "object", additionalProperties: true },
              },
            },
          },
        },
      },
    },
  },
} as const;

export const createTemplateBodySchema = {
  type: "object",
  required: ["key", "name"],
  additionalProperties: false,
  properties: {
    key: { type: "string", pattern: TYPE_KEY_PATTERN, minLength: 1, maxLength: 64 },
    name: { type: "string", minLength: 1, maxLength: 200 },
    description: { type: ["string", "null"], maxLength: 1000 },
    contentTypeId: { type: ["string", "null"], maxLength: 64 },
    rows: { type: "array", maxItems: 50, items: templateRowInputSchema },
  },
} as const;

export const updateTemplateBodySchema = {
  type: "object",
  minProperties: 1,
  additionalProperties: false,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 200 },
    description: { type: ["string", "null"], maxLength: 1000 },
    contentTypeId: { type: ["string", "null"], maxLength: 64 },
  },
} as const;

export const captureTemplateBodySchema = {
  type: "object",
  required: ["entryId", "key", "name"],
  additionalProperties: false,
  properties: {
    entryId: { type: "string", minLength: 1, maxLength: 64 },
    key: { type: "string", pattern: TYPE_KEY_PATTERN, minLength: 1, maxLength: 64 },
    name: { type: "string", minLength: 1, maxLength: 200 },
    description: { type: ["string", "null"], maxLength: 1000 },
    /*
     * `includeData` was here, and it is gone (#976).
     *
     * It copied the page's block DATA into the template verbatim, and a
     * `LayoutTemplate` is instance-wide — so an editor ticking "include the
     * content" published their page's words to every other tenant in the
     * instance, and nothing in the request, the response or the panel said so.
     * It held even when the page captured was the capturer's own, which is why
     * scoping the SOURCE (#966) closed only half of it.
     *
     * Removing the flag is the repair that adds nothing. The alternative was to
     * scope a captured-with-data template, which means a migration and a
     * `LayoutTemplate` that is `global_` on some rows and not on others — a new
     * concept, in the registry and in the product, to keep an escape hatch from
     * a rule this bundle's own AC 4 had already set: *a template is a shape, and
     * copying a real page's words into a reusable artefact is rarely what the
     * editor meant.*
     *
     * AC 2 of the same bundle asked for the flag. The two acceptance criteria
     * contradict each other and only one of them can be true of a shared
     * artefact; AC 4 is the one that survives. A template is a shape BY
     * CONSTRUCTION now, which is also what makes the `global_` classification's
     * stated reason true again rather than true-with-an-exception.
     */
  },
} as const;

export const applyTemplateBodySchema = {
  type: "object",
  required: ["templateId"],
  additionalProperties: false,
  properties: {
    templateId: { type: "string", minLength: 1, maxLength: 64 },
    /**
     * What to do about a composition that already has blocks (D46.2).
     *
     * Absent is not a default — it is a REFUSAL. Both behaviours are
     * defensible, which is exactly why neither may be the silent one.
     */
    mode: { type: "string", enum: ["append", "replace"] },
  },
} as const;

export const templateIdParamsSchema = {
  type: "object",
  required: ["id"],
  additionalProperties: false,
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

const templateBlockSchema = {
  type: "object",
  required: ["id", "blockTypeId", "sortOrder"],
  properties: {
    id: { type: "string" },
    blockTypeId: { type: "string" },
    sortOrder: { type: "integer" },
    // A block's default data, validated against its block type at save (#1096).
    data: openResponse(OPEN_REASON.authoredContent, { nullable: true }),
  },
} as const;

const templateColumnSchema = {
  type: "object",
  required: ["id", "width", "sortOrder", "blocks"],
  properties: {
    id: { type: "string" },
    width: { type: "integer" },
    sortOrder: { type: "integer" },
    blocks: { type: "array", items: templateBlockSchema },
  },
} as const;

const templateRowSchema = namedSchema("LayoutTemplateRow", {
  type: "object",
  required: ["id", "shape", "sortOrder", "depth", "columns"],
  properties: {
    id: { type: "string" },
    shape: shapeSchema,
    sortOrder: { type: "integer" },
    depth: { type: "integer" },
    parentBlockId: { type: ["string", "null"] },
    columns: { type: "array", items: templateColumnSchema },
  },
} as const);

export const layoutTemplateSchema = namedSchema("LayoutTemplate", {
  type: "object",
  required: ["id", "key", "name", "isSeeded", "rows"],
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    description: { type: ["string", "null"] },
    contentTypeId: { type: ["string", "null"] },
    contentTypeName: {
      type: ["string", "null"],
      description: "The name of the type it was made for; null for a template of any type.",
    },
    isSeeded: { type: "boolean" },
    rows: { type: "array", items: templateRowSchema },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const);

export const layoutTemplateResponseSchema = {
  type: "object",
  required: ["template"],
  properties: { template: layoutTemplateSchema },
} as const;

/**
 * What the template list can be sorted and bounded by.
 *
 * The name an operator scans for, the key a developer scripts against, and the
 * date — and nothing else pretending to be useful.
 */
export const layoutTemplateListContract = defineListContract({
  model: "LayoutTemplate",
  sortable: { name: "name", key: "key", createdAt: "createdAt" },
  defaultSort: ["name"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["key", "name"],
});

export const layoutTemplateListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...layoutTemplateListContract.queryProperties,
    contentTypeId: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description:
        "Only the templates that can be used for this type: its own and those of any type.",
    },
    forAnyType: {
      type: "boolean",
      description:
        "`true`: only the templates made for no type in particular. `false`: only those made for one.",
    },
    isSeeded: {
      type: "boolean",
      description: "`true`: only the ones the instance shipped with. `false`: only operators' own.",
    },
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
} as const;

export const layoutTemplateListResponseSchema = {
  type: "object",
  required: ["templates", "total", "page", "pageSize"],
  properties: {
    templates: { type: "array", items: layoutTemplateSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

/**
 * What applying a template actually did.
 *
 * Stated rather than inferred (T46.2a AC3): an editor who asked for `replace`
 * should read back how much was discarded, and one whose page was empty should
 * see that no `mode` was needed. A bare 200 leaves both to guesswork.
 */
export const appliedTemplateResponseSchema = {
  type: "object",
  required: ["applied"],
  properties: {
    applied: {
      type: "object",
      required: ["rowsCreated", "blocksCreated", "mode", "replacedRows", "replacedBlocks"],
      properties: {
        rowsCreated: { type: "integer" },
        blocksCreated: { type: "integer" },
        mode: { type: "string", enum: ["empty", "append", "replace"] },
        replacedRows: { type: "integer" },
        replacedBlocks: { type: "integer" },
      },
    },
  },
} as const;
