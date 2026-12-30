/** Schemas for the customer case API (M22 T22.3). */
import { labelFilterQueryProperty } from "../labels/label.schemas.js";
import {
  actorSchema,
  OPEN_REASON,
  openValue,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";

/**
 * A case's `data`: the applicant's answers to the case form (#1096). Untyped,
 * as it was, and now saying why in the document.
 */
const caseDataSchema = openValue(OPEN_REASON.formAnswers);

/**
 * What the admin case queue can be sorted, bounded and filtered by (#560).
 *
 * The list had no contract at all: its querystring was written inline in the
 * route file, ordered by whatever the repository hard-coded, and #530's
 * strictness rule never saw it because that rule only reads `src/models`. It
 * adopts the contract here for the reason #544 gave — a contract is declared
 * once and consumed twice — and gains a sort, validated date ranges and an id
 * set as a consequence rather than as separate work.
 *
 * `ownerId` and no `createdBy`: a case belongs to the customer whose case it
 * is, and nobody keys one in on their behalf. The ASSIGNEE — the officer whose
 * desk it is on — is a third thing again, already filterable as its own
 * parameter, and deliberately not folded into `ownerId`: "whose case is this"
 * and "who is working it" are different questions and conflating them is the
 * quiet second meaning #560 exists to remove.
 */
export const caseListContract = defineListContract({
  model: "Case",
  sortable: { createdAt: "createdAt", updatedAt: "updatedAt", status: "status" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt", "updatedAt", "submittedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  ownership: { ownerId: "userId" },
  search: ["trackingCode"],
});

/** The admin case queue's full querystring — the contract plus its own filters. */
export const adminCaseListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...caseListContract.queryProperties,
    label: labelFilterQueryProperty,
    status: { type: "string", maxLength: 64 },
    contentTypeId: { type: "string", maxLength: 64 },
    assignedToId: { type: "string", maxLength: 64 },
    waiting: {
      type: "boolean",
      const: true,
      description:
        "Only cases sent in and not yet finished: the ones the menu's badge counts. Which " +
        "states finish a case is its type's own configuration.",
    },
    ...paginationQueryProperties,
  },
} as const;

export const createCaseBodySchema = {
  type: "object",
  required: ["type", "slug"],
  properties: {
    type: { type: "string" },
    slug: { type: "string" },
    data: { type: "object", additionalProperties: true },
    locale: { type: "string" },
  },
  additionalProperties: false,
} as const;

export const updateCaseBodySchema = {
  type: "object",
  required: ["data"],
  properties: { data: { type: "object", additionalProperties: true } },
  additionalProperties: false,
} as const;

export const caseIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string" } },
  additionalProperties: false,
} as const;

export const trackCaseBodySchema = {
  type: "object",
  required: ["trackingCode", "email"],
  properties: {
    trackingCode: { type: "string" },
    email: { type: "string", format: "email" },
  },
  additionalProperties: false,
} as const;

const caseSummaryProps = {
  id: { type: "string" },
  status: { type: "string" },
  trackingCode: { type: "string" },
  entryId: { type: ["string", "null"] },
  submittedAt: { type: ["string", "null"] },
  createdAt: { type: "string" },
  updatedAt: { type: "string" },
} as const;

export const caseSummarySchema = {
  type: "object",
  properties: { ...caseSummaryProps, data: caseDataSchema },
} as const;

export const caseListSchema = {
  type: "object",
  required: ["cases", "total", "page", "pageSize"],
  properties: {
    cases: { type: "array", items: { type: "object", properties: caseSummaryProps } },
    ...paginationMetaProperties,
  },
} as const;

