/** Request/response schemas for documents a person accepts (M80 T80.15). */

import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import {
  DOCUMENT_BODY_MAX_LENGTH,
  DOCUMENT_KEY_PATTERN,
} from "../../services/documents/terms.constants.js";
import { namedSchema } from "../named-schema.js";

/** No document reaches a hundred thousand versions; a number above it is not a version. */
const DOCUMENT_VERSION_MAX = 100_000;

/**
 * What `isRequired` means, once (F-208): it blocks nothing by itself. Only a route
 * that opts in with `requiresAcceptance(key)` refuses a person who has not accepted
 * the current version, and only while this is true; a document with no guarded
 * route and no `requiredAtRegistration` blocks nobody.
 */
const IS_REQUIRED_DESCRIPTION =
  "Whether a route that guards itself with this document refuses a person who has not accepted " +
  "its current version. It blocks nothing by itself: only routes that opt in with " +
  "`requiresAcceptance` ask, and turning it off opens all of them at once. Registration has its " +
  "own flag, `requiredAtRegistration`.";

const key = {
  type: "string",
  minLength: 2,
  maxLength: 64,
  pattern: DOCUMENT_KEY_PATTERN,
  examples: ["terms"],
} as const;

const bodies = {
  type: "object",
  description: 'The version\'s text per locale: `{ "en": "…", "fa": "…" }`.',
  minProperties: 1,
  maxProperties: 32,
  additionalProperties: { type: "string", minLength: 1, maxLength: DOCUMENT_BODY_MAX_LENGTH },
} as const;

const effectiveAt = {
  type: ["string", "null"],
  format: "date-time",
  description: "When the version becomes the current one. Null: when it is published.",
} as const;

export const termsKeyParamsSchema = {
  type: "object",
  required: ["key"],
  additionalProperties: false,
  properties: { key },
} as const;

export const termsVersionParamsSchema = {
  type: "object",
  required: ["key", "version"],
  additionalProperties: false,
  properties: { key, version: { type: "integer", minimum: 1, maximum: DOCUMENT_VERSION_MAX } },
} as const;

/** What the documents list can be sorted and bounded by (#544 T544.4). */
export const termsDocumentListContract = defineListContract({
  model: "TermsDocument",
  sortable: { key: "key", title: "title", createdAt: "createdAt", updatedAt: "updatedAt" },
  defaultSort: "key",
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["key", "title"],
});

export const termsListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...termsDocumentListContract.queryProperties, ...paginationQueryProperties },
} as const;

export const createTermsDocumentBodySchema = {
  type: "object",
  required: ["key", "title"],
  additionalProperties: false,
  properties: {
    key,
    title: { type: "string", minLength: 1, maxLength: 200 },
    isRequired: { type: "boolean", default: true, description: IS_REQUIRED_DESCRIPTION },
    requiredAtRegistration: {
      type: "boolean",
      default: false,
      description:
        "A new account must accept the current version: every sign-in that creates one takes it " +
        "in `acceptedDocuments` (#1377). An existing account is never refused at sign-in for it.",
    },
  },
} as const;

export const patchTermsDocumentBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    title: { type: "string", minLength: 1, maxLength: 200 },
    isRequired: { type: "boolean", description: IS_REQUIRED_DESCRIPTION },
    requiredAtRegistration: { type: "boolean" },
  },
} as const;

export const createTermsVersionBodySchema = {
  type: "object",
  required: ["bodies"],
  additionalProperties: false,
  properties: { bodies, effectiveAt },
} as const;

export const patchTermsVersionBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: { bodies, effectiveAt },
} as const;

