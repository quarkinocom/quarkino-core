# Notifications, broadcasts and webhooks

Everything the instance says to somebody, and the proof that it said it. A **notification event** is a fact the code announces ("order shipped", "sign-in code", "a broadcast was finished"). A **channel** is one configured way out: a mail relay, an SMS gateway, a push service, a chat bot, the inbox on the site. A **route** says which channels an event takes and in which order; a **template** says what it reads like in each language; a **delivery** is the record of one message to one recipient. A **broadcast** is the one kind of message an operator writes and sends to many people by hand. An **outbound webhook** tells another machine what happened.

## Who takes part

| Who                                                      | What they do here                                                                                                                                                                                            |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Anybody who holds a message                              | Opens it, clicks in it, or presses the one-click way out of marketing. No account is asked.                                                                                                                  |
| Signed-in customer                                       | Reads the inbox, sets what reaches them and how, registers and removes browsers and phones.                                                                                                                  |
| Operator with `notifications:manage`                     | Channels, events, routes, templates, tests, reminders, the delivery log.                                                                                                                                     |
| Operator with `notifications:author`                     | The same without `notifications.process`: every edit, the event test and the template test send, but not the channel test.                                                                                   |
| Operator with `broadcasts:manage`                        | Writes, previews, sends and cancels broadcasts. Only the developer and super-admin roles hold it; no desk role does.                                                                                         |
| Operator with `webhooks:manage`                          | Subscriptions and their deliveries. Same two roles. Every write asks a fresh step-up.                                                                                                                        |
| Whoever speaks for the instance                          | The delivery log, reminder occurrences, chat-bot updates and webhooks belong to the instance and not to an organisation: an operator acting inside another organisation gets 403 there, whatever their role. |
| The system                                               | The delivery worker, the receipt poll, the 5-minute scan (reminders, digests, parked receipts), the broadcast fan-out, the webhook worker and its sweep, the nightly purge.                                  |
| The gateway, the push service, the messenger, a receiver | Confirm, refuse, or answer 410. Their incoming doors are told in [notices from outside](../13-money/notices-from-outside.md).                                                                                |

## The map

```mermaid
flowchart TD
  CODE["Something happens in the code"] --> EV["Events and routing"]
  REM["Reminders, every 5 minutes"] --> EV
  EV --> TPL["Templates, per language"]
  EV --> PREF{"Preferences and consent"}
  PREF -->|"refused"| LOG["Delivery log: SKIPPED with a reason"]
  PREF -->|"allowed, digest asked for"| DIG["Waits for its window"]
  PREF -->|"allowed"| Q["Delivery queue"]
  DIG --> Q
  BC["Broadcasts"] -->|"fan-out, behind everything else"| Q
  Q --> CH["Channels, tried in order"]
  CH --> INB["Inbox and the live bell"]
  CH --> OUT["Mail, SMS, push, chat"]
  OUT --> LOG
  OUT --> TRK["Opens and clicks"]
  CODE -->|"domain event"| WH["Outbound webhooks"]
```

## The states its records move through

| Record               | States                                                                                                                                                                                                                 |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Channel              | Active or not. Beside it a breaker: closed → open (5 failures) → probing (after 300 s) → closed or open again. Beside that a delivery health over 24 h: unreported, unknown, healthy, degraded (under 80 % confirmed). |
| Event, route step    | On or off. Reference data puts the rows there; an operator's switch is never overwritten by a deployment.                                                                                                              |
| Template             | The code's copy, refreshed at each boot, until somebody saves it; then customised, and never touched again until it is reset.                                                                                          |
| Delivery             | `QUEUED` → `SENT` or `FAILED`; or written `SKIPPED` at once. `SENT` means the gateway took it; the receipt on the attempt is what says it arrived.                                                                     |
| Attempt's receipt    | `pending` → `delivered` or `failed`; `unknown` after 24 h, whether the gateway is asked or was to call back (F-549); `not_supported` where it never says.                                                              |
| Digest window        | Open → closed (claimed by one worker) → delivered.                                                                                                                                                                     |
| Reminder occurrence  | `PENDING` → `SENT`, `SKIPPED` or `CANCELLED`, the last two with a reason. One per reminder, subject and offset, kept for good.                                                                                         |
| Broadcast            | `DRAFT` → `QUEUED` → `SENDING` → `SENT`; `QUEUED` or `SENDING` → `CANCELLED` or `FAILED`; `FAILED` → `CANCELLED`; `QUEUED` → `DRAFT` when the queue refuses the job.                                                   |
| Webhook subscription | Enabled; off by an operator; off by the system: `gone` (the receiver answered 410) or `failing` (nothing but failures for three days).                                                                                 |
| Webhook delivery     | `PENDING` → `DELIVERED` or `FAILED`; resent under the same message id.                                                                                                                                                 |
| Chat-bot update      | `PENDING` → `HANDLED`, `FAILED`, `KEPT` (a payment nobody could place) or `UNHANDLED` (no handler composed); `FAILED` or `KEPT` → `PENDING` (retry) or `SETTLED` (an operator closed it).                              |
| Inbox row            | Unread → read. Never back.                                                                                                                                                                                             |

