import { randomUUID } from "node:crypto";
import { prisma } from "../../database/prisma.js";
import { deleteIfPresent } from "../../database/claim.js";
import { isRecordNotFound } from "../../database/record-not-found.js";
import type { Prisma } from "../../generated/prisma/client.js";
import {
  webhookDeliveryListContract,
  webhookSubscriptionListContract,
} from "../../models/admin/webhook.schemas.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { pageMeta } from "../../utils/pagination.js";
import { assertSpeaksForTheInstance } from "../authz/org-reach.js";
import type { OrgReach } from "../authz/org-reach.js";
import { publishedEvent, publishedEvents } from "../events/registry.js";
import { isLocalName, isPrivateAddress } from "../export/destinations/endpoint.js";
import { listDateContext } from "../settings/report-settings.js";
import { TEST_EVENT_KEY, webhookEventEntries } from "./catalogue.js";
import { enqueueWebhookSend, type DeliveryStatus } from "./deliveries.js";
import { newSecret, rotatedSecrets } from "./signing.js";

/**
 * Webhook subscriptions as an operator manages them (#1246 T5; W7, W8, W9,
 * W10 of `docs/milestones/1246-outbound-webhooks.md`).
 *
 * Every function asks first whether the caller speaks for the instance: a
 * subscription receives every organisation's events, and four of the events
 * name no organisation at all (W10). Asked before any row is read, so the
 * answer is about the caller's standing and never about a row.
 *
 * Nothing here returns a secret but `createWebhookSubscription` and
 * `rotateWebhookSecret`, each the one time it is made.
 */

export const SUBSCRIPTIONS_ARE_THE_INSTANCES = "webhook.subscriptions_are_the_instances";

