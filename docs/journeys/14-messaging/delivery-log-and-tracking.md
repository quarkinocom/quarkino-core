# Delivery log and tracking

"I never got the code." The log answers whether a message was made, through what it went, why it failed, and what the gateway says became of it. Tracking answers, for mail, whether it was opened and what was clicked.

## Who, and what must be true first

- **Operator**: `notifications.list` / `.view`, **speaking for the instance**: else 403 `notification.delivery_instance_only`. The panel's log is marked experimental.
- **Reader of a mail**: nobody; the links carry a signed token.
- Tracking is off until the setting `notifications_tracking_base_url` holds the public address; only mail, only recipients with an account, only those who have not opted out ([preferences](preferences-and-opt-out.md)).

## The map

```mermaid
stateDiagram-v2
  [*] --> SKIPPED: "refused before sending, with a reason"
  [*] --> QUEUED
  QUEUED --> QUEUED: "rate cap or open breaker, put off"
  QUEUED --> SENT: "a channel took it"
  QUEUED --> FAILED: "no step left, or refused for good"
  SENT --> SENT: "receipt, delivered, failed, unknown"
```

## Journeys

### J1. A support operator looks for a code that did not arrive

1. On the person's page they copy the account id. `GET /admin/notifications/deliveries/?userId=…&eventKey=…` (also `channelKind`, `status`, `isTest`, created and sent ranges, sort) → masked recipient, kind, status, times.
2. `GET /admin/notifications/deliveries/{id}` → the masked error and `attemptLog`: each try with channel, outcome, failure class, cost, receipt.
3. They read: `SENT`, receipt `failed` → the handset refused; `SENT`, `pending` → the gateway has not said; `FAILED` "terminal" → the number is impossible; nothing at all → see the table.

**Result.** They tell the person what is true, and have them ask for a **new** code.

**If, and else.**

| What is different                            | Answer                                                                                   | What the person sees       | What next                                                                               |
| -------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------- | --------------------------------------------------------------------------------------- |
| Nothing in the list                          | Event off (writes nothing), feature off (a log line), or never raised                    | Empty                      | [Events](events-and-routing.md)                                                         |
| It was skipped                               | Skips carry no account: the `userId` filter hides them                                   | Empty, though a row exists | Filter by event and `SKIPPED` and by time; compare the mask                             |
| A guest                                      | No account; no filter by address exists                                                  | —                          | By event and time. After the guest verifies the address, the rows attach to the account |
| They want to send it again                   | There is no resend: the text is not kept, and a code must not be sent twice              | —                          | The person asks anew                                                                    |
| In another organisation                      | 403 `notification.delivery_instance_only`                                                | Hide it                    | —                                                                                       |
| Unknown id, or older than 90 days            | 404 `notification.delivery_not_found`                                                    | —                          | Purged                                                                                  |
| The gateway reports by being asked           | First after 30 s, then doubling to an hour; after 24 h `unknown`                         | —                          | —                                                                                       |
| It reports by calling, and never calls       | `pending` for good                                                                       | "Waiting" after a week     | The gateway's panel                                                                     |
| The call came before the attempt was written | Parked, placed by the next scan; dropped after 24 h                                      | —                          | —                                                                                       |
| A digest                                     | Each event has its row; one carried the message, the others name an attempt without cost | Several `SENT`, one bill   | —                                                                                       |

**What else changes.** Nothing. **Order and time.** Three tries of the job, 2 s apart and growing, and several per step; a gateway's "come back later" is obeyed up to an hour. **Can it be taken back.** —

### J2. An operator asks whether SMS works today

1. `GET …/deliveries/?channelKind=sms&status=FAILED&createdAt…` → what failed; open three and compare their classes.
2. The channel's `health` and `deliveryHealth` ([channels](channels.md) J4).

**Result.** One bad number, or one bad gateway.

**If, and else.** Skipped SMS rows say transport `EMAIL_SMTP` and no channel, so filter by kind and not by type. No counts by hour here: usage and cost are in the reports (_unverified_ which screen).

**What else changes.** Nothing. **Order and time.** — **Can it be taken back.** —

### J3. A customer opens a mail and clicks

1. Their mail program loads `GET /notifications/track/open/{token}` → a 1×1 image, always; the first one per delivery is recorded.
2. They click "Your order": `GET /notifications/track/click/{token}` → 302 to the stored destination; each link has its own token and the click is recorded.

**Result.** The delivery gained an open and a click. The customer noticed nothing.

**If, and else.**

| What is different                              | Answer                                                    | What the person sees                   | What next             |
| ---------------------------------------------- | --------------------------------------------------------- | -------------------------------------- | --------------------- |
| Token false, or the delivery purged            | The same image; the click: 302 to the base address or `/` | The site's front page                  | They search by hand   |
| A destination cannot be forged                 | It is read from the row, not from the link                | —                                      | —                     |
| The link had `&` in it                         | 302 to an address with `&amp;`                            | The page, without its other parameters | See **Found** 3       |
| More than 100 in a minute from one address     | 429                                                       | A broken link                          | A minute              |
| Images blocked, or fetched by the mail service | No open, or an open nobody made                           | —                                      | Opens are an estimate |
| Opted out of tracking                          | Links and images are not rewritten at all                 | —                                      | —                     |
| Opted out after the mail was sent              | _unverified_ whether the old link still records           | —                                      | —                     |
| Base address changed later                     | Old mails point at the old host                           | Dead links if it is gone               | Keep the old host     |

**What else changes.** A tracking event, which goes with its delivery. **Order and time.** At most 90 days. **Can it be taken back.** The person's switch, for later mails.

## Seen as a product

1. Support thinks in persons. The log should open on a person's page with all kinds together, skips included.
2. **Found:** skipped rows are written without the account (src/services/notifications/notify.ts:586–600, and :822, :864, :887, :915), so "why did she not get it" finds nothing by `userId`; they also all claim `EMAIL_SMTP` as their transport.
3. **Found:** the tracker stores the link as it stands in the HTML, with `&amp;` (src/services/notifications/tracking/rewrite.ts:40), and redirects to that text. Every link with two parameters loses the second.
4. **Found:** only the newsletter's own unsubscribe path is spared (rewrite.ts:34). The account's one-click way out, `/notifications/opt-out/…`, **is** routed through the tracker, though the file says such a link never is, and stops working when the delivery is purged: the person lands on the front page and is still subscribed.
5. **Found:** a receipt that the gateway should send has no horizon; only those asked for become `unknown` (receipt-poll.service.ts:174).
6. A tracking host shared with the site means a filter that dislikes the tracker dislikes the site. The setting allows another; say it where it is set.
7. Open: 90 days for "did you tell me" is short for a dispute over a hold or a renewal notice.

## Operations told here

| Operation                                  | Journey | Scenario                                                                                           |
| ------------------------------------------ | ------- | -------------------------------------------------------------------------------------------------- |
| `GET /admin/notifications/deliveries/`     | J1, J2  | [scenario](../../endpoints/scenarios/admin-notifications/GET_admin_notifications_deliveries.md)    |
| `GET /admin/notifications/deliveries/{id}` | J1      | [scenario](../../endpoints/scenarios/admin-notifications/GET_admin_notifications_deliveries_id.md) |
| `GET /notifications/track/open/{token}`    | J3      | [scenario](../../endpoints/scenarios/notifications/GET_notifications_track_open_token.md)          |
| `GET /notifications/track/click/{token}`   | J3      | [scenario](../../endpoints/scenarios/notifications/GET_notifications_track_click_token.md)         |
