---
id: GET /realtime/topics/{topic}/events
auth: public
feature: realtime
test: test/endpoint/realtime/topic-events.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The log by HTTP. Public by route, authorised by the topic's kind; a refusal and an absent topic are one 403."
perf:
  notBenchable: "it reads a Redis log that expires; the bench harness seeds Postgres, so a run would measure an empty topic"
---

# GET /realtime/topics/{topic}/events — scenarios

- **Auth:** public by route; the topic is authorised by its kind · **Feature:** `realtime`
- **Test:** `test/endpoint/realtime/topic-events.test.ts`

## The same log, the same door

This is the stream's log read by an ordinary request: for a client that polls, for a proxy that
will not hold a response open, and for a test. It answers under the authorisation the stream uses
(`authoriseTopics`), so a topic that may not be read and one that does not exist are the same 403
with the same body (S3). It is never a 404: the status would say which ids exist.

`cursor` in the answer is what the next request sends as `after`. `reset: true` says the cursor
sent could not be continued (the log expired, or was trimmed past it): the client reloads what it
shows from the module's own API and goes on from the cursor answered.

| #   | Given / When                                                                | Then                                                                                     | Class        |
| --- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------ |
| S1  | two events on a person's own topic                                          | 200 with both, in order, the cursor of the last, `private, no-store`                     | happy 200    |
| S2  | `limit=2`, then `after` the cursor answered; an empty topic; a stale cursor | 1–2 then 3–4 with `closed: true` at the end; empty, not missing; `reset: true`           | list         |
| S3  | 🔒 a refused topic, an absent one, an undeclared kind, another person's own | 403 `realtime.no_topic_allowed`, one identical body; nothing of the event in any of them | ownership    |
| S4  | nobody signed in, and a garbage token, on a kind that is not public         | 401 both; a public topic answers 200 to nobody                                           | unauth       |
| S5  | `after` that is not a cursor; `limit` 0 and 1001; a stray parameter         | 400 naming the field                                                                     | validation   |
| S6  | the feature `realtime` off                                                  | 404                                                                                      | feature-gate |
| S7  | a topic of a live kind (#181 B4), by somebody who may read it               | 400 `realtime.live_kind_not_readable`: nothing of it is kept (`live.test.ts` L3)         | validation   |

**Not applicable:** `round-trip` and `conflict` (a read), `notfound` (deliberately a 403: S3),
`forbidden` as a class of its own (the capability audience is asserted on the stream, S8 there, by
the same function), `locale` (an event's data is the module's), `ratelimit` (the tier's limit, not
one of its own), `pii` (the response carries events, never a user's record).

**Perf:** not benchable with the harness as it is: see the front-matter. The work is one `HMGET`,
one `XRANGE` and the audience's check.
