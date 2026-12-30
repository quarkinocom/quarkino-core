/**
 * The stability marks of the 1.0 surface review (M75 T75.1): what the review
 * decided, for the parts of the surface that carry no mark of their own.
 *
 * An HTTP operation carries its mark in the OpenAPI document (`x-stability`,
 * set by its route). Its REASON is here, and a test holds the two lists to
 * each other. Env variables and CLI commands are listed one by one, so a new
 * one without a decision fails the cross-check. Features, settings and recipe
 * step kinds are stable unless named here, and a name here must exist.
 */

export type Stability = "stable" | "experimental";

const ASSIST =
  "the suggestion shapes follow a metered provider's models, and no panel has used them in production";
const TRANSLATE =
  "machine translation: the run, review and memory shapes follow a metered provider, and the review flow has had no production use";

/** `METHOD /path` as the inventory spells it → why it is not promised yet. */
const REALTIME =
  "new in M81: the layer's own events (`rt.*`) and its limits will follow the first product that streams";

const IRANIAN_GATEWAYS =
  "new for the Iranian gateways (#157): how a bank posts a payer back, and the page that posts " +
  "a payer to a bank that takes no link. They follow gateways not yet run against live terminals";
const PAYABLE =
  "new in M81: a payment for any module's record. It follows `paymentsApi`, which is experimental until a second product has been built on it";

const DEPOSIT_HISTORY =
  "new in M81: the purchase history. What it says of a payment follows `wallet.deposit.payments`, which is experimental until a second product has read it";

const IDENTITY =
  "new in M81: outside identities and the session hand-off. They follow `identityApi`, which is experimental until the chat-bots module and a second provider have been built on it";

const STOCK =
  "no warehouse has counted with it yet; the first one decides what a counting screen needs (D5 of #1470)";
const CLAIM_DESK =
  "no panel works returns with it yet; the first one decides what its screens need (D6 of #1470)";
const QUEUES =
  "no panel reads it yet; the first one decides what a failed job has to say (D9 of #1470)";
const CHAT_BOTS =
  "new in M81, in an opt-in module, and built from the two messengers' documentation with no live bot: what a delivery carries, and what proves it, is settled against real ones";

const SERVICE_CLIENTS =
  "shipped with M81 and no panel calls it yet; the owner has open questions on step-up for the reads, on organisation-owned clients and on the audit list's view of a client";

const PEOPLE =
  "shipped with #222 and no panel calls it yet; what a module adds to a person's page (`personRelations`, `personSummaries`) may still change its shape";

const DEPARTMENTS =
  "shipped with #181 and no panel calls it yet; the helpdesk (#182) is the first module to route by teams, and what a lead may do there may change what a member row carries";

const HELPDESK_DESK =
  "shipped with #182 C5a and no panel calls it yet; the desk's views, counts and the requester panel will grow with the writes (C5b), mentions and SLA, and what presence says live may still grow with the chat (#183)";

const HELPDESK_LIVE =
  "shipped with #183 D7 and no panel calls it yet; a typing preview of the requester's text (a per-organisation setting) and the widget's own typing route (D3) may still add to what it says";

const HELPDESK_WRITES =
  "shipped with #182 C5b and no panel calls it yet; custom fields, mentions and the realtime edit event are still to come, and the SLA and routing lanes may add to what a move or a status change answers";

const HELPDESK_REQUESTER =
  "new with #182, in an opt-in module, and no storefront calls it yet: what a requester's thread and a guest's link carry follow the first portal built on them";

const HELPDESK_CHAT =
  "the helpdesk's live chat writes (#183 D6) and no panel calls them yet; an accept step for a " +
  "transfer, and the panel's first live chat screen, may change their bodies and answers";
const HELPDESK_ROUTING =
  "shipped with #182 C8 and no panel calls it yet; capacity caps, skills, business hours and the SLA lane may add settings to a team, and the heartbeat's cadence may change with the first live desk";

const HELPDESK_CANNED =
  "shipped with #182 C11 and no panel calls it yet; attachments on a reply and more placeholders may add to a reply's body, and a team's replies may gain an order once the composer's picker is used";

const HELPDESK_GUEST_LINK =
  "shipped with #182 C11 and no panel calls it yet; the answer may gain the delivery's state once the desk shows it, and its limit may change with the first abuse report";