/**
 * A `CaseEvent` reaches THREE audiences, and the differences are the point
 * (#887 W7.11). Each schema below is the net for one of them, and each was an
 * `additionalProperties: true` item map before — a `return { ...e }` away from
 * publishing the lot.
 *
 * | | `type` `toStatus` `at` | `fromStatus` | `note` | `actorId` / `actor` | `metadata` |
 * | --- | --- | --- | --- | --- | --- |
 * | public tracker (unauthenticated) | ✔ | — | — | — | — |
 * | the case's own owner | ✔ | ✔ | ✔ | — | — |
 * | the CRM | ✔ | ✔ | ✔ | ✔ | — |
 *
 * `note` is free text an officer wrote. The owner sees it because a status
 * change is explained to the person it is about; the anonymous tracker does
 * not, because a tracking code plus an address is a weaker claim than a
 * session. `metadata` reaches nobody here — the admin timeline surface
 * publishes it through its own adapter, where it is an operator's payload
 * addressed to an operator. `test/unit/case-timeline-nets.test.ts` feeds a
 * whole row through all three and asserts each drop, permanently.
 */
export const ownCaseTimelineEventSchema = {
  type: "object",
  required: ["type", "at"],
  properties: {
    type: { type: "string" },
    fromStatus: { type: ["string", "null"] },
    toStatus: { type: ["string", "null"] },
    note: { type: ["string", "null"] },
    at: { type: "string" },
  },
} as const;

export const caseDetailSchema = {
  type: "object",
  properties: {
    ...caseSummaryProps,
    /**
     * Whether the applicant may still write to this case (#888).
     *
     * Declared on BOTH detail schemas, from one predicate: an operator looking
     * at a case needs the same answer the applicant gets, and inferring it from
     * `submittedAt` is exactly the inference that made a case sent back for
     * more information unanswerable.
     */
    editableByCustomer: { type: "boolean" },
    data: caseDataSchema,
    timeline: { type: "array", items: ownCaseTimelineEventSchema },
    // `getUserCase` sends `{ total, byStatus }` — a count per document status,
    // keyed by the status, so the KEYS are the vocabulary and the counts are
    // filtered.
    documents: {
      type: "object",
      required: ["total", "byStatus"],
      properties: {
        total: { type: "integer" },
        byStatus: { type: "object", additionalProperties: { type: "integer" } },
      },
    },
  },
} as const;

// ---------------------------------------------------------------------
// The ADMIN side (#922 W7.10)
//
// 🔴 These six routes declared `{ type: "object", additionalProperties: true }`
// inline, so Fastify filtered nothing: any property the mapper returned reached
// the client. The customer side of this same surface has had declared schemas
// since M22 — the admin side simply never got them, which is what "inherited"
// means in that issue's triage.
//
// The property sets below are MEASURED, not guessed: the W7.9 response probe
// was run over the whole endpoint suite recording the key set each route
// actually sends, so declaring these removes nothing a caller receives today.
// The admin summary carries two columns the customer's does not — `assignedToId`
// and `contentTypeId` — which is why it is its own shape rather than a reuse.
// ---------------------------------------------------------------------

const adminCaseSummaryProps = {
  ...caseSummaryProps,
  assignedToId: { type: ["string", "null"] },
  // The officer working the case, in the shared representation (#545). The id
  // stays for a client that keys on it; `assignee` is what a person reads.
  assignee: actorSchema,
  contentTypeId: { type: "string" },
} as const;

/** One case, as the CRM list and the two state-changing writes return it. */
export const adminCaseSummarySchema = {
  type: "object",
  properties: adminCaseSummaryProps,
} as const;

/** The form a case's answers (`data`) are filled on. */
const caseFormSchema = {
  type: ["object", "null"],
  additionalProperties: false,
  required: ["id", "slug", "title"],
  description:
    "The form the case's type names today (`config.case.formSlug`): a case keeps none of its " +
    "own. Null when the type names none, or one of another organisation.",
  properties: {
    id: { type: "string" },
    slug: { type: "string" },
    title: { type: "string" },
  },
} as const;

/**
 * A case as the CRM LIST returns it — the summary plus four resolved lookups.
 *
 * 🔴 The list's item shape is not the summary's. `listCasesForAdminView` batches
 * the owner's and assignee's emails, the entry title and the type key over the
 * page, and a schema declaring only the summary would drop all four. The probe
 * that measured these routes records the ROOT keys and not an array item's, so
 * this one is read from the mapper — and the difference cost a red test before
 * it was, which is the cheapest possible demonstration that closing a list's
 * root protects almost nothing while its items stay open.
 */
