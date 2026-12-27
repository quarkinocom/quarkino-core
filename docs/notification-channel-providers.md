# Notification channel providers

How a way of reaching a person is added (M81 T81.15, D81.13). For an operator: what a channel's
type is, and what happens to a channel whose module is gone. For a module author: the contract.

## Kinds and providers

A **kind** is what a message is: `email`, `inbox`, `sms`, `push`, `chat`. Templates, consent,
preferences, quiet hours and reports attach to the kind. The kinds are the kernel's list
(`CHANNEL_KINDS`, `src/services/notifications/channels/kinds.ts`); a module adds none.

A **provider** is one way of sending a kind: an SMTP connection, an SMS gateway, a messenger's bot.
It has a `type` (`SMS_TWILIO`), and a **channel** is one configuration of a provider: its
credentials, whether it is on, which destinations it accepts. An instance may hold several channels
of one type, and an event's route lists channels in the order they are tried.

A provider is a **contribution**. The kernel contributes the six it ships, a module contributes its
own, and both go through one slot, `notificationChannelProviders`
([`extension-points.md`](extension-points.md)):

```ts
import { defineChannelProvider } from "<core>/modules/kernel/public/notification-channels.js";

export const exampleGateway = defineChannelProvider({
  type: "EXAMPLE_GATEWAY",
  labelKey: "example.channel.name",
  kind: "sms",
  renderContract: "text",
  configFields: [
    { name: "apiKey", labelKey: "example.channel.api_key", type: "string", required: true, secret: true },
  ],
  limits: { maxAttempts: 3, ratePerWindow: 60, windowSeconds: 60 },
  receipts: "none",
  send: async (config, message) => { /* … */ },
  verify: async (config) => { /* … */ },
});

// in the module's manifest
contributes: { notificationChannelProviders: [exampleGateway] },
```

Nothing of the kernel is edited: no enum, no migration, no list of types. What the definition is
held to, at boot, by the composition:

- `type` is 2 to 40 of upper-case letters, digits and underscores, and has **one owner**: a type two
  units declare does not compose, and the refusal names both.
