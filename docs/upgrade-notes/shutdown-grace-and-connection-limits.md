---
kind: env
action: none
---

`SHUTDOWN_GRACE_SECONDS` is new (default 10, from 1 to 600), read by the API and by the worker. On
`SIGTERM` a process now gives itself that long to close and then exits with code 1, saying
`not closed after 10 s`. Before, it waited on `close()` for as long as it took, which in practice
was until the platform killed it. Nothing has to be set. Two things are worth a look:

- **The platform's own wait must be the longer one.** Docker and Swarm kill ten seconds after
  `SIGTERM` unless `stop_grace_period` says more, which is the same ten. `deploy/compose` and
  `deploy/dokploy` now set `stop_grace_period: 15s` on the API and the worker; a deployment written
  by hand should do the same, or lower `SHUTDOWN_GRACE_SECONDS`. Raise the two together.
- **A job that runs longer than the grace period is left to the queue.** The worker used to wait
  for a running job without limit (until it was killed). It now exits when the grace period is
  over; the queue finds the job stalled and gives it to a worker that is up.

Live connections have ceilings from this release, all of them settings of the group `realtime`
that the reference-data sync writes with their defaults. No connection was limited before:

| Setting                                | Default | Over it                                              |
| -------------------------------------- | ------- | ---------------------------------------------------- |
| `realtime_max_connections_per_user`    | 5       | 429 `realtime.too_many_connections`, `Retry-After`   |
| `realtime_max_connections_per_process` | 2000    | 503 `realtime.unavailable`, `Retry-After`            |
| `realtime_max_topics_per_connection`   | 16      | 400 `realtime.too_many_topics`                       |
| `realtime_max_connection_minutes`      | 60      | the connection ends with `rt.reauth` and is reopened |

A person's five are counted over the event stream, the WebSocket and the deprecated
`/me/notifications/stream` together, across every API process. A client that opened one connection
per topic, or more than five tabs' worth, is refused the sixth: carry several topics on one
connection, or raise the setting. Opening an event stream as nobody signed in is limited to ten a
minute per address (it was thirty).

A stream's response now says `Connection: close`, so its socket is not reused for another request,
and on a deploy every connection is told `rt.shutdown` with a `retry` between one and five seconds
before it is ended, a socket included (close code 1012).

For whoever runs the proxy: `docs/realtime.md`, "Running it", has the three settings a proxy needs
(no response buffering for `/realtime/`, a read timeout over the heartbeat, the upgrade headers),
and `quarkino doctor` has a new check, `real-time stream`, that reads a three-second probe through
`PUBLIC_APP_URL` and warns when something on the way holds a streamed response back. It warns and
never fails. A new capability, `realtime:view`, opens `GET /admin/realtime`; the developer and the
super-admin hold it from the upgrade, and a custom role is given it by hand.