const HELPDESK_WIDGETS =
  "shipped with #183 D2 and no panel or widget calls it yet; an avatar and a launcher image (stored files), proactive rules and a grace window for the signing secret may join, and the config may grow with the first widget the routes of #183 D3 serve";

const HELPDESK_WIDGET_API =
  "shipped with #183 D3 and no widget calls it yet; typing (D7), the reopen window and transfers (D6) and an attachment on the opening message may add to these routes, and a `jwt` widget's token rules (D9) may widen to a key id for an overlap at rotation, and the answers may grow with the first widget embedded on a live site";

const HELPDESK_BANS =
  "shipped with #183 D9 and no panel calls it yet; a ban by email or by account, a ban made from a conversation, and the bulk lift a busy desk asks for may join";

const HELPDESK_OPERATORS =
  "shipped with #183 and no panel calls it yet; a transfer's accept step, skills and a ticket capacity may add to what a row says and to what an operator's limits hold, and a search by name may join once a team outgrows a page";

const BROADCASTS =
  "shipped with M81 and no panel calls it yet; what a broadcast's content may hold, and how its counts outlive the delivery log, may change with the owner's answers to the questions the task put";

const OWN_PASSWORD =
  "new in M81: a customer's own password. What a removal ends and tells, and whether an account no identifier can name may hold one, follow the owner's answers to the questions the task put";

const WEBHOOKS =
  "new after 1.0 (#1246) and no panel calls it yet: what a subscription may name, and how the desk shows its deliveries, follow the first integration that receives them";

const PANEL_GAPS =
  "new after 1.0 (#1470) for the admin panel, which is the only client written against it: the shapes follow what the screens it serves need once they are built";

