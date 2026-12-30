import type { FastifyBaseLogger } from "fastify";
import { isUniqueViolation } from "../../../database/unique-violation.js";
import {
  addParticipant,
  editNoteBody,
  editTags,
  findConversationMessage,
  findDeskTicket,
  hasLiveSession,
  inDeskTransaction,
  listParticipants,
  redactMessageBody,
  removeParticipant,
  writeSpam,
  writeTags,
} from "../../../repositories/helpdesk/desk-write.repository.js";
import { findDepartmentName } from "../../../repositories/helpdesk/chat-lifecycle.repository.js";
import { findOperatorName } from "../../../repositories/helpdesk/desk.repository.js";
import { detachMessageFiles } from "../../../repositories/helpdesk/lifecycle.repository.js";
import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../../utils/app-error.js";
import { AuditAction, recordAudit } from "../../audit/audit.service.js";
import {
  assign,
  claim,
  release,
  settleMove,
  unassign,
  type AssignmentMove,
} from "../routing/assignment.service.js";
import { asLocaleMap } from "../routing/agent.service.js";
import { publishAll, applyDeskTicketEvent, patchTicket } from "../ticket/desk-ticket.service.js";
import {
  publishConversationChanged,
  publishMessageUpdated,
  publishTicketChanged,
  type TicketMove,
} from "../realtime/state-events.js";
import type { SettableStatus, TicketEvent } from "../ticket/ticket-status.js";
import { canTakeChat, targetUnavailable, teamCanTakeChat } from "../chat/lifecycle/availability.js";
import {
  getConversation,
  getConversationIfVisible,
  visibleConversationOrThrow,
} from "./conversation.service.js";
import { staffAuthorId } from "./message-author.js";
import {
  appendMessage,
  appendMessageInTransaction,
  type AppendInput,
  type HelpdeskMessageRow,
} from "./message.service.js";
import { noticeAppended } from "../notify/dispatcher.js";
import type { OperatorScope } from "./operator-scope.js";
import type { BULK_ACTION_NAMES } from "../../../models/helpdesk/admin-conversations.schemas.js";
import { fillFromCannedReply } from "../canned/canned-reply.service.js";
import {
  attachmentsOfMessages,
  linkAttachments,
  uploadConversationFile,
  type ConversationUpload,
} from "../requester/attachments.service.js";
import { removeHelpdeskFiles } from "../lifecycle/files.js";

/**
 * The operator desk's writes on a conversation (#182 C5b, D-011 §9.1).
 *
 * 🔒 **One door, as the reads.** Every function starts with
 * `visibleConversationOrThrow` (`findVisibleConversation`): a conversation
 * outside the caller's scope is the 404 a missing one is, and no write reaches
 * it. `helpdesk-visible-loads.test.ts` holds every handler to it.
 *
 * ## Another organisation's conversation (D-011 §8.3)
 *
 * Only `helpdesk:oversee@all_orgs` sees one, and the matrix's last column says
 * what it may do there:
 *
 * - a public reply or a note is an **intervention**: allowed, and audited as
 *   `helpdesk.conversation.intervened` beside the write's own entry;
 * - redacting a message and marking spam are moderation: allowed;
 * - everything else (claim, release, assign, tags, following, the ticket) is
 *   403 `helpdesk.cross_organization_write`: the conversation is visible, so
 *   refusing it is a 403 and not a 404. Those are the organisation's own
 *   operators' to do.
 *
 * ## What the caller holds
 *
 * Each route asks its verb before the handler runs (`helpdesk:work`'s
 * `helpdesk_conversations.*`, `helpdesk:moderate`'s `helpdesk_moderation.edit`),
 * except the two whose rule is "either": the assignment (`helpdesk:assign`, or
 * `helpdesk:work` to hand over one's own chat) and the bulk (per action). The
 * controller reads those from the request's grants into {@link DeskVerbs}.
 */

