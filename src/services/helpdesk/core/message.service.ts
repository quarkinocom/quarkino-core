import type { Prisma } from "../../../generated/prisma/client.js";
import { isUniqueViolation } from "../../../database/unique-violation.js";
import { ERROR_CODES } from "../../../i18n/error-codes.js";
import {
  advanceConversation,
  findMessageByIdempotencyKey,
  insertMessage,
  latestPublicSeqByOthers,
  lockConversation,
  withLockedConversation,
  type AppendTx,
  type HelpdeskMessageRow,
  type LockedConversation,
} from "../../../repositories/helpdesk/message.repository.js";
import { AppError, ConflictError, NotFoundError } from "../../../utils/app-error.js";
import { noticeAppended } from "../notify/dispatcher.js";
import { publishAndMark } from "../realtime/republish.js";
import { stateMessageCreated } from "../events/emit.js";

export type { HelpdeskMessageRow } from "../../../repositories/helpdesk/message.repository.js";

/**
 * Appending a message to a conversation (#182 C3, D-011 §4.5 and §5.6,
 * `ticketing-technical.md` §6.1). Every way a message arrives (the portal, the
 * widget, the panel, a channel) ends here, so ordering, idempotency and the
 * conversation's `last*` columns have one writer.
 */

/** The longest body a TEXT message is given (characters). The column allows 20 000. */
export const HELPDESK_MESSAGE_BODY_MAX = 10_000;
/** How much of a PUBLIC TEXT message the conversation keeps for lists (characters). */
const PREVIEW_LENGTH = 140;

export type AppendAuthor =
  | { type: "REQUESTER"; userId?: string; visitorId?: string }
  | { type: "AGENT"; userId: string }
  | { type: "SYSTEM" };

export interface AppendInput {
  conversationId: string;
  kind: "TEXT" | "EVENT";
  visibility: "PUBLIC" | "INTERNAL";
  author: AppendAuthor;
  /** TEXT; at most {@link HELPDESK_MESSAGE_BODY_MAX} characters. */
  body?: string;
  /** EVENT: `{ type, ... }`. */
  event?: Record<string, unknown>;
  /** The channel it arrived by: `portal`, `widget`, `panel`, ... */
  channel: string;
  /** The sender's UUID for it: a retry with the same one stores no second row. */
  clientMessageId?: string;
  /** A channel's id for it, for the same reason. */
  externalId?: string;
  /** The last `seq` the agent had seen when they wrote a PUBLIC reply. */
  basedOnSeq?: number;
  /** Send it even though somebody else answered after `basedOnSeq`. */
  force?: boolean;
}

export interface AppendResult {
  message: HelpdeskMessageRow;
  /** False: the same `clientMessageId` or `externalId` was already stored, and this is it (answer 200). */
  created: boolean;
}

/**
 * An agent's PUBLIC reply was written against a thread that has moved on: a
 * requester or another agent wrote publicly after `basedOnSeq` (409,
 * `ticketing-technical.md` §6.1). `details.latestSeq` is the newest such
 * message; the panel shows what is new and lets the agent send with `force`.
 */
export class HelpdeskStaleReplyError extends AppError {
  constructor(latestSeq: number, init: { messageKey: string }) {
    super(
      409,
      ERROR_CODES.CONFLICT,
      "Somebody else replied after the message this reply answers.",
      { latestSeq },
      init.messageKey,
    );
  }
}

/** The message this one's author would have written: same type, same account, same visitor. */
function sameAuthor(message: HelpdeskMessageRow, author: AppendAuthor): boolean {
  if (message.authorType !== author.type) return false;
  if (author.type === "SYSTEM") return true;
  if (author.type === "AGENT") return message.authorUserId === author.userId;
  return (
    message.authorUserId === (author.userId ?? null) &&
    message.authorVisitorId === (author.visitorId ?? null)
  );
}

/**
 * The stored message a retry stands for, or null. Another author's message is
 * never handed back under a key they chose: it may be a note the caller may
 * not read, so the key is refused as taken instead.
 */
async function originalOf(
  input: AppendInput,
  client?: Parameters<typeof findMessageByIdempotencyKey>[2],
): Promise<HelpdeskMessageRow | null> {
  const original = await findMessageByIdempotencyKey(
    input.conversationId,
    { clientMessageId: input.clientMessageId, externalId: input.externalId },
    client,
  );
  if (original && !sameAuthor(original, input.author)) {
    throw new ConflictError({ messageKey: "helpdesk.message_id_taken" });
  }
  return original;
}

function assertShape(input: AppendInput): void {
  // What a route's schema already refuses; reaching here is the caller's bug.
  if (input.kind === "TEXT") {
    if (typeof input.body !== "string" || input.body.length === 0) {
      throw new Error("appendMessage: a TEXT message needs a body");
    }
    if (input.body.length > HELPDESK_MESSAGE_BODY_MAX) {
      throw new Error(`appendMessage: a body is at most ${HELPDESK_MESSAGE_BODY_MAX} characters`);
    }
  } else if (!input.event || typeof input.event.type !== "string") {
    throw new Error("appendMessage: an EVENT message needs an event with a type");
  }
}

function authorColumns(author: AppendAuthor) {
  if (author.type === "AGENT") return { authorUserId: author.userId, authorVisitorId: null };
  if (author.type === "REQUESTER") {
    return { authorUserId: author.userId ?? null, authorVisitorId: author.visitorId ?? null };
  }
  return { authorUserId: null, authorVisitorId: null };
}

type Appended =
  | { kind: "created"; message: HelpdeskMessageRow }
  | { kind: "replay"; message: HelpdeskMessageRow };

