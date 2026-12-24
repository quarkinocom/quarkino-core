import type { FastifyBaseLogger } from "fastify";
import type { Prisma } from "../../../generated/prisma/client.js";
import {
  inDeskTransaction,
  lockDeskConversation,
  moveAssignment,
  type LockedDeskConversation,
} from "../../../repositories/helpdesk/desk-write.repository.js";
import { ConflictError, NotFoundError, ValidationError } from "../../../utils/app-error.js";
import { AuditAction, recordAudit } from "../../audit/audit.service.js";
import { resolveScopedCapabilities } from "../../authz/capability-resolver.js";
import { pickActingOrganization } from "../../organization/acting-organization.js";
import { resolveMemberships } from "../../organization/membership.service.js";
import { appendMessageInTransaction, type HelpdeskMessageRow } from "../core/message.service.js";
import { operatorScopeFor, type OperatorScope } from "../core/operator-scope.js";
import { publishAndMark } from "../realtime/republish.js";
import { departmentActiveForMove } from "../../../repositories/helpdesk/routing.repository.js";
import { requestRouting } from "./triggers.js";

/**
 * Who owns a conversation, and which team holds it (#182 C5b, D-011 §4.2,
 * `ticketing-technical.md` §4): the ONE writer of `assigneeId` and of a
 * conversation's move between departments. The operator desk calls it for a
 * claim, a release and an assignment; routing (C8) calls it to hand a
 * conversation out and to take one back from somebody who left. Neither writes
 * `assigneeId` itself.
 *
 * ## What every function does
 *
 * 1. One transaction: the caller's `tx`, or one of its own when `tx` is
 *    undefined. The conversation's row is locked first (`FOR UPDATE`), so
 *    every desk write and every append on it queue in one line.
 * 2. The precondition is read under the lock AND carried into the write
 *    (`UPDATE … WHERE assignee_id = <what was read>`): of two claims on one
 *    unassigned conversation, one writes and the other is 409
 *    `helpdesk.already_claimed`.
 * 3. A move that changes something is recorded on the conversation as an
 *    internal EVENT message (`{ type: "assignment", how, from, to, note }`),
 *    through C3's append in the same transaction, and audited.
 * 4. A move that changes nothing (a claim by the current owner, an assignment
 *    to where it already is) writes nothing, and says so (`changed: false`).
 *
 * ## The caller's own transaction
 *
 * With `tx` given, nothing outside it happens here: the event message is
 * committed with the caller's work, and the caller passes the returned move to
 * {@link settleMove} AFTER its commit, which publishes the message (C3's
 * outbox; the republish sweep takes it if that publish fails) and writes the
 * audit entry. Without `tx`, the function settles its own move.
 *
 * ## What it does not decide
 *
 * Whether THIS operator may claim, release or assign: the desk asks that
 * (`helpdesk:work`, `helpdesk:assign`, the conversation being within their
 * scope) before it calls here. What it does decide is whether the move is
 * possible at all: a closed conversation takes no move from an operator, a
 * department must be the organisation's and active, and an assignee must be
 * able to work it.
 */

type Tx = Prisma.TransactionClient;

/** Who moves it: an operator, or the system (routing, the departed-member sweep). */
export type AssignmentActor = { userId: string } | "system";

export interface AssignmentPlace {
  assigneeId: string | null;
  departmentId: string | null;
}

export type AssignmentHow = "claim" | "release" | "assign" | "unassign";

export interface AssignmentMove {
  conversationId: string;
  organizationId: string;
  how: AssignmentHow;
  by: AssignmentActor;
  from: AssignmentPlace;
  to: AssignmentPlace;
  /** False: it already was where it was asked to be, and nothing was written. */
  changed: boolean;
  /** Whether a note came with it (the note itself is in the event message, never the audit). */
  noted: boolean;
  /** The internal EVENT message recording it; null when nothing moved, or a closed conversation was moved by the system. */
  event: HelpdeskMessageRow | null;
}

