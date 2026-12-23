# Live connections

A page that shows a new message as it arrives, without asking again and again. One connection carries
what happens on several topics; if it breaks, the client says where it was and receives exactly what it
missed. The API stays the truth: the stream only tells it sooner. The client's contract is
[real-time](../../realtime.md); what follows is what happens to people.

## Who, and what must be true first

- **A signed-in person** (customer or operator), by cookie, by bearer token or by a ticket. **Nobody**
  may read a topic of a public kind. **Somebody with no account** whom a module vouches for (the
  helpdesk widget's visitor) connects with a principal's ticket from that module's route (J7).
- The feature `realtime` (on at first). Off: every `/realtime` address is 404 `feature.not_found`.
- Redis reachable: the log, the counts of connections and the tickets live there.
- A **kind** declared by a module. The core's own is `kernel.inbox:<user id>`, for that person alone
  ([the list](../../realtime-kinds.md)).
- A proxy that does not hold responses back and lets an upgrade through.
- For the operator's view: the permission `realtime.view` (developer and super-admin by default).

## The map

```mermaid
stateDiagram-v2
  [*] --> Asking: open with topics and, if any, a cursor
  Asking --> Refused: 400, 401, 403, 404, 429, 503
  Asking --> Live: rt.subscribed
  Live --> Live: events, heartbeat
  Live --> Reset: rt.reset, read the API again
  Reset --> Live
  Live --> Ended: rt.closed for the last topic
  Live --> Reauth: rt.reauth, the session or 60 minutes ran out
  Live --> Lagging: rt.lagging, the reader is too slow
  Live --> Shutdown: rt.shutdown, the server stops
  Reauth --> Asking: refresh the session, send the cursor
  Lagging --> Asking: send the cursor
  Shutdown --> Asking: wait the time told, send the cursor
  Refused --> Polling: read the topic by HTTP
  Polling --> Asking
```

## Journeys

### J1. A customer leaves their account page open and a notification appears

**Where they are.** The account page; the bell shows 2 (14-messaging read the list).

1. The page opens → `GET /realtime/sse?topics=kernel.inbox:<their id>` with the cookie. Before
   answering, in this order: how many topics (16 at most), who it is, what they may read, whether the
   store answers, whether a place is free.
2. → 200 and the stream stays open: `retry: 3000`, then `rt.subscribed` naming the topics, then what
   the topic still keeps (up to 200 events of one day), then silence with a line every 15 seconds.
3. Somebody's action writes a notification; the event `notification` arrives; the bell shows 3.
4. They read it in another tab; the event `read` arrives here; the bell shows 2.
5. After 15 minutes (the life of an access token) `rt.reauth` and the end. The page refreshes the session
   (01-access) and opens again with the last event's id → only what they missed is sent.

**Result.** Nothing lost, nothing twice.

**If, and else.**

| What is different                                  | Answer                                                               | What they see                       | What next                                                                                                                                     |
| -------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Feature off                                        | 404 `feature.not_found`                                              | Nothing live                        | Ask the list now and then                                                                                                                     |
| Not signed in, or the session ran out              | 401 `auth.missing_or_invalid_access_token`                           | —                                   | A browser's `EventSource` gives up on any answer that is not 200: the page must refresh and open a new one                                    |
| Nobody signed in, one public and one private topic | 401 for all                                                          | The public one is not served either | Ask for public topics alone (Found 1)                                                                                                         |
| Another person's inbox among them                  | `rt.denied` for it, the rest is served                               | —                                   | The same for a topic that does not exist: nothing is told apart                                                                               |
| None may be read                                   | 403 `realtime.no_topic_allowed`                                      | —                                   | —                                                                                                                                             |
| A cursor that is not the server's                  | 400 `realtime.invalid_cursor`                                        | The page never becomes live         | Open without it, read the list                                                                                                                |
| The log has expired or was lost                    | `rt.reset`                                                           | —                                   | Read the list, go on                                                                                                                          |
| A sixth tab                                        | 429 `realtime.too_many_connections`, `Retry-After`                   | That tab is not live                | Close one; a crashed tab frees its place by itself, a crashed server in 45 s                                                                  |
| Reconnecting in a loop                             | 429 `error.rate_limited` after 30 a minute (10 for nobody signed in) | —                                   | Wait longer each time                                                                                                                         |
| The server is full                                 | 503 `realtime.unavailable`, `Retry-After` 1 to 5 s                   | —                                   | Poll (J3) meanwhile                                                                                                                           |
| The store is away                                  | 503 `realtime.unavailable`                                           | —                                   | Poll the module's own list. If the rate limiter waits on the same store, the call may hang instead ([probes](probes-and-metrics.md), Found 1) |
| A deployment                                       | `rt.shutdown` with 1 to 5 s                                          | Nothing, if the page obeys          | —                                                                                                                                             |
| A slow phone                                       | `rt.lagging` and the end                                             | A short gap                         | Reopen with the cursor                                                                                                                        |
| A topic of a live kind (somebody typing)           | Its events with offset 0; the `id` does not move                     | "Typing…" now, never later          | Coming back replays none of it: read the module's API for the state (#181 B4)                                                                 |
| A slow phone, on a live topic                      | The live events that find its queue waiting are dropped              | A missed "typing"                   | Nothing: the connection and the logged topics go on                                                                                           |
| Their account is blocked while open                | At the next check (60 s at most) `rt.reauth` and the end             | Signed out                          | —                                                                                                                                             |
| An operator visits as the customer                 | The customer's topics, nothing of the operator's rights              | —                                   | —                                                                                                                                             |
| The proxy holds responses back                     | 200, and nothing arrives for minutes                                 | Dead page that looks alive          | J5                                                                                                                                            |

**What else changes.** A place in the person's count (Redis), figures for J6. No audit. **Order and
time.** Events of one topic are in order; between topics there is no promise. **Can it be taken back.**
Closing the page ends it.

### J2. A page that can set no header opens a connection

**Where they are.** A web page of a token session, on another origin: a `WebSocket` takes an address and
nothing else.

1. → `POST /realtime/tickets` with the bearer token, and the topics the page will show → 200
   `{ticket, expiresInSeconds: 60}`, not to be stored.
2. At once → `GET /realtime/ws?ticket=…` (an upgrade) → 101. Empty at first.
3. It sends `{"op":"subscribe","topics":["kernel.inbox:…"],"cursor":"…"}` → `rt.subscribed`, then events.
   Moving to another screen: `unsubscribe`, `subscribe`, on the same connection.
4. Every 25 s the server pings; the browser answers by itself.

**Result.** As J1, and it can change its topics.

**If, and else.**

| What is different                                             | Answer                                                                                          | What they see       | What next                                      |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------- | ---------------------------------------------- |
| Used, older than 60 s, or invented                            | 401 `realtime.ticket_invalid`                                                                   | —                   | A new one; one per connection                  |
| The place or the store is refused after the ticket            | 429 or 503, and the ticket is spent                                                             | —                   | A new ticket for the next try (Found 2)        |
| `EventSource` with a ticket reconnects by itself              | 401: the same spent ticket                                                                      | It stops            | Close it, new ticket, `cursor=` in the address |
| A topic outside the ticket's list                             | `rt.denied`                                                                                     | —                   | —                                              |
| A page of an origin that is not allowed                       | 403 `auth.origin_not_allowed`, after the ticket is spent                                        | —                   | `CORS_ORIGIN`, a deployment setting            |
| Nobody signed in                                              | 401                                                                                             | —                   | Public topics over J1                          |
| Asked without an upgrade                                      | 400 `realtime.websocket_expected`                                                               | —                   | The proxy does not pass `Upgrade`              |
| Not JSON, an unknown `op`                                     | `rt.error` `realtime.unknown_op`, the connection stays                                          | —                   | —                                              |
| A known `op` with bad arguments, a bad cursor, over 16 topics | `rt.error` with `realtime.invalid_frame`, `realtime.invalid_cursor`, `realtime.too_many_topics` | —                   | The topics already read go on                  |
| A frame over 4 kB                                             | Closed, 1009                                                                                    | —                   | —                                              |
| Two pings unanswered                                          | Closed                                                                                          | A phone in a tunnel | Reopen with the cursor                         |
| The server stops                                              | `rt.shutdown`, closed 1012 with `retry:<ms>`                                                    | —                   | Wait that long                                 |
| The session was signed out after the ticket                   | 401 `realtime.ticket_invalid`                                                                   | —                   | —                                              |

**What else changes.** The ticket is kept as a digest for a minute. **Order and time.** Frames are
answered one at a time in the order sent. **Can it be taken back.** Closing.

### J3. A phone app without streams asks now and then

**Where they are.** An app in the background, woken every few minutes.

1. → `GET /realtime/topics/{topic}/events?after=<cursor>&limit=200` → events, the next `cursor`,
   `reset`, `closed`. `private, no-store`.
2. It keeps the cursor, and asks with it next time.

**Result.** The same events, later.

**If, and else.**

| What is different                                                          | Answer                                                   | What they see  | What next                          |
| -------------------------------------------------------------------------- | -------------------------------------------------------- | -------------- | ---------------------------------- |
| No cursor                                                                  | 200, from the start of what is kept                      | Old events too | Compare with what is already shown |
| The log expired                                                            | 200 `reset: true`                                        | —              | Read the module's own list         |
| The topic ended                                                            | 200 `closed: true`                                       | —              | Stop asking                        |
| Nothing new                                                                | 200, empty, a cursor                                     | —              | Wait longer                        |
| May not read it, or there is none                                          | 403 `realtime.no_topic_allowed`; 401 to nobody signed in | —              | One answer for both                |
| A cursor not the server's, `limit` outside 1 to 1000, an unknown parameter | 400 naming the field                                     | —              | —                                  |
| Store away                                                                 | 503 `realtime.unavailable`                               | —              | The module's list                  |
| A topic of a live kind, which keeps nothing                                | 400 `realtime.live_kind_not_readable`                    | —              | A stream, or the module's own API  |
| Feature off                                                                | 404 `feature.not_found`                                  | —              | The module's list                  |
| Asked too often                                                            | 429 `error.rate_limited`                                 | —              | The ordinary limit for reads       |

**What else changes.** Nothing. **Order and time.** In order. **Can it be taken back.** Not applicable.

### J4. An answer that arrives in pieces

**Where they are.** A module's screen that started something long; its own `POST` returned a topic.

1. They subscribe as in J1; what was said before they connected comes first, whole.
2. Pieces arrive as they are made; for a slow reader several are joined into one.
3. The terminal event, then `rt.closed`; with the last topic the response ends by itself.
4. They closed the laptop in the middle: the work went on in a job. On opening, the module's own `GET`
   has the whole.

**Result.** A finished record, seen growing. **If, and else.**

| What is different                    | Answer                                                      | What they see          | What next                                               |
| ------------------------------------ | ----------------------------------------------------------- | ---------------------- | ------------------------------------------------------- |
| The job died and will not be retried | Silence, or the terminal event if its module ends the topic | An answer that stopped | The client puts a limit on silence and reads the record |
| The job is retried                   | The old topic stays closed                                  | —                      | The record names a new topic                            |
| Feature off                          | The route answers its JSON                                  | The whole, later       | Poll the record                                         |
| They come back after the log expired | `rt.reset`                                                  | —                      | Read the record                                         |

The core declares no such kind today (checked, [the list](../../realtime-kinds.md)); this is for the modules
of a project. **What else changes.** The
module's own. **Order and time.** A retry never continues a topic; it is a new one. **Can it be taken
back.** The module's "stop", if it has one.

### J5. Whoever runs the instance asks why nothing is live

**Where they are.** A terminal outside the proxy, the `doctor` command, or a browser.

1. → `GET /realtime/probe` through the public address → one event at once, the response held three
   seconds.
2. The event within two seconds: nothing holds it back. At three seconds: something between buffers.

**If, and else.**

| What is different                  | Answer                   | What they see        | What next                               |
| ---------------------------------- | ------------------------ | -------------------- | --------------------------------------- |
| Feature off                        | 404 `feature.not_found`  | The check is skipped | —                                       |
| Over ten a minute from one address | 429 `error.rate_limited` | —                    | Wait a minute                           |
| Asked from inside, past the proxy  | 200, quickly             | "All well"           | It proves nothing: ask from outside     |
| Nothing arrives at all             | none                     | A connection error   | The address or the proxy, not buffering |
| The process stops meanwhile        | Ended early              | A short answer       | Ask again                               |

**Result.** The proxy's setting to change
is in [real-time](../../realtime.md). **What else changes.** Nothing: it counts as nobody's connection.
**Order and time.** Three seconds. **Can it be taken back.** Not applicable.

### J6. An operator watches the live connections

**Where they are.** System, Live connections.

1. → `GET /admin/realtime/` → whether the feature is on; the six settings in effect; totals; and per
   process: connections by transport, subscriptions by kind, what waits for slow readers and the most
   that ever did, the last hour's published, dropped (and why), and refused.
2. "Refused: 400 per person" → a client opens one connection per topic. They raise
   `realtime_max_connections_per_user` ([settings](settings.md)) or have the client corrected.

**Result.** They know whether to add a process, find a slow client, or look at Redis.

**If, and else.**

| What is different     | Answer                                    | What they see                    | What next                                          |
| --------------------- | ----------------------------------------- | -------------------------------- | -------------------------------------------------- |
| No `realtime.view`    | 403                                       | No menu item                     | The dashboard tile is hidden too                   |
| Feature off           | 200 `enabled: false`                      | Off, with what could not be said | This address is not behind the feature, on purpose |
| Redis unreadable      | 200 `complete: false`, this process alone | "Incomplete"                     | —                                                  |
| A process died        | Gone after 30 s                           | Its hour is lost                 | —                                                  |
| The figures of others | Up to 10 s old                            | —                                | `current` marks the one that answered              |

**What else changes.** Nothing; no topic, person or address is ever shown, so "who holds these" has no
answer here. **Order and time.** Changed settings hold for the next connection. **Can it be taken
back.** Not applicable.

### J7. A visitor with no account follows their conversation live

**Where they are.** A shop's page, on the shop's own origin, with the helpdesk widget open; the visitor
has no account. The widget's module has decided who the visitor is (its own header, behind its own
CORS list) and which topics are theirs.

