# Chat bots

The `chat_bots` module (M81 T81.16, D81.8, D81.13): a messenger's bot as a notification channel, a
webhook that receives what people write to it, an identity provider per messenger, and the
messenger's in-chat invoice as a payment provider. It speaks to **Telegram** and to **Bale**. What a
bot _says_ is not in it: that is one handler, in a project's own module.

For an operator: [connecting a bot](#connecting-a-bot) and [what to watch](#for-the-operator). For
a module author: [a handler](#a-modules-handler), [taking a payment](#taking-a-payment-in-the-chat)
and [the client](#the-client). For everybody:
[what was read, and what was never tried](#what-was-read-and-what-was-not-tried-against-a-real-bot).

## It is opt-in

An instance has the module only where `QUARKINO_MODULES` names it, with what it depends on:

```sh
QUARKINO_MODULES=content,wallet,payments,commerce,engagement,chat_bots
```

Unset, `QUARKINO_MODULES` composes every module that is **not** opt-in, and this is the first that
is. An instance without it has no `/webhooks/chat` route, no `chat-bot-updates` queue, no worker
for it, no `CHAT_BOT_API` channel type, no `telegram` or `bale` identity provider, no
`chat_bot_invoice` payment provider and no `chat:webhook:set` command. It depends on `payments`
(for the invoice), which depends on `wallet`.

Two switches, both off by default:

| Feature              | Whose  | What it switches                                                              |
| -------------------- | ------ | ----------------------------------------------------------------------------- |
| `chat_notifications` | kernel | the `chat` kind: adding a chat channel, and sending a notification to one     |
| `chat_bots`          | module | the webhook (404 while off) and the two identity providers a chat signs in by |

A bot is a chat channel, so **receiving needs both**: a channel cannot be added while
`chat_notifications` is off.

## Connecting a bot

1. Make the bot at the messenger (`@BotFather` on Telegram, `@botfather` on Bale) and keep its
   token.
2. In the back office, add a notification channel of type `CHAT_BOT_API`
   (`POST /admin/notifications/channels`):

   | Field                 | What it is                                                                                                                                    |
   | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
   | `dialect`             | `telegram` or `bale`. It fixes the API's host, which is a constant and never an operator's to type                                            |
   | `token`               | the bot's token. Secret-boxed at rest; the back office shows `hasToken` and never the token                                                   |
   | `walletToken`         | optional, for [invoices](#taking-a-payment-in-the-chat): Bale's wallet token, Telegram's provider token                                       |
   | `webhookSecret`       | written by the command below. Nobody types one                                                                                                |
   | `webhookUrl`          | written by the command below: where the messenger was told to post, without the secret                                                        |
   | `webhookSecretBefore` | written by the command below, and gone again: the earlier secret, accepted beside the new one while the messenger has not said which it holds |

   🔒 These three are **written by the system alone** (the M81 review's A2).
   A create or an edit through the channel API that would set, replace or clear either is refused,
   `422 VALIDATION_FAILED` with `validation.system_owned` on the field: whoever can choose the
   secret can post updates to the bot as anybody. A request that sends back what the form read
   (the address as stored, the secret's empty "leave it alone") is accepted and changes nothing,
   and the channel's `configFields` mark both with `systemOwned: true` so a form offers no input
   for them. The command below and the desk's route that does the same are the only
   writers.

   Changing `dialect` on a channel that holds a token asks for the secrets again: a token is a
   credential at one messenger, and a re-pointed channel would send it to the other one's host.
   The webhook's secret is not asked for (nobody could supply it): it and `webhookUrl` are dropped,
   since a webhook registered with one messenger means nothing at the other, and the command is run
   again.
   `POST /admin/notifications/channels/{id}/verify` calls `getMe` and sends nothing to anybody.

3. Register the webhook, from the instance:

   ```sh
   quarkino chat:webhook:set <channelId> [--base-url https://api.example.com]
   ```

   It makes a new secret, tells the messenger where to post, and stores the secret boxed in the
   channel. It prints the address **without** the secret. Running it again is how the secret is
   rotated. `POST /admin/chat-bots/channels/{channelId}/webhook` does the same from a panel, for the
   instance's own address. The channel's detail then shows `hasWebhookSecret: true` and `webhookUrl`: that is "the
   webhook is set". Whether the messenger is _delivering_ cannot be asked of Bale (its
   `getWebhookInfo` answers a URL and nothing else).

4. Route events to the channel like to any other
   ([`notification-channel-providers.md`](notification-channel-providers.md)), and let people in:
   the messenger makes an account for a new person only where an operator lists it in
   `auth_identity_providers_creating_accounts` **and** `auth_registration_open` is not off
   ([`identities.md`](identities.md)).

## Sending

A notification routed to the channel is addressed to the person's **subject** at the dialect's
identity provider, which the engine finds; the provider reads no identity
([`notification-channel-providers.md`](notification-channel-providers.md)). Then:

- **Text** is one `sendMessage`. The engine's markup is rendered by the dialect: MarkdownV2 with
  `parse_mode` and its eighteen characters escaped for Telegram; Bale's own Markdown, with no
  `parse_mode` and no backslash, for Bale (below).
- **An asset** is one `sendPhoto` (a JPEG, PNG or WebP of at most 10 MB) or `sendDocument` (anything
  else, at most 50 MB), **uploaded**: the bytes are read from storage by the kernel's reader and no
  URL of the instance is handed over, so a private asset stays private. The caption is the media's
  own, or the text where it has none; a caption and a text are not sent as two messages. An asset
  the virus scan has not cleared is sent to nobody.
- **Buttons** are an inline keyboard, one button a row.
- A text longer than the messenger takes (4096 characters; a caption 1024 on Telegram) is refused,
  not cut: cutting markup makes a message the messenger rejects.

| The API answers                     | Class             | What happens                                                                                          |
| ----------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------- |
| 403                                 | `terminal`        | final for the person; the identity's `unreachableAt` is stamped; the channel's breaker is not touched |
| 429, with `parameters.retry_after`  | `retry_here`      | the job is put back for that long and tried on the same channel; the wait spends no attempt           |
| 5xx, a timeout, no answer           | `retry_here`      | tried again on the same channel, to its cap                                                           |
| 401, 404 (the token is in the path) | `retry_elsewhere` | the route's next channel; counted against this channel's health                                       |
| any other 4xx                       | `terminal`        | the message is refused and would be again                                                             |

The stamp is cleared by a send that is delivered and by any update from the person. Nothing refuses
to send to a stamped identity: Bale announces neither a block nor its end, so writing is how both
are learnt.

**The declared rate** is the most careful of the dialects', 5 a second per channel, because a
provider declares one rate and Bale publishes none. Telegram's own is 20 a second in
`dialects.ts`, which `chatBotApi().call()` is held to; an operator whose bots are all Telegram's
raises the `chat` kind's rate on its own, with `notifications_channel_rate_per_window_chat` (the bare
`notifications_channel_rate_per_window` raises every kind's, F-543). The real control is `retry_after`.

## Receiving

`POST /webhooks/chat/{channelId}` for a messenger that returns the secret in a header (Telegram),
`POST /webhooks/chat/{channelId}/{proof}` for one that takes no secret (Bale: `setWebhook` has one
parameter, `url`). One handler. **A channel is served on its own dialect's path only**: a Telegram
channel is refused on the path route with any segment. Everything that does not prove itself is
401, whatever the reason; the comparison is constant-time.

After the proof the update is recorded, its chat's turn is asked for, and the answer is 200. A
handler may rely on:

- **Once per update id.** `(channel, update_id)` is a unique index, and a second delivery is the
  insert it refuses. The messenger's ids are per bot, so the id is the channel's.
- **In order, one at a time, per chat.** A chat's updates are handled by rising `update_id`, by
  whoever holds the chat's turn; two handlers of one chat never run together. Two chats are handled
  at once (eight at a time per worker process). Deliveries a moment apart may arrive out of order,
  so a turn waits 75 ms before it takes the lowest id.
- **At least once.** A handler that threw, or took longer than 30 seconds, is run again for the
  **same** update after 2, 4, 8 and 16 seconds (or what a 429 said), and the chat's later updates
  wait behind it. After the fifth try the update is kept as `FAILED` with the reason, an error is
  logged, and the chat goes on. So what a handler writes must hang on `update.updateId`.
- The order is a lease, renewed for each update and held for at most a minute without renewal. A
  worker that dies mid-handler frees the chat within that minute.

What is **not** promised: order across chats; order between an update and one that arrives more
than the wait later with a lower id (it is handled when it arrives); exactly once.

Updates are kept in `chat_bots_updates` for thirty days (the retention job `chat_bots_updates`;
no less than two, because both messengers may deliver for 24 hours). They hold what a person wrote:
they are deleted with the account, and are not in a person's export.

## A module's handler

A module that depends on `chat_bots` contributes one handler for the chats of one identity
provider. Two handlers for one provider do not compose, and the refusal names both.

```ts
import { defineChatUpdateHandler } from "<core>/modules/chat_bots/public/index.js";
import { identityApi } from "<core>/modules/kernel/public/identities.js";

export const conversation = defineChatUpdateHandler({
  key: "support.conversation",
  identityProvider: "bale",
  async handle(update, bot) {
    if (update.kind !== "message" || !update.chat.private) return;
    let signedIn: { userId: string; isNewUser: boolean };
    try {
      signedIn = await identityApi.signIn(
        { provider: "bale", subject: update.from.subject },
        { profile: { displayName: update.from.displayName ?? "" } },
      );
    } catch (error) {
      // No new account is taken from this messenger: say so, once.
      if ((error as { messageKey?: string }).messageKey !== "identity.account_creation_closed") {
        throw error;
      }
      await bot.sendText(update.chat.id, "No new accounts are taken here.");
      return;
    }
    await bot.sendText(update.chat.id, signedIn.isNewUser ? "Welcome." : "Hello again.");
  },
});

// in the module's manifest
dependsOn: ["chat_bots"],
contributes: { chatUpdateHandlers: [conversation] },
```

**A stranger the instance takes no account from.** `signIn` refuses a new subject with 403
`identity.account_creation_closed` where the messenger is not listed in
`auth_identity_providers_creating_accounts`, **or where the instance has closed registration**
(`auth_registration_open` off; the M81 review's Q1). A person who came while it was open still
signs in. A handler that lets the refusal escape has its update tried again and then kept as
`FAILED` for an operator, once for every stranger who writes; a handler that reads the key answers
the person and returns, as above (`test/endpoint/webhooks/chat-bots.test.ts`, "review Q1").

`update.kind` is `message`, `button` (a pressed inline button), `contact`, `payment` (a paid
notice, **after** it settled) or `other` (an edited message, anything else). `update.raw` is the
messenger's own object and is untrusted. A `pre_checkout_query` never reaches a handler.

### 🔒 The four checks before `identityApi.signIn`

`identityApi` takes the module's word for who it is talking to. Before a handler passes an update
to it:

1. **It came through this route.** A handler is only ever called with an update the webhook
   authenticated. A module never feeds `handle` an update from anywhere else.
2. **The sender is the chat.** The subject is `update.from.subject`, and the update is the
   person's own only where `update.chat.private` is true. That flag is true where the chat's id
   **is** the sender's id and nowhere else: what the chat calls itself (`type: "private"`) is not
   read (the M81 review's A2). Never an id read out of a text, a button's
   data or a `/start` parameter: a deep link's parameter is typed by whoever made the link, so it
   is an opaque one-time code and never an account id.
3. **A shared contact's user id is the sender's own.** A phone number is taken for
   `identityApi.attachVerifiedPhone` only from `ownContactPhone(update)`, which the module exports
   (`src/modules/chat_bots/public/index.ts`, the M81 review's A4):

   ```ts
   import { ownContactPhone } from "../chat_bots/public/index.js";

   const phone = ownContactPhone(update);
   if (phone !== null) {
     await identityApi.attachVerifiedPhone(userId, phone, { provider: "telegram" });
   }
   ```

   It answers the number only where the update is a `contact` whose `contact.user_id` is the
   sender's own id, and `null` otherwise: a card forwarded from somebody else, a card with no
   `user_id`, an update that is not a contact. A contact is otherwise anybody's card, forwarded,
   and a handler that read `raw.message.contact.phone_number` itself would hand its sender the
   account that signs in with the card owner's number. Bale's own page states this rule. **A
   handler does not read the number from `raw`.** The number is answered as the messenger wrote
   it; `attachVerifiedPhone` normalises it.

4. **A payment notice's amount and payload are compared.** The module does this itself, at the
   payments module's one settlement, before a handler sees `kind: "payment"`. A handler grants
   nothing on a notice's own numbers.

## Taking a payment in the chat

`chat_bot_invoice` is a payment provider on the payments module's contract
([`payments.md`](payments.md)). An operator adds a payment method whose provider is
`chat_bot_invoice`, and gives the bot's channel its `walletToken`. A module then:

```ts
const session = await paymentsApi.start({ payable, methodKey, actor });
if (session.next.kind === "relay") {
  await bot.sendInvoice({
    chatId: update.chat.id,
    reference: session.next.reference,
    title: "Top-up",
    description: "50,000 rials of credit",
  });
}
```

1. The attempt starts as a **relay**: the provider moves no money and names the reference the
   messenger will hand back.
2. `sendInvoice` shows the invoice for **the attempt's own amount**. A caller passes none. It
   refuses a reference nobody started, an attempt that is no longer open, a currency the messenger
   does not invoice in, and a channel with no `walletToken`.
3. The messenger asks, before it takes the money (`pre_checkout_query`). It is answered **inside
   the webhook request**, not behind the chat's turn, because the messenger cancels a payment whose
   question waits ten seconds. Yes only for an attempt that is still open and whose amount and
   currency are the question's; otherwise no, with a sentence in the payer's language.
4. The messenger says the money was taken (a message with `successful_payment`). The module relays
   it to `paymentsApi.confirmByRelay`: the one settlement, which compares the amount and the
   currency with the attempt and settles once. Then the handler is told (`kind: "payment"`).

A notice that settles nothing is **kept** (`chat_bots_updates.status = KEPT`, with the reason and
the notice's reference, amount and charge ids in `detail`), logged at error level, and not passed
to the handler: it names no attempt, the amount or the currency is not the attempt's (the payments
module also flags the attempt `payments.amount_mismatch` and tells ops), Bale does not confirm the
charge, or the money arrived and what it paid for did not take it (a second payment of a record
already paid: the payments module confirms the attempt, marks it `payments.not_applied` and tells
ops, and the reason kept is the one it gave), or the charge it names already paid another attempt
(`payments.charge_reused`: the notice's charge id is bound to one attempt, because Bale's answer
about a charge does not say which invoice it paid). A notice for an attempt that had been closed before
the money arrived is not one of these any more: it is the messenger's word that the money is here,
and the settlement confirms the attempt like any other gateway's (`docs/payments.md`, "Money that
arrived is never dropped").

The provider does not refund (`supportsRefund: false`): money taken in a chat is returned by the
operator, where it was received.

## The client

`chatBotApi(channelId)`, from the module's public entry, or the `bot` a handler is handed:

- `call(method, params)`: **any** method of the bot's API, with the channel's token, counted
  against the dialect's rate. It answers the API's `result` and throws a `ChatBotApiError` (`kind`,
  `errorCode`, `retryAfterMs`) otherwise. The error never holds the token, the URL or the
  messenger's own description.
- `sendText(chatId, text, { format, buttons })` and `sendInvoice(...)`.

It is the only place a token is read. Nothing is refused for not being in a dialect's list:

| Methods                                                                                                                                                                                                                                                                  | Telegram | Bale |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | ---- |
| `getMe`, `getUpdates`, `setWebhook`, `deleteWebhook`, `getWebhookInfo`, `sendMessage`, `sendPhoto`, `sendDocument`, `sendChatAction`, `answerCallbackQuery`, `editMessageText`, `deleteMessage`, `getFile`, `sendInvoice`, `createInvoiceLink`, `answerPreCheckoutQuery` | yes      | yes  |
| `setMyCommands`, `setChatMenuButton`                                                                                                                                                                                                                                     | yes      | no   |
| `askReview`, `inquireTransaction`                                                                                                                                                                                                                                        | no       | yes  |

## The two dialects

Every difference is a line of `src/services/chat-bots/dialects.ts`, a row here and a test in
`test/unit/chat-bot-dialects.test.ts`. Nothing outside that file asks which messenger a channel is.

|                           | Telegram                                                                            | Bale                                                                                   |
| ------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| API host                  | `https://api.telegram.org`                                                          | `https://tapi.bale.ai`                                                                 |
| Identity provider         | `telegram`                                                                          | `bale`                                                                                 |
| Webhook's proof           | `secret_token`, returned in `X-Telegram-Bot-Api-Secret-Token`                       | none: `setWebhook` takes `url` only, so the secret is the URL's last segment           |
| Kinds of update           | asked for four: `message`, `edited_message`, `callback_query`, `pre_checkout_query` | has those four and no other. No `my_chat_member`: a block is learnt from a failed send |
| Text                      | MarkdownV2 with `parse_mode`; eighteen characters escaped                           | no `parse_mode`; every text is Bale's Markdown; no escape is documented                |
| Bold and italic           | `*bold*`, `_italic_`                                                                | the same, with a space before the first marker and after the second                    |
| A literal `](` in a value | escaped                                                                             | a space is put between the two (Bale's page: a link has none)                          |
| Caption                   | 1024 characters                                                                     | 4096                                                                                   |
| Rate                      | about 30 messages a second published; 20 declared                                   | none published; 5 declared                                                             |
| Invoice                   | `currency` required; the currency's smallest unit                                   | no `currency`; whole rials; the notice reads `IRR`                                     |
| Invoice's token           | the payment provider's token                                                        | the bot's wallet token (`WALLET-TEST-1111111111111111` is Bale's published test token) |
| Asking about a charge     | no such call: the authenticated notice is the word                                  | `inquireTransaction`: settled only if `paid` and for the notice's amount               |
| Own methods               | `setMyCommands`, `setChatMenuButton`                                                | `askReview`, `inquireTransaction`                                                      |
| A blocked bot             | 403, documented                                                                     | not documented; a 403 is read as that                                                  |

**Bale's Markdown and a person's own stars.** With no escape documented, none is invented. A star or
an underscore inside a value a person supplied may be shown as bold or italic on Bale; that changes
how a word looks. A link changes where a tap goes, so that one is closed by the rule Bale does
document.

## What the module does about three known gaps

- **Consent to marketing is kept by email address.** An account with no email address has given
  none that can be found, so a marketing broadcast to the `chat` kind passes it over. The module
  changes nothing here: a person who starts from a chat receives transactional messages only, until
  consent has a key that is not an address.
- **Notices about the account are email events.** `account.password_changed` and its kin are
  routed to email. A person with a chat identity and no address is not told of them. The module
  adds no chat template to a kernel event; an operator may route any event that declares the `chat`
  kind to a bot.
- **An account that starts from a chat has no email and no phone.** It is reached by the identity
  alone until a handler passes a shared contact (check 3) to `identityApi.attachVerifiedPhone`. The
  profile reports what the instance requires as `missingIdentifiers`; the module adds no reminder.

## For the operator

- **Censor the path secret at the proxy.** This instance's request log writes
  `/webhooks/chat/<channel>/[redacted]`. A reverse proxy in front of it writes its own access log
  with the whole path. Exclude that path from it, or mask the last segment, for a Bale bot. If a
  log that held it has been shared, run `chat:webhook:set` again.
- **Rotation has a gap.** The messenger is told the new address, then the channel is written. A
  delivery between the two is a 401.
- **Bale keeps the last 2000 updates for 24 hours** while nothing collects them, and Telegram 24
  hours. A bot that is down for longer loses updates without a sign.
- **Kept and failed updates** are in `GET /admin/chat-bots/updates?status=KEPT` (or `FAILED`), rows of `chat_bots_updates` and lines of the worker's log at
  error level (`chat-bots: …`). An update for a messenger with no handler composed is `UNHANDLED`, not
  `HANDLED` (F-546). `POST /admin/chat-bots/updates/{id}/retry` queues a `FAILED` or `KEPT` one
  again, and `…/{id}/settle` closes it as `SETTLED`; both are audited (F-545).

## What was read, and what was not tried against a real bot

**Read.** Telegram's Bot API as published at `core.telegram.org/bots/api`. Bale's bot API and
mini-app documentation as its site (`docs.bale.ai`) published them, last updated there 15 Mehr 1405
(2026-10-07). The digest of the differences is
`tools/project-mcp/knowledge/20-chat-bot-dialects.md`; the vendor's own text is not copied into this
repository. Read for this module on 2026-10-13.

**Nothing in this module was run against a live bot of either messenger.** Its tests use a
transport of answers written from the two documentations (`test/fixtures/chat-bots/recorded.ts`).
What rests on a page's word alone, or on its silence:

| Not verified                                                                                       | What the module does until it is                                                 |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| What Bale answers a send to a person who blocked, or never started, the bot                        | reads a 403 as "blocked", terminal for the person. Not observed live             |
| Whether Bale delivers again after a non-200, and for how long                                      | answers 200 to everything authenticated, and 401 to the rest                     |
| Bale's rate as a number, and whether `retry_after` is always on a 429                              | declares 5 a second; a 429 with no wait is retried with the worker's own backoff |
| The escaping rule of Bale's Markdown, and what an unbalanced `*` or `_` does                       | invents none; closes only the link                                               |
| That `inquireTransaction`'s `transaction_id` is `successful_payment.telegram_payment_charge_id`    | asks with it: Bale's page calls both "the transaction's unique id"               |
| That Telegram's `total_amount` unit equals this instance's minor unit for every currency           | compares the two numbers as they are; a currency where they differ never settles |
| Whether either messenger posts one chat's updates in order, or over parallel connections           | orders by `update_id` after a 75 ms wait                                         |
| Telegram's webhook reply shortcut (answering a method in the HTTP response)                        | not used: Bale documents none                                                    |
| The length of a `callback_query`'s validity, and whether `answerCallbackQuery` is required on Bale | answers none itself; a handler calls it                                          |

**Where the digest and Bale's page differ.** Bale's table for `sendPhoto` lists a required
`from_chat_id`, which is `forwardMessage`'s parameter; the digest does not carry it and the module
does not send it. Bale's page also describes an "instant view" markup (text in brackets followed by
a description between two runs of three backticks) the digest leaves out; the module renders none.

## Known, and not built

- **Bale's business API for sending in bulk** (`https://tapi.bale.ai/business/bot<token>/<METHOD>`):
  a paid quota for writing to people outside an active conversation, to private chats only, files by
  `file_id` only. Its price per message and a way to read the balance are not documented. It would
  be a metered provider under the metered-provider policy. Not built.
- **Mini apps** (a page opened inside the messenger, `initData` validation, `openInvoice`). Room
  for them is this module's folder, with a task of their own when a project asks.
- **Long polling** (`getUpdates`) for a messenger or a network with no webhooks.
- **A back-office list of kept and failed updates**, and a retry of one. They are rows and log
  lines today.
- **Refunds** of a payment taken in a chat.
- **A reachability filter**: nothing skips an identity stamped `unreachableAt`.
