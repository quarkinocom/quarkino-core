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
        "take a chat now: ONLINE, present, able to work it there and under their own limit.",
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