1. → the module's own route (for the helpdesk, `POST /helpdesk/realtime-tickets`) → 200
   `{ticket, expiresInSeconds: 60, topics}`. The module calls `issuePrincipalTicket` with the
   request's `Origin`.
2. At once → `GET /realtime/ws?ticket=…` from the same page → 101; or
   `GET /realtime/sse?topics=…&ticket=…` → 200 with `Access-Control-Allow-Origin` naming that page.
3. It subscribes to the ticket's topics → `rt.subscribed`, then events, as J2.

**Result.** The visitor sees replies as they are written, on the one page the ticket was made for.

**If, and else.**

| What is different                                                | Answer                                   | What they see | What next                               |
| ---------------------------------------------------------------- | ---------------------------------------- | ------------- | --------------------------------------- |
| Another page presents the ticket, or none where one was named    | 403 `auth.origin_not_allowed`            | —             | —                                       |
| A topic the ticket does not name, or another visitor's           | `rt.denied`                              | —             | —                                       |
| A topic of an `owner` or a `capability` kind                     | `rt.denied`: a principal is never let in | —             | —                                       |
| Used, older than 60 s, invented, or the visitor no longer stands | 401 `realtime.ticket_invalid`            | —             | Ask the module's route again            |
| The module stops vouching for the visitor while connected        | `rt.reauth` at the next recheck, closed  | —             | Ask the module's route again            |
| More connections than the visitor's type allows (3 by default)   | 429 `realtime.too_many_connections`      | —             | Close a tab                             |
| `realtime_max_connection_minutes` passes                         | `rt.reauth`                              | —             | A new ticket, reconnect with the cursor |

