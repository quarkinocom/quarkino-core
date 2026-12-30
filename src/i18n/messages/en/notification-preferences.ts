/**
 * English catalog — notification groups and the preference surface (M51).
 *
 * Its own domain file rather than lines appended to `notification.ts`: three
 * milestones write this directory at once, and two sessions adding a whole file
 * cannot conflict where two editing one file do.
 */
export const enNotificationPreferences: Readonly<Record<string, string>> = {
  // --- group labels and the sentence under each ----------------------------
  "notification.group.account_security": "Account security",
  "notification.group.account_security_hint":
    "Sign-in codes, a new device on your account, and changes to how you sign in. These always reach you.",
  "notification.group.money": "Payments and refunds",
  "notification.group.money_hint":
    "Money going out of or back into your account, and a payment that did not go through. These always reach you.",
  "notification.group.essential_delivery": "Things you are owed",
  "notification.group.essential_delivery_hint":
    "Messages that carry the thing itself — a download you paid for, an invitation you need in order to accept it. Switching these off would stop them working, so they always reach you.",
  "notification.group.order_lifecycle": "Order updates",
  "notification.group.order_lifecycle_hint":
    "Your order confirmed, dispatched, out for delivery and delivered.",
  "notification.group.case_progress": "Case progress",
  "notification.group.case_progress_hint":
    "Your case moving forward, and documents we have reviewed.",
  "notification.group.claim_progress": "Return and claim progress",
  "notification.group.claim_progress_hint":
    "A return or claim you raised, as it moves. What was refunded is under payments.",
  "notification.group.community": "Replies and moderation",
  "notification.group.community_hint":
    "Replies to what you posted, and whether a review or a profile change was published.",
  "notification.group.membership_lifecycle": "Membership",
  "notification.group.membership_lifecycle_hint":
    "Your membership starting, renewing, lapsing or ending.",
  "notification.group.membership_reminders": "Membership reminders",
  "notification.group.membership_reminders_hint":
    "A nudge before your membership expires, or when an allowance is running low.",
  "notification.group.organization_membership": "Your organisation",
  "notification.group.organization_membership_hint":
    "Your role, your membership, and invitations you sent being accepted.",
  "notification.group.enquiries": "Enquiries",
  "notification.group.enquiries_hint":
    "Confirmation that a form you sent arrived, and replies to it.",
  "notification.group.watchlist": "Your lists",
  "notification.group.watchlist_hint":
    "When something you favourited gets cheaper, or comes back in stock.",
  "notification.group.stock_and_holds": "Stock and reservations",
  "notification.group.stock_and_holds_hint":
    "Something you were waiting for is back, or a reservation is about to expire.",
  "notification.group.account_updates": "Account updates",
  "notification.group.account_updates_hint":
    "Your welcome message, and steps somebody confirmed on a record about you.",
  "notification.group.marketing": "Offers and reminders",
  "notification.group.marketing_hint": "Messages inviting you back. Off unless you switch them on.",
  "notification.group.ops_security": "Operations — security",
  "notification.group.ops_security_hint":
    "Sign-ins, lock-outs, blocked addresses and privileged changes to this instance.",
  "notification.group.ops_commerce": "Operations — commerce",
  "notification.group.ops_commerce_hint":
    "Orders, exchange rates, tax rules and stock, as the back office sees them.",
  "notification.group.ops_platform": "Operations — platform",
  "notification.group.ops_platform_hint":
    "Delivery channels, spend, scheduled reports, translation and media processing.",
  "notification.group.ops_inbox": "Operations — inbox",
  "notification.group.ops_inbox_hint":
    "Something arrived from outside and needs a person: a lead, a case, a report.",

  // --- the preference surface's own refusals (M51 T51.2b) -----------------
  "notification.preference_invalid": "One or more notification preferences could not be set.",
  "notification.preference_unknown_group": "There is no notification group with this key.",
  "notification.preference_unknown_channel":
    "This notification group does not send on that channel.",
  "notification.preference_unknown_cadence": "Choose realtime, hourly or daily.",
  "notification.preference_not_digestible":
    "This group is always delivered as it happens, so it cannot be batched into a digest.",
  "notification.preference_mandatory": "This group cannot be switched off. {reason}",
  "notification.group.account_security_reason":
    "It carries sign-in codes and warnings about your account: whoever could silence them is who an intruder would silence first.",
  "notification.group.money_reason":
    "It tells you when money moves or a payment fails, and an unexpected charge is the first sign that something is wrong.",
  "notification.group.essential_delivery_reason":
    "It delivers what you asked for, such as a download you bought or an invitation: without it, that would never reach you.",
  "notification.group.ops_collaboration": "Mentions from colleagues",
  "notification.group.ops_collaboration_hint":
    "Somebody in the team wrote @you in an internal note on a record.",
  // #182 C10: the support desk's operator notices, by account.
  "notification.group.support_desk": "Support desk",
  "notification.group.support_desk_hint":
    "Conversations assigned to you on the support desk, and requesters answering them.",
};
