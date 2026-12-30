import {
  applyImportResponseSchema,
  previewImportResponseSchema,
} from "../import/import.schemas.js";
import {
  declaredFilterSchema,
  OPEN_REASON,
  openResponse,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";
import { namedSchema } from "../named-schema.js";

/**
 * AJV schemas for the export endpoints (M42 T42.1c).
 *
 * The envelope is described ONCE and every exporter is served through it —
 * the structural promise of the milestone restated in the OpenAPI document: a
 * new exporter adds a row to `GET /admin/exports/` and nothing here.
 *
 * `filters` is therefore `additionalProperties: true`. What a filter may be is
 * declared per EXPORTER, in the `filterSchema` this same envelope carries, and
 * validated against it in the service. A hand-listed schema here would go stale
 * the first time an exporter gained a filter, and the two would then disagree
 * about which request was valid.
 */

const exporterColumnSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    key: { type: "string" },
    label: { type: "string" },
    labelKey: {
      type: ["string", "null"],
      description: "The message `label` came from; null when it is a literal (#20 D14).",
    },
    type: {
      type: "string",
      enum: ["text", "integer", "number", "money", "boolean", "date"],
    },
    /**
     * Derived from `personal-data.ts`, never declared on the definition. The
     * panel needs it so it can mark the columns that will need a reason —
     * showing an operator which choice turns an export into a disclosure is
     * the point of surfacing it at all.
     */
    personal: { type: "boolean" },
  },
} as const;

export const exporterCatalogResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    exporters: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          key: { type: "string" },
          label: { type: "string" },
          labelKey: { type: ["string", "null"] },
          description: { type: "string" },
          descriptionKey: { type: ["string", "null"] },
          columns: { type: "array", items: exporterColumnSchema },
          /** Whether THIS caller may include the personal columns (D42.4). */
          mayIncludePersonal: { type: "boolean" },
          filterSchema: declaredFilterSchema,
          formats: {
            type: "array",
            // 🔴 A RESPONSE enum. Adding to one is what the OpenAPI
            // breaking-change gate flags, and rightly: a client that switched
            // on the old two values now meets two it has never seen.
            // Recorded in `docs/api-versioning.md`; MR carries `breaking-change`.
            items: { type: "string", enum: ["csv", "xlsx", "jsonl", "json"] },
          },
          savedViewResource: {
            type: ["string", "null"],
            description:
              "The `resource` of the saved views whose filters this exporter takes (`savedViewId` " +
              "on the request), as `GET /admin/saved-views?resource=` names it. Null: it takes none.",
          },
        },
      },
    },
  },
} as const;

/**
 * A job handle: what an endpoint that runs an export answers with when the
 * file is not ready yet (T43.3d, #1143). Only what the caller needs to poll
 * `/admin/exports/jobs/:id`; the full job is read there.
 */
export const transferJobHandleSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    status: { type: "string" },
    progress: { type: "integer" },
  },
} as const;

/**
 * The 202 of an export URL that has always answered with a file (#1143): the
 * job did not finish inside the inline wait, so the caller polls for it.
 */
export const inlineExportPendingSchema = {
  type: "object",
  additionalProperties: false,
  required: ["job"],
  properties: { job: transferJobHandleSchema },
} as const;

/**
 * One job, as a client reads it.
 *
 * `tokenHash` and `objectKey` are ABSENT and that is the security half of this
 * schema rather than tidiness: either would turn a status read into a way to
 * fetch the file. `errorDetail` is absent too — it is written for ops, and the
 * requester reads `errorKey`, which their client localizes.
 */
