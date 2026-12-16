import { logger } from "../../../lib/logger.js";
import { notificationDeliveryQueue } from "../../../lib/queue/queues.js";
import {
  advanceBroadcastFanOut,
  failBroadcast,
  findBroadcast,
  startBroadcastFanOut,
  writeBroadcastPage,
  type BroadcastDeliveryRow,
} from "../../../repositories/notifications/broadcast.repository.js";
import {
  findChannelById,
  findEventWithRoutes,
  markDeliverySkipped,
} from "../../../repositories/notifications/notification.repository.js";
import {
  findRecipientAccountsByIds,
  type RecipientAccount,
} from "../../../repositories/user/user.repository.js";
import { deliveryDecisionFor } from "../../account/notification-preferences.service.js";
import { getDefaultLocale, isEnabledLocale } from "../../i18n/locale-settings.js";
import { apiBaseUrl } from "../api-base-url.js";
import { channelAccepts, destinationPrefix } from "../channels/destination-match.js";
import { addressesUser, CHANNEL_ADDRESS, type ChannelKind } from "../channels/kinds.js";
import { reachOf } from "../channels/reach.js";
import { marketingBasisFor, unsubscribeUrlFor } from "../consent.js";
import { getEmailBrand } from "../email-brand.js";
import { effectiveLimitsFor, kindStoppedBecause } from "../limits.js";
import {
  accountRecipient,
  deliveryJobIdFor,
  NO_MARKETING_CONSENT,
  NO_UNSUBSCRIBE_LINK,
  wrongAddressFor,
  type NotificationDeliveryJobData,
} from "../notify.js";
import { INBOX_DELIVERY_KEY, INBOX_EVENT_KEY } from "../providers/inbox.provider.js";
import { findProvider } from "../providers/registry.js";
import type { NotificationChannelProvider } from "../providers/types.js";
import type { ChannelMessage } from "../render/contracts.js";
import { RenderContractError, type TemplateSource } from "../render/for-contract.js";
import { resolveTemplateForSend } from "../render/resolve-template.js";
import {
  BROADCAST_EVENT,
  contentForLocale,
  copyRefusal,
  renderBroadcastMessage,
  type BroadcastClass,
  type BroadcastContent,
} from "./message.js";
import { declaredBroadcastAudience } from "./registry.js";
import { settleBroadcast } from "./settle.js";

/**
 * The fan-out of one broadcast (M81 T81.17): page the audience, decide each
 * person, write their delivery, enqueue it.
 *
 * ## What makes it safe to kill
 *
 * A worker dies between any two statements, and the job is run again. Three
 * things make the second run finish what the first began, with nobody sent to
 * twice and nobody missed:
 *
 * - **A delivery per person and broadcast.** Its dedupe key is
 *   `broadcast:<id>:<account>` and the column is unique, so a page written
 *   twice is one set of rows. This is the durable half: a queue's job id
 *   stops a duplicate only while the earlier job is still kept
 *   (docs.bullmq.io/guide/jobs/job-ids), and a row is kept for ninety days.
 * - **The cursor moves last.** A page's rows are written, then every one of
 *   them still waiting is enqueued, then the cursor is moved past the page.
 *   Killed before the move, the page is done again: its rows are already
 *   there, and a row that had no job yet gets one. A row is never left
 *   waiting with nothing to send it.
 * - **The cursor is the broadcast's**, in Postgres with the rows it stands
 *   for, not in the job: a job lost with its queue is started again from the
 *   row.
 *
 * What it cannot promise is a provider's side: a message a gateway accepted
 * in the instant before the worker died is sent again when its job is. That
 * is at-least-once, the outbox pattern's own caveat
 * (microservices.io/patterns/data/transactional-outbox.html), and it would
 * take the gateway's own idempotency key to close.
 *
 * ## What paces it
 *
 * The channel's rate: its provider's declared limit, with the operator's
 * override on top (`effectiveLimitsFor`), the one the delivery worker
 * enforces. Each delivery is enqueued with the delay that puts it one
 * interval after the one before, so the queue releases them at the rate and
 * the worker's cap stays what it was, the backstop. Without the pacing, a
 * thousand jobs meet a cap of twenty a second at once and the cap answers by
 * retrying them. The time the last one was paced to is kept with the cursor,
 * so a restart continues the schedule and does not start a second one on top
 * of it. A vendor that answers "wait" is the worker's to obey, per delivery.
 *
 * Every broadcast delivery is enqueued with a priority, and a notification
 * has none: BullMQ serves a job without a priority before any with one
 * (docs.bullmq.io/guide/jobs/prioritized), so a sign-in code is never behind
 * an announcement to everybody.
 */