## Rules that hold everywhere here

- **Sending never fails the work that caused it.** `notify()` is called after the write; what it could not do is a row or a log line, not an error to the customer [src/services/notifications/notify.ts].
- **A disabled event writes nothing at all**, not even a skip. Every other refusal leaves a `SKIPPED` row with its reason.
- **Four switches stand in front of a message**: the event, its route, the kind's feature (`sms_notifications`, `web_push_notifications`, `chat_notifications`, all off by default), and the kill switch for the kinds that cost money (SMS and push).
- **No ceiling on spending, on purpose.** There is a monthly spend alert, a rate alert and the kill switch; nothing stops by itself.
- **Secrets go in and do not come out.** A channel answers `has<Field>`; a webhook secret is shown once.
- **Addresses are masked in the log, and the text is not kept.** Hence no resend of a notification.
- **At least once.** A worker that dies between the gateway's yes and its own write sends again. Nothing here can promise exactly one SMS.
- **The limits are settings read by key** (group `notifications`): `notifications_metered_kill_switch`, `notifications_spend_alert_minor` (50 000), `notifications_rate_alert_sends` (500) in `notifications_rate_alert_window_minutes` (10), `notifications_usage_currency` (EUR), `notifications_channel_rate_per_window`, `notifications_channel_rate_window_seconds` and the attempts override, each also per channel kind as `notifications_channel_*_<kind>` (F-543), `notifications_breaker_threshold` (5), `notifications_breaker_cooldown_seconds` (300), the tracking base URL and the quiet hours. No row ships for them: until somebody defines the key in [settings](../04-instance/settings.md), the number in brackets holds [src/services/notifications/limits.ts].

## Neighbours

[01-access](../01-access/README.md) (the codes and security notices sent through here, step-up, contact numbers) · [02-people](../02-people/README.md) (a person's deliveries in their export, erasure) · [03-governance](../03-governance/README.md) (audit, permissions) · [04-instance](../04-instance/README.md) (features, settings, the live connection) · [06-editorial](../06-editorial/README.md) · [09-catalogue](../09-catalogue/README.md) (the waitlist and price alerts) · [13-money](../13-money/README.md) (the incoming doors). The newsletter, its double opt-in and its own unsubscribe link are told with the newsletter's folder in [the folder list](../README.md).

Reference: [channel providers](../../notification-channel-providers.md) · [SMS gateways](../../sms-gateways.md) · [push](../../push-notifications.md) · [chat bots](../../chat-bots.md) · [broadcasts](../../broadcasts.md) · [webhooks](../../webhooks.md) · [real time](../../realtime.md) · [retention](../../retention.md) · [screens](../../admin-panel/screens.md).

## Files

| File                                                         | What it tells                                                        | Operations |
| ------------------------------------------------------------ | -------------------------------------------------------------------- | ---------- |
| [channels.md](channels.md)                                   | Connect, prove, test, switch off and delete a way out                | 8          |
| [approved-patterns.md](approved-patterns.md)                 | Texts a gateway must approve first, and where they are bound         | 3          |
| [chat-bots.md](chat-bots.md)                                 | Point a bot at the instance; read what it could not place            | 4          |
| [events-and-routing.md](events-and-routing.md)               | What is announced, on or off, through which channels, in which order | 8          |
| [templates.md](templates.md)                                 | What it reads like, per kind, audience and language                  | 5          |
| [reminders.md](reminders.md)                                 | Messages sent by the clock                                           | 4          |
| [delivery-log-and-tracking.md](delivery-log-and-tracking.md) | Did it go, did it arrive, was it opened                              | 4          |
| [broadcasts.md](broadcasts.md)                               | One message to many people                                           | 8          |
| [webhooks.md](webhooks.md)                                   | Telling another machine                                              | 10         |
| [inbox.md](inbox.md)                                         | The bell on the site                                                 | 6          |
| [preferences-and-opt-out.md](preferences-and-opt-out.md)     | What a person agrees to hear                                         | 3          |
| [push-devices.md](push-devices.md)                           | The browsers and phones of a person                                  | 3          |
