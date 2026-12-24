import type { FastifyBaseLogger } from "fastify";
import type { Prisma } from "../../../generated/prisma/client.js";
import { isUniqueViolation } from "../../../database/unique-violation.js";
import {
  accountExists,
  findDeskTicket,
  findOnBehalfConversation,
  inDeskTransaction,
  insertOnBehalfConversation,
  lockTicketVersion,
  requesterTiesTo,
  writeTicketFields,
} from "../../../repositories/helpdesk/desk-write.repository.js";
import { lockTicket } from "../../../repositories/helpdesk/ticket.repository.js";
import { ConflictError, NotFoundError, ValidationError } from "../../../utils/app-error.js";
import { AuditAction, recordAudit } from "../../audit/audit.service.js";
import { appendMessageInTransaction, type HelpdeskMessageRow } from "../core/message.service.js";
import { speaksForInstance, type OperatorScope } from "../core/operator-scope.js";
import { resolveMemberships } from "../../organization/membership.service.js";
import { noticeAppended } from "../notify/dispatcher.js";
import { publishAndMark } from "../realtime/republish.js";
import { publishTicketChanged } from "../realtime/state-events.js";
import { departmentActiveForMove } from "../../../repositories/helpdesk/routing.repository.js";
import { requestRouting } from "../routing/triggers.js";
import { applyTicketEvent, openTicket } from "./ticket.service.js";
import type { SettableStatus, TicketEvent, TicketStatus } from "./ticket-status.js";

/**
 * The operator's writes to a ticket (#182 C5b, D-011 §9.1): opening one on a
 * requester's behalf, and changing its status, priority and subject. Every
 * status move goes through C4's machine (`applyTicketEvent`); this file adds
 * what a move owes the conversation around it.
 *
 * ## What a status move owes the conversation
 *
 * An internal EVENT message, `{ type: "ticket_status", from, to }` (§6.2:
 * every transition is written on the thread). Whether the conversation is
 * open is C4's: `applyTicketEvent` closes it, in the same transaction, only
 * when the ticket moves to CLOSED (terminal, reached by `auto_close`); a
 * SOLVED ticket's conversation stays open, so a reply can reopen it. A move
 * that closed the conversation is not written on its thread, which takes no
 * message once closed.
 */

type Tx = Prisma.TransactionClient;

export interface DeskTicketEventResult {
  /** The ticket after the event, or null when the conversation has none. */
  ticket: Awaited<ReturnType<typeof findDeskTicket>>;
  /** The status move it made, if any. */
  moved: { from: TicketStatus; to: TicketStatus } | null;
  /** The EVENT message recording the move, to publish after the commit. */
  event: HelpdeskMessageRow | null;
}

/**
 * Apply an operator's ticket event in `tx` and do what the move owes the
 * conversation (above). A conversation with no ticket answers `ticket: null`
 * and changes nothing. A refused event is 409 `helpdesk.invalid_transition`
 * (`details`: `from`, `to`), which rolls the caller's transaction back.
 */
export async function applyDeskTicketEvent(
  tx: Tx,
  conversationId: string,
  event: TicketEvent,
  by: { userId: string },
): Promise<DeskTicketEventResult> {
  const before = await lockTicket(tx, conversationId);
  if (!before) return { ticket: null, moved: null, event: null };
  const outcome = await applyTicketEvent(tx, conversationId, event);
  if (!outcome) return { ticket: null, moved: null, event: null };
  if (outcome.kind === "refused") {
    const to = event.type === "set" ? event.to : (event as { setStatus?: string }).setStatus;
    throw new ConflictError({
      messageKey: "helpdesk.invalid_transition",
      params: { from: before.status, to: to ?? before.status },
    });
  }
  if (outcome.kind === "same") {
    return { ticket: await findDeskTicket(conversationId, tx), moved: null, event: null };
  }

  const moved = { from: before.status, to: outcome.t.to };
  const message =
    moved.to === "CLOSED"
      ? null
      : (
          await appendMessageInTransaction(tx, {
            conversationId,
            kind: "EVENT",
            visibility: "INTERNAL",
            author: { type: "AGENT", userId: by.userId },
            event: { type: "ticket_status", from: moved.from, to: moved.to },
            channel: "panel",
          })
        ).message;
  return { ticket: await findDeskTicket(conversationId, tx), moved, event: message };
}

/** Publish what a transaction wrote on the thread, after it committed. */
export async function publishAll(messages: readonly (HelpdeskMessageRow | null)[]) {
  for (const m of messages) if (m) await publishAndMark(m);
}

// ---------------------------------------------------------------------------
// Opening a ticket on a requester's behalf
// ---------------------------------------------------------------------------

/** The channel of a conversation an operator opened for somebody (D-011 §4.1). */
export const ON_BEHALF_CHANNEL = "agent";

