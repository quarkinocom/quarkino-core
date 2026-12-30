import { patternsForRoute, type RoutePatterns } from "./patterns/resolve.js";
import { createHash, randomUUID } from "node:crypto";
import { logger } from "../../lib/logger.js";
import { notificationDeliveryQueue } from "../../lib/queue/queues.js";
import type { NotificationAudience } from "../../generated/prisma/enums.js";
import {
  createDelivery as insertDelivery,
  findChannelById,
  findDefaultChannel,
  findEventWithRoutes,
  listActiveChannelsOfTypes,
  listEnabledEventsWithRoutes,
  markDeliveryNotEnqueued,
} from "../../repositories/notifications/notification.repository.js";
import {
  findRecipientAccountsByIds,
  findRecipientProfilesByEmails,
} from "../../repositories/user/user.repository.js";
import {
  getOpsLocale,
  getOpsRecipients,
  parseEmailList,
} from "../settings/notification-settings.js";
import { getDefaultLocale, isEnabledLocale } from "../i18n/locale-settings.js";
import { getEventDefinition } from "./events/registry.js";
import { eventFeatureOff } from "./event-feature.js";
import { deliveryDecisionFor } from "../account/notification-preferences.service.js";
import { type RenderContext } from "./render/index.js";
import type { EmailBrand } from "../../lib/email/theme.js";
import { getEmailBrand } from "./email-brand.js";
import {
  addressesUser,
  CHANNEL_ADDRESS,
  isChannelKind,
  type ChannelKind,
} from "./channels/kinds.js";
import { normalisePhoneNumber } from "../../utils/phone.js";
import { channelsAccepting, destinationPrefix } from "./channels/destination-match.js";
import { findProvider, transportTypeForKind, typesOfKind } from "./providers/registry.js";
import type { ChannelMessage, RenderContract } from "./render/contracts.js";
import { renderForContract, RenderContractError } from "./render/for-contract.js";
import { contextForReader, readerFormat, type ReaderFormat } from "./render/reader.js";
import { resolveTemplateForSend } from "./render/resolve-template.js";
import {
  hasMarketingConsent,
  marketingBasisFor,
  unsubscribeUrlFor,
  type MarketingBasis,
} from "./consent.js";
import { marketingOptOutUrl } from "./marketing-opt-out.js";
import { UNSUBSCRIBE_VARIABLE } from "./events/define.js";
import { collectPlaceholders } from "./render/interpolate.js";
import { INBOX_DELIVERY_KEY, INBOX_EVENT_KEY } from "./providers/inbox.provider.js";
import { kindStoppedBecause } from "./limits.js";
import { accumulateIntoDigest } from "./digest/accumulate.js";
import { digestWindowMinutesFor } from "./digest/plan.js";
import {
  applyTracking,
  extractTrackableLinks,
  mayTrack,
  trackingBaseUrl,
} from "./tracking/index.js";

/** The (secret-free) payload the delivery worker consumes. */
export interface NotificationDeliveryJobData {
  deliveryId: string;
  channelKind: ChannelKind;
  /** The ordered channels this delivery may traverse (M41 T41.2a/T41.2b). */
  route: { channelId: string; channelType: string }[];
  to: string;
  /** The locale the message was rendered in (M27 T27.11). */
  locale: string;
  /**
   * The rendered message per contract the route's channels declare.
   *
   * Keyed by contract rather than a single shape because a fallback may speak a
   * different one: a free-text gateway and a pattern-approved gateway are both
   * SMS, and a traversal between them cannot re-use one body. Normally one
   * entry, because a kind's providers usually agree.
   */
  rendered: Partial<Record<RenderContract, ChannelMessage>>;
  /**
   * The approved pattern each channel on the route would send, and the form
   * the event takes (M80 T80.10). Absent when no channel on the route sends
   * patterns, which is every job written before it existed.
   */
  patterns?: RoutePatterns | null;
  /**
   * The broadcast this delivery is one recipient of (M81 T81.17). The worker
   * leaves a delivery of a cancelled broadcast alone, and asks whether the
   * broadcast is finished when this one ends.
   */
  broadcastId?: string;
}

/**
 * What one `notify()` call did, for a caller that records it (#1330): a
 * reminder's occurrence says SENT only when a delivery was accepted.
 */
export interface NotifyOutcome {
  /** Deliveries written to be sent: queued now, or held for a digest. */
  accepted: number;
  /** Deliveries an earlier call with the same `dedupeKey` had already written. */
  duplicates: number;
  /** The reason of every delivery recorded as SKIPPED, one per recipient and route. */
  skipped: string[];
  /**
   * Deliveries the queue refused (#1336): written, closed as FAILED, and not
   * sent. Asking again for the same fact, with the same `dedupeKey`, sends it.
   */
  notEnqueued: number;
  /**
   * Routes whose dispatch threw, and `notify()` failing as a whole (#182 C10):
   * the error is logged and swallowed, as ever, and counted here, so a caller
   * that records "told" can tell a failure from nothing to send. A route that
   * failed may have written some of its deliveries before it threw; asking
   * again with the same `dedupeKey` writes only the rest.
   */
  failed: number;
}

const nothingDone = (): NotifyOutcome => ({
  accepted: 0,
  duplicates: 0,
  skipped: [],
  notEnqueued: 0,
  failed: 0,
});

/** `createDelivery`, counting what it writes into `outcome`. */
function recording(outcome: NotifyOutcome): typeof insertDelivery {
  return async (input) => {
    const row = await insertDelivery(input);
    if (input.status === "SKIPPED") outcome.skipped.push(input.error ?? "skipped");
    else if (row) outcome.accepted += 1;
    else outcome.duplicates += 1;
    return row;
  };
}