export const transferJobSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    direction: { type: "string", enum: ["EXPORT", "IMPORT"] },
    status: {
      type: "string",
      enum: ["QUEUED", "RUNNING", "PREVIEWED", "READY", "FAILED", "CANCELLED"],
    },
    // A RESPONSE enum — see the note on `formats` above.
    format: { type: "string", enum: ["CSV", "XLSX", "JSONL", "JSON"] },
    definitionKey: { type: "string" },
    filters: openResponse(OPEN_REASON.filters),
    savedView: {
      type: ["object", "null"],
      additionalProperties: false,
      required: ["id", "name"],
      description:
        "The saved view the filters came from. `filters` is what the file was made with, even if " +
        "the view has changed since. Null: none was used, or the job is older than this field.",
      properties: {
        id: { type: "string" },
        name: {
          type: ["string", "null"],
          description: "Null when the view is gone or no longer shared with the reader.",
        },
      },
    },
    columnKeys: { type: "array", items: { type: "string" } },
    includesPersonal: { type: "boolean" },
    progress: { type: "integer" },
    rowCount: { type: ["integer", "null"] },
    failedCount: { type: ["integer", "null"] },
    applyMode: {
      type: ["string", "null"],
      enum: ["all_or_nothing", "best_effort", null],
      description:
        "How an import was applied, as its result records it (`importResult.mode`). Null on an " +
        "export, before the apply has ended, and where the apply broke off without a result.",
    },
    fileName: { type: ["string", "null"] },
    sizeBytes: { type: ["integer", "null"] },
    expiresAt: { type: ["string", "null"], format: "date-time" },
    filePurgedAt: { type: ["string", "null"], format: "date-time" },
    errorKey: { type: ["string", "null"] },
    startedAt: { type: ["string", "null"], format: "date-time" },
    finishedAt: { type: ["string", "null"], format: "date-time" },
    createdAt: { type: "string", format: "date-time" },
  },
} as const;

/**
 * One job read on its own: the list's fields, and for an import the last
 * preview's summary (what a preview run in the worker leaves) and what the
 * apply did; null on an export. Kept off the list and the create answer: each
 * is up to a few hundred rows of samples and reasons.
 */
export const transferJobDetailSchema = {
  ...transferJobSchema,
  properties: {
    ...transferJobSchema.properties,
    importPreview: {
      ...previewImportResponseSchema.properties.summary,
      type: ["object", "null"],
    },
    importResult: { ...applyImportResponseSchema, type: ["object", "null"] },
  },
} as const;

export const createExportBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["definitionKey"],
  properties: {
    definitionKey: { type: "string", minLength: 1, maxLength: 128 },
    // A REQUEST enum. Widening one is additive: every request that was valid
    // before still is.
    format: { type: "string", enum: ["csv", "xlsx", "jsonl", "json"] },
    /**
     * `minItems: 1` — an empty array is a request for nothing, and a file with
     * no columns is not a smaller export, it is a broken one. Omit the field
     * entirely to mean "what this exporter offers".
     */
    columns: {
      type: "array",
      minItems: 1,
      maxItems: 200,
      // The items are bounded too, not only the array. A column KEY is a
      // definition's own identifier and is short by construction; leaving the
      // string unbounded would let a request carry 200 megabytes of them,
      // which the conformance ratchet counts and is right to.
      items: { type: "string", maxLength: 128 },
    },
    /**
     * The filter set, as strings.
     *
     * Bounded rather than free — `additionalProperties: true` is an unbounded
     * request input, and the conformance ratchet is right to refuse one on the
     * endpoint that decides how many rows leave the building.
     *
     * STRINGS on the wire, whatever the exporter declares. Each value is
     * coerced to the declared type by `coerceSchemaValue` against that
     * exporter's own `filterSchema`, exactly as a querystring would be — so a
     * numeric filter still works, and a value that will not coerce is refused
     * with the filter named rather than silently dropped.
     */
    filters: {
      type: "object",
      maxProperties: 25,
      additionalProperties: { type: "string", maxLength: 400 },
    },
    /**
     * Take the filters from one of the caller's OWN saved views instead
     * (T42.1h) — the precedent's `withElectors()`: export exactly what the
     * operator is looking at. Mutually exclusive with `filters`; sending both
     * is refused rather than merged.
     */
    savedViewId: { type: "string", minLength: 1, maxLength: 64 },
    /**
     * Take the COLUMNS from one of the caller's own saved presets instead
     * (T57.7, #376). Mutually exclusive with `columns` — two answers to one
     * question — and enforced in the service, which is also where the preset
     * is dereferenced to a plain list of keys BEFORE the personal-column gate
     * runs. A preset is a shorthand, never a permission (D57.7).
     *
     * Beside `savedViewId` rather than folded into it: an operator reuses a
     * column set across several filter sets and a filter set across several
     * column sets, so one field could not carry both without a row per
     * combination.
     */
    presetId: { type: "string", minLength: 1, maxLength: 64 },
    /**
     * Required when the request carries personal columns, refused otherwise
     * (D42.4). Enforced in the service rather than here, because whether it is
     * required depends on which columns the CALLER may take.
     */
    reason: { type: "string", minLength: 3, maxLength: 500 },
  },
} as const;

export const createExportResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { job: transferJobSchema },
} as const;

