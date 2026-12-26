import { deleteIfPresent } from "../../database/claim.js";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type {
  NotificationAudience,
  NotificationDeliveryStatus,
} from "../../generated/prisma/enums.js";
import type { ChannelKind } from "../../services/notifications/channels/kinds.js";
import { isUniqueViolation } from "../../database/unique-violation.js";

/**
 * An event with its routing rows, IN ORDER — the shape notify() walks.
 *
 * The order is load-bearing since M41 T41.2a: a route is a list, primary first,
 * and reading it unordered would make which gateway is tried first depend on
 * whatever the planner happened to return.
 */
export function findEventWithRoutes(eventKey: string) {
  return prisma.notificationEvent.findUnique({
    where: { key: eventKey },
    include: {
      channels: { orderBy: [{ channelKind: "asc" }, { audience: "asc" }, { position: "asc" }] },
    },
  });
}

/**
 * Every ENABLED event with its routing rows, in the same order.
 *
 * For the reachability guard (#919): a disabled event loses nothing when a
 * channel goes, because it was never going to send. Ordered like
 * `findEventWithRoutes` — the guard groups these rows with the same function
 * the send does, and that grouping reads position.
 */
export function listEnabledEventsWithRoutes() {
  return prisma.notificationEvent.findMany({
    where: { isEnabled: true },
    include: {
      channels: { orderBy: [{ channelKind: "asc" }, { audience: "asc" }, { position: "asc" }] },
    },
    orderBy: { key: "asc" },
  });
}

/** All events with their routing rows (admin list). */
export async function listEventsWithRoutesPage({
  skip,
  take,
  filter,
  orderBy,
}: {
  skip: number;
  take: number;
  /** The list contract's sort (#544 T544.4). */
  filter?: Prisma.NotificationEventWhereInput;
  orderBy?: Prisma.NotificationEventOrderByWithRelationInput[];
}) {
  const where = filter ?? {};
  const [rows, total] = await prisma.$transaction([
    prisma.notificationEvent.findMany({
      include: {
        channels: {
          orderBy: [{ channelKind: "asc" }, { audience: "asc" }, { position: "asc" }],
        },
      },
      where,
      orderBy: orderBy ?? { key: "asc" },
      skip,
      take,
    }),
    prisma.notificationEvent.count({ where }),
  ]);
  return { rows, total };
}

/**
 * Switch an event on or off. False, and nothing is written, when it would go from
 * off to on with no enabled route: on, and reaching nobody. The event's row is held
 * while they are counted, as {@link withoutLosingTheLast} holds it to take one away.
 */
export function setEventEnabled(key: string, isEnabled: boolean): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "notification_events" WHERE "key" = ${key} FOR UPDATE`;
    if (isEnabled) {
      const mute = await tx.notificationEvent.count({
        where: { key, isEnabled: false, channels: { none: { isEnabled: true } } },
      });
      if (mute > 0) return false;
    }
    await tx.notificationEvent.update({ where: { key }, data: { isEnabled } });
    return true;
  });
}

export function setEventSmsForm(key: string, smsForm: string) {
  return prisma.notificationEvent.update({ where: { key }, data: { smsForm } });
}

/** One step of a route. `position` 0 is the primary (M41 T41.2a). */
export function findEventChannelRow(
  eventKey: string,
  channelKind: ChannelKind,
  audience: NotificationAudience,
  position = 0,
) {
  return prisma.notificationEventChannel.findUnique({
    where: {
      eventKey_channelKind_audience_position: { eventKey, channelKind, audience, position },
    },
  });
}

/** A route's whole ordered list, for the admin reorder surface. */
export function listRouteSteps(
  eventKey: string,
  channelKind: ChannelKind,
  audience: NotificationAudience,
) {
  return prisma.notificationEventChannel.findMany({
    where: { eventKey, channelKind, audience },
    orderBy: { position: "asc" },
  });
}

export function createEventChannelRow(data: {
  eventKey: string;
  channelKind: ChannelKind;
  audience: NotificationAudience;
  position: number;
  channelId?: string | null;
  isEnabled?: boolean;
}) {
  return prisma.notificationEventChannel.create({ data });
}

/** `last`: refused, it was the last one. `gone`: another request removed the row first. */
export type RouteTaken = "taken" | "last" | "gone";

/**
 * Take one route out of an event, unless the event is on and no other route of it
 * is enabled: `last`, and nothing is written. The event's row is held while it is
 * counted, so two requests that each take one of the last two do not both pass.
 */
function withoutLosingTheLast(
  eventKey: string,
  id: string,
  write: (tx: Prisma.TransactionClient) => Promise<boolean>,
): Promise<RouteTaken> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "notification_events" WHERE "key" = ${eventKey} FOR UPDATE`;
    const routes = { eventKey, isEnabled: true, event: { isEnabled: true } };
    const counts = await tx.notificationEventChannel.count({ where: { ...routes, id } });
    const others = await tx.notificationEventChannel.count({
      where: { ...routes, id: { not: id } },
    });
    if (counts > 0 && others === 0) return "last";
    return (await write(tx)) ? "taken" : "gone";
  });
}

