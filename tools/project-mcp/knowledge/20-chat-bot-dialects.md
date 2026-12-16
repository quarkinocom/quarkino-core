# Chat bot dialects: Bale against Telegram

What the `chat-bots` module (M81 T81.16) may rely on when it speaks to Bale, and every place where
Bale's bot API is not Telegram's. Read from Bale's own documentation (`docs.bale.ai`, the bot API
and the mini-app pages, both in Persian) as its site published it, last updated there 15 Mehr 1405
(2026-10-07). That text is the vendor's and is not copied into this repository; read it on the
vendor's site.

Read on 2026-10-12. Telegram's side is its published Bot API. Nothing here was tried against a
live bot: where the page is silent it is written "not documented", and those are checked against a
real bot before code depends on them (the list is at the end).

## The shape that is the same

- A request is `https://tapi.bale.ai/bot<token>/<METHOD>`, `GET` or `POST`, with the parameters as
  a query string, a form, JSON or multipart (a file upload is multipart only). Method names are not
  case sensitive.
- An answer is `{ ok, result }`, or `{ ok: false, error_code, description, parameters? }`.
  `parameters.retry_after` is the number of seconds to wait after a rate limit, as in Telegram.
- A file is fetched from `https://tapi.bale.ai/file/bot<token>/<file_path>` after `getFile`.
- The token has Telegram's form (`<digits>:<letters>`), and is issued by `@botfather` on Bale.
- `User`, `Chat`, `Message`, `CallbackQuery`, `Contact`, the keyboards, `sendMessage`, `sendPhoto`,
  `sendDocument`, `sendChatAction`, `answerCallbackQuery`, `editMessageText`, `deleteMessage`,
  `getMe`, `getUpdates`, `setWebhook`, `deleteWebhook`, `getWebhookInfo` carry Telegram's names and
  fields, less what the next section lists.
- `User.language_code` is present (optional), so a sender's locale can be read in both dialects.

## Where Bale differs

### The webhook has no secret

`setWebhook` takes **one parameter, `url`**. There is no `secret_token`, so Bale sends no
`X-Telegram-Bot-Api-Secret-Token` header, and there is no `allowed_updates`, `drop_pending_updates`,
`max_connections` or `ip_address`.

- The `bale` dialect is therefore authenticated by a **secret segment in the path**. The route is
  one route with two proofs: the header for `telegram`, the path segment for `bale`, compared in
  constant time in both. A request that carries the wrong proof for its channel's dialect is
  refused, so a Telegram channel cannot be driven through the weaker proof.
- A path secret is written to access logs by every proxy in front of the instance. The route's own
  log line redacts the segment, the page for operators says the proxy must too, and rotating the
  secret is one command (`setWebhook` again with the new URL).
- Ports Bale posts to: **443 and 88** (Telegram: 443, 80, 88, 8443).
- `WebhookInfo` has only `url`. There is no `pending_update_count` and no `last_error_message`, so
  "is the webhook healthy" cannot be asked of Bale; the admin detail shows set or not set, and the
  time of the last update the instance itself received.
- Bale keeps the **last 2000 updates for 24 hours** while nothing collects them. Telegram keeps
  24 hours and names no count. A bot that is down for longer, or busier than that, loses updates
  in Bale without a sign.

### Fewer kinds of update

`Update` has `update_id` and at most one of `message`, `edited_message`, `callback_query`,
`pre_checkout_query`. There is no `my_chat_member`, so **a user blocking the bot is not announced**;
it is learnt only from a failed send. There are no inline queries, no channel posts as their own
kind, no polls, no reactions.

`update_id` is documented as starting at zero and rising in order, which is what the dedupe and the
per-chat ordering already assume.

### Text is always Markdown, and it is Bale's Markdown

`sendMessage` has `chat_id`, `text`, `reply_to_message_id`, `reply_markup`. There is **no
`parse_mode`**, no `disable_notification`, no `protect_content`, no `link_preview_options`, no
`message_thread_id`. Every text is rendered as Markdown:

