/**
 * The panel's storage surface (#158, ADR D-010). No schema here has a field
 * for a credential in a RESPONSE: a location says only that one is set, and a
 * fingerprint of its access key id.
 */

import { cursorPageSchema, cursorQueryProperties } from "../../utils/cursor.js";
import { namedSchema } from "../named-schema.js";

const NAME = { type: "string", maxLength: 31, pattern: "^[a-z][a-z0-9_]{0,30}$" } as const;
const URL_FIELD = { type: "string", minLength: 8, maxLength: 512 } as const;

export const storageLocationNameParamsSchema = {
  type: "object",
  required: ["name"],
  additionalProperties: false,
  properties: { name: { type: "string", maxLength: 64 } },
} as const;

export const deleteStorageLocationQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    forgetCopies: {
      type: "boolean",
      description:
        "Delete a location that was the mirror all the same. Its copies stay in that store for good: " +
        "a file deleted later, an erased person's too, is no longer deleted there. It leaves " +
        "`formerMirrors`.",
    },
  },
} as const;

export const storageLocationSchema = namedSchema("StorageLocation", {
  type: "object",
  additionalProperties: false,
  required: [
    "name",
    "endpoint",
    "region",
    "bucket",
    "forcePathStyle",
    "publicBaseUrl",
    "uploadUrl",
    "isPublicBucket",
    "credentialsSet",
    "credentialsFingerprint",
    "revision",
    "createdAt",
    "updatedAt",
  ],
  properties: {
    name: { type: "string", description: "How every stored row refers to it. Never changes." },
    endpoint: { type: "string" },
    region: { type: "string" },
    bucket: { type: "string" },
    forcePathStyle: { type: "boolean" },
    publicBaseUrl: { type: "string", description: "Empty when nobody reads objects directly." },
    uploadUrl: { type: ["string", "null"] },
    isPublicBucket: {
      type: "boolean",
      description:
        "Declared, never inferred: whether anybody holding an object URL can read it. A " +
        "public location never receives a private file.",
    },
    credentialsSet: {
      type: "boolean",
      const: true,
      description: "Always true: a location cannot exist without a credential. Never returned.",
    },
    credentialsFingerprint: {
      type: "string",
      description: "A truncated digest of the access key id, to tell two credentials apart.",
    },
    revision: {
      type: "integer",
      description: "Send it back with a change: a change made against an older one is a 409.",
    },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const);

export const storageLocationResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["location"],
  properties: { location: storageLocationSchema },
} as const;

export const storageLocationListResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["locations"],
  properties: { locations: { type: "array", items: storageLocationSchema } },
} as const;

export const createStorageLocationBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "endpoint", "bucket", "accessKeyId", "secretAccessKey"],
  properties: {
    name: NAME,
    endpoint: URL_FIELD,
    region: { type: "string", minLength: 1, maxLength: 64 },
    bucket: { type: "string", minLength: 1, maxLength: 255 },
    forcePathStyle: { type: "boolean" },
    publicBaseUrl: { type: "string", maxLength: 512 },
    uploadUrl: { anyOf: [URL_FIELD, { type: "null" }] },
    isPublicBucket: { type: "boolean" },
    accessKeyId: { type: "string", minLength: 1, maxLength: 256 },
    secretAccessKey: { type: "string", minLength: 1, maxLength: 512 },
  },
} as const;

/** A change. The credential moves as a pair or not at all (checked in the service). */
export const updateStorageLocationBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["revision"],
  minProperties: 2,
  properties: {
    revision: { type: "integer", minimum: 1, maximum: 2147483647 },
    endpoint: URL_FIELD,
    region: { type: "string", minLength: 1, maxLength: 64 },
    bucket: { type: "string", minLength: 1, maxLength: 255 },
    forcePathStyle: { type: "boolean" },
    publicBaseUrl: { type: "string", maxLength: 512 },
    uploadUrl: { anyOf: [URL_FIELD, { type: "null" }] },
    isPublicBucket: { type: "boolean" },
    accessKeyId: { type: "string", minLength: 1, maxLength: 256 },
    secretAccessKey: { type: "string", minLength: 1, maxLength: 512 },
  },
} as const;