export function switchOffRouteUnlessLast(
  eventKey: string,
  id: string,
  data: { isEnabled?: boolean; channelId?: string | null },
): Promise<RouteTaken> {
  return withoutLosingTheLast(
    eventKey,
    id,
    async (tx) => (await tx.notificationEventChannel.updateMany({ where: { id }, data })).count > 0,
  );
}

export function deleteRouteStepUnlessLast(eventKey: string, id: string): Promise<RouteTaken> {
  return withoutLosingTheLast(eventKey, id, (tx) =>
    deleteIfPresent(tx.notificationEventChannel, { id }),
  );
}

/**
 * Rewrite a route's order in one transaction.
 *
 * Positions are unique per `(event, kind, audience)`, so a naive "set each row
 * to its new index" collides with a row that has not moved yet. Parking every
 * row at a negative position first sidesteps that without dropping the rows —
 * which would lose an operator's channel bindings for the length of a write.
 */
export function reorderRouteSteps(ids: string[]) {
  return prisma.$transaction([
    ...ids.map((id, index) =>
      prisma.notificationEventChannel.update({
        where: { id },
        data: { position: -(index + 1) },
      }),
    ),
    ...ids.map((id, index) =>
      prisma.notificationEventChannel.update({ where: { id }, data: { position: index } }),
    ),
  ]);
}

export function updateEventChannelRow(
  id: string,
  data: { isEnabled?: boolean; channelId?: string | null },
) {
  return prisma.notificationEventChannel.update({ where: { id }, data });
}

export function findChannelById(id: string) {
  return prisma.notificationChannel.findUnique({ where: { id } });
}

export function findChannelByName(name: string) {
  return prisma.notificationChannel.findUnique({ where: { name } });
}

export function listChannels() {
  return prisma.notificationChannel.findMany({ orderBy: [{ type: "asc" }, { name: "asc" }] });
}

export function createChannel(data: {
  name: string;
  type: string;
  config: Prisma.InputJsonValue;
  isActive: boolean;
  isDefault: boolean;
  /** Ordered destination prefixes; `*` is the catch-all (M41 T41.1e). */
  destinationMatch?: string[];
}) {
  return prisma.notificationChannel.create({ data });
}

export function updateChannel(id: string, data: Prisma.NotificationChannelUpdateInput) {
  return prisma.notificationChannel.update({ where: { id }, data });
}

export function deleteChannel(id: string) {
  return prisma.notificationChannel.delete({ where: { id } });
}

/** Demote every other default of this type (one default per type). */
export function clearOtherDefaults(type: string, exceptId: string) {
  return prisma.notificationChannel.updateMany({
    where: { type, isDefault: true, id: { not: exceptId } },
    data: { isDefault: false },
  });
}

/** The active default provider config for a channel type (fallback routing). */
export function findDefaultChannel(type: string) {
  return prisma.notificationChannel.findFirst({
    where: { type, isDefault: true, isActive: true },
  });
}

