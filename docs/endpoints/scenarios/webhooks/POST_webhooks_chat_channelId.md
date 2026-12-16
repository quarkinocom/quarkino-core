---
id: POST /webhooks/chat/{channelId}
auth: machine
feature: "chat_bots"
test: test/endpoint/webhooks/chat-bots.test.ts
dependsOn:
  - POST /admin/notifications/channels/
i18n: n/a
notes: "🔒 The header is the proof. One answer, 401, for every way of not proving it. 200 before any handler runs."
perf:
  notBenchable: "an accepted delivery needs the secret a messenger was given by `chat:webhook:set`, and each one is a new update id, a row and a job; a load test measures the queue and Redis, and a refused one measures a single primary-key read"
---

# POST /webhooks/chat/{channelId} — scenarios

- **Auth:** machine · **Feature:** `chat_bots` · **Test:** `test/endpoint/webhooks/chat-bots.test.ts`
- Where a messenger whose webhook returns its secret in a **header** posts a bot's updates
  (Telegram: `X-Telegram-Bot-Api-Secret-Token`). The module is `chat_bots` (M81 T81.16), which is
  opt-in: an instance that does not name it has no such route. Its twin for a messenger that
  returns no secret is [`POST /webhooks/chat/{channelId}/{proof}`](POST_webhooks_chat_channelId_proof.md);
  the two share one handler and this document's rules.

## What can go wrong that a status code does not say

**The proof decides whether there is an update at all.** It is compared before the body is parsed,
in constant time, as two digests, and the comparison is made even when there is nothing to compare
with. A channel that does not exist, is not a bot's, is switched off, never had its webhook set, or
was shown the wrong secret are **one answer**: 401 `{"error":"unauthorised"}`. So the route says
nothing about which channel ids exist, and an empty stored secret is not matched by an empty
header (S3).

**A channel is served on its own dialect's path only.** A Bale channel has no header to present and
is refused here whatever the header says, and a Telegram channel is refused on the path route with
its secret as the segment. The stronger proof cannot be reached through the weaker one's door: a
path is written to every proxy's access log, a header is not.

**200 is "received", not "handled".** The update becomes a row (unique by channel and the
messenger's `update_id`) and a job that says "this chat has something waiting". The handler runs in
the worker. Three properties follow, and each has its own scenario:

- **Once.** A second delivery of an update is the insert the unique index refuses. No lock, no
  look-then-write: five deliveries at once leave one row and one handler turn (S6).
- **In the chat's order.** A chat's updates are handled by rising id, one at a time, by whoever
  holds the chat's turn. Two chats are two turns (S9, over real connections, posted out of order).
- **At least once.** A handler that threw is run again for the same update after a wait that
  grows, and the chat's later updates wait behind it. After the last try the update is kept as
  `FAILED` for an operator and the chat goes on (S7).

**The one update answered inside the request** is `pre_checkout_query`: the messenger cancels a
payment whose question is not answered within ten seconds, and a chat's turn may be held longer
than that. It is answered yes only for a payment attempt that is still open and whose amount and
currency are the question's (`test/integration/chat-bots-invoice.test.ts`).

**A body that is not an update is 200 and ignored.** The messenger cannot mend it, and an error
would only be delivered again.

## What the lenses produced

- **Security** asked whether the 401 can be told apart by timing for a known and an unknown
  channel. The digest comparison runs in both; the database read does too (a primary-key lookup
  that finds nothing). Not measured: recorded as a property of the code, not of a benchmark.
- **Security** asked what a stolen secret buys. Everything a messenger can say: an update "from"
  any subject. It is why a handler's sign-in rests on the four checks in `docs/chat-bots.md`, why
  a payment notice is compared again at the settlement, and why `chat:webhook:set` rotates.
- **Operator** asked how they learn an update failed. It is kept (`chat_bots_updates`, `FAILED` or
  `KEPT`, with the reason) and logged at error level. There is no back-office list of them yet:
  dismissed here, recorded in `docs/chat-bots.md` as not built.
- **Customer** asked what is kept of what they wrote. The messenger's object, thirty days, deleted
  with their account; it is not in their export, and the model's declaration says why.

| #   | Given / When                                                                    | Then                                                                         | Class              |
| --- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------ |
| S1  | a Telegram channel with its webhook set, an update with the right header        | 200 `{ok:true}`; one `PENDING` row and one job; no handler has run           | happy + round-trip |
| S2  | 🔒 AC5: a wrong header, a prefix of it, a longer one, none                      | 401 each; no row, no job                                                     | unauth             |
| S3  | 🔒 AC5: a channel switched off; one whose webhook was never set                 | 401; an empty stored secret is matched by nothing                            | unauth             |
| S4  | 🔒 AC5: a Bale channel posted to here, with its secret as the header            | 401: a channel accepts its own dialect's proof only                          | unauth             |
| S5  | a channel id that does not exist, with another channel's right secret           | 401, the same body: the route does not say which channels exist              | notfound           |
| S6  | AC6: the same `update_id` twice, then five times at once, then after it is done | 200 each; one row; the handler ran once and one reply was sent               | conflict           |
| S7  | AC8: a handler that throws on update 1, with update 2 behind it                 | 1 is retried after its wait, 2 waits; after five tries 1 is `FAILED`, 2 runs | happy              |
| S8  | AC11: a first message from a new subject, the messenger listed by the operator  | an account with no email is made, the identity linked, a reply sent          | happy + round-trip |
| S9  | AC7: three updates of one chat over three connections, highest id first         | handled 101, 102, 103, never two at once; another chat's at the same time    | conflict           |
| S10 | the feature `chat_bots` switched off                                            | 404, whatever is presented                                                   | feature-gate       |
| S11 | a body that is JSON and not an update                                           | 200; nothing recorded                                                        | validation         |
| S12 | the same `update_id` on two bots                                                | two updates: the id is the channel's                                         | happy              |

**Not applicable:** `forbidden`, `ownership` (a machine surface: there is no actor to lack a
capability, and the channel is named by the path); `list`; `locale` (a fixed JSON body); `pii` (the
answer is `{"ok":true}` or a fixed error word); `ratelimit` (no ceiling of its own: throttling a
messenger drops updates it will not send again after 24 hours).
