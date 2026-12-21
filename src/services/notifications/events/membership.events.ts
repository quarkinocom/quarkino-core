import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/**
 * Membership-domain events (M48 T48.3c, T48.4b, T48.4c). Pure data.
 *
 * The breakdown's notification sweep, and its two explicit NON-events are as
 * much a part of the design as the ones here:
 *
 *  - an individual quota consumption, an entitlement check and a cache
 *    invalidation are not things anybody is told about;
 *  - a SUCCESSFUL recurring charge sends nothing beyond the invoice it already
 *    produces. A member who chose automatic renewal did so to stop hearing
 *    about it, and a monthly "we took your money" email is how they remember to
 *    cancel.
 *
 * Every one of these fires ONCE per occurrence through M41's reminder
 * mechanism, which carries the dedupe guarantee — not through a second
 * scheduler of this milestone's own.
 */
export const membershipEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: "membership.granted",
    label: "A membership was given to you",
    description:
      "An operator granted this customer a membership without payment (M48 T48.1d). Sent with " +
      "the REASON: somebody receiving access they did not buy should be told why, and the " +
      "alternative is a customer discovering a benefit they cannot account for.",
    audience: { user: true },
    group: "membership_lifecycle",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "planName", "reason", "endsAt"],
    defaults: {
      subject: "You have been given {{planName}}",
      body:
        "<p>Dear {{firstName}},</p><p>You now have {{planName}} at {{siteName}}, given to you " +
        "by our team.</p><p>Reason: {{reason}}</p><p>It runs until {{endsAt}}.</p>",
    },
  }),
  defineNotificationEvent({
    key: "membership.revoked",
    label: "A membership was withdrawn",
    description:
      "An operator revoked a granted membership (M48 T48.1d AC6). Sent with the reason, for the " +
      "same argument as the grant: access appearing and disappearing without explanation is what " +
      "generates a support ticket rather than an understanding.",
    audience: { user: true },
    group: "membership_lifecycle",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "planName", "reason"],
    defaults: {
      subject: "Your {{planName}} membership has ended",
      body:
        "<p>Dear {{firstName}},</p><p>Your {{planName}} membership at {{siteName}} has been " +
        "withdrawn.</p><p>Reason: {{reason}}</p>",
    },
  }),
  defineNotificationEvent({
    key: "membership.expiring",
    label: "Your membership is ending soon",
    description:
      "The approaching-expiry reminder (M48 T48.3c), at the configured offsets. This is the one " +
      "that turns a lapse into a renewal, which is why it exists at all.",
    audience: { user: true },
    group: "membership_reminders",
    // Transactional, corrected from `false` (#671). It was gated on marketing
    // consent, which contradicted the description three lines above: an event
    // whose stated purpose is to turn a lapse into a renewal cannot depend on a
    // consent most of its audience never gave. The message concerns a contract
    // the recipient holds and a date they will be charged on or lose access at;
    // marketing is a message about something they have not bought. The
    // population it silently excluded was the worst one available — a member
    // deliberate about their inbox is exactly the member who did not tick the
    // newsletter box.
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "planName", "endsAt"],
    defaults: {
      subject: "Your {{planName}} membership ends on {{endsAt}}",
      body:
        "<p>Dear {{firstName}},</p><p>Your {{planName}} membership at {{siteName}} ends on " +
        "{{endsAt}}. Renew before then and your new period continues from that date, so you " +
        "lose nothing by leaving it until the end.</p>",
    },
  }),
  defineNotificationEvent({
    key: "membership.grace_started",
    label: "Your membership is in its grace period",
    description:
      "The membership passed its end date and grace has begun (M48 T48.3c AC1). Says plainly " +
      "that access CONTINUES and when it stops — being in grace must never be " +
      "indistinguishable from being fully active (T48.2b AC10), and a customer who thinks they " +
      "have lapsed behaves as though they have.",
    audience: { user: true },
    group: "membership_lifecycle",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "planName", "graceEndsAt"],
    defaults: {
      subject: "Your {{planName}} membership needs renewing",
      body:
        "<p>Dear {{firstName}},</p><p>Your {{planName}} membership at {{siteName}} has passed " +
        "its end date. You still have access to everything you could reach before, until " +
        "{{graceEndsAt}}.</p><p>Renew before then and your new period continues from your " +
        "original end date.</p>",
    },
  }),
  defineNotificationEvent({
    key: "membership.expired",
    label: "Your membership has ended",
    description:
      "Grace ran out with no renewal (M48 T48.3c AC3). Sent because access stopping without a " +
      "word is the version customers experience as a fault.",
    audience: { user: true },
    group: "membership_lifecycle",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "planName"],
    defaults: {
      subject: "Your {{planName}} membership has ended",
      body:
        "<p>Dear {{firstName}},</p><p>Your {{planName}} membership at {{siteName}} has ended " +
        "and members-only content is no longer available to you.</p><p>You can start a new " +
        "membership at any time.</p>",
    },
  }),
  defineNotificationEvent({
    key: "membership.renewed",
    label: "Your membership was renewed",
    description:
      "A renewal completed (M48 T48.3c). Carries the NEW END DATE, which is the fact a member " +
      "renewing late most wants confirmed — D48.3 extends from the original end, and a customer " +
      "who does not see that stated assumes they lost the days.",
    audience: { user: true },
    group: "membership_lifecycle",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "planName", "endsAt"],
    defaults: {
      subject: "Your {{planName}} membership is renewed",
      body:
        "<p>Dear {{firstName}},</p><p>Your {{planName}} membership at {{siteName}} now runs " +
        "until {{endsAt}}.</p>",
    },
  }),
  defineNotificationEvent({
    key: "membership.allowance_low",
    label: "Your allowance is nearly used up",
    description:
      "The quota is close to depletion (M48 T48.3c AC7), at the configured threshold. Fires ONCE " +
      "per occurrence: an allowance that warns on every consumption past the threshold is a " +
      "warning nobody reads by the third one.",
    audience: { user: true },
    group: "membership_reminders",
    // Transactional, corrected from `false` (#671) — the same misclassification
    // as `membership.expiring` and for the same reason. An allowance is what
    // the member bought; how much of it is left is a fact about their own
    // purchase, not an offer.
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "planName", "remaining", "unit"],
    defaults: {
      subject: "You have {{remaining}} {{unit}} left",
      body:
        "<p>Dear {{firstName}},</p><p>Your {{planName}} membership at {{siteName}} has " +
        "{{remaining}} {{unit}} remaining.</p>",
    },
  }),
  defineNotificationEvent({
    key: "membership.charge_upcoming",
    label: "A renewal charge is coming",
    description:
      "Advance notice before an automatic charge (M48 T48.4c AC4), at the configured lead time. " +
      "NOT a courtesy: a recurring charge a customer did not see coming is the one that becomes " +
      "a chargeback, and a chargeback costs more than the renewal was worth.",
    audience: { user: true },
    group: "money",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "planName", "amount", "chargeAt", "card"],
    defaults: {
      subject: "Your {{planName}} membership renews on {{chargeAt}}",
      body:
        "<p>Dear {{firstName}},</p><p>On {{chargeAt}} we will charge {{amount}} to your " +
        "{{card}} to renew your {{planName}} membership at {{siteName}}.</p><p>You can turn " +
        "automatic renewal off in your account at any time before then — your current period " +
        "still runs to its end date.</p>",
    },
  }),
  defineNotificationEvent({
    key: "membership.charge_failed",
    label: "A renewal charge failed, and will be retried",
    description:
      "A soft decline (M48 T48.4b AC4). Once per ATTEMPT rather than once per job, and it says " +
      "when the next attempt is — a customer who knows the date can fix the card before it.",
    audience: { user: true },
    group: "money",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "planName", "amount", "nextAttemptAt"],
    defaults: {
      subject: "We could not renew your {{planName}} membership",
      body:
        "<p>Dear {{firstName}},</p><p>We could not take {{amount}} for your {{planName}} " +
        "membership at {{siteName}}. We will try again on {{nextAttemptAt}}.</p><p>Your " +
        "membership is unaffected in the meantime.</p>",
    },
  }),
  defineNotificationEvent({
    key: "membership.charge_failed_final",
    label: "A renewal could not be taken",
    description:
      "The retry schedule is exhausted, or the card was declined outright (M48 T48.4b AC5, AC6). " +
      "Asks for a new card and says grace has begun — reduced access, not a cut-off, so the " +
      "message must not read as one.",
    audience: { user: true },
    group: "money",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "planName", "graceEndsAt"],
    defaults: {
      subject: "Your {{planName}} membership needs a new card",
      body:
        "<p>Dear {{firstName}},</p><p>We could not renew your {{planName}} membership at " +
        "{{siteName}}. You still have access to everything you could reach before, until " +
        "{{graceEndsAt}}.</p><p>Add a new card in your account to keep it.</p>",
    },
  }),
  defineNotificationEvent({
    key: "membership.mandate_changed",
    label: "The card we charge has changed",
    description:
      "A card was attached to a membership, replaced, or can no longer be charged (M48 T48.4c " +
      "AC3, F-234); `card` names the card concerned. Sent because a change to what may " +
      "take somebody's money is exactly the thing they should hear about from us before they " +
      "notice it themselves.",
    audience: { user: true },
    group: "money",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "card"],
    defaults: {
      subject: "The card for your {{siteName}} membership has changed",
      body:
        "<p>Dear {{firstName}},</p><p>The card on file for your membership at {{siteName}} " +
        "has changed: {{card}}. If this was not you, please check your account.</p>",
    },
  }),
  defineNotificationEvent({
    key: "membership.auto_renew_off",
    label: "Automatic renewal is off",
    description:
      "The customer turned auto-renewal off (M48 T48.4c AC2). States the end date, because the " +
      "distinction customers complain about when a system gets it wrong is exactly this one: " +
      "turning renewal off is NOT a cancellation and does not shorten what was bought.",
    audience: { user: true },
    group: "membership_lifecycle",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "planName", "endsAt"],
    defaults: {
      subject: "Automatic renewal is off for your {{planName}} membership",
      body:
        "<p>Dear {{firstName}},</p><p>Your {{planName}} membership at {{siteName}} will not " +
        "renew automatically. It runs until {{endsAt}} as normal, and nothing else changes.</p>",
    },
  }),
  defineNotificationEvent({
    key: "membership.new_member.ops",
    label: "A new member joined",
    description: "Tells the operators a membership was taken (M48 T48.1c).",
    audience: { admin: true },
    group: "ops_commerce",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["planName", "customerEmail"],
    defaults: {
      subject: "New member: {{planName}}",
      body: "<p>{{customerEmail}} took a {{planName}} membership.</p>",
    },
  }),
  defineNotificationEvent({
    key: "membership.renewal_failed.ops",
    label: "A renewal could not be taken",
    description:
      "Tells the operators a membership failed its final charge (M48 T48.4b). Ops hears about " +
      "the FINAL failure only — a soft decline that will retry is not something anybody should " +
      "be paged about.",
    audience: { admin: true },
    group: "ops_commerce",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["planName", "customerEmail", "reason"],
    defaults: {
      subject: "Renewal failed: {{planName}}",
      body: "<p>{{customerEmail}}'s {{planName}} renewal failed: {{reason}}.</p>",
    },
  }),
  defineNotificationEvent({
    key: "membership.invoice_not_issued.ops",
    label: "A paid renewal has no invoice (ops)",
    description:
      "A membership renewal was charged and its invoice could not be issued (F-159). The " +
      "renewal stands, because the money was taken; the sweep tries the invoice again, and " +
      "this tells the operators it needs a look in the meantime.",
    audience: { admin: true },
    group: "ops_commerce",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["planName", "customerEmail", "cycleNumber", "reason"],
    defaults: {
      subject: "Renewal paid without an invoice: {{planName}}",
      body:
        "<p>{{customerEmail}}'s {{planName}} renewal (cycle {{cycleNumber}}) was paid and no " +
        "invoice could be issued: {{reason}}. It will be tried again.</p>",
    },
  }),
  defineNotificationEvent({
    key: "membership.not_activated.ops",
    label: "A paid membership was not activated (ops)",
    description:
      "An order for a membership was paid and the buyer already holds another plan of its " +
      "category (F-153), so nothing was activated. The payment stands; this tells the " +
      "operators it needs a decision: refund it, or move the member.",
    audience: { admin: true },
    group: "ops_commerce",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["orderNumber", "customerEmail"],
    defaults: {
      subject: "Paid membership not activated: order {{orderNumber}}",
      body:
        "<p>Order {{orderNumber}} by {{customerEmail}} was paid for a membership and was not " +
        "activated: they already hold another plan of that category. Refund it or move the " +
        "member.</p>",
    },
  }),
];
