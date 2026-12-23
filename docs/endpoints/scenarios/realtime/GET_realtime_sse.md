---
id: GET /realtime/sse
auth: public
feature: realtime
test: test/endpoint/realtime/sse.test.ts
dependsOn: []
settings:
  - realtime_heartbeat_seconds
  - realtime_recheck_seconds
  - realtime_max_connections_per_user
  - realtime_max_connections_per_process
  - realtime_max_topics_per_connection
  - realtime_max_connection_minutes
i18n: n/a
notes: "A stream: read from a listening app, never with `inject`. Public by route, authorised per topic by its kind."
perf:
  notBenchable: "a response that stays open has no latency to measure; what is bounded is the queue per connection, which S10 asserts"
---

# GET /realtime/sse — scenarios

- **Auth:** public by route; each topic is authorised by its kind · **Feature:** `realtime`
- **Test:** `test/endpoint/realtime/sse.test.ts`

## 🔴 Every wrong implementation of this route still answers 200

A stream's failure is silent. A client that misses an event shows a shorter answer, one that is
handed an event twice shows a word twice, and one that reads another person's topic shows nothing
wrong at all. A status code tells none of them apart, so the rows below are chosen by what would
still pass: the reconnection (S2, S4), the window between the backlog and what is live (S3), the
refusal that must not say whether a topic exists (S6), and the reader that stops reading (S10).

The response is written to the raw socket. `app.inject` buffers a response and never returns for
one that stays open, so every case listens on a port and reads with `fetch`
(`test/helpers/realtime.ts`). Redis is real: the hub is two connections to it.

| #   | Given / When                                                                         | Then                                                                                                      | Class        |
| --- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ------------ |
| S1  | a subscriber on each of two apps, three publishes                                    | both receive the three in order, each with its topic, offset and an `id`; `rt.subscribed` comes first     | happy 200    |
| S2  | a reader disconnected after offset 2 returns with `Last-Event-ID`, then `cursor`     | offsets 3 and 4 once each, then what is live; five exist and it is handed three                           | happy 200    |
| S3  | 🔴 a publish lands between the subscription and the backlog read                     | it arrives exactly once, in order                                                                         | contract     |
| S4  | two topics on one connection, reconnected with the last `id`                         | each resumes from its own offset                                                                          | contract     |
| S5  | a cursor whose log is gone                                                           | `rt.reset` for the topic, then the new log from its start                                                 | contract     |
| S6  | 🔒 a refused topic, an absent one, an undeclared kind, each beside an allowed one    | `rt.denied`, identical but for the name; the allowed one is served; the refused one's events never arrive | pii/leak     |
| S7  | 🔒 an owner's topic asked by another person, by nobody, with a garbage token         | `rt.denied` beside another topic, 403 alone; 401; 401. A public topic needs nobody                        | ownership    |
| S8  | 🔒 a capability kind asked by a holder, by an operator without it, by a customer     | 200; 403; 403                                                                                             | forbidden    |
| S9  | an idle connection; a terminal event; the last topic's terminal event                | `: hb`; `rt.closed` and the topic is dropped; the response ends. A late reader is handed all of it        | contract     |
| S10 | 🔴 a reader that never reads, far more published than a socket holds                 | `rt.lagging`, closed, and what waited for it never passed the queue's byte limit                          | contract     |
| S11 | pieces that waited for a late reader, on a kind that joins them                      | fewer events than were published, and their text adds up to it exactly                                    | contract     |
| S12 | 🔒 an access token that runs out in two seconds; an account deactivated              | `rt.reauth` and the response ends, both times; the account cannot reconnect (401)                         | unauth       |
| S13 | 🔒 a module stops letting a person into one of two topics                            | `rt.denied` for it at the next recheck; the other is still served, and nothing of the first arrives       | forbidden    |
| S14 | an allowed origin; another origin                                                    | the CORS, `Vary`, language and security headers a JSON route answers with; no origin named for the other  | contract     |
| S15 | a module's route calling `streamTopic`, with and without `Accept: text/event-stream` | the stream; the route's JSON; and the JSON when the layer is off                                          | happy 200    |
| S16 | the feature `realtime` off                                                           | 404                                                                                                       | feature-gate |
| S17 | seventeen topics; no `topics`; a cursor nobody issued                                | 400 `realtime.too_many_topics`; 400; 400 `realtime.invalid_cursor`. Sixteen are served                    | validation   |
| S18 | one client, then five hundred                                                        | the hub holds two Redis connections both times, and one publish reaches all                               | contract     |

