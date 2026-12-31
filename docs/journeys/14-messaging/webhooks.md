# Outbound webhooks

Another system (the accounting, a warehouse, a site) wants to know when something happens. An operator gives its address and the events; the instance posts each one, signed, and keeps trying for three days.

## Who, and what must be true first

- The feature `webhooks`; while it is off every address here answers 404 `feature.not_found`.
- **Operator** "Webhooks": `webhooks.list`, `.view`, `.create`, `.edit`, `.destroy`. Developer and super-admin only, **speaking for the instance**: else 403 `webhook.subscriptions_are_the_instances`.
- **Every write** asks a fresh [step-up](../01-access/password-and-step-up.md), whatever the administrators' policy.
- The receiver: https, a public host, and code that checks the signature ([webhooks](../../webhooks.md)).

## The map

```mermaid
flowchart TD
  H["A domain event is committed"] --> O["Outbox, same transaction"]
  O --> S{"Subscriptions that want it, enabled, feature on"}
  S -->|"none"| X["No row: missed for good"]
  S -->|"each"| D["PENDING delivery"]
  D --> P["POST, signed, 15 s, no redirects"]
  P -->|"2xx"| OK["DELIVERED"]
  P -->|"410"| GONE["Subscription off: gone"]
  P -->|"anything else"| R{"Tries left of 10?"}
  R -->|"yes"| W["5 s, 5 m, 30 m, 2 h, 5 h, 10 h, 14 h, 20 h, 24 h"]
  W --> P
  R -->|"no"| F["FAILED"]
  F -->|"failing for 3 days"| OFF["Subscription off: failing"]
```

## Journeys

### J1. An operator connects the accounting

1. `GET /admin/webhooks/events` → each declared event's key and description. A group of check boxes.
2. `POST /admin/webhooks/` `{url, description, events}` after step-up → 201 with the secret, **once**, marked not to be cached.
3. They paste the secret into the accounting, and press "I have stored it".
4. `POST /admin/webhooks/{id}/test` → a delivery of `webhook.test` with `{subscriptionId}`.
5. `GET /admin/webhooks/{id}/deliveries` → its status and what the receiver answered.

**Result.** From now on, each chosen event.

