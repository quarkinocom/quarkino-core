# #1246 — Webhook subscriptions to domain events (design)

> **Approved by the owner on 2026-10-14, as recommended**: the whole design (W1–W10) and its tasks
> (T1–T8), built now, on a branch and a merge request of its own. The four questions and their
> answers are kept below.

## Recap

**From:** the core receives webhooks (payment, carrier, notification providers) and sends none. An
accounting system, an ERP or a fulfilment partner that wants to follow an instance has to poll, or
a project writes a module for it.
**To:** an operator subscribes a URL to domain events; each event is delivered to it signed, retried
with backoff for about three days, logged, and re-sendable by hand.
**Effort:** L (about four days, eight tasks below) · **Deps:** M76 T76.3 (the outbox), #1245 (the
replay handle, done).

## Measured, 2026-10-14 (at `7dc88f7cd`)

| What the feature stands on       | Where                                                                                                                                                                                                                   |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The outbox, written in the fact  | `DomainEventOutbox` (`prisma/schema/kernel/events.prisma`), written by `emit` (`src/services/events/emit.ts:18`)                                                                                                        |
| The dispatcher                   | `dispatchPending` (`src/services/events/dispatch.ts:63`): claims rows `FOR UPDATE SKIP LOCKED`, one job per enabled handler (`:75`), stamps the row in the same transaction                                             |
| A payload is ids, never a person | `NEVER_IN_A_PAYLOAD` and `assertDomainEvent` (`src/services/events/define.ts`): no credential, no email, phone, name, address or IP, at any depth                                                                       |
| The events there are             | eight: `commerce.order.placed`, `commerce.order.stateChanged`, `content.entry.published`, `engagement.form.submitted`, `kernel.user.registered`, `kernel.user.absorbed`, `wallet.entry.appended`, `wallet.hold.expired` |
| Which carry an organisation      | four (`organizationId` in the two commerce payloads, the content one and the engagement one); the two kernel and two wallet events carry none                                                                           |
| Outbox rows are pruned           | the retention sweep, from `dispatchedAt` (`src/services/retention/registry.ts:225`): a delivery cannot read its event back from the outbox days later                                                                   |
| The way out of the process       | `safeFetch` (`src/lib/http/safe-fetch.ts:200`): POST with a body, the address judged inside the socket's own lookup on every hop, `maxRedirects` settable                                                               |
| A URL checked when it is written | `assertDeliverableEndpoint` (`src/services/export/destinations/endpoint.ts:103`): `https:` only, no private, loopback or link-local literal or name                                                                     |
| A secret at rest                 | `encryptSecret` / `decryptSecret` (`src/lib/crypto/secret-box.ts:45`)                                                                                                                                                   |
| Telling ops a delivery died      | `system.event_delivery_failed` (`src/services/notifications/events/ops.events.ts:509`); the replay handle `retryDeadDeliveries` (`src/services/events/dead.ts:78`)                                                      |

Nothing models a subscription or an outbound delivery. No handler sends HTTP.

## How others do it **[cited]**

| Topic        | Standard Webhooks                                                                                        | Stripe                                                              | GitHub                                                        |
| ------------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------- |
| Signature    | `webhook-signature: v1,<base64 HMAC-SHA256>` over `id.timestamp.body`; several, space-separated          | `Stripe-Signature: t=…,v1=<hex HMAC-SHA256>` over `timestamp.body`  | `X-Hub-Signature-256: sha256=<hex HMAC-SHA256>` over the body |
| Replay guard | `webhook-timestamp`, signed; tolerance is the receiver's                                                 | the signed `t`; libraries default to five minutes                   | none: no timestamp is signed                                  |
| Secret       | 24–64 random bytes, base64, `whsec_` prefix                                                              | `whsec_…` per endpoint                                              | operator-chosen                                               |
| Rotation     | several signatures in one header                                                                         | the old secret kept up to 24 hours; one signature per active secret | —                                                             |
| Retries      | exponential with jitter over about three days: now, 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 14 h, 20 h, 24 h | up to three days, exponential, in live mode                         | none automatic; redeliver by hand within three days           |
| Success      | any 2xx; a 3xx is a failure (no redirect followed); 410 disables the endpoint                            | 2xx; a 3xx is a failure                                             | 2xx within 10 s                                               |
| Ordering     | —                                                                                                        | not guaranteed; dedupe on the event id                              | —                                                             |
| SSRF         | send through a proxy that blocks internal addresses                                                      | publicly accessible HTTPS only                                      | —                                                             |

Sources: the Standard Webhooks specification
(github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md); Stripe,
"Receive Stripe events in your webhook endpoint" (docs.stripe.com/webhooks); GitHub, "Validating
webhook deliveries", "Handling failed webhook deliveries" and "Redelivering webhooks"
(docs.github.com/en/webhooks).

## Decisions

**W1 — The wire format is Standard Webhooks, v1 (HMAC-SHA256).** Three headers, `webhook-id`,
`webhook-timestamp`, `webhook-signature`; the body
`{ "type": "<event key>", "timestamp": "<occurredAt>", "data": <the event's payload> }`. It is the
one of the three with a written specification, a signed timestamp (GitHub's has none, so a captured
request replays forever), and verification libraries a receiver can take off the shelf instead of
copying ours. Signing is ten lines of `node:crypto`; no dependency.