**A principal's ticket** over the event stream (#181 B3) is P9 of
`test/integration/realtime-principal.test.ts`: admitted from the page it was issued to, with CORS
for exactly that page and no credentials; 403 `auth.origin_not_allowed` from another.

**A live kind (#181 B4).** A topic of a kind declared `delivery: "live"` is served on an event stream as any
other, with three differences proven in `test/endpoint/realtime/live.test.ts`: its events carry
offset 0 and leave the connection's cursor where it was (L1, L2: `rt.subscribed` lists it as `:0`
whatever cursor was sent); a reader who comes back is handed none of them (L4); and a reader whose
queue waits loses them on arrival and keeps its connection (L5).

**Not applicable:** `round-trip` and `conflict` (nothing is written), `list` (not a collection: the
catch-up route is the paged read), `locale` (an event's data is the module's; the response carries
`Content-Language` as every route does, asserted in S14), `notfound` (a topic that does not exist is
deliberately not a 404: S6).

## The ceilings (M81 T81.4)

`test/endpoint/realtime/limits.test.ts`, on two apps that share one Redis, as two API processes do.
A ceiling fails silently in both directions: one that does not hold lets a sixth connection in and
the sixth works; one that holds too well locks a person out after a process died.

| #   | Given / When                                                                            | Then                                                                                                                 | Class     |
| --- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------- |
| L1  | a person with five connections (three streams, two sockets) asks for a sixth            | 429 `realtime.too_many_connections`, `Retry-After` 15, on either transport; the count stays 5; after one closes, 200 | conflict  |
| L2  | three connections on each of two apps, a ceiling of six, a seventh on either            | 429 on both; neither process holds six, only the store does                                                          | contract  |
| L3  | 🔴 twelve openings at once across two apps, a ceiling of five                           | exactly five 200 and seven 429                                                                                       | contract  |
| L4  | a process stops saying its five are alive and removes nothing                           | 429 until three heartbeats have passed, to the millisecond; then 200, and the count is 1                             | edge      |
| L5  | a process that is alive, over four heartbeats                                           | its five are still counted: a sixth is 429                                                                           | contract  |
| L6  | a ceiling saved through `PATCH /admin/settings/{key}`: 2, then 3; topics per connection | the third connection is 429, then 200, with no restart; three topics are 400 at a ceiling of two                     | contract  |
| L7  | a ceiling of 0, then −4                                                                 | read as 1: a second connection is 429, never "no ceiling"                                                            | edge      |
| L8  | a process at its ceiling of two (a person and a guest), a third from anybody            | 503 `realtime.unavailable`, `Retry-After` 1 to 5, on either transport; nobody was counted; `/health` is 200          | contract  |
| L9  | eleven openings in a minute by nobody signed in, from one address                       | ten are served, the eleventh is 429 `error.rate_limited`; a person at that address is still served                   | ratelimit |
| L10 | a guest's connection, `realtime_max_connection_minutes` 2                               | it ends no later than two minutes from now, though no token ends it                                                  | contract  |

What a stopping process does to these connections is `test/integration/realtime-shutdown.test.ts`.

## What the lenses found

- **Customer:** a refusal that differed from "no such topic" would let a signed-in person learn
  which conversation ids exist. S6 compares the two answers byte for byte.
- **UX:** between two calls a client is disconnected. What it sees is S2: nothing lost and nothing
  twice, from the one `id` the browser sends back by itself.
- **Super admin:** switching the feature off must not break the routes that offer a stream. S15's
  last step is that request answered as JSON.
- **Operator:** what an operator sees of the layer is `GET /admin/realtime/`. Here the operator's
  claim is the ceilings: a setting saved in the panel must hold the next connection (L6), and a
  number typed wrong must never mean no ceiling at all (L7).
- **UI:** dismissed. It does not read this route's shape.

**Perf:** not benchable; see the front-matter.

## A public topic beside a private one, by nobody signed in (F-327)

`test/endpoint/realtime/sse.test.ts`. The 401 is for **nothing allowed**, not for the presence of a
private topic: a visitor who asks for a public topic together with one that needs a person is served
the public one and told `rt.denied` for the other, as a signed-in person is. Alone, the private topic
is still a 401 to nobody and a 403 to somebody.
