import { TICKET_PRIORITIES } from "./admin-conversations.schemas.js";

/**
 * The bodies of the operator's chat writes (#183 D6, `livechat-technical.md`
 * §3.2): transfer and conversion. The end takes no body. Each answers the
 * conversation as `GET /admin/helpdesk/conversations/{id}` does.
 */

const ID = { type: "string", minLength: 1, maxLength: 64 } as const;

export const transferBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    toAgentId: {
      ...ID,
      description:
        "The agent who takes the chat; with `toDepartmentId`, in that team. They must be able to " +
        "take a chat now: ONLINE, present, able to work it there and under their chat limit " +
        "(their own, else that team's, else 3).",
    },
    toDepartmentId: {
      ...ID,
      description:
        "The team it goes to. Alone, the chat waits in that team's queue, unowned, and is routed; " +
        "somebody on the team other than the caller must be able to take a chat now.",
    },
    note: {
      type: "string",
      minLength: 1,
      maxLength: 2000,
      description: "Why, for the next agent: written on the thread (internal), never audited.",
    },
  },
  required: ["note"],
  anyOf: [{ required: ["toAgentId"] }, { required: ["toDepartmentId"] }],
} as const;

export const convertBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    subject: { type: "string", minLength: 1, maxLength: 250 },
    priority: { type: "string", enum: [...TICKET_PRIORITIES] },
  },
  required: ["subject"],
} as const;

const NULLABLE_ID = { type: ["string", "null"], minLength: 1, maxLength: 64 } as const;

/**
 * What a transfer answers: where the chat is now. Not the conversation's
 * detail, which the caller may no longer see once it went to a team they are
 * not on.
 */
export const transferResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["transfer"],
  properties: {
    transfer: {
      type: "object",
      additionalProperties: false,
      required: ["conversationId", "to", "assigneeId", "departmentId", "sessionState", "changed"],
      properties: {
        conversationId: ID,
        to: { type: "string", enum: ["agent", "department"] },
        assigneeId: NULLABLE_ID,
        departmentId: NULLABLE_ID,
        sessionState: { type: "string", enum: ["QUEUED", "OFFERED", "ACTIVE", "ENDED"] },
        changed: {
          type: "boolean",
          description: "False: it already was where it was asked to go, and nothing was written.",
        },
      },
    },
  },
} as const;