const stepSchema = {
  type: "object",
  additionalProperties: false,
  required: ["ok", "error"],
  properties: {
    ok: { type: "boolean" },
    error: {
      type: ["string", "null"],
      description: "What the store answered. Never a credential.",
    },
  },
} as const;

export const storageConnectionTestResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["location", "ok", "put", "head", "delete"],
  properties: {
    location: { type: "string" },
    ok: { type: "boolean", description: "All three steps succeeded." },
    put: stepSchema,
    head: stepSchema,
    delete: stepSchema,
  },
} as const;

export const setPrivateLocationBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["location"],
  properties: {
    location: {
      anyOf: [NAME, { type: "null" }],
      description: "A configured, private location; null to follow the active location.",
    },
  },
} as const;

const MIGRATION_STATUS = ["QUEUED", "RUNNING", "COMPLETED", "FAILED", "CANCELLED"] as const;

/** One migration between two locations (#158 C), as the panel reads its progress. */
export const storageMigrationSchema = namedSchema("StorageMigration", {
  type: "object",
  additionalProperties: false,
  required: [
    "id",
    "source",
    "target",
    "dryRun",
    "activate",
    "status",
    "cancelRequested",
    "rowsTotal",
    "rowsMoved",
    "rowsSkipped",
    "rowsFailed",
    "objectsCopied",
    "bytesCopied",
    "tables",
    "lastError",
    "activated",
    "startedById",
    "createdAt",
    "startedAt",
    "finishedAt",
    "sourceDeleteRequestedAt",
    "sourceDeletedAt",
    "sourceObjectsDeleted",
  ],
  properties: {
    id: { type: "string" },
    source: { type: "string" },
    target: { type: "string" },
    dryRun: { type: "boolean", description: "Counted what would move; moved nothing." },
    activate: {
      type: "boolean",
      description: "Makes the target the active location once nothing is left at the source.",
    },
    status: { type: "string", enum: [...MIGRATION_STATUS] },
    cancelRequested: { type: "boolean" },
    rowsTotal: {
      type: "integer",
      description: "Rows that named the source when the migration started.",
    },
    rowsMoved: { type: "integer" },
    rowsSkipped: {
      type: "integer",
      description: "Rows that changed while their files copied; each was taken again.",
    },
    rowsFailed: {
      type: "integer",
      description: "Rows whose files could not be moved by the last pass; they stay at the source.",
    },
    objectsCopied: { type: "integer" },
    bytesCopied: {
      type: "string",
      pattern: "^[0-9]+$",
      description: "Bytes written to the target, as a decimal string (it can pass 2^53).",
    },
    tables: {
      type: "object",
      additionalProperties: {
        type: "object",
        additionalProperties: false,
        required: ["rows", "private"],
        properties: { rows: { type: "integer" }, private: { type: "integer" } },
      },
      description:
        "Per kind (SQL table): rows at the source when it started, and how many were private.",
    },
    lastError: { type: ["string", "null"] },
    activated: {
      anyOf: [
        { type: "null" },
        {
          type: "object",
          additionalProperties: false,
          required: ["activeFrom", "activeTo", "privateFrom", "privateTo", "policiesRepointed"],
          properties: {
            activeFrom: { type: ["string", "null"] },
            activeTo: { type: "string" },
            privateFrom: {
              type: ["string", "null"],
              description:
                "The private location that was set; null where it followed the active one.",
            },
            privateTo: { type: ["string", "null"] },
            policiesRepointed: {
              type: "integer",
              description: "Upload rules that named the source and name the target now.",
            },
            fallbackOff: {
              type: "string",
              description: "The fallback this switched off, because it is the active location now.",
            },
            mirrorOff: { type: "string", description: "The mirror, switched off the same way." },
          },
        },
      ],
      description:
        "What this migration switched, from the moment it did, whatever its status then became: one " +
        "that ended `FAILED` in its last sweep has it too. Null where it activated nothing, or " +
        "ended before this was kept.",
    },
    startedById: { type: ["string", "null"] },
    createdAt: { type: "string", format: "date-time" },
    startedAt: { type: ["string", "null"], format: "date-time" },
    finishedAt: { type: ["string", "null"], format: "date-time" },
    sourceDeleteRequestedAt: { type: ["string", "null"], format: "date-time" },
    sourceDeletedAt: { type: ["string", "null"], format: "date-time" },
    sourceObjectsDeleted: { type: "integer" },
  },
} as const);