/**
 * Written out rather than aliased to `createExportResponseSchema`.
 *
 * They are the same shape today and an alias would say so more compactly —
 * but `list-filter-contract.test.ts` resolves a route's 200 response by NAME
 * from this file, and an alias resolves to nothing. A meta-test that cannot see
 * a schema cannot tell whether the route is a list, which it reports as a hole
 * rather than passing silently. Duplication a rule can read beats brevity it
 * cannot.
 */
export const exportJobResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { job: transferJobDetailSchema },
} as const;

export const listExportJobsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...paginationQueryProperties,
    status: {
      type: "string",
      enum: ["QUEUED", "RUNNING", "PREVIEWED", "READY", "FAILED", "CANCELLED"],
    },
  },
} as const;

export const listExportJobsResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    jobs: { type: "array", items: transferJobSchema },
    ...paginationMetaProperties,
  },
} as const;

export const cancelExportResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { cancelled: { type: "boolean" } },
} as const;

/**
 * A saved column set (M57 T57.7, #376).
 *
 * `columnKeys` is written out rather than shared with `createExportBodySchema`'s
 * `columns`: the two have the same shape today and different reasons — one is a
 * selection for a single run, the other is a stored claim about an exporter —
 * and `list-filter-contract.test.ts` resolves a route's schema BY NAME from
 * this file, which an alias resolves to nothing.
 */
const presetColumnKeysSchema = {
  type: "array",
  minItems: 1,
  maxItems: 200,
  items: { type: "string", maxLength: 128 },
} as const;

export const exportPresetSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    exporterKey: { type: "string" },
    name: { type: "string" },
    columnKeys: { type: "array", items: { type: "string" } },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const;

/**
 * The list, unpaginated and deliberately so.
 *
 * The ceiling is what one person chose to save for themselves. A pagination
 * envelope on a surface whose realistic maximum is a dozen rows would be
 * paperwork, and #531's contract is about lists whose size the CALLER does not
 * control. If that stops being true it becomes a list like any other.
 */
export const exportPresetListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { presets: { type: "array", items: exportPresetSchema } },
} as const;

export const exportPresetResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { preset: exportPresetSchema },
} as const;

export const listExportPresetsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { exporterKey: { type: "string", minLength: 1, maxLength: 128 } },
} as const;

export const createExportPresetBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["exporterKey", "name", "columnKeys"],
  properties: {
    exporterKey: { type: "string", minLength: 1, maxLength: 128 },
    name: { type: "string", minLength: 1, maxLength: 120 },
    columnKeys: presetColumnKeysSchema,
  },
} as const;

/**
 * A PATCH: the name, the columns, or both.
 *
 * No `exporterKey`. Moving a preset between exporters is a different act from
 * editing one — its whole content is a claim about that exporter's columns, so
 * the columns would have to be revalidated against a definition the caller did
 * not send. Delete and create.
 */
export const updateExportPresetBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 120 },
    columnKeys: presetColumnKeysSchema,
  },
} as const;

/**
 * A delivery destination, as every endpoint returns it (M57 T57.10, #370).
 *
 * ## There is no credential field here, and `additionalProperties: false` is
 * what makes that a guarantee rather than an intention
 *
 * The repository's ordinary reads do not select the ciphertext, so there is
 * nothing to serialise — and if somebody widens that select, this schema
 * refuses the extra property rather than passing it through. Two independent
 * layers, because a credential leaking out of a back-office API is not a bug
 * anybody notices from the outside.
 *
 * `credentialsFingerprint` is a truncated digest of the ACCESS KEY ID. It
 * answers "is this the key I think it is" for somebody comparing two
 * destinations, and it is taken from the half of the pair that is already an
 * identifier rather than from the half that is a password.
 */
export const exportDestinationSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    kind: { type: "string", enum: ["S3"] },
    label: { type: "string" },
    endpoint: { type: "string" },
    region: { type: "string" },
    bucket: { type: "string" },
    pathPrefix: { type: "string" },
    credentialsFingerprint: { type: "string" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const;

/**
 * Unpaginated, for the reason the preset list is: the ceiling is the number of
 * buckets one organisation delivers to, which is a handful. #531's contract is
 * about lists whose size the CALLER does not control.
 */
export const exportDestinationListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { destinations: { type: "array", items: exportDestinationSchema } },
} as const;

export const exportDestinationResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { destination: exportDestinationSchema },
} as const;

const endpointSchema = { type: "string", minLength: 8, maxLength: 512 } as const;