export interface AnonymousRecipient {
  /**
   * The address, ALWAYS read server-side from {@link AnonymousRecipient.originType}
   * — never from a request body. An endpoint that mails an address somebody
   * posted is a spam relay, and it is an easy accident.
   */
  address: string;
  /** The record the address came from: `order`, `cart`. */
  originType: string;
  originId: string;
  /** The language recorded on that record; the shop default when it has none. */
  locale?: string;
}

export interface NotifyOptions {
  /**
   * Recipient address(es) for the USER audience. Any address(es) — not just the
   * acting user — so a future comment-reply can notify the parent commenter.
   */
  user?: string | string[];
  /**
   * Recipients of the USER audience named by ACCOUNT id (M81 T81.17), beside
   * or instead of `user`. For a caller that knows who and not where: each
   * kind finds its own address on the account (its email address, its phone
   * number, or the account itself for a kind that addresses a person), so an
   * account with neither address (one that started from an outside identity,
   * M81 T81.11) is reached by a kind that needs none. Preferences and consent
   * are asked exactly as for an address; consent is recorded against an email
   * address, so an account without one has given none. An id that is no
   * active account is a recorded skip.
   */
  accounts?: string | string[];
  /**
   * The kinds {@link accounts} are reached on, where the send names a person
   * twice: by the address a record holds (`user`, an order's email) and by
   * their account. Given, the accounts are reached on these kinds only and the
   * addresses on every other, so an order's email still goes to the address
   * the order holds, its text to the account's phone and its inbox row to the
   * account, and nobody is written to twice or recorded as skipped for an
   * address of the wrong shape. A guest ({@link anonymous}) is likewise
   * reached on the other kinds only. Omitted, all are reached on every kind.
   */
  accountKinds?: readonly ChannelKind[];
  /**
   * The addresses are one person's, in whichever shapes a record holds them (an
   * order's email and its phone, #68): each kind takes the ones it can write to
   * and the others stand aside, unrecorded. Without it an address of the wrong
   * shape is a recorded skip, which is right where a caller named one address
   * and is owed an answer about it.
   */
  addressesByKind?: boolean;
  /**
   * Explicit recipient address(es) for the ADMIN audience, overriding the global
   * `ops_notification_emails` setting. Used where the recipients are resolved
   * per-record (e.g. a form's own `notifyEmails` lead recipients).
   */
  admin?: string | string[];
  /**
   * Recipients with no account (M41 T41.4a) — a guest who bought without
   * registering still needs their confirmation and their invoice. Only an event
   * that declares `guestCapable` may target one.
   */
  anonymous?: AnonymousRecipient | AnonymousRecipient[];
  /**
   * Stable idempotency handle (e.g. an order id). Combined per route+recipient
   * into the delivery `dedupeKey`, so a replayed producer never double-sends.
   * Omit for a one-off with no replay protection.
   */
  dedupeKey?: string;
  /**
   * What a person's devices fold this notification with (D-011 K6): a newer
   * push with the same key replaces the older one shown on the device. Ten
   * replies in one conversation are one notification, not ten. The `push` kind only; FCM's
   * `android.collapse_key` and `apns-collapse-id`, the web push's `tag`.
   *
   * At most 64 characters of `[A-Za-z0-9._:-]` (APNs takes 64 bytes). One
   * outside that is dropped with a warning and the send goes on without it:
   * `notify()` never throws into its caller.
   */
  collapseKey?: string;
  /**
   * The record this send is ABOUT, stamped onto every delivery row it produces
   * (#915).
   *
   * `dedupeKey` cannot serve as this join. It is a six-part colon-joined tuple
   * whose caller-supplied root is the LAST part, so finding a record's
   * deliveries means a trailing-wildcard `LIKE`, and a leading wildcard cannot
   * use the unique index — measured at 200 000 rows on this database's
   * `en_US.utf8` collation it is a 16 ms parallel sequential scan, growing with
   * every notification the instance has ever sent.
   *
   * These two columns already exist and already mean exactly this; until now
   * only an anonymous recipient set them, because that was the only caller that
   * needed to say where an address had been read from. `@@index([originType,
   * originId])` makes the reverse lookup an index hit.
   */
  origin?: { type: string; id: string };
  /**
   * The organisation this event belongs to (#153).
   *
   * When given, the ADMIN audience resolves through that organisation's
   * settings overlay, so a company's ops notices reach that company's people.
   * Absent, or the root organisation, means the instance's inbox — which is
   * every existing call site, unchanged.
   */
  organization?: { id: string; isRoot: boolean } | null;
  /**
   * Explicit send-time locale (M27 T27.11) — pins EVERY recipient's language,
   * overriding their stored preference. Producers pass the request's negotiated
   * locale for sign-up-time sends (OTP/welcome/verification) where the language
   * the person is using matters more than (or precedes) a stored preference.
   */
  locale?: string;
  /**
   * This API's own address, under which a non-transactional send mints each
   * recipient's unsubscribe link. Without it such a send reaches nobody: a
   * consent-gated message that cannot carry its opt-out is not sent (#1321).
   */
  unsubscribeBaseUrl?: string;
  /**
   * The addresses, among `user`, that the caller knows it has already sold to
   * (#1330). A non-transactional message may reach one without their consent,
   * under the soft opt-in, when the address is an account's and has not
   * objected: `marketingBasisFor`. The caller vouches for the sale and nothing
   * else, and reads it from its own records, never from a request.
   */
  existingCustomers?: string | string[];
  /**
   * Restrict this send to certain channel KINDS (M41 T41.3b).
   *
   * The case it exists for: a BULK status change suppresses the per-customer
   * email — a hundred of them at once is the complaint — but should still write
   * each customer's inbox row, which costs nothing and is exactly where a bulk
   * change belongs. Before M41 those were two code paths and the suppression
   * only reached one of them; now they are one path, so the producer says which
   * kinds it means.
   *
   * Omitted means every routed kind, which is every existing call site.
   */
  onlyKinds?: ChannelKind[];
}

/** What a collapse key may be: what FCM, APNs (64 bytes) and a browser's `tag` all take. */
export const COLLAPSE_KEY = /^[A-Za-z0-9._:-]{1,64}$/;

