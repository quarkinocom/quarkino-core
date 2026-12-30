import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { namedSchema } from "../named-schema.js";

/**
 * AJV schemas for the import endpoints (M42 T42.2e).
 *
 * The ledger is described once and serves every importer, for the same reason
 * the export envelope does: a touched record is a model name, a record id and
 * an action, whatever the entity was.
 */

/** One record an import created or changed. */
const touchedRecordSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    /** The Prisma model, which is what makes the ledger polymorphic. */
    targetType: { type: "string" },
    targetId: { type: "string" },
    action: { type: "string", enum: ["CREATE", "UPDATE"] },
    /** The line of the operator's file that caused it. */
    rowNumber: { type: "integer" },
  },
} as const;

export const listTouchedRecordsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...paginationQueryProperties },
} as const;

/**
 * Offset-paginated, like every other list in this API.
 *
 * A keyset cursor would page a large import's ledger more cheaply, and the
 * first draft of this used one. It was wrong: no other endpoint here speaks
 * that dialect, so it would have been a second pagination contract in the
 * surface — one clients have to learn, and one the `#531` list contract and its
 * meta-test do not describe. The cost is honest and bounded: `total` is a
 * `count(*)` over one job's rows on the `(job_id, id)` index, and a deep page
 * of a twenty-thousand-row import pays an offset scan. Both are cheaper than a
 * surface with two ways to page.
 */
export const listTouchedRecordsResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    records: { type: "array", items: touchedRecordSchema },
    ...paginationMetaProperties,
  },
} as const;

/** One importer, as the catalogue describes it to the panel. */
const importerSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    key: { type: "string" },
    label: { type: "string" },
    labelKey: { type: ["string", "null"] },
    description: { type: "string" },
    descriptionKey: { type: ["string", "null"] },
    columns: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          key: { type: "string" },
          label: { type: "string" },
          labelKey: { type: ["string", "null"] },
          type: { type: "string" },
          readOnly: { type: "boolean" },
          required: {
            type: "boolean",
            description:
              "Whether a file without this column is refused. It is about the column, not its " +
              "cells: a blank cell is each row's own matter. A column the importer adds for " +
              "`columnParams`, or for the instance's own fields, is not listed here and its " +
              "template has it.",
          },
        },
      },
    },
    matchColumns: { type: "array", items: { type: "string" } },
    matchAnyOf: {
      type: "boolean",
      description:
        "True when a file needs only one of `matchColumns`, whichever; none of them is then " +
        "`required` by itself. False: it needs them all.",
    },
    // The parameters that decide this importer's column set, so the panel can
    // ask for a required one before it offers a template or an upload.
    columnParams: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          key: { type: "string" },
          label: { type: "string", description: "In the request's language (backlog 1474)." },
          labelKey: {
            type: ["string", "null"],
            description: "The message `label` came from; null when it is a literal.",
          },
          required: { type: "boolean" },
        },
      },
    },
  },
} as const;

export const importerCatalogResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { importers: { type: "array", items: importerSchema } },
} as const;

export const createImportResponseSchema = {
  type: "object",
  additionalProperties: false,
  // `createImport` answers with the id and nothing else; the job itself is
  // polled on `GET /admin/exports/jobs/{id}`. Open, this passed the whole row
  // the moment a mapper returned one (#1096).
  properties: {
    job: {
      type: "object",
      required: ["id"],
      additionalProperties: false,
      properties: { id: { type: "string" } },
    },
  },
} as const;

const skipReasonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["key", "column"],
  properties: {
    key: { type: "string" },
    column: { type: "string" },
  },
} as const;

const previewRowSchema = namedSchema("ImportPreviewRow", {
  type: "object",
  additionalProperties: false,
  properties: {
    rowNumber: { type: "integer" },
    action: { type: "string", enum: ["create", "update", "skip", "error"] },
    recordId: { type: "string" },
    errors: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          column: { type: "string" },
          key: { type: "string" },
          // The operator's OWN offending value, echoed back deliberately — the
          // opposite of the rule on an export job's error detail, and the only
          // thing that makes a failure correctable.
          value: { type: "string" },
        },
      },
    },
    // Why a row is skipped, or what a written one left alone, when its importer
    // says: a message-catalogue key the client localizes, and the column it concerns.
    reason: skipReasonSchema,
  },
} as const);

/**
 * What a buyer is charged in one context, before or after the file (M57 T57.9,
 * #673): `{ forSale: false }`, or the figure with its currency and where it
 * came from. One closed object rather than a `oneOf`, since the second case
 * only adds fields to the first.
 */
const previewEffectPriceSchema = {
  type: "object",
  additionalProperties: false,
  required: ["forSale"],
  properties: {
    forSale: { type: "boolean" },
    amountMinor: { type: "integer" },
    currency: { type: "string" },
    // The pricing's own word: `price_list`, `authored`, `converted` or `base`.
    source: { type: "string" },
    approximate: { type: "boolean" },
    campaignKey: { type: "string" },
  },
} as const;

/**
 * The file's effect on what a buyer is charged (M57 T57.9, #673). Present only
 * for an importer that computes it, the prices one today; absent, as a key,
 * for every other, so their bodies are unchanged. Declared since #1313: the
 * summary is closed, so an undeclared `effect` was computed and then dropped.
 */
