/**
 * Division packs, as the admin API answers them. A pack's own fields come from
 * its file; `install` is this instance's record of it, null until asked for.
 */

export const divisionPackKeyParamsSchema = {
  type: "object",
  required: ["key"],
  additionalProperties: false,
  properties: {
    key: { type: "string", minLength: 1, maxLength: 64, pattern: "^[a-z][a-z0-9-]*$" },
  },
} as const;

export const divisionPackUninstallQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    dryRun: {
      type: "boolean",
      default: false,
      description: "Answer 200 with what uninstalling would delete and retire, and change nothing.",
    },
  },
} as const;

const installSchema = {
  type: ["object", "null"],
  additionalProperties: false,
  required: [
    "version",
    "status",
    "rowCount",
    "error",
    "installedAt",
    "updatedAt",
    "updateAvailable",
  ],
  properties: {
    version: { type: ["string", "null"], description: "The version last applied in full." },
    status: { type: "string", enum: ["INSTALLING", "INSTALLED", "FAILED", "UNINSTALLING"] },
    rowCount: { type: "integer", description: "The pack's places in the tree after the last job." },
    error: { type: ["string", "null"], description: "Why the last job failed." },
    installedAt: { type: ["string", "null"], format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
    updateAvailable: {
      type: "boolean",
      description: "The image carries another version than the one installed.",
    },
  },
} as const;

const packProperties = {
  key: { type: "string" },
  title: { type: "string", description: "In the request's language, else English." },
  description: { type: "string" },
  country: { type: "string", description: "ISO 3166-1 alpha-2." },
  levels: {
    type: "array",
    items: { type: "string", enum: ["PROVINCE", "CITY", "TOWN", "NEIGHBOURHOOD"] },
  },
  requires: { type: "array", items: { type: "string" }, description: "Packs to install first." },
  license: { type: "string", description: "SPDX identifier." },
  attribution: { type: ["string", "null"], description: "The line the licence asks to show." },
  sources: {
    type: "array",
    items: {
      type: "object",
      additionalProperties: false,
      required: ["name", "url", "license", "retrieved"],
      properties: {
        name: { type: "string" },
        url: { type: "string" },
        license: { type: "string" },
        retrieved: { type: "string", description: "The day the data was read, YYYY-MM-DD." },
      },
    },
  },
  version: { type: "string", description: "The version this image carries." },
  rowCount: { type: "integer", description: "Places in the pack's file." },
  install: installSchema,
} as const;

const packRequired = Object.keys(packProperties);

export const divisionPackSchema = {
  type: "object",
  additionalProperties: false,
  required: packRequired,
  properties: packProperties,
} as const;

export const divisionPackListResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["items"],
  properties: { items: { type: "array", items: divisionPackSchema } },
} as const;

export const divisionPackDetailResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: [...packRequired, "inTree"],
  properties: {
    ...packProperties,
    inTree: {
      type: "object",
      additionalProperties: false,
      required: ["total", "retired"],
      properties: { total: { type: "integer" }, retired: { type: "integer" } },
    },
  },
} as const;

export const divisionPackRemovalResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["deleted", "retired", "because", "namesKept"],
  properties: {
    deleted: { type: "integer", description: "Places nothing needs, which are deleted." },
    namesKept: {
      type: "integer",
      description:
        "The country's existing provinces the pack named. They are not the pack's, so they stay, and so do the names this pack gave them.",
    },
    retired: {
      type: "integer",
      description:
        "Places something still needs, which are retired instead, with the pack's places above them.",
    },
    because: {
      type: "object",
      additionalProperties: false,
      required: ["address", "shippingZone", "promotion", "placeBelow"],
      properties: {
        address: { type: "integer", description: "Places an address names." },
        shippingZone: { type: "integer", description: "Places a shipping zone lists." },
        promotion: { type: "integer", description: "Places a promotion's rule names." },
        placeBelow: {
          type: "integer",
          description: "Places of no pack, made under one of this pack's.",
        },
      },
    },
  },
} as const;
