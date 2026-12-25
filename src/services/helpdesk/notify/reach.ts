import { attendingOf } from "../core/presence.service.js";
import { canSee, type ConversationAccess } from "../core/visibility.js";
import { operatorScopeIn } from "../core/operator-scope.js";

/**
 * What every helpdesk notice shares (#182 C10, moved here by #183 D8 so the
 * ticket dispatcher and the chat notices read one rule): which operators may
 * be told of a conversation, the record a delivery is about, and what a device
 * folds a conversation's pushes into.
 */

/** The record every delivery of a conversation's notice is about. */
export const originOf = (conversation: { id: string }) => ({
  type: "helpdesk_conversation",
  id: conversation.id,
});

/** What a device folds a conversation's pushes into: one notification per conversation. */
export const collapseKeyOf = (conversationId: string) => `helpdesk.${conversationId}`;

/**
 * The operators among `candidates` who may be told about this conversation:
 * not the actor, not attending it at `now`, and seeing it from its
 * organisation, as a request of theirs would (`operatorScopeIn`, then
 * `canSee`). `at` is where the conversation is after the write (an
 * assignment's new place). An operator of another organisation has no scope
 * in this one and is never among them; one of the instance's own organisation
 * reaches it only as far as their grants do.
 */
export async function reachableOperators(
  candidates: readonly string[],
  at: ConversationAccess & { id: string },
  actorId: string | null,
  now: number = Date.now(),
): Promise<string[]> {
  const unique = [...new Set(candidates)].filter((id) => id !== actorId);
  if (unique.length === 0) return [];
  const attending = new Set((await attendingOf(at.id, now)).map((a) => a.userId));
  const out: string[] = [];
  for (const userId of unique) {
    if (attending.has(userId)) continue;
    const scope = await operatorScopeIn(userId, at.organizationId);
    if (scope && canSee(scope, at)) out.push(userId);
  }
  return out;
}
