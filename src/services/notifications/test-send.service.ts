import { randomUUID } from "node:crypto";
import type { NotificationAudience } from "../../generated/prisma/enums.js";
import { notificationDeliveryQueue } from "../../lib/queue/queues.js";
import {
  createDelivery,
  listPushSubscriptions,
} from "../../repositories/notifications/notification.repository.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import { BadRequestError, NotFoundError } from "../../utils/app-error.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { getEmailBrand } from "./email-brand.js";
import { channelsForKind } from "./channels/for-kind.js";
import type { ChannelKind } from "./channels/kinds.js";
import { getEventDefinition } from "./events/registry.js";
import { kindStoppedBecause } from "./limits.js";
import { eventFeatureOff } from "./event-feature.js";
import { deliveryJobIdFor, type NotificationDeliveryJobData } from "./notify.js";
import { findProvider, transportTypeForKind } from "./providers/registry.js";
import { patternsForRoute } from "./patterns/resolve.js";
import type { ChannelMessage, RenderContract } from "./render/contracts.js";
import { renderForContract, RenderContractError } from "./render/for-contract.js";
import { contextForReader, readerFormat } from "./render/reader.js";
import { resolveTemplateForSend } from "./render/resolve-template.js";

/**
 * One real message, to the operator who asked for it (M51 T51.3b, #343).
 *
 * ## There is no destination parameter, and that is the feature
 *
 * #343 AC4 asks that a test send only ever reach the requesting operator's own
 * verified address. The strongest form of that rule is not a check — it is the
 * absence of the field: an endpoint with nowhere to put a destination cannot be
 * argued into accepting one, and no later refactor can weaken a parameter that
 * does not exist. The address is read here, server-side, from the acting
 * account, following the rule `NotificationDelivery.originType` already states
 * in its own doc comment: an endpoint that mails an address somebody posted is
 * a spam relay.
 *
 * ## It is a real send, and it is billed
 *
 * The delivery row and the queue job are the ones an ordinary send writes, so
 * the attempt row, the provider call, the failure classification and the cost
 * are all real (#343 AC5). What it is NOT is part of the delivery analytics —
 * `isTest` keeps an operator checking an SMS template out of the figure that
 * says how the shop is serving customers.
 *
 * ## Not `candidateChannels`
 *
 * That one walks the event's configured ROUTE, and a test send is not routed:
 * it is addressed. An operator testing an SMS template should not need a route
 * step for the ADMIN audience to exist before they can see the message. So the
 * channels here are the active ones of the kind that accept this destination —
 * which is `candidateChannels`'s own last resort, reached directly.
 */

export interface TestSendResult {
  /** `QUEUED`, or `SKIPPED` with the reason an ordinary send would record. */
  status: "QUEUED" | "SKIPPED";
  channelKind: ChannelKind;
  locale: string;
  /** What the operator will receive it on, so they know where to look. */
  destination: string;
  error?: string;
}

/**
 * Where this operator can be reached on this kind — and nowhere else.
 *
 * Verification is required for the kinds that carry an address, because an
 * unverified one belongs to whoever typed it. `inbox` and `push` address the
 * ACCOUNT rather than an address, so there is nothing to verify: the session
 * proves it.
 */
export async function ownDestinationFor(
  userId: string,
  kind: ChannelKind,
): Promise<{ to: string } | { refusal: string }> {
  const user = await findUserById(userId);
  if (!user) throw new NotFoundError({ messageKey: "auth.user_gone" });

  switch (kind) {
    case "email":
      if (!user.email || !user.emailVerifiedAt) {
        return { refusal: "notification.test_send_email_unverified" };
      }
      return { to: user.email };
    case "sms":
      if (!user.phone || !user.phoneVerifiedAt) {
        return { refusal: "notification.test_send_phone_unverified" };
      }
      return { to: user.phone };
    case "push": {
      // A push test with no registered browser has nowhere to arrive, and
      // "queued" would be the wrong answer to give an operator waiting for it.
      const devices = await listPushSubscriptions(user.id);
      if (devices.length === 0) return { refusal: "notification.test_send_no_push_device" };
      return { to: user.id };
    }
    case "inbox":
      return { to: user.id };
    // The operator's account: the worker finds their subject at the identity
    // provider each chat channel names, and passes over a channel where they
    // have none (M81 T81.15).
    case "chat":
      return { to: user.id };
  }
}

