import { prisma } from "../../database/prisma.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import type { ChatBotUpdate, ChatBotUpdateStatus, Prisma } from "../../generated/prisma/client.js";

/**
 * The updates a messenger posted (M81 T81.16).
 *
 * `(channelId, updateId)` is unique, and that index is the dedupe: nothing
 * here looks before it inserts, and a second delivery of an update is the
 * insert the index refuses.
 */

/** The bot a channel id names. The channel is the kernel's row; this reads it and writes nothing. */
export function findBotChannel(id: string) {
  return prisma.notificationChannel.findUnique({ where: { id } });
}

export interface NewChatBotUpdate {
  channelId: string;
  updateId: bigint;
  chatId: string;
  kind: string;
  payload: Prisma.InputJsonValue;
  /** A status other than waiting, for an update that is answered where it arrives. */
  status?: ChatBotUpdateStatus;
  reason?: string;
}

/** Record an update. Null where this channel has already been sent it. */
export async function insertUpdate(input: NewChatBotUpdate) {
  try {
    return await prisma.chatBotUpdate.create({
      data: {
        channelId: input.channelId,
        updateId: input.updateId,
        chatId: input.chatId,
        kind: input.kind,
        payload: input.payload,
        ...(input.status ? { status: input.status, handledAt: new Date() } : {}),
        ...(input.reason ? { reason: input.reason } : {}),
      },
    });
  } catch (error) {
    if (isUniqueViolation(error)) return null;
    throw error;
  }
}

/** The chat's oldest update still waiting: the next one, whether or not it is due. */
export function nextPendingUpdate(channelId: string, chatId: string) {
  return prisma.chatBotUpdate.findFirst({
    where: { channelId, chatId, status: "PENDING" },
    orderBy: { updateId: "asc" },
  });
}

export interface UpdateOutcome {
  status: Exclude<ChatBotUpdateStatus, "PENDING">;
  attempts: number;
  userId?: string | null;
  reason?: string | null;
  detail?: Prisma.InputJsonValue;
}

/** Close an update. Only one that is still waiting: a row closed elsewhere is left as it was. */
export async function closeUpdate(id: string, outcome: UpdateOutcome): Promise<boolean> {
  const { count } = await prisma.chatBotUpdate.updateMany({
    where: { id, status: "PENDING" },
    data: {
      status: outcome.status,
      attempts: outcome.attempts,
      handledAt: new Date(),
      ...(outcome.userId !== undefined ? { userId: outcome.userId } : {}),
      ...(outcome.reason !== undefined ? { reason: outcome.reason } : {}),
      ...(outcome.detail !== undefined ? { detail: outcome.detail } : {}),
    },
  });
  return count > 0;
}

/** Leave an update waiting, to be tried again not before `at`. */
export async function postponeUpdate(
  id: string,
  attempts: number,
  at: Date,
  reason: string,
): Promise<void> {
  await prisma.chatBotUpdate.updateMany({
    where: { id, status: "PENDING" },
    data: { attempts, nextAttemptAt: at, reason },
  });
}

export function findUpdate(channelId: string, updateId: bigint) {
  return prisma.chatBotUpdate.findUnique({
    where: { channelId_updateId: { channelId, updateId } },
  });
}

/** When the channel last received anything: what "is the webhook alive" can be answered with. */
export async function lastUpdateReceivedAt(channelId: string): Promise<Date | null> {
  const last = await prisma.chatBotUpdate.findFirst({
    where: { channelId },
    orderBy: { receivedAt: "desc" },
    select: { receivedAt: true },
  });
  return last?.receivedAt ?? null;
}

/** Say what became of an update that was answered where it arrived. */
export async function noteUpdate(id: string, reason: string): Promise<void> {
  await prisma.chatBotUpdate.update({ where: { id }, data: { reason } });
}

/**
 * Put a FAILED or KEPT update back in its chat's queue, as new (F-545): no
 * attempts, due now. Null where the row is not one of those: the claim is the
 * status, in one statement, so two operators retrying at once queue it once.
 */
export async function reopenUpdate(id: string) {
  const { count } = await prisma.chatBotUpdate.updateMany({
    where: { id, status: { in: ["FAILED", "KEPT"] } },
    data: { status: "PENDING", attempts: 0, nextAttemptAt: new Date(), handledAt: null },
  });
  return count === 1 ? prisma.chatBotUpdate.findUnique({ where: { id } }) : null;
}

/** Undo {@link reopenUpdate} while nothing has taken the update: its turn could not be asked for. */
export async function closeReopened(before: ChatBotUpdate): Promise<void> {
  const { id, status, attempts, nextAttemptAt, handledAt } = before;
  await prisma.chatBotUpdate.updateMany({
    where: { id, status: "PENDING", attempts: 0 },
    data: { status, attempts, nextAttemptAt, handledAt },
  });
}

/** Close a FAILED or KEPT update as looked at (F-545). False where it is neither. */
export async function settleUpdate(id: string, at: Date): Promise<boolean> {
  const { count } = await prisma.chatBotUpdate.updateMany({
    where: { id, status: { in: ["FAILED", "KEPT"] } },
    data: { status: "SETTLED", handledAt: at },
  });
  return count === 1;
}

export function findUpdateById(id: string) {
  return prisma.chatBotUpdate.findUnique({ where: { id } });
}
