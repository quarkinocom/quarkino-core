import type { NotificationPreference } from "../../generated/prisma/client.js";
import {
  listPreferencesForUser,
  savePreferences,
  type PreferenceWrite,
} from "../../repositories/notifications/notification-preference.repository.js";
import { CHANNEL_KINDS, type ChannelKind } from "../notifications/channels/kinds.js";
import {
  NOTIFICATION_GROUPS,
  NOTIFICATION_GROUP_KEYS,
  isNotificationGroupKey,
  notificationGroup,
  type NotificationGroupKey,
} from "../notifications/events/groups.js";
import { digestWindowMinutesFor } from "../notifications/digest/plan.js";
import { allNotificationEvents, getEventDefinition } from "../notifications/events/registry.js";
import { UnauthorizedError, ValidationError, type FieldWords } from "../../utils/app-error.js";
import { findUserById, setUserTrackingOptOut } from "../../repositories/user/user.repository.js";
import {
  hasMarketingConsent,
  recordedConsentFor,
  requestMarketingConsent,
} from "../notifications/consent.js";
import { eventSilencedFor } from "./preferences.service.js";
import { parseScopedCapability, resolveScopedCapabilities } from "../authz/capability-resolver.js";
import {
  pickActingOrganization,
  scopedCapabilitiesForContext,
} from "../organization/acting-organization.js";
import { resolveMemberships } from "../organization/membership.service.js";
import { silencingPreference } from "./preferences/registry.js";

/**
 * What a recipient has decided reaches them, per group and per channel
 * (M51 T51.2a–T51.2c, #341).
 *
 * ## Two stores, one resolver, and why that is not two answers
 *
 * M34 put a handful of global booleans in `User.preferences`, a JSON bag
 * projected through `preferences/registry.ts`. M51 adds a table for the
 * group × channel matrix. Keeping both was deliberate (D51.7): migrating the
 * bag would rewrite choices people actually made, and a person who set
 * `notifications.order_updates = false` before this milestone must keep that
 * answer.
 *
 * They would be two answers to one question if two call sites read them
 * separately. They are not, because {@link deliveryDecisionFor} is the only
 * reader and it consults them in a fixed order with the mandatory check in
 * front of both.
 */

/** How often a group's messages may arrive on a channel. */
export const CADENCES = ["realtime", "hourly", "daily"] as const;
export type Cadence = (typeof CADENCES)[number];

export function isCadence(value: unknown): value is Cadence {
  return typeof value === "string" && (CADENCES as readonly string[]).includes(value);
}

/** One switch as the person sees it. */
export interface ChannelPreferenceDTO {
  channelKind: ChannelKind;
  enabled: boolean;
  /**
   * What this person chose, or **null** because they have chosen nothing and
   * the instance's own batching applies (M51 D51.10).
   *
   * Null rather than `"realtime"`, which is what this DTO reported until T51.5a
   * gave the value a behaviour: a digestible group with no stored answer is
   * batched over the window the group declares, so reporting `realtime` would
   * have been the screen contradicting the send path. `windowMinutes` says what
   * null resolves to.
   */
  cadence: Cadence | null;
  /**
   * How long a message actually waits on this channel, resolved from both
   * answers — null means it is sent immediately.
   */
  windowMinutes: number | null;
  /** True when nothing is stored and this is the declared default. */
  isDefault: boolean;
}

/** One group's row on the preference screen. */
/** Why a mandatory group may not be switched off, for the person who may not: a catalogue key. */
const reasonKeyOf = (key: NotificationGroupKey): string => `notification.group.${key}_reason`;

export interface GroupPreferenceDTO {
  key: NotificationGroupKey;
  label: string;
  description: string;
  /** They may not switch this off, and the API refuses an attempt (#341 AC3). */
  mandatory: boolean;
  /**
   * Why, when it is mandatory, in plain words and in the reader's language.
   *
   * On the group rather than only in the refusal, so a client can show it BESIDE
   * the disabled switch. Somebody who learns why a switch is fixed does not try
   * to move it; somebody who only learns after trying writes to support.
   */
  mandatoryReason: string | null;
  /** Off until switched on, because `consent.ts` classifies it as marketing. */
  marketing: boolean;
  /**
   * Where the person's consent to this group stands, for a marketing group:
   * `granted`, `pending` (they asked and have not confirmed yet) or `none`. The
   * switch below is their decision; this is what the send path will honour
   * (F-240). Null for a group that needs no consent.
   */
  consent: "granted" | "pending" | "none" | null;
  digestWindowMinutes: number | null;
  channels: ChannelPreferenceDTO[];
}

