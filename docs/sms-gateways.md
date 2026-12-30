# SMS gateways

How a text message leaves an instance, what an approved pattern is, and how a gateway is added.
The first gateway that sends patterns is IPPanel (`SMS_IPPANEL`); Twilio (`SMS_TWILIO`) sends text
only. Nothing below is specific to either.

## Two forms of a text message

- **Text.** The instance renders the event's SMS template and hands the gateway the words.
- **An approved pattern.** The words are written and approved in the gateway's own panel, with
  placeholders. The instance sends the pattern's code and a value for each placeholder, and no text
  at all. Some markets require this for a sign-in code: free text carrying one is delayed or
  dropped.

Not every gateway makes the distinction. One that does declares it (`patterns`, below); one that
does not sends text whatever an event asks for.

## An event says which form it takes

`smsForm`, on the event, declared in code and editable by an operator
(`PATCH /admin/notifications/events/{key}`):

| Form      | On a gateway that sends patterns                                           |
| --------- | -------------------------------------------------------------------------- |
| `pattern` | the pattern bound on the channel, or nothing: never free text in its place |
| `text`    | the rendered text, even where a pattern is bound                           |
| `either`  | the pattern where one is bound, else the text (the default)                |

An event that carries a code or a token declares `pattern`: `auth.otp_code_sms` and
`account.phone_change_confirm`. With none bound on a channel, that channel refuses the delivery with
the reason and the route's next channel is tried; with no other channel the delivery is recorded as
failed. A send never waits on a gateway: `notify()` queues, and the worker sends.

## A pattern belongs to a channel

A pattern is approved under one gateway account, so its code is the channel's, per event, audience
and language. Two channels have two codes for the same notification.

```
PUT /admin/notifications/channels/{id}/patterns
{
  "eventKey": "auth.otp_code_sms",
  "audience": "USER",
  "locale": "fa",
  "patternRef": "apv2ulg289",
  "params": [
    { "param": "verification-code", "variable": "code" }
  ]
}
```

`params` is an ordered list: the gateway's own placeholder name, and the event variable that feeds
it. The two names are never assumed to agree. A gateway that takes values by name reads the names; one
that takes them in order reads the order. `GET /admin/notifications/channels/{id}/patterns` says
which (`params: "named" | "positional"`) and lists what is bound.

Where the gateway can be asked about a pattern, it is asked at save. A code it does not know and
parameters that are not the pattern's are refused; `check` in the answer says whether the pattern
is approved; a gateway that cannot be reached is not a refusal, and `check` is null.

A value reaches the gateway as a person reads it: an amount with the currency's symbol on its own side
and the language's digits, a date in the instance's calendar, "the courier" or "not given" where the
order holds none. No parameter is ever empty: what has no value is sent as `-`. An empty one went out as
it was; a gateway that refuses it answers 422, which is final, so no other channel was tried and the
customer got nothing, with only a failed delivery in the log to say so.

A recipient's language is tried first, then the instance's default. An instance with one gateway
may instead keep a single code on the SMS template (`patternRef`, `patternArgs`); a binding on the
channel wins over it.

## Setting up IPPanel

1. In the gateway's panel, make an access key (Developers > Access Keys) and note a sender line.
2. `POST /admin/notifications/channels/` with `type: "SMS_IPPANEL"` and
   `config: { apiKey, fromNumber }`. The key is stored encrypted and never returned. Optionally
   `pricePerMessageMinor` and `currencyCode` for the usage ledger, and `destinationMatch`
   (`["+98"]`) so the channel serves only the prefixes the gateway reaches.
3. `POST /admin/notifications/channels/{id}/verify`: asks for the account's credit, which costs
   nothing and proves the key.
4. In the gateway's panel, write a pattern for each event that needs one and wait for it to be
   approved. Bind each with the request above.

What is used of the gateway's API (Edge v1, `https://edge.ippanel.com/v1`, read 2026-10-11):
`POST /api/send` with `sending_type` `webservice` and `pattern`, `GET /api/payment/credit/mine`,
`GET /api/patterns/{code}`, and for delivery `GET /api/report/recipients` and
`GET /api/report/by_bulk`. The key travels as the bare `Authorization` value.