**A shop's front end that keeps rendered pages** subscribes the same way, to the events that say a
page moved: an entry published, unpublished, updated (with the slug it had, when that changed) or
trashed, each with its type key, slug and locale. So are a picture changed in the library and a rebuild of its sizes. The list and when each is stated are in
[`docs/webhooks.md`](../../webhooks.md#the-events-a-storefront-rebuilds-on). It filters on
`organizationId`: a subscription receives every organisation's events.

**If, and else.**

| What is different                               | Answer                                                      | What the person sees                 | What next         |
| ----------------------------------------------- | ----------------------------------------------------------- | ------------------------------------ | ----------------- |
| Not an address / http / a private or local host | 422 `webhook.url_invalid` / `url_not_https` / `url_private` | Under the address                    | —                 |
| An event nobody declares                        | 422 `webhook.event_unknown` with its key                    | A module was switched off meanwhile  | Reload the list   |
| More than 50 events, address over 2 048         | 400                                                         | —                                    | Two subscriptions |
| No fresh step-up                                | 403 with the step-up code                                   | The password sheet; the form is kept | Confirm, repeat   |
| They closed the window before copying           | The secret cannot be read again                             | —                                    | Rotate (J3)       |
| Second click                                    | Two subscriptions: nothing is unique                        | Each event twice, with two secrets   | Delete one        |
| The network died after "Save"                   | Unknown, and the secret is lost                             | It is in the list                    | Rotate            |
| The host resolves to a private address later    | Each delivery closes `FAILED` by policy                     | In the log                           | —                 |
| Test on a switched-off one                      | 409 `webhook.subscription_disabled`                         | —                                    | Switch on first   |

**What else changes.** Audit with the **host** only. **Order and time.** Events from before are not sent. **Can it be taken back.** Delete.

### J2. A receiver was down over the weekend

1. Monday: the mail "a webhook was switched off" to the operations addresses.
2. `GET /admin/webhooks/` (search by address or description) → `enabled: false`, `disabledReason: "failing"`, `failingSince`, `lastSuccessAt`. `GET /admin/webhooks/{id}` for the one.
3. The receiver is repaired. `PATCH /admin/webhooks/{id}` `{enabled: true}` → reason and `failingSince` cleared.
4. `POST …/test` → `DELIVERED`.
5. `GET /admin/webhooks/{id}/deliveries` (by status, date) → the `FAILED` ones, and for each `POST …/deliveries/{deliveryId}/resend`.

**Result.** The kept ones arrive, each under its **old** message id, so a receiver that keeps ids drops what it had.

**If, and else.**

| What is different                           | Answer                                                 | What the person sees | What next                                                  |
| ------------------------------------------- | ------------------------------------------------------ | -------------------- | ---------------------------------------------------------- |
| Resending one that still waits              | 409 `webhook.delivery_pending`                         | —                    | Wait                                                       |
| Subscription off                            | 409 `webhook.subscription_disabled`                    | —                    | Switch on first                                            |
| Unknown / purged after 30 days              | 404 `webhook.delivery_not_found` / `webhook.not_found` | —                    | —                                                          |
| Events between "off" and "on"               | **No rows were written**                               | A gap nobody sees    | **Dead end**: the receiver must read the API for that time |
| Two hundred failed                          | One call each; no "resend all"                         | Two hundred clicks   | A script                                                   |
| The receiver answers 429 or 503 with a wait | Obeyed, up to 24 h                                     | —                    | —                                                          |
| It answers 410 once                         | Off at once, `gone`                                    | —                    | Switch on                                                  |
| It answers 301                              | A failure: redirects are not followed                  | "301" in the log     | Correct the address                                        |
| It answers 200 after 20 s                   | A failure at 15 s; it has it, and gets it again        | —                    | Answer first, work later                                   |
| The queue lost a job                        | The sweep takes up what is overdue by two minutes      | —                    | —                                                          |

**What else changes.** Audit; `resends` + 1. **Order and time.** No promise of order between events; ids and times let a receiver sort. **Can it be taken back.** No.

### J3. The secret may have leaked

1. `POST /admin/webhooks/{id}/rotate-secret` → the new secret, once; for 24 hours **both** sign, as two signatures in one header.
2. They change the receiver. Or, if the leak is certain: the same call with `expirePrevious`.

**Result.** No event is lost in the change.

**If, and else.** Two operators rotate at once: 409 `webhook.secret_rotated_meanwhile`; the second must not hand out what it did not get. A second rotation inside the overlap ends the oldest. Window closed early: rotate again. Retries are signed at each try, with what holds then.

**What else changes.** Audit. `previousSecretExpiresAt`. **Order and time.** 24 h. **Can it be taken back.** No.

### J4. The accounting is given up

1. `PATCH /admin/webhooks/{id}` `{enabled: false}`, or `{events, url, description}` to change it; or `DELETE /admin/webhooks/{id}`.

**Result.** Off: waiting deliveries close `FAILED`. Deleted: the log goes too.

**If, and else.** Delete twice: 404. Switched off by hand: `disabledReason` is null, which is how "a person did it" reads. A new address with the same secret: the old host knew the secret; rotate. The feature switched off: rows close, events are missed, and nothing on the subscriptions changes.

**What else changes.** Audit. **Order and time.** — **Can it be taken back.** Off: yes, with a gap. Deleted: no.

## Seen as a product

1. The gap is the product's weak point: an event that occurs while a subscription is off leaves no trace. Write the rows and close them as "not sent", and offer "send what was missed".
2. "Resend all failed since …" belongs on the page.
3. Warn when the same address has a subscription already.
4. A subscription that is never successful within an hour after its creation should say so on the list; three days is for what once worked.
5. The mail about a switched-off subscription goes to the operations addresses and not to who made it; with no such address, nobody is told (the addresses' fallback is the leads').
6. Open: should an organisation have webhooks of its own? Today all of them hear everything in the instance.

## Operations told here

| Operation                                                  | Journey | Scenario                                                                                                    |
| ---------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------- |
| `GET /admin/webhooks/`                                     | J2      | [scenario](../../endpoints/scenarios/admin-webhooks/GET_admin_webhooks.md)                                  |
| `POST /admin/webhooks/`                                    | J1      | [scenario](../../endpoints/scenarios/admin-webhooks/POST_admin_webhooks.md)                                 |
| `GET /admin/webhooks/events`                               | J1      | [scenario](../../endpoints/scenarios/admin-webhooks/GET_admin_webhooks_events.md)                           |
| `GET /admin/webhooks/{id}`                                 | J2      | [scenario](../../endpoints/scenarios/admin-webhooks/GET_admin_webhooks_id.md)                               |
| `PATCH /admin/webhooks/{id}`                               | J2, J4  | [scenario](../../endpoints/scenarios/admin-webhooks/PATCH_admin_webhooks_id.md)                             |
| `DELETE /admin/webhooks/{id}`                              | J4      | [scenario](../../endpoints/scenarios/admin-webhooks/DELETE_admin_webhooks_id.md)                            |
| `POST /admin/webhooks/{id}/test`                           | J1, J2  | [scenario](../../endpoints/scenarios/admin-webhooks/POST_admin_webhooks_id_test.md)                         |
| `GET /admin/webhooks/{id}/deliveries`                      | J1, J2  | [scenario](../../endpoints/scenarios/admin-webhooks/GET_admin_webhooks_id_deliveries.md)                    |
| `POST /admin/webhooks/{id}/deliveries/{deliveryId}/resend` | J2      | [scenario](../../endpoints/scenarios/admin-webhooks/POST_admin_webhooks_id_deliveries_deliveryId_resend.md) |
| `POST /admin/webhooks/{id}/rotate-secret`                  | J3      | [scenario](../../endpoints/scenarios/admin-webhooks/POST_admin_webhooks_id_rotate_secret.md)                |