/**
 * What a group reads as for somebody who has decided nothing (#341 AC4, AC6).
 *
 * Marketing is OFF and everything else is ON. That asymmetry is the whole of
 * D51.2: opt-in for anything `consent.ts` classifies as marketing, opt-out for
 * the rest. Note that it is computed rather than stored, so an instance
 * changing a default later changes it for every account that never answered —
 * which is why the write path stores only what somebody actually decided.
 */
export function defaultEnabledFor(key: NotificationGroupKey): boolean {
  return !NOTIFICATION_GROUPS[key].marketing;
}

/**
 * What a marketing group reads as for somebody who never touched the switch.
 *
 * A `NewsletterSubscriber` row IS the explicit opt-in D51.2 demands — it is the
 * one this instance already collects, with a double opt-in behind it. So the
 * screen shows a subscriber's marketing switch ON, and somebody who never
 * subscribed sees it OFF, which is what each of them actually chose.
 *
 * Reading the consent record here rather than defaulting to `false` outright is
 * the difference between "marketing needs an opt-in" and "marketing needs TWO
 * opt-ins" — and the second would silently mute every subscriber this milestone
 * inherited. See D51.2's refinement in the milestone doc.
 */
async function marketingDefaultFor(userId: string): Promise<boolean> {
  const user = await findUserById(userId);
  // Marketing consent is recorded against an address. An account with no
  // email (M80 T80.16) has given none.
  return user?.email ? await hasMarketingConsent(user.email) : false;
}

/**
 * Where this person's consent to marketing stands (F-240), as the consent
 * record holds it: granted, asked for and not yet confirmed, or nothing.
 */
async function marketingConsentOf(userId: string): Promise<"granted" | "pending" | "none"> {
  const user = await findUserById(userId);
  if (!user?.email) return "none";
  if (await hasMarketingConsent(user.email)) return "granted";
  const recorded = await recordedConsentFor([{ userId, email: user.email.toLowerCase() }]);
  return recorded.get(userId)?.status === "PENDING" ? "pending" : "none";
}

/**
 * Which channel kinds a group's events can actually reach.
 *
 * Derived from the events rather than offered as all four, so the screen never
 * shows a switch that does nothing: a group whose events only route to email
 * gets one row, not four. A switch that stores a value nothing reads is the
 * settings-table failure one level down — it reads back as though it took
 * effect.
 */
export function channelKindsForGroup(key: NotificationGroupKey): ChannelKind[] {
  const reachable = new Set<ChannelKind>();
  for (const event of notificationEventsOfGroup(key)) {
    for (const kind of event.channels) reachable.add(kind);
  }
  return CHANNEL_KINDS.filter((kind) => reachable.has(kind));
}

function notificationEventsOfGroup(key: NotificationGroupKey) {
  return allNotificationEvents().filter((event) => event.group === key);
}

/**
 * What null means, in minutes.
 *
 * Delegated to the send path's own resolver rather than reimplemented, because
 * a settings screen that computes a window a second way is a screen that will
 * eventually disagree with the message that arrives.
 */
function effectiveWindowMinutes(
  key: NotificationGroupKey,
  channelKind: ChannelKind,
  row: NotificationPreference | undefined,
): number | null {
  const event = notificationEventsOfGroup(key).find((candidate) =>
    candidate.channels.includes(channelKind),
  );
  if (!event) return null;
  return digestWindowMinutesFor(event.key, channelKind, row ? [row] : []);
}

function storedMap(rows: readonly NotificationPreference[]): Map<string, NotificationPreference> {
  return new Map(rows.map((row) => [`${row.groupKey}:${row.channelKind}`, row]));
}

