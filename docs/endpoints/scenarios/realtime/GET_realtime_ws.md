---
id: GET /realtime/ws
auth: user
feature: realtime
test: test/endpoint/realtime/ws.test.ts
dependsOn:
  - POST /realtime/tickets
settings:
  - realtime_heartbeat_seconds
  - realtime_recheck_seconds
i18n: n/a
notes: "A WebSocket handshake: tested with a real client against a listening app. Signed in by the session or by a ticket; a browser's Origin is checked before the upgrade (a ticket's after it is spent)."
perf:
  notBenchable: "an upgrade to a connection that stays open has no latency to measure; what is bounded is a frame (W9) and the queue per connection, which the event stream's S10 asserts on the same hub"
---

# GET /realtime/ws — scenarios

- **Auth:** the session (cookie or `Authorization`) or a ticket; each topic is authorised by its
  kind · **Feature:** `realtime`
- **Test:** `test/endpoint/realtime/ws.test.ts`; the inbox's kind on it:
  `test/integration/realtime-inbox.test.ts`

## 🔴 A handshake that trusts the cookie answers 101 to another site's script

A browser sends the session cookie on a WebSocket handshake whatever page opened it, and no
preflight ever asks. A route that checks the session and not the `Origin` works in every test that
does not send one: the cross-site WebSocket hijack is the absence of one comparison, and W5 is the
row that sends an `Origin` that is not ours beside a cookie that is. The other quiet failures are
the event stream's, plus one of this transport's own: a `subscribe` on an open connection that
disturbs what the connection was already reading (W2).

Every case is a real handshake with the `ws` client against a listening app
(`test/helpers/realtime.ts`): the plugin's `injectWS` skips the HTTP answer a refused handshake is.

| #   | Given / When                                                                                | Then                                                                                                                                                    | Class        |
| --- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| W1  | a socket and an event stream on one topic, four publishes ending the topic                  | frame for event the same name, topic, offset and data, and the frame's `cursor` is the event's `id`; the socket stays open after `rt.closed`            | happy 200    |
| W2  | 🔴 a second topic subscribed later with a cursor after its first event                      | it resumes at offset 2; the first topic is not said again, not restarted, and still live; asking again for it sends nothing twice                       | happy 200    |
| W3  | `unsubscribe` one of two topics                                                             | `rt.unsubscribed` names it; its events stop; the other's arrive                                                                                         | contract     |
| W4  | 🔒 a ticket issued for one topic, a `subscribe` to it and to the person's own notes         | the listed one is served; the other is `rt.denied` and none of its events arrive. The session alone reads both                                          | forbidden    |
| W5  | 🔒 a cookie, or a ticket, with an `Origin` that is not allowed; an allowed one; none        | 403 `auth.origin_not_allowed` as an HTTP answer and no connection in the hub; 101; 101                                                                  | forbidden    |
| W6  | 🔒 a good access token as `?access_token=`, `?token=`, `?authorization=`, and as `?ticket=` | 401 each time (it is 101 as a header); as a ticket, 401 `realtime.ticket_invalid`                                                                       | unauth       |
| W7  | 🔒 another person's topic, an absent one, an undeclared kind, another's `owner` topic       | `rt.denied` for each, the same shape, and no event of theirs. Nobody: 401, and 401 with no details when malformed                                       | ownership    |
| W8  | an unknown op, a frame with none, text that is not JSON, an array; bad arguments            | `rt.error` `realtime.unknown_op`; `realtime.invalid_frame`, `realtime.invalid_cursor`, `realtime.too_many_topics`; the connection stays and still reads | validation   |
| W9  | a frame of exactly 4 kB, then one a byte over                                               | answered; closed with 1009                                                                                                                              | validation   |
| W10 | a peer that answers no ping, beside one that does                                           | two pings, then destroyed (1006); the other stays                                                                                                       | contract     |
| W11 | 🔒 a module stops letting a person into one of two topics, the second subscribed later      | `rt.denied` for it at the next recheck; the other is still served                                                                                       | forbidden    |
| W12 | the route asked without an upgrade; the feature `realtime` off                              | 400 `realtime.websocket_expected`; 404 to the handshake                                                                                                 | feature-gate |
| W13 | `app.close()` with five sockets open                                                        | it returns, every socket is closed, the hub holds none                                                                                                  | contract     |

**A principal's ticket** (#181 B3: somebody without an account, admitted by a module) is told in
`test/integration/realtime-principal.test.ts`, P1 to P12: its topics fixed, the `Origin` it was
issued to and no other, `owner` and `capability` kinds refused, spent once, ended at the recheck
when it no longer stands, its own ceiling of connections, a cookie riding along ignored.

**A live kind (#181 B4).** A topic of a kind declared `delivery: "live"` is served on a socket as any
other, with three differences proven in `test/endpoint/realtime/live.test.ts`: its events carry
offset 0 and leave the connection's cursor where it was (L1, L2: `rt.subscribed` lists it as `:0`
whatever cursor was sent); a reader who comes back is handed none of them (L4); and a reader whose
queue waits loses them on arrival and keeps its connection (L5).

**Not applicable:** `round-trip` and `conflict` (nothing is written), `list` (not a collection),
`locale` (an event's data is the module's, and a frame's `key` is a key, not a sentence), `pii` (no
frame carries a user: an event's data is its kind's schema, held on publish), `notfound` (a topic
that does not exist is deliberately `rt.denied`: W7). `ratelimit`: opening is limited to 30 a
minute per person by the route and is counted by the limiter's own tests
(`test/endpoint/_meta/rate-limit-policy.test.ts`); the ceilings on connections (429 `realtime.too_many_connections`, 503 from a process that is full, both
answers to the handshake) are tabled with the event stream's, `GET_realtime_sse.md` L1 and L8, which
open sockets as well as streams.

## What the lenses found

- **Customer:** the cross-site handshake (W5), and a ticket that would read more than the page it
  was given to (W4). A refusal that differed from "no such topic" would say which ids exist (W7).
- **UX:** a client newer than the server sends an op the server does not know. W8 is that it is told
  and keeps its connection, so a rollout in either order loses nothing.
- **UI:** one cursor for both transports (W1), so a client that falls back from a socket to the
  event stream resumes with what it holds.
- **Super admin:** the feature off is a 404 to the handshake (W12), not an open socket that says
  nothing.
- **Operator:** dismissed here. What an operator sees of the layer is `GET /admin/realtime/`.

**Perf:** not benchable; see the front-matter.