type EventWithRoutes = NonNullable<Awaited<ReturnType<typeof findEventWithRoutes>>>;
type Route = EventWithRoutes["channels"][number];
type RecipientProfiles = Awaited<ReturnType<typeof findRecipientProfilesByEmails>>;
type RecipientProfile = RecipientProfiles extends Map<string, infer P> ? P : never;

/** One person this send is addressed to, and everything the send knows of them. */
interface ResolvedRecipient {
  /** What the provider is handed: an address, a phone number, or a user id. */
  destination: string;
  /** How the delivery row identifies them. Equal to `destination` except inbox. */
  address: string;
  recipientKind: "USER" | "ANONYMOUS";
  userId: string | null;
  /** On what a non-transactional message reaches them; absent for a transactional one. */
  marketingBasis?: MarketingBasis;
  /** M51 T51.4c: this person asked not to be tracked. */
  trackingOptOut: boolean;
  /**
   * M51 T51.5a: how long this message waits in a digest window, or null to send
   * it now. Resolved where the preference rows are already in hand, so the send
   * path never reads them a second time.
   */
  digestWindowMinutes: number | null;
  locale: string;
  originType?: string;
  originId?: string;
}

/**
 * The recipients a producer named: email addresses, lower-cased, and phone
 * numbers in E.164, the form a gateway dials (#1289). Anything else is not an
 * address and is dropped, as a malformed email always was.
 *
 * Split on `,` and `;` before whitespace, because a number is often written
 * with spaces in it and a list of addresses with spaces between them.
 */
function toAddressList(user: string | string[] | undefined): string[] {
  if (!user) return [];
  const seen = new Set<string>();
  for (const part of (Array.isArray(user) ? user : [user]).flatMap((entry) =>
    entry.split(/[,;]+/),
  )) {
    const phone = normalisePhoneNumber(part.trim());
    if (phone) seen.add(phone);
    else for (const email of parseEmailList(part)) seen.add(email);
  }
  return [...seen];
}

/** Whether an address is a phone number or an email address. */
const addressShape = (address: string): "email" | "phone" =>
  normalisePhoneNumber(address) === address ? "phone" : "email";

/** The ids a producer named, once each. */
function toAccountList(accounts: string | string[] | undefined): string[] {
  if (!accounts) return [];
  return [...new Set((Array.isArray(accounts) ? accounts : [accounts]).filter((id) => id !== ""))];
}

/** How a delivery names an account that has no address of the kind's shape. */
export const accountRecipient = (userId: string): string => `account:${userId}`;

/**
 * What a delivery records when consent, or the way out of it, is missing.
 * Named, because a broadcast's fan-out records the same two refusals (M81
 * T81.17) and a person reading two rows must read one reason.
 */
export const NO_MARKETING_CONSENT = "no marketing consent for a non-transactional message";
export const NO_UNSUBSCRIBE_LINK = "no unsubscribe link for a non-transactional message";

/** Why a recipient of the wrong shape for a kind is skipped, naming the kind. */
export const wrongAddressFor = (kind: ChannelKind): string =>
  `no ${CHANNEL_ADDRESS[kind] === "phone" ? "phone number" : "email address"} for the ${kind} kind`;

