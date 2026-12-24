import type { Capability } from "../../authz/capabilities.js";

/**
 * What an event is ABOUT, from the recipient's side (M51 T51.1a, #344).
 *
 * The registry passed a hundred events and grows with every milestone, so the
 * admin screen is a flat list of a hundred rows and a per-event opt-out would be
 * a hundred switches. The group is the unit the preference surface (#341) and
 * the digest (#346) both address; the event stays the unit that SENDS.
 *
 * ## The vocabulary is closed, and that is the feature
 *
 * `NOTIFICATION_GROUPS` is `as const` and {@link NotificationGroupKey} is derived
 * from it, so adding a group is a deliberate edit the compiler sees rather than a
 * free string somebody types into a definition. A vocabulary anybody can extend
 * at a call site is not a vocabulary — it is the flat list again, with longer
 * names.
 *
 * ## Why the classification lives HERE and not on the event
 *
 * `mandatory` and `marketing` are declared per GROUP because the alternative was
 * tried and rejected (#344 AC4, D51.1): a flag each event sets for itself moves
 * the boundary a milestone at a time, and nobody ever sees the whole list. Here
 * the whole list is one screen of code with a reason beside each member.
 *
 * ## One list, not two
 *
 * `silenceable.ts` used to hold a prefix map answering the same question. It now
 * projects this file instead. `preferences/registry.ts` already refuses two
 * preferences silencing one event, on the grounds that two switches for one
 * notification disagree the first time either is used; two LISTS of what may
 * never be switched off is the same fault one level up.
 *
 * ## Reading the owner's mandate onto groups
 *
 * The owner's mandate (D51.1) names seven things: suspicious sign-in, password
 * change, email change, second factor enabled or disabled, payment receipt,
 * payment failure, refund. Those are not seven event keys — several have no
 * event today, and `password change` has none at all — they are two CATEGORIES
 * described by example: the account's own security, and money. The owner
 * confirmed a third (D51.10): a message that IS the thing the person is owed,
 * rather than news about it.
 *
 * So the mandate reads onto exactly three mandatory groups, and a future event
 * lands in the right one by being about the right thing. Anything else is
 * suppressible — **order lifecycle included**, which the owner considered and
 * confirmed.
 */

/** How often a group's messages may be coalesced, when the recipient allows it. */
export interface DigestWindow {
  /**
   * The default window, in minutes. A recipient's own cadence (#341) overrides
   * it, and is read when the window OPENS rather than when it closes — a person
   * who asks for a daily digest wants a day's window, not the group's hour with
   * a daily label on it.
   */
  windowMinutes: number;
}

interface GroupCommon {
  /**
   * Does this group need marketing consent to send?
   *
   * It must agree with its members' `transactional: false`, and a disagreement
   * fails `groups.test.ts` naming the event — the flag is a second statement of
   * a fact `consent.ts` already reads at send time, and the test is what keeps
   * the two from drifting.
   *
   * A marketing group defaults to OFF in the preference surface and must be
   * switched on explicitly (D51.2). Opt-in, never opt-out.
   */
  marketing: boolean;
  /** `false` when every message goes out on its own. */
  digestible: false | DigestWindow;
  labelKey: string;
  descriptionKey: string;
  /**
   * Shown on a person's preference page only to someone who holds this
   * capability in an active membership, and refused, as an unknown group is,
   * to anyone else (#182 C10). For a group whose events reach only people
   * doing one kind of work: a switch that silences nothing a person receives
   * reads back as though it did something.
   *
   * It changes who SEES the switch, never who is SENT the message: the send
   * reads the stored answer whatever this says.
   */
  shownWithCapability?: Capability;
}

/**
 * May a recipient never switch this group off?
 *
 * A union rather than a boolean, so the compiler requires the REASON alongside
 * the flag. `silenceable.ts` quotes that reason when it refuses a preference, and
 * a refusal that cannot say why is a refusal somebody works around.
 *
 * This is the ONLY declaration of mandatory-ness in the system. `silenceable.ts`
 * projects it rather than keeping a second list, because two lists answering one
 * question disagree the first time either is used — which is the rule
 * `preferences/registry.ts` already enforces one level down, for two preferences
 * silencing one event.
 */
type NotificationGroupDefinition = GroupCommon &
  (
    | {
        mandatory: true;
        /**
         * Why, in the words a refusal quotes. Written for the person who has
         * just been told they may not switch something off, so it says what the
         * message is for rather than which issue decided it.
         */
        mandatoryReason: string;
      }
    | { mandatory: false; mandatoryReason?: never }
  );

