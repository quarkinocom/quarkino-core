import { findVisibleConversation } from "../../../repositories/helpdesk/conversation.repository.js";
import { operatorScopeIn } from "./operator-scope.js";

/**
 * Whether an operator may open a file of a conversation, as the helpdesk's
 * door to its files asks it (`helpdeskAttachmentDoor`), when the link is
 * minted and again when it is redeemed.
 *
 * The door has no request: the reader string it is handed carries what the
 * operator's scope is rebuilt from. It names the operator, the organisation
 * they ACTED in when they minted the link (not the conversation's: an overseer
 * of every organisation acting at the root is a member of the root, not of the
 * organisation whose conversation they read), and the conversation the link
 * was minted on. The scope is then rebuilt as a request of theirs acting there
 * would build it (`operatorScopeIn`), and the conversation asked through the
 * desk's one door (`findVisibleConversation`): a membership suspended, a team
 * left or an assignment taken away since the mint closes the link.
 *
 * A file on a note opens here, since a note is the desk's to read; the file
 * must be on a message of the very conversation the link names.
 */

/** The reader's id part: `<userId>:<actingOrganizationId>:<conversationId>`. Ids carry no `:`. */
export function operatorReaderId(
  userId: string,
  actingOrganizationId: string,
  conversationId: string,
): string {
  return `${userId}:${actingOrganizationId}:${conversationId}`;
}

/**
 * May the operator this id names open a file carried by messages of these
 * conversations? False for anything malformed, a scope that cannot be built,
 * and a conversation outside it.
 */
export async function operatorMayReadFile(
  readerId: string,
  carryingConversationIds: readonly string[],
): Promise<boolean> {
  const parts = readerId.split(":");
  if (parts.length !== 3 || parts.some((part) => part === "")) return false;
  const [userId, actingOrganizationId, conversationId] = parts as [string, string, string];
  if (!carryingConversationIds.includes(conversationId)) return false;
  const scope = await operatorScopeIn(userId, actingOrganizationId).catch(() => null);
  if (!scope) return false;
  return (await findVisibleConversation(scope, conversationId)) !== null;
}