/** The active channels of this kind that accept this destination. */
export async function testSendTemplateForAdmin(
  eventKey: string,
  channelKind: ChannelKind,
  audience: NotificationAudience,
  locale: string,
  operatorId: string,
): Promise<TestSendResult> {
  const definition = getEventDefinition(eventKey);
  if (!definition)
    throw new NotFoundError({ messageKey: "notification.notification_event_not_found" });
  if (!definition.channels.includes(channelKind)) {
    throw new BadRequestError({
      messageKey: "notification.event_channel_unsupported",
      params: { event: eventKey, channel: channelKind },
    });
  }

  const own = await ownDestinationFor(operatorId, channelKind);
  if ("refusal" in own) throw new BadRequestError({ messageKey: own.refusal });
  const to = own.to;

  const skip = async (error: string): Promise<TestSendResult> => {
    await createDelivery({
      eventKey,
      channelType: transportTypeForKind(channelKind),
      channelKind,
      channelId: null,
      audience,
      recipient: to,
      locale,
      status: "SKIPPED",
      dedupeKey: null,
      error,
      userId: operatorId,
      isTest: true,
    });
    return { status: "SKIPPED", channelKind, locale, destination: to, error };
  };

  // The same refusal an ordinary send gets, from the same check and with the
  // same words (#343 AC6). A second string here would be a second answer to
  // "why did nothing go out".
  const feature = await eventFeatureOff(definition, {});
  if (feature) return skip(`the ${feature} feature this event belongs to is off`);
  const stopped = await kindStoppedBecause(channelKind);
  if (stopped) return skip(stopped.reason);

  const template = await resolveTemplateForSend(
    eventKey,
    channelKind,
    audience,
    locale,
    await getDefaultLocale(),
  );
  if (!template) return skip("no template");

  const channels = await channelsForKind(channelKind, to);
  if (channels.length === 0) return skip(`no ${channelKind} channel accepts this destination`);

  // Sample context, exactly as the preview builds it — an operator comparing
  // the two is comparing the same message.
  // `siteName` is ambient on the send path — every template may use it and no
  // caller supplies it — so it is ambient here too, and spread the same way
  // round: a declared variable of that name still wins.
  const brand = await getEmailBrand();
  const sample = {
    siteName: brand.name,
    ...Object.fromEntries(definition.variables.map((name) => [name, `[${name}]`])),
  };
  const format = await readerFormat();
  const contextIn = (language: string) => contextForReader(sample, language, format);
  const copyLocale = template.locale ?? locale;
  const context = contextIn(copyLocale);

  const rendered: Partial<Record<RenderContract, ChannelMessage>> = {};
  let renderFailure: string | null = null;
  for (const channel of channels) {
    const provider = findProvider(channel.type);
    if (!provider || rendered[provider.renderContract]) continue;
    try {
      rendered[provider.renderContract] = renderForContract(template, context, {
        contract: provider.renderContract,
        to,
        brand,
      });
    } catch (err) {
      renderFailure = err instanceof RenderContractError ? err.message : "render failed";
    }
  }
  if (Object.keys(rendered).length === 0) {
    return skip(renderFailure ?? "no renderable channel");
  }

  // A fresh dedupe key every time: two test sends in a row are two messages,
  // which is the whole point of pressing the button twice.
  const dedupeKey = `test-send:${eventKey}:${channelKind}:${operatorId}:${randomUUID()}`;
  const delivery = await createDelivery({
    eventKey,
    channelType: channels[0]!.type,
    channelKind,
    channelId: channels[0]!.id,
    audience,
    recipient: to,
    locale,
    status: "QUEUED",
    dedupeKey,
    userId: operatorId,
    isTest: true,
  });
  if (!delivery) return skip("a test send with this key is already queued");

  const jobData: NotificationDeliveryJobData = {
    deliveryId: delivery.id,
    channelKind,
    route: channels.map((c) => ({ channelId: c.id, channelType: c.type })),
    to,
    locale,
    rendered,
    // F-538: what the real send carries. A pattern's code is the channel's, so
    // an event sent as a pattern is tested as one, in the form the event has.
    ...(channelKind === "sms"
      ? {
          patterns: await patternsForRoute({
            eventKey,
            audience,
            locales: [...new Set([locale, await getDefaultLocale()])],
            channels,
            to,
            contextIn,
            template: { ...template, locale: copyLocale },
          }),
        }
      : {}),
  };
  await notificationDeliveryQueue.add("deliver", jobData, { jobId: deliveryJobIdFor(dedupeKey) });

  return { status: "QUEUED", channelKind, locale, destination: to };
}
