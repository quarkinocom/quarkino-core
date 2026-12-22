import { encryptSecret } from "../../lib/crypto/secret-box.js";
import {
  countUnreadNotifications,
  findUserNotification,
  listUserNotificationsPage,
  markNotificationsRead,
  markOneNotificationRead,
} from "../../repositories/notifications/user-notification.repository.js";
import {
  deletePushSubscription,
  findPushSubscriptionByEndpoint,
  listPushSubscriptions,
  upsertPushSubscription,
} from "../../repositories/notifications/notification.repository.js";
import { BadRequestError, ForbiddenError, NotFoundError } from "../../utils/app-error.js";
import { pageMeta, type PageRequest, resolvePage } from "../../utils/pagination.js";
import { publishNotificationsRead } from "./inbox-kind.js";

/**
 * A person's own inbox, and the browsers they registered (M41 T41.3c, T41.1f).
 *
 * Every read here is scoped by `userId` in the QUERY rather than filtered after
 * it. The difference matters: a filter that is forgotten returns somebody
 * else's notifications, and a `where` that is forgotten returns nothing.
 */

export interface InboxItem {
  id: string;
  /** The notification EVENT key — `order.shipped`, `case.status_changed`. */
  kind: string;
  title: string;
  body: string;
  data: unknown;
  readAt: Date | null;
  createdAt: Date;
}

export interface InboxQuery extends PageRequest {
  /** Only what has not been read — the bell icon's own filter. */
  unread?: boolean;
  /**
   * An event GROUP, matched as a key prefix: `order`, `case`, `auth`.
   *
   * A prefix rather than an enumerated list because the event registry grows
   * every milestone, and a list here would be a second registry that goes stale
   * the first time somebody adds an event without reading this file.
   */
  group?: string;
}

/** A group filter is a key prefix, so it must look like one. */
const GROUP = /^[a-z][a-z0-9_]*$/;

export async function listInbox(userId: string, query: InboxQuery = {}) {
  if (query.group !== undefined && !GROUP.test(query.group)) {
    throw new BadRequestError({ messageKey: "notification.inbox_group_invalid" });
  }
  const page = resolvePage(query);
  const { rows, total } = await listUserNotificationsPage(userId, {
    skip: page.skip,
    take: page.take,
    ...(query.unread ? { unreadOnly: true } : {}),
    ...(query.group ? { kindPrefix: `${query.group}.` } : {}),
  });
  return {
    notifications: rows.map((row): InboxItem => ({
      id: row.id,
      kind: row.kind,
      title: row.title,
      body: row.body,
      data: row.data,
      readAt: row.readAt,
      createdAt: row.createdAt,
    })),
    ...pageMeta(total, page),
  };
}

/**
 * The unread count, and nothing else.
 *
 * Its own endpoint because it is the most-polled thing the product will have —
 * a bell icon asks for it on every page — and it is served by the existing
 * `(userId, readAt, createdAt)` index rather than by counting a page of rows.
 */
export function unreadCount(userId: string): Promise<number> {
  return countUnreadNotifications(userId);
}

/** Mark one row read. Idempotent, and a no-op on somebody else's row. */
export async function markOneRead(userId: string, id: string): Promise<void> {
  const row = await findUserNotification(userId, id);
  // 404 rather than 403 for a row this person does not own: telling them the id
  // exists but is not theirs is a way to enumerate other people's inboxes.
  if (!row) throw new NotFoundError({ messageKey: "notification.inbox_item_not_found" });
  await markOneNotificationRead(userId, id);
  // M81 T81.5: said on the person's inbox topic, after the write.
  await publishNotificationsRead(userId, [id]);
}

/** Mark every unread row read. Idempotent, and only this person's. */
export async function markAllRead(userId: string): Promise<{ updated: number }> {
  const result = await markNotificationsRead(userId);
  await publishNotificationsRead(userId);
  return { updated: result.count };
}

// --- push device registration (T41.1f) --------------------------------------

/** A browser's subscription, or a phone app's registration token (M80, #1372). */
export interface PushSubscriptionInput {
  endpoint?: string;
  keys?: { p256dh: string; auth: string };
  /** The app's registration token, as the push SDK on the phone gave it. */
  token?: string;
  label?: string;
}

/** The transports a device can be registered on, and the body that names each. */
export const PUSH_TRANSPORTS = ["webpush", "fcm"] as const;

/**
 * Register (or refresh) one browser.
 *
 * The keys are secret-boxed at rest: together with the endpoint they are the
 * ability to push to that device, so they are stored the way a credential is
 * rather than the way an id is.
 *
 * A subscription already registered to ANOTHER account is refused. The endpoint
 * is minted per browser by the push service, so the same endpoint arriving
 * under a second account means either a shared browser or somebody claiming
 * another person's device — and silently reassigning it would send the first
 * person's notifications to the second.
 */
export async function registerPushDevice(
  userId: string,
  input: PushSubscriptionInput,
  /** The session registering it, the access token's `sid` (F-064). */
  sessionId: string | null = null,
): Promise<{ id: string }> {
  // A token and no endpoint is a phone's app; the schema lets only one form in.
  const token = input.token?.trim() ?? "";
  const isApp = token !== "" && input.endpoint === undefined;
  const endpoint = isApp ? token : (input.endpoint?.trim() ?? "");
  if (!endpoint || (!isApp && (!input.keys?.p256dh || !input.keys?.auth))) {
    throw new BadRequestError({ messageKey: "notification.push_subscription_invalid" });
  }
  // The same rule for both: a token is minted per installation of the app, so
  // the same one under a second account is a shared phone or a claim on
  // somebody else's. It is the first person's until they remove it.
  //
  // Unless the session that registered it has ENDED (F-064): the first person
  // signed out, or their session ran out, and the browser is now the second
  // person's. Refused, the next person on a shared computer could not be
  // reached there at all; a registration from before sessions were recorded
  // names none, and stays refused.
  const existing = await findPushSubscriptionByEndpoint(endpoint);
  if (existing && existing.userId !== userId && !sessionEnded(existing.session)) {
    throw new ForbiddenError({ messageKey: "notification.push_subscription_not_yours" });
  }
  const row = await upsertPushSubscription({
    userId,
    transport: isApp ? "fcm" : "webpush",
    endpoint,
    p256dh: isApp ? null : encryptSecret(input.keys!.p256dh),
    auth: isApp ? null : encryptSecret(input.keys!.auth),
    ...(input.label !== undefined ? { label: input.label.slice(0, 120) } : {}),
    sessionId,
  });
  return { id: row.id };
}

/** Whether a registration's session is over: revoked, or past its end. Null is a legacy row. */
function sessionEnded(session: { revokedAt: Date | null; expiresAt: Date } | null): boolean {
  if (!session) return false;
  return session.revokedAt !== null || session.expiresAt <= new Date();
}

/** The browsers this person registered — never the keys that reach them. */
export async function listPushDevices(userId: string) {
  return (await listPushSubscriptions(userId)).map((row) => ({
    id: row.id,
    transport: row.transport,
    label: row.label,
    createdAt: row.createdAt,
    lastSuccessAt: row.lastSuccessAt,
  }));
}

export async function removePushDevice(userId: string, id: string): Promise<void> {
  const devices = await listPushSubscriptions(userId);
  if (!devices.some((d) => d.id === id)) {
    throw new NotFoundError({ messageKey: "notification.push_subscription_not_found" });
  }
  await deletePushSubscription(id);
}