export const EXPERIMENTAL_ENDPOINTS: Readonly<Record<string, string>> = {
  "GET /admin/cases/documents": PANEL_GAPS,
  "GET /admin/campaigns/{id}": PANEL_GAPS,
  "GET /admin/i18n/translatable": PANEL_GAPS,
  "GET /admin/terms/": PANEL_GAPS,
  "GET /admin/entries/{id}/terms": PANEL_GAPS,
  "PATCH /admin/labels/{id}": PANEL_GAPS,
  "GET /admin/labels/records/{ownerType}/{ownerId}": PANEL_GAPS,
  "GET /admin/commerce/groups/{id}": PANEL_GAPS,
  "GET /admin/commerce/price-lists/{id}": PANEL_GAPS,
  "POST /admin/timeline/{targetType}/{targetId}/nodes": PANEL_GAPS,
  "GET /admin/media/folders": PANEL_GAPS,
  "PATCH /admin/media/{id}": PANEL_GAPS,
  "GET /admin/notifications/deliveries/": PANEL_GAPS,
  "GET /admin/notifications/deliveries/{id}": PANEL_GAPS,
  "GET /admin/audit-logs/{id}": PANEL_GAPS,
  "GET /admin/memberships/": PANEL_GAPS,
  "POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/usage": PANEL_GAPS,
  "GET /admin/privacy/requests": PANEL_GAPS,
  "DELETE /admin/tax/rates/{id}": PANEL_GAPS,
  "DELETE /admin/tax/classes/{id}": PANEL_GAPS,
  "GET /admin/newsletter/subscribers/{id}": PANEL_GAPS,
  "POST /admin/newsletter/subscribers/{id}/unsubscribe": PANEL_GAPS,
  "POST /admin/media/{id}/rescan": PANEL_GAPS,
  "GET /admin/inventory/locations": PANEL_GAPS,
  "POST /admin/inventory/locations": PANEL_GAPS,
  "PATCH /admin/inventory/locations/{id}": PANEL_GAPS,
  "GET /admin/inventory/units/{id}/locations": PANEL_GAPS,
  "GET /admin/orders/drafts/{id}/shipping-options": PANEL_GAPS,
  "GET /admin/fiscal-documents/": PANEL_GAPS,
  "GET /admin/fiscal-documents/{id}": PANEL_GAPS,
  "GET /admin/fiscal-documents/{id}/pdf": PANEL_GAPS,
  "POST /admin/fiscal-documents/{id}/render": PANEL_GAPS,
  "GET /admin/assist/actions": ASSIST,
  "POST /admin/assist/actions/{action}/run": ASSIST,
  "POST /admin/assist/actions/{action}/accept": ASSIST,
  "POST /admin/assist/suggestions/discard": ASSIST,
  "POST /admin/i18n/bulk-translate/": TRANSLATE,
  "POST /admin/i18n/bulk-translate/estimate": TRANSLATE,
  "GET /admin/i18n/bulk-translate/{id}": TRANSLATE,
  "GET /admin/i18n/review/": TRANSLATE,
  "GET /admin/i18n/review/{id}": TRANSLATE,
  "POST /admin/i18n/review/{id}/approve": TRANSLATE,
  "POST /admin/i18n/review/{id}/reject": TRANSLATE,
  "GET /admin/i18n/translation-memory/": TRANSLATE,
  "GET /admin/i18n/translation-memory/savings": TRANSLATE,
  "GET /admin/system/extension-points":
    "it describes the module seams, which the 1.x track (M76–M78) is still shaping",
  "GET /admin/inventory/units": STOCK,
  "GET /admin/inventory/units/{id}/movements": STOCK,
  "GET /admin/shipping/zones/{id}": PANEL_GAPS,
  "GET /admin/shipping/methods/{id}": PANEL_GAPS,
  "GET /admin/shipping/rates/{id}": PANEL_GAPS,
  "GET /admin/shipping/descriptors": PANEL_GAPS,
  "GET /admin/inventory/stocktakes": STOCK,
  "POST /admin/inventory/stocktakes": STOCK,
  "GET /admin/inventory/stocktakes/{id}": STOCK,
  "GET /admin/inventory/stocktakes/{id}/lines": STOCK,
  "PUT /admin/inventory/stocktakes/{id}/counts": STOCK,
  "POST /admin/inventory/stocktakes/{id}/complete": STOCK,
  "POST /admin/inventory/stocktakes/{id}/abandon": STOCK,
  "POST /admin/claims/": CLAIM_DESK,
  "GET /admin/claims/reasons": CLAIM_DESK,
  "POST /admin/claims/reasons": CLAIM_DESK,
  "PATCH /admin/claims/reasons/{key}": CLAIM_DESK,
  "DELETE /admin/claims/reasons/{key}": CLAIM_DESK,
  "GET /admin/system/queues": QUEUES,
  "GET /admin/system/queues/{queue}/failed": QUEUES,
  "POST /admin/system/queues/{queue}/failed/{jobId}/retry": QUEUES,
  "POST /webhooks/carrier/{providerKey}":
    "no carrier is wired to it yet; the first real provider decides its payload",
  "GET /admin/chat-bots/updates": CHAT_BOTS,
  "POST /admin/chat-bots/channels/{channelId}/webhook": CHAT_BOTS,
  "POST /admin/chat-bots/updates/{id}/retry": CHAT_BOTS,
  "POST /admin/chat-bots/updates/{id}/settle": CHAT_BOTS,
  "POST /webhooks/chat/{channelId}": CHAT_BOTS,
  "POST /webhooks/chat/{channelId}/{proof}": CHAT_BOTS,
  "POST /auth/handoff": IDENTITY,
  "GET /me/identities": IDENTITY,
  "DELETE /me/identities/{provider}": IDENTITY,
  "DELETE /admin/users/{id}/identities/{provider}": IDENTITY,
  "GET /me/security/": OWN_PASSWORD,
  "PUT /me/security/password": OWN_PASSWORD,
  "DELETE /me/security/password": OWN_PASSWORD,
  "GET /payments/methods": PAYABLE,
  "GET /payments/return/{providerKey}": PAYABLE,
  "POST /payments/return/{providerKey}": IRANIAN_GATEWAYS,
  "GET /payments/redirect/{providerKey}": IRANIAN_GATEWAYS,
  "POST /me/payments/": PAYABLE,
  "GET /me/payments/": PAYABLE,
  "GET /me/payments/{id}": PAYABLE,
  "POST /me/payments/{id}/receipt/upload": PAYABLE,
  "POST /me/payments/{id}/receipt": PAYABLE,
  "POST /me/payments/{id}/cancel": PAYABLE,
  "GET /me/wallets/{id}/deposits": DEPOSIT_HISTORY,
  "GET /me/wallets/{id}/deposits/{depositId}": DEPOSIT_HISTORY,
  "GET /admin/wallet/deposits/": DEPOSIT_HISTORY,
  "GET /admin/wallet/deposits/count": DEPOSIT_HISTORY,
  "GET /admin/wallet/deposits/{id}": DEPOSIT_HISTORY,
  "GET /admin/audit-logs/actions":
    "new with #222 and no panel calls it yet; how the actions are grouped may change with the log's filter",
  "GET /admin/broadcasts/": BROADCASTS,
  "POST /admin/broadcasts/": BROADCASTS,
  "GET /admin/broadcasts/{id}": BROADCASTS,
  "PATCH /admin/broadcasts/{id}": BROADCASTS,
  "DELETE /admin/broadcasts/{id}": BROADCASTS,
  "GET /admin/broadcasts/{id}/message": BROADCASTS,
  "POST /admin/broadcasts/{id}/preview": BROADCASTS,
  "POST /admin/broadcasts/{id}/send": BROADCASTS,
  "POST /admin/broadcasts/{id}/cancel": BROADCASTS,
  "GET /admin/broadcasts/{id}/deliveries": BROADCASTS,
  "GET /admin/webhooks/": WEBHOOKS,
  "POST /admin/webhooks/": WEBHOOKS,
  "GET /admin/webhooks/{id}": WEBHOOKS,
  "PATCH /admin/webhooks/{id}": WEBHOOKS,
  "DELETE /admin/webhooks/{id}": WEBHOOKS,
  "GET /admin/webhooks/{id}/deliveries": WEBHOOKS,
  "GET /admin/webhooks/events": WEBHOOKS,
  "POST /admin/webhooks/{id}/deliveries/{deliveryId}/resend": WEBHOOKS,
  "POST /admin/webhooks/{id}/rotate-secret": WEBHOOKS,
  "POST /admin/webhooks/{id}/test": WEBHOOKS,
  "GET /admin/service-clients/": SERVICE_CLIENTS,
  "POST /admin/service-clients/": SERVICE_CLIENTS,
  "GET /admin/service-clients/{id}": SERVICE_CLIENTS,
  "PATCH /admin/service-clients/{id}": SERVICE_CLIENTS,
  "POST /admin/service-clients/{id}/keys": SERVICE_CLIENTS,
  "DELETE /admin/service-clients/{id}/keys/{keyId}": SERVICE_CLIENTS,
  "GET /admin/people/": PEOPLE,
  "GET /admin/people/{id}": PEOPLE,
  "GET /admin/departments/": DEPARTMENTS,
  "POST /admin/departments/": DEPARTMENTS,
  "GET /admin/departments/{id}": DEPARTMENTS,
  "PATCH /admin/departments/{id}": DEPARTMENTS,
  "DELETE /admin/departments/{id}": DEPARTMENTS,
  "GET /admin/departments/{id}/members": DEPARTMENTS,
  "POST /admin/departments/{id}/members": DEPARTMENTS,
  "PATCH /admin/departments/{id}/members/{userId}": DEPARTMENTS,
  "DELETE /admin/departments/{id}/members/{userId}": DEPARTMENTS,
  "GET /admin/helpdesk/conversations": HELPDESK_DESK,
  "GET /admin/helpdesk/conversations/counts": HELPDESK_DESK,
  "GET /admin/helpdesk/conversations/{id}": HELPDESK_DESK,
  "GET /admin/helpdesk/conversations/{id}/messages": HELPDESK_DESK,
  "GET /admin/helpdesk/conversations/{id}/attachments/{attachmentId}/link": HELPDESK_DESK,
  "POST /admin/helpdesk/conversations/{id}/receipts": HELPDESK_DESK,
  "POST /admin/helpdesk/conversations/{id}/presence": HELPDESK_DESK,
  "POST /admin/helpdesk/conversations/{id}/typing": HELPDESK_LIVE,
  "POST /admin/helpdesk/conversations/{id}/messages": HELPDESK_WRITES,
  "POST /admin/helpdesk/conversations/{id}/attachments": HELPDESK_WRITES,
  "PATCH /admin/helpdesk/conversations/{id}/messages/{mid}": HELPDESK_WRITES,
  "POST /admin/helpdesk/conversations/{id}/messages/{mid}/redact": HELPDESK_WRITES,
  "POST /admin/helpdesk/conversations/{id}/claim": HELPDESK_WRITES,
  "POST /admin/helpdesk/conversations/{id}/release": HELPDESK_WRITES,
  "POST /admin/helpdesk/conversations/{id}/assign": HELPDESK_WRITES,
  "PATCH /admin/helpdesk/conversations/{id}": HELPDESK_WRITES,
  "POST /admin/helpdesk/conversations/{id}/participants": HELPDESK_WRITES,
  "DELETE /admin/helpdesk/conversations/{id}/participants": HELPDESK_WRITES,
  "POST /admin/helpdesk/conversations/{id}/spam": HELPDESK_WRITES,
  "POST /admin/helpdesk/conversations/bulk": HELPDESK_WRITES,
  "POST /admin/helpdesk/tickets": HELPDESK_WRITES,
  "PATCH /admin/helpdesk/tickets/{conversationId}": HELPDESK_WRITES,
  "GET /admin/helpdesk/me": HELPDESK_ROUTING,
  "PUT /admin/helpdesk/me/status": HELPDESK_ROUTING,
  "POST /admin/helpdesk/me/heartbeat": HELPDESK_ROUTING,
  "GET /admin/helpdesk/departments/{id}/settings": HELPDESK_ROUTING,
  "PUT /admin/helpdesk/departments/{id}/settings": HELPDESK_ROUTING,
  "GET /admin/helpdesk/canned-replies": HELPDESK_CANNED,
  "POST /admin/helpdesk/canned-replies": HELPDESK_CANNED,
  "PATCH /admin/helpdesk/canned-replies/{id}": HELPDESK_CANNED,
  "DELETE /admin/helpdesk/canned-replies/{id}": HELPDESK_CANNED,
  "POST /admin/helpdesk/tickets/{conversationId}/guest-link": HELPDESK_GUEST_LINK,
  "GET /admin/helpdesk/widgets": HELPDESK_WIDGETS,
  "POST /admin/helpdesk/widgets": HELPDESK_WIDGETS,
  "GET /admin/helpdesk/widgets/{id}": HELPDESK_WIDGETS,
  "PATCH /admin/helpdesk/widgets/{id}": HELPDESK_WIDGETS,
  "DELETE /admin/helpdesk/widgets/{id}": HELPDESK_WIDGETS,
  "POST /admin/helpdesk/widgets/{id}/rotate-secret": HELPDESK_WIDGETS,
  "POST /admin/helpdesk/conversations/{id}/end": HELPDESK_CHAT,
  "POST /admin/helpdesk/conversations/{id}/transfer": HELPDESK_CHAT,
  "POST /admin/helpdesk/conversations/{id}/convert-to-ticket": HELPDESK_CHAT,
  "GET /admin/helpdesk/bans": HELPDESK_BANS,
  "POST /admin/helpdesk/bans": HELPDESK_BANS,
  "DELETE /admin/helpdesk/bans/{id}": HELPDESK_BANS,
  "GET /admin/helpdesk/departments": HELPDESK_OPERATORS,
  "GET /admin/helpdesk/operators": HELPDESK_OPERATORS,
  "PUT /admin/helpdesk/operators/{userId}/chat-limit": HELPDESK_OPERATORS,

  "GET /me/helpdesk/tickets": HELPDESK_REQUESTER,
  "POST /me/helpdesk/tickets": HELPDESK_REQUESTER,
  "GET /me/helpdesk/tickets/{id}": HELPDESK_REQUESTER,
  "GET /me/helpdesk/tickets/{id}/messages": HELPDESK_REQUESTER,
  "POST /me/helpdesk/tickets/{id}/messages": HELPDESK_REQUESTER,
  "POST /me/helpdesk/tickets/{id}/receipts": HELPDESK_REQUESTER,
  "POST /me/helpdesk/tickets/{id}/solve": HELPDESK_REQUESTER,
  "POST /me/helpdesk/tickets/{id}/attachments": HELPDESK_REQUESTER,
  "GET /me/helpdesk/attachments/{id}/link": HELPDESK_REQUESTER,
  "POST /helpdesk/tickets": HELPDESK_REQUESTER,
  "GET /helpdesk/guest/tickets/current": HELPDESK_REQUESTER,
  "GET /helpdesk/guest/tickets/current/messages": HELPDESK_REQUESTER,
  "POST /helpdesk/guest/tickets/current/messages": HELPDESK_REQUESTER,
  "POST /helpdesk/guest/tickets/current/receipts": HELPDESK_REQUESTER,
  "GET /helpdesk/guest/attachments/{id}/link": HELPDESK_REQUESTER,
  "GET /helpdesk/widgets/{key}": HELPDESK_WIDGET_API,
  "POST /helpdesk/widgets/{key}/visitors": HELPDESK_WIDGET_API,
  "GET /helpdesk/widgets/{key}/conversations": HELPDESK_WIDGET_API,
  "POST /helpdesk/widgets/{key}/conversations": HELPDESK_WIDGET_API,
  "GET /helpdesk/widgets/{key}/conversations/{id}": HELPDESK_WIDGET_API,
  "GET /helpdesk/widgets/{key}/conversations/{id}/messages": HELPDESK_WIDGET_API,
  "POST /helpdesk/widgets/{key}/conversations/{id}/messages": HELPDESK_WIDGET_API,
  "POST /helpdesk/widgets/{key}/conversations/{id}/receipts": HELPDESK_WIDGET_API,
  "POST /helpdesk/widgets/{key}/conversations/{id}/typing": HELPDESK_WIDGET_API,
  "POST /helpdesk/widgets/{key}/conversations/{id}/end": HELPDESK_WIDGET_API,
  "POST /helpdesk/widgets/{key}/conversations/{id}/rating": HELPDESK_WIDGET_API,
  "POST /helpdesk/widgets/{key}/conversations/{id}/transcript": HELPDESK_WIDGET_API,
  "POST /helpdesk/widgets/{key}/conversations/{id}/attachments": HELPDESK_WIDGET_API,
  "GET /helpdesk/widgets/{key}/attachments/{id}/link": HELPDESK_WIDGET_API,
  "POST /helpdesk/widgets/{key}/realtime-tickets": HELPDESK_WIDGET_API,
  "GET /realtime/sse": REALTIME,
  "GET /realtime/probe": REALTIME,
  "GET /admin/realtime/":
    "shipped with M81 and no panel calls it yet; which figures an operator needs, and their names, will follow the first instance that runs live connections in production",
  "GET /realtime/topics/{topic}/events": REALTIME,
  "GET /realtime/ws": REALTIME,
  "POST /realtime/tickets": REALTIME,
  "GET /catalog/products/{slug}/variant":
    "shipped with M79 and no storefront reads it yet; its answer for a retired or sold-out choice may change with the first one that does",
};

