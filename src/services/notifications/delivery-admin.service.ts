import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { NotificationDeliveryStatus } from "../../generated/prisma/enums.js";
import { deliveryListContract } from "../../models/notifications/notification-delivery.schemas.js";
import { NotFoundError } from "../../utils/app-error.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { maskInText, maskRecipient } from "../../utils/mask-address.js";
import { pageMeta } from "../../utils/pagination.js";
import { assertSpeaksForTheInstance, type OrgReach } from "../authz/org-reach.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * The delivery log at the desk (#1470 D2).
 *
 * The log is the INSTANCE's outbox: a delivery has no organisation (it is
 * `global_` in the scope map), and its recipients are everybody the instance
 * ever wrote to. So it is read only by whoever speaks for the instance, and an
 * operator acting in another organisation is refused before any row is read.
 *
 * Two things are kept out of what is answered. The message: it is not stored
 * here at all, because the rendered text, which may hold a sign-in code, lives
 * in the queue's job; a log that held it would make an outbox a place secrets
 * are read from. And the address: it is masked, so two rows can be told apart
 * and nobody is handed a list of customers' numbers.
 */

export interface ListDeliveriesQuery extends ListQueryInput {
  eventKey?: string;
  channelKind?: string;
  status?: NotificationDeliveryStatus;
  userId?: string;
  isTest?: boolean;
}

const INSTANCE_ONLY = "notification.delivery_instance_only";

const summarySelect = {
  id: true,
  eventKey: true,
  channelKind: true,
  channelType: true,
  channelId: true,
  audience: true,
  recipient: true,
  recipientKind: true,
  userId: true,
  locale: true,
  status: true,
  attempts: true,
  failureClass: true,
  isTest: true,
  broadcastId: true,
  originType: true,
  originId: true,
  createdAt: true,
  sentAt: true,
} satisfies Prisma.NotificationDeliverySelect;

type SummaryRow = Prisma.NotificationDeliveryGetPayload<{ select: typeof summarySelect }>;

function toSummary(row: SummaryRow) {
  return {
    id: row.id,
    eventKey: row.eventKey,
    channelKind: row.channelKind,
    channelType: row.channelType,
    channelId: row.channelId,
    audience: row.audience,
    recipient: maskRecipient(row.recipient),
    recipientKind: row.recipientKind,
    userId: row.userId,
    locale: row.locale,
    status: row.status,
    attempts: row.attempts,
    failureClass: row.failureClass,
    isTest: row.isTest,
    broadcastId: row.broadcastId,
    originType: row.originType,
    originId: row.originId,
    createdAt: row.createdAt.toISOString(),
    sentAt: row.sentAt?.toISOString() ?? null,
  };
}

export async function listDeliveries(query: ListDeliveriesQuery, reach: OrgReach) {
  assertSpeaksForTheInstance(reach, INSTANCE_ONLY);
  const { eventKey, channelKind, status, userId, isTest, ...listQuery } = query;
  const dateContext = listQuery.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = deliveryListContract.resolve(listQuery, dateContext);
  const filter: Prisma.NotificationDeliveryWhereInput = {
    ...(where as Prisma.NotificationDeliveryWhereInput),
    ...(eventKey ? { eventKey } : {}),
    ...(channelKind ? { channelKind } : {}),
    ...(status ? { status } : {}),
    ...(userId ? { userId } : {}),
    ...(isTest === undefined ? {} : { isTest }),
  };
  const [rows, total] = await prisma.$transaction([
    prisma.notificationDelivery.findMany({
      where: filter,
      select: summarySelect,
      orderBy: orderBy,
      skip: page.skip,
      take: page.take,
    }),
    prisma.notificationDelivery.count({ where: filter }),
  ]);
  return { deliveries: rows.map(toSummary), ...pageMeta(total, page) };
}

export async function getDelivery(id: string, reach: OrgReach) {
  assertSpeaksForTheInstance(reach, INSTANCE_ONLY);
  const row = await prisma.notificationDelivery.findUnique({
    where: { id },
    select: {
      ...summarySelect,
      error: true,
      attemptLog: {
        orderBy: [{ routePosition: "asc" }, { attemptNumber: "asc" }, { createdAt: "asc" }],
        select: {
          routePosition: true,
          attemptNumber: true,
          channelType: true,
          outcome: true,
          failureClass: true,
          error: true,
          units: true,
          costMinor: true,
          currencyCode: true,
          receiptState: true,
          createdAt: true,
        },
      },
    },
  });
  if (!row) throw new NotFoundError({ messageKey: "notification.delivery_not_found" });
  return {
    ...toSummary(row),
    error: maskInText(row.error, row.recipient),
    attemptLog: row.attemptLog.map((attempt) => ({
      ...attempt,
      error: maskInText(attempt.error, row.recipient),
      createdAt: attempt.createdAt.toISOString(),
    })),
  };
}
