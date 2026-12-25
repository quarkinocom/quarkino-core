import { defineStreamKind } from "../../../modules/kernel/public/realtime.js";
import { HELPDESK_DESK_STREAM, HELPDESK_THREAD_STREAM } from "./kinds.js";

/**
 * The helpdesk's live stream kinds (#183 D7, D-011 K4, architecture §5.2–§5.4):
 * who is typing and who is looking, said to whoever has the conversation open
 * and **kept nowhere**. Not in the database, not in a topic's log: a live
 * publish has no offset, a reconnect with a cursor replays none of it, and a
 * slow reader loses a live event rather than its connection (`drop_oldest`).
 *
 * | Kind         | Topic id        | Read by                         | Its logged twin |
 * | ------------ | --------------- | ------------------------------- | --------------- |
 * | `threadLive` | conversation id | exactly who reads `thread`      | `helpdesk.thread` |
 * | `deskLive`   | conversation id | exactly who reads `desk` (§8.2) | `helpdesk.desk` |
 *
 * Each takes its twin's audience OBJECT and its twin's feature, so the two can
 * never disagree on who reads a conversation: whoever widens `mayReadThread`
 * (the widget's visitor, D3) widens `threadLive` with it, in one change.
 *
 * **The requester's side is told less**, by construction rather than by care:
 * - `typing` only from an operator's reply (`target: "reply"`), never a note's,
 *   and by display name only (`agentNamesIn`: the agent profile's name in the
 *   conversation's organisation, the name the thread's messages carry);
 * - `viewers` as display names only: no user id, no state, so a colleague
 *   writing a note shows as looking, not typing.
 *
 * The desk is told ids, for the collision warning: who else has it open, who
 * is typing, and whether into the reply or a note. A requester's typing
 * carries no id (#182 T1: a requester is named by nobody's account).
 *
 * A client lapses a `typing` it has not been told again within a few seconds,
 * and treats each `viewers` as the whole set, lapsing it after the presence
 * TTL (30 s) without another: nothing is said when a viewer's field expires.
 */

const ID = { type: "string", maxLength: 64 } as const;
const NAME = { anyOf: [{ type: "string", maxLength: 200 }, { type: "null" }] } as const;
/** More than any desk has open on one conversation at once; the schema is bounded. */
export const VIEWERS_MAX = 50;

const object = (properties: Record<string, unknown>) => ({
  type: "object",
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});

export const HELPDESK_THREAD_LIVE_STREAM = defineStreamKind({
  key: "helpdesk.threadLive",
  since: "1.0.0",
  description:
    "A requester's conversation, live and kept nowhere: whether an agent is typing a reply, and " +
    "which agents have it open, by display name only. Never a note's typing, never an id. The " +
    "topic's id is the conversation's; read by exactly who reads helpdesk.thread.",
  audience: HELPDESK_THREAD_STREAM.audience,
  ...(HELPDESK_THREAD_STREAM.feature ? { feature: HELPDESK_THREAD_STREAM.feature } : {}),
  delivery: "live",
  slowConsumer: "drop_oldest",
  events: {
    typing: object({
      side: { type: "string", enum: ["agent"] },
      active: { type: "boolean" },
      name: NAME,
    }),
    viewers: object({
      agents: { type: "array", maxItems: VIEWERS_MAX, items: object({ name: NAME }) },
    }),
  },
});

export const HELPDESK_DESK_LIVE_STREAM = defineStreamKind({
  key: "helpdesk.deskLive",
  since: "1.0.0",
  description:
    "One conversation on the operator desk, live and kept nowhere: who is typing (an operator, " +
    "into the reply or a note, or the requester) and which operators have it open, for the " +
    "collision warning. The topic's id is the conversation's; read by exactly who reads " +
    "helpdesk.desk.",
  audience: HELPDESK_DESK_STREAM.audience,
  ...(HELPDESK_DESK_STREAM.feature ? { feature: HELPDESK_DESK_STREAM.feature } : {}),
  delivery: "live",
  slowConsumer: "drop_oldest",
  events: {
    typing: object({
      side: { type: "string", enum: ["agent", "requester"] },
      // The operator's; null for the requester.
      userId: { anyOf: [ID, { type: "null" }] },
      active: { type: "boolean" },
      target: { type: "string", enum: ["reply", "note"] },
    }),
    viewers: object({
      viewing: { type: "array", maxItems: VIEWERS_MAX, items: ID },
      typing: { type: "array", maxItems: VIEWERS_MAX, items: ID },
    }),
  },
});

/** The two, as the module contributes them beside the logged four. */
export const HELPDESK_LIVE_STREAM_KINDS = [
  HELPDESK_THREAD_LIVE_STREAM,
  HELPDESK_DESK_LIVE_STREAM,
] as const;
