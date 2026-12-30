import { assetScanSchema } from "../media/media.schemas.js";
import { slugParamsSchema } from "./form.schemas.js";
import { labelFilterQueryProperty } from "../labels/label.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { actorSchema, openValue } from "../common.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

export { slugParamsSchema };

const SUBMISSION_STATUSES = ["NEW", "IN_PROGRESS", "CLOSED", "ARCHIVED"] as const;

// ---- public submit ----

export const submitFormBodySchema = {
  type: "object",
  required: ["values"],
  additionalProperties: false,
  properties: {
    // Dynamic key/value answers — validated semantically against the form's
    // fields in the service, so the shape here stays open.
    values: { type: "object", additionalProperties: true },
  },
} as const;

export const submitAcceptedResponseSchema = {
  type: "object",
  properties: {
    // A cuid; a silently-dropped honeypot hit answers a random one of the same shape (F-624).
    id: { type: "string" },
    message: { type: "string" },
  },
} as const;

// A validation failure returns the shared error envelope plus a per-field map.
// ---- admin ----

export const submissionIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;

/** What the submissions (leads) list can be sorted and bounded by (#544 T544.3). */
export const submissionListContract = defineListContract({
  model: "FormSubmission",
  sortable: { createdAt: "createdAt", status: "status" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  // A submission belongs to whoever sent it, and has no operator creator —
  // nobody keys a lead in on somebody's behalf (#560). `userId` is nullable
  // here, which is right: an anonymous submission belongs to nobody and no
  // filter by owner will ever return it.
  ownership: { ownerId: "userId" },
  search: ["contactName", "contactEmail", "contactPhone"],
  searchPhones: ["contactPhone"],
});

export const listSubmissionsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...submissionListContract.queryProperties,
    // On leads the owner is the SENDER (F-450): the account that submitted the
    // form. Asking for one sender's leads narrows what the caller may already
    // read, so it needs no supervision. There is no assignee to name.
    ownerId: {
      type: "string",
      maxLength: 64,
      description:
        "Only leads sent by this account (the user id the form was submitted under; a guest's " +
        "lead belongs to nobody). Open to whoever may list leads, whoever the sender is: it " +
        "narrows what the caller may already see and never widens it. It is not a colleague's " +
        "workload: leads have no assignee.",
    },
    label: labelFilterQueryProperty,
    formSlug: { type: "string", pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$" },
    isRead: { type: "boolean" },
    status: { type: "string", enum: SUBMISSION_STATUSES },
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
} as const;

const submissionListItemSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    formSlug: { type: "string" },
    formTitle: { type: "string" },
    contactName: { type: ["string", "null"] },
    // Null when the sender gave only a phone; one of the two is always set.
    contactEmail: { type: ["string", "null"] },
    contactPhone: { type: ["string", "null"] },
    isRead: { type: "boolean" },
    status: { type: "string", enum: SUBMISSION_STATUSES },
    replyCount: { type: "integer" },
    createdAt: { type: "string" },
  },
} as const;

export const submissionListResponseSchema = {
  type: "object",
  properties: {
    submissions: { type: "array", items: submissionListItemSchema },
    page: { type: "integer" },
    pageSize: { type: "integer" },
    total: { type: "integer" },
  },
} as const;

const submissionValueSchema = namedSchema("FormSubmissionValue", {
  type: "object",
  properties: {
    key: { type: "string" },
    label: { type: "string" },
    type: { type: "string" },
    // Any JSON scalar/array — left unconstrained so fast-json-stringify passes
    // it through as-is, and marked so the document says so (#1096).
    value: openValue("an answer's type follows its field's type — text, a number, a list"),
    // Only on a FILE answer (F-222): what the file is and where an operator opens it.
    file: namedSchema("FormSubmissionFile", {
      type: ["object", "null"],
      properties: {
        assetId: { type: "string" },
        name: { type: "string" },
        mimeType: { type: "string" },
        sizeBytes: { type: "integer" },
        downloadUrl: { type: "string" },
        scan: assetScanSchema,
      },
    }),
  },
} as const);

export const submissionFileParamsSchema = {
  type: "object",
  required: ["id", "assetId"],
  properties: { id: { type: "string", minLength: 1 }, assetId: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;

const submissionReplySchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    body: { type: "string" },
    adminEmail: { type: ["string", "null"] },
    /**
     * When the notifier was HANDED this reply — not when it arrived (#915).
     *
     * It was called `emailedAt` and it always held this value; the name made a
     * claim the code could not keep, because `notify()` swallows by design and
     * nothing corrected the stamp afterwards. The three fields below are what
     * the old name was pretending to be.
     */
    queuedAt: { type: ["string", "null"] },
    deliveredAt: { type: ["string", "null"] },
    deliveryState: { type: ["string", "null"], enum: ["queued", "delivered", "failed", null] },
    deliveryError: { type: ["string", "null"] },
    createdAt: { type: "string" },
  },
} as const;

const submissionDetailSchema = namedSchema("FormSubmission", {
  type: "object",
  properties: {
    id: { type: "string" },
    formSlug: { type: "string" },
    formTitle: { type: "string" },
    userId: { type: ["string", "null"] },
    // Beside the id (#545). `contactName`/`contactEmail` are what the SUBMITTER
    // typed into the form; `user` is the account it was submitted from, and the
    // two are not the same question.
    user: actorSchema,
    contactName: { type: ["string", "null"] },
    // Null when the sender gave only a phone: a reply cannot then be emailed.
    contactEmail: { type: ["string", "null"] },
    contactPhone: { type: ["string", "null"] },
    values: { type: "array", items: submissionValueSchema },
    isRead: { type: "boolean" },
    status: { type: "string", enum: SUBMISSION_STATUSES },
    createdAt: { type: "string" },
    replies: { type: "array", items: submissionReplySchema },
  },
} as const);

export const submissionDetailResponseSchema = {
  type: "object",
  properties: { submission: submissionDetailSchema },
} as const;

export const markReadBodySchema = {
  type: "object",
  required: ["isRead"],
  additionalProperties: false,
  properties: { isRead: { type: "boolean" } },
} as const;

export const statusUpdateBodySchema = {
  type: "object",
  required: ["status"],
  additionalProperties: false,
  properties: { status: { type: "string", enum: SUBMISSION_STATUSES } },
} as const;

export const replyBodySchema = {
  type: "object",
  required: ["body"],
  additionalProperties: false,
  properties: { body: { type: "string", minLength: 1, maxLength: 5000 } },
} as const;
