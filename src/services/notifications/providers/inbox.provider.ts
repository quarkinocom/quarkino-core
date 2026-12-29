import { createUserNotification } from "../../../repositories/notifications/user-notification.repository.js";
import { publishUserNotification } from "../inbox-kind.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import {
  ChannelSendError,
  type ChannelMessage,
  type NotificationChannelProvider,
} from "./types.js";

/**
 * The in-app inbox as a channel (M41 T41.3a).
 *
 * The precedent settles this one: its driver list has a `DatabaseDriver`
 * alongside SMTP and SMS, so the inbox is a destination rather than a special
 * case. Before this, `UserNotification` was written directly by the case
 * feature — which meant those rows had no template, no locale-at-send and no
 * delivery record, and a second writer would have made them diverge from
 * whatever the first one did.
 *
 * The only unusual thing about it is the recipient: `to` is a USER ID, not an
 * address. `notify()` resolves that before the send, so somebody with no
 * account produces a recorded skip rather than an error here.
 */

/**
 * There is nothing to configure.
 *
 * A channel row still exists, because the engine routes to a CHANNEL and
 * because an operator switching the inbox off for an event should look the same
 * as switching off SMS. It just has no credentials — which is also the reason
 * this kind is not metered.
 */
const INBOX_CONFIG_FIELDS = [] as const;

/**
 * What may travel in `data`, and why it is an allow-list rather than a filter.
 *
 * The model's own comment says "small, non-sensitive context (ids/flags), never
 * secrets", and that held while the case feature was the only writer and chose
 * each field by hand. Once ARBITRARY events reach the inbox it stops holding by
 * itself: an event's context is composed for a message body, and a body may
 * legitimately contain a customer's name or an address line.
 *
 * So the provider keeps ids and flags and drops everything else. A deny-list of
 * known-sensitive keys would be the obvious alternative and it fails the first
 * time somebody adds a field nobody thought of.
 */
const ID_SUFFIXES = [
  "id",
  "ids",
  "key",
  "code",
  "number",
  "slug",
  "type",
  "status",
  "state",
  "count",
  "at",
];

function looksLikeIdentifier(key: string): boolean {
  const lower = key.toLowerCase();
  // Whole word ("status") or a camelCase suffix ("trackingCode"). Compared in
  // lower case so `status` and `orderStatus` are treated alike — a guard that
  // depended on capitalisation would let one through and not the other.
  return ID_SUFFIXES.some((suffix) => lower === suffix || lower.endsWith(suffix));
}

function safeData(data: Record<string, unknown> | undefined): Prisma.InputJsonValue | undefined {
  if (!data) return undefined;
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(data)) {
    if (typeof value === "boolean" || typeof value === "number") {
      out[key] = value;
      continue;
    }
    // A string is kept only when its NAME says it is an identifier, and only
    // when it is short enough to be one. "orderNumber" survives; "address1"
    // and "customerName" do not, and neither does an id-shaped key holding a
    // sentence.
    if (typeof value === "string" && looksLikeIdentifier(key) && value.length <= 100) {
      out[key] = value;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export interface InboxSendContext {
  /** The delivery this row belongs to, so support can follow it back. */
  deliveryId?: string;
  /** The event key, which is what `UserNotification.kind` has always held. */
  eventKey?: string;
}

/**
 * The inbox provider needs two things the channel config cannot carry — which
 * delivery wrote the row and which event it was — so the worker passes them
 * through the message's `data` under reserved keys rather than through a second
 * parameter that no other provider would use.
 */
export const INBOX_DELIVERY_KEY = "__deliveryId";
export const INBOX_EVENT_KEY = "__eventKey";

export const inboxProvider: NotificationChannelProvider = {
  type: "INBOX",
  labelKey: "notification.provider.inbox",
  kind: "inbox",
  renderContract: "inbox",
  configFields: INBOX_CONFIG_FIELDS,
  // A local write. The cap exists so a broken database does not spin, not
  // because anything here costs money.
  limits: { maxAttempts: 3, ratePerWindow: 10_000, windowSeconds: 60 },
  // A local row write. The insert succeeding IS the delivery, so there is
  // nothing asynchronous to wait for and "pending" would never resolve.
  receipts: "none",

  async send(_config: unknown, message: ChannelMessage): Promise<void> {
    if (message.shape !== "inbox") {
      throw new ChannelSendError(
        "terminal",
        `INBOX was handed a "${message.shape}" message; it renders the inbox contract`,
      );
    }
    const raw = message.data ?? {};
    const deliveryId = typeof raw[INBOX_DELIVERY_KEY] === "string" ? raw[INBOX_DELIVERY_KEY] : null;
    const eventKey = typeof raw[INBOX_EVENT_KEY] === "string" ? raw[INBOX_EVENT_KEY] : "system";
    const { [INBOX_DELIVERY_KEY]: _d, [INBOX_EVENT_KEY]: _e, ...rest } = raw;

    const row = await createUserNotification({
      userId: message.to,
      // The event key IS the kind, which is the shape the case feature was
      // already using (`case.status_changed`). Nothing has to be translated.
      kind: eventKey,
      title: message.title,
      body: message.body,
      ...(safeData(rest) !== undefined ? { data: safeData(rest)! } : {}),
      deliveryId,
    });

    // The live bell icon. Best-effort by design — the REST feed is the
    // always-available fallback — and it happens HERE so the row and its live
    // copy come from one place, which is the property retiring the second
    // writer was for (T41.3b). Since M81 T81.5 it is an event of the person's
    // `kernel.inbox` topic, in the shape the feed lists a row in, so a reader
    // who was away is handed it when it comes back.
    await publishUserNotification(row.userId, {
      id: row.id,
      kind: row.kind,
      title: row.title,
      body: row.body,
      data: row.data,
      read: false,
      createdAt: row.createdAt.toISOString(),
    });
  },

  /**
   * Nothing to verify: there is no external service and no credential.
   *
   * Resolving rather than throwing "not supported", because the admin's test
   * button asks "is this channel usable" and for the inbox the answer is yes.
   */
  async verify(): Promise<void> {},

  classify(): "terminal" {
    // A failed write here is our database, not a transport — and offering the
    // same row to a second inbox channel would write it twice if it succeeded.
    return "terminal";
  },
};