export interface OnBehalfInput {
  requester: { userId: string } | { email: string; name?: string };
  subject: string;
  body: string;
  /** PUBLIC: the requester's first message, as the operator took it down. INTERNAL: a note to start with. */
  visibility: "PUBLIC" | "INTERNAL";
  priority?: "LOW" | "NORMAL" | "HIGH" | "URGENT";
  departmentId?: string;
  /** The operator's UUID for this request: a retry opens nothing more. */
  clientMessageId: string;
}

export interface OnBehalfResult {
  created: boolean;
  conversationId: string;
  ticket: NonNullable<Awaited<ReturnType<typeof findDeskTicket>>>;
}

/**
 * `POST /admin/helpdesk/tickets` (§9.1; `ticketing-technical.md` §5.3): open a
 * conversation, its ticket and its first message for a requester, in the
 * acting organisation, in one transaction.
 *
 * - The requester is an account (`userId`: for an organisation's operator,
 *   one the organisation already knows, see {@link mayOpenFor}) or a guest
 *   address (`email`, `name`). An address is never matched to an account:
 *   that would tell the operator which addresses have one, and link a
 *   person's account to a thread they did not start.
 * - A team named must be the organisation's and active.
 * - The ticket starts OPEN: an operator has acted on it (C4: `agent_acted`).
 * - Idempotent by `clientMessageId`, held as the conversation's
 *   `externalThreadId` on the `agent` channel (unique per organisation and
 *   channel, as C7 keys a form's): a retry of the same request answers the
 *   ticket it opened with `created: false`; the same key from another operator
 *   is 409 `helpdesk.message_id_taken`.
 */
