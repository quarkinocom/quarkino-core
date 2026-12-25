import { openResponse, paginationQueryProperties } from "../common.schemas.js";
import { SEARCH_MAX_CHARS } from "../../utils/list-query.js";

/**
 * The people of one organisation (#222), as `/admin/people` answers them.
 *
 * 🔒 Nothing here is read from the account except the name. A field of the
 * account (its address, its phone, its status, when it signed up or in) never
 * goes in: the operators who read this may not see it, and the page of those who
 * may is `/admin/users`.
 */
const nullableString = { type: ["string", "null"] } as const;
const time = { type: "string", format: "date-time" } as const;

const personSchema = {
  type: "object",
  required: [
    "id",
    "firstName",
    "lastName",
    "email",
    "phone",
    "firstRelationAt",
    "lastRelationAt",
    "relations",
    "summaries",
  ],
  properties: {
    id: { type: "string" },
    firstName: nullableString,
    lastName: nullableString,
    email: {
      ...nullableString,
      description:
        "The newest address this organisation's own records hold for them: an order, a form, a " +
        "ticket, or what an operator typed when entering them. Null where none holds one. Never " +
        "the account's own, which may differ.",
    },
    phone: { ...nullableString, description: "The newest phone, as `email` is." },
    firstRelationAt: {
      ...time,
      description: "When they first did something here: a customer since. Not their sign-up date.",
    },
    lastRelationAt: time,
    relations: {
      type: "array",
      description: "What ties them to this organisation, by the key of the module that says so.",
      items: {
        type: "object",
        required: ["key", "firstAt", "lastAt"],
        properties: {
          key: {
            type: "string",
            description:
              "`commerce.orders`, `commerce.reservations`, `engagement.submissions`, " +
              "`engagement.cases`, `engagement.posts`, `helpdesk.messages`, `kernel.members`, " +
              "`kernel.introductions` (entered here as a new account), or another module's.",
          },
          firstAt: time,
          lastAt: time,
        },
      },
    },
    summaries: openResponse(
      "What the modules say about this person in this organisation, by the module's key, each " +
        "only for an operator who may read the page it comes from: `commerce.orders`.",
    ),
  },
} as const;

export const PEOPLE_SORTS = ["name", "-name", "lastRelationAt", "-lastRelationAt"] as const;

export const peopleListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...paginationQueryProperties,
    q: {
      type: "string",
      maxLength: SEARCH_MAX_CHARS,
      description: "Matches the name, and the email and phone this organisation's records hold.",
    },
    sort: { type: "string", enum: PEOPLE_SORTS, default: "-lastRelationAt" },
  },
} as const;

export const peopleListResponseSchema = {
  type: "object",
  required: ["people", "total", "page", "pageSize"],
  properties: {
    people: { type: "array", items: personSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

export const personResponseSchema = {
  type: "object",
  required: ["person"],
  properties: { person: personSchema },
} as const;

export const personParamsSchema = {
  type: "object",
  required: ["id"],
  additionalProperties: false,
  properties: { id: { type: "string", maxLength: 64 } },
} as const;
