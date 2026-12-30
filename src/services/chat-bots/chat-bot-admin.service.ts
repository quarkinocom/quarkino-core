import { prisma } from "../../database/prisma.js";
import type { ChatBotUpdateStatus, Prisma } from "../../generated/prisma/client.js";
import { chatBotUpdateListContract } from "../../models/chat-bots/chat-bot-admin.schemas.js";
import { BadGatewayError, ConflictError, NotFoundError } from "../../utils/app-error.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { pageMeta } from "../../utils/pagination.js";
import {
  findUpdateById,
  closeReopened,
  reopenUpdate,
  settleUpdate,
} from "../../repositories/chat-bots/chat-bot-update.repository.js";
import { enqueueChatTurn } from "./queue.js";
import { ChatBotApiError, ChatBotConfigError } from "./client.js";
import {
  NotABotChannelError,
  setChatWebhook,
  WebhookBusyError,
  WebhookNotAcceptedError,
  WebhookUnansweredError,
  type WebhookSet,
} from "./webhook-registration.js";
import { assertSpeaksForTheInstance, type OrgReach } from "../authz/org-reach.js";

/**
 * What the desk reads and does of the bots (D11 of #1470). A bot is the
 * instance's, and its updates are everybody's who ever wrote to it: neither is
 * an organisation's to read or to point elsewhere.
 */
const BOTS_ARE_THE_INSTANCES = "chat_bots.bots_are_the_instances";

export interface ChatBotUpdateListQuery extends ListQueryInput {
  channelId?: string;
  userId?: string;
  status?: ChatBotUpdateStatus;
}

/**
 * The updates a messenger posted, without what they say: `payload` and the chat
 * are what a person wrote and where, and no operator needs either to see that a
 * payment notice settled nothing.
 */
export async function listChatBotUpdates(query: ChatBotUpdateListQuery, reach: OrgReach) {
  assertSpeaksForTheInstance(reach, BOTS_ARE_THE_INSTANCES);
  const resolved = chatBotUpdateListContract.resolve(query);
  const where: Prisma.ChatBotUpdateWhereInput = {
    AND: [
      resolved.where,
      query.channelId === undefined ? {} : { channelId: query.channelId },
      query.userId === undefined ? {} : { userId: query.userId },
      query.status === undefined ? {} : { status: query.status },
    ],
  };
  const [rows, total] = await Promise.all([
    prisma.chatBotUpdate.findMany({
      where,
      orderBy: resolved.orderBy,
      skip: resolved.page.skip,
      take: resolved.page.take,
      select: {
        id: true,
        channelId: true,
        updateId: true,
        kind: true,
        status: true,
        attempts: true,
        reason: true,
        detail: true,
        userId: true,
        receivedAt: true,
        handledAt: true,
      },
    }),
    prisma.chatBotUpdate.count({ where }),
  ]);
  return {
    updates: rows.map((row) => ({
      ...row,
      updateId: row.updateId.toString(),
      receivedAt: row.receivedAt.toISOString(),
      handledAt: row.handledAt?.toISOString() ?? null,
    })),
    ...pageMeta(total, resolved.page),
  };
}

/**
 * What `quarkino chat:webhook:set` does, at the desk. The address is the
 * instance's own and the secret is made here: a request chooses neither.
 */
export async function registerChatBotWebhook(
  channelId: string,
  reach: OrgReach,
): Promise<WebhookSet> {
  assertSpeaksForTheInstance(reach, BOTS_ARE_THE_INSTANCES);
  try {
    return await setChatWebhook(channelId);
  } catch (error) {
    if (error instanceof NotABotChannelError) {
      throw new NotFoundError({ messageKey: "notification.notification_channel_not_found" });
    }
    if (error instanceof WebhookBusyError) {
      throw new ConflictError({ messageKey: "chat_bots.webhook.busy" });
    }
    if (error instanceof ChatBotConfigError) {
      throw new ConflictError({ messageKey: "chat_bots.webhook.not_configured" });
    }
    if (error instanceof WebhookUnansweredError) {
      throw new BadGatewayError(undefined, { messageKey: "chat_bots.webhook.unanswered" });
    }
    if (error instanceof WebhookNotAcceptedError) {
      // The channel is as it was (F-547); the messenger is the one that said no.
      const cause = error.refusal;
      if (cause instanceof ChatBotConfigError) {
        throw new ConflictError({ messageKey: "chat_bots.webhook.not_configured" });
      }
      throw new BadGatewayError(undefined, {
        messageKey: "chat_bots.webhook.refused",
        params: { code: cause instanceof ChatBotApiError ? (cause.errorCode ?? "-") : "-" },
      });
    }
    throw error;
  }
}

const UPDATE_SELECT = {
  id: true,
  channelId: true,
  updateId: true,
  kind: true,
  status: true,
  attempts: true,
  reason: true,
  detail: true,
  userId: true,
  receivedAt: true,
  handledAt: true,
} as const;

async function updateView(id: string) {
  const row = await prisma.chatBotUpdate.findUniqueOrThrow({
    where: { id },
    select: UPDATE_SELECT,
  });
  return {
    ...row,
    updateId: row.updateId.toString(),
    receivedAt: row.receivedAt.toISOString(),
    handledAt: row.handledAt?.toISOString() ?? null,
  };
}

async function requireUpdate(id: string) {
  const row = await findUpdateById(id);
  if (!row) throw new NotFoundError({ messageKey: "chat_bots.update.not_found" });
  return row;
}

/**
 * Give a FAILED or KEPT update another go (F-545): it is a new update of its
 * chat, due now, with no attempts, and the chat's turn is asked for. Anything
 * else is 409, so a double click or two operators queue it once.
 */
export async function retryChatBotUpdate(id: string, reach: OrgReach) {
  assertSpeaksForTheInstance(reach, BOTS_ARE_THE_INSTANCES);
  const before = await requireUpdate(id);
  const reopened = await reopenUpdate(id);
  if (!reopened) {
    throw new ConflictError({
      messageKey: "chat_bots.update.not_retryable",
      terms: { status: `chat_bots.update.status_word.${before.status}` },
    });
  }
  try {
    await enqueueChatTurn({ channelId: reopened.channelId, chatId: reopened.chatId });
  } catch (error) {
    // Left as it was, so that the operator can ask again.
    await closeReopened(before);
    throw error;
  }
  return { update: await updateView(id), from: before.status };
}

/** Close a FAILED or KEPT update as looked at (F-545), so the next operator does not look again. */
export async function settleChatBotUpdate(id: string, reach: OrgReach) {
  assertSpeaksForTheInstance(reach, BOTS_ARE_THE_INSTANCES);
  const before = await requireUpdate(id);
  if (!(await settleUpdate(id, new Date()))) {
    throw new ConflictError({
      messageKey: "chat_bots.update.not_settleable",
      terms: { status: `chat_bots.update.status_word.${before.status}` },
    });
  }
  return { update: await updateView(id), from: before.status };
}
