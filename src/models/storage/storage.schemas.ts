/**
 * The panel's storage surface (#158, ADR D-010). No schema here has a field
 * for a credential in a RESPONSE: a location says only that one is set, and a
 * fingerprint of its access key id.
 */

const NAME = { type: "string", maxLength: 31, pattern: "^[a-z][a-z0-9_]{0,30}$" } as const;
const URL_FIELD = { type: "string", minLength: 8, maxLength: 512 } as const;

export const storageLocationNameParamsSchema = {
  type: "object",
  required: ["name"],
  additionalProperties: false,
  properties: { name: { type: "string", maxLength: 64 } },
} as const;

export const storageLocationSchema = {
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
} as const;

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

const countsSchema = {
  type: "object",
  additionalProperties: { type: "integer" },
  description: "Stored objects per kind, by table: assets, upload_grants, transfer_jobs, ...",
} as const;

export const storageStatusResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "activeLocation",
    "privateLocation",
    "privateLocationSet",
    "environmentLocation",
    "fallbackLocation",
    "mirrorLocation",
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
    locations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "source", "kind", "isPublic", "reachable", "objects"],
        properties: {
          name: { type: "string" },
          source: { type: "string", enum: ["panel", "environment"] },
          kind: { type: "string", enum: ["disk", "s3"] },
          isPublic: { type: "boolean" },
          reachable: {
            type: "boolean",
            description: "A canary object answered within three seconds.",
          },
          objects: countsSchema,
        },
      },
    },
    unrecorded: {
      ...countsSchema,
      description: "Rows that name no location yet, per kind. Zero after an upgrade.",
    },
    migration: {
      type: "null",
      description:
        "The latest migration between locations. Always null until migrations ship (#158, part 4).",
    },
  },
} as const;
