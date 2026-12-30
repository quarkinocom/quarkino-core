/**
 * English catalog — cross-cutting / handler-generated messages (M27). Keyed by
 * the stable ERROR_CODE for the generic ones (so `resolveErrorMessage(code, …)`
 * resolves them), and by `domain.reason` keys for everything the migration
 * batches (T27.6–T27.9) add under their own domain files.
 */
export const enCommon: Readonly<Record<string, string>> = {
  INTERNAL_SERVER_ERROR: "Something went wrong.",
  SERVICE_UNAVAILABLE: "This service is not available right now.",
  "database.took_too_long": "This took too long and was stopped. Please try again in a moment.",
  BAD_GATEWAY: "A service this request depends on failed. Try again shortly.",
  REQUEST_VALIDATION: "The request is invalid. Please check the highlighted fields.",

  // List filtering (#544). Both name what was rejected: a caller who mistypes a
  // sort should learn which values exist, and a caller whose date was refused
  // should not have to guess that it was the date.
  "list.invalid_sort": 'Cannot sort by "{sort}". Supported values: {allowed}.',
  "list.page_too_far": "That page is too far into the list. Narrow it with a filter.",
  "list.invalid_date": '"{param}" must be an ISO 8601 date or date-time.',
  // Paging by cursor (M80 T80.7). One sentence for every way a cursor can be
  // wrong, because the remedy is the same in each.
  "pagination.invalid_cursor": "That page cursor is not valid. Start again from the first page.",

  // The generic refusal a rate limit and an address block share (#685, #683).
  //
  // ONE string, and that is load-bearing rather than tidy: the limiter and the
  // abuse gate must answer identically, because a blocked address that reads a
  // different sentence knows it is blocked. It says nothing about why or for
  // how long — `Retry-After` carries the only actionable part. It is
  // in the catalogue so that the language a blocked visitor asked in is a
  // language this instance can actually answer in — the plumbing was corrected
  // first, and without a translated string that correction changes nothing a
  // reader would notice.
  RATE_LIMITED: "Too many requests.",

  // The refusals Fastify and its plugins produce before any handler runs (#924,
  // #1038). Keyed by the CODE, like the two above, so `resolveErrorMessage`
  // finds them without a second lookup path.
  //
  // 🔴 `NOT_FOUND` and `BAD_REQUEST` are deliberately NOT here. Both are thrown
  // all over the app with a specific English sentence as the fallback ("Case not
  // found."), and a catalogue entry OVERRIDES a fallback — adding one would
  // replace several hundred precise messages with one generic one. These three
  // have no such callers: nothing throws them, so the catalogue is the only
  // wording they can have.
  UNSUPPORTED_MEDIA_TYPE: "This endpoint does not accept that content type.",
  PAYLOAD_TOO_LARGE: "That request is larger than this endpoint accepts.",
  URI_TOO_LONG: "That address is longer than this server accepts.",
  // Id-set filtering (#558). Both name the parameter, because a list request
  // may carry `ids` and `notIds` at once and "the set was rejected" would leave
  // the caller to work out which.
  "list.id_set_empty": '"{param}" was given with no ids in it.',
  "list.id_set_too_large":
    '"{param}" names {given} ids; at most {max} are accepted. Ask for them in pages rather than in one request.',

  // Ownership filtering (#560).
  "list.invalid_actor_id": '"{param}" must name a single account.',

  // Calendar-qualified date filtering (T62.3, #405). Four distinct refusals,
  // because they demand four different repairs: drop the parameter, fix its
  // value, drop the time part, or fix the date itself.
  "list.date_calendar_unsupported":
    "This list does not accept {param}; its dates are ISO 8601 only.",
  "list.date_calendar_unknown": 'Unknown calendar "{calendar}". Supported values: {allowed}.',
  "list.date_calendar_datetime":
    '"{param}" must be a date alone (YYYY-MM-DD) when a calendar is given; a time of day is already zone-specific.',
  "list.civil_date_invalid": '"{param}" does not exist in the {calendar} calendar.',
  "client.upgrade_required":
    "This version of the app is no longer supported. Please update to {minimumVersion} or newer.",
  // The real-time layer (M81 T81.2). The first six are answered to the module
  // that published; a client is told `rt.denied` and never which of them.
  "realtime.unknown_kind": 'No stream kind "{kind}" is declared here.',
  "realtime.unknown_event": 'The stream kind "{kind}" declares no event "{event}".',
  "realtime.invalid_event":
    'The data of "{event}" is not what the stream kind "{kind}" describes: {problems}.',
  "realtime.invalid_topic": "That is not the name of a stream.",
  "realtime.topic_closed": "This stream has ended.",
  "realtime.live_kind_not_readable":
    'The stream kind "{kind}" is live: nothing of it is kept to read back, to write in pieces, or to stop.',
  "realtime.event_too_large": "An event on a stream carries at most {maxBytes} bytes.",
  "realtime.unavailable": "Live updates are not available right now.",
  "realtime.no_topic_allowed": "None of these streams can be read with this session.",
  "realtime.too_many_topics": "A connection carries at most {max} streams.",
  "realtime.too_many_connections":
    "You have {max} live connections open already. Close one, or try again shortly.",
  "realtime.invalid_cursor": "That cursor was not issued here. Reconnect without it.",
  "realtime.ticket_invalid": "That ticket is not valid. Ask for a new one and connect again.",
  "realtime.websocket_expected": "This address speaks WebSocket. Connect with an upgrade request.",
  // A module's count and lock (M81 T81.18). A module answers with keys of its
  // own; these are what is said where it did not, and where the store is gone.
  "limits.busy": "This is already in progress. Try again when it has finished.",
  "limits.unavailable": "This cannot be started right now. Please try again in a moment.",
  "identity.unknown_provider": 'No identity provider "{provider}" is declared here.',
  "identity.invalid_reference": "That is not an identity a provider can have given.",
  "identity.account_creation_closed": "No account can be made through this provider here.",
  "identity.account_disabled": "This account cannot be used.",
  "identity.handoff_role_holder":
    "An account that holds a role does not sign in to the web from a link. Sign in at the panel.",
  "identity.already_linked": "That identity, or another of the same provider, is already linked.",
  "identity.last_identifier":
    "This is the only way to reach the account. Add an email address or a phone number first.",
  "identity.not_linked": "No identity of that provider is linked to this account.",
  // The kernel's own provider (M81 T81.22), named as a module names its own.
  "identity.google": "Google",
  "idempotency.key_required": "This request needs an Idempotency-Key header.",
  "idempotency.key_invalid": "The Idempotency-Key header must be 16 to 128 characters.",
  "idempotency.key_reused":
    "This Idempotency-Key was already used for a different request. Use a new key.",
  "idempotency.in_progress":
    "The first request with this Idempotency-Key is still being processed. Try again shortly.",
  "common.changed_since_read":
    "Someone else saved this after you opened it. Reload it, then make your change again.",
  "documents.not_found": "Document not found.",
  "documents.version_not_found": "This version of the document does not exist.",
  "documents.key_taken": "A document with this key already exists.",
  "documents.version_conflict": "Another version was added at the same time. Try again.",
  "documents.draft_changed":
    "This draft was edited while it was being published. Read it again, then publish it.",
  "documents.version_never_in_force":
    "Version {version} took effect after the date of this one, so this one would never be in force. Choose a later date, or none to put it in force now.",
  "documents.version_published":
    "A published version cannot be changed. Add a new version instead.",
  "documents.version_not_current":
    "This is not the current version of the document. The current version is {version}.",
  "documents.acceptance_required": "You need to accept the current version of a document first.",
  // A first sign-in that would create an account without what it must accept (#1377).
  "documents.acceptance_required_at_registration":
    "To create an account, accept the current version of each document this site asks for.",
  "documents.acceptance_is_personal":
    "A document can only be accepted by the person themselves, not during a support session.",
  "documents.invalid_version": "The version's text is not valid.",
  "documents.body_required": "A version needs its text in at least one language.",
  "documents.body_too_long": "The text is too long.",
  "documents.locale_invalid": "This is not a language code.",
  // A service client's key (M81 T81.13). `client.key_invalid` is one answer
  // for an unknown, a revoked, an expired and a malformed key, on purpose:
  // it must not say which.
  "client.key_invalid": "This service key is not valid.",
  "client.disabled": "This service client is switched off.",
  "client.scope_required": 'This service key was not given the scope "{scope}".',
  "client.address_not_allowed": "This service key may not be used from this address.",
  // The operator's side of the same (`/admin/service-clients`).
  "service_client.not_found": "That service client does not exist.",
  "service_client.key_not_found": "That key does not exist.",
  "service_client.key_taken": "Another service client already has this key.",
  "service_client.scope_unknown": 'No scope "{scope}" is declared here.',
  "service_client.address_invalid": '"{value}" is not an address range (CIDR).',
  "service_client.key_limit":
    "A service client has at most {max} live keys. Revoke one before issuing another.",
  "service_client.expiry_in_past": "A key's expiry must be in the future.",
  // The background queues (D9 of #1470, `/admin/system/queues`).
  "common.temporarily_unavailable":
    "Something we depend on is not answering right now. Please try again in a moment.",
  "system.queues_unavailable": "The queues do not answer right now. Try again shortly.",
  "system.queue_not_found": "There is no queue with that name.",
  "system.job_not_found": "That queue has no such job.",
  "system.job_not_failed": "Only a failed job can be put back on its queue.",
  // Outbound webhooks (#1246, `/admin/webhooks`).
  "webhook.not_found": "That webhook subscription does not exist.",
  "webhook.subscriptions_are_the_instances":
    "Webhook subscriptions are the instance's: they are managed by an operator acting for the instance.",
  "webhook.url_invalid": "That is not a URL a webhook can be sent to.",
  "webhook.url_not_https": "A webhook is sent over https only.",
  "webhook.url_private": "A webhook is not sent to a private, loopback or local host.",
  "webhook.event_unknown": 'No domain event "{event}" is declared here.',
  "webhook.delivery_not_found": "That subscription has no such delivery.",
  "webhook.delivery_pending":
    "That delivery is still to be tried; it can be sent again once it is delivered or has failed.",
  "webhook.subscription_disabled":
    "That subscription is switched off. Switch it on before sending to it.",
  "webhook.secret_rotated_meanwhile":
    "The secret was rotated by somebody else meanwhile. Read the subscription and rotate again if you still mean to.",
  // A broadcast (M81 T81.17, `/admin/broadcasts`).
  "broadcast.instance_only":
    "A broadcast writes to the whole instance's audience. Act in the instance's own organisation to work with broadcasts.",
  "broadcast.audience.all_users.label": "Every customer",
  "broadcast.audience.all_users.description":
    "Every active account that holds no role: customers, and not operators. Whether each can be reached on the channel, and has agreed to a marketing message, is decided per person when the broadcast is sent.",
  "broadcast.audience.with_identity.label": "Accounts known at an identity provider",
  "broadcast.audience.with_identity.description":
    "Every active account that holds no role and has an outside identity at one provider: the people a messenger's bot has met, or a partner's sign-on has brought. Choose the provider.",
  "broadcast.not_found": "That broadcast does not exist.",
  "broadcast.not_a_draft": "This broadcast has been sent and can no longer be changed.",
  "broadcast.not_cancellable": "A broadcast that is {status} cannot be cancelled.",
  "broadcast.status_word.DRAFT": "a draft",
  "broadcast.status_word.QUEUED": "waiting to be sent",
  "broadcast.status_word.SENDING": "being sent",
  "broadcast.status_word.SENT": "sent already",
  "broadcast.status_word.CANCELLED": "cancelled already",
  "broadcast.status_word.FAILED": "failed",
  "broadcast.part.subject": "subject",
  "broadcast.part.buttons": "buttons",
  "broadcast.part.assetId": "picture or file",
  "broadcast.channel_unusable":
    "That channel does not exist, is switched off, or its provider is not available here.",
  "broadcast.audience_unknown": 'No audience "{audience}" is declared here.',
  "broadcast.audience_params_invalid":
    'The audience "{audience}" does not accept these parameters: {reason}.',
  "broadcast.audience_reason.takes_none": "it takes none",
  "broadcast.audience_reason.parameter_unknown": '"{name}" is not one of them',
  "broadcast.audience_reason.provider_required": "no identity provider is chosen",
  "broadcast.audience_reason.provider_unknown": "this instance has no such identity provider",
  "broadcast.class_invalid": "A broadcast is either a service message or marketing.",
  "broadcast.schedule_invalid": "That is not a date and time.",
  "broadcast.default_locale_missing":
    'The content must be written in the default language ("{locale}").',
  "broadcast.locale_not_enabled": 'The language "{locale}" is not enabled here.',
  "broadcast.text_required": 'The content in "{locale}" has no text.',
  "broadcast.subject_required": 'A {kind} message needs a subject, and "{locale}" has none.',
  "broadcast.content_not_for_kind": "This part does not fit: a {kind} message has no {field}.",
  "broadcast.buttons_invalid": "The buttons cannot be sent: {reason}.",
  "broadcast.asset_unknown": "That file does not exist.",
  "broadcast.class_switched_off":
    'Broadcasts of this class are switched off: the notification event "{event}" is disabled.',
  "broadcast.kind_feature_off": "This kind of channel is switched off on this instance.",
  "broadcast.kill_switch": "Metered channels are switched off (kill switch).",
  "broadcast.queue_unavailable":
    "This broadcast could not be queued, so it was not sent and is still a draft. Try again in a moment.",
  "broadcast.service_needs_confirmation":
    "A service message sells nothing and asks no consent. Confirm that this message sells nothing, or choose Marketing.",
};
