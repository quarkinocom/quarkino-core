/** English catalog — notifications (M27 T27.9 batch D). */
export const enNotification: Readonly<Record<string, string>> = {
  "notification.channel_rebind_needs_secret":
    "Changing {fields} points this channel somewhere else, so the stored {secrets} must be supplied again with the change.",
  "notification.notification_channel_not_found": "Notification channel not found.",
  "notification.a_notification_channel_with_this_name":
    "A notification channel with this name already exists.",
  "notification.provider_failed_auth":
    "The provider rejected our credentials. Check the username and secret on this channel, then verify it again.",
  "notification.provider_failed_connection":
    "We could not reach the provider at all. Check the host, the port and whether anything is blocking the connection.",
  "notification.provider_failed_timeout":
    "The provider did not answer in time. It may be busy or unreachable; try again, and check its status if it persists.",
  "notification.provider_failed_refused":
    "The provider answered and declined the message. The recipient or the content is not one it will carry.",
  "notification.provider_failed_unknown":
    "The provider failed for a reason we do not recognise. Quote the reference below to whoever can read the logs.",
  // The five things that stop a test send BEFORE a provider is called (#931).
  // Keys rather than the English sentences they used to be, now that the
  // controller resolves this field: one surface, one field, one convention.
  "notification.test_no_channel_route":
    "This event has no channel route, so there is nowhere to send a test.",
  "notification.test_route_disabled":
    "This event's route is switched off, so nothing would be sent.",
  "notification.test_channel_inactive": "No active channel is configured for this route's kind.",
  "notification.test_no_template":
    "No template is written for this event on this channel, so there is nothing to render.",
  "notification.test_no_chat_identity":
    "This channel sends to people's own accounts at its messenger, and yours is not linked, so there is nowhere to send you a test. The panel has no page for linking one: the bot or app added to this instance for that messenger does it.",
  "notification.buttons_not_supported_for_kind":
    "A {kind} message carries no buttons. Buttons belong to a chat message.",
  "notification.kind_word.email": "email",
  "notification.kind_word.inbox": "in-app",
  "notification.kind_word.sms": "text",
  "notification.kind_word.push": "push",
  "notification.kind_word.chat": "chat",
  "notification.buttons_invalid": "The buttons are refused: {reason}.",
  "notification.test_render_refused":
    "This channel cannot send the built-in test message. A gateway that needs an approved pattern needs a test pattern set on the channel.",
  "notification.test_no_provider": "No provider is registered for this channel's type.",
  "notification.test_kind_feature_off":
    "Nothing was sent: this kind of channel is switched off for this instance. An administrator can enable it under features.",
  "notification.test_event_feature_off":
    "Nothing was sent: the feature this event belongs to is switched off, so it is not sent at all.",
  "notification.test_kill_switch":
    "Nothing was sent: metered channels are switched off (kill switch).",
  "notification.channel_last_reachable_delete":
    "This is the only channel {count} enabled event(s) can still reach, so deleting it would stop them being sent with nothing to say so: {events}. Add another channel of the same kind, or switch those events off first.",
  "notification.channel_last_reachable_deactivate":
    "This is the only channel {count} enabled event(s) can still reach, so switching it off would stop them being sent with nothing to say so: {events}. Add another channel of the same kind, or switch those events off first.",
  "notification.the_acting_admin_has_no_email": "The acting admin has no email to send a test to.",
  // M51 T51.3b (#343 AC4) — a test send goes to the operator's own verified
  // address and nowhere else, so each refusal names WHICH of theirs is missing.
  "notification.test_send_email_unverified":
    "Verify your own email address before sending a test to it.",
  "notification.test_send_phone_unverified":
    "Verify your own phone number before sending a test message to it.",
  "notification.test_send_no_push_device":
    "Register this browser for push notifications before sending a test to it.",
  "notification.smtp_channel_config_must_be_an": "SMTP channel config must be an object.",
  "notification.notification_event_not_found": "Notification event not found.",
  "notification.reminder_not_found": "Reminder not found.",
  "notification.reminder_offsets_repeat": "Each offset may be given once.",
  "notification.reminder_offsets_not_used":
    "This reminder keeps its own timing and takes no offsets.",
  "notification.reminder_needs_an_offset": "A reminder that is on needs at least one offset.",
  "notification.no_template_exists_for_this_event":
    "No template exists for this event, channel, and audience.",
  "notification.the_chosen_channel_does_not_exist":
    "The chosen channel does not exist or has the wrong type.",
  "notification.smtp_config_incomplete":
    "The email channel is not complete: it needs the SMTP host, the SMTP port and the From address.",
  "notification.smtp_user_empty":
    "The SMTP channel has an empty user. Set SMTP_USER (or the channel's user): the relay must accept a login.",
  "notification.smtp_password_empty":
    "The SMTP channel has an empty password. Set SMTP_PASS (or the channel's password): the relay must accept a login.",
  "notification.smtp_starttls_required":
    "The SMTP relay must offer STARTTLS on its port, or speak TLS from the start on port 465. A relay without it cannot be used.",
  "notification.event_channel_unsupported":
    'Event "{event}" does not support the {channel} channel.',
  "notification.no_route_for_audience": "No {audience} route exists for this event + channel.",
  "notification.template_undeclared_vars":
    "Template references undeclared variable(s): {undeclared}. Allowed: {allowed}.",
  // --- M41: channels as plugins -------------------------------------------
  "notification.channel_kind_unregistered":
    'Unknown channel kind "{kind}". A route or template may only name a kind the provider registry knows.',
  "notification.channel_type_unregistered":
    'No notification provider is registered for channel type "{type}".',
  "notification.channel_kind_feature_off":
    'A {kind} channel cannot be added while the "{feature}" feature is off. An administrator can enable it under features.',
  "notification.channel_config_invalid":
    "This channel's configuration is invalid or incomplete: {fields}.",
  "notification.destination_match_invalid":
    'Destination match "{rule}" is not a dialing-code prefix (e.g. "+98") or the catch-all "*".',
  "notification.sms_config_incomplete":
    "The SMS channel is not complete: it needs the account SID, the auth token and the sender number.",
  "notification.channel_sends_no_patterns":
    "This channel's gateway does not send approved patterns.",
  "notification.channel_pattern_not_found": "That pattern is not bound on this channel.",
  "notification.pattern_event_has_no_sms": "That event is not sent by text message.",
  "notification.pattern_audience_not_of_event": "That event is not sent to that audience.",
  "notification.pattern_locale_not_enabled": "That language is not enabled here.",
  "notification.pattern_params_repeated": "A pattern parameter is named more than once.",
  "notification.pattern_unknown_at_gateway": "The gateway does not know a pattern with that code.",
  "notification.pattern_params_mismatch":
    "The pattern's parameters at the gateway are: {expected}.",
  "notification.pattern_not_supported_for_kind":
    "The {kind} channel kind does not use provider-side pattern templates.",
  "notification.pattern_args_undeclared":
    "Pattern arguments reference undeclared variable(s): {undeclared}. Allowed: {allowed}.",
  "notification.pattern_ref_required":
    "A pattern-approved template needs the provider's template reference for this locale.",
  "notification.route_step_already_present": "That channel is already a step in this route.",
  "notification.route_step_not_found": "No such step in this event's route.",
  "notification.route_primary_not_removable":
    "The primary step cannot be removed — disable it instead, or make another step the primary.",
  "notification.route_order_must_list_every_step":
    "A reorder must list every step of the route exactly once.",
  "notification.push_subscription_invalid":
    "A push subscription needs an address and both of the browser's keys.",
  "notification.push_subscription_not_found": "Push subscription not found.",
  // Channel config field labels — the admin form is generated from the
  // plugin's declared schema, so these are what it renders.
  "notification.provider.email_smtp": "Email (SMTP)",
  "notification.provider.sms_twilio": "SMS (Twilio)",
  "notification.provider.sms_ippanel": "SMS (IPPanel)",
  "notification.provider.web_push": "Browser notifications (Web Push)",
  "notification.provider.push_fcm": "Phone app notifications (Firebase)",
  "notification.provider.inbox": "In-app inbox",
  "notification.config.smtp_host": "SMTP host",
  "notification.config.smtp_port": "SMTP port",
  "notification.config.smtp_user": "SMTP username",
  "notification.config.smtp_password": "SMTP password",
  "notification.config.smtp_from_email": "From address",
  "notification.config.smtp_from_name": "From name",
  "notification.config.smtp_reply_to": "Reply-to address",
  "notification.config.twilio_account_sid": "Twilio account SID",
  "notification.config.twilio_auth_token": "Twilio auth token",
  "notification.config.twilio_from_number": "Sender number (E.164)",
  "notification.config.ippanel_api_key": "IPPanel API key",
  "notification.config.ippanel_from_number": "Sender line (with country code)",
  "notification.config.sms_price_per_message_minor": "Price per segment (minor units)",
  "notification.config.sms_currency": "Billing currency",
  "notification.push_config_incomplete":
    "The push channel is not complete: it needs the VAPID contact, public key and private key.",
  "notification.config.fcm_project_id": "Firebase project id",
  "notification.config.fcm_client_email": "Service account email",
  "notification.config.fcm_private_key":
    "Service account private key (the PEM from its JSON key file)",
  "notification.config.vapid_subject": "VAPID contact (mailto: or https:)",
  "notification.config.vapid_public_key": "VAPID public key",
  "notification.config.vapid_private_key": "VAPID private key",
  "notification.config.pattern.fcm_project_id":
    "Lowercase letters, digits and hyphens, 6 to 30 characters, starting with a letter (the project_id of the key file).",
  "notification.config.pattern.fcm_client_email":
    "A service account address ending in .iam.gserviceaccount.com.",
  "notification.config.pattern.vapid_subject": "Must start with mailto: or https://.",
  "notification.config.pattern.ippanel_from_number":
    "A plus sign, the country code, then letters or digits, as the gateway lists the line.",
  "notification.config.pattern.currency_code":
    "A three-letter uppercase currency code, such as EUR.",
  "notification.config.pattern.twilio_account_sid": "AC followed by 32 hexadecimal characters.",
  "notification.config.pattern.e164_number":
    "An E.164 number: a plus sign, the country code and the number, 7 to 15 digits in all.",
  "notification.inbox_group_invalid":
    'An inbox group filter is an event-key prefix such as "order" or "case".',
  "notification.inbox_item_not_found": "Notification not found.",
  "notification.push_subscription_not_yours":
    "That browser is registered to another account. Remove it there first.",
  // The digest wrapper's subject (M51 T51.5b, #346 AC6). Two keys chosen by
  // count rather than one string with a number in it: "1 updates" is the
  // reader-facing failure, and English and Farsi do not agree about when a
  // plural starts. `subject_one` is unreachable while a window of one delivers
  // the ordinary message it accumulated — kept so that if that rule is ever
  // broken the reader still gets correct grammar.
  // The delivery log (#1470 D2).
  "notification.delivery_not_found": "That delivery does not exist.",
  "notification.delivery_instance_only":
    "The delivery log is the whole instance's. Act in the instance's own organisation to read it.",
  "notification.digest.subject_many": "{count} updates from {siteName}",
  "notification.event_mandatory_cannot_switch_off":
    "This event is mandatory: switching it off would silence a message people must get ({event}).",
  "notification.event_last_route_cannot_switch_off":
    "This is the last enabled route of {event}; switching it off would leave the event on and reaching nobody. Enable another route first, or switch the event off.",
  "notification.event_without_route_cannot_switch_on":
    "{event} has no enabled route; switching it on would leave it on and reaching nobody. Enable a route first.",
  "notification.route_changed_concurrently":
    "The route was changed by someone else at the same moment. Reload it and try again.",
  "notification.route_order_duplicate_step": "A step is listed more than once in the new order.",
  "notification.test_event_disabled": "This event is switched off, so nothing would be sent.",
  "notification.test_template_refused": "The template is refused for this channel: {reason}",
  "notification.pattern_last_of_pattern_event":
    "This event is sent as a pattern, and this is its last one: removing it would stop the message.",
  "notification.template_audience_not_of_event":
    "The event {event} is not sent to the {audience} audience, so a text for it would never be read.",
  "notification.template_needs_unsubscribe":
    "This message needs consent, so its text must carry the way out: put the variable {variable}, in double curly braces, in the body.",
  // The opening line of a message to a person, and the word a template written
  // with `firstName` gets for an account that holds no name (#214).
  "notification.greeting.named": "Dear {name},",
  "notification.greeting.unnamed": "Hello,",
  "notification.greeting.someone": "there",
  "notification.value.courier": "the courier",
  "notification.value.not_given": "not given",
  "notification.value.refunded_in_full": "Your payment has been refunded in full.",
  "notification.value.guest": "A guest",
  "notification.value.your_order": "your order",
  "notification.value.your_top_up": "your wallet top-up",
  "notification.value.a_payment": "a payment",
  "notification.value.discount": "discount",
  "notification.value.price_override": "price override",
};
