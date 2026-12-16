---
id: GET /realtime/probe
auth: public
feature: realtime
test: test/endpoint/realtime/probe.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "A stream: read from a listening app, never with `inject`. It reads no topic and is not a connection of the hub."
perf:
  notBenchable: "a response that is held open for three seconds by design; its latency is the constant, not a measurement"
---

# GET /realtime/probe — a stream that tells whether a proxy buffers

`quarkino doctor` has to learn, from outside, whether something between a client and the API holds
a streamed response back (M81 T81.4). A proxy that buffers delivers a response when it ends. So
this route writes one event, `rt.probe`, at once, and keeps the response open three seconds more:
a reader that has the event within two was passed it as it was written, and one that has it at
three was not.

- **Auth:** none. A doctor has no session, and there is nothing here to read.
- **Feature:** `realtime`. Off, it is a 404 and the doctor's check is skipped.
- **Test:** `test/endpoint/realtime/probe.test.ts`

It is deliberately not a topic of the hub. A topic anybody could open as nobody, on every instance,
would be a place to hold connections for free; this holds a socket for three seconds, behind ten
openings a minute per address, and counts against nobody.

## 🔴 The check is only worth what it says of a proxy that buffers

That the probe answers proves nothing: it answers through a buffering proxy too. The row that
matters is S2, where the same reader is pointed at the same app three ways and must give two
different answers.

| #   | Given / When                                                                               | Then                                                                                                         | Class        |
| --- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ | ------------ |
| S1  | a reader, directly                                                                         | 200, the stream's three headers, `rt.probe` `{ holdMs: 3000 }` within a second, nothing else, the end at 3 s | happy 200    |
| S1  | the hub while the probe is open                                                            | holds no connection for it                                                                                   | contract     |
| S2  | 🔴 the doctor's reader: directly; through a proxy that passes on; through one that buffers | the event within 2 s; within 2 s; only at 3 s, which is the warning                                          | contract     |
| S3  | the doctor's reader, the feature off; a port nothing listens on                            | `{ status: 404 }`; no status and the reason                                                                  | edge         |
| S4  | the feature `realtime` off                                                                 | 404                                                                                                          | feature-gate |
| S4  | eleven openings in a minute from one address                                               | ten are served, the eleventh is 429 `error.rate_limited`                                                     | ratelimit    |
| —   | an app closed while a probe is open (`test/integration/realtime-shutdown.test.ts`)         | the probe is ended with the connections and `close()` does not sit out its three seconds                     | contract     |

**Not applicable:** `unauth`, `forbidden`, `ownership`, `tenant` (public, and nothing is read),
`validation` (no parameter), `round-trip` and `conflict` (nothing is written), `list`, `notfound`,
`locale` (one constant event), `pii/leak` (the payload is a constant).

## What the lenses found

- **Operator:** the one who runs `doctor`. A check that failed the command would stop the worker's
  start, which waits on it while the API installs; so the doctor warns (`test/unit/doctor.test.ts`).
- **Customer:** an unauthenticated route that holds a socket is a way to exhaust a process. Three
  seconds, ten a minute per address, and ended at shutdown: S4 and the last row.
- **UI, UX, super admin:** dismissed. No client and no setting reads it.

**Perf:** not benchable; see the front-matter.