/** Accounts read from the audience, and deliveries written, at a time. */
export const BROADCAST_PAGE_SIZE = 100;

/**
 * The priority of a broadcast's delivery. Any number is behind a job that has
 * none; this one leaves room on both sides for a later class of bulk send.
 */
export const BROADCAST_DELIVERY_PRIORITY = 100;

/**
 * The share of a channel's rate a broadcast is paced at. Under the whole of
 * it on purpose: a queue releases a delayed job when it gets to it, not on the
 * instant, so a schedule drawn at exactly the limit bunches into the limit,
 * and every bunch is a round of postponements. The tenth left over is also
 * what a sign-in code sent meanwhile goes out in. Sending below a stated
 * limit is the vendors' own advice (braze.com/docs/api/api_limits).
 */
export const BROADCAST_PACING_SHARE = 0.9;

/** How a delivery of a broadcast is keyed: one per person, whatever is run twice. */
export const broadcastDedupeKey = (broadcastId: string, userId: string): string =>
  `broadcast:${broadcastId}:${userId}`;

/** Where a test stops the fan-out, to stand in for a worker that was killed there. */
export type FanOutPoint = "page_written" | "page_enqueued" | "page_advanced";

export interface FanOutHooks {
  /** Called after each step of each page. Throwing is the kill. */
  at?: (point: FanOutPoint, page: number) => void | Promise<void>;
  now?: () => Date;
}

export type FanOutResult = "finished" | "stopped" | "failed" | "not_due";

interface Prepared {
  row: BroadcastDeliveryRow;
  /** Set for a row to be sent: where, and what. */
  send?: { to: string; message: ChannelMessage };
}

interface FanOutContext {
  broadcastId: string;
  eventKey: string;
  messageClass: BroadcastClass;
  content: BroadcastContent;
  channel: NonNullable<Awaited<ReturnType<typeof findChannelById>>>;
  provider: NotificationChannelProvider;
  kind: ChannelKind;
  defaultLocale: string;
  siteName: string;
  brand: Awaited<ReturnType<typeof getEmailBrand>>;
  /** The class's copy per locale, resolved once per run. */
  copies: Map<string, TemplateSource | null>;
}

async function copyFor(context: FanOutContext, locale: string): Promise<TemplateSource | null> {
  if (!context.copies.has(locale)) {
    context.copies.set(
      locale,
      await resolveTemplateForSend(
        context.eventKey,
        context.kind,
        "USER",
        locale,
        context.defaultLocale,
      ),
    );
  }
  return context.copies.get(locale) ?? null;
}

/**
 * One person, decided: sent to, or passed over with the reason.
 *
 * The checks are the ones `notify()` makes of a recipient, asked of the same
 * functions and recorded in the same words, in the order it asks them. A
 * person the channel cannot reach is passed over HERE, as skipped, and not
 * left for the worker to fail: nothing was tried.
 */