**What else changes.** The ticket is kept as a digest for a minute; the visitor's connections are
counted under their own key, apart from any person's. A cookie of somebody signed in on the same browser
is not who connects. **Order and time.** As J2. **Can it be taken back.** Closing.

## Seen as a product

1. **Found:** a visitor who asks for a public topic together with a private one is refused whole
   (`src/services/realtime/serve.ts:82`, `needsSubject`), while the operation's own description says the
   others are served. A page that always adds the inbox shows visitors nothing public.
2. **Found:** a ticket is spent before the checks that can still refuse for a moment (the person's count,
   a full process): `serve.ts:73` against `:96`, and the same order on the socket. A retry needs a new
   ticket, which the `Retry-After` does not say.
3. Five connections a person, over all tabs, devices and both transports (checked): six tabs of the panel
   make one dead. The panel must share one connection between tabs, or the owner must raise the number.
4. Nothing is sent to a person who holds no connection: that is 14-messaging's work.
5. The inbox is the only kind of the core: orders, cases and dashboards in the panel are not live, they
   are asked again.
6. An operator cannot end one person's connections; blocking the account does, within a minute.

## Operations told here

| Operation                             | Journey    | Scenario document                                                                  |
| ------------------------------------- | ---------- | ---------------------------------------------------------------------------------- |
| `GET /realtime/sse`                   | J1, J4, J7 | [scenario](../../endpoints/scenarios/realtime/GET_realtime_sse.md)                 |
| `POST /realtime/tickets`              | J2         | [scenario](../../endpoints/scenarios/realtime/POST_realtime_tickets.md)            |
| `GET /realtime/ws`                    | J2, J7     | [scenario](../../endpoints/scenarios/realtime/GET_realtime_ws.md)                  |
| `GET /realtime/topics/{topic}/events` | J3         | [scenario](../../endpoints/scenarios/realtime/GET_realtime_topics_topic_events.md) |
| `GET /realtime/probe`                 | J5         | [scenario](../../endpoints/scenarios/realtime/GET_realtime_probe.md)               |
| `GET /admin/realtime/`                | J6         | [scenario](../../endpoints/scenarios/admin-realtime/GET_admin_realtime.md)         |