/**
 * The closed set. Each entry's doc comment says what belongs in it — which is
 * what a later milestone reads before deciding where its event goes.
 */
export const NOTIFICATION_GROUPS = {
  // -------------------------------------------------------------------------
  // Mandatory — D51.1's two categories, and D51.10's third.
  // -------------------------------------------------------------------------

  /**
   * The account's own security: getting in, and being told when the way in
   * changed. D51.1's first category — "suspicious sign-in, password change,
   * email change, second factor enabled or disabled" — plus the codes and links
   * that ARE the sign-in rather than news about it.
   *
   * Mandatory because somebody who can silence these is somebody an attacker
   * silences first. There is no password-change event today; when one is added
   * it belongs here and inherits the protection without anybody remembering to
   * grant it, which is the whole point of classifying by group.
   */
  account_security: {
    mandatory: true,
    mandatoryReason:
      "security notices — a sign-in code, a new device, a second factor changed, an address " +
      "being moved. Somebody who can silence these is somebody an attacker silences first.",
    marketing: false,
    digestible: false,
    labelKey: "notification.group.account_security",
    descriptionKey: "notification.group.account_security_hint",
  },

  /**
   * Money moving, or failing to. D51.1's second category — "payment receipt,
   * payment failure, refund" — read as the ledger events rather than as the
   * purchase confirmation, which the owner explicitly declined to protect.
   *
   * An unexplained debit is the first sign of a compromised account, and a
   * failed charge that nobody was told about is a membership that lapses for a
   * reason its holder never learned.
   */
  money: {
    mandatory: true,
    mandatoryReason:
      "money moving, or failing to. An unexplained debit is the first sign of a compromised " +
      "account, and a failed charge nobody was told about is a membership that lapses for a " +
      "reason its holder never learned.",
    marketing: false,
    digestible: false,
    labelKey: "notification.group.money",
    descriptionKey: "notification.group.money_hint",
  },

  /**
   * The message IS the thing the person is owed, not news about it (D51.10).
   *
   * ## The test for membership, and it is not importance
   *
   * **Suppressing one of these does not degrade a feature, it stops one.** A
   * person who mutes order updates still gets their order; a person who mutes
   * `content.gated_download` never receives what they bought. Apply that test
   * before adding a fourth member, and apply it strictly — the bar is
   * deliberately high, because keeping something mandatory is the safe error and
   * making it suppressible is not.
   *
   * By that test the group has exactly three members, and several plausible
   * candidates fail it: `privacy.erasure_deferred` (the erasure happens either
   * way; the person is merely not told what was kept) and `order.withdrawal`
   * (the withdrawal is processed either way) both degrade rather than stop, and
   * are suppressible.
   *
   * ## What this group does NOT swallow
   *
   * `organization.invitation_sent` and not the rest of `organization.`;
   * `newsletter.confirm` and not the newsletter's own sends. The prefix map this
   * replaces could express neither, which is part of why it had to go.
   */
  essential_delivery: {
    mandatory: true,
    mandatoryReason:
      "the message carries the thing itself rather than news about it — a download that was paid " +
      "for, an invitation without which nothing can be accepted, a consent record, the answer to " +
      "a legal request. Switching it off would not quieten a feature, it would stop one.",
    marketing: false,
    digestible: false,
    labelKey: "notification.group.essential_delivery",
    descriptionKey: "notification.group.essential_delivery_hint",
  },

  // -------------------------------------------------------------------------
  // Suppressible, addressed to a person.
  // -------------------------------------------------------------------------

  /**
   * Where the parcel is. Confirmation, dispatch, courier hand-off, delivery,
   * cancellation — the progress of a purchase that was already made.
   *
   * Suppressible on the owner's explicit call: they considered adding order
   * confirmation, shipment and delivery to the mandatory set and declined, on
   * the grounds that a customer who does not want those messages should be able
   * to stop them. The receipt is still the receipt; it is simply not compulsory.
   *
   * Digestible, because several state changes in a morning is the case #346
   * exists for.
   */
  order_lifecycle: {
    mandatory: false,
    marketing: false,
    digestible: { windowMinutes: 60 },
    labelKey: "notification.group.order_lifecycle",
    descriptionKey: "notification.group.order_lifecycle_hint",
  },

  /** How a case is going: submitted, moved, a document reviewed. */
  case_progress: {
    mandatory: false,
    marketing: false,
    digestible: { windowMinutes: 240 },
    labelKey: "notification.group.case_progress",
    descriptionKey: "notification.group.case_progress_hint",
  },

  /**
   * A return or complaint moving through its states. The OUTCOME — what was
   * actually refunded — is `money` and is not here: those are two different
   * questions and only one of them is compulsory.
   */
  claim_progress: {
    mandatory: false,
    marketing: false,
    digestible: { windowMinutes: 240 },
    labelKey: "notification.group.claim_progress",
    descriptionKey: "notification.group.claim_progress_hint",
  },

  /**
   * Something happened to a thing you posted: a reply, an approval, a rejection.
   * Somebody who leaves a lot of reviews gets a lot of these, which is why it is
   * both suppressible and digestible.
   */
  community: {
    mandatory: false,
    marketing: false,
    digestible: { windowMinutes: 60 },
    labelKey: "notification.group.community",
    descriptionKey: "notification.group.community_hint",
  },

  /**
   * A membership starting, renewing, lapsing or ending. The CHARGES that pay for
   * it are `money`; this is the arrangement itself.
   */
  membership_lifecycle: {
    mandatory: false,
    marketing: false,
    digestible: false,
    labelKey: "notification.group.membership_lifecycle",
    descriptionKey: "notification.group.membership_lifecycle_hint",
  },

  /**
   * "Your membership expires soon", "you are running low on your allowance".
   *
   * NOT marketing, though both members were declared `transactional: false` when
   * this group was written (#671, fixed in the same milestone). Both messages
   * concern a contract the recipient holds and money they are about to be
   * charged or lose, which is the textbook transactional case.
   *
   * Separate from `membership_lifecycle` even so, because they are a different
   * request: "tell me what happened to my membership" and "nudge me before it
   * happens" are two things a person may reasonably want one of.
   */
  membership_reminders: {
    mandatory: false,
    marketing: false,
    digestible: false,
    labelKey: "notification.group.membership_reminders",
    descriptionKey: "notification.group.membership_reminders_hint",
  },

  /**
   * What somebody else decided about your place in an organisation: a role
   * changed, a membership suspended or removed, an invitation you sent being
   * accepted. The invitation ITSELF is `essential_delivery` — being invited and
   * being told about the invitation are not the same message.
   */
  organization_membership: {
    mandatory: false,
    marketing: false,
    digestible: false,
    labelKey: "notification.group.organization_membership",
    descriptionKey: "notification.group.organization_membership_hint",
  },

  /**
   * A form you sent: the acknowledgement that it arrived, and an operator's
   * reply to it.
   */
  enquiries: {
    mandatory: false,
    marketing: false,
    digestible: false,
    labelKey: "notification.group.enquiries",
    descriptionKey: "notification.group.enquiries_hint",
  },

  /**
   * Something you were waiting for is available again, or a hold you have is
   * about to lapse. Useful, and nobody is owed it.
   */
  stock_and_holds: {
    mandatory: false,
    marketing: false,
    digestible: { windowMinutes: 60 },
    labelKey: "notification.group.stock_and_holds",
    descriptionKey: "notification.group.stock_and_holds_hint",
  },

  /**
   * Something on a list you keep has moved: a favourite got cheaper, or came
   * back (M55 T55.5, D-6).
   *
   * Its OWN group rather than a third member of `stock_and_holds`, and the
   * reason is consent rather than taxonomy: folding price drops in would
   * retroactively change what somebody who opted into "tell me when it is back"
   * had agreed to receive. The two lists are different promises.
   *
   * `marketing: false`, and the default that follows from it is the whole
   * feature. A new group has NO stored preference for any existing user, so
   * `defaultEnabledFor` decides whether anybody ever gets one of these — and
   * #671 is what happens when that goes the other way: membership reminders
   * shipped consent-gated, the members who needed them never got one, and it
   * looked like a working feature for months.
   *
   * Digestible on the hour, like `stock_and_holds`. One repricing can move a
   * hundred favourites at once, and a hundred separate emails is how somebody
   * decides to switch a useful list off.
   */
  watchlist: {
    mandatory: false,
    marketing: false,
    digestible: { windowMinutes: 60 },
    labelKey: "notification.group.watchlist",
    descriptionKey: "notification.group.watchlist_hint",
  },

  /**
   * The account's courtesies and its records: a welcome, a step somebody
   * confirmed on a record you are the subject of. Neither is security and
   * neither is owed, which is what separates this from `account_security`.
   */
  account_updates: {
    mandatory: false,
    marketing: false,
    digestible: false,
    labelKey: "notification.group.account_updates",
    descriptionKey: "notification.group.account_updates_hint",
  },

  /**
   * Messages sent to bring somebody back: an abandoned cart, a customer who has
   * not returned. Marketing by construction, gated on consent at send time, and
   * OFF until somebody switches it on (D51.2).
   */
  marketing: {
    mandatory: false,
    marketing: true,
    digestible: false,
    labelKey: "notification.group.marketing",
    descriptionKey: "notification.group.marketing_hint",
  },

  // -------------------------------------------------------------------------
  // Operator audiences. Grouped for the admin screen (#344 AC3) and NOT part of
  // the preference surface at all: an ops event goes to a recipient list an
  // ORGANISATION names (#153), not to a person who may leave it, so a personal
  // opt-out has no business editing one. `silenceable.ts` keeps that rule
  // independently of `mandatory`, because the two say different things — these
  // groups are `mandatory: false` and still unsilenceable, which is correct.
  // -------------------------------------------------------------------------

  /** Sign-ins, lock-outs, blocked addresses, privileged changes to the instance. */
  ops_security: {
    mandatory: false,
    marketing: false,
    digestible: false,
    labelKey: "notification.group.ops_security",
    descriptionKey: "notification.group.ops_security_hint",
  },

  /** Money and stock as the back office sees them: orders, rates, drift, low stock. */
  ops_commerce: {
    mandatory: false,
    marketing: false,
    digestible: false,
    labelKey: "notification.group.ops_commerce",
    descriptionKey: "notification.group.ops_commerce_hint",
  },

  /** The instance's own machinery: channels, spend, schedules, translation, media. */
  ops_platform: {
    mandatory: false,
    marketing: false,
    digestible: false,
    labelKey: "notification.group.ops_platform",
    descriptionKey: "notification.group.ops_platform_hint",
  },

  /**
   * A COLLEAGUE addressed this operator directly — a mention in an internal
   * remark (M51 T51.7a, #228).
   *
   * Its own group rather than a fifth member of `ops_inbox`, whose test is
   * "somebody outside sent something in". A mention comes from inside, it names
   * one person rather than an inbox, and what it carries is a reference to a
   * record the recipient has already been checked as able to read. Filing it
   * with the leads would have meant a rule about outside contact quietly
   * covering internal conversation.
   */
  ops_collaboration: {
    mandatory: false,
    marketing: false,
    digestible: false,
    labelKey: "notification.group.ops_collaboration",
    descriptionKey: "notification.group.ops_collaboration_hint",
  },

  /** Somebody outside sent something in and it needs a person: leads, cases, reports. */
  ops_inbox: {
    mandatory: false,
    marketing: false,
    digestible: false,
    labelKey: "notification.group.ops_inbox",
    descriptionKey: "notification.group.ops_inbox_hint",
  },

  /**
   * The support desk's work, told to the operator who does it, by account (D-011
   * §7.2, #182 C10): a conversation assigned to them, a requester answering one
   * of theirs.
   *
   * Its own group, not `ops_inbox` or `ops_collaboration`, because these events
   * are addressed to a PERSON by account id and that person may switch them off.
   * Every member of an `ops_*` group goes to a recipient list an organisation
   * names, which is why the preference surface hides those groups; one
   * user-audience event among them would have un-hidden that group. This is the
   * design's named fallback for that case.
   *
   * Only an operator sees it on the preference page: someone who holds
   * `helpdesk:work` in an active membership. Anyone else would see a switch
   * that silences nothing they receive.
   */
  support_desk: {
    mandatory: false,
    marketing: false,
    digestible: false,
    labelKey: "notification.group.support_desk",
    descriptionKey: "notification.group.support_desk_hint",
    shownWithCapability: "helpdesk:work",
  },
} as const satisfies Record<string, NotificationGroupDefinition>;

export type NotificationGroupKey = keyof typeof NOTIFICATION_GROUPS;

/** Every group key, in declaration order — the order the surfaces render in. */
export const NOTIFICATION_GROUP_KEYS = Object.keys(NOTIFICATION_GROUPS) as NotificationGroupKey[];

export function isNotificationGroupKey(value: string): value is NotificationGroupKey {
  return Object.prototype.hasOwnProperty.call(NOTIFICATION_GROUPS, value);
}

export function notificationGroup(key: NotificationGroupKey): NotificationGroupDefinition {
  return NOTIFICATION_GROUPS[key];
}

/**
 * The mandatory set, derived rather than listed a second time.
 *
 * `silenceable.ts` reads this. So does the preference write path, which refuses
 * an attempt to switch one off rather than accepting it and ignoring it — the
 * distinction #341 AC3 asks for.
 */
export const MANDATORY_GROUPS: readonly NotificationGroupKey[] = NOTIFICATION_GROUP_KEYS.filter(
  (key) => NOTIFICATION_GROUPS[key].mandatory,
);