A failure is read from the HTTP status first: a refused key (401, 403) sends the delivery to the next
channel; a refused request or something that is not there (422, 404) is final; anything else 4xx or
5xx goes to the next channel; a timeout is retried on the same one. `meta.message_code` is read only
under a status that says success, because the live gateway answers a 404 with the code its
documentation gives for a refused key. The gateway documents no code for an account out of credit,
so that case travels as "anything else".

Checked against the live gateway on 2026-10-11: both sends are accepted with `200-1` and an outbox
id; a pattern is delivered within seconds and an ordinary text within minutes; a sender line may be
alphanumeric (`+98PRO`), and the gateway may send from another line than the one named; a pattern's
`variable` list may be null, so its placeholders are read from its text.

## Whether a message reached the handset

A provider declares one of three receipt modes, and an attempt's `receiptState` follows from it:

| `receipts` | What the gateway does                      | The attempt after a send                           |
| ---------- | ------------------------------------------ | -------------------------------------------------- |
| `none`     | says nothing after accepting               | `not_supported`, for good                          |
| `webhook`  | calls back (`parseReceipt` reads the call) | `pending`, until the call says `delivered` or not  |
| `poll`     | answers when asked (`fetchReceipts`)       | `pending`, with the gateway's id and a time to ask |

A polled attempt is first asked about thirty seconds after the send, then at doubling intervals up
to an hour, on the notification scheduler's own tick. A final answer makes it `delivered` or
`undelivered` (with the gateway's code) and it is not asked about again. After a day with no final
answer it is `unknown`: not a failure, and nothing is sent again, because the message may have
arrived. A gateway that cannot be asked changes nothing and is asked again on the next tick. No
answer to a poll, of either kind, touches the channel's breaker: a handset that was off says nothing
about whether the gateway can be reached. One run asks about at most the provider's own
`receiptPoll.messagesPerRun` messages per channel.

Where the gateway also reports what the message really cost and how many parts it was, those
replace the estimate on the attempt, which is the usage ledger's row.

IPPanel is polled. `message_status` `2` is delivered; `3` (not delivered) and `4` (a blacklisted
number) are undelivered, with that digit as the code; `0`, `1` and an absent status are not answers
yet. Its `cost` is recorded as reported, in the channel's `currencyCode`, which for this gateway is
the account's own currency: state `pricePerMessageMinor` in the same unit.

## Adding a gateway

A gateway is a `NotificationChannelProvider` (`src/services/notifications/providers/types.ts`).
Copy `sms-ippanel.provider.ts` for one that sends patterns, `sms-twilio.provider.ts` for one that
does not. It declares:

- `type`, `kind: "sms"`, `renderContract: "text"`;
- `patterns: { params: "named" | "positional" }` if it sends approved patterns, and then its `send`
  accepts a `pattern` message (`patternRef`, `args` in order, `values` by name) beside a `text` one;
- `configFields`, with the credential marked `secret` (stored encrypted, masked on read) and any
  field the credential is only valid against marked `scopesSecret`. The API host is a constant in
  the file, never a field;
- `limits`, `receipts` (`none`, `webhook` with `parseReceipt`, or `poll` with `fetchReceipts` and
  `receiptPoll`; the registry refuses a mode without its reader), `send`, `verify` (free, proves the
  credential), `classify` (which failures are final, which go to the next channel);
- optionally `describePattern`, which makes a binding checked at save.

`send` returns what it cost (`units`, `unitKind`, `costMinor`, `currencyCode`); the usage ledger and
the kill switch read that. A polled gateway also returns `providerMessageId`, its own id for the
message, which is what it is later asked about. An error never carries the gateway's own message or the credential.

A gateway is contributed, not registered by name (M81 T81.15): wrap it in `defineChannelProvider`
and list it under `notificationChannelProviders`. A module lists it in its own manifest and edits
nothing of the kernel: no enum, no migration, no schema list. A gateway the kernel itself ships
takes one line in `KERNEL_CHANNEL_PROVIDERS` (`providers/kernel.ts`) and one in `KIND_FOR_TYPE`
(`channels/kinds.ts`). [`notification-channel-providers.md`](notification-channel-providers.md) is
the guide. Either way it brings its tests over recorded answers, and three guards name the rest when
it is forgotten: the provider census (`providers/registry.test.ts`), the raw-fetch boundary
(`test/unit/safe-fetch.test.ts`), and the message catalogue for the config labels.
