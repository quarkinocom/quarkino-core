/** English catalog — account profile / addresses (M27 T27.6 batch A). */
export const enAccount: Readonly<Record<string, string>> = {
  "account.email_in_use": "That email address is already in use.",
  "account.phone_in_use": "That phone number is already in use.",
  "account.phone_override_not_your_own":
    "Your own number is changed from your profile, with the code sent to the new number.",
  "account.phone_override_is_the_instances":
    "Putting a number in force without its code is for an operator acting for the instance, not for one organisation.",
  "account.email_required": "An account here needs an email address.",
  "account.phone_required": "An account here needs a phone number.",
  "account.identifier_required": "An account needs an email address or a phone number.",
  "account.phone_changed_too_often":
    "You have changed your phone number too many times. Please try again later.",
  "account.country_unknown": "Unknown country code.",
  // The two-phase email change (M34 T34.6b). Nothing here says whether an
  // address belongs to somebody else — a message that did would be the
  // enumeration oracle the flow is built to avoid.
  // The data export (#547 T547.3a).
  "account.export_already_pending":
    "Your data export is still being prepared. You will be told when it is ready.",
  "account.export_rate_limited":
    "You have requested your data a few times today already. Please try again tomorrow.",
  "account.export_not_found": "That download link is not valid.",
  "account.export_already_collected": "That download link has already been used.",
  "account.export_expired": "That download link has expired. You can request a new export.",
  "account.email_invalid": "That does not look like an email address.",
  "account.email_unchanged": "That is already the address on your account.",

  // The two-phase phone change (#1086). As with the email change above,
  // nothing here says whether a number belongs to somebody else: a request for
  // a taken number is answered exactly as one for a free number, and only the
  // code is never sent.
  "account.phone_invalid": "That does not look like a phone number.",
  "account.phone_unchanged": "That is already the number on your account.",
  "account.phone_verification_unavailable":
    "We cannot send a confirmation code to that number, so it cannot be confirmed right now.",
  "account.phone_not_set": "You have no phone number on your account. Add one first.",
  "account.phone_already_verified": "Your phone number is already verified.",
  "account.phone_code_invalid": "That code is not valid. Check it and try again.",

  // Preferences (M34 T34.6a). The refusal names the key it refused, so a
  // client can point at the switch that was wrong rather than the screen.
  "account.preference_invalid": "Some of those preferences could not be saved.",
  "account.preference_unknown": "There is no such preference.",
  "account.preference_type": "That preference is a yes-or-no answer.",
  "account.preference.order_updates": "Delivery updates",
  "account.preference.order_updates_hint":
    "Emails as your order is packed, handed over and delivered. Receipts, cancellations " +
    "and refunds are always sent.",
  "account.preference.community_replies": "Replies to what you post",
  "account.preference.community_replies_hint":
    "Emails when somebody replies to a review or comment of yours, and when one is published.",
  "account.merge_blocked":
    "These two accounts cannot be merged yet ({reason}). Nothing was changed; it can be asked again once that is cleared.",
  "account.merge_refused": "These two accounts are not merged ({reason}).",
  "account.merge_reason_required":
    "Say why the two accounts are being merged, in up to 500 characters.",
  "address.not_found": "Address not found.",
  "address.location_incomplete": "A place on the map needs both a latitude and a longitude.",
};