/**
 * Every active channel of these provider types, defaults first (M41 T41.1e).
 *
 * The caller then picks by DESTINATION — first match wins, `*` is the explicit
 * catch-all. Ordering defaults first only decides ties between two channels
 * whose matches both accept the destination; the match itself decides the rest.
 */
export function listActiveChannelsOfTypes(types: string[]) {
  return prisma.notificationChannel.findMany({
    where: { type: { in: types }, isActive: true },
    orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
  });
}

/** The exact template for a `(event, kind, audience, locale)` tuple (M41 T41.1d). */
export function findTemplate(
  eventKey: string,
  channelKind: ChannelKind,
  audience: NotificationAudience,
  locale: string,
) {
  return prisma.notificationTemplate.findUnique({
    where: { eventKey_channelKind_audience_locale: { eventKey, channelKind, audience, locale } },
  });
}

/**
 * Any template for a `(event, channel, audience)`, locale-agnostic — the last
 * resort of the send-time fallback chain when neither the requested nor the
 * default-locale template exists. Deterministic (lowest locale code first, so
 * "en" wins over "fa"), so a send never silently drops for a missing translation.
 */
export function findAnyTemplate(
  eventKey: string,
  channelKind: ChannelKind,
  audience: NotificationAudience,
) {
  return prisma.notificationTemplate.findFirst({
    where: { eventKey, channelKind, audience },
    orderBy: { locale: "asc" },
  });
}

/** All locale variants of a template tuple (admin per-locale management). */
export function findTemplatesForTuple(
  eventKey: string,
  channelKind: ChannelKind,
  audience: NotificationAudience,
) {
  return prisma.notificationTemplate.findMany({
    where: { eventKey, channelKind, audience },
    orderBy: { locale: "asc" },
  });
}

/** Create a translated template row for a specific locale (admin per-locale add). */
export function createTemplate(data: {
  eventKey: string;
  channelKind: ChannelKind;
  audience: NotificationAudience;
  locale: string;
  subject: string;
  body: string;
  patternRef?: string | null;
  patternArgs?: string[];
  /** The `chat` kind only: the buttons under the message (M81 T81.15). */
  buttons?: Prisma.InputJsonValue | typeof Prisma.JsonNull;
  isCustomized: boolean;
}) {
  return prisma.notificationTemplate.create({ data });
}

export function updateTemplate(
  id: string,
  data: {
    subject: string;
    body: string;
    patternRef?: string | null;
    patternArgs?: string[];
    buttons?: Prisma.InputJsonValue | typeof Prisma.JsonNull;
    isCustomized: boolean;
  },
) {
  return prisma.notificationTemplate.update({ where: { id }, data });
}

/** Remove a translated template row (admin "reset" of a non-default locale). */
export function deleteTemplate(id: string) {
  return prisma.notificationTemplate.delete({ where: { id } });
}

export interface CreateDeliveryInput {
  eventKey: string;
  channelType: string;
  /** The kind, denormalised beside the type so reporting need not join code. */
  channelKind: ChannelKind;
  channelId: string | null;
  audience: NotificationAudience;
  recipient: string;
  /** The locale the message was rendered in (M27 T27.11). */
  locale: string;
  status: NotificationDeliveryStatus;
  dedupeKey: string | null;
  error?: string | null;
  /** `USER` or `ANONYMOUS` (M41 T41.4a). */
  recipientKind?: string;
  /** Where an anonymous recipient's address was read from, server-side. */
  originType?: string | null;
  originId?: string | null;
  userId?: string | null;
  failureClass?: string | null;
  routePosition?: number;
  /** An operator testing a template (M51 T51.3b) — billed, not counted. */
  isTest?: boolean;
  /** Where this message's links point, in token-index order (M51 T51.4c). */
  trackedLinks?: string[];
}

/**
 * Creates a delivery row. Returns `null` if the `dedupeKey` already exists —
 * the idempotency guard, so a replayed producer doesn't double-enqueue. A null
 * dedupeKey (used for SKIPPED rows) never collides.
 */
export async function createDelivery(input: CreateDeliveryInput) {
  try {
    return await prisma.notificationDelivery.create({ data: input });
  } catch (err) {
    if (isUniqueViolation(err)) {
      return null;
    }
    throw err;
  }
}

