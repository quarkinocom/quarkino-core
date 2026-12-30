# Broadcasts

One message to an audience (M81 T81.17). A notification is one message because something happened;
a broadcast is one message because somebody decided. For an operator: what a broadcast is, what
happens when it is sent, and what its counts mean. For a module author: how to add an audience.

## What a broadcast is

| It has          | Which is                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------ |
| a **title**     | for operators. Never sent.                                                                 |
| a **channel**   | one configured notification channel. Its kind decides what the content may hold.           |
| an **audience** | a key a composed module declares, and its parameters. `GET /admin/broadcasts/` lists them. |
| a **class**     | `marketing` (the default) or `service`, which needs `confirmService: true`.                |
| **content**     | per locale: `text`, and where the kind has them a `subject`, buttons and an asset.         |
| a **status**    | `DRAFT`, then `QUEUED`, `SENDING`, and one of `SENT`, `CANCELLED`, `FAILED`.               |

The routes are under `/admin/broadcasts`, behind the capability `broadcasts:manage` (the developer
and the super-admin by default). Sending also asks for a fresh step-up.

### The class is a legal answer, and the engine does not give it

- **`service`**: about the service a person already uses. No consent is asked.
- **`marketing`**: reaches only a person whose marketing consent is recorded
  (`kernel.notifications.consent`), and every message carries the link that withdraws it.