- `*bold*` with a space before the first star and after the second.
- `_italic_` with the same rule.
- `[text](url)` with no space between the two parts.
- No escaping rule is documented, and it is not Telegram's MarkdownV2 (which requires eighteen
  characters escaped).

So the dialect owns the rendering: the module's `markdown` is written once and each dialect turns
it into what its messenger reads. Sending Telegram-escaped text to Bale shows the backslashes.

`InlineKeyboardButton` has `text`, `url`, `callback_data` (1 to 64 bytes), `web_app` and
`copy_text`. `KeyboardButton` has `text`, `request_contact`, `request_location`, `web_app`.
There is no `setMyCommands` and no `setChatMenuButton`: the menu button is set in `@botfather`.

### Files

|                    | Bale                                                                                               | Telegram |
| ------------------ | -------------------------------------------------------------------------------------------------- | -------- |
| By URL             | 5 MB a photo, 20 MB otherwise                                                                      | the same |
| By upload          | 10 MB a photo, 50 MB otherwise                                                                     | the same |
| `getFile` download | 20 MB                                                                                              | 20 MB    |
| `sendVoice`        | `audio/ogg`, 50 MB; shown as a voice message only up to 1 MB, from 1 to 20 MB it is sent as a file | 50 MB    |

### Limits, and the separate API for sending in bulk

Bale publishes **no number** for the ordinary API. The limit is described as "interactive": a bot's
capacity follows how much its users talk to it in private chats. Telegram publishes about 30
messages a second overall and one a second to one chat.

- The module's declared limit for `bale` is therefore a conservative default the operator may
  lower, and the real control is `retry_after`: a 429 waits for what the answer says.
- To write to people outside an active conversation (announcements, reminders, a campaign), Bale
  has a **business API**: the same methods under `https://tapi.bale.ai/business/bot<token>/<METHOD>`,
  with its own higher quota, paid per message from a balance charged at `business.bale.ai`.
  It supports only `getMe`, `sendMessage`, `forwardMessage`, `sendPhoto`, `sendVideo`, `sendAudio`,
  `sendDocument`; `chat_id` must be a **private chat**; a file is sent **by `file_id` only** (no
  URL, no upload).
- For the module this is a second base path of the same dialect, chosen per send and never by
  default, because it costs money: a channel option `bulkSends` (off unless the operator turns it
  on), used for a notification that is not a reply. It is a metered provider in the sense of the
  metered-provider policy (usage ledger, kill switch, the two alerts). The price per message and a
  way to read the balance are **not documented**.

### Payment: the wallet only, in rials

- `sendInvoice` has `chat_id`, `title` (1 to 32), `description` (1 to 255), `payload` (1 to 128
  bytes), `provider_token`, `prices`, `photo_url`, `reply_to_message_id`. There is **no `currency`
  parameter**: the amount is in **rials**, a whole number, and `PreCheckoutQuery.currency` and
  `SuccessfulPayment.currency` read `IRR`. Telegram requires `currency` and counts in the
  currency's smallest unit.
- `provider_token` is the bot's **wallet token**, made in `@botfather`. The money goes to the bot
  developer's Bale wallet at once. Card-to-card invoices were removed; the wallet is the only way.
- A test token, `WALLET-TEST-1111111111111111`, behaves as a real one and moves no money. It is a
  published constant and not a secret; the provider's test mode is this token.
- `pre_checkout_query` must be answered with `answerPreCheckoutQuery` **within 10 seconds** or the
  payment is cancelled (Telegram: the same 10 seconds). The update is therefore answered on a path
  that does not wait behind the chat's ordered queue.
- A `pre_checkout_query` is not a payment. Only a message carrying `successful_payment` is.
  `telegram_payment_charge_id` there equals the pre-checkout query's `id`;
  `provider_payment_charge_id` is the wallet's tracking number.