export function findDelivery(id: string) {
  return prisma.notificationDelivery.findUnique({ where: { id } });
}

/** Marks a delivery SENT (worker success). Counts the attempt. */
export function markDeliverySent(id: string) {
  return prisma.notificationDelivery.update({
    where: { id },
    data: { status: "SENT", sentAt: new Date(), attempts: { increment: 1 }, error: null },
  });
}

/** Terminal failure (retries exhausted) — retained as a dead-letter row. */
export function markDeliveryFailed(id: string, error: string) {
  return prisma.notificationDelivery.update({
    where: { id },
    data: { status: "FAILED", error: error.slice(0, 500), attempts: { increment: 1 } },
  });
}

/** A retryable attempt failed but more remain — just count it. */
export function bumpDeliveryAttempts(id: string) {
  return prisma.notificationDelivery.update({
    where: { id },
    data: { attempts: { increment: 1 } },
  });
}

/** Channel gone/disabled at delivery time — skip without retry. */
export function markDeliverySkipped(id: string, error: string) {
  return prisma.notificationDelivery.update({
    where: { id },
    data: { status: "SKIPPED", error: error.slice(0, 500) },
  });
}

// --- M41 -------------------------------------------------------------------

/** The route step being attempted, and the last classification (T41.2b). */
export function updateDeliveryTraversal(
  id: string,
  data: { routePosition?: number; channelId?: string | null; channelType?: string },
) {
  return prisma.notificationDelivery.update({ where: { id }, data });
}

/** What a delivery says when its job could not be put on the queue (#1336). */
export const NOT_ENQUEUED = "not_enqueued: the delivery queue refused the job";

/**
 * Closes a delivery whose job was never enqueued (#1336): nothing would send
 * it, so it says so instead of waiting as QUEUED. Its dedupe key is given
 * back, so the caller's next attempt at the same fact is a new delivery and
 * not a duplicate of this one.
 */
export function markDeliveryNotEnqueued(id: string) {
  return prisma.notificationDelivery.update({
    where: { id },
    data: { status: "FAILED", error: NOT_ENQUEUED, dedupeKey: null },
  });
}

/** Terminal failure carrying the classification that stopped the traversal. */
export function markDeliveryFailedClassified(id: string, error: string, failureClass: string) {
  return prisma.notificationDelivery.update({
    where: { id },
    data: {
      status: "FAILED",
      error: error.slice(0, 500),
      failureClass,
      attempts: { increment: 1 },
    },
  });
}

export interface RecordAttemptInput {
  deliveryId: string;
  routePosition: number;
  attemptNumber: number;
  channelId: string | null;
  channelType: string;
  deviceRef?: string | null;
  outcome: "OK" | "FAILED" | "REFUSED";
  failureClass?: string | null;
  error?: string | null;
  units?: number;
  unitKind?: string | null;
  costMinor?: number;
  currencyCode?: string | null;
  /** `not_supported` / `pending` / `delivered` / `undelivered` / `unknown` (M51 T51.4a, M80 T80.17). */
  receiptState?: string;
  receiptCode?: string | null;
  receiptAt?: Date | null;
  /** The gateway's id for the message, and when a polled receipt is first asked for (T80.17). */
  providerMessageId?: string | null;
  receiptNextCheckAt?: Date | null;
}

/**
 * Append one attempt to a delivery's chain — and one row to the usage ledger,
 * which is the same row (T41.1g).
 *
 * Never throws: an accounting write that failed the operation it was describing
 * would make the accounting a reason not to have accounting. The unique key can
 * legitimately collide when a job is redelivered by the queue after the row was
 * already written, and that is a no-op rather than an error.
 */