export const createExportDestinationBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["label", "endpoint", "bucket", "accessKeyId", "secretAccessKey"],
  properties: {
    label: { type: "string", minLength: 1, maxLength: 120 },
    endpoint: endpointSchema,
    region: { type: "string", minLength: 1, maxLength: 64 },
    bucket: { type: "string", minLength: 1, maxLength: 255 },
    pathPrefix: { type: "string", maxLength: 255 },
    accessKeyId: { type: "string", minLength: 1, maxLength: 256 },
    secretAccessKey: { type: "string", minLength: 1, maxLength: 512 },
  },
} as const;

/**
 * A PATCH. The credential moves as a PAIR or not at all — enforced in the
 * service rather than by `dependentRequired` here, because the refusal has a
 * reason an operator needs to read and a schema error would say only that a
 * property was missing.
 */
export const updateExportDestinationBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    label: { type: "string", minLength: 1, maxLength: 120 },
    endpoint: endpointSchema,
    region: { type: "string", minLength: 1, maxLength: 64 },
    bucket: { type: "string", minLength: 1, maxLength: 255 },
    pathPrefix: { type: "string", maxLength: 255 },
    accessKeyId: { type: "string", minLength: 1, maxLength: 256 },
    secretAccessKey: { type: "string", minLength: 1, maxLength: 512 },
  },
} as const;

const reasonKey = {
  type: ["string", "null"],
  description:
    "Which reason it is, `transfer.schedule.reason.*`. The text beside it is that key's, in the " +
    "reader's language.",
} as const;
const reasonParams = {
  type: ["object", "null"],
  additionalProperties: { type: "string" },
  description: "What the reason names: `permission`, `exporter`, `report` or `detail`.",
} as const;

/** The key and the params beside a schedule's reason (#349). */
export const disabledReasonKeyProperties = {
  disabledReasonKey: reasonKey,
  disabledReasonParams: reasonParams,
} as const;
export const reasonKeyProperties = { reasonKey, reasonParams } as const;

/**
 * A recurring export, as every endpoint returns it (M57 T57.10, #370).
 *
 * ## `columnKeys` is here and `presetId` is not
 *
 * A schedule stores the RESOLVED column list, never the preset it came from.
 * A preset is private and mutable; a standing instruction that dereferences one
 * at two in the morning would change what it delivers when somebody edits a
 * saved column set they had forgotten a schedule cited. So the resolution
 * happens once, at creation, under the creator's own authority, and what the
 * row holds is the answer rather than the question.
 *
 * `includesPersonal` is reported and never accepted: it is what the export gate
 * DECIDED about the resolved columns, so it cannot be a flag a caller sets.
 */
export const exportScheduleSchema = namedSchema("ExportSchedule", {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    exporterKey: { type: "string" },
    filters: openResponse(OPEN_REASON.filters),
    columnKeys: { type: ["array", "null"], items: { type: "string" } },
    format: { type: "string" },
    cadence: { type: "string", enum: ["DAILY", "WEEKLY", "MONTHLY"] },
    sendAtMinute: { type: "integer" },
    dayOfWeek: { type: ["integer", "null"] },
    dayOfMonth: { type: ["integer", "null"] },
    includesPersonal: { type: "boolean" },
    reason: { type: ["string", "null"] },
    isEnabled: { type: "boolean" },
    disabledAt: { type: ["string", "null"], format: "date-time" },
    disabledReason: { type: ["string", "null"] },
    ...disabledReasonKeyProperties,
    lastRunAt: { type: ["string", "null"], format: "date-time" },
    nextRunAt: { type: "string", format: "date-time" },
    destination: {
      type: "object",
      additionalProperties: false,
      properties: {
        id: { type: "string" },
        label: { type: "string" },
        kind: { type: "string" },
      },
    },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const);

/**
 * One firing. `objectKey` names where the file landed so an operator can find
 * it at the far end; there is no signed URL here and no credential, because
 * this endpoint answers "did it go" rather than handing the file back.
 */
export const exportScheduleRunSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    dueAt: { type: "string", format: "date-time" },
    status: { type: "string" },
    reason: { type: ["string", "null"] },
    ...reasonKeyProperties,
    transferJobId: { type: ["string", "null"] },
    bytes: { type: ["integer", "null"] },
    objectKey: { type: ["string", "null"] },
    startedAt: { type: ["string", "null"], format: "date-time" },
    finishedAt: { type: ["string", "null"], format: "date-time" },
  },
} as const;

/**
 * Unpaginated for the reason the destination list is: the ceiling is the number
 * of standing instructions one organisation keeps, and each of them is a file
 * somebody decided to send every night. #531's contract is about lists whose
 * size the CALLER controls.
 */