- **`inquireTransaction(transaction_id)`** exists in Bale only. It answers
  `{ id, status, userID, amount, createdAt }` with `status` one of `pending`, `paid`, `failed`,
  `rejected`. This is the verification the payment contract (T81.8) wants: a `successful_payment`
  update is a notice, and the settle asks Bale for the transaction and compares `status === "paid"`
  and the amount before it credits anything. Telegram has no equivalent; there the update through
  the authenticated webhook is the proof.
- `createInvoiceLink` (the same fields without `chat_id`) returns the string a mini app passes to
  `openInvoice`. Not needed until a mini app is.
- Refunds and splitting a transaction are named as wallet services and **not documented** in the
  bot API.

### Methods only Bale has

- `askReview(user_id, delay_seconds)`: asks the user to rate the bot, shown only while the user is
  on the bot's page, on clients from Aban 1404 on, and not always.
- `inquireTransaction`, above.

Neither exists in Telegram's client libraries; both are plain HTTP calls. `chatBotApi().call()`
takes a method name as a string for this reason, and a dialect lists the methods it has.

## Signing somebody in from a chat

What a module's handler checks before it passes an update to `identityApi.signIn`:

1. The update came through the module's route, with the channel's proof.
2. The subject is `message.from.id` (or `callback_query.from.id`), never an id found in text.
3. A phone number is taken only from a `contact` message whose **`contact.user_id` equals
   `from.id`**. Bale's own page states this rule; a contact is otherwise anybody's card forwarded.
4. A payment's amount and payload are compared again at the settle.

`ble.ir/<bot_username>?start=<parameter>` opens the chat and sends `/start <parameter>`: the deep
link a product uses for a referral or to bind a web session to a chat. The parameter is typed by
whoever made the link, so it is an opaque one-time code, never an account id.

## Mini apps (not in T81.16; recorded so the folder is ready)

- Opened from the bot's main mini app (`https://ble.ir/<bot_username>?startapp=<param>`, the value
  arriving as the query parameter `tgWebAppStartParam`), the menu button, an inline button or a
  keyboard button with `web_app`.
- The page's object is `Bale.WebApp`. Its `initData` is a URL-encoded string with `query_id`,
  `user` (JSON: `id`, `first_name`, `username?`, `allows_write_to_pm?`, `photo_url?`), `auth_date`
  and `hash`.
- **Validation is Telegram's scheme**: the data-check-string is every field but `hash`, sorted by
  key, joined by `\n`; the key is the HMAC-SHA-256 of the bot token with the constant
  `WebAppData`; the proof is the hex HMAC-SHA-256 of the string under that key, compared with
  `hash`. `auth_date` is checked so an old string is refused. Bale's pseudo-code writes the
  arguments as `HMAC_SHA256(<bot_token>, "WebAppData")` without saying which is the key; Telegram's
  is key `WebAppData`, message the token. Which one Bale means is settled against one real
  `initData` before it is trusted.
- A phone number handed to the page by `requestContact` is for display only. The verified number is
  the `contact` update the bot receives, under rule 3 above.
- `sendData` (at most 4096 bytes) arrives as a message with `web_app_data`, and the page says the
  field may hold data the mini app never sent: it is untrusted input.
- `openInvoice(link, callback)` with `createInvoiceLink`'s answer; the `invoiceClosed` event's
  `status` (`paid`, `cancelled`, `failed`, `pending`) is the page's word and settles nothing.
- On older Android clients payment inside a mini app breaks with a history router; the page
  recommends a memory router.

## Not documented: ask a real bot before depending on it

- The `error_code` and `description` a send gets when the user has blocked or never started the
  bot (Telegram: 403). The classifier's "final for this person" rests on it.
- Whether a webhook delivery is retried when the instance answers other than 200, and for how long.
- The ordinary API's rate limit as a number, and whether `retry_after` is always present on a 429.
- The escaping rule of Bale's Markdown, and what happens to an unbalanced `*` or `_`.
- Which argument is the key in the mini app's `HMAC_SHA256(<bot_token>, "WebAppData")`.
- The business API's price per message and a method to read the balance.
- The length of `callback_query` validity, and whether `answerCallbackQuery` is required.