export interface Mark {
  stability: Stability;
  /** One line: what it is for an operator, or why it is not promised. */
  note: string;
}

const stable = (note: string): Mark => ({ stability: "stable", note });
const experimental = (note: string): Mark => ({ stability: "experimental", note });

/** Every variable of `src/config/env.schema.ts`. */
export const ENV: Readonly<Record<string, Mark>> = {
  NODE_ENV: stable("development, test or production"),
  PORT: stable("the port the API listens on"),
  LOG_LEVEL: stable("the logger's level"),
  TRUST_PROXY: stable("whether forwarded headers are believed"),
  DOCS_ENABLED: stable("serves the OpenAPI document and its UI"),
  EXPOSE_VERSION: stable("whether public answers carry the version"),
  METRICS_TOKEN: experimental(
    "turns GET /metrics on: the series it serves are new and may be renamed in the 1.x track",
  ),
  QUARKINO_MODULES: experimental(
    "the module selection: the set of modules and their ids are still moving in the 1.x track",
  ),
  QUARKINO_LOCALES_DIR: experimental(
    "an extra catalogue directory: the format of a third-party catalogue is not promised",
  ),
  JWT_SECRET: stable("signs access and refresh tokens"),
  COOKIE_SECRET: stable("signs cookies"),
  ACCESS_TOKEN_TTL: stable("the access token's lifetime"),
  REFRESH_TOKEN_TTL: stable("the refresh token's lifetime"),
  COOKIE_DOMAIN: stable("the cookies' domain"),
  COOKIE_SAMESITE: stable("the cookies' SameSite attribute"),
  OTP_PEPPER: stable("peppers one-time codes at rest"),
  ENCRYPTION_KEY: stable("the secret box's key"),
  SMS_TEST_NUMBERS: experimental(
    "test phone numbers with a fixed sign-in code, for a stage; refused in production, and its use on a stage is still for the maintainer to settle",
  ),
  CORS_ORIGIN: stable("the origins allowed to call with credentials"),
  PUBLIC_APP_URL: stable("the API's public address"),
  ADMIN_APP_URL: stable("the admin panel's public address, where the reset link lands"),
  PUBLIC_WEB_URL: stable("the storefront's public address"),
  EMAIL_REPLY_TO: stable("the Reply-To of outgoing mail"),
  DATABASE_URL: stable("Postgres"),
  REDIS_URL: stable("Redis"),
  DATABASE_STATEMENT_TIMEOUT_SECONDS: experimental(
    "new in #292: the default will follow the first instances that run with it",
  ),
  DATABASE_WORKER_STATEMENT_TIMEOUT_SECONDS: experimental(
    "new in #292: the default will follow the first instances that run with it",
  ),
  DATABASE_LOCK_TIMEOUT_SECONDS: experimental(
    "new in #292: the default will follow the first instances that run with it",
  ),
  DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_SECONDS: experimental(
    "new in #292: the default will follow the first instances that run with it",
  ),
  RATE_LIMIT_MAX: stable("the base of the rate-limit tiers"),
  EXPECTED_INSTANCES: stable("how many API processes share the limits"),
  SHUTDOWN_GRACE_SECONDS: experimental(
    "new in M81: how long a process gives itself to close; the default and what is waited for will follow the first deploys that carry live connections",
  ),
  GOOGLE_CLIENT_ID: stable("Google sign-in"),
  SMTP_HOST: stable("outgoing mail"),
  SMTP_PORT: stable("outgoing mail"),
  SMTP_USER: stable("outgoing mail"),
  SMTP_PASS: stable("outgoing mail"),
  EMAIL_FROM: stable("the From of outgoing mail"),
  S3_ENDPOINT: stable("object storage"),
  S3_REGION: stable("object storage"),
  S3_BUCKET: stable("object storage"),
  S3_ACCESS_KEY_ID: stable("object storage"),
  S3_SECRET_ACCESS_KEY: stable("object storage"),
  S3_FORCE_PATH_STYLE: stable("object storage"),
  S3_PUBLIC_BASE_URL: stable("where stored files are read from"),
  S3_PUBLIC: stable("whether the bucket is readable by anybody with a URL"),
  S3_UPLOAD_URL: stable("where browsers upload to"),
  MEDIA_STORAGE_MODE: stable("object storage or the local disk"),
  MEDIA_LOCAL_ROOT: stable("the local disk's directory"),
  MEDIA_LOCAL_PUBLIC_BASE_URL: stable("where local files are read from"),
  STRIPE_SECRET_KEY: stable("Stripe"),
  STRIPE_PUBLISHABLE_KEY: stable("Stripe"),
  STRIPE_WEBHOOK_SECRET: stable("Stripe"),
};