export interface AssignInput {
  /** The new owner; `null` takes the owner away; absent keeps it (or clears it, see below). */
  assigneeId?: string | null;
  /** The new team; `null` makes it unrouted; absent keeps it. */
  departmentId?: string | null;
  by: AssignmentActor;
  /**
   * Why. Required from an operator when the team changes (a transfer tells the
   * next team what it is getting); kept in the event message, never audited.
   */
  note?: string;
  /** Routing's hand-out: only if nobody owns it yet, else 409 `helpdesk.already_claimed`. */
  onlyIfUnassigned?: boolean;
}

const MOVE_ACTION: Record<AssignmentHow, (typeof AuditAction)[keyof typeof AuditAction]> = {
  claim: AuditAction.HelpdeskConversationClaimed,
  release: AuditAction.HelpdeskConversationReleased,
  unassign: AuditAction.HelpdeskConversationReleased,
  assign: AuditAction.HelpdeskConversationAssigned,
};

const notFound = () => new NotFoundError({ messageKey: "helpdesk.conversation_not_found" });
const claimLost = () => new ConflictError({ messageKey: "helpdesk.already_claimed" });

/** Run `work` in `tx`, or in a transaction of its own that settles the move after it commits. */
async function inMove(
  tx: Tx | undefined,
  work: (tx: Tx) => Promise<AssignmentMove>,
  logger?: FastifyBaseLogger,
): Promise<AssignmentMove> {
  if (tx) return work(tx);
  return settleMove(await inDeskTransaction(work), logger);
}

async function locked(tx: Tx, conversationId: string): Promise<LockedDeskConversation> {
  const conversation = await lockDeskConversation(tx, conversationId);
  if (!conversation) throw notFound();
  return conversation;
}

/** An operator moves nothing on a closed conversation; the system may (an owner who left). */
function assertMovable(conversation: LockedDeskConversation, by: AssignmentActor): void {
  if (!conversation.isOpen && by !== "system") {
    throw new ConflictError({ messageKey: "helpdesk.closed_read_only" });
  }
}

const samePlace = (a: AssignmentPlace, b: AssignmentPlace) =>
  a.assigneeId === b.assigneeId && a.departmentId === b.departmentId;

/**
 * Write the move under the precondition read with the lock, and record it.
 * `expect` is the assignee the write requires still to be there.
 */
async function writeMove(
  tx: Tx,
  conversation: LockedDeskConversation,
  how: AssignmentHow,
  by: AssignmentActor,
  to: AssignmentPlace,
  note: string | undefined,
): Promise<AssignmentMove> {
  const from: AssignmentPlace = {
    assigneeId: conversation.assigneeId,
    departmentId: conversation.departmentId,
  };
  const move: AssignmentMove = {
    conversationId: conversation.id,
    organizationId: conversation.organizationId,
    how,
    by,
    from,
    to,
    changed: false,
    noted: note !== undefined && note.length > 0,
    event: null,
  };
  if (samePlace(from, to)) return move;
  if (!(await moveAssignment(tx, conversation.id, to, conversation.assigneeId))) {
    throw claimLost();
  }
  move.changed = true;
  if (conversation.isOpen) {
    const { message } = await appendMessageInTransaction(tx, {
      conversationId: conversation.id,
      kind: "EVENT",
      visibility: "INTERNAL",
      author: by === "system" ? { type: "SYSTEM" } : { type: "AGENT", userId: by.userId },
      event: {
        type: "assignment",
        how,
        from: { ...from },
        to: { ...to },
        ...(move.noted ? { note } : {}),
      },
      channel: by === "system" ? "system" : "panel",
    });
    move.event = message;
  }
  return move;
}

/**
 * After the transaction that made the move has committed: publish its event
 * message and audit it. A move that changed nothing is neither.
 */
