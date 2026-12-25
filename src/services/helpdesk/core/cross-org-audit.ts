import type { FastifyBaseLogger } from "fastify";
import { auditCrossOrganizationRead } from "../../authz/cross-organization.js";
import type { OperatorScope } from "./operator-scope.js";

/**
 * The audit of a helpdesk read that reached another organisation (D-011 §8.1,
 * #182 C5a), through the kernel's seam (`auditCrossOrganizationRead`).
 *
 * Only `helpdesk:oversee@all_orgs` reaches past the acting organisation, so
 * only its reads are recorded, and only when they did reach past it:
 *
 * - one conversation (its detail, its thread, a link to one of its files):
 *   when the conversation is another organisation's. The entry names it and
 *   its organisation, and `read` says which of the three it was.
 * - a list, the counts or a search (the back office's search box, #182 C13):
 *   when the scope spans every organisation, one entry per request naming the
 *   scope, never one per conversation.
 *
 * The root is no exception here, unlike the seam's general rule
 * (`widenedBeyondActingOrganization`): the helpdesk narrows the root to its
 * own conversations like any other organisation, so `all_orgs` widens a
 * read there too. A read in the acting organisation writes nothing.
 *
 * The write never fails the request: `recordAudit` swallows its own errors.
 */

const MODEL = "HelpdeskConversation";
const CONVERSATION_TARGET = "helpdesk_conversation";

export type ConversationRead = "conversation" | "messages" | "attachment";
export type WideRead = "list" | "counts" | "search";

export async function auditConversationRead(
  scope: OperatorScope,
  conversation: { id: string; organizationId: string },
  read: ConversationRead,
  logger?: FastifyBaseLogger,
): Promise<void> {
  if (conversation.organizationId === scope.orgId) return;
  await auditCrossOrganizationRead(
    {
      actorId: scope.userId,
      permission: "helpdesk_conversations.view",
      actingOrganizationId: scope.orgId,
      model: MODEL,
      target: {
        type: CONVERSATION_TARGET,
        id: conversation.id,
        organizationId: conversation.organizationId,
      },
      read,
    },
    logger,
  );
}

export async function auditWideRead(
  scope: OperatorScope,
  read: WideRead,
  logger?: FastifyBaseLogger,
): Promise<void> {
  if (!scope.allOrgs) return;
  await auditCrossOrganizationRead(
    {
      actorId: scope.userId,
      permission: "helpdesk_conversations.list",
      actingOrganizationId: scope.orgId,
      model: MODEL,
      read,
    },
    logger,
  );
}
