import type { HelpdeskMessageRow } from "../../../repositories/helpdesk/message.repository.js";
import { findConversationSnapshot } from "../../../repositories/helpdesk/realtime.repository.js";
import {
  anySwitchedOn,
  deliver,
  deskMessage,
  summaries,
  threadMessage,
  type Said,
} from "./events.js";
import { HELPDESK_STREAM_KINDS } from "./kinds.js";

/**
 * What became of one message's realtime publish (D-011 §5.6):
 *
 * - `published`: the layer took it;
 * - `skipped`: nobody is to be told (no kind, the feature is off, too old), and
 *   it never will be, so it counts as done;
 * - `failed`: the layer could not take it now; the republish sweep tries again.
 */
export type PublishOutcome = "published" | "skipped" | "failed";

/**
 * Publish one message to the conversation's realtime topics (#182 C9, D-011
 * §5.4 and §5.6), after the append committed it; the `helpdesk.republish`
 * sweep calls it again for a row this did not stamp.
 *
 * 1. The realtime layer and the kinds' feature are asked first: with either
 *    switched off nothing is read or published, and the answer is `skipped`
 *    (the row is stamped; REST catches a later reader up).
 * 2. Otherwise, with `strict`, it says:
 *    - `desk.message`, every message, to the operators who can see it;
 *    - `thread.message`, a PUBLIC TEXT message only, to its requester;
 *    - the conversation's summaries: `queue.conversation` on the queue it is
 *      in, and `agent.conversation` on its assignee's topic.
 * 3. A store that cannot be reached is `failed` (the sweep retries it); an
 *    event the layer refuses as invalid is logged as a bug and the row is
 *    stamped, never retried (`deliver`).
 */
export async function publishMessage(message: HelpdeskMessageRow): Promise<PublishOutcome> {
  if (!(await anySwitchedOn(HELPDESK_STREAM_KINDS))) return "skipped";
  const conversation = await findConversationSnapshot(message.conversationId);
  if (!conversation) return "skipped";
  const thread = await threadMessage(message, conversation.organizationId);
  const said: Said[] = [
    await deskMessage(message),
    ...(thread ? [thread] : []),
    ...summaries(conversation),
  ];
  return deliver(said, true);
}

/** One operator's attention on a conversation, as `POST …/presence` set it (D-011 §5.5). */
export interface PresenceChange {
  conversationId: string;
  organizationId: string;
  userId: string;
  state: "viewing" | "typing" | "left";
}

/**
 * Tell the conversation's other operators who is looking at it (#182 C5a
 * seam): the `viewers` event of the live desk kind, `helpdesk.deskLive`. That
 * kind is D7's and not declared yet, so this is `skipped`; D7 fills it in,
 * publishing without `strict` as typing and viewers are published (a no-op
 * when off).
 */
export function publishPresence(_change: PresenceChange): Promise<PublishOutcome> {
  return Promise.resolve("skipped");
}