export async function settleMove(
  move: AssignmentMove,
  logger?: FastifyBaseLogger,
): Promise<AssignmentMove> {
  if (!move.changed) return move;
  const event = move.event ? await publishAndMark(move.event) : null;
  await recordAudit(
    {
      actorId: move.by === "system" ? null : move.by.userId,
      action: MOVE_ACTION[move.how],
      targetType: "helpdesk_conversation",
      targetId: move.conversationId,
      organizationId: move.organizationId,
      metadata: {
        how: move.how,
        by: move.by === "system" ? "system" : "operator",
        from: { ...move.from },
        to: { ...move.to },
        noted: move.noted,
      },
    },
    logger,
  );
  // #182 C8: a conversation back in a team's queue is routed again, not to whoever gave it back.
  if (move.to.assigneeId === null && move.to.departmentId !== null) {
    await requestRouting({
      conversationId: move.conversationId,
      ...(move.from.assigneeId ? { notTo: move.from.assigneeId } : {}),
    });
  }
  return { ...move, event };
}

/**
 * What one account may do in one organisation, resolved as a request of theirs
 * acting there would be: null when they hold no active membership there.
 */
export async function operatorScopeIn(
  userId: string,
  organizationId: string,
): Promise<OperatorScope | null> {
  const [globalScoped, memberships] = await Promise.all([
    resolveScopedCapabilities(userId),
    resolveMemberships(userId),
  ]);
  const membership = memberships.find(
    (m) => m.organizationId === organizationId && m.effective === "ACTIVE",
  );
  if (!membership) return null;
  const acting = pickActingOrganization(membership.organizationKey, memberships);
  return operatorScopeFor(userId, acting, globalScoped);
}

/**
 * Whether `userId` can work a conversation of `organizationId` held by
 * `departmentId`: `helpdesk:work` there, and a member of that team when it has
 * one (`ticketing-technical.md` §10, `helpdesk.assignee_not_eligible`).
 */
export async function canWorkIn(
  userId: string,
  organizationId: string,
  departmentId: string | null,
): Promise<boolean> {
  const scope = await operatorScopeIn(userId, organizationId);
  if (!scope?.work) return false;
  return departmentId === null || scope.departmentIds.includes(departmentId);
}

/**
 * Take an unassigned conversation (D-011 §9.1, `POST …/claim`). Lost to
 * somebody who took it first: 409 `helpdesk.already_claimed`. A claim by its
 * current owner changes nothing.
 */
export function claim(
  tx: Tx | undefined,
  conversationId: string,
  input: { by: { userId: string } },
  logger?: FastifyBaseLogger,
): Promise<AssignmentMove> {
  return inMove(
    tx,
    async (t) => {
      const conversation = await locked(t, conversationId);
      assertMovable(conversation, input.by);
      if (conversation.assigneeId !== null && conversation.assigneeId !== input.by.userId) {
        throw claimLost();
      }
      return writeMove(
        t,
        conversation,
        "claim",
        input.by,
        { assigneeId: input.by.userId, departmentId: conversation.departmentId },
        undefined,
      );
    },
    logger,
  );
}

/**
 * Give one's own conversation back to its team's queue (`POST …/release`).
 * Somebody else's is 409 `helpdesk.not_assigned_to_you`: taking another
 * person's away is {@link unassign}, which the desk allows `helpdesk:assign`.
 */
export function release(
  tx: Tx | undefined,
  conversationId: string,
  input: { by: { userId: string }; note?: string },
  logger?: FastifyBaseLogger,
): Promise<AssignmentMove> {
  return inMove(
    tx,
    async (t) => {
      const conversation = await locked(t, conversationId);
      assertMovable(conversation, input.by);
      if (conversation.assigneeId !== input.by.userId) {
        throw new ConflictError({ messageKey: "helpdesk.not_assigned_to_you" });
      }
      return writeMove(
        t,
        conversation,
        "release",
        input.by,
        { assigneeId: null, departmentId: conversation.departmentId },
        input.note,
      );
    },
    logger,
  );
}

/**
 * Take the conversation from whoever owns it, back to its team's queue: an
 * operator with `helpdesk:assign`, or the system (C8's sweep of an owner who
 * can no longer work it). Unowned already: nothing changes.
 */
export function unassign(
  tx: Tx | undefined,
  conversationId: string,
  input: { by: AssignmentActor; note?: string },
  logger?: FastifyBaseLogger,
): Promise<AssignmentMove> {
  return inMove(
    tx,
    async (t) => {
      const conversation = await locked(t, conversationId);
      assertMovable(conversation, input.by);
      return writeMove(
        t,
        conversation,
        "unassign",
        input.by,
        { assigneeId: null, departmentId: conversation.departmentId },
        input.note,
      );
    },
    logger,
  );
}