/** The append itself, on the conversation the caller has locked in `tx`. */
async function appendLocked(
  tx: AppendTx,
  conversation: LockedConversation,
  input: AppendInput,
): Promise<Appended> {
  if (!conversation.isOpen) {
    const original = await originalOf(input, tx);
    if (original) return { kind: "replay", message: original } as const;
    throw new ConflictError({ messageKey: "helpdesk.closed_read_only" });
  }
  if (
    input.author.type === "AGENT" &&
    input.visibility === "PUBLIC" &&
    input.basedOnSeq !== undefined &&
    !input.force
  ) {
    const latestSeq = await latestPublicSeqByOthers(
      tx,
      conversation.id,
      input.author.userId,
      input.basedOnSeq,
    );
    if (latestSeq !== null) {
      const original = await originalOf(input, tx);
      if (original) return { kind: "replay", message: original } as const;
      throw new HelpdeskStaleReplyError(latestSeq, { messageKey: "helpdesk.stale_reply" });
    }
  }

  const isPublic = input.visibility === "PUBLIC";
  const seq = conversation.lastSeq + 1;
  const publicSeq = isPublic ? conversation.lastPublicSeq + 1 : null;
  const message = await insertMessage(tx, {
    conversationId: conversation.id,
    seq,
    publicSeq,
    kind: input.kind,
    visibility: input.visibility,
    authorType: input.author.type,
    ...authorColumns(input.author),
    body: input.kind === "TEXT" ? input.body! : null,
    event: input.kind === "EVENT" ? (input.event as Prisma.InputJsonObject) : undefined,
    channel: input.channel,
    clientMessageId: input.clientMessageId ?? null,
    externalId: input.externalId ?? null,
  });

  const at = message.createdAt;
  await advanceConversation(tx, conversation.id, {
    lastSeq: seq,
    lastPublicSeq: publicSeq ?? conversation.lastPublicSeq,
    // Only what the requester can see moves the times: `lastMessageAt` orders
    // and dates the requester's own list, and `lastAgentMessageAt` is the
    // last public reply that pending-auto-solve and the SLA read. A note
    // moving either would tell the requester that internal work happened.
    ...(isPublic ? { lastMessageAt: at } : {}),
    ...(isPublic && input.kind === "TEXT"
      ? { lastPreview: Array.from(input.body!).slice(0, PREVIEW_LENGTH).join("") }
      : {}),
    ...(isPublic && input.author.type === "REQUESTER" ? { lastRequesterMessageAt: at } : {}),
    ...(isPublic && input.author.type === "AGENT" ? { lastAgentMessageAt: at } : {}),
  });
  // #182 C11: `helpdesk.message.created`, for a PUBLIC message, with it.
  await stateMessageCreated(tx, conversation.organizationId, message);
  return { kind: "created", message } as const;
}

/**
 * Append one message (D-011 §4.5), in one transaction with the conversation's
 * row locked:
 *
 * 1. `SELECT ... FOR UPDATE` on the conversation;
 * 2. a closed conversation is refused (`helpdesk.closed_read_only`), and so is
 *    an agent's PUBLIC reply behind somebody else's newer one unless `force`
 *    (`helpdesk.stale_reply`); a retry of a message already stored is answered
 *    with it before either refusal;
 * 3. `seq = lastSeq + 1`, and for PUBLIC `publicSeq = lastPublicSeq + 1`;
 * 4. the insert; a duplicate `clientMessageId` or `externalId` rolls the whole
 *    transaction back, and the original is returned with `created: false`;
 * 5. the conversation's counters and `last*` columns.
 *
 * After the commit it publishes (`publishMessage`) and stamps `publishedAt`
 * unless the publish failed; the `helpdesk.republish` sweep takes what was
 * not stamped.
 */
export async function appendMessage(input: AppendInput): Promise<AppendResult> {
  assertShape(input);
  let appended: Appended | null;
  try {
    appended = await withLockedConversation(input.conversationId, (tx, conversation) =>
      appendLocked(tx, conversation, input),
    );
  } catch (error) {
    // The transaction is rolled back. A duplicate key is a retry when a row
    // carries the caller's key; any other unique violation (a `seq` taken
    // twice) is a fault and stays one.
    if (isUniqueViolation(error) && (input.clientMessageId || input.externalId)) {
      const original = await originalOf(input);
      if (original) return { message: original, created: false };
    }
    throw error;
  }

  if (!appended) throw new NotFoundError({ messageKey: "helpdesk.conversation_not_found" });
  if (appended.kind === "replay") return { message: appended.message, created: false };
  const published = await publishAndMark(appended.message);
  await noticeAppended(published);
  return { message: published, created: true };
}

/**
 * Append one message inside the caller's transaction (#182 C7): the same
 * steps as {@link appendMessage}, on the conversation's row locked in `tx`,
 * for a caller that writes the message with other rows that must land with it
 * or not at all (a conversation opened with its first message and its
 * ticket).
 *
 * Two things move to the caller, because only it knows when the transaction
 * ends: a unique violation aborts `tx` and is the caller's to resolve, and the
 * publish is the caller's after the commit (`publishAndMark`). A message the
 * caller never publishes is still taken by the `helpdesk.republish` sweep.
 */
export async function appendMessageInTransaction(
  tx: Prisma.TransactionClient,
  input: AppendInput,
): Promise<AppendResult> {
  assertShape(input);
  const conversation = await lockConversation(tx, input.conversationId);
  if (!conversation) throw new NotFoundError({ messageKey: "helpdesk.conversation_not_found" });
  const appended = await appendLocked(tx, conversation, input);
  return { message: appended.message, created: appended.kind === "created" };
}
