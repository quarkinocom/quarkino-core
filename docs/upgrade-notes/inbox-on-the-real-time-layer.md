---
kind: module
action: none
---

The live notification route `GET /me/notifications/stream` is **deprecated** (M81 T81.5). It keeps
working for one minor release after 2.0.0 and is then removed. Nothing is asked of an instance that
upgrades; a client that uses the route should move before the release after.

**Its successor.** The topic `kernel.inbox:<the person's user id>` on the real-time layer, over
`GET /realtime/ws` or `GET /realtime/sse` (`docs/realtime.md`). It carries `notification` (the row
as `GET /me/notifications` lists it) and `read` (which rows were marked read), and it resumes: a
client that reconnects with its cursor is handed what it missed, for up to a day. The old route
could not, and still cannot.

**What the old route does until it is removed.** What it always did: one JSON text frame per
notification, the row with no envelope (`id`, `kind`, `title`, `body`, `data`, `createdAt`), from
the moment of connecting. It is now an adapter over the topic, so:

- it no longer opens a Redis connection per socket: an API process holds two for every live
  connection it serves;
- it is served only while the feature `realtime` is on (it is by default). With the feature off the
  socket opens and receives nothing, and `GET /me/notifications` is unaffected;
- a browser's handshake is accepted only from an origin in `CORS_ORIGIN` or the API's own address.
  A page served from anywhere else was never meant to open it; one that did is now answered 403;
- the socket is closed when the account is deactivated or its session is revoked, within
  `realtime_recheck_seconds`;
- the server pings it every 25 seconds and closes a peer that answers none (a browser answers by
  itself);
- a frame the client sends may be at most 4 kB. The route never read one.

**New for a client.** `POST /realtime/tickets` and `GET /realtime/ws`, both `experimental`, and the
query parameter `ticket` on `GET /realtime/sse`. Nothing a client already reads is removed or
renamed in this release.
