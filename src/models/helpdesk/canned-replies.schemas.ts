/**
 * An organisation's canned replies (#182 C11, `ticketing-technical.md` §2.10,
 * §5.3): `/admin/helpdesk/canned-replies`.
 *
 * A reply's `body` is per locale (`{ "en": "…", "fa": "…" }`), plain text, with
 * the placeholders `{{requester.name}}`, `{{agent.name}}` and
 * `{{conversation.number}}`, which a send that names the reply fills from the
 * conversation (`POST …/messages` with `cannedReplyId`).
 */
import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { HELPDESK_MESSAGE_BODY_MAX } from "../../services/helpdesk/core/message.service.js";
import { namedSchema } from "../named-schema.js";

const ID = { type: "string", minLength: 1, maxLength: 64 } as const;
const dateTime = { type: "string", format: "date-time" } as const;

/** What the composer's `/` finds a reply by. */
export const CANNED_SHORTCUT_PATTERN = "^[a-z0-9_-]{1,32}$";

const shortcut = {
  type: "string",
  minLength: 1,
  maxLength: 32,
  pattern: CANNED_SHORTCUT_PATTERN,
  description:
    "Lower case, digits, `_` and `-`; 1–32 characters. Unique per operator, and among the organisation's shared replies.",
} as const;
const title = { type: "string", minLength: 1, maxLength: 120 } as const;
const body = {
  type: "object",
  description:
    "The text per locale (`en`, `fa`, …), plain text, at least one. Placeholders: " +
    "`{{requester.name}}` (the name the conversation holds), `{{agent.name}}` (the sender's) and " +
    "`{{conversation.number}}` (its ticket's number); any other `{{…}}` is sent as written.",
  minProperties: 1,
  maxProperties: 10,
  propertyNames: { pattern: "^[a-z]{2,3}(-[A-Z]{2})?$" },
  additionalProperties: { type: "string", minLength: 1, maxLength: HELPDESK_MESSAGE_BODY_MAX },
} as const;

/** What the list can be sorted and searched by (`docs/list-contract.md`). */
export const cannedReplyListContract = defineListContract({
  model: "HelpdeskCannedReply",
  sortable: { shortcut: "shortcut", title: "title", updatedAt: "updatedAt" },
  defaultSort: "shortcut",
  dateRanges: [],
  search: ["shortcut", "title"],
});

export const cannedReplySchema = namedSchema("HelpdeskCannedReply", {
  type: "object",
  additionalProperties: false,
  required: [
    "id",
    "shared",
    "departmentId",
    "shortcut",
    "title",
    "body",
    "editable",
    "createdAt",
    "updatedAt",
  ],
  properties: {
    id: { type: "string" },
    shared: {
      type: "boolean",
      description:
        "False: the caller's own. True: the organisation's, or a team's (`departmentId`).",
    },
    departmentId: { type: ["string", "null"] },
    shortcut: { type: "string" },
    title: { type: "string" },
    body: { type: "object", additionalProperties: { type: "string" } },
    editable: {
      type: "boolean",
      description:
        "Whether the caller may change and delete it: their own with `helpdesk:work`, a shared one with `helpdesk:configure`.",
    },
    createdAt: dateTime,
    updatedAt: dateTime,
  },
} as const);

export const cannedReplyResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["cannedReply"],
  properties: { cannedReply: cannedReplySchema },
} as const;

export const cannedReplyListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...cannedReplyListContract.queryProperties,
    ...paginationQueryProperties,
    kind: {
      type: "string",
      enum: ["personal", "shared"],
      description: "`personal`: the caller's own. `shared`: the organisation's and its teams'.",
    },
    departmentId: ID,
  },
} as const;

export const cannedReplyListResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["cannedReplies", "total", "page", "pageSize"],
  properties: {
    cannedReplies: { type: "array", items: cannedReplySchema },
    ...paginationMetaProperties,
  },
} as const;

export const cannedReplyParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: ID },
} as const;

export const createCannedReplyBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["shortcut", "title", "body"],
  properties: {
    shortcut,
    title,
    body,
    shared: {
      type: "boolean",
      default: false,
      description:
        "True: the organisation's (`helpdesk:configure`). False: the caller's own (`helpdesk:work`).",
    },
    departmentId: { ...ID, description: "A shared reply only: limited to this active team." },
  },
} as const;

export const patchCannedReplyBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    shortcut,
    title,
    body,
    departmentId: {
      type: ["string", "null"],
      minLength: 1,
      maxLength: 64,
      description: "A shared reply only: a team, or null for the whole organisation.",
    },
  },
} as const;