/**
 * Does the older preference bag silence an event of this group on this kind?
 * Asked of the send's own resolver, so the page and the message cannot differ.
 */
function silencedByBag(key: NotificationGroupKey, channelKind: ChannelKind, bag: unknown): boolean {
  const events = notificationEventsOfGroup(key).filter((event) =>
    event.channels.includes(channelKind),
  );
  // One silenced event is enough to read as off: the row is one switch for the
  // group, and "on" for something the person muted is the harm (F-556). Switching
  // it on writes a row, which the send reads before the bag.
  return events.some(
    (event) => !deliveryDecisionFor(event.key, channelKind, { rows: [], bag }).deliver,
  );
}

/** The self-describing form: every group, its channels, and this person's answers. */
export async function describeNotificationPreferences(
  userId: string,
  translate: (key: string) => string,
): Promise<GroupPreferenceDTO[]> {
  const stored = storedMap(await listPreferencesForUser(userId));
  const marketingDefault = await marketingDefaultFor(userId);
  const consent = marketingDefault ? "granted" : await marketingConsentOf(userId);
  // The older preference bag, which the send reads third (F-556): with no row of
  // the new matrix, a switch the bag says is off must read as off here too.
  const bag = (await findUserById(userId))?.preferences;
  const shown = await groupsShownTo(userId);
  return NOTIFICATION_GROUP_KEYS.filter(
    // An operator group is not a personal preference: the ops audience is a
    // recipient list an organisation names (#153), so it never appears here.
    (key) => channelKindsForGroup(key).length > 0 && !isOperatorOnly(key) && shown(key),
  ).map((key) => {
    const group = NOTIFICATION_GROUPS[key];
    return {
      key,
      label: translate(group.labelKey),
      description: translate(group.descriptionKey),
      mandatory: group.mandatory,
      mandatoryReason: group.mandatory ? translate(reasonKeyOf(key)) : null,
      marketing: group.marketing,
      consent: group.marketing ? consent : null,
      digestWindowMinutes: group.digestible === false ? null : group.digestible.windowMinutes,
      channels: channelKindsForGroup(key).map((channelKind) => {
        const row = stored.get(`${key}:${channelKind}`);
        return {
          channelKind,
          enabled: group.mandatory
            ? true
            : (row?.enabled ??
              ((group.marketing ? marketingDefault : defaultEnabledFor(key)) &&
                !silencedByBag(key, channelKind, bag))),
          cadence: isCadence(row?.cadence) ? row.cadence : null,
          windowMinutes: effectiveWindowMinutes(key, channelKind, row),
          isDefault: !row,
        };
      }),
    };
  });
}

/**
 * Is every event in this group addressed to an operator inbox?
 *
 * Those groups exist for the admin screen's sake (#344 AC3) and have no place
 * on a person's own settings page — `silenceable.ts` refuses to let a personal
 * preference touch them anyway, so offering the switch would be offering one
 * that cannot work.
 */
function isOperatorOnly(key: NotificationGroupKey): boolean {
  const events = notificationEventsOfGroup(key);
  return events.length > 0 && events.every((event) => event.audience.admin);
}

/**
 * Which groups this person's page shows, of those declaring
 * `shownWithCapability` (#182 C10): a group is shown to someone who holds that
 * capability in one of their active memberships, read as a request of theirs
 * acting there would read it. Every other group is shown as before.
 *
 * The memberships are read only when some group declares a capability.
 */
async function groupsShownTo(userId: string): Promise<(key: NotificationGroupKey) => boolean> {
  const gated = NOTIFICATION_GROUP_KEYS.filter(
    (key) => notificationGroup(key).shownWithCapability !== undefined,
  );
  if (gated.length === 0) return () => true;
  const held = await capabilitiesHeldInAMembership(userId);
  return (key) => {
    const needed = notificationGroup(key).shownWithCapability;
    return needed === undefined || held.has(needed);
  };
}