**W2 — `webhook-id` is the event, not the attempt.** The outbox row's id: the same on every retry,
on a manual re-send, and to every subscription, so a receiver dedupes on it (the specification's
and Stripe's advice). The timestamp and the signature are new on each attempt, as Stripe does.

**W3 — The payload is the event's own, thin.** It is already ids and the minimum fields by
construction (`NEVER_IN_A_PAYLOAD`), so nothing personal leaves the instance; a receiver calls back
with its own credentials (a service client, D-008) for detail and sees what it may see. **What this
makes of an event:** its payload schema becomes a contract with a stranger. Changing one is a
breaking change to every receiver, and the event's `since` is already the version that promises it.
Recommendation: list the subscribable events in the API document (a `GET /admin/webhooks/events`
with key, description, `since` and schema) and hold their schemas to `spec:diff`, so a narrowed
payload fails the gate as a narrowed response does.

**W4 — Deliveries are made where the outbox is dispatched, as rows.** In the dispatcher's own
transaction, beside its handler jobs: one `WebhookDelivery` row per enabled subscription to the
event (an `INSERT … SELECT`, unique on outbox row and subscription), holding a copy of the payload,
because the outbox row is pruned once dispatched. Then a send job per row, its job id the row's.
The alternative, a handler per event contributed by a webhooks unit, needs a unit that knows every
other unit's events at composition time, and turns a row an operator writes into a handler; the
row is simpler and keeps "exactly when its data committed" for free.

**W5 — Retries follow the specification's schedule, the row is the truth.** Ten attempts over about
three days, the delays of Standard Webhooks with jitter, as a BullMQ custom backoff. Each attempt
writes the row: status, attempt count, next attempt, the response's status code, the first line of
an error. A 2xx is delivered; anything else, a timeout or a 3xx (`safeFetch` never follows a
redirect on a POST) is a failure. A 410 disables the subscription and stops. A `Retry-After` on 429
or 503 is honoured: the wait is at least what it asks, and never more than a day. Past the last attempt the row is `FAILED`.

**W6 — A subscription that keeps failing is switched off, and ops are told.** When every delivery
to a subscription has failed for three days (no 2xx since), it is disabled and
`webhook_subscription.disabled` is sent, the way `system.event_delivery_failed` is. Enabling
it again is the operator's. Without this an endpoint that went away holds a retry schedule per
event, forever.

**W7 — The URL is refused twice.** When written, by the export endpoint's rule (`https:` only, no
private, loopback or local name), so the operator hears it at once; when sent, by `safeFetch`, which
judges the resolved address inside the socket's lookup, so a name that rebinds to a private address
after it was saved is still refused. A delivery refused by policy is not retried (`isPolicyRefusal`).
No "allow private network" flag in the first cut.

**W8 — A secret per subscription, generated, shown once.** `whsec_` and 32 random bytes in base64,
stored with `encryptSecret`, returned in the response that creates it and the one that rotates it,
never read back. Rotating keeps the previous secret signing beside the new one for 24 hours (two
signatures in the header, as Stripe and the specification do), then drops it.

**W9 — The operator's surface.** Under `/admin/webhooks`: list, create, read, change (URL, events,
enabled, description), delete; rotate the secret; send a test event; list a subscription's
deliveries (the list contract); re-send one delivery. Its own permissions (`webhooks.view`,
`webhooks.manage`), audit actions appended (created, changed, deleted, secret rotated, re-sent), its
retention entry for deliveries (30 days from when each was made, past the three days of its retries), and the feature flag `webhooks`
off by default.

**W10 — A subscription is the instance's.** Four of the eight events carry no organisation, and a
subscription made in an organisation that received every organisation's orders would be the leak
#1448 closed for field definitions. So the routes require speaking for the instance
(`assertSpeaksForTheInstance`, `src/services/authz/org-reach.ts`), and an organisation-scoped
subscription, filtered on the payload's `organizationId` and offered only the events that carry one,
is a later step if a project asks for it.

## The owner's answers (2026-10-14)

1. **The design (W1–W10) and its size (L, T1–T8)?** Approved, whole; not the smaller cut.
2. **W3: do the event payloads become a published contract held by `spec:diff`?** Yes.
3. **W10: subscriptions are the instance's in the first cut?** Yes.
4. **When?** Now, on its own branch and merge request, after the backlog lane's merge request.

## Tasks

| Task | What                                                                                                                        | Size |
| ---- | --------------------------------------------------------------------------------------------------------------------------- | ---- |
| T1   | `WebhookSubscription`, `WebhookDelivery`: models, migration, upgrade note, the nine registries a new model owes, retention  | M    |
| T2   | Signing (W1, W2, W8): `webhook-*` headers, `whsec_` secrets, rotation window; tests against the specification's own vectors | S    |
| T3   | Delivery rows in the dispatcher's transaction (W4); the send worker through `safeFetch` (W5, W7)                            | M    |
| T4   | The retry schedule, 410, `Retry-After`, the switch-off and its ops notice (W5, W6)                                          | S    |
| T5   | Admin routes for subscriptions, permissions, audit, feature flag, the URL check at write time (W7, W9, W10)                 | M    |
| T6   | Deliveries list, re-send, rotate, test event (W9)                                                                           | S    |
| T7   | The event catalogue route and the payload schemas under `spec:diff` (W3), if question 2 is yes                              | S    |
| T8   | `docs/webhooks.md`: the receiver's side, verification in a few lines, the retry schedule, a scenario test end to end        | S    |

## Not in this

- Ed25519 signatures (`v1a`): the specification's asymmetric option. Additive later.
- Ordering. Events are delivered at least once and in no promised order, as Stripe says of its own;
  a receiver orders by the `timestamp` and the ids.
- Per-organisation subscriptions (W10), a delivery proxy (the specification's suggestion; `safeFetch`
  is the boundary here), and payloads with more than ids.
