---
id: POST /webhooks/chat/{channelId}/{proof}
auth: machine
feature: "chat_bots"
test: test/endpoint/webhooks/chat-bots.test.ts
dependsOn:
  - POST /admin/notifications/channels/
i18n: n/a
notes: "🔒 The path's last segment is the proof, because Bale's setWebhook takes a URL and nothing else. The request log censors it; a proxy's must too."
perf:
  notBenchable: "an accepted delivery needs the secret a messenger was given by `chat:webhook:set`, and each one is a new update id, a row and a job; a load test measures the queue and Redis, and a refused one measures a single primary-key read"
---

# POST /webhooks/chat/{channelId}/{proof} — scenarios

- **Auth:** machine · **Feature:** `chat_bots` · **Test:** `test/endpoint/webhooks/chat-bots.test.ts`
- Where a messenger that returns **no secret** posts a bot's updates. Bale's `setWebhook` takes one
  parameter, `url`: there is no `secret_token` and so no header. The secret the module makes is
  therefore the last segment of the URL Bale is given. Everything after the proof is
  [`POST /webhooks/chat/{channelId}`](POST_webhooks_chat_channelId.md)'s: one handler serves both.

## What can go wrong that a status code does not say

**A secret in a path is written down by everything that sees the path.** This instance's request
logger censors the segment (`config/log-redact.ts`: the line reads
`/webhooks/chat/<channel>/[redacted]`), and S7 holds it. A reverse proxy in front of the instance
writes its own access log and knows nothing of that: `docs/chat-bots.md` tells the operator to
censor the path there, and to rotate with `quarkino chat:webhook:set` if a log has been shared.
This is weaker than a header and it is what Bale offers; the alternative, an unauthenticated
webhook, is worse.

**A header proves nothing here, and this path proves nothing for a header dialect.** A Bale
channel is not accepted for carrying the right value in Telegram's header on the other path, and a
Telegram channel is refused on this one even with its own secret as the segment (S3): a channel's
stronger proof must not be reachable through this door.

**The segment is compared like a password**: as a digest, in constant time, and against a secret
nobody holds where the channel has none, so `/webhooks/chat/<id>/undefined` and an empty stored
secret prove nothing (S2).

## What the lenses produced

- **Security** asked whether the secret can leak through a `Referer`. The route is posted to by a
  server and answers JSON to it; no page is ever served from it. Dismissed.
- **Security** asked whether the router's own 404 for a wrong path shape says anything. A request
  with a third segment is the router's 404 and names no channel. Dismissed.
- **Operator** asked how the secret is rotated without downtime. It is not without a gap: the
  messenger is told the new URL and then the channel is written, and a delivery between the two is
  a 401 the messenger sends again. Recorded; Bale's retry on a non-200 is itself not documented.

| #   | Given / When                                                              | Then                                                                | Class              |
| --- | ------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------ |
| S1  | a Bale channel with its webhook set, an update, the right segment         | 200 `{ok:true}`; one `PENDING` row and one job                      | happy + round-trip |
| S2  | 🔒 AC5: a wrong segment, a prefix of the right one, a longer one          | 401 each; no row, no job                                            | unauth             |
| S3  | 🔒 AC5: a Telegram channel posted to here, with its secret as the segment | 401: the header dialect is not served through the path's door       | unauth             |
| S4  | a channel id that does not exist, with another channel's right segment    | 401, the same body                                                  | notfound           |
| S5  | AC6: the same `update_id` twice and five times at once                    | one row; the handler ran once                                       | conflict           |
| S6  | AC11, AC7, AC8 on a Bale bot                                              | as the header path's S7, S8, S9: the dialect changes the proof only | happy              |
| S7  | 🔒 the request logger's line for this path                                | the segment is `[redacted]`                                         | pii                |
| S8  | the feature `chat_bots` switched off                                      | 404, whatever is presented                                          | feature-gate       |
| S9  | `chat:webhook:set` run again                                              | a new secret; the old segment is 401                                | conflict           |

**Not applicable:** `forbidden`, `ownership`, `list`, `locale`, as the header path;
`validation` beyond S11 of the header path (the body is the same); `ratelimit` (no ceiling of its
own, for the same reason).