const SELECT = {
  id: true,
  url: true,
  description: true,
  events: true,
  enabled: true,
  disabledReason: true,
  disabledAt: true,
  lastSuccessAt: true,
  failingSince: true,
  previousSecretExpiresAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

type Row = Prisma.WebhookSubscriptionGetPayload<{ select: typeof SELECT }>;

const iso = (date: Date | null) => date?.toISOString() ?? null;

export function webhookSubscriptionView(row: Row) {
  return {
    id: row.id,
    url: row.url,
    description: row.description,
    events: row.events,
    enabled: row.enabled,
    disabledReason: row.disabledReason,
    disabledAt: iso(row.disabledAt),
    lastSuccessAt: iso(row.lastSuccessAt),
    failingSince: iso(row.failingSince),
    previousSecretExpiresAt: iso(row.previousSecretExpiresAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export type WebhookSubscriptionView = ReturnType<typeof webhookSubscriptionView>;

const notFound = () => new NotFoundError({ messageKey: "webhook.not_found" });

const refuseUrl = (messageKey: string) => new ValidationError({ url: messageKey }, { messageKey });

/**
 * 🔒 The URL as it is stored, or the refusal (W7). Read from the string and
 * nothing else: `https:`, no credentials in it, and a host that is neither a
 * private, loopback or link-local address nor a name that only means
 * something inside a network (`localhost`, a bare label, `.local`,
 * `.internal`). No name is resolved here: what a name resolves to is judged by
 * `safeFetch` on the socket of each send, where a rebinding cannot slip past.
 */
export function checkedWebhookUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw refuseUrl("webhook.url_invalid");
  }
  if (url.protocol !== "https:") throw refuseUrl("webhook.url_not_https");
  if (url.username !== "" || url.password !== "") throw refuseUrl("webhook.url_invalid");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "" || isLocalName(host) || isPrivateAddress(host)) {
    throw refuseUrl("webhook.url_private");
  }
  return url.toString();
}

/**
 * Every key a domain event composed here declares and a webhook may be sent,
 * or the refusal naming the first that is not. An internal event is refused as
 * unknown: to a receiver it does not exist.
 */
function checkedEvents(events: readonly string[]): string[] {
  const unknown = events.find((key) => !publishedEvent(key));
  if (unknown !== undefined) {
    throw new ValidationError(
      { events: "webhook.event_unknown" },
      { messageKey: "webhook.event_unknown", params: { event: unknown } },
    );
  }
  return [...events];
}

export interface CreateWebhookSubscriptionInput {
  url: string;
  events: string[];
  description?: string | null;
  enabled?: boolean;
}

export interface UpdateWebhookSubscriptionInput {
  url?: string;
  events?: string[];
  description?: string | null;
  enabled?: boolean;
}

export async function listWebhookSubscriptions(reach: OrgReach, query: ListQueryInput) {
  assertSpeaksForTheInstance(reach, SUBSCRIPTIONS_ARE_THE_INSTANCES);
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = webhookSubscriptionListContract.resolve(query, dateContext);
  const [rows, total] = await Promise.all([
    prisma.webhookSubscription.findMany({
      where,
      select: SELECT,
      orderBy,
      skip: page.skip,
      take: page.take,
    }),
    prisma.webhookSubscription.count({ where }),
  ]);
  return { webhookSubscriptions: rows.map(webhookSubscriptionView), ...pageMeta(total, page) };
}

export async function getWebhookSubscription(reach: OrgReach, id: string) {
  assertSpeaksForTheInstance(reach, SUBSCRIPTIONS_ARE_THE_INSTANCES);
  const row = await prisma.webhookSubscription.findUnique({ where: { id }, select: SELECT });
  if (!row) throw notFound();
  return { webhookSubscription: webhookSubscriptionView(row) };
}

/** A new subscription, and its secret in the clear: the one time it is shown (W8). */
export async function createWebhookSubscription(
  reach: OrgReach,
  input: CreateWebhookSubscriptionInput,
  createdById: string,
) {
  assertSpeaksForTheInstance(reach, SUBSCRIPTIONS_ARE_THE_INSTANCES);
  const url = checkedWebhookUrl(input.url);
  const events = checkedEvents(input.events);
  const secret = newSecret();
  const row = await prisma.webhookSubscription.create({
    data: {
      url,
      events,
      description: input.description ?? null,
      enabled: input.enabled ?? true,
      secret: secret.sealed,
      createdById,
    },
    select: SELECT,
  });
  return { webhookSubscription: webhookSubscriptionView(row), secret: secret.plaintext };
}

/**
 * Change a subscription. Switching it on clears why and when it was switched
 * off and since when it failed: the next failure starts the three days anew.
 * Answers the fields that changed, for the audit entry.
 */
export async function updateWebhookSubscription(
  reach: OrgReach,
  id: string,
  input: UpdateWebhookSubscriptionInput,
) {
  assertSpeaksForTheInstance(reach, SUBSCRIPTIONS_ARE_THE_INSTANCES);
  const data: Prisma.WebhookSubscriptionUpdateInput = {};
  if (input.url !== undefined) data.url = checkedWebhookUrl(input.url);
  if (input.events !== undefined) data.events = checkedEvents(input.events);
  if (input.description !== undefined) data.description = input.description;
  if (input.enabled !== undefined) {
    data.enabled = input.enabled;
    if (input.enabled) {
      data.disabledReason = null;
      data.disabledAt = null;
      data.failingSince = null;
    }
  }
  const row = await prisma.webhookSubscription
    .update({ where: { id }, data, select: SELECT })
    .catch((error: unknown) => {
      throw isRecordNotFound(error) ? notFound() : error;
    });
  return {
    webhookSubscription: webhookSubscriptionView(row),
    changed: Object.keys(input).sort(),
  };
}

/** Delete a subscription, and with it its log. Answers what it was, for the audit entry. */
export async function deleteWebhookSubscription(reach: OrgReach, id: string) {
  assertSpeaksForTheInstance(reach, SUBSCRIPTIONS_ARE_THE_INSTANCES);
  // Read for the audit entry; the delete itself asks and answers in one
  // statement, so the loser of a race is told 404, as one who was simply
  // second is.
  const existing = await prisma.webhookSubscription.findUnique({ where: { id }, select: SELECT });
  if (!existing || !(await deleteIfPresent(prisma.webhookSubscription, { id }))) {
    throw notFound();
  }
  return webhookSubscriptionView(existing);
}

// --- a subscription's deliveries, its secret, its test (T6) ------------------------

const DELIVERY_SELECT = {
  id: true,
  eventId: true,
  eventKey: true,
  status: true,
  attempts: true,
  resends: true,
  nextAttemptAt: true,
  lastAttemptAt: true,
  lastStatusCode: true,
  lastError: true,
  deliveredAt: true,
  occurredAt: true,
  createdAt: true,
} as const;

type DeliveryRow = Prisma.WebhookDeliveryGetPayload<{ select: typeof DELIVERY_SELECT }>;

/** A delivery as the desk shows it: what was sent and what it was answered, never the payload. */
export function webhookDeliveryView(row: DeliveryRow) {
  return {
    id: row.id,
    eventId: row.eventId,
    eventKey: row.eventKey,
    status: row.status as DeliveryStatus,
    attempts: row.attempts,
    resends: row.resends,
    nextAttemptAt: iso(row.nextAttemptAt),
    lastAttemptAt: iso(row.lastAttemptAt),
    lastStatusCode: row.lastStatusCode,
    lastError: row.lastError,
    deliveredAt: iso(row.deliveredAt),
    occurredAt: row.occurredAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

export type WebhookDeliveryView = ReturnType<typeof webhookDeliveryView>;

export interface WebhookDeliveryListQuery extends ListQueryInput {
  status?: DeliveryStatus;
  eventKey?: string;
}

const deliveryNotFound = () => new NotFoundError({ messageKey: "webhook.delivery_not_found" });

const switchedOff = () => new ConflictError({ messageKey: "webhook.subscription_disabled" });

/** The subscription as a sender needs it, or 404. */
async function subscriptionOrNotFound(id: string) {
  const row = await prisma.webhookSubscription.findUnique({ where: { id }, select: SELECT });
  if (!row) throw notFound();
  return row;
}

/** What was sent to one subscription and what it answered, newest first (W9). */
export async function listWebhookDeliveries(
  reach: OrgReach,
  subscriptionId: string,
  query: WebhookDeliveryListQuery,
) {
  assertSpeaksForTheInstance(reach, SUBSCRIPTIONS_ARE_THE_INSTANCES);
  await subscriptionOrNotFound(subscriptionId);
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const resolved = webhookDeliveryListContract.resolve(query, dateContext);
  const where: Prisma.WebhookDeliveryWhereInput = {
    AND: [
      resolved.where,
      {
        subscriptionId,
        ...(query.status !== undefined ? { status: query.status } : {}),
        ...(query.eventKey !== undefined ? { eventKey: query.eventKey } : {}),
      },
    ],
  };
  const [rows, total] = await Promise.all([
    prisma.webhookDelivery.findMany({
      where,
      select: DELIVERY_SELECT,
      orderBy: resolved.orderBy,
      skip: resolved.page.skip,
      take: resolved.page.take,
    }),
    prisma.webhookDelivery.count({ where }),
  ]);
  return { webhookDeliveries: rows.map(webhookDeliveryView), ...pageMeta(total, resolved.page) };
}

/**
 * Send one delivery again (W9): the same event, the same `webhook-id`, a new
 * round of ten attempts. Only one that is no longer to be tried, delivered or
 * failed (409 `webhook.delivery_pending` while it is), and only to a
 * subscription that is on (409 `webhook.subscription_disabled`).
 *
 * The write asks and answers in one statement: the row is put back only while
 * it is still delivered or failed and its subscription still on, so of two
 * operators re-sending at once one is told it is pending, and a delivery is
 * never in two rounds. Its send goes on the queue after, under a job id of its
 * own; if the queue is unreachable, the sweep finds the row due.
 */
export async function resendWebhookDelivery(
  reach: OrgReach,
  subscriptionId: string,
  deliveryId: string,
) {
  assertSpeaksForTheInstance(reach, SUBSCRIPTIONS_ARE_THE_INSTANCES);
  const subscription = await subscriptionOrNotFound(subscriptionId);
  const row = await prisma.webhookDelivery
    .update({
      where: {
        id: deliveryId,
        subscriptionId,
        status: { not: "PENDING" },
        subscription: { enabled: true },
      },
      data: {
        status: "PENDING",
        attempts: 0,
        resends: { increment: 1 },
        nextAttemptAt: new Date(),
        deliveredAt: null,
      },
      select: DELIVERY_SELECT,
    })
    .catch(async (error: unknown) => {
      if (!isRecordNotFound(error)) throw error;
      // Which of the three it was, read after the write refused: the answer is
      // about the row as it stands now.
      const now = await prisma.webhookDelivery.findFirst({
        where: { id: deliveryId, subscriptionId },
        select: { status: true, subscription: { select: { enabled: true } } },
      });
      if (!now) throw deliveryNotFound();
      if (!now.subscription.enabled) throw switchedOff();
      throw new ConflictError({ messageKey: "webhook.delivery_pending" });
    });
  await enqueueWebhookSend(row.id, row.resends);
  return {
    webhookDelivery: webhookDeliveryView(row),
    subscription: webhookSubscriptionView(subscription),
  };
}

/**
 * A new secret for a subscription, answered once (W8). The current one keeps
 * signing beside it for 24 hours, so the receiver can be changed without a
 * request it cannot verify; `expirePrevious` drops it at once, for a secret
 * that leaked.
 *
 * The write is conditional on the secret as it was read: of two rotations at
 * once, the second is told 409 `webhook.secret_rotated_meanwhile` rather than
 * answered a secret the first one's had already replaced.
 */
export async function rotateWebhookSecret(
  reach: OrgReach,
  id: string,
  options: { expirePrevious?: boolean } = {},
) {
  assertSpeaksForTheInstance(reach, SUBSCRIPTIONS_ARE_THE_INSTANCES);
  const stored = await prisma.webhookSubscription.findUnique({
    where: { id },
    select: { secret: true },
  });
  if (!stored) throw notFound();
  const rotation = rotatedSecrets(stored, { expireNow: options.expirePrevious === true });
  const row = await prisma.webhookSubscription
    .update({ where: { id, secret: stored.secret }, data: rotation.columns, select: SELECT })
    .catch(async (error: unknown) => {
      if (!isRecordNotFound(error)) throw error;
      const still = await prisma.webhookSubscription.findUnique({
        where: { id },
        select: { id: true },
      });
      throw still
        ? new ConflictError({ messageKey: "webhook.secret_rotated_meanwhile" })
        : notFound();
    });
  return { webhookSubscription: webhookSubscriptionView(row), secret: rotation.plaintext };
}

/**
 * Send a subscription a test event (W9): a delivery like any other, in its
 * log and on its retry schedule, of the event `webhook.test`, whose data names
 * the subscription and nothing else. Its `webhook-id` is new, as a real
 * event's is. Refused while the subscription is off (409
 * `webhook.subscription_disabled`): it would be closed as failed unsent.
 */
export async function sendTestWebhook(reach: OrgReach, id: string) {
  assertSpeaksForTheInstance(reach, SUBSCRIPTIONS_ARE_THE_INSTANCES);
  const subscription = await subscriptionOrNotFound(id);
  if (!subscription.enabled) throw switchedOff();
  const now = new Date();
  const row = await prisma.webhookDelivery.create({
    data: {
      subscriptionId: id,
      eventId: randomUUID(),
      eventKey: TEST_EVENT_KEY,
      payload: { subscriptionId: id },
      occurredAt: now,
      nextAttemptAt: now,
    },
    select: DELIVERY_SELECT,
  });
  await enqueueWebhookSend(row.id);
  return {
    webhookDelivery: webhookDeliveryView(row),
    subscription: webhookSubscriptionView(subscription),
  };
}

/**
 * What a receiver can be sent (T7, W3): every event composed here, with its
 * description, the version that promises its payload and the payload's
 * schema, and the test event. The same list is the API document's `webhooks`.
 */
export function listWebhookEvents(reach: OrgReach) {
  assertSpeaksForTheInstance(reach, SUBSCRIPTIONS_ARE_THE_INSTANCES);
  return { events: webhookEventEntries(publishedEvents()) };
}