/** What the caller may do in the acting organisation, as the request's grants say. */
export interface DeskVerbs {
  /** `helpdesk_conversations.process` (`helpdesk:work`): reply, claim, release one's own. */
  work: boolean;
  /** `helpdesk_conversations.edit` (`helpdesk:work`): tags, the ticket's fields. */
  edit: boolean;
  /** `helpdesk_assignments.edit` (`helpdesk:assign`): assign, transfer, take away. */
  assign: boolean;
  /** `helpdesk_moderation.edit` (`helpdesk:moderate`): redact, spam. */
  moderate: boolean;
}

/** How long the author of a note may change it (D-011 §4.5). */
export const NOTE_EDIT_WINDOW_MS = 10 * 60 * 1000;

/** Tags: at most this many on a conversation, each at most this long, after trimming. */
export const TAGS_MAX = 20;
export const TAG_MAX_LENGTH = 50;

type WriteKind = "intervention" | "moderation" | "work";

interface Conversation {
  id: string;
  organizationId: string;
  assigneeId: string | null;
  departmentId: string | null;
  isSpam: boolean;
  tags: string[];
  version: number;
}

/**
 * The conversation, if the caller may see it, and may make this kind of write
 * to it where it lives (above). Answers whether it is another organisation's.
 */
async function writable(scope: OperatorScope, id: string, kind: WriteKind) {
  const conversation: Conversation = await visibleConversationOrThrow(scope, id);
  const elsewhere = conversation.organizationId !== scope.orgId;
  if (elsewhere && kind === "work") {
    throw new ForbiddenError({ messageKey: "helpdesk.cross_organization_write" });
  }
  return { conversation, elsewhere };
}

/** The intervention's own entry (D-011 §8.3): who wrote into which organisation's conversation. */
async function auditIntervention(
  scope: OperatorScope,
  conversation: { id: string; organizationId: string },
  what: string,
  logger?: FastifyBaseLogger,
) {
  await recordAudit(
    {
      actorId: scope.userId,
      action: AuditAction.HelpdeskConversationIntervened,
      targetType: "helpdesk_conversation",
      targetId: conversation.id,
      organizationId: conversation.organizationId,
      metadata: { actingOrganizationId: scope.orgId, what },
    },
    logger,
  );
}

const messageNotFound = () => new NotFoundError({ messageKey: "helpdesk.message_not_found" });