const versionProperties = {
  id: {
    type: "string",
    description: "The version's id: what an order's `agreedTerms.versionId` names (F-522).",
  },
  version: { type: "integer" },
  state: {
    type: "string",
    enum: ["draft", "scheduled", "effective"],
    description:
      "`draft`: editable, not published. `scheduled`: published, its date not reached. " +
      "`effective`: published and its date has passed.",
  },
  isCurrent: {
    type: "boolean",
    description: "The version in force now: the effective one with the latest date.",
  },
  bodies: { type: "object", additionalProperties: { type: "string" } },
  effectiveAt: { type: ["string", "null"], format: "date-time" },
  publishedAt: { type: ["string", "null"], format: "date-time" },
  createdAt: { type: "string", format: "date-time" },
  updatedAt: { type: "string", format: "date-time" },
} as const;

export const termsVersionResponseSchema = namedSchema("TermsDocumentVersion", {
  type: "object",
  required: ["version", "state", "isCurrent", "bodies"],
  properties: versionProperties,
} as const);

const documentProperties = {
  key: { type: "string" },
  title: { type: "string" },
  isRequired: { type: "boolean", description: IS_REQUIRED_DESCRIPTION },
  requiredAtRegistration: { type: "boolean" },
  currentVersion: { type: ["integer", "null"] },
  versionCount: { type: "integer" },
  createdAt: { type: "string", format: "date-time" },
  updatedAt: { type: "string", format: "date-time" },
} as const;

export const termsDocumentResponseSchema = namedSchema("TermsDocument", {
  type: "object",
  required: ["key", "title", "isRequired", "currentVersion", "versions"],
  properties: {
    ...documentProperties,
    versions: {
      type: "array",
      items: namedSchema("TermsDocumentVersionSummary", {
        type: "object",
        properties: versionProperties,
      }),
    },
  },
} as const);

export const termsDocumentListResponseSchema = {
  type: "object",
  required: ["documents", "total", "page", "pageSize"],
  properties: {
    documents: { type: "array", items: { type: "object", properties: documentProperties } },
    ...paginationMetaProperties,
  },
} as const;

export const currentTermsDocumentResponseSchema = {
  type: "object",
  required: ["key", "title", "version", "effectiveAt", "locale", "body"],
  properties: {
    key: { type: "string" },
    title: { type: "string" },
    isRequired: { type: "boolean", description: IS_REQUIRED_DESCRIPTION },
    requiredAtRegistration: {
      type: "boolean",
      description: "A new account must accept this version at its first sign-in (#1377).",
    },
    version: { type: "integer" },
    effectiveAt: { type: "string", format: "date-time" },
    locale: {
      type: "string",
      description:
        "The locale `body` is in: the reader's where the version has it, else the instance's " +
        "fallback, else the first it has.",
    },
    availableLocales: { type: "array", items: { type: "string" } },
    body: { type: "string" },
  },
} as const;

export const myTermsDocumentsResponseSchema = {
  type: "object",
  required: ["documents"],
  properties: {
    documents: {
      type: "array",
      items: {
        type: "object",
        properties: {
          key: { type: "string" },
          title: { type: "string" },
          isRequired: { type: "boolean", description: IS_REQUIRED_DESCRIPTION },
          currentVersion: { type: "integer" },
          effectiveAt: { type: "string", format: "date-time" },
          acceptedVersion: {
            type: ["integer", "null"],
            description: "The version this person last accepted, which may be an older one.",
          },
          acceptedAt: { type: ["string", "null"], format: "date-time" },
          accepted: { type: "boolean", description: "The CURRENT version is accepted." },
          acceptanceRequired: {
            type: "boolean",
            description:
              "Required and the current version is not accepted: a guarded route refuses.",
          },
        },
      },
    },
  },
} as const;

export const acceptTermsBodySchema = {
  type: "object",
  required: ["version"],
  additionalProperties: false,
  properties: {
    version: {
      type: "integer",
      minimum: 1,
      maximum: DOCUMENT_VERSION_MAX,
      description: "The version the person was shown. It must be the current one.",
    },
  },
} as const;

export const acceptTermsResponseSchema = {
  type: "object",
  required: ["key", "version", "acceptedAt"],
  properties: {
    key: { type: "string" },
    version: { type: "integer" },
    acceptedAt: { type: "string", format: "date-time" },
  },
} as const;
