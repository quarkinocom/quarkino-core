import { prisma } from "../../database/prisma.js";
import type { ChatBotUpdateStatus, Prisma } from "../../generated/prisma/client.js";
import { chatBotUpdateListContract } from "../../models/chat-bots/chat-bot-admin.schemas.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { pageMeta } from "../../utils/pagination.js";
import { ChatBotApiError, ChatBotConfigError } from "./client.js";
import {
  NotABotChannelError,
  setChatWebhook,
  WebhookBusyError,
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
    if (error instanceof ChatBotApiError) {
      throw new ConflictError({
        messageKey: "chat_bots.webhook.refused",
        params: { code: error.errorCode ?? "-" },
      });
    }
    throw error;
  }
}