async function prepare(
  context: FanOutContext,
  userId: string,
  account: RecipientAccount | undefined,
  stopped: string | null,
): Promise<Prepared> {
  const { kind, channel, provider } = context;
  const candidate = account ? (account.panelLocale ?? account.locale) : context.defaultLocale;
  const locale = (await isEnabledLocale(candidate)) ? candidate : context.defaultLocale;
  const own = account
    ? addressesUser(kind)
      ? account.id
      : CHANNEL_ADDRESS[kind] === "phone"
        ? account.phone
        : account.email
    : null;

  const base = {
    broadcastId: context.broadcastId,
    eventKey: context.eventKey,
    channelType: channel.type,
    channelKind: kind,
    audience: "USER" as const,
    recipient: own ?? accountRecipient(userId),
    locale,
    dedupeKey: broadcastDedupeKey(context.broadcastId, userId),
    userId: account?.id ?? null,
  };
  const skip = (reason: string): Prepared => ({
    row: { ...base, channelId: null, status: "SKIPPED", error: reason },
  });

  if (!account) return skip("no active account with this id");
  if (!own) return skip(wrongAddressFor(kind));
  if (stopped) return skip(stopped);

  const decision = deliveryDecisionFor(context.eventKey, kind, {
    rows: account.notificationPreferences,
    bag: account.preferences,
  });
  if (!decision.deliver) return skip(decision.reason ?? "recipient opted out");

  let unsubscribeUrl: string | undefined;
  if (context.messageClass === "marketing") {
    // Consent is recorded against an email address: an account without one
    // has given none. No soft opt-in here: an audience is not a list of
    // customers anybody vouched for.
    const basis = account.email
      ? await marketingBasisFor(account.email, { existingCustomer: false, hasAccount: true })
      : null;
    if (!basis || !account.email) return skip(NO_MARKETING_CONSENT);
    unsubscribeUrl = await unsubscribeUrlFor(account.email, apiBaseUrl());
    if (!unsubscribeUrl) return skip(NO_UNSUBSCRIBE_LINK);
  }

  if (!channelAccepts(channel.destinationMatch, own)) {
    return skip(`no ${kind} channel accepts ${destinationPrefix(own)}`);
  }
  const reach = await reachOf(provider, channel.config, own);
  if (!reach.reached) return skip(reach.reason);

  const chosen = contentForLocale(context.content, locale, context.defaultLocale);
  if (!chosen) return skip("the broadcast has no content for this locale");
  const copy = await copyFor(context, chosen.locale);
  if (!copy) return skip("no template");
  const refusal = copyRefusal(copy, context.messageClass);
  if (refusal) return skip(refusal);

  try {
    const message = renderBroadcastMessage(copy, chosen.content, {
      contract: provider.renderContract,
      to: own,
      siteName: context.siteName,
      brand: context.brand,
      ...(unsubscribeUrl ? { unsubscribeUrl } : {}),
      data: { broadcastId: context.broadcastId },
    });
    return {
      row: { ...base, locale: chosen.locale, channelId: channel.id, status: "QUEUED" },
      send: { to: own, message },
    };
  } catch (err) {
    return skip(err instanceof RenderContractError ? err.message : "render failed");
  }
}

/**
 * Run, or resume, the fan-out of one broadcast. Called by its queue's worker;
 * safe to call again at any point, by design.
 */