const previewEffectSchema = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "contexts", "rows", "omittedContexts", "omittedRows"],
  properties: {
    kind: { type: "string", enum: ["price"] },
    contexts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "labelKey", "label"],
        properties: {
          key: { type: "string" },
          labelKey: { type: "string" },
          label: { type: "string" },
        },
      },
    },
    rows: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["rowNumber", "storedBeforeMinor", "storedAfterMinor", "charged"],
        properties: {
          rowNumber: { type: "integer" },
          storedBeforeMinor: { type: ["integer", "null"] },
          storedAfterMinor: { type: "integer" },
          charged: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["contextKey", "before", "after"],
              properties: {
                contextKey: { type: "string" },
                before: previewEffectPriceSchema,
                after: previewEffectPriceSchema,
              },
            },
          },
        },
      },
    },
    omittedContexts: { type: "integer" },
    omittedRows: { type: "integer" },
  },
} as const;

export const previewImportResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    summary: {
      type: "object",
      additionalProperties: false,
      properties: {
        counts: {
          type: "object",
          additionalProperties: false,
          properties: {
            create: { type: "integer" },
            update: { type: "integer" },
            skip: { type: "integer" },
            error: { type: "integer" },
          },
        },
        samples: {
          type: "object",
          additionalProperties: false,
          properties: {
            create: { type: "array", items: previewRowSchema },
            update: { type: "array", items: previewRowSchema },
            skip: { type: "array", items: previewRowSchema },
            error: { type: "array", items: previewRowSchema },
          },
        },
        extraColumns: { type: "array", items: { type: "string" } },
        missingOptional: { type: "array", items: { type: "string" } },
        totalRows: { type: "integer" },
        effect: previewEffectSchema,
      },
    },
    /** Returned ONCE. Only its hash is stored, so it cannot be read back. */
    previewToken: { type: "string" },
    expiresAt: { type: "string" },
  },
} as const;

export const applyImportBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["previewToken"],
  properties: {
    // Bounded because it is a secret-shaped request input: the value is only
    // ever hashed and compared, so nothing here needs to accept a string longer
    // than the 43 characters `recordPreview` mints.
    previewToken: { type: "string", minLength: 16, maxLength: 128 },
    // Omitting it gives all-or-nothing: the safer of the two is what an
    // operator who did not think about it should get (T42.2c AC7).
    mode: { type: "string", enum: ["all_or_nothing", "best_effort"] },
  },
} as const;

export const applyImportResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    mode: { type: "string" },
    counts: {
      type: "object",
      additionalProperties: false,
      properties: {
        created: { type: "integer" },
        updated: { type: "integer" },
        skipped: { type: "integer" },
        failed: { type: "integer" },
      },
    },
    failedRows: { type: "integer" },
    abortedWithoutWriting: { type: "boolean" },
    // Each skipped row whose importer said why, in file order, the first
    // MAX_SKIPS_PER_REASON of each reason; `skipCounts` is whole per reason.
    skips: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["rowNumber", "key", "column"],
        properties: {
          rowNumber: { type: "integer" },
          key: { type: "string" },
          column: { type: "string" },
        },
      },
    },
    skipCounts: {
      type: "object",
      description: "How many rows were skipped for each reason key, whole.",
      additionalProperties: { type: "integer" },
    },
    kept: {
      type: "array",
      description:
        "Rows that were written and left something of the record alone, such as an address the " +
        "customer changed: listed and counted (`keptCounts`) as `skips` are.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["rowNumber", "action", "key", "column"],
        properties: {
          rowNumber: { type: "integer" },
          action: { type: "string", enum: ["create", "update"] },
          key: { type: "string" },
          column: { type: "string" },
        },
      },
    },
    keptCounts: { type: "object", additionalProperties: { type: "integer" } },
    cancelled: {
      type: "boolean",
      description:
        "Present, and true, only on a best-effort apply that was stopped: the counted rows stay, the rest of the file was not tried.",
    },
  },
} as const;

/** Whether a running import was asked to stop (#274). */
export const cancelImportResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["cancelled"],
  properties: { cancelled: { type: "boolean" } },
} as const;

/** `?background=true`: run the preview or the apply in the worker (a file of many thousand rows). */
export const importBackgroundQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    background: {
      type: "boolean",
      default: false,
      description:
        "Run it in the worker and answer 202 at once. Poll `GET /admin/exports/jobs/{id}` for " +
        "`status` and `progress`; the outcome is on it when the job leaves RUNNING.",
    },
  },
} as const;

/** The apply's query: `background`, and the acknowledgement a blocking apply needs. */
export const importApplyQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...importBackgroundQuerySchema.properties,
    acknowledgeBlocking: {
      type: "boolean",
      default: false,
      description:
        "Apply all-or-nothing even past the importer's blocking threshold (places: 2,000 rows), " +
        "knowing that its one transaction makes other writes to the same records wait until it " +
        "ends. Without it such an apply is 409; best-effort never needs it.",
    },
  },
} as const;

export const backgroundPreviewResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["status", "previewToken"],
  properties: {
    status: { type: "string", enum: ["RUNNING"] },
    /** Returned ONCE; it confirms the apply once the job is PREVIEWED. */
    previewToken: { type: "string" },
  },
} as const;

export const backgroundApplyResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["status"],
  properties: { status: { type: "string", enum: ["RUNNING"] } },
} as const;