Which of the two an announcement is, is the operator's question, decided by what the message is for
and not by what it is called (ePrivacy Directive 2002/58/EC Art. 13; the FTC's CAN-SPAM guide reads
"transactional or relationship" narrowly, by a message's primary purpose). So the form has no
default, and nothing in the engine reads the text to second-guess the choice.

Each class is sent **as a notification event**: `broadcasts.service` (group `account_updates`) and
`broadcasts.marketing` (group `marketing`). That is where three rules come from, and why a broadcast
cannot decide any of them a second way:

- **A person can switch it off**, per kind of channel, where they switch everything else. Neither
  group is mandatory and a broadcast cannot be: `groups.test.ts` pins the mandatory set, and
  `message.test.ts` holds both classes outside it.
- **Consent and the way out** are the event's `transactional` flag, the rule every other
  consent-gated message is held to.
- **The copy around the text** is the event's template, per kind and per locale.

Switching one of the two events off in the back office refuses the broadcasts of its class (409).
Their routes are not read: a broadcast names its channel.

### The text is a value

What an operator writes is sent as written. It is put into the event's template as the variable
`{{text}}` (and `{{subject}}`), escaped as every value is: in an email a tag is shown as typed and a
line break is kept; in a chat a `*` is an asterisk. Formatting, a greeting, a signature and the
unsubscribe line of a marketing message are the **template's**
(`PUT /admin/notifications/events/broadcasts.marketing/templates/{kind}`), written once per locale.
A template that does not render `{{text}}`, or a marketing one that does not render
`{{unsubscribeUrl}}`, sends nothing: each recipient is recorded as skipped with that reason.

The default locale's content is required. A person whose locale is not written is sent it.

## What happens when it is sent

`POST /{id}/send` checks the draft once more, takes it out of `DRAFT` and queues **one fan-out
job**. It answers before anybody is written to. The fan-out then:

1. reads the audience **a page at a time, by cursor**;
2. decides each person (below) and writes their **delivery**, carrying the broadcast's id;
3. enqueues each delivery to be sent, **paced** at the channel's rate;
4. moves the cursor past the page.

When every page is written and no delivery is waiting, the broadcast is `SENT` and the operator who
sent it is told (`broadcasts.finished`) with the counts.

### Who is passed over, and why it says `skipped`

Every person in the audience gets a delivery row. One who is not sent to is `SKIPPED` with the
reason, in the words `notify()` records for the same refusal:

| Reason                                                 | When                                                         |
| ------------------------------------------------------ | ------------------------------------------------------------ |
| `no email address for the email kind` (or phone)       | the account has no address of the kind's shape               |
| `recipient has no identity at this channel's provider` | a chat channel, and the person is not known at its messenger |
| `recipient has no registered device on this channel`   | a push channel, and no device                                |
| `recipient switched off <group> on <kind>`             | their own preference                                         |
| `no marketing consent for a non-transactional message` | class `marketing`, and no consent recorded for their address |
| `no unsubscribe link for a non-transactional message`  | class `marketing`, and the consent record can mint no link   |
| `the broadcast was cancelled before this was sent`     | a cancel                                                     |
| the kill switch's sentence, a kind's feature off       | the switch was thrown after the send                         |

`FAILED` is different: it was tried and a provider could not deliver it. `GET /{id}/deliveries`
lists the failures with the provider's class of what ended them, and with `status=SKIPPED` the
people passed over. A person is an account's id there, never an address.

Consent is recorded against an email address. An account without one has given none, whatever
channel the broadcast goes through.

### The rate, and what a broadcast does not delay

The pace is the channel's own: its provider's declared limit, with the operator's override
(`notifications_channel_rate_per_window`, `…_window_seconds`). Each delivery is enqueued with the
delay that puts it one interval after the one before, at nine tenths of the rate: a queue releases
a delayed job when it reaches it and not on the instant, so a schedule drawn at the limit bunches
into it. The delivery worker's cap stays, as the backstop: a message that meets a full window is
put back for about a window, and waiting spends none of its attempts. A provider that answers "come
back in N seconds" (`ChannelSendError`'s `retryAfterMs`) is obeyed the same way.

The worker's cap counts the attempts recorded in the window before it starts a send, and ten sends
start at a time, so it is not a lock: after a stall longer than the window a few sends can start
together above it. The pacing is what keeps that from happening in ordinary running, and the
vendor's own "wait" is the control when it does.

A broadcast's deliveries are enqueued with a priority, and a notification has none. The queue
serves a job without a priority before any with one, so a sign-in code is never behind an
announcement to everybody.

### Stopping one

`POST /{id}/cancel` closes the broadcast and, in the same transaction, every delivery of it still
waiting. The fan-out reads the status under a lock on the same row before it writes a page, so no
page is written after a cancel; a job already on the queue finds its delivery closed and sends
nothing. A message in a provider's hands at that instant goes, and the counts say so.

### If the worker dies in the middle

It resumes. The cursor is on the broadcast's row and moves only after a page's deliveries are
written AND enqueued; a delivery is keyed `broadcast:<id>:<account>` under a unique index, so a
page done twice is one set of rows; and a row that was written and never enqueued gets its job on
the second pass. Nobody is missed and nobody gets a second delivery.

One thing is not promised: a message a gateway accepted in the instant before the worker died is
sent again when its job is. Closing that needs the gateway's own idempotency key, which no shipped
provider has.

A fan-out that cannot go on (the audience's module is no longer composed, the channel is gone, the
job failed eight times) leaves the broadcast `FAILED` with `failure` saying why. What it had
already enqueued is still sent.

## The counts

`total`, `sent`, `failed`, `skipped`, `pending`, and `final`, which says where they came from.

**Until a broadcast ends** they are read from its deliveries when asked, and `final` is `false`.
While it is `SENDING`, `total` is how many deliveries have been written so far.

**Once it has ended** (`SENT`, `CANCELLED` or `FAILED`) and none of its deliveries waits, the
counts it ended with are kept on the broadcast's own row, and answered from there with
`final: true` and `pending: 0`. Deliveries are purged by age (the delivery log's retention, ninety
days by default) and a broadcast is kept: so are the counts it ended with. What goes with the
deliveries is the list of who failed and who was passed over (`GET /{id}/deliveries`).

| It ended by | Its counts are kept                                                                |
| ----------- | ---------------------------------------------------------------------------------- |
| finishing   | in the statement that makes it `SENT`, so a `SENT` broadcast always has them       |
| a cancel    | in the cancel's transaction, once every waiting delivery is closed                 |
| a failure   | at the failure if nothing waits, or when the last delivery it had enqueued settles |

Kept once, with one exception: a message in a provider's hands at the instant of a cancel goes,
and when its worker marks it sent (or failed) it names its delivery as it settles, and the counts
are taken again so they say what went, as the rows do. A count taken again must have the total that
was kept, so one taken while the purge is under way is never written over the kept one.

- A preview is not counted: it is a test send and carries no broadcast id.
- The audit entry of the send (`broadcast.sent`) keeps the audience's key, its parameters and its
  size when sent; `broadcast.cancelled` keeps the counts as they stood at the cancel.

## What it costs

`POST /{id}/preview` sends the draft to the operator alone and answers an `estimate`: the
audience's count, and for a metered kind whose channel states a price, the count times the price of
one unit. `null` is "not priced", which is not zero.

A text message is billed by the part, and `unitsPerMessage` says how many parts it is sent as
(#1385). The default locale's text is rendered through the class's copy, as a delivery renders it,
and counted here, with no call to the gateway, by the count every SMS provider shares
(`src/services/notifications/sms-parts.ts`): a text whose every character is in the GSM-7 alphabet
is 160 characters to one part and 153 to each of several, and a character of its extension table
(`€`, `{`, `|` and the rest) counts two; any other character, a Persian letter or an emoji, sends
the whole text as UCS-2, 70 and 67. Where the channel's unit is a part, `costMinor` is the count
times the price times the parts. `unitsPerMessage` is `null` for any other kind, or where the copy
would not be sent (the preview's answer says why).

What the figure still does not know:

- A person who reads another locale is sent that locale's text, which may run to more parts or
  fewer: the same announcement in Persian is UCS-2.
- A marketing message's opt-out link is each person's own. The one measured is the operator's.
- A person passed over costs nothing.
- A gateway that swaps characters before it sends may send fewer parts. The gateway's own report
  of what it sent is the bill.

Nothing refuses a send for its cost. The standing policy for metered channels applies unchanged: a
usage ledger, a kill switch, a spend alert and a rate alert, and deliberately no hard ceiling. A
broadcast to every account on an SMS gateway is a bill; the estimate is shown before the send, and
the two alerts fire during it.

## Adding an audience (for a module)

An audience answers **account ids by cursor**, and how many it holds. It decides nothing else:
whether a person may be written to is the engine's question, asked of every id.

```ts
import {
  BroadcastAudienceParamsError,
  defineBroadcastAudience,
} from "<core>/modules/kernel/public/broadcasts.js";

export const boughtRecently = defineBroadcastAudience<{ days: number }>({
  key: "shop.bought_recently",
  label: "Bought recently",
  labelKey: "shop.audience.bought_recently.label", // in the module's catalogue; optional
  description: "Every account with a paid order in the last N days.",
  params: (given) => {
    const days = Number((given as { days?: unknown } | null)?.days);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      throw new BroadcastAudienceParamsError("days", "is a whole number of days from 1 to 365", {
        key: "shop.audience.bought_recently.days", // the same in the module's catalogue; optional
        params: { min: 1, max: 365 },
      });
    }
    return { days };
  },
  count: ({ days }) => countBuyers(days),
  page: async ({ days }, cursor, limit) => {
    const userIds = await buyerIdsAfter(days, cursor, limit); // ORDER BY user id, id > cursor
    return { userIds, cursor: userIds.length < limit ? null : userIds.at(-1)! };
  },
});

// in the module's manifest
contributes: { broadcastAudiences: [boughtRecently] },
```

A parameter that takes one of a list says so with `paramOptions: (locale) => ({ name: [{ value, label, labelKey }] })`
(`labelKey` optional).
The list of broadcasts answers it beside the audience, so a form offers a choice: `with_identity` answers the
identity providers composed here this way.

What the definition is held to, at boot, by the composition:

- `key` is `<unit>.<name>` for the unit that declares it (bare words are the kernel's), and has one
  owner: a key two units declare does not compose.
- `label` and `description` are there: an operator sends to an audience by reading who is in it.
  `labelKey` and `descriptionKey` name the messages they are read from in the operator's language;
  without one the literal is shown to everybody.
- `count` and `page` exist. `page` answers at most `limit` ids **after** `cursor`, in an order that
  does not change between calls, and `cursor: null` on the last page. Page by a key, never by an
  offset: a row deleted behind an offset moves everybody after it forward, and one person is never
  reached. A cursor answered back unchanged fails the broadcast.
- `params`, where there is one, checks what an operator gave and answers what is stored. What it
  answers is what `count` and `page` are handed.

The kernel ships `all_users` (every active customer) and `with_identity` (`{ provider }`: every
active customer with an outside identity at that provider). A draft naming an audience no composed
module declares cannot be saved, and one whose module was since switched off cannot be sent.

Neither holds an account that holds a role: a role other than `CUSTOMER` on the account, or any
role assignment, a lapsed one included. That is the rule a merge and a session hand-off refuse an
operator's account by (`holdsARole`), in the form of a query (`holdsNoRole`), and the count, the
estimate and every page read it. An announcement is to the people the service is for; an operator
reads one before it goes by its preview. `with_identity` is held to it as well because it narrows
`all_users` and must not widen it: an operator a bot has met would otherwise be in "everybody at
the messenger" and not in "everybody". A module's own audience decides for itself, and says so in
its `description`.

An audience is read while it changes. Somebody who joins it behind the cursor during a fan-out is
not reached by that broadcast; somebody ahead of it is. A snapshot was not built: it would hold a
copy of a list of people for as long as the send takes, and consent is asked at the send either
way.

## What is not built

- A gateway's own bulk endpoint (`sendBatch`), and a gateway's own bulk message kinds. Each
  delivery is one send.
- A resume of a cancelled broadcast, and a schedule changed after the send.
- A list of everybody a broadcast reached. The sent are a count.
- A snapshot of the audience at the send.
