import { randomBytes } from "node:crypto";
import { limitsApi } from "../../modules/kernel/public/limits.js";
import { findBotChannel } from "../../repositories/chat-bots/chat-bot-update.repository.js";
import { updateChannel } from "../../repositories/notifications/notification.repository.js";
import { apiBaseUrl } from "../notifications/api-base-url.js";
import { writeSystemChannelConfig } from "../notifications/channel-admin.service.js";
import {
  callBot,
  ChatBotApiError,
  dialectOf,
  webhookSecretBeforeOf,
  webhookSecretOf,
} from "./client.js";
import { CHAT_BOT_API_TYPE } from "./provider.js";

/**
 * Telling a messenger where to post a bot's updates (M81 T81.16):
 * `quarkino chat:webhook:set <channelId>`.
 *
 * A new secret is made every time, so running the command again IS the
 * rotation. The secret is stored FIRST and the messenger is told second
 * (F-547): updates the messenger posts the moment it has the new secret are
 * checked against a secret the channel already holds, and a write that fails
 * leaves the messenger untouched. If the messenger refuses, the channel's
 * secret and address are put back as they were, and the caller is told so.
 *
 * An answer that never came is not a refusal (#341): the messenger may hold the
 * new secret or the old. It is asked once more, and if that is lost too the
 * channel accepts BOTH until a registration is answered, and the caller is told
 * to run it again. That run offers the same new secret, so there are never three.
 * An overlap of two secrets is how Stripe rolls a webhook endpoint's
 * (https://docs.stripe.com/webhooks).
 *
 * The secret is stored secret-boxed in the channel's
 * configuration, like its token, and is neither printed nor returned; what is
 * returned is the address without it.
 *
 * 🔒 This function, by the command or by the desk's route (D11 of #1470), is the
 * ONLY writer of the secret and of the address (M81 review A2). Both fields are declared `systemOwned`, and the channel API
 * refuses a request that would change either: an operator who could set the
 * secret to a value they know could post updates as anybody.
 *
 * 🔒 Where the dialect's proof is a path segment (Bale), the secret is part of
 * the URL the messenger posts to. This instance's own request log censors it
 * (`config/log-redact.ts`); a proxy in front of it writes its own access log,
 * and `docs/chat-bots.md` tells the operator to censor it there too.
 */

/** 32 random bytes, as `A-Za-z0-9_-`: what Telegram's `secret_token` takes, and a path segment. */
const newSecret = (): string => randomBytes(32).toString("base64url");

export class NotABotChannelError extends Error {
  constructor(channelId: string) {
    super(`"${channelId}" is not the id of a ${CHAT_BOT_API_TYPE} channel`);
    this.name = "NotABotChannelError";
  }
}

export class WebhookBusyError extends Error {
  constructor(channelId: string) {
    super(`the webhook of "${channelId}" is being set by somebody else`);
    this.name = "WebhookBusyError";
  }
}

/** The messenger did not take the new address: the channel was put back as it was. */
export class WebhookNotAcceptedError extends Error {
  constructor(
    readonly channelId: string,
    readonly refusal: unknown,
  ) {
    super(`the messenger did not take the webhook of "${channelId}"`);
    this.name = "WebhookNotAcceptedError";
  }
}

/** Nobody knows whether the messenger took the new secret: the channel accepts both (#341). */
export class WebhookUnansweredError extends Error {
  constructor(readonly channelId: string) {
    super(
      `the messenger did not answer, so it may post to "${channelId}" with the old secret or the ` +
        "new one; both are accepted until this is run again and answered",
    );
    this.name = "WebhookUnansweredError";
  }
}

/** A call whose answer was lost, or that broke on the messenger's side: it may have been carried out. */
const unanswered = (error: unknown): boolean =>
  error instanceof ChatBotApiError && (error.errorCode === null || error.errorCode >= 500);

export interface WebhookSet {
  readonly channelId: string;
  readonly dialect: string;
  /** Where the messenger posts, without the secret. */
  readonly url: string;
  readonly proof: "header" | "path";
}

export async function setChatWebhook(
  channelId: string,
  options: { baseUrl?: string } = {},
): Promise<WebhookSet> {
  const channel = await findBotChannel(channelId);
  if (!channel || channel.type !== CHAT_BOT_API_TYPE) throw new NotABotChannelError(channelId);
  const dialect = dialectOf(channel.config);

  const base = (options.baseUrl ?? apiBaseUrl()).replace(/\/+$/, "");
  const url = `${base}/webhooks/chat/${channel.id}`;
  // One at a time: of two that interleave, the messenger keeps one's secret and
  // the channel the other's, and every update is then refused.
  const turn = await limitsApi.acquire(`chat_bots:webhook:${channel.id}`, { ttlMs: 60_000 });
  if (!turn) throw new WebhookBusyError(channelId);
  try {
    const before = (channel.config ?? {}) as Record<string, unknown>;
    const held = readable(webhookSecretOf, before);
    const doubted = readable(webhookSecretBeforeOf, before);
    // The last run was never answered: the secret it made is offered again.
    const secret = held && doubted ? held : newSecret();
    const previous = doubted ?? held;
    await writeSystemChannelConfig(channel.id, {
      webhookSecret: secret,
      webhookUrl: url,
      ...(previous ? { webhookSecretBefore: previous } : {}),
    });
    const { params } = dialect.webhookRegistration(url, secret);
    const tell = () => callBot(channel.config, "setWebhook", params);
    try {
      await tell();
    } catch (error) {
      if (!unanswered(error)) {
        await restoreWebhookFields(channel.id, before);
        throw new WebhookNotAcceptedError(channel.id, error);
      }
      // Asked again with the same secret. Only a yes settles it: a refusal of the
      // second says nothing about what became of the first.
      await tell().catch(() => {
        throw new WebhookUnansweredError(channel.id);
      });
    }
    await dropPreviousSecret(channel.id);
  } finally {
    await turn.release();
  }
  return { channelId: channel.id, dialect: dialect.key, url, proof: dialect.webhookProof };
}

/** A stored secret, or null where there is none or it cannot be read. */
function readable(read: (stored: unknown) => string | null, stored: unknown): string | null {
  try {
    return read(stored);
  } catch {
    return null;
  }
}

/** The messenger said it holds the new secret: the one before it opens nothing more. */
async function dropPreviousSecret(channelId: string): Promise<void> {
  const now = { ...((await findBotChannel(channelId))?.config as Record<string, unknown> | null) };
  if (!("webhookSecretBefore" in now)) return;
  delete now.webhookSecretBefore;
  await updateChannel(channelId, { config: now as never });
}

/** Put back the fields this registration wrote, leaving every other field as it is now. */
async function restoreWebhookFields(
  channelId: string,
  before: Record<string, unknown>,
): Promise<void> {
  const now = ((await findBotChannel(channelId))?.config ?? {}) as Record<string, unknown>;
  const restored = { ...now };
  for (const field of ["webhookSecret", "webhookUrl", "webhookSecretBefore"]) {
    if (field in before) restored[field] = before[field];
    else delete restored[field];
  }
  await updateChannel(channelId, { config: restored as never });
}