export async function recordAttempt(input: RecordAttemptInput) {
  try {
    return await prisma.notificationAttempt.create({
      data: {
        deliveryId: input.deliveryId,
        routePosition: input.routePosition,
        attemptNumber: input.attemptNumber,
        channelId: input.channelId,
        channelType: input.channelType,
        deviceRef: input.deviceRef ?? null,
        outcome: input.outcome,
        failureClass: input.failureClass ?? null,
        error: input.error ? input.error.slice(0, 500) : null,
        units: input.units ?? 0,
        unitKind: input.unitKind ?? null,
        costMinor: input.costMinor ?? 0,
        currencyCode: input.currencyCode ?? null,
        receiptState: input.receiptState ?? "not_supported",
        // A CODE, capped hard. The vendor's prose belongs nowhere near this
        // column for the reason `error` above states — an error string can
        // carry a credential back — and a code that needs 64 characters is
        // prose wearing a code's name.
        receiptCode: input.receiptCode ? input.receiptCode.slice(0, 64) : null,
        receiptAt: input.receiptAt ?? null,
        providerMessageId: input.providerMessageId ? input.providerMessageId.slice(0, 128) : null,
        receiptNextCheckAt: input.receiptNextCheckAt ?? null,
      },
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      return null;
    }
    throw err;
  }
}

/** The attempt chain an operator reads: which channel, in what order, and why. */
export function listAttempts(deliveryId: string) {
  return prisma.notificationAttempt.findMany({
    where: { deliveryId },
    orderBy: [{ routePosition: "asc" }, { attemptNumber: "asc" }, { createdAt: "asc" }],
  });
}

export function countAttemptsAt(deliveryId: string, routePosition: number) {
  return prisma.notificationAttempt.count({ where: { deliveryId, routePosition } });
}

/** Attempts against one channel in a window — the rate cap's read (T41.1g). */
export function countChannelAttemptsSince(channelId: string, since: Date) {
  return prisma.notificationAttempt.count({
    where: { channelId, createdAt: { gte: since }, outcome: { not: "REFUSED" } },
  });
}

/** Attempts instance-wide in a window — the rate-anomaly alert's read. */
/**
 * Sends in a window — a REFUSAL is not one.
 *
 * The kill switch, a rate cap and "no channel matches this destination" all
 * record an attempt and send nothing, so counting them would make the rate
 * alert fire on the thing that stopped the sending.
 *
 * `until` is optional for the same reason it is on {@link spendByCurrencyBetween}:
 * the alert asks "how many in the last twenty minutes" and the report asks
 * about a bounded period, and those must be one query with one bound moved.
 */
export function countAttemptsBetween(since: Date, until?: Date) {
  return prisma.notificationAttempt.count({
    where: {
      createdAt: { gte: since, ...(until ? { lt: until } : {}) },
      outcome: { not: "REFUSED" },
    },
  });
}

export function countAttemptsSince(since: Date) {
  return countAttemptsBetween(since);
}

/**
 * What the instance has spent on metered channels in a window, **per currency**.
 *
 * `until` is optional so the alert (which asks "since the first of the month")
 * and the cost report (which asks about a closed period) are the SAME query
 * with one bound moved. #349 AC6 asks that the report and the alerts agree, and
 * the way to guarantee agreement is not to compare two numbers — it is to have
 * one place that computes the number.
 *
 * 🔴 GROUPED BY CURRENCY, and that is the whole of #686. This used to be a bare
 * `_sum` across every row, so a €1 charge and a $1 charge added to 200 — a
 * quantity that is not money in any currency, compared against a threshold of
 * the same kind. Converting is the caller's job (`convertSpend`); what this
 * owes it is rows it can convert, which a pre-summed number is not.
 *
 * 🔴 AND A REFUSAL IS EXCLUDED, matching {@link countAttemptsBetween} and
 * {@link spendByChannelBetween} beside it. The old `_sum` did not exclude one,
 * so the alert's basis and the report's rows already differed by refused sends
 * — invisibly, because a refusal never reaches a provider and so carries
 * `costMinor = 0` by construction. They agreed by accident of a default rather
 * than because they were the same question.
 */
export async function spendByCurrencyBetween(
  since: Date,
  until?: Date,
): Promise<{ currencyCode: string | null; costMinor: number }[]> {
  const rows = await prisma.notificationAttempt.groupBy({
    by: ["currencyCode"],
    where: {
      createdAt: { gte: since, ...(until ? { lt: until } : {}) },
      outcome: { not: "REFUSED" },
    },
    _sum: { costMinor: true },
  });
  return rows.map((row) => ({
    currencyCode: row.currencyCode,
    costMinor: row._sum.costMinor ?? 0,
  }));
}

/** The same window, since a moment — the alert's bound. */
export function spendByCurrencySince(
  since: Date,
): Promise<{ currencyCode: string | null; costMinor: number }[]> {
  return spendByCurrencyBetween(since);
}

/**
 * Spend and volume per channel per currency, for the cost report (M51 T51.9a).
 *
 * 🔒 **Uncosted is counted, never zeroed** (#349 AC3). `costMinor` defaults to
 * 0, so a zero tells you nothing on its own; what distinguishes a message that
 * cost nothing from one whose cost was never recorded is `currencyCode`, which
 * only a provider that priced the send fills in. An unmetered channel's
 * messages are therefore all uncosted, correctly — and a METERED channel with
 * uncosted messages is the configuration gap this column exists to surface.
 *
 * A REFUSED attempt is excluded, exactly as {@link countAttemptsBetween}
 * excludes it: a send the kill switch or a rate cap stopped costs nothing by
 * construction, and counting it here would put rows in a SPEND report for
 * messages that were never handed to a provider.
 *
 * Every message is costed at the rate that was in effect when it was sent
 * (#349 AC2) because the cost is on the ATTEMPT ROW, written by the provider at
 * send time. There is no re-costing here and there could not be: the price list
 * is not consulted, the history is read.
 */
export async function spendByChannelBetween(since: Date, until: Date) {
  const rows = await prisma.notificationAttempt.groupBy({
    by: ["channelType", "currencyCode"],
    where: { createdAt: { gte: since, lt: until }, outcome: { not: "REFUSED" } },
    _sum: { costMinor: true, units: true },
    _count: { _all: true },
  });
  return rows.map((row) => ({
    channelType: row.channelType,
    currencyCode: row.currencyCode,
    attempts: row._count._all,
    units: row._sum.units ?? 0,
    costMinor: row._sum.costMinor ?? 0,
  }));
}

// --- channel health / circuit breaker (T41.2c) ------------------------------

export function findChannelHealth(channelId: string) {
  return prisma.notificationChannelHealth.findUnique({ where: { channelId } });
}

export function listChannelHealth() {
  return prisma.notificationChannelHealth.findMany();
}

export function upsertChannelHealth(
  channelId: string,
  data: {
    consecutiveOutages?: number;
    openedAt?: Date | null;
    cooldownUntil?: Date | null;
    lastSuccessAt?: Date | null;
    lastFailureAt?: Date | null;
    lastError?: string | null;
    successCount?: number;
    failureCount?: number;
    windowStartedAt?: Date;
  },
) {
  return prisma.notificationChannelHealth.upsert({
    where: { channelId },
    create: { channelId, ...data },
    update: data,
  });
}

export function bumpChannelSuccess(channelId: string) {
  return prisma.notificationChannelHealth.upsert({
    where: { channelId },
    create: { channelId, successCount: 1, lastSuccessAt: new Date() },
    update: {
      successCount: { increment: 1 },
      lastSuccessAt: new Date(),
      // A success is what closes the breaker: recovery is proved by a probe
      // getting through, never by a clock alone.
      consecutiveOutages: 0,
      openedAt: null,
      cooldownUntil: null,
      lastError: null,
    },
  });
}

// --- push subscriptions (T41.1f) --------------------------------------------

/**
 * One channel's receipts over a window, grouped by state (M51 T51.4a).
 *
 * Only OK attempts: a send the provider refused has no receipt to wait for, and
 * counting it as "not delivered" would let a batch of bad addresses make a
 * healthy gateway look like it never delivers — the same mistake
 * `OUTAGE_FAILURE_CLASSES` exists to avoid one level up.
 */
export async function receiptCountsForChannel(
  channelId: string,
  since: Date,
): Promise<Record<string, number>> {
  const rows = await prisma.notificationAttempt.groupBy({
    by: ["receiptState"],
    where: { channelId, outcome: "OK", createdAt: { gte: since } },
    _count: { _all: true },
  });
  return Object.fromEntries(rows.map((row) => [row.receiptState, row._count._all]));
}

/**
 * 🔒 A registration counts only while the session that made it is live (F-064).
 *
 * Every way a session ends — signing out, signing out everywhere, a session
 * ended from the list, a password reset, a lapsed maximum, plain expiry — ends
 * what its devices are sent, without each of those paths having to remember
 * the push table. A registration from before the column existed names no
 * session and is kept as it was.
 */
function liveSessionOnly(now = new Date()): Prisma.PushSubscriptionWhereInput {
  return {
    OR: [{ sessionId: null }, { session: { revokedAt: null, expiresAt: { gt: now } } }],
  };
}

/** A person's devices: every one, or those of one transport (`webpush`, `fcm`). */
export function listPushSubscriptions(userId: string, transport?: string) {
  return prisma.pushSubscription.findMany({
    where: { userId, ...(transport ? { transport } : {}), ...liveSessionOnly() },
    orderBy: { createdAt: "asc" },
  });
}

/** Whether a person has anywhere to be pushed on one transport. */
export async function hasPushSubscription(userId: string, transport: string): Promise<boolean> {
  return (
    (await prisma.pushSubscription.count({
      where: { userId, transport, ...liveSessionOnly() },
    })) > 0
  );
}

/** A device by its endpoint, with whether the session that registered it is still live. */
export function findPushSubscriptionByEndpoint(endpoint: string) {
  return prisma.pushSubscription.findUnique({
    where: { endpoint },
    include: { session: { select: { revokedAt: true, expiresAt: true } } },
  });
}

/** Forget the devices one session registered: it was signed out (F-064). */
export function deletePushSubscriptionsForSession(sessionId: string) {
  return prisma.pushSubscription.deleteMany({ where: { sessionId } });
}

/** Forget every device of a person: they were signed out everywhere (F-064). */
export function deletePushSubscriptionsForUser(userId: string) {
  return prisma.pushSubscription.deleteMany({ where: { userId } });
}

export function upsertPushSubscription(data: {
  userId: string;
  transport?: string;
  endpoint: string;
  p256dh: string | null;
  auth: string | null;
  label?: string | null;
  /** The session registering it (F-064); null for one that names none. */
  sessionId?: string | null;
}) {
  return prisma.pushSubscription.upsert({
    where: { endpoint: data.endpoint },
    create: data,
    // Re-registering the same browser updates it rather than accumulating a
    // second row — the endpoint IS the device's identity.
    update: {
      userId: data.userId,
      ...(data.transport ? { transport: data.transport } : {}),
      p256dh: data.p256dh,
      auth: data.auth,
      // A label is written only when sent (F-557): a repeat registration without
      // one keeps the name the person gave the device.
      ...(data.label !== undefined ? { label: data.label } : {}),
      // The device now belongs to the session that registered it last.
      sessionId: data.sessionId ?? null,
    },
  });
}

export function deletePushSubscription(id: string) {
  return prisma.pushSubscription.delete({ where: { id } });
}

export function deletePushSubscriptionByEndpoint(endpoint: string) {
  return prisma.pushSubscription.deleteMany({ where: { endpoint } });
}

export function markPushSubscriptionUsed(id: string, ok: boolean) {
  return prisma.pushSubscription.update({
    where: { id },
    data: ok ? { lastSuccessAt: new Date() } : { lastFailureAt: new Date() },
  });
}

// --- anonymous history linking (T41.4c) -------------------------------------

/**
 * Attach an address's anonymous deliveries to the account that just proved it
 * owns that address.
 *
 * Scoped to `recipientKind: "ANONYMOUS"` and `userId: null`, so it is a
 * one-way, idempotent fill: running it twice matches nothing the second time.
 */
export function linkAnonymousDeliveriesToUser(recipient: string, userId: string) {
  return prisma.notificationDelivery.updateMany({
    where: { recipient, recipientKind: "ANONYMOUS", userId: null },
    data: { userId },
  });
}