- `labelKey` is the message that names it to an operator, in the module's own catalogue. It is optional:
  without one the panel shows the `type` (#210).
- `kind` is one of the kernel's, and `renderContract` one of the contracts
  (`src/services/notifications/render/contracts.ts`).
- `send` and `verify` exist. `receipts` is `none`, `webhook` (with `parseReceipt`) or `poll` (with
  `fetchReceipts` and `receiptPoll`).
- A field is not both a `secret` and part of the sender `identity`, nor a `secret` and what a
  secret is scoped to.
- A `chat` provider has `addressedIdentity` (below), and no other kind has it.

[`sms-gateways.md`](sms-gateways.md) says what an SMS gateway declares beyond this (patterns,
receipts, cost) and [`push-notifications.md`](push-notifications.md) what a push provider does.
The rules every metered provider inherits are unchanged: its declared `limits` are the rate cap
the worker enforces per channel, an operator's setting overrides them, the kill switch and the
usage ledger read the cost `send` returns.

### What a provider says about a failure

`send` rejects with a `ChannelSendError(failureClass, message)`, or `classify(err)` names the class:

| Class             | Meaning                                                | What the worker does                         |
| ----------------- | ------------------------------------------------------ | -------------------------------------------- |
| `retry_here`      | this attempt failed, the provider is fine              | retries the same channel, to its cap         |
| `retry_elsewhere` | this provider cannot serve the message now             | tries the route's next channel               |
| `terminal`        | nothing will fix it: the recipient refused, or is gone | ends the delivery; no other channel is tried |

A recipient who has blocked a bot is `terminal`. A rate limit the vendor answers with a wait is
`retry_here`: the job goes back to the queue. The message never carries the vendor's own words or a
credential.

**A vendor that says how long to wait** (HTTP 429 with `Retry-After`, a bot API's `retry_after`) is
passed on, and the worker obeys it (M81 T81.17):

```ts
throw new ChannelSendError("retry_here", "the gateway asked us to slow down", err, {
  retryAfterMs: seconds * 1000,
});
```

The job is put back for that long and tried on the same channel again. The wait spends none of the
job's own attempts; the provider's `limits.maxAttempts` still ends a vendor that says "wait" every
time. A wait longer than an hour is held to an hour.

### Its rate, and its price

`limits.ratePerWindow` over `limits.windowSeconds` is the rate the worker holds the channel to, and
the rate a broadcast is paced at ([`broadcasts.md`](broadcasts.md)). Declare what the vendor
publishes; where it publishes none, declare a conservative one and report `retryAfterMs`. A message
that meets a full window waits, and waiting is not a failed attempt.

**The rate is a reservation** (#1451). Before each send the worker takes one of the channel's slots
from a sliding-window log in Redis, in one script that trims what has left the window, counts, and
adds only while the count is under the rate, by the store's own clock. Ten jobs at once, or several
worker processes, cannot pass it together, and a burst at a window's edge cannot double the rate as
a fixed window would. A slot is spent by its attempt whatever the vendor answers; a channel moved
past for its attempt cap takes none.

**While Redis cannot be asked** (refused, or no answer in a second and a half), the worker falls
back to what the cap was before: the channel's attempts in the window, counted in the database. It
neither stops every message nor sends without a cap; the count can let a window carry up to the
worker's concurrency over the rate. The log says so once when it begins and once when the store
answers again. A store that comes back empty has no log, so the first window after it is counted
from nothing.

A metered provider may say what one billing unit costs on a configuration, for a broadcast's
estimate. It reads no secret, and `null` is "not stated":

```ts
pricePerUnit: (config) => statedUnitPrice(config, "segments", "EUR"),
```

`send` still returns what each message did cost, which is what the usage ledger records.

## The `chat` kind

A message in a conversation with a bot. The feature `chat_notifications` switches the kind (off by
default): with it off no chat channel can be added, a message of the kind is recorded as skipped,
and one already queued is refused at the worker. The kind is **not metered**: no cost per message,
no kill switch. Its provider's declared rate is enforced like any other's.

The kernel ships **no** provider of the kind. A module brings one.

### Who it reaches

A chat is addressed by an **outside identity** ([`identities.md`](identities.md)): the person's
subject at an identity provider, which is the messenger's own id for them. Which identity provider
is the **channel's** to say, because one provider may speak to several messengers and a channel is
one bot of one of them:

```ts
addressedIdentity: (config) => (config as { dialect: string }).dialect, // "telegram"
```

The engine does the rest. A delivery of the kind holds the **account**. Where the message is about
to be sent, the worker finds that account's subject at the identity provider the channel names and
hands it to `send` as the message's `to`. The provider reads no identity itself.

A person with **no identity** at the channel's provider is **passed over**: the attempt is recorded
as `REFUSED` with `recipient has no identity at this channel's provider`, nothing is counted
against the channel (not its rate, not its health), and the route's next channel is tried, which
may be a bot of another messenger. With no identity at any, the delivery ends failed and terminal,
saying so. This is what a push channel does for a person with no device.

An operator's test of a chat channel goes to the operator's own subject, and is refused
(`notification.test_no_chat_identity`) where they have none.

### What it is handed

```ts
interface ChatChannelMessage {
  shape: "chat";
  to: string; // the subject
  text: string;
  format: "plain" | "markdown";
  media?: { assetId: string; caption?: string };
  buttons?: ReadonlyArray<{ text: string; url?: string; data?: string }>;
}
```

- **`text` in `markdown` is the engine's own markup, not a messenger's**
  (`src/services/notifications/render/chat-markdown.ts`): `*bold*`, `_italic_`,
  `[label](https://…)`, and a backslash before any of `\ * _ [ ] ( )` makes it literal. Nothing
  nests, and a marker with no partner is itself. **The provider renders it**:
  `chatMarkdownSpans(text)` returns the runs (plain, bold, italic, link), and the provider writes
  each in its messenger's form with its messenger's escaping, or sends `chatMarkdownToPlain(text)`.
  One messenger takes a `parse_mode` and another takes none and reads every text as its own
  Markdown, so a text escaped for one shows its backslashes in the other.
- Every **value** the engine interpolates is escaped (`escapeChatMarkdown`), so a person's name
  cannot become bold, or a link to somewhere else.
- **Buttons**: at most eight; each has a label and exactly one of `url` (http or https) and `data`
  (at most 64 bytes, what the bot receives back). A message that breaks this is refused **at the
  render**, before anything is sent: the delivery is recorded as skipped with the reason.
- **`media`** is one asset. No template sets it; it is there for a sender that composes a message
  itself.
- The engine does not cut `text` to a length: a messenger's limit is its provider's to apply.

### Its templates

A chat template is a body and, optionally, buttons, per locale
(`PUT /admin/notifications/events/{key}/templates/chat`, `buttons`). A label, a link and a button's
data may hold the event's placeholders. Buttons on a template of another kind, nine of them, or one
that neither links nor answers, are refused at save (422, `details.fields.buttons`). The `subject` a
template also has is not sent.

## A channel whose provider is not composed

A channel row names its provider by type, in text. If an instance stops composing the module that
brought the provider, its channels stay:

- **The instance boots.** At boot, the API and the worker each log one warning naming the channels
  they cannot use.
- **The back office lists the channel** with `available: false`, and its kind and config fields are
  then not known.
- **It sends nothing.** It is not among its kind's candidates; a delivery whose route names it
  records the attempt as `REFUSED` (`no provider registered for this channel type`) and tries the
  next channel.
- **Nothing is changed in the row.** Composing the module again brings the channel back as it was.

Creating a channel of a type no composed unit declares is refused
(`notification.channel_type_unregistered`).