async function capabilitiesHeldInAMembership(userId: string): Promise<Set<string>> {
  const [globalScoped, memberships] = await Promise.all([
    resolveScopedCapabilities(userId),
    resolveMemberships(userId),
  ]);
  const held = new Set<string>();
  for (const membership of memberships) {
    if (membership.effective !== "ACTIVE") continue;
    const acting = pickActingOrganization(membership.organizationKey, memberships);
    for (const raw of await scopedCapabilitiesForContext(globalScoped, acting)) {
      held.add(parseScopedCapability(raw).capability);
    }
  }
  return held;
}

export interface PreferencePatch {
  groupKey: string;
  channelKind: string;
  enabled?: boolean;
  cadence?: string;
}

/**
 * Apply a set of decisions, refusing the whole request if any part is wrong.
 *
 * Every refusal NAMES the offending group and channel, in the shape
 * `updatePreferences` already uses — a 422 saying "invalid" leaves a client
 * guessing which of eighteen switches it got wrong.
 */
export async function updateNotificationPreferences(
  userId: string,
  patches: readonly PreferencePatch[],
  translate: (key: string) => string,
  baseUrl?: string,
  /** Saved in the same transaction, after the list has been checked (F-554). */
  tracking?: { enabled: boolean },
): Promise<GroupPreferenceDTO[]> {
  const account = await findUserById(userId);
  if (!account) throw new UnauthorizedError({ messageKey: "auth.user_gone" });

  // 🔒 A patch MERGES over what is stored (F-062). One that sets only a cadence
  // must not change what the switch SAYS: the value written when `enabled` is
  // absent is the stored row's, and only where there is none the default the
  // screen showed — the consent record for marketing, the declared default
  // otherwise. It used to be the default always, so a muted group whose rhythm
  // was changed came back on. The same holds the other way: a patch that sets
  // only `enabled` keeps the stored cadence.
  const stored = storedMap(await listPreferencesForUser(userId));
  const marketingDefault = await marketingDefaultFor(userId);
  const shown = await groupsShownTo(userId);
  const fields: Record<string, string> = {};
  const fieldWords: Record<string, FieldWords[string]> = {};
  const writes: PreferenceWrite[] = [];

  patches.forEach((patch, index) => {
    const at = `preferences.${index}`;
    // A group this person's page does not show is, to them, a group that does
    // not exist: the same refusal, so the answer tells nothing more.
    if (!isNotificationGroupKey(patch.groupKey) || !shown(patch.groupKey)) {
      fields[`${at}.groupKey`] = "notification.preference_unknown_group";
      return;
    }
    const group = NOTIFICATION_GROUPS[patch.groupKey];
    if (!channelKindsForGroup(patch.groupKey).includes(patch.channelKind as ChannelKind)) {
      fields[`${at}.channelKind`] = "notification.preference_unknown_channel";
      return;
    }
    // 🔒 The refusal #341 AC3 asks for. Accepting it and ignoring it would leave
    // somebody believing they had switched off a security alert.
    if (group.mandatory && patch.enabled === false) {
      fields[`${at}.enabled`] = "notification.preference_mandatory";
      fieldWords[`${at}.enabled`] = { terms: { reason: reasonKeyOf(patch.groupKey) } };
      return;
    }
    if (patch.cadence !== undefined && !isCadence(patch.cadence)) {
      fields[`${at}.cadence`] = "notification.preference_unknown_cadence";
      return;
    }
    // A group that is never digested cannot be given a digest cadence: a switch
    // that stores a value nothing reads is the settings-table failure one level
    // down, and it would read back as though it had taken effect.
    if (patch.cadence && patch.cadence !== "realtime" && group.digestible === false) {
      fields[`${at}.cadence`] = "notification.preference_not_digestible";
      return;
    }
    const row = stored.get(`${patch.groupKey}:${patch.channelKind}`);
    writes.push({
      groupKey: patch.groupKey,
      channelKind: patch.channelKind,
      enabled:
        patch.enabled ??
        row?.enabled ??
        (group.marketing ? marketingDefault : defaultEnabledFor(patch.groupKey)),
      cadence: isCadence(patch.cadence)
        ? patch.cadence
        : isCadence(row?.cadence)
          ? row.cadence
          : "realtime",
    });
  });

  if (Object.keys(fields).length > 0) {
    throw new ValidationError(fields, {
      messageKey: "notification.preference_invalid",
      fieldWords,
    });
  }

  // 🔒 Switching marketing on is the person asking to be written to, and the
  // send path writes to nobody without a consent (F-240). Where they never
  // gave one, the switch starts the record's own way of asking (the
  // newsletter's double opt-in, the same mail subscribing sends) and the
  // answer says it is pending; nothing goes out as marketing before they
  // confirm. Only a switch that was not already on asks, so saving the same
  // screen again does not mail them again.
  const switchedOn = writes.some(
    (write) =>
      NOTIFICATION_GROUPS[write.groupKey as NotificationGroupKey].marketing &&
      write.enabled &&
      stored.get(`${write.groupKey}:${write.channelKind}`)?.enabled !== true,
  );
  await savePreferences(userId, writes, tracking === undefined ? undefined : !tracking.enabled);
  if (switchedOn && baseUrl && account.email && !marketingDefault) {
    await requestMarketingConsent({ userId, email: account.email.toLowerCase() }, baseUrl);
  }
  return describeNotificationPreferences(userId, translate);
}