export const adminCaseListItemSchema = {
  type: "object",
  properties: {
    ...adminCaseSummaryProps,
    ownerEmail: { type: ["string", "null"] },
    assigneeEmail: { type: ["string", "null"] },
    entryTitle: { type: ["string", "null"] },
    typeKey: { type: ["string", "null"] },
    form: caseFormSchema,
  },
} as const;

export const adminCaseListSchema = {
  type: "object",
  required: ["items", "total", "page", "pageSize"],
  properties: {
    items: { type: "array", items: adminCaseListItemSchema },
    ...paginationMetaProperties,
  },
} as const;

/** One uploaded document, as the customer and the reviewer both see it. */
export const caseDocumentSchema = {
  type: "object",
  required: ["id", "type", "status", "createdAt"],
  properties: {
    id: { type: "string" },
    type: { type: "string" },
    status: { type: "string" },
    reviewedAt: { type: ["string", "null"] },
    reviewerNote: { type: ["string", "null"] },
    createdAt: { type: "string" },
  },
} as const;

/** One timeline event, as the CRM detail composes it. */
/**
 * One movement on a case, for the CRM.
 *
 * `actor` accompanies `actorId` because a timeline is the canonical "who did
 * this" surface (#545) and a cuid does not answer it — the id stays for a
 * client that keys on it. Resolved for the whole timeline in one query by
 * `resolveAdminActors`; the ADMIN representation, so the name comes from the
 * account rather than from a user-set public profile.
 */
export const caseTimelineEventSchema = {
  type: "object",
  properties: {
    type: { type: "string" },
    fromStatus: { type: ["string", "null"] },
    toStatus: { type: ["string", "null"] },
    note: { type: ["string", "null"] },
    actorId: { type: ["string", "null"] },
    actor: actorSchema,
    at: { type: "string" },
  },
} as const;

/**
 * One case in full, for the CRM.
 *
 * 🔴 `documents` is an ARRAY here and an object — `{ total, byStatus }` — on the
 * customer's `caseDetailSchema`. Copying that schema's declaration across cost a
 * red test, and it is the shape of mistake this whole task is about: an entry in
 * a schema that describes something the mapper does not send is invisible while
 * the root is open, because nothing is checked, and becomes a dropped field the
 * moment it is closed. Read from the mapper, not from the neighbour.
 *
 * `data` stays open: it is the SUBMISSION, whose shape is the case type's and
 * therefore an operator's. That is the one genuinely open bag here, and closing
 * the root is what this task claims — a body where any property the mapper
 * returns reaches the client is a different thing from one open field.
 */
export const adminCaseDetailSchema = {
  type: "object",
  properties: {
    ...adminCaseSummaryProps,
    typeKey: { type: ["string", "null"] },
    form: caseFormSchema,
    entryTitle: { type: ["string", "null"] },
    /**
     * Whether the applicant may still write to this case (#888).
     *
     * Declared on BOTH detail schemas, from one predicate: an operator looking
     * at a case needs the same answer the applicant gets, and inferring it from
     * `submittedAt` is exactly the inference that made a case sent back for
     * more information unanswerable.
     */
    editableByCustomer: { type: "boolean" },
    data: caseDataSchema,
    // The type's configured statuses, in order — `CaseTypeConfig.statuses`, a
    // list of names. It was `items: {}` (#1096).
    statuses: { type: "array", items: { type: "string" } },
    timeline: { type: "array", items: caseTimelineEventSchema },
    documents: { type: "array", items: caseDocumentSchema },
    // 🔴 These were `owner` and `assignee` as OPEN objects carrying `{id,
    // email}`, while the LIST next door answered the same two questions as
    // `ownerEmail` and `assigneeEmail`. Two names, two shapes, one surface. The
    // detail now answers the way the list does, and `assignee` — the shared
    // actor, spread in from `adminCaseSummaryProps` above — is the identity.
    ownerEmail: { type: ["string", "null"] },
    /** The applicant's account id, so the panel links to the person (#130). */
    ownerUserId: { type: "string" },
    assigneeEmail: { type: ["string", "null"] },
  },
} as const;