/**
     * #182 C8: release only from this owner, read under the row lock. Somebody
     * else's by then (reassigned since the caller read it) is left alone, and
     * the move says it changed nothing.
     */
    onlyIfAssigneeIs?: string;
  },
  logger?: FastifyBaseLogger,
): Promise<AssignmentMove> {
  return inMove(
    tx,
    async (t) => {
      const conversation = await locked(t, conversationId);
      assertMovable(conversation, input.by);
      if (
        input.onlyIfAssigneeIs !== undefined &&
        conversation.assigneeId !== input.onlyIfAssigneeIs
      ) {
        return writeMove(
          t,
          conversation,
          "unassign",
          input.by,
          { assigneeId: conversation.assigneeId, departmentId: conversation.departmentId },
          undefined,
        );
      }
      return writeMove(
        t,
        conversation,
        "unassign",
        input.by,
        { assigneeId: null, departmentId: conversation.departmentId },
        input.note,
      );
    },
    logger,
  );
}

/**
 * Assign or transfer (`POST …/assign`; C8's hand-out): to a person, to a team,
 * or both.
 *
 * - A team named must be the organisation's and active (422
 *   `helpdesk.department_inactive`).
 * - A person named must be able to work it there: `helpdesk:work` in the
 *   organisation, and a member of the team it ends up with (422
 *   `helpdesk.assignee_not_eligible`).
 * - A move to another team with no person named keeps the owner if they are on
 *   the new team, and otherwise leaves it unowned, in that team's queue.
 * - An operator's move to another team needs a `note` (422
 *   `helpdesk.transfer_note_required`).
 * - `onlyIfUnassigned`: 409 `helpdesk.already_claimed` if somebody owns it.
 */
export function assign(
  tx: Tx | undefined,
  conversationId: string,
  input: AssignInput,
  logger?: FastifyBaseLogger,
): Promise<AssignmentMove> {
  return inMove(
    tx,
    async (t) => {
      const conversation = await locked(t, conversationId);
      assertMovable(conversation, input.by);
      if (input.onlyIfUnassigned && conversation.assigneeId !== null) throw claimLost();

      const departmentId =
        input.departmentId === undefined ? conversation.departmentId : input.departmentId;
      const teamChanges = departmentId !== conversation.departmentId;
      if (teamChanges && departmentId !== null) {
        // #182 C8: read under a share lock in this transaction, so a move onto a team
        // being deactivated waits for that deactivation and then refuses.
        if (!(await departmentActiveForMove(t, conversation.organizationId, departmentId))) {
          throw new ValidationError(
            { departmentId: "helpdesk.department_inactive" },
            { messageKey: "helpdesk.department_inactive" },
          );
        }
      }
      if (teamChanges && input.by !== "system" && !input.note?.trim()) {
        throw new ValidationError(
          { note: "helpdesk.transfer_note_required" },
          { messageKey: "helpdesk.transfer_note_required" },
        );
      }

      let assigneeId: string | null;
      if (input.assigneeId !== undefined) {
        assigneeId = input.assigneeId;
        if (
          assigneeId !== null &&
          !(await canWorkIn(assigneeId, conversation.organizationId, departmentId))
        ) {
          throw new ValidationError(
            { assigneeId: "helpdesk.assignee_not_eligible" },
            { messageKey: "helpdesk.assignee_not_eligible" },
          );
        }
      } else if (teamChanges && conversation.assigneeId !== null) {
        const stays = await canWorkIn(
          conversation.assigneeId,
          conversation.organizationId,
          departmentId,
        );
        assigneeId = stays ? conversation.assigneeId : null;
      } else {
        assigneeId = conversation.assigneeId;
      }

      return writeMove(
        t,
        conversation,
        "assign",
        input.by,
        { assigneeId, departmentId },
        input.note?.trim() || undefined,
      );
    },
    logger,
  );
}