export async function openTicketOnBehalf(
  scope: OperatorScope,
  input: OnBehalfInput,
  logger?: FastifyBaseLogger,
): Promise<OnBehalfResult> {
  const replay = await replayOf(scope, input.clientMessageId);
  if (replay) return replay;

  if ("userId" in input.requester && !(await mayOpenFor(scope, input.requester.userId))) {
    // One refusal for an account that does not exist and one the organisation
    // has no tie to: the answer must not say which accounts exist.
    throw new ValidationError(
      { "requester.userId": "helpdesk.requester_not_found" },
      { messageKey: "helpdesk.requester_not_found" },
    );
  }
  let written: { conversationId: string; messages: (HelpdeskMessageRow | null)[] };
  try {
    written = await inDeskTransaction(async (tx) => {
      // #182 C8: the team read under a share lock in this transaction, so a ticket
      // opened onto a team being deactivated waits for it and then refuses.
      if (
        input.departmentId &&
        !(await departmentActiveForMove(tx, scope.orgId, input.departmentId))
      ) {
        throw new ValidationError(
          { departmentId: "helpdesk.department_inactive" },
          { messageKey: "helpdesk.department_inactive" },
        );
      }
      const { id: conversationId } = await insertOnBehalfConversation(tx, {
        organizationId: scope.orgId,
        channel: ON_BEHALF_CHANNEL,
        externalThreadId: input.clientMessageId,
        requesterUserId: "userId" in input.requester ? input.requester.userId : null,
        requesterName: "email" in input.requester ? (input.requester.name ?? null) : null,
        requesterEmail: "email" in input.requester ? input.requester.email : null,
        departmentId: input.departmentId ?? null,
        createdById: scope.userId,
      });
      await openTicket(tx, {
        conversationId,
        organizationId: scope.orgId,
        subject: input.subject,
        ...(input.priority ? { priority: input.priority } : {}),
      });
      const { message } = await appendMessageInTransaction(tx, {
        conversationId,
        kind: "TEXT",
        visibility: input.visibility,
        author: { type: "AGENT", userId: scope.userId },
        body: input.body,
        channel: "panel",
        clientMessageId: input.clientMessageId,
      });
      const acted = await applyDeskTicketEvent(
        tx,
        conversationId,
        { type: "agent_acted" },
        { userId: scope.userId },
      );
      return { conversationId, messages: [message, acted.event] };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const again = await replayOf(scope, input.clientMessageId);
      if (again) return again;
    }
    throw error;
  }

  await publishAll(written.messages);
  // The opening message is the agent's: public, it is an answer to the requester.
  if (written.messages[0]) await noticeAppended(written.messages[0]);
  const ticket = (await findDeskTicket(written.conversationId))!;
  await recordAudit(
    {
      actorId: scope.userId,
      action: AuditAction.HelpdeskTicketCreated,
      targetType: "helpdesk_conversation",
      targetId: written.conversationId,
      organizationId: scope.orgId,
      metadata: {
        number: ticket.number,
        requester: "userId" in input.requester ? "account" : "guest",
        visibility: input.visibility,
        departmentId: input.departmentId ?? null,
      },
    },
    logger,
  );
  // #182 C8: opened on a team, it waits in the team's queue for routing.
  if (input.departmentId) await requestRouting({ conversationId: written.conversationId });
  return { created: true, conversationId: written.conversationId, ticket };
}

/**
 * Whether this operator may open a ticket for the account `userId` (#182 T1).
 *
 * An operator of the instance: any account that exists. An organisation's
 * operator: only a person the organisation already knows, in a way its
 * operators cannot make alone: an active membership the person accepted (an
 * accepted invitation), or a conversation of the organisation in which the
 * person wrote as the requester. Anything else, a missing account included, is
 * the same "not found", so the endpoint is no oracle over the instance's
 * accounts and cannot be used to reach a stranger by notification.
 */
async function mayOpenFor(scope: OperatorScope, userId: string): Promise<boolean> {
  if (speaksForInstance(scope)) return accountExists(userId);
  // When panel-gaps' kernel relation slot (organisation and person) lands on main, this asks it instead.
  const [ties, memberships] = await Promise.all([
    requesterTiesTo(scope.orgId, userId),
    resolveMemberships(userId),
  ]);
  if (ties.wroteHere) return true;
  const member = memberships.some(
    (m) => m.organizationId === scope.orgId && m.effective === "ACTIVE",
  );
  return member && ties.acceptedInvitation;
}

/** The ticket an earlier request with this key opened, if it was this operator's. */
async function replayOf(scope: OperatorScope, key: string): Promise<OnBehalfResult | null> {
  const earlier = await findOnBehalfConversation(scope.orgId, ON_BEHALF_CHANNEL, key);
  if (!earlier) return null;
  if (earlier.createdById !== scope.userId) {
    throw new ConflictError({ messageKey: "helpdesk.message_id_taken" });
  }
  const ticket = await findDeskTicket(earlier.id);
  if (!ticket) return null;
  return { created: false, conversationId: earlier.id, ticket };
}

// ---------------------------------------------------------------------------
// Changing a ticket
// ---------------------------------------------------------------------------

export interface TicketPatch {
  status?: SettableStatus;
  priority?: "LOW" | "NORMAL" | "HIGH" | "URGENT";
  subject?: string;
}

/**
 * Change a ticket's status, priority and subject in one transaction, for a
 * conversation the caller has resolved through their scope.
 *
 * `expectUpdatedAt` is the `If-Match` the caller read (the ticket's
 * `updatedAt`): a ticket changed since is 409 `helpdesk.conflict`, and nothing
 * is written. The bulk path passes none: it acts on the ticket as it finds it.
 *
 * The status moves through C4's machine (`set`); without one, the change is
 * still an operator acting (`agent_acted`: NEW becomes OPEN). A status the
 * machine refuses is 409 `helpdesk.invalid_transition`.
 */
export async function patchTicket(
  conversationId: string,
  patch: TicketPatch,
  by: { userId: string; organizationId: string },
  expectUpdatedAt: string | null,
  logger?: FastifyBaseLogger,
) {
  const result = await inDeskTransaction(async (tx) => {
    const version = await lockTicketVersion(tx, conversationId);
    if (!version) throw new NotFoundError({ messageKey: "helpdesk.ticket_not_found" });
    if (expectUpdatedAt !== null && version.toISOString() !== expectUpdatedAt) {
      throw new ConflictError({ messageKey: "helpdesk.conflict" });
    }
    const before = (await findDeskTicket(conversationId, tx))!;
    const fields: { subject?: string; priority?: TicketPatch["priority"] } = {};
    if (patch.subject !== undefined && patch.subject !== before.subject) {
      fields.subject = patch.subject;
    }
    if (patch.priority !== undefined && patch.priority !== before.priority) {
      fields.priority = patch.priority;
    }
    if (Object.keys(fields).length > 0) await writeTicketFields(tx, conversationId, fields);
    const applied = await applyDeskTicketEvent(
      tx,
      conversationId,
      patch.status !== undefined ? { type: "set", to: patch.status } : { type: "agent_acted" },
      { userId: by.userId },
    );
    return { before, fields, applied };
  });

  await publishAll([result.applied.event]);
  await publishTicketChanged(conversationId, {
    moved: result.applied.moved,
    fields: Object.keys(result.fields).length > 0,
  });
  const { before, fields, applied } = result;
  const changed = [
    ...Object.keys(fields),
    ...(applied.moved ? ["status"] : []),
  ] as readonly string[];
  if (changed.length > 0) {
    await recordAudit(
      {
        actorId: by.userId,
        action: AuditAction.HelpdeskTicketUpdated,
        targetType: "helpdesk_conversation",
        targetId: conversationId,
        organizationId: by.organizationId,
        metadata: {
          number: before.number,
          changed: [...changed],
          ...(applied.moved ? { status: { from: applied.moved.from, to: applied.moved.to } } : {}),
          ...(fields.priority ? { priority: { from: before.priority, to: fields.priority } } : {}),
        },
      },
      logger,
    );
  }
  return { ticket: applied.ticket! };
}