export const exportScheduleListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { schedules: { type: "array", items: exportScheduleSchema } },
} as const;

export const exportScheduleResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { schedule: exportScheduleSchema },
} as const;

/** Bounded by the service at a fixed history depth rather than by a page size. */
export const exportScheduleRunListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { runs: { type: "array", items: exportScheduleRunSchema } },
} as const;

export const createExportScheduleBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "exporterKey", "cadence", "destinationId"],
  properties: {
    name: { type: "string", minLength: 1, maxLength: 120 },
    exporterKey: { type: "string", minLength: 1, maxLength: 120 },
    filters: openResponse(OPEN_REASON.filters),
    presetId: { type: ["string", "null"], maxLength: 64 },
    columns: { type: "array", items: { type: "string", maxLength: 120 }, maxItems: 200 },
    format: { type: "string", enum: ["csv", "xlsx", "json"] },
    cadence: { type: "string", enum: ["DAILY", "WEEKLY", "MONTHLY"] },
    sendAtMinute: { type: "integer", minimum: 0, maximum: 1439 },
    dayOfWeek: { type: ["integer", "null"], minimum: 0, maximum: 6 },
    dayOfMonth: { type: ["integer", "null"], minimum: 1, maximum: 28 },
    destinationId: { type: "string", minLength: 1, maxLength: 64 },
    reason: { type: ["string", "null"], maxLength: 500 },
  },
  // The day a cadence fires on is not optional for the two that have one: with
  // none, `nextRunAfter` finds no matching day and throws a plain error, which
  // was a 500 (F-564). Here it is a 400 naming the missing field.
  allOf: [
    {
      if: { properties: { cadence: { const: "WEEKLY" } }, required: ["cadence"] },
      then: { required: ["dayOfWeek"], properties: { dayOfWeek: { type: "integer" } } },
    },
    {
      if: { properties: { cadence: { const: "MONTHLY" } }, required: ["cadence"] },
      then: { required: ["dayOfMonth"], properties: { dayOfMonth: { type: "integer" } } },
    },
  ],
} as const;

/**
 * Switching one off or on, and where it delivers. Nothing else.
 *
 * What a schedule sends (the exporter, the filters, the columns) was resolved
 * once under its creator's authority and is not edited: changing it is a new
 * standing disclosure, so delete and create. The destination may move (#349),
 * because a destination in use cannot be deleted, and replacing a bucket would
 * otherwise mean making every schedule again; the move is asked all that
 * creating was, and has its own audit row.
 */
export const updateExportScheduleBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    isEnabled: { type: "boolean" },
    destinationId: { type: "string", minLength: 1, maxLength: 64 },
  },
  // One of the two: a change that changes nothing is a mistake to be told of.
  anyOf: [{ required: ["isEnabled"] }, { required: ["destinationId"] }],
} as const;

/**
 * The export-quota read (M56 T56.5, #379).
 *
 * `ownerId` and not `operatorId`, so the shared supervision hook — which reads
 * `createdBy` and `ownerId` and nothing else — gates this route without a
 * second gate being written for it. One string in one place is the whole reason
 * that hook exists; naming the parameter something prettier here would have
 * meant either extending the hook or writing the check again beside it, and the
 * second of those is how a gate comes to differ from the one it copied.
 */
export const exportQuotaQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ownerId: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

export const exportQuotaResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    operatorId: { type: "string" },
    /** Rows this operator's completed exports produced inside the window. */
    rows: { type: "integer" },
    /** How many completed exports contributed to that figure. */
    jobs: { type: "integer" },
    /** Which exporters they ran — keys, never filters and never columns. */
    definitionKeys: { type: "array", items: { type: "string" } },
    threshold: { type: "integer" },
    periodDays: { type: "integer" },
    since: { type: "string", format: "date-time" },
    /**
     * True when the threshold has been passed. It does NOT mean anything was
     * refused: the ceiling is soft by the owner's decision, and this figure is
     * the control rather than a report of one.
     */
    exceeded: { type: "boolean" },
    requestLimit: {
      type: "object",
      additionalProperties: false,
      required: ["max", "timeWindow"],
      description:
        "How many exports one operator may ask for in a window (`POST /admin/exports/`). Unlike " +
        "`threshold` this one refuses: past it the answer is 429 with `retry-after`.",
      properties: { max: { type: "integer" }, timeWindow: { type: "string" } },
    },
  },
} as const;