/** Every command of `src/cli/run.ts`: its name, flags and exit codes. */
export const CLI: Readonly<Record<string, Mark>> = {
  install: stable("a first installation"),
  preflight: stable("what an install or an upgrade would refuse, before it runs"),
  upgrade: stable("migrations and data sync for a new version"),
  "data:sync": stable("the reference data of the enabled modules"),
  recipe: stable("list, plan, apply and remove recipes"),
  version: stable("the build's version"),
  "secrets:bootstrap": stable("generates the instance's secrets"),
  doctor: experimental("new in M75: the checks and their wording will follow the rc rehearsal"),
  events: experimental("new in M75: the listing's columns will follow the rc rehearsal"),
  account: experimental("new for #190: its words will follow the first operators who need it"),
  "division-pack": experimental(
    "new with the division packs: its lines will follow the panel's Packs tab as it settles",
  ),
  media: experimental(
    "new: `clean-svg` rewrites stored SVG files; its lines will follow the first runs",
  ),
};

/** Feature keys that are not promised. Every other feature key is stable. */
export const EXPERIMENTAL_FEATURES: Readonly<Record<string, string>> = {
  content_automation: "switches the machine-translation and assist operations above",
  image_description: "gates an assist action that follows a metered provider's models",
};

/** Setting keys that are not promised. Every other setting key is stable. */
export const EXPERIMENTAL_SETTINGS: Readonly<Record<string, string>> = {
  translation_review_required: "configures the machine-translation review flow above",
};

/** Recipe step kinds that are not promised. Every other kind of schema 1 is stable. */
export const EXPERIMENTAL_RECIPE_KINDS: Readonly<Record<string, string>> = {};