export async function runBroadcastFanOut(
  broadcastId: string,
  hooks: FanOutHooks = {},
): Promise<FanOutResult> {
  const now = hooks.now ?? (() => new Date());
  let broadcast = await findBroadcast(broadcastId);
  if (!broadcast) return "stopped";

  if (broadcast.status === "QUEUED") {
    // Its job is delayed to `scheduledAt`; one that arrives early waits.
    if (broadcast.scheduledAt && broadcast.scheduledAt.getTime() > now().getTime()) {
      return "not_due";
    }
    await startBroadcastFanOut(broadcastId, now());
    broadcast = await findBroadcast(broadcastId);
  }
  if (!broadcast || broadcast.status !== "SENDING") return "stopped";

  const fail = async (reason: string): Promise<FanOutResult> => {
    logger.error({ broadcastId, reason }, "broadcast fan-out cannot go on");
    await failBroadcast(broadcastId, reason, now());
    return "failed";
  };

  if (!broadcast.fannedOutAt) {
    const audience = declaredBroadcastAudience(broadcast.audienceKey);
    if (!audience) return fail(`no composed module declares the audience ${broadcast.audienceKey}`);
    let params: unknown;
    try {
      params = audience.params ? audience.params(broadcast.audienceParams) : {};
    } catch {
      return fail("the audience no longer accepts the parameters it was saved with");
    }
    const channel = await findChannelById(broadcast.channelId);
    const provider = channel ? findProvider(channel.type) : undefined;
    if (!channel || !channel.isActive || !provider) {
      return fail("the channel is gone, switched off, or its provider is not composed");
    }
    const messageClass = broadcast.messageClass as BroadcastClass;
    const eventKey = BROADCAST_EVENT[messageClass];
    const event = await findEventWithRoutes(eventKey);
    if (!event?.isEnabled) return fail(`the notification event ${eventKey} is switched off`);

    const brand = await getEmailBrand();
    const context: FanOutContext = {
      broadcastId,
      eventKey,
      messageClass,
      content: broadcast.content as unknown as BroadcastContent,
      channel,
      provider,
      kind: provider.kind,
      defaultLocale: await getDefaultLocale(),
      siteName: brand.name,
      brand,
      copies: new Map(),
    };
    const limits = await effectiveLimitsFor(provider.limits, provider.kind);
    const intervalMs = Math.ceil(
      (limits.windowSeconds * 1000) / (limits.ratePerWindow * BROADCAST_PACING_SHARE),
    );

    for (let page = 1; ; page += 1) {
      const current = await findBroadcast(broadcastId);
      if (!current || current.status !== "SENDING") return "stopped";
      if (current.fannedOutAt) break;

      const from = current.fanOutCursor;
      const read = await audience.page(params, from, BROADCAST_PAGE_SIZE);
      if (read.cursor !== null && read.cursor === from) {
        return fail("the audience answered the cursor it was given: it cannot be paged");
      }
      const userIds = [...new Set(read.userIds)];
      const accounts = await findRecipientAccountsByIds(userIds);
      const stopped = (await kindStoppedBecause(context.kind))?.reason ?? null;
      const prepared: Prepared[] = [];
      for (const userId of userIds) {
        prepared.push(await prepare(context, userId, accounts.get(userId), stopped));
      }

      const written = await writeBroadcastPage(
        broadcastId,
        prepared.map((entry) => entry.row),
      );
      if (written === null) return "stopped";
      await hooks.at?.("page_written", page);

      // Every row of the page that is still waiting gets its job: the ones
      // written now, and the ones a killed run wrote and never enqueued. A job
      // that is already there is left as it is by its id.
      const waiting = new Map(
        written.filter((row) => row.status === "QUEUED").map((row) => [row.dedupeKey, row.id]),
      );
      let slot = Math.max(now().getTime(), current.pacedUntil?.getTime() ?? 0);
      for (const entry of prepared) {
        const deliveryId = waiting.get(entry.row.dedupeKey);
        if (!deliveryId) continue;
        if (!entry.send) {
          // A killed run wrote this row to be sent, and the person has since
          // become somebody who is passed over: the row says so, and does not
          // wait for a job nobody will add.
          await markDeliverySkipped(deliveryId, entry.row.error ?? "passed over");
          continue;
        }
        const message = entry.send.message;
        if (message.shape === "inbox") {
          message.data = {
            ...message.data,
            [INBOX_DELIVERY_KEY]: deliveryId,
            [INBOX_EVENT_KEY]: eventKey,
          };
        }
        const data: NotificationDeliveryJobData = {
          deliveryId,
          channelKind: context.kind,
          route: [{ channelId: channel.id, channelType: channel.type }],
          to: entry.send.to,
          locale: entry.row.locale,
          rendered: { [provider.renderContract]: message },
          broadcastId,
        };
        await notificationDeliveryQueue.add("deliver", data, {
          jobId: deliveryJobIdFor(entry.row.dedupeKey),
          delay: Math.max(0, slot - now().getTime()),
          priority: BROADCAST_DELIVERY_PRIORITY,
        });
        slot += intervalMs;
      }
      await hooks.at?.("page_enqueued", page);

      await advanceBroadcastFanOut(broadcastId, from, {
        cursor: read.cursor,
        pacedUntil: new Date(slot),
        fannedOutAt: read.cursor === null ? now() : null,
      });
      await hooks.at?.("page_advanced", page);
      if (read.cursor === null) break;
    }
  }

  // An audience of nobody, or one whose every member was passed over, has
  // nothing left to wait for: it is finished here and not by a delivery.
  await settleBroadcast(broadcastId, now());
  return "finished";
}