/** What the customer's document list returns: the checklist and what is on it. */
export const caseDocumentListSchema = {
  type: "object",
  required: ["checklist", "documents"],
  properties: {
    checklist: {
      type: "array",
      items: {
        type: "object",
        properties: {
          key: { type: "string" },
          label: { type: "string" },
          required: { type: "boolean" },
          // `missing` when nothing has been uploaded for the type — a fifth
          // value the document rows themselves never carry.
          status: { type: "string" },
        },
      },
    },
    documents: { type: "array", items: caseDocumentSchema },
  },
} as const;

/** A short-lived download URL for one document. */
/**
 * What redeems the token {@link caseDownloadTokenSchema} carries. Not `required`:
 * a request without it is refused by the controller, with a key that names the
 * token and not with a validation error.
 */
export const caseDocumentDownloadQuerySchema = {
  type: "object",
  // What this route was sent beside the token was never refused.
  additionalProperties: true,
  properties: {
    token: {
      type: "string",
      description:
        "The `token` the download-token operation of this document answered. Needed: without one " +
        "the answer is 400 `case.download_token_required`.",
    },
  },
} as const;

/** Which document of the checklist an upload is. */
export const caseDocumentUploadQuerySchema = {
  type: "object",
  additionalProperties: true,
  properties: {
    type: {
      type: "string",
      description:
        "Which paper it is: the `type` of an entry of the case's checklist, such as `identity`. " +
        "`other` when it is left out.",
    },
  },
} as const;

export const caseDownloadTokenSchema = {
  type: "object",
  required: ["token", "expiresInSeconds"],
  properties: {
    token: { type: "string" },
    expiresInSeconds: { type: "integer" },
  },
} as const;

/**
 * What an ANONYMOUS caller may see of a case's history (#887).
 *
 * Three fields, and the two that are missing are the reason this schema exists:
 * `note` is an officer's free text about an applicant, and `actorId` names the
 * officer. Both were one `{ ...e }` away from a public page — the mapper in
 * `trackCase` was the whole of the protection, and a mapper is a thing people
 * tidy up.
 */
export const publicCaseTimelineEventSchema = {
  type: "object",
  required: ["type", "at"],
  properties: {
    type: { type: "string" },
    toStatus: { type: ["string", "null"] },
    at: { type: "string" },
  },
} as const;

export const caseTrackSchema = {
  type: "object",
  required: ["trackingCode", "status", "timeline"],
  properties: {
    trackingCode: { type: "string" },
    status: { type: "string" },
    submittedAt: { type: ["string", "null"] },
    timeline: { type: "array", items: publicCaseTimelineEventSchema },
  },
} as const;

/** One document waiting for review, in the list an officer works through (F-246). */
export const pendingCaseDocumentListSchema = {
  type: "object",
  required: ["items", "total", "page", "pageSize"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "type", "status", "createdAt"],
        properties: {
          id: { type: "string" },
          caseId: { type: ["string", "null"] },
          trackingCode: { type: ["string", "null"], description: "The case's number." },
          ownerEmail: { type: ["string", "null"], description: "The case's customer." },
          type: { type: "string" },
          status: { type: "string" },
          createdAt: { type: "string" },
        },
        additionalProperties: false,
      },
    },
    ...paginationMetaProperties,
  },
} as const;

export const pendingCaseDocumentQuerySchema = {
  type: "object",
  properties: {
    label: labelFilterQueryProperty,
    status: {
      type: "string",
      enum: ["pending", "approved", "rejected", "any"],
      default: "pending",
      description:
        "The review status to list; `any` lists every document. `pending` (the default) is the " +
        "work queue, oldest first; any other value is newest first (#129).",
    },
    ...paginationQueryProperties,
  },
  additionalProperties: false,
} as const;

/** Who a case may be given to (#349). */
export const caseAssigneeListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...paginationQueryProperties },
} as const;

export const caseAssigneeListSchema = {
  type: "object",
  additionalProperties: false,
  required: ["assignees", "total", "page", "pageSize"],
  properties: {
    assignees: { type: "array", items: actorSchema },
    ...paginationMetaProperties,
  },
} as const;
