import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";

/**
 * The read side of the notification delivery analytics (M59 T59.6, #347).
 *
 * ## Two aggregates, joined — never one query with a LEFT JOIN
 *
 * 🔴 This shape is the acceptance criterion, not a style choice. Counting
 * deliveries and tracking events in ONE query means joining
 * `notification_tracking_events` onto `notification_deliveries`, and that join
 * FANS OUT: a delivery with three tracked links clicked becomes three rows, so
 * `COUNT(*)` reports three sends. The inflation is in the flattering direction,
 * which is why nobody reports it.
 *
 * `NotificationTrackingEvent`'s own comment already names the failure this
 * prevents at the row level — a pixel fetched by every proxy in the chain
 * turning *"somebody read this"* into *"somebody's mail server exists"* — and
 * its `@@unique([deliveryId, kind, linkRef])` stops the repeats. It does NOT
 * stop the fan-out, because three DIFFERENT links are three legitimate rows.
 * So engagement is counted as `COUNT(DISTINCT delivery_id)` in an aggregate of
 * its own, and the two aggregates meet on a key neither can duplicate.
 */

function toNumber(value: unknown): number {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number") return value;
  return Number(value ?? 0);
}

export interface NotificationAnalyticsQuery {
  from: Date;
  to: Date;
  eventKey?: string;
  channelKind?: string;
}

export interface NotificationAnalyticsRow {
  eventKey: string;
  channelKind: string;
  sends: number;
  delivered: number;
  failed: number;
  skipped: number;
  queued: number;
  failedRetryHere: number;
  failedRetryElsewhere: number;
  failedTerminal: number;
  failedUnclassified: number;
  /** Distinct deliveries with at least one open. */
  openedDeliveries: number;
  /** Distinct deliveries with at least one click, on any link. */
  clickedDeliveries: number;
}

export async function loadNotificationAnalytics(
  query: NotificationAnalyticsQuery,
): Promise<NotificationAnalyticsRow[]> {
  const filters = (alias: string): Prisma.Sql => {
    const a = Prisma.raw(alias);
    const parts: Prisma.Sql[] = [
      Prisma.sql`${a}.created_at BETWEEN ${query.from} AND ${query.to}`,
      // An operator's test send is a real message with a real charge, and the
      // usage ledger counts it. What it must not do is answer questions about
      // how the shop is serving customers, which is the only question this
      // report is asked (AC 5).
      Prisma.sql`${a}.is_test = false`,
    ];
    if (query.eventKey !== undefined) parts.push(Prisma.sql`${a}.event_key = ${query.eventKey}`);
    if (query.channelKind !== undefined) {
      parts.push(Prisma.sql`${a}.channel_kind = ${query.channelKind}`);
    }
    return Prisma.join(parts, " AND ");
  };

  const rows = await prisma.$queryRaw<Record<string, bigint | number | string>[]>(Prisma.sql`
    WITH sent AS (
      SELECT d.event_key AS event_key,
             d.channel_kind AS channel_kind,
             COUNT(*) AS sends,
             COUNT(*) FILTER (WHERE d.status = 'SENT') AS delivered,
             COUNT(*) FILTER (WHERE d.status = 'FAILED') AS failed,
             COUNT(*) FILTER (WHERE d.status = 'SKIPPED') AS skipped,
             COUNT(*) FILTER (WHERE d.status = 'QUEUED') AS queued,
             COUNT(*) FILTER (WHERE d.status = 'FAILED' AND d.failure_class = 'retry_here')
               AS failed_retry_here,
             COUNT(*) FILTER (WHERE d.status = 'FAILED' AND d.failure_class = 'retry_elsewhere')
               AS failed_retry_elsewhere,
             COUNT(*) FILTER (WHERE d.status = 'FAILED' AND d.failure_class = 'terminal')
               AS failed_terminal,
             COUNT(*) FILTER (WHERE d.status = 'FAILED' AND d.failure_class IS NULL)
               AS failed_unclassified
        FROM notification_deliveries d
       WHERE ${filters("d")}
       GROUP BY d.event_key, d.channel_kind
    ),
    engaged AS (
      SELECT e.event_key AS event_key,
             e.channel_kind AS channel_kind,
             COUNT(DISTINCT t.delivery_id) FILTER (WHERE t.kind = 'open') AS opened,
             COUNT(DISTINCT t.delivery_id) FILTER (WHERE t.kind = 'click') AS clicked
        FROM notification_tracking_events t
        JOIN notification_deliveries e ON e.id = t.delivery_id
       WHERE ${filters("e")}
       GROUP BY e.event_key, e.channel_kind
    )
    SELECT s.event_key AS "eventKey",
           s.channel_kind AS "channelKind",
           s.sends AS "sends",
           s.delivered AS "delivered",
           s.failed AS "failed",
           s.skipped AS "skipped",
           s.queued AS "queued",
           s.failed_retry_here AS "failedRetryHere",
           s.failed_retry_elsewhere AS "failedRetryElsewhere",
           s.failed_terminal AS "failedTerminal",
           s.failed_unclassified AS "failedUnclassified",
           COALESCE(g.opened, 0) AS "openedDeliveries",
           COALESCE(g.clicked, 0) AS "clickedDeliveries"
      FROM sent s
      LEFT JOIN engaged g
        ON g.event_key = s.event_key AND g.channel_kind = s.channel_kind
     ORDER BY s.sends DESC, s.event_key ASC, s.channel_kind ASC
  `);

  return rows.map((r) => ({
    eventKey: String(r.eventKey),
    channelKind: String(r.channelKind),
    sends: toNumber(r.sends),
    delivered: toNumber(r.delivered),
    failed: toNumber(r.failed),
    skipped: toNumber(r.skipped),
    queued: toNumber(r.queued),
    failedRetryHere: toNumber(r.failedRetryHere),
    failedRetryElsewhere: toNumber(r.failedRetryElsewhere),
    failedTerminal: toNumber(r.failedTerminal),
    failedUnclassified: toNumber(r.failedUnclassified),
    openedDeliveries: toNumber(r.openedDeliveries),
    clickedDeliveries: toNumber(r.clickedDeliveries),
  }));
}