const countsSchema = {
  type: "object",
  additionalProperties: { type: "integer" },
  description: "Stored objects per kind, by table: assets, upload_grants, transfer_jobs, ...",
} as const;

export const storageStatusResponseSchema = namedSchema("StorageStatus", {
  type: "object",
  additionalProperties: false,
  required: [
    "activeLocation",
    "privateLocation",
    "privateLocationSet",
    "environmentLocation",
    "fallbackLocation",
    "mirrorLocation",
    "formerMirrors",
    "locations",
    "unrecorded",
    "migration",
  ],
  properties: {
    activeLocation: { type: "string", description: "Where new public files go." },
    privateLocation: {
      type: "string",
      description: "Where private uploads and generated documents go.",
    },
    privateLocationSet: {
      type: "boolean",
      description: "False when the private location follows the active one.",
    },
    environmentLocation: {
      type: "string",
      description: "The location `MEDIA_STORAGE_MODE` names: where a row naming none lives.",
    },
    fallbackLocation: { type: ["string", "null"] },
    mirrorLocation: { type: ["string", "null"] },
    formerMirrors: {
      type: "array",
      items: { type: "string" },
      description:
        "Locations that were the mirror and are not any more. They keep the copies written then, " +
        "and every delete is repeated there.",
    },
    locations: {
      type: "array",
      items: namedSchema("StorageLocationStatus", {
        type: "object",
        additionalProperties: false,
        required: [
          "name",
          "source",
          "configured",
          "kind",
          "isPublic",
          "reachable",
          "objects",
          "uploadPolicies",
        ],
        properties: {
          name: { type: "string" },
          source: {
            type: "string",
            enum: ["panel", "environment"],
            description: "Who configures it. Says nothing where `configured` is false.",
          },
          configured: {
            type: "boolean",
            description:
              "False: rows, a rule or a setting name it, and neither the panel nor the environment " +
              "configures it, so nothing in it can be opened.",
          },
          kind: { type: "string", enum: ["disk", "s3"] },
          isPublic: { type: "boolean" },
          reachable: {
            type: "boolean",
            description: "A canary object answered within three seconds.",
          },
          objects: countsSchema,
          uploadPolicies: {
            type: "array",
            description:
              "The upload rules whose `storageTarget` is this location. While one is here, the " +
              "location cannot be removed, nor its copies cleared after a migration.",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["id", "key", "name"],
              properties: {
                id: { type: "string" },
                key: { type: "string" },
                name: { type: "string" },
              },
            },
          },
        },
      }),
    },
    unrecorded: {
      ...countsSchema,
      description: "Rows that name no location yet, per kind. Zero after an upgrade.",
    },
    migration: {
      anyOf: [{ type: "null" }, storageMigrationSchema],
      description: "The latest migration between locations; null when none was ever asked for.",
    },
  },
} as const);

export const storageMigrationResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["migration"],
  properties: { migration: storageMigrationSchema },
} as const;

export const storageMigrationListResponseSchema = {
  ...cursorPageSchema(storageMigrationSchema),
} as const;

export const storageMigrationListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...cursorQueryProperties },
} as const;

export const storageMigrationIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  // Unbounded on purpose: the router caps a segment at 512, and an id nothing has is a 404.
  properties: { id: { type: "string", minLength: 1 } },
} as const;

export const startStorageMigrationBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["source", "target"],
  properties: {
    source: { ...NAME, description: "The location the files are in now." },
    target: { ...NAME, description: "The location they move to." },
    dryRun: {
      type: "boolean",
      default: false,
      description: "Count what would move, per kind, and move nothing.",
    },
    activate: {
      type: "boolean",
      default: false,
      description:
        "Once nothing is left at the source, make the target the active location (and the " +
        "private location, and the target of each upload rule, where those named the source).",
    },
  },
} as const;

export const setWindowLocationBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["location"],
  properties: {
    location: {
      anyOf: [NAME, { type: "null" }],
      description: "A configured location other than the active one; null to turn it off.",
    },
  },
} as const;