/**
 * Whether this person's messages carry a pixel and rewritten links.
 *
 * Stored as `trackingOptOut` and read back as `enabled`, which is the same
 * fact the way round a person thinks about it: nobody sets "opt out" to false.
 */
export async function describeTrackingPreference(userId: string): Promise<{ enabled: boolean }> {
  const user = await findUserById(userId);
  return { enabled: user?.trackingOptOut !== true };
}

export async function setTrackingPreference(userId: string, enabled: boolean): Promise<void> {
  await setUserTrackingOptOut(userId, !enabled);
}

/** Why a message was not sent, in the words the delivery row records. */
export interface DeliveryDecision {
  deliver: boolean;
  reason?: string;
}

const DELIVER: DeliveryDecision = { deliver: true };

/**
 * May this event reach this recipient, on this channel kind? (#341 AC2, AC5)
 *
 * The ONE reader of both stores. A second call site would be the second answer
 * this design exists to prevent, so `notify()` calls this and nothing else.
 *
 * The order is fixed and each step earns its place:
 *
 * 1. **Mandatory first**, before anything stored is consulted. A row written
 *    when a group was suppressible cannot suppress it after the group became
 *    mandatory, and a row written by a bug cannot either.
 * 2. **The explicit group × channel row**, because it is the most specific
 *    thing the person said and the most recent.
 * 3. **The M34 bag**, so a choice made before this milestone still holds.
 * 4. **The group's declared default** — off for marketing, on for the rest.
 */
export function deliveryDecisionFor(
  eventKey: string,
  channelKind: string,
  stored: {
    rows: readonly NotificationPreference[];
    /** The M34 JSON bag, straight off the user row. */
    bag: unknown;
  },
): DeliveryDecision {
  const definition = getEventDefinition(eventKey);
  if (!definition) return DELIVER;

  const groupKey = definition.group;
  const group = NOTIFICATION_GROUPS[groupKey];
  if (group.mandatory) return DELIVER;

  const row = stored.rows.find(
    (candidate) => candidate.groupKey === groupKey && candidate.channelKind === channelKind,
  );
  if (row) {
    return row.enabled
      ? DELIVER
      : { deliver: false, reason: `recipient switched off ${groupKey} on ${channelKind}` };
  }

  if (eventSilencedFor(eventKey, stored.bag, channelKind)) {
    return { deliver: false, reason: `recipient opted out (${silencingPreference(eventKey)})` };
  }

  // 4. The group's declared default. For MARKETING that is deliberately not a
  // refusal: the opt-in D51.2 demands is the consent record, and `notify()`
  // checks it two lines after this returns. Suppressing here as well would mean
  // a person who subscribed to the newsletter had to opt in a second time
  // before the newsletter reached them — which is not a stricter reading of the
  // owner's ruling, it is a broken newsletter. Everything non-marketing
  // defaults ON, so there is nothing left for this branch to refuse.
  return DELIVER;
}
