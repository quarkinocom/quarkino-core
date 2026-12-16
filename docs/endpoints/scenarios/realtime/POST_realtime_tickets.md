---
id: POST /realtime/tickets
auth: user
feature: realtime
test: test/endpoint/realtime/tickets.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "Issues a single-use credential for one real-time connection. Writes one Redis key and no row."
perf:
  notBenchable: "rate-limited to 30 a minute per person, so a load test measures the limiter; the work is one Redis SET with a lifetime"
---

# POST /realtime/tickets — scenarios

- **Auth:** signed in (cookie or `Authorization`) · **Feature:** `realtime`
- **Test:** `test/endpoint/realtime/tickets.test.ts`

## 🔴 A ticket travels in a URL, so what matters is what it is worth to somebody else

A browser's `WebSocket` can set no header, so the ticket is presented as `?ticket=`, and a URL is
kept: in a proxy's access log, in this application's own request log, in a browser's history. Every
row below asks what a ticket is worth to whoever reads it there: after it was used (T2), to a
connection racing the first (T3), after its minute (T4), from the store it rests in (T1), and in
the log line of the request that carried it (T8). The rules are the session hand-off's (T81.11):
random, hashed at rest, spent by one step that reads and removes, one answer for every refusal.

Redis is real in every case: a ticket is a key with a lifetime, removed by one script, and a double
of the store would be neither.

| #   | Given / When                                                                                           | Then                                                                                                                                                         | Class      |
| --- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| T1  | a signed-in person asks, twice                                                                         | 200 `{ ticket, expiresInSeconds: 60 }`, `no-store`, 43 base64url characters, two different; stored under its SHA-256 with 60 s to live, never itself         | round-trip |
| T2  | 🔒 the ticket presented with no other credential, then again; one never issued                         | the connection is the person (their `owner` topic is served, another's is denied); 401 `realtime.ticket_invalid`, the same body for both, on both transports | happy 200  |
| T3  | 🔒 eight handshakes presenting one ticket at once                                                      | one 101 and seven 401; one connection in the hub                                                                                                             | conflict   |
| T4  | 🔒 an unused ticket whose lifetime has run out                                                         | 401 `realtime.ticket_invalid`, as a spent one                                                                                                                | unauth     |
| T5  | a ticket for one topic presented to the event stream with two                                          | 200; the listed topic is served, the other is `rt.denied`; a second presentation is 401                                                                      | happy 200  |
| T6  | 🔒 the account is deactivated between the issue and the use                                            | 401 `realtime.ticket_invalid`, and the ticket is gone all the same                                                                                           | forbidden  |
| T7  | nobody, with a malformed body; `topics` empty, too short, seventeen, an unknown field; the feature off | 401 with no `details`; 400 each; 404                                                                                                                         | validation |
| T8  | 🔒 a ticket accepted on a socket, refused on a socket, refused on the event stream; and issued         | the request lines carry the URL with `ticket=[redacted]`; no line holds either ticket                                                                        | pii        |

**Not applicable:** `ownership` (a ticket is for the session that asks, and names nobody else: there
is no id to point at another person's), `notfound` (no id is taken), `list`, `locale` (nothing a
person reads is answered). `ratelimit`: 30 a minute per person, counted by the limiter's own tests.
`forbidden` in the capability sense does not apply (any signed-in person may ask); T6 is the row
where a person who may no longer connect holds a ticket.

## What the lenses found

- **Customer:** a ticket in a log is another person's session for a minute unless it is spent by
  its first use and censored where it is written. T2, T3 and T8.
- **UX:** between the issue and the connection the network may fail. A ticket is cheap and
  short-lived by design: the client asks for another, and T4 is why a stored one is useless.
- **Super admin:** the ticket lives in Redis and not in a table: where the store is down the route
  answers 503 `realtime.unavailable`, and there is no stream to open either.
- **Operator, UI:** dismissed. Nothing here is listed or rendered.

**Perf:** not benchable; see the front-matter.