function toAnonymousList(value: NotifyOptions["anonymous"]): AnonymousRecipient[] {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

async function resolveRecipients(
  audience: NotificationAudience,
  options: NotifyOptions,
): Promise<string[]> {
  const user = toAddressList(options.user);
  const admin = options.admin
    ? toAddressList(options.admin)
    : await getOpsRecipients(options.organization);
  if (audience === "USER") return user;
  if (audience === "ADMIN") return admin;
  return [...new Set([...user, ...admin])]; // BOTH
}

function dedupeKeyFor(
  eventKey: string,
  kind: ChannelKind,
  audience: NotificationAudience,
  recipient: string,
  locale: string,
  base: string | undefined,
): string {
  const root = base ?? randomUUID();
  // Locale is part of the key so two recipients of one event in different
  // languages get two independent (never-colliding) sends (M27 T27.11). The
  // KIND is part of it, not the provider type, so a fallback traversal between
  // two gateways of one kind is one delivery rather than two (M41 T41.2b).
  return `${eventKey}:${audience}:${kind}:${recipient}:${locale}:${root}`;
}

/**
 * BullMQ builds its own Redis keys with `:` (`bull:<queue>:wait`), so it rejects
 * any custom job id containing one — `Custom Id cannot contain :`. Our dedupe
 * key is a six-part colon-joined tuple, so it can never be passed through
 * verbatim.
 *
 * Hashing keeps the one property a custom job id exists for — the same dedupe
 * key must always produce the same job id, so a replayed producer still
 * collapses onto a single job — while guaranteeing a separator-free,
 * fixed-length value. The readable key stays on the delivery row's `dedupeKey`
 * column; only the queue ever sees the digest.
 */
export function deliveryJobIdFor(dedupeKey: string): string {
  return createHash("sha256").update(dedupeKey).digest("hex");
}

/**
 * Map each recipient to the locale their message is rendered in (M27 T27.11):
 *   explicit `options.locale` (all recipients) → the recipient's own stored
 *   preference (`panelLocale ?? preferredLocale`, looked up by address) → for
 *   ops/admin addresses with no user, the `i18n_ops_locale` setting → default.
 * Every result is floored to an enabled locale.
 */
async function localesForRecipients(
  audience: NotificationAudience,
  recipients: string[],
  options: NotifyOptions,
  defaultLocale: string,
  users: RecipientProfiles,
): Promise<Map<string, string>> {
  const floor = async (candidate: string): Promise<string> =>
    (await isEnabledLocale(candidate)) ? candidate : defaultLocale;

  const out = new Map<string, string>();
  if (options.locale) {
    const pinned = await floor(options.locale);
    for (const recipient of recipients) out.set(recipient, pinned);
    return out;
  }

  const opsLocale = audience === "USER" ? defaultLocale : await getOpsLocale();
  for (const recipient of recipients) {
    const user = users.get(recipient.toLowerCase());
    const candidate = user
      ? (user.panelLocale ?? user.locale)
      : audience === "USER"
        ? defaultLocale
        : opsLocale;
    out.set(recipient, await floor(candidate));
  }
  return out;
}

/** One route's ordered steps, grouped by (kind, audience). */
interface RouteGroup {
  kind: ChannelKind;
  audience: NotificationAudience;
  steps: Route[];
}

function groupRoutes(routes: Route[]): RouteGroup[] {
  const groups = new Map<string, RouteGroup>();
  for (const route of routes) {
    if (!route.isEnabled) continue;
    if (!isChannelKind(route.channelKind)) {
      // A kind the registry no longer knows. Refusing the write is the guard;
      // this is the read side of the same rule, and it fails quietly rather
      // than sinking the event's other routes.
      logger.warn(
        { channelKind: route.channelKind },
        "notification route names an unregistered channel kind — ignored",
      );
      continue;
    }
    const key = `${route.channelKind}:${route.audience}`;
    const group = groups.get(key);
    if (group) group.steps.push(route);
    else groups.set(key, { kind: route.channelKind, audience: route.audience, steps: [route] });
  }
  return [...groups.values()];
}

type ChannelRow = NonNullable<Awaited<ReturnType<typeof findChannelById>>>;

/**
 * The ordered channels a group may traverse (T41.2a, T41.1e AC8-AC10).
 *
 * Two steps, deliberately: the ROUTE has already chosen the kind, and this
 * chooses which channel of that kind — by destination, first match wins. A
 * route step naming no channel falls back to the kind's default, which is
 * exactly what a single-route configuration did before M41.
 */
async function candidateChannels(group: RouteGroup, destination: string): Promise<ChannelRow[]> {
  return channelsAccepting(await reachableChannels(group), destination);
}

/**
 * The channels a group can reach, BEFORE the destination is considered.
 *
 * Split out of `candidateChannels` so the delete guard can ask the same
 * question the send answers (#919). The guard must not apply
 * `channelsAccepting`: that filters on a destination, which is a property of a
 * message that does not exist yet — "would any channel remain" is structural,
 * and asking it with a made-up destination would answer a different question.
 *
 * `without` is how the guard SIMULATES a deletion or a deactivation. One
 * implementation, threaded with an exclusion, rather than a second predicate in
 * the admin service that would agree with this one until the day it did not.
 */
export async function reachableChannels(
  group: RouteGroup,
  gone?: { channelId: string; as: "deleted" | "inactive" },
): Promise<ChannelRow[]> {
  const out: ChannelRow[] = [];
  const seen = new Set<string>();
  const usable = (channel: ChannelRow | null): channel is ChannelRow =>
    !!channel && channel.isActive && channel.id !== gone?.channelId && !seen.has(channel.id);

  for (const step of group.steps) {
    // 🔴 Deleting and deactivating leave DIFFERENT states behind, and a
    // simulation that treats them alike is wrong in opposite directions.
    //
    // The route's FK is `onDelete: SetNull`, so deleting the channel UNBINDS
    // the step — it stops naming a channel and starts falling back to every
    // active channel of its kind. Deactivating leaves the binding in place and
    // the step simply yields nothing.
    //
    // So a step bound to a channel that is about to be DELETED is evaluated as
    // an unbound step, and one bound to a channel about to be switched OFF is
    // evaluated as a dead end. Conflating them refuses a delete that is
    // perfectly safe because a spare of the same kind exists.
    const unbound = gone?.as === "deleted" && step.channelId === gone.channelId;
    if (step.channelId && !unbound) {
      const channel = await findChannelById(step.channelId);
      // A route pointing at a deleted or disabled channel is skipped and the
      // next step is tried — the situation stays visible in the attempt chain.
      if (usable(channel)) {
        seen.add(channel.id);
        out.push(channel);
      }
      continue;
    }
    // No explicit binding: every active channel of this kind, defaults first.
    for (const channel of await listActiveChannelsOfTypes(typesOfKind(group.kind))) {
      if (usable(channel)) {
        seen.add(channel.id);
        out.push(channel);
      }
    }
  }

  if (out.length === 0) {
    // The pre-M41 last resort, preserved: the kind's default channel.
    for (const type of typesOfKind(group.kind)) {
      const fallback = await findDefaultChannel(type);
      if (usable(fallback)) {
        seen.add(fallback.id);
        out.push(fallback);
      }
    }
  }

  return out;
}

/**
 * Which enabled events lose every channel they can reach, if this one goes
 * (#919).
 *
 * The property the delete guard used to test was `isDefault`, which is a FLAG,
 * and `PATCH` can clear a flag — so the guard was one request away from being
 * switched off by somebody who did not know that is what they were doing. What
 * matters is reachability, and it is computed here from the same grouping and
 * the same channel resolution the send uses.
 *
 * Returns the event keys, ordered, so the refusal can name them: a refusal an
 * operator cannot act on is a wall.
 */
export async function eventsLosingTheirRoute(
  channelId: string,
  as: "deleted" | "inactive" = "deleted",
): Promise<string[]> {
  const losing: string[] = [];
  for (const event of await listEnabledEventsWithRoutes()) {
    for (const group of groupRoutes(event.channels)) {
      const before = await reachableChannels(group);
      if (before.length === 0) continue; // already unroutable; this change is not why
      const after = await reachableChannels(group, { channelId, as });
      if (after.length === 0) {
        losing.push(event.key);
        break;
      }
    }
  }
  return [...new Set(losing)].sort();
}

/**
 * Everyone this route group is addressed to, after preferences and consent.
 *
 * The SKIPPED rows written here are the point of doing it before the send: "I
 * never got the email" is answerable from the delivery log, with the reason,
 * rather than from a guess.
 */
async function resolveGroupRecipients(
  eventKey: string,
  group: RouteGroup,
  options: NotifyOptions,
  transactional: boolean,
  guestCapable: boolean,
  outcome: NotifyOutcome,
): Promise<ResolvedRecipient[]> {
  const createDelivery = recording(outcome);
  const defaultLocale = await getDefaultLocale();
  const origin = options.origin;
  const addressed = await resolveRecipients(group.audience, options);
  const anonymous = group.audience === "ADMIN" ? [] : toAnonymousList(options.anonymous);

  // One lookup answers both questions this send has about its recipients: what
  // language to write in, and what they have asked not to be sent.
  const profiles = await findRecipientProfilesByEmails([
    ...addressed,
    ...anonymous.map((a) => a.address),
  ]);
  const localeByRecipient = await localesForRecipients(
    group.audience,
    addressed,
    options,
    defaultLocale,
    profiles,
  );

  const existingCustomers = new Set(
    toAddressList(options.existingCustomers).map((address) => address.toLowerCase()),
  );

  // A skip names the account where one is known (F-548), so "why did she not
  // get it" is found by `userId`, and the transport of the kind it would have
  // used, not whichever one is first in the file.
  const skip = async (address: string, locale: string, reason: string, userId?: string | null) => {
    await createDelivery({
      eventKey,
      channelType: transportTypeForKind(group.kind),
      channelKind: group.kind,
      channelId: null,
      audience: group.audience,
      recipient: address,
      locale,
      status: "SKIPPED",
      dedupeKey: null,
      error: reason,
      ...(userId ? { userId } : {}),
      // A skip IS an outcome, and the commonest answer to "why did this never
      // arrive". Stamping the origin here is what lets a reader distinguish
      // "queued and refused" from "queued and nothing happened at all".
      ...(origin ? { originType: origin.type, originId: origin.id } : {}),
    });
  };

  const out: ResolvedRecipient[] = [];

  /**
   * One named recipient through the checks every one of them meets, whether
   * the producer gave an address or an account: preferences, consent, and an
   * account where the kind addresses one. `consentAddress` is the email
   * address consent is recorded against, or null for an account without one.
   */
  const admit = async (
    address: string,
    locale: string,
    profile: RecipientProfile | undefined,
    consentAddress: string | null,
  ): Promise<void> => {
    // Somebody who switched this event off does not receive it — per KIND, so
    // quieting a category in the inbox leaves the email alone (T41.3c AC4).
    //
    // ONE resolver reads both preference stores, in a fixed order, with the
    // mandatory check in front of both (M51 T51.2c). A second call site here
    // would be the second answer that design exists to prevent, so this is the
    // only place either store is consulted on the send path.
    if (profile) {
      const decision = deliveryDecisionFor(eventKey, group.kind, {
        rows: profile.notificationPreferences,
        bag: profile.preferences,
      });
      if (!decision.deliver) {
        await skip(address, locale, decision.reason ?? "recipient opted out", profile.id);
        return;
      }
    }
    // One answer to "may marketing reach this person" (#1330): their consent,
    // or, for an account the caller vouches it has sold to, the soft opt-in.
    const marketingBasis = transactional
      ? null
      : consentAddress === null
        ? null
        : await marketingBasisFor(consentAddress, {
            existingCustomer: existingCustomers.has(consentAddress.toLowerCase()),
            hasAccount: profile !== undefined,
          });
    if (!transactional && !marketingBasis) {
      await skip(address, locale, NO_MARKETING_CONSENT, profile?.id);
      return;
    }
    // 🔒 A kind that addresses a USER needs an account. Somebody with none is a
    // recorded skip rather than an error (T41.3a AC4) — and rather than a send
    // to nobody, which is what #681's ternary produced for `push`: the provider
    // looks its devices up by `userId`, so an email address found no
    // subscriptions and the attempt recorded success.
    //
    // Asked of `CHANNEL_ADDRESSING` rather than of `inbox` by name, because
    // "which kinds need an account" and "which kinds carry an id" are the SAME
    // question, and answering them in two places is how they came apart.
    if (addressesUser(group.kind) && !profile) {
      await skip(address, locale, `no account for the ${group.kind} kind`);
      return;
    }
    out.push({
      destination: addressesUser(group.kind) ? profile!.id : address,
      address,
      digestWindowMinutes: profile
        ? digestWindowMinutesFor(eventKey, group.kind, profile.notificationPreferences)
        : null,
      recipientKind: "USER",
      ...(marketingBasis ? { marketingBasis } : {}),
      userId: profile?.id ?? null,
      trackingOptOut: profile?.trackingOptOut ?? false,
      locale,
      ...(origin ? { originType: origin.type, originId: origin.id } : {}),
    });
  };

  // Split by kind (`accountKinds`): on an account kind the addresses stand aside.
  const accountKind = options.accountKinds?.includes(group.kind);
  for (const address of accountKind ? [] : addressed) {
    const locale = localeByRecipient.get(address) ?? defaultLocale;
    // An SMS goes to a number and an email to an address (#1289); the other
    // shape is recorded, never handed to the wrong gateway.
    if (addressShape(address) !== CHANNEL_ADDRESS[group.kind]) {
      if (options.addressesByKind) continue;
      await skip(
        address,
        locale,
        wrongAddressFor(group.kind),
        profiles.get(address.toLowerCase())?.id,
      );
      continue;
    }
    await admit(address, locale, profiles.get(address.toLowerCase()), address);
  }

  // The accounts named by id (M81 T81.17), for the audiences a person is in.
  // Each is found once, and the kind takes the address it can deliver to.
  const accountIds =
    group.audience === "ADMIN" || (options.accountKinds && !accountKind)
      ? []
      : toAccountList(options.accounts);
  if (accountIds.length > 0) {
    const accounts = await findRecipientAccountsByIds(accountIds);
    const already = new Set(out.map((recipient) => recipient.userId));
    for (const id of accountIds) {
      const account = accounts.get(id);
      const candidate = account ? (account.panelLocale ?? account.locale) : defaultLocale;
      const locale =
        options.locale && (await isEnabledLocale(options.locale))
          ? options.locale
          : (await isEnabledLocale(candidate))
            ? candidate
            : defaultLocale;
      if (!account) {
        await skip(accountRecipient(id), locale, "no active account with this id");
        continue;
      }
      // Named by an address of theirs as well: one message, not two.
      if (already.has(account.id)) continue;
      const own = CHANNEL_ADDRESS[group.kind] === "phone" ? account.phone : account.email;
      if (!addressesUser(group.kind) && !own) {
        await skip(accountRecipient(id), locale, wrongAddressFor(group.kind), account.id);
        continue;
      }
      await admit(
        own ?? account.email ?? account.phone ?? accountRecipient(id),
        locale,
        account,
        account.email,
      );
    }
  }

  // A guest has no account, so an account kind is not theirs: passed over, not skipped.
  for (const guest of accountKind ? [] : anonymous) {
    const locale = (await isEnabledLocale(guest.locale ?? "")) ? guest.locale! : defaultLocale;
    if (options.addressesByKind && addressShape(guest.address) !== CHANNEL_ADDRESS[group.kind]) {
      continue;
    }
    // An event that has not declared itself guest-capable may not address one.
    // The check is per event, so making one guest-capable never makes another.
    if (!guestCapable) {
      await skip(guest.address, locale, "event is not declared guest-capable");
      continue;
    }
    const profile = profiles.get(guest.address.toLowerCase());
    if (addressShape(guest.address) !== CHANNEL_ADDRESS[group.kind]) {
      await skip(guest.address, locale, wrongAddressFor(group.kind), profile?.id);
      continue;
    }
    if (!transactional && !(await hasMarketingConsent(guest.address))) {
      await skip(guest.address, locale, NO_MARKETING_CONSENT, profile?.id);
      continue;
    }
    // The same rule, and the reason it is not "the same rule again": an
    // anonymous recipient usually has NO account at all, so a user-addressing
    // kind has nothing to address here in the ordinary case. #681 named only
    // the addressed branch above; both were the defect.
    if (addressesUser(group.kind) && !profile) {
      await skip(guest.address, locale, `no account for the ${group.kind} kind`);
      continue;
    }
    out.push({
      destination: addressesUser(group.kind) ? profile!.id : guest.address,
      address: guest.address,
      recipientKind: "ANONYMOUS",
      userId: profile?.id ?? null,
      // A window belongs to an account, and there is none: an anonymous
      // recipient's message is sent now.
      digestWindowMinutes: null,
      // An anonymous recipient is never tracked at all (D51.3.3): `mayTrack`
      // refuses one with no account, and one whose address later became an
      // account keeps that account's answer.
      trackingOptOut: profile?.trackingOptOut ?? true,
      locale,
      // The guest's OWN origin wins: it records where this address was read
      // from, which is a stronger claim than what the send is about.
      originType: guest.originType,
      originId: guest.originId,
    });
  }

  return out;
}

/**
 * Dispatch one route group: resolve recipients, pick the channels each may
 * traverse, render ONCE PER LOCALE (never per recipient), and enqueue a job per
 * recipient with a QUEUED row. Failures here are caught by the caller so one
 * group can't sink the others.
 */
function inboxDataFrom(
  definition: ReturnType<typeof getEventDefinition>,
  context: RenderContext,
): Record<string, unknown> {
  if (!definition?.inboxData) return { ...context };
  const out: Record<string, unknown> = {};
  for (const key of definition.inboxData) {
    if (context[key] !== undefined) out[key] = context[key];
  }
  return out;
}

async function dispatchRouteGroup(
  eventKey: string,
  group: RouteGroup,
  definition: NonNullable<ReturnType<typeof getEventDefinition>>,
  context: RenderContext,
  options: NotifyOptions,
  brand: EmailBrand,
  format: ReaderFormat,
  outcome: NotifyOutcome,
): Promise<void> {
  const createDelivery = recording(outcome);
  const transactional = definition.transactional;
  const guestCapable = definition.guestCapable === true;
  const recipients = await resolveGroupRecipients(
    eventKey,
    group,
    options,
    transactional,
    guestCapable,
    outcome,
  );
  if (recipients.length === 0) return;

  // The kill switch is immediate and global: a metered kind stops sending the
  // moment it is thrown, and every refusal is recorded rather than dropped
  // (M45's precedent, inherited unchanged). A kind whose feature is off is
  // refused the same way, with its own reason (M72 T72.9).
  const stopped = await kindStoppedBecause(group.kind);
  if (stopped) {
    for (const recipient of recipients) {
      await createDelivery({
        eventKey,
        channelType: transportTypeForKind(group.kind),
        channelKind: group.kind,
        channelId: null,
        audience: group.audience,
        recipient: recipient.address,
        locale: recipient.locale,
        status: "SKIPPED",
        dedupeKey: null,
        error: stopped.reason,
        ...(recipient.userId ? { userId: recipient.userId } : {}),
        recipientKind: recipient.recipientKind,
      });
    }
    return;
  }

  const defaultLocale = await getDefaultLocale();
  // Read once per route group rather than per recipient: it is a setting, and
  // null means tracking is off for every message in this send.
  const trackingBase = await trackingBaseUrl();

  // Group by resolved locale and render ONCE per locale (M27 T27.11, T41.1c
  // AC5): recipients in different languages get separately-rendered messages,
  // and a hundred recipients in one language is still one render.
  const byLocale = new Map<string, ResolvedRecipient[]>();
  for (const recipient of recipients) {
    const list = byLocale.get(recipient.locale);
    if (list) list.push(recipient);
    else byLocale.set(recipient.locale, [recipient]);
  }

  for (const [locale, groupRecipients] of byLocale) {
    const template = await resolveTemplateForSend(
      eventKey,
      group.kind,
      group.audience,
      locale,
      defaultLocale,
    );
    if (!template) {
      for (const recipient of groupRecipients) {
        await createDelivery({
          eventKey,
          channelType: transportTypeForKind(group.kind),
          channelKind: group.kind,
          channelId: null,
          audience: group.audience,
          recipient: recipient.address,
          locale,
          status: "SKIPPED",
          dedupeKey: null,
          ...(recipient.userId ? { userId: recipient.userId } : {}),
          error: "no template",
          recipientKind: recipient.recipientKind,
        });
      }
      continue;
    }

    // 🔒 A consent-gated message carries a working unsubscribe, or it is not
    // sent (T41.4b AC3, #1321): the objection must be offered "on the occasion
    // of each message" (Directive 2002/58/EC Art. 13(2)). Refused with the
    // reason, per recipient, where the copy does not render the link (an
    // operator's customised template can drop it) or no link can be minted.
    const withoutUnsubscribe = async (recipient: ResolvedRecipient, reason: string) =>
      createDelivery({
        eventKey,
        channelType: transportTypeForKind(group.kind),
        channelKind: group.kind,
        channelId: null,
        audience: group.audience,
        recipient: recipient.address,
        locale,
        status: "SKIPPED",
        dedupeKey: null,
        error: reason,
        ...(recipient.userId ? { userId: recipient.userId } : {}),
        recipientKind: recipient.recipientKind,
        originType: recipient.originType ?? null,
        originId: recipient.originId ?? null,
      });
    if (!transactional && !collectPlaceholders(template.body).includes(UNSUBSCRIBE_VARIABLE)) {
      for (const recipient of groupRecipients) {
        await withoutUnsubscribe(recipient, "its template renders no unsubscribe link");
      }
      continue;
    }

    // The unsubscribe link is per ADDRESS, so it cannot be part of the
    // per-locale render. It is interpolated into a per-recipient copy of the
    // context, which is cheap — the render itself still happens once.
    for (const recipient of groupRecipients) {
      const channels = await candidateChannels(group, recipient.destination);
      if (channels.length === 0) {
        await createDelivery({
          eventKey,
          channelType: transportTypeForKind(group.kind),
          channelKind: group.kind,
          channelId: null,
          audience: group.audience,
          recipient: recipient.address,
          locale,
          status: "SKIPPED",
          dedupeKey: null,
          ...(recipient.userId ? { userId: recipient.userId } : {}),
          // Naming the prefix and not the destination: a refusal's reason ends
          // up in a row and a log line, and a full number in either is personal
          // data stored twice.
          error: `no ${group.kind} channel accepts ${destinationPrefix(recipient.destination)}`,
          recipientKind: recipient.recipientKind,
          originType: recipient.originType ?? null,
          originId: recipient.originId ?? null,
        });
        continue;
      }

      let recipientContext = context;
      if (!transactional) {
        // The way out matches the way in. Somebody who consented unsubscribes
        // from the record that holds the consent; somebody written to under
        // the soft opt-in has no such row, and switches marketing off on
        // their account (#1330).
        const base = options.unsubscribeBaseUrl;
        const url = !base
          ? undefined
          : recipient.marketingBasis === "soft-opt-in" && recipient.userId
            ? marketingOptOutUrl(recipient.userId, base)
            : await unsubscribeUrlFor(recipient.address, base);
        if (!url) {
          await withoutUnsubscribe(recipient, NO_UNSUBSCRIBE_LINK);
          continue;
        }
        recipientContext = { ...context, [UNSUBSCRIBE_VARIABLE]: url };
      }

      // What the template is rendered with; `recipientContext` stays as the
      // producer stated it, for what a program reads and for a digest, which
      // renders later (#214).
      const shown = contextForReader(recipientContext, template.locale ?? locale, format);

      // One render per contract the candidates declare — normally one, because
      // a kind's providers usually agree on their shape.
      const rendered: Partial<Record<RenderContract, ChannelMessage>> = {};
      let renderFailure: string | null = null;
      for (const channel of channels) {
        const provider = findProvider(channel.type);
        if (!provider || rendered[provider.renderContract]) continue;
        try {
          rendered[provider.renderContract] = renderForContract(template, shown, {
            contract: provider.renderContract,
            to: recipient.destination,
            ...(options.collapseKey !== undefined ? { collapseKey: options.collapseKey } : {}),
            // What travels into an inbox row: the keys the event DECLARED,
            // or the whole context for an event that declared none — where the
            // provider's ids-and-flags allow-list is the fallback guard.
            data: inboxDataFrom(definition, recipientContext),
            brand,
          });
        } catch (err) {
          renderFailure = err instanceof RenderContractError ? err.message : "render failed";
        }
      }
      if (Object.keys(rendered).length === 0) {
        await createDelivery({
          eventKey,
          channelType: channels[0]!.type,
          channelKind: group.kind,
          channelId: null,
          audience: group.audience,
          recipient: recipient.address,
          locale,
          status: "SKIPPED",
          dedupeKey: null,
          error: renderFailure ?? "no renderable channel",
          recipientKind: recipient.recipientKind,
        });
        continue;
      }

      const dedupeKey = dedupeKeyFor(
        eventKey,
        group.kind,
        group.audience,
        recipient.address,
        locale,
        options.dedupeKey,
      );
      // M51 T51.4c. The destinations are extracted BEFORE the row is written so
      // they can be stored on it, and the body is rewritten AFTER, because a
      // token names a delivery that does not exist until then. The index in
      // each token is the position in this array and in no other order.
      const email = rendered.email;
      const tracked =
        trackingBase !== null && mayTrack(recipient) && email?.shape === "email" ? email : null;
      const trackable = tracked ? extractTrackableLinks(tracked.html) : [];

      const delivery = await createDelivery({
        eventKey,
        channelType: channels[0]!.type,
        channelKind: group.kind,
        channelId: channels[0]!.id,
        audience: group.audience,
        recipient: recipient.destination,
        locale,
        status: "QUEUED",
        dedupeKey,
        recipientKind: recipient.recipientKind,
        originType: recipient.originType ?? null,
        originId: recipient.originId ?? null,
        userId: recipient.userId,
        trackedLinks: trackable,
      });
      if (!delivery) continue; // dedupe conflict — already enqueued

      if (tracked && trackingBase !== null) {
        // The pixel and every link carry THIS delivery's id, so a tracked body
        // is per RECIPIENT even though the render is per locale. Safe to write
        // back because `rendered` is built inside this loop — the next
        // recipient in this locale renders again from the same template.
        rendered.email = {
          ...tracked,
          html: applyTracking(tracked.html, delivery.id, trackable, trackingBase),
        };
      }

      // The inbox row links back to its delivery so support can follow one to
      // the other (T41.3a AC6), and its `kind` column is the event key — which
      // is the shape the case feature was already using. Neither can be known
      // before the delivery row exists, so they are stamped here rather than at
      // render time.
      const inbox = rendered.inbox;
      if (inbox && inbox.shape === "inbox") {
        inbox.data = {
          ...inbox.data,
          [INBOX_DELIVERY_KEY]: delivery.id,
          [INBOX_EVENT_KEY]: eventKey,
        };
      }

      // M51 T51.5a. The row above exists either way — a digest must not swallow
      // the events inside it (#346 AC8) — and what a window changes is only
      // whether a job is enqueued now. The recipient's own render happens at
      // CLOSE, from the variables kept on the item, because a template edited
      // during the window should reach the reader.
      if (recipient.digestWindowMinutes !== null && recipient.userId) {
        await accumulateIntoDigest({
          userId: recipient.userId,
          groupKey: definition.group,
          channelKind: group.kind,
          locale,
          windowMinutes: recipient.digestWindowMinutes,
          deliveryId: delivery.id,
          eventKey,
          payload: recipientContext,
        });
        continue;
      }

      const jobData: NotificationDeliveryJobData = {
        deliveryId: delivery.id,
        channelKind: group.kind,
        route: channels.map((c) => ({ channelId: c.id, channelType: c.type })),
        to: recipient.destination,
        locale,
        rendered,
        // A pattern's code is the CHANNEL's, so it cannot ride in `rendered`.
        ...(group.kind === "sms"
          ? {
              patterns: await patternsForRoute({
                eventKey,
                audience: group.audience,
                locales: [...new Set([locale, defaultLocale])],
                channels,
                to: recipient.destination,
                contextIn: (language) => contextForReader(recipientContext, language, format),
                template: { ...template, locale: template.locale ?? locale },
              }),
            }
          : {}),
      };
      try {
        await notificationDeliveryQueue.add("deliver", jobData, {
          jobId: deliveryJobIdFor(dedupeKey),
        });
      } catch (err) {
        // The row has no job, and nothing reads a row without one (#1336). It
        // is closed here, and the next recipient is still tried: the queue
        // refusing one job is not known to refuse the next.
        logger.error(
          { eventKey, deliveryId: delivery.id, err },
          "notify() could not enqueue a delivery",
        );
        await markDeliveryNotEnqueued(delivery.id);
        outcome.accepted -= 1;
        outcome.notEnqueued += 1;
      }
    }
  }
}

/**
 * The single front door every producer calls. Enqueue-only and fire-and-forget:
 * it resolves the event's enabled routes, renders once per route, and enqueues
 * one delivery job per recipient — but **never throws into its caller** and
 * never sends inline, so a slow/dead channel can't touch the request that
 * triggered it. A disabled or unknown event is a clean no-op.
 */
export async function notify(
  eventKey: string,
  context: RenderContext,
  given: NotifyOptions = {},
): Promise<NotifyOutcome> {
  const outcome = nothingDone();
  let options = given;
  if (options.collapseKey !== undefined && !COLLAPSE_KEY.test(options.collapseKey)) {
    logger.warn({ eventKey }, "notify(): a collapse key outside the pattern is dropped");
    options = { ...options, collapseKey: undefined };
  }
  try {
    const definition = getEventDefinition(eventKey);
    if (!definition) {
      logger.warn({ eventKey }, "notify() called for an unregistered event — ignored");
      return outcome;
    }
    // Its feature's switch, before anything is written (M72 T72.9). Logged:
    // a drop that looked like "nothing to send" could not be told from a bug.
    const feature = await eventFeatureOff(definition, context);
    if (feature) {
      logger.info({ eventKey, feature }, "notify() dropped: the feature it belongs to is off");
      return outcome;
    }
    const event = await findEventWithRoutes(eventKey);
    if (!event || !event.isEnabled) return outcome;
    // `siteName` is ambient: every template may use it and no caller has to
    // pass it (#121). A caller that supplies its own wins, so a message about a
    // specific storefront can name that one. The shell wears the instance's
    // brand (#1275), resolved once for every route below.
    const brand = await getEmailBrand();
    const withSiteName: RenderContext = { siteName: brand.name, ...context };
    const format = await readerFormat(options.organization);

    for (const group of groupRoutes(event.channels)) {
      if (options.onlyKinds && !options.onlyKinds.includes(group.kind)) continue;
      try {
        await dispatchRouteGroup(
          eventKey,
          group,
          definition,
          withSiteName,
          options,
          brand,
          format,
          outcome,
        );
      } catch (err) {
        // Isolate per route — a failure on one channel never blocks the others.
        outcome.failed += 1;
        logger.error(
          { eventKey, audience: group.audience, channelKind: group.kind, err },
          "notify() route dispatch failed",
        );
      }
    }
  } catch (err) {
    // The fail-safe boundary: nothing about delivery ever reaches the caller.
    outcome.failed += 1;
    logger.error({ eventKey, err }, "notify() failed");
  }
  return outcome;
}