/** A message as the desk answers it: the thread's fields, a staff author by name only, its files. */
async function messageView(m: HelpdeskMessageRow) {
  const authorId = staffAuthorId(m);
  const [author, files] = await Promise.all([
    authorId ? findOperatorName(authorId) : null,
    attachmentsOfMessages([m.id]),
  ]);
  return {
    id: m.id,
    seq: m.seq,
    publicSeq: m.publicSeq,
    kind: m.kind,
    visibility: m.visibility,
    authorType: m.authorType,
    author: author
      ? { id: author.id, firstName: author.firstName, lastName: author.lastName }
      : null,
    body: m.body,
    event: m.event as Record<string, unknown> | null,
    channel: m.channel,
    clientMessageId: m.clientMessageId,
    rev: m.rev,
    editedAt: m.editedAt,
    redactedAt: m.redactedAt,
    attachments: files.get(m.id) ?? [],
    createdAt: m.createdAt,
  };
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

export interface PostMessageInput {
  body: string;
  visibility: "PUBLIC" | "INTERNAL";
  clientMessageId: string;
  basedOnSeq?: number;
  force?: boolean;
  /** The ticket's status to set with it. */
  setStatus?: SettableStatus;
  /** #182 C11: the canned reply `body` came from; its placeholders are filled from the conversation. */
  cannedReplyId?: string;
  /** #329: files the caller uploaded to this conversation (`uploadAttachment`) and has not sent. */
  attachmentIds?: readonly string[];
}

/**
 * `POST …/attachments` (#329, D-011 §9.4): a file the caller will send on their
 * reply or note here. Whoever may write in the conversation may upload to it,
 * so an overseer's upload into another organisation's is an intervention, and
 * audited as one. The file is that organisation's, private, bound to the
 * conversation and to its uploader; until a message carries it no reader opens
 * it, and one never sent goes with the conversation's purge, as a requester's does.
 */
export async function uploadAttachment(
  scope: OperatorScope,
  id: string,
  /** Reads the request's file: only once the conversation is known to be the operator's to write in. */
  readFile: () => Promise<ConversationUpload>,
  logger?: FastifyBaseLogger,
) {
  const { conversation, elsewhere } = await writable(scope, id, "intervention");
  const attachment = await uploadConversationFile(conversation, scope.userId, await readFile());
  if (elsewhere) await auditIntervention(scope, conversation, "attachment", logger);
  return attachment;
}

/**
 * `POST …/messages`: a public reply or an internal note, through C3's append,
 * with the ticket's event in the same transaction: a public reply is
 * `agent_replied` (with `setStatus`, if given), a note `agent_acted` (or `set`
 * to `setStatus`), applied after the message by C4's machine. A SOLVED ticket's
 * conversation is open (C4), so a reply to it is taken and the machine decides
 * the status; only a CLOSED conversation refuses, at C3's append.
 *
 * A retry with the same `clientMessageId` answers the stored message with
 * `created: false`, and the ticket event is not applied twice. Its files are
 * linked with the message that is created, in the same transaction, so a retry
 * links none again and answers the stored message's.
 */
export async function postMessage(
  scope: OperatorScope,
  id: string,
  input: PostMessageInput,
  logger?: FastifyBaseLogger,
) {
  const { conversation, elsewhere } = await writable(scope, id, "intervention");
  const append: AppendInput = {
    conversationId: conversation.id,
    kind: "TEXT",
    visibility: input.visibility,
    author: { type: "AGENT", userId: scope.userId },
    body: input.cannedReplyId
      ? await fillFromCannedReply(scope, conversation, input.cannedReplyId, input.body)
      : input.body,
    channel: "panel",
    clientMessageId: input.clientMessageId,
    ...(input.basedOnSeq !== undefined ? { basedOnSeq: input.basedOnSeq } : {}),
    ...(input.force ? { force: true } : {}),
  };
  const event: TicketEvent =
    input.visibility === "PUBLIC"
      ? { type: "agent_replied", ...(input.setStatus ? { setStatus: input.setStatus } : {}) }
      : input.setStatus
        ? { type: "set", to: input.setStatus }
        : { type: "agent_acted" };

  let written: {
    message: HelpdeskMessageRow;
    created: boolean;
    status: HelpdeskMessageRow | null;
    moved: TicketMove | null;
  };
  try {
    written = await inDeskTransaction(async (tx) => {
      const by = { userId: scope.userId };
      const appended = await appendMessageInTransaction(tx, append);
      if (!appended.created) return { ...appended, status: null, moved: null };
      if (input.attachmentIds?.length) {
        await linkAttachments(tx, conversation, by, appended.message.id, input.attachmentIds);
      }
      const applied = await applyDeskTicketEvent(tx, conversation.id, event, by);
      return { ...appended, status: applied.event, moved: applied.moved };
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // The same `clientMessageId` committed first (a retry racing itself): C3's
    // own append resolves it to the stored row, or refuses a key another
    // author holds. Nothing of this request was written.
    const replay = await appendMessage(append);
    written = { message: replay.message, created: replay.created, status: null, moved: null };
  }

  if (written.created) {
    await publishAll([written.message, written.status]);
    await publishTicketChanged(conversation.id, { moved: written.moved });
    await noticeAppended(written.message);
    await recordAudit(
      {
        actorId: scope.userId,
        action: AuditAction.HelpdeskMessagePosted,
        targetType: "helpdesk_conversation",
        targetId: conversation.id,
        organizationId: conversation.organizationId,
        metadata: {
          messageId: written.message.id,
          visibility: written.message.visibility,
          seq: written.message.seq,
          ...(input.setStatus ? { setStatus: input.setStatus } : {}),
          ...(input.attachmentIds?.length ? { files: new Set(input.attachmentIds).size } : {}),
        },
      },
      logger,
    );
    if (elsewhere) {
      await auditIntervention(
        scope,
        conversation,
        input.visibility === "PUBLIC" ? "reply" : "note",
        logger,
      );
    }
  }
  return {
    created: written.created,
    message: await messageView(written.message),
    ticket: await findDeskTicket(conversation.id),
  };
}

/**
 * `PATCH …/messages/{mid}`: the author changes their own note, within
 * {@link NOTE_EDIT_WINDOW_MS} of writing it. A public message is never edited
 * (D-011 §4.5), and neither is an event, a redacted note, or one past its ten
 * minutes: 409 `helpdesk.note_not_editable`. Somebody else's note: 403
 * `helpdesk.not_message_author`.
 */
export async function editNote(
  scope: OperatorScope,
  id: string,
  messageId: string,
  body: string,
  logger?: FastifyBaseLogger,
  now: Date = new Date(),
) {
  const { conversation, elsewhere } = await writable(scope, id, "intervention");
  const message = await findConversationMessage(conversation.id, messageId);
  if (!message) throw messageNotFound();
  if (message.authorType !== "AGENT" || message.authorUserId !== scope.userId) {
    throw new ForbiddenError({ messageKey: "helpdesk.not_message_author" });
  }
  const notEditable = () => new ConflictError({ messageKey: "helpdesk.note_not_editable" });
  const since = new Date(now.getTime() - NOTE_EDIT_WINDOW_MS);
  if (
    message.visibility !== "INTERNAL" ||
    message.kind !== "TEXT" ||
    message.redactedAt !== null ||
    message.createdAt <= since
  ) {
    throw notEditable();
  }
  const edited = await editNoteBody(conversation.id, message.id, scope.userId, body, since);
  if (!edited) throw notEditable();
  await recordAudit(
    {
      actorId: scope.userId,
      action: AuditAction.HelpdeskNoteEdited,
      targetType: "helpdesk_conversation",
      targetId: conversation.id,
      organizationId: conversation.organizationId,
      metadata: { messageId: edited.id, rev: edited.rev },
    },
    logger,
  );
  if (elsewhere) await auditIntervention(scope, conversation, "note_edit", logger);
  await publishMessageUpdated(edited, conversation.organizationId);
  return { message: await messageView(edited) };
}

/**
 * `POST …/messages/{mid}/redact` (`helpdesk:moderate`): the text goes for
 * good; the row, its two sequence numbers and who redacted it stay (D-011
 * §4.5). Irreversible: a redacted message, or an event (no text), is 409
 * `helpdesk.message_not_redactable`, and no edit gives a body back.
 *
 * 🔒 Its files go with the text, in the same transaction: a redaction is how
 * a photo of a card or an identity document is taken back. Once the rows are
 * gone no message carries the file, so the helpdesk's door refuses it to every
 * reader, a link already minted included (the kernel asks the door again when
 * a link is opened). After the commit each asset is removed as a purge removes
 * one (`removeHelpdeskFiles`), unless something else still holds it: another
 * message filed under the same asset keeps it, and reads it as before. A file
 * still waiting for its scan goes too; a verdict that arrives later finds no
 * asset, or no message to show it on. The audit entry counts the files, and
 * never names one.
 */
export async function redactMessage(
  scope: OperatorScope,
  id: string,
  messageId: string,
  reason: string,
  logger?: FastifyBaseLogger,
) {
  const { conversation, elsewhere } = await writable(scope, id, "moderation");
  const message = await findConversationMessage(conversation.id, messageId);
  if (!message) throw messageNotFound();
  const done = await inDeskTransaction(async (tx) => {
    const row = await redactMessageBody(tx, conversation.id, message.id, scope.userId);
    return row ? { row, files: await detachMessageFiles(tx, row.id) } : null;
  });
  if (!done) throw new ConflictError({ messageKey: "helpdesk.message_not_redactable" });
  const { row: redacted, files } = done;
  await removeHelpdeskFiles(files.assetIds, "helpdesk: the message was redacted", "redaction");
  await recordAudit(
    {
      actorId: scope.userId,
      action: AuditAction.HelpdeskMessageRedacted,
      targetType: "helpdesk_conversation",
      targetId: conversation.id,
      organizationId: conversation.organizationId,
      metadata: {
        messageId: redacted.id,
        seq: redacted.seq,
        visibility: redacted.visibility,
        authorType: redacted.authorType,
        reason,
        // How many files went with it; their names stay out of the log.
        files: files.count,
        ...(elsewhere ? { actingOrganizationId: scope.orgId } : {}),
      },
    },
    logger,
  );
  await publishMessageUpdated(redacted, conversation.organizationId);
  return { message: await messageView(redacted) };
}

// ---------------------------------------------------------------------------
// Ownership
// ---------------------------------------------------------------------------

/** The move, the ticket's `agent_acted` with it, in one transaction; then settled. */
async function moveAndAct(
  scope: OperatorScope,
  conversationId: string,
  move: (tx: Parameters<Parameters<typeof inDeskTransaction>[0]>[0]) => Promise<AssignmentMove>,
  logger?: FastifyBaseLogger,
) {
  const { moved, acted, ticketMove } = await inDeskTransaction(async (tx) => {
    const done = await move(tx);
    const ticket = done.changed
      ? await applyDeskTicketEvent(tx, conversationId, { type: "agent_acted" }, scope)
      : null;
    return { moved: done, acted: ticket?.event ?? null, ticketMove: ticket?.moved ?? null };
  });
  await settleMove(moved, logger);
  await publishAll([acted]);
  await publishTicketChanged(conversationId, { moved: ticketMove });
  return moved;
}

/**
 * What a move answers (#333): the conversation as the caller now sees it, with
 * `moved: null`. A move may take it out of the caller's sight (to a team they
 * are not on, or given back in one), and it is done all the same: then every
 * part of the conversation is null and `moved` says where this move put it, as
 * the transfer's answer does. It names only what the caller asked for or could
 * read before the move.
 */
async function afterMove(scope: OperatorScope, move: AssignmentMove, logger?: FastifyBaseLogger) {
  const seen = await getConversationIfVisible(scope, move.conversationId, logger);
  if (seen) return { ...seen, moved: null };
  const { departmentId } = move.to;
  // Out of their sight, and their reads name only the teams they are on (#79).
  const name = departmentId ? await findDepartmentName(scope.orgId, departmentId) : null;
  return {
    conversation: null,
    ticket: null,
    related: null,
    session: null,
    requester: null,
    moved: {
      conversationId: move.conversationId,
      assigneeId: move.to.assigneeId,
      departmentId,
      department: departmentId ? { id: departmentId, name: asLocaleMap(name) } : null,
    },
  };
}

/** `POST …/claim`: take it. Lost to somebody first: 409 `helpdesk.already_claimed`. */
export async function claimConversation(
  scope: OperatorScope,
  id: string,
  logger?: FastifyBaseLogger,
) {
  const { conversation } = await writable(scope, id, "work");
  await moveAndAct(
    scope,
    conversation.id,
    (tx) => claim(tx, conversation.id, { by: { userId: scope.userId } }),
    logger,
  );
  return getConversation(scope, conversation.id, logger);
}

/**
 * `POST …/release`: back to the team's queue. One's own with `helpdesk:work`;
 * somebody else's only with `helpdesk:assign` (409 `helpdesk.not_assigned_to_you`
 * otherwise). Answered by {@link afterMove}: their own in a team they are not on
 * leaves their sight with it.
 */
export async function releaseConversation(
  scope: OperatorScope,
  verbs: DeskVerbs,
  id: string,
  logger?: FastifyBaseLogger,
) {
  const { conversation } = await writable(scope, id, "work");
  const by = { userId: scope.userId };
  const othersOwn = conversation.assigneeId !== null && conversation.assigneeId !== scope.userId;
  const move = await moveAndAct(
    scope,
    conversation.id,
    (tx) =>
      othersOwn && verbs.assign
        ? unassign(tx, conversation.id, { by })
        : release(tx, conversation.id, { by }),
    logger,
  );
  return afterMove(scope, move, logger);
}

export interface AssignRequest {
  assigneeId?: string | null;
  departmentId?: string | null;
  note?: string;
}

/**
 * An agent handing over the live chat they serve meets the transfer's own test
 * (`availability.ts`), so the assignment is no way round a transfer refused:
 * the operator named must be able to take a chat now, or, with nobody named,
 * somebody on the other team must; else 422
 * `helpdesk.transfer_target_unavailable`. What hands the chat to nobody is not
 * tested: taking it off oneself (as a release does), and moving it to another
 * of one's own teams, where they go on serving it.
 */
async function assertHandOverTaken(
  scope: OperatorScope,
  conversation: Conversation,
  input: AssignRequest,
): Promise<void> {
  const { assigneeId } = input;
  const team = input.departmentId === undefined ? conversation.departmentId : input.departmentId;
  if (assigneeId) {
    if (assigneeId === scope.userId) return;
    if (!(await canTakeChat(conversation.organizationId, assigneeId, team))) {
      throw targetUnavailable("assigneeId");
    }
    return;
  }
  if (team === null || team === conversation.departmentId) return;
  const theyKeepIt = assigneeId === undefined && scope.departmentIds.includes(team);
  if (!theyKeepIt && !(await teamCanTakeChat(conversation.organizationId, team, scope.userId))) {
    throw targetUnavailable("departmentId");
  }
}

/**
 * `POST …/assign`: give it to somebody, move it to another team, or both.
 * `helpdesk:assign` may do any of it, past an operator's chat limit too;
 * `helpdesk:work` alone may hand over a chat it is serving (the conversation is
 * theirs and has a live session), and nothing else: 403
 * `helpdesk.transfer_not_allowed`. That hand-over meets the transfer's own test
 * ({@link assertHandOverTaken}). Answered by {@link afterMove}: a move out of the
 * caller's sight is a move made, never a 404.
 */
export async function assignConversation(
  scope: OperatorScope,
  verbs: DeskVerbs,
  id: string,
  input: AssignRequest,
  logger?: FastifyBaseLogger,
) {
  const { conversation } = await writable(scope, id, "work");
  if (!verbs.assign) {
    const ownChat =
      verbs.work &&
      conversation.assigneeId === scope.userId &&
      (await hasLiveSession(conversation.id));
    if (!ownChat) throw new ForbiddenError({ messageKey: "helpdesk.transfer_not_allowed" });
    await assertHandOverTaken(scope, conversation, input);
  }
  const move = await moveAndAct(
    scope,
    conversation.id,
    (tx) =>
      assign(tx, conversation.id, {
        ...(input.assigneeId !== undefined ? { assigneeId: input.assigneeId } : {}),
        ...(input.departmentId !== undefined ? { departmentId: input.departmentId } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
        by: { userId: scope.userId },
      }),
    logger,
  );
  return afterMove(scope, move, logger);
}

// ---------------------------------------------------------------------------
// The conversation's own fields
// ---------------------------------------------------------------------------

/** Trimmed, lower-cased, without repeats, in order: what a tag list is stored as. */
export function normaliseTags(tags: readonly string[]): string[] {
  return [...new Set(tags.map((t) => t.trim().toLowerCase()).filter((t) => t.length > 0))];
}

/**
 * `PATCH …/conversations/{id}`: replace its tags, if its `version` is still
 * the `If-Match` the caller read (409 `helpdesk.conflict` otherwise). A
 * message arriving meanwhile does not move the version.
 */
export async function patchConversation(
  scope: OperatorScope,
  id: string,
  input: { tags: readonly string[] },
  expectVersion: number,
  logger?: FastifyBaseLogger,
) {
  const { conversation } = await writable(scope, id, "work");
  const tags = normaliseTags(input.tags);
  if (!(await writeTags(conversation.id, tags, expectVersion))) {
    throw new ConflictError({ messageKey: "helpdesk.conflict" });
  }
  await publishConversationChanged(conversation.id);
  await recordAudit(
    {
      actorId: scope.userId,
      action: AuditAction.HelpdeskConversationUpdated,
      targetType: "helpdesk_conversation",
      targetId: conversation.id,
      organizationId: conversation.organizationId,
      metadata: { tags: { from: conversation.tags, to: tags } },
    },
    logger,
  );
  return getConversation(scope, conversation.id, logger);
}

/** The participants as the desk answers them. */
async function participantsOf(conversationId: string) {
  const rows = await listParticipants(conversationId);
  return {
    participants: rows.map((p) => ({
      user: { id: p.user.id, firstName: p.user.firstName, lastName: p.user.lastName },
      role: p.role,
      createdAt: p.createdAt,
    })),
  };
}

/**
 * `POST` / `DELETE …/participants`: the caller follows the conversation, or
 * stops. Idempotent both ways. A participant row never grants visibility
 * (D-011 §4.6): following does not widen what the caller sees, and losing
 * sight of it leaves the row inert.
 */
export async function follow(
  scope: OperatorScope,
  id: string,
  on: boolean,
  logger?: FastifyBaseLogger,
) {
  const { conversation } = await writable(scope, id, "work");
  const changed = on
    ? await addParticipant(conversation.id, scope.userId, "follower")
    : await removeParticipant(conversation.id, scope.userId);
  if (changed) {
    await recordAudit(
      {
        actorId: scope.userId,
        action: on
          ? AuditAction.HelpdeskConversationFollowed
          : AuditAction.HelpdeskConversationUnfollowed,
        targetType: "helpdesk_conversation",
        targetId: conversation.id,
        organizationId: conversation.organizationId,
      },
      logger,
    );
  }
  return participantsOf(conversation.id);
}

/**
 * `POST …/spam` (`helpdesk:moderate`): mark it spam, or take the mark off
 * (`isSpam: false`). Setting what it already is writes nothing.
 */
export async function markSpam(
  scope: OperatorScope,
  id: string,
  isSpam: boolean,
  logger?: FastifyBaseLogger,
) {
  const { conversation, elsewhere } = await writable(scope, id, "moderation");
  if (conversation.isSpam !== isSpam) {
    await writeSpam(conversation.id, isSpam);
    await recordAudit(
      {
        actorId: scope.userId,
        action: AuditAction.HelpdeskConversationSpamMarked,
        targetType: "helpdesk_conversation",
        targetId: conversation.id,
        organizationId: conversation.organizationId,
        metadata: {
          isSpam,
          ...(elsewhere ? { actingOrganizationId: scope.orgId } : {}),
        },
      },
      logger,
    );
  }
  return getConversation(scope, conversation.id, logger);
}

/**
 * `PATCH /tickets/{conversationId}`: the ticket of a conversation the caller
 * may see, in their own organisation.
 */
export async function patchConversationTicket(
  scope: OperatorScope,
  id: string,
  patch: Parameters<typeof patchTicket>[1],
  expectUpdatedAt: string | null,
  logger?: FastifyBaseLogger,
) {
  const { conversation } = await writable(scope, id, "work");
  return patchTicket(
    conversation.id,
    patch,
    { userId: scope.userId, organizationId: conversation.organizationId },
    expectUpdatedAt,
    logger,
  );
}

// ---------------------------------------------------------------------------
// Bulk
// ---------------------------------------------------------------------------

/** The most conversations one bulk request acts on. */
export const BULK_MAX_IDS = 100;

export type BulkAction = (typeof BULK_ACTION_NAMES)[number];

export interface BulkParams {
  assigneeId?: string | null;
  departmentId?: string | null;
  note?: string;
  status?: SettableStatus;
  priority?: "LOW" | "NORMAL" | "HIGH" | "URGENT";
  add?: string[];
  remove?: string[];
  isSpam?: boolean;
}

/** The verb each action asks, once, before any id runs. */
const BULK_VERB: Record<BulkAction, keyof DeskVerbs> = {
  assign: "assign",
  release: "assign",
  status: "edit",
  priority: "edit",
  tag: "edit",
  spam: "moderate",
};

export interface BulkItemResult {
  id: string;
  ok: boolean;
  error?: string;
  errorKey?: string;
}

/**
 * One conversation's part of a bulk action: the single-record write, minus
 * what a single request answers (`If-Match`: a bulk acts on each conversation
 * as it finds it).
 */
async function bulkOne(
  scope: OperatorScope,
  verbs: DeskVerbs,
  action: BulkAction,
  id: string,
  params: BulkParams,
  logger?: FastifyBaseLogger,
): Promise<void> {
  switch (action) {
    case "assign":
      await assignConversation(scope, verbs, id, params, logger);
      return;
    case "release": {
      const { conversation } = await writable(scope, id, "work");
      await moveAndAct(
        scope,
        conversation.id,
        (tx) => unassign(tx, conversation.id, { by: { userId: scope.userId } }),
        logger,
      );
      return;
    }
    case "status":
    case "priority":
      await patchConversationTicket(
        scope,
        id,
        action === "status" ? { status: params.status! } : { priority: params.priority! },
        null,
        logger,
      );
      return;
    case "tag": {
      const { conversation } = await writable(scope, id, "work");
      const add = normaliseTags(params.add ?? []);
      const remove = normaliseTags(params.remove ?? []);
      await editTags(conversation.id, add, remove);
      await publishConversationChanged(conversation.id);
      await recordAudit(
        {
          actorId: scope.userId,
          action: AuditAction.HelpdeskConversationUpdated,
          targetType: "helpdesk_conversation",
          targetId: conversation.id,
          organizationId: conversation.organizationId,
          metadata: { tags: { added: add, removed: remove } },
        },
        logger,
      );
      return;
    }
    case "spam":
      await markSpam(scope, id, params.isSpam ?? true, logger);
      return;
  }
}

/** What each action needs in `params`, refused once for the whole request (422). */
function assertBulkParams(action: BulkAction, params: BulkParams): void {
  const missing = (field: string) =>
    new ValidationError(
      { [`params.${field}`]: "helpdesk.bulk_params_invalid" },
      { messageKey: "helpdesk.bulk_params_invalid", params: { action } },
    );
  if (action === "status" && params.status === undefined) throw missing("status");
  if (action === "priority" && params.priority === undefined) throw missing("priority");
  if (action === "assign" && params.assigneeId === undefined && params.departmentId === undefined) {
    throw missing("assigneeId");
  }
  if (action === "tag" && !params.add?.length && !params.remove?.length) throw missing("add");
}

/**
 * `POST /conversations/bulk`: one action over up to {@link BULK_MAX_IDS}
 * conversations, one result per id, in the order given (repeats dropped).
 *
 * The verb is asked once, before any id runs (403 for the whole request); each
 * id is then the single-record write, alone: a conversation the caller may not
 * see is that id's `helpdesk.conversation_not_found`, exactly as a missing one,
 * so the answer says nothing about rows outside the scope; one id failing
 * never stops the rest. Each id that succeeds is audited by its own write.
 */
export async function runBulk(
  scope: OperatorScope,
  verbs: DeskVerbs,
  input: { action: BulkAction; ids: readonly string[]; params: BulkParams },
  logger?: FastifyBaseLogger,
) {
  if (!verbs[BULK_VERB[input.action]]) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
  assertBulkParams(input.action, input.params);
  const ids = [...new Set(input.ids)];
  const results: BulkItemResult[] = [];
  for (const id of ids) {
    try {
      await bulkOne(scope, verbs, input.action, id, input.params, logger);
      results.push({ id, ok: true });
    } catch (error) {
      if (!(error instanceof AppError)) {
        logger?.error({ err: error, id, action: input.action }, "helpdesk bulk item failed");
      }
      results.push({
        id,
        ok: false,
        ...(error instanceof AppError
          ? { error: error.message, ...(error.messageKey ? { errorKey: error.messageKey } : {}) }
          : { error: "Something went wrong.", errorKey: "INTERNAL_SERVER_ERROR" }),
      });
    }
  }
  const succeeded = results.filter((r) => r.ok).length;
  return {
    action: input.action,
    processed: ids.length,
    succeeded,
    failed: results.length - succeeded,
    results,
  };
}
