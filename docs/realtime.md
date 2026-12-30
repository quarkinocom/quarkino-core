# Real-time: receiving what happens as it happens

For the author of a client (a web page, a phone app), and for whoever puts a proxy in front of the
API. How a module publishes is the `streamKinds` slot in
[`extension-points.md`](extension-points.md) and `src/modules/kernel/public/realtime.ts`; the
decisions behind the layer are
[D-008](decisions/D-008-real-time-and-services-for-a-second-product.md).

## The idea in four words

- A **kind** is what a module declares: `assistant.reply`. It fixes who may subscribe and which
  events exist. The kinds the core ships: [`realtime-kinds.md`](realtime-kinds.md).
- A **topic** is one stream of a kind: `<kind>:<id>`, as `assistant.reply:cm4x…`. The module's API
  tells you the topic of the thing you are looking at.
- An **event** has a name the kind declared, `data` of that name's shape, and an **offset**: 1, 2,
  3… within the topic.
- A **cursor** is where you are: every topic's last offset, as one opaque string. You never build
  one; you send back the last one you were given.
- A kind is **logged** (the default: its events are kept, and you are handed what you missed) or
  **live**: somebody typing, a presence. A live event is said to whoever reads the topic at that
  moment, carries offset `0`, and is kept nowhere. See [A live kind](#a-live-kind).

**The API stays the source of truth.** The stream tells you sooner; it never tells you something the
API would not. If the stream is unavailable (404, 503, a network that will not hold a connection),
read the module's API as if the stream did not exist.

## Subscribing

```
GET /realtime/sse?topics=<topic>[,<topic>…]
Accept: text/event-stream
```

One connection carries up to sixteen topics, and a browser allows few connections to one origin
over HTTP/1.1: open one and name every topic on it.

```
retry: 3000

event: rt.subscribed
data: {"topics":[{"topic":"assistant.reply:cm4x","cursor":":0","closed":false}]}

id: eyJhc3Npc3RhbnQucmVwbHk6Y200eCI6ImU5ZjE6MSJ9
event: delta
data: {"topic":"assistant.reply:cm4x","offset":1,"data":{"text":"Hel"}}

: hb

id: eyJhc3Npc3RhbnQucmVwbHk6Y200eCI6ImU5ZjE6MiJ9
event: done
data: {"topic":"assistant.reply:cm4x","offset":2,"data":{}}

event: rt.closed
data: {"topic":"assistant.reply:cm4x"}
```

- An event of a topic has an `id`, the name its kind declares, and `data` `{ topic, offset, data }`.
- With no cursor you are sent what the topic still keeps, from its start, and then what is live. An
  answer that began before you connected arrives whole.
- `: hb` is a keep-alive (every `realtime_heartbeat_seconds`, 15 by default). Ignore it.

### Who you are

| Client                                 | How it is authenticated                                               |
| -------------------------------------- | --------------------------------------------------------------------- |
| A browser with a cookie session        | `new EventSource(url, { withCredentials: true })`                     |
| A client with a token session          | read the stream with `fetch` and send `Authorization: Bearer <token>` |
| A client that can set no header at all | a [ticket](#a-ticket-for-a-client-that-can-set-no-header)             |
| Nobody                                 | only topics of a public kind                                          |

An access token is never put in a URL.

### What the layer itself says

Events named `rt.*` are the layer's own. They carry no `id`, so they never move your cursor.

| Event           | Meaning                                                                    | What to do                                                     |
| --------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `rt.subscribed` | The topics being served, first on every connection                         | Nothing                                                        |
| `rt.denied`     | A topic you may not read, **or that does not exist** (one answer for both) | Stop asking for it                                             |
| `rt.reset`      | What you hold of a topic cannot be continued: its log expired or was lost  | Reload that thing from the API; events that follow are current |
| `rt.closed`     | The topic ended. When your last topic ends, so does the response           | Do not reconnect for it                                        |
| `rt.lagging`    | You were not reading fast enough and are being disconnected                | Reconnect with your cursor: nothing is lost                    |
| `rt.reauth`     | Your session's access token ran out, or the account is no longer active    | Refresh the session, then reconnect with your cursor           |
| `rt.shutdown`   | This server is stopping. Its data is `{ "retryMs": <1000 to 5000> }`       | Wait `retryMs`, then reconnect with your cursor                |

`rt.reauth` is also how a connection that has simply been open long enough ends: after
`realtime_max_connection_minutes` (60 by default) at the latest, whatever the session says. Treat it
as routine.

### When the server stops

A deploy stops the process you are connected to. It tells you first: `rt.shutdown`, then a
`retry:` line with the same number of milliseconds (a browser's `EventSource` obeys that line by
itself), then the response ends. The number is different for every connection, between one and
five seconds, so that the clients of a stopped process do not all arrive at the next one in the
same instant. Wait that long, reconnect with your cursor, and nothing is lost: what was in the
stopped process was connections, and the log is elsewhere.

### How many connections

A person holds at most `realtime_max_connections_per_user` connections at once (5 by default),
counted over both transports, the deprecated inbox socket, and every server of the instance. One
more is refused before it starts: **429 `realtime.too_many_connections`**, with `Retry-After`. That
is a reason to carry several topics on one connection, and to close a connection a page no longer
shows. A tab that crashed gives its place back by itself; a server that crashed gives back the
places it held within three heartbeats (45 seconds by default).

A server that already holds as many connections as it may
(`realtime_max_connections_per_process`, 2000 by default) answers **503 `realtime.unavailable`**
with `Retry-After` of one to five seconds: come back then, and read the API meanwhile.

## A ticket, for a client that can set no header

A browser's `WebSocket` and `EventSource` take a URL and nothing else. With a cookie session that
is enough: the browser sends the cookie. With a token session there is no header to put the token
in, and a URL is kept (a proxy's log, the browser's history), so the session never goes in one.
Ask for a ticket instead, with the session, and present it once:

```
POST /realtime/tickets                      → { "ticket": "…", "expiresInSeconds": 60 }
Authorization: Bearer <token>
{ "topics": ["assistant.reply:cm4x"] }      (optional)

GET /realtime/ws?ticket=<ticket>            or  GET /realtime/sse?topics=…&ticket=<ticket>
```

- A ticket opens **one** connection, as the person and the session it was issued to, and is good for
  sixty seconds. Used, lapsed or never issued, it is the same 401 `realtime.ticket_invalid`: ask
  for another. Ask for one per connection, just before connecting; never store one.
- With `topics`, the connection reads those topics and no other: anything else is `rt.denied`, even
  a topic the session could read. Give a page the ticket for what it shows.
- The connection still ends when the session's access token would have (`rt.reauth`): refresh, ask
  for a new ticket, reconnect with your cursor.
- `ticket` is the only credential read from the query. A token sent as `?access_token=` is ignored
  (and refused as an unknown parameter once you are signed in some other way).

### A principal's ticket: somebody who is not a user

A module's own route may issue a ticket for somebody who has no account: the helpdesk widget's
visitor is the first (D-011 K3). Such a ticket is presented exactly as a person's is, over either
transport, and differs in four things:

- **Its topics are fixed.** It names one to sixteen topics, and the connection reads those and no
  other. Each is still authorised by its kind: an `owner` or a `capability` kind refuses a
  principal, a `public` one admits it, and an `authorize` kind is asked by its module.
- **It is good on one page.** The connecting request's `Origin` must be the one the ticket was
  issued to, whether or not that origin is on the instance's list; a client that sent none must send
  none. Another is 403 `auth.origin_not_allowed`. The event stream answers CORS for exactly that
  origin, without credentials, so `EventSource` works from the widget's page.
- **It has no session.** A cookie that rides along is not who connects. The connection has no token
  to outlive, so it ends at `realtime_max_connection_minutes` with `rt.reauth`: ask the module's
  route for a new ticket and reconnect with your cursor. When the module says the principal no
  longer stands, the ticket is 401 `realtime.ticket_invalid` and an open connection is ended at
  the next recheck with `rt.reauth`.
- **It is counted for itself**, under its type's ceiling (three connections by default), apart
  from any person.

`POST /realtime/tickets` issues a person's tickets only.

## Over a WebSocket

```
GET /realtime/ws            (an upgrade request)
```

The same topics, the same authorisation and the same cursor as the event stream, for a client that
changes what it reads while connected, or that cannot read a streamed HTTP response. Use the event
stream where you can: it reconnects by itself and passes every proxy.

**Opening.** Signed in by the cookie, by `Authorization` (a client that is not a browser), or by a
ticket. Nobody signed in is not connected (401): a public topic is read over the event stream. A
browser's handshake is accepted only from an allowed origin (the instance's `CORS_ORIGIN`, and the
API's own address): another page's is 403 `auth.origin_not_allowed`, whatever cookie came with it.
A principal's ticket is the one exception: it is accepted from the page it was issued to, and from
no other (above).
A refusal is an HTTP answer to the handshake, in the usual error envelope.

**Frames** are JSON text. The connection opens with no topic and says so; you then send:

| You send                                                 | You are answered                                                                                      |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `{"op":"subscribe","topics":["a:1","b:2"],"cursor":"…"}` | `{"type":"rt.subscribed","topics":[{"topic","cursor","closed"}]}`, then `rt.denied` per topic refused |
| `{"op":"unsubscribe","topics":["a:1"]}`                  | `{"type":"rt.unsubscribed","topics":["a:1"]}` (the ones you were reading)                             |
| `{"op":"ping"}`                                          | `{"type":"rt.pong"}`                                                                                  |

and receive, for an event of a topic:

```json
{
  "type": "event",
  "name": "delta",
  "topic": "a:1",
  "offset": 7,
  "data": { "text": "Hel" },
  "cursor": "eyJ…"
}
```

- `cursor` on an event is the connection's, exactly the event stream's `id`: keep the last one, and
  after reconnecting send it with your `subscribe`. A topic named in it resumes after what you had;
  a topic not in it starts from what is kept. The two transports' cursors are interchangeable.
- `subscribe` at any time. A topic you are already reading is left where it is (you are told its
  present cursor, and sent nothing twice). At most sixteen topics on a connection.
- What the layer says arrives under its name as `type`, with the fields the table above gives it
  as data: `{"type":"rt.denied","topic":"a:1"}`, `{"type":"rt.closed","topic":"a:1"}`,
  `{"type":"rt.reset","topic":"a:1"}`, `{"type":"rt.lagging"}`, `{"type":"rt.reauth"}`. Unlike the
  event stream, the connection stays open when its last topic ends: you may ask for another.
- A frame the server does not understand is answered
  `{"type":"rt.error","key":"realtime.unknown_op"}` and nothing else happens: a server older than
  your client does not disconnect you. Other keys: `realtime.invalid_frame` (an op it knows, with
  arguments it cannot use), `realtime.invalid_cursor`, `realtime.too_many_topics`.
- A frame you send is at most 4 kB; a larger one closes the connection (code 1009). You send
  subscriptions here and nothing else: what a person does is a `POST` to the module's route.

**Staying connected.** The server sends a WebSocket ping every 25 seconds; a browser answers it by
itself. A client that misses two is closed. To notice a server that is gone, send `{"op":"ping"}`
on your own timer and reconnect when no `rt.pong` comes back. The connection is closed with code
1000 after `rt.reauth` or `rt.lagging`, and with 1012 and the reason `retry:<milliseconds>` when
the server is stopping, after a frame `{"type":"rt.shutdown","retryMs":<milliseconds>}`: wait that
long, then reconnect with your cursor.

A handshake past the person's connections, or to a server that is full, is refused as HTTP like any
other refusal here: 429 `realtime.too_many_connections`, 503 `realtime.unavailable`.

## A person's notifications

`kernel.inbox:<your user id>` carries the in-app inbox as it changes: `notification` (the row, as
`GET /me/notifications` lists it) and `read` (`{ "all": true }`, or `{ "all": false, "ids": [...] }`).
It keeps a day at most. `GET /me/notifications` stays the truth: read it on opening the page and
after an `rt.reset`, and use the stream for what happens while the page is open.

`GET /me/notifications/stream`, the WebSocket this replaces, is **deprecated** and will be removed
one minor release after 2.0.0. Until then it sends what it always sent (one frame per notification,
from the moment of connecting) and cannot resume. A socket on it is one of the person's connections
and is counted with the others; it is not ended for its age, because an old client does not know
`rt.reauth`.

## The helpdesk

Where the `helpdesk` module runs, four kinds carry the desk and the requester's thread
([the list](realtime-kinds.md)). The operators' three are on wherever the module and `realtime` are;
the requester's `thread` also needs `helpdesk_tickets`:

| Topic                                                                    | Who may read it                                                                         |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `helpdesk.thread:<conversation id>`                                      | The conversation's signed-in requester. Never an operator                               |
| `helpdesk.desk:<conversation id>`                                        | The operators who can see the conversation, as `GET /admin/helpdesk/conversations/{id}` |
| `helpdesk.agent:<organization id>_<user id>`                             | That operator, while they hold `helpdesk:work` in that organisation                     |
| `helpdesk.queue:<department id>`, `helpdesk.queue:org_<organization id>` | Whoever would see an unassigned conversation waiting in that team, or unrouted          |

An operator follows their `agent` topic, one `queue` per team, and the `desk` of the conversation
they have open; the others assigned to them arrive as `agent` `conversation` lines, so five chats cost
no extra topic. Who may read is asked in the conversation's organisation, from your membership there:
the same answer as the desk's REST routes, re-asked at every recheck (a lost grant loses the topic
within 90 s).

Every message is said after it is stored, at least once: keep the highest `seq` you have per
conversation (on `thread`, it is the `publicSeq`), drop an `id` you already have unless its `rev` is
higher, and resume with the connection's cursor, which is the offset in the topic's log. On `desk`
the `seq` is dense: on a gap wait a second, then read `GET …/messages?afterSeq=<last>`. **On `thread`
it is not**: a public EVENT message (a status notice) takes a `publicSeq` and is neither on the
thread nor in `GET /me/helpdesk/tickets/{id}/messages`, which lists text only, so a missing number is
not a missing message there. Trust the cursor, and refetch only after `rt.reset`.

A message that changes after it was said comes again as `message_updated`, in the shape of
`message`: a note's edit on `desk`, and a redaction on both (no body, `redacted: true`, `attachments: []`: its files went with it). A redaction
also takes the message's earlier events out of both logs, so a replay from any cursor never hands
its text back; a screen that already showed it replaces it with the redacted form. A `message` whose
`truncated` is true carries only the first 8 KB of its body: read the message by REST. After
`rt.reset`, or a first open, read the messages and the lists by REST, then go on live.

On `desk`, a message names its author by `{ id, firstName, lastName }` only when an operator wrote
it; a requester's message has `author: null`, as on REST, and the panel names the requester by the
conversation's `requesterName`: what they typed, else what their site calls them. It is null for somebody
with nothing but an account, whom the REST reads name to an operator of the instance: a null here does
not take back a name the list gave. The event is said once for every reader, so it carries only what
every operator who may read the topic may see (#182 T1).

Beside `thread` and `desk`, two [live kinds](#a-live-kind) say who is typing and who has the
conversation open, and keep none of it (#183 D7): no log, no offset, nothing replayed on a reconnect.
Each is read by exactly who reads its logged twin, and follows its twin's feature.

| Topic                                   | Events                                                                                                                          |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `helpdesk.threadLive:<conversation id>` | `typing { side: "agent", active, name }` for a reply only, never a note; `viewers { agents: [{ name }] }`, display names, no id |
| `helpdesk.deskLive:<conversation id>`   | `typing { side, userId, active, target }` (a requester's has `userId: null`); `viewers { viewing: [userId], typing: [userId] }` |

They are said from the request that caused them (`POST /admin/helpdesk/conversations/{id}/typing`,
`…/presence`, the widget's typing route), never strictly: with `realtime` off the request still
succeeds and nothing is said. A `viewers` is the whole set; nothing is said when somebody's 30 s
lapse, so drop a set 30 s after the last one, and lapse a typing indicator not repeated within a few
seconds.

## Reconnecting without losing or repeating anything

Keep the `id` of the last event you received. On reconnecting, send it back:

- A browser's `EventSource` does this by itself, as the `Last-Event-ID` header.
- Any other client sends `Last-Event-ID`, or `?cursor=<id>` where it cannot set a header.

You are then sent, per topic, exactly what followed, then what is live. One `id` resumes every topic
on the connection. A connection lasts no longer than the session's access token (15 minutes by
default): expect `rt.reauth` and treat it as routine.

Where pieces of text waited for you (a slow network, a backgrounded tab), a kind may join them:
you receive fewer, longer `delta` events whose text adds up to the same, and the joined event
carries the offset of the last piece in it.

## A live kind

Some things are only worth knowing now: that somebody is typing, that an agent is looking at the
same conversation. A kind declared `delivery: "live"` carries them. Its events reach you on the same
connection and in the same frame as any other, with three differences:

- **Offset `0`, and the cursor does not move.** A live event's `id` (SSE) or `cursor` (WebSocket) is
  the one the connection already had. `rt.subscribed` lists a live topic with cursor `:0`, whatever
  cursor you sent for it, and a cursor never names one.
- **Nothing is replayed.** What was said while you were away was said to the others: coming back
  with your cursor hands you the logged topics' events, and none of a live one's. Ask the module's
  API for the state ("who is here"), then let the live events keep it current.
- **A slow reader loses live events, never its connection for them.** A live event that finds your
  connection's queue waiting (a slow network, a backgrounded tab) is dropped on arrival. The logged
  events behind it are kept to their own rule.

A module can take events out of a logged topic by their offsets (`realtimeApi.forget`): text that
must not be said again, such as a redacted message. The other offsets, the head and the epoch do not
move, so a cursor still holds; a reader reading past a removed offset sees a gap in the offsets, not
a reset.

A live topic is never closed, and cannot be read without a stream: `GET
/realtime/topics/{topic}/events` answers it 400 `realtime.live_kind_not_readable`.

## Without a stream

```
GET /realtime/topics/{topic}/events?after=<cursor>&limit=<1..1000>
→ { "events": [{ "name", "offset", "data" }], "cursor": "…", "reset": false, "closed": false }
```

The same log, under the same authorisation, for a client that polls. Send the `cursor` you were
answered as the next `after`. `reset: true` is `rt.reset`. A topic you may not read and one that
does not exist are the same 403 `realtime.no_topic_allowed`; with nobody signed in, the same 401.
A live kind's topic, which keeps nothing, is 400 `realtime.live_kind_not_readable` to whoever may
read it.

## A route that answers with the stream itself

A module's route that starts something long may answer with the stream of the topic it has just
made. Send `Accept: text/event-stream` to that route and the response is the stream described
above; send anything else and it is the route's JSON, which names the topic. With the layer
switched off, the same request is answered with the JSON.

## For a module

The contract is `src/modules/kernel/public/realtime.ts`; the worked example is step 10b of
[`building-a-project.md`](building-a-project.md#10b-an-answer-that-arrives-in-pieces) and the
reference module's `stream.ts`.

- **Declare a kind** (`defineStreamKind`, contributed in `streamKinds`): keyed `<module>.<subject>`,
  an audience, every event with a closed and bounded schema, the events that end a topic, how much
  is kept. An event the kind does not describe is refused before it reaches the log.
- **Or declare a live kind** (`delivery: "live"`), for what is only worth knowing now. It declares
  no `terminal` and no `coalesce`, and `slowConsumer` is omitted (or `"drop_oldest"`): it keeps
  nothing, so it ends nothing and joins nothing. A `retention` may be omitted, and is ignored. A publish
  is validated as any other, then said on the topic's channel `rt:live:<topic>` and written nowhere;
  it resolves with offset 0 whether or not it went out, so only `{ strict: true }` tells you it did
  not. `read`, `writer` and `requestStop` refuse it (`realtime.live_kind_not_readable`). What a
  reader must not miss is never live: write it to your table and a logged kind.
- **Publish from wherever the work is.** `realtimeApi.publish(topic, { name, data })` from a request
  or a job: both processes write one log. It never throws because nobody could be told: with the
  layer off or its store down it resolves with offset 0, and your work goes on. Pass
  `{ strict: true }` only where a lost event is your caller's failure.
- **Admit somebody who is not a user.** Declare a principal type (`definePrincipalType`,
  contributed in `realtimePrincipals`): keyed `<module>.<subject>`, `stillStands(id)` (asked at
  spend and at every recheck; false or a throw ends the connection) and `maxConnections`
  (default 3). From your own route, after you decided who the principal is and what it may read,
  call `issuePrincipalTicket({ type, id }, topics, { origin: request.headers.origin ?? null })`
  and hand the ticket to the page. Your `authorize` audiences read `subject.principal`; the layer
  never reads your tables. Rate-limit that route yourself: it is the door.
- **Use a writer for pieces.** `realtimeApi.writer(topic)` joins pieces written within 40 ms into one
  event (by the kind's `coalesce`), resolves each write when it is in the log, and aborts
  `stopRequested` when a reader asked for a stop or the kind's feature went off.
- **What takes long is produced by a job.** The route writes the record, holds the money, enqueues
  and answers; the job publishes, captures and ends the topic. The answer then survives the client's
  disconnection and the API's deploy.
- **Your record is the source of truth.** Write the whole result to your own table, and offer a
  `GET` for it. A client told `rt.reset` reads that; so does one that arrives after the topic's log
  has expired. Offer the topic only while the work is running.
- **When your job dies.** The queue retries it; on its last failure it releases the hold and ends
  the topic. If the process is killed and no retry comes, the hold is still there: the wallet's
  sweep gives it back and states `wallet.hold.expired`, and your handler of that event marks the
  record and ends the topic. Without that handler a reader waits for an answer that is not coming.
- **A retry does not continue a topic.** A terminal event closes it and a later publish is refused,
  by design: a reader holds what was said. Write the next attempt to a topic of its own and name it
  on the record.

## Refusals

| Status | Key                                    | When                                                                                                   |
| ------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 400    | `realtime.too_many_topics`             | More topics than a connection carries (sixteen, or the setting)                                        |
| 400    | `realtime.invalid_cursor`              | A cursor this server did not issue. Reconnect without it                                               |
| 400    | `realtime.live_kind_not_readable`      | `GET /realtime/topics/{topic}/events` for a live kind's topic: nothing of it is kept                   |
| 401    | `auth.missing_or_invalid_access_token` | Nobody signed in, and none of the topics may be read                                                   |
| 403    | `realtime.no_topic_allowed`            | Signed in, and none of the topics asked for may be read                                                |
| 404    | `feature.not_found`                    | The feature `realtime` is off                                                                          |
| 429    | `error.rate_limited`                   | More than 30 connections opened in a minute by one person, or 10 from one address by nobody signed in  |
| 429    | `realtime.too_many_connections`        | The person already holds as many connections as one may. `Retry-After`                                 |
| 503    | `realtime.unavailable`                 | The layer's store cannot be reached, or this server is full (`Retry-After`). Read the API; retry later |

## Running it

For whoever deploys the instance and puts a proxy in front of it. The checklist form is in
[`production-checklist.md`](production-checklist.md#live-connections).

### What a proxy must do

A stream is one HTTP response that stays open; a socket is one upgraded connection that stays
open. A proxy configured for ordinary requests breaks both in three ways, and each has one setting.

| What goes wrong                                         | Why                                                                     | The setting                                                                                       |
| ------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Events arrive in bursts, or only when the response ends | The proxy buffers a response before passing it on                       | No response buffering for `/realtime/` (and for a module's route that answers with a stream)      |
| A quiet connection is cut after a minute                | The proxy closes an upstream that sent nothing within its read timeout  | A read timeout longer than the heartbeat (15 s) and than the socket's ping (25 s): 60 s is enough |
| A WebSocket handshake is answered 400 or never upgrades | `Upgrade` and `Connection` are hop-by-hop headers and are not passed on | Pass both to the API for `/realtime/ws` (and `/me/notifications/stream` while it exists)          |

The API does its part on every stream: `X-Accel-Buffering: no`, `Cache-Control: no-cache,
no-transform`, a line every `realtime_heartbeat_seconds`, a ping every 25 seconds on a socket.

**nginx.** `proxy_buffering` is on by default and `proxy_read_timeout` is 60 seconds between two
reads; nginx honours `X-Accel-Buffering: no` from the upstream unless `proxy_ignore_headers` names
it, so a stock configuration already passes a stream on, and the explicit form is for a
configuration somebody hardened
([`ngx_http_proxy_module`](https://nginx.org/en/docs/http/ngx_http_proxy_module.html),
[_WebSocket proxying_](https://nginx.org/en/docs/http/websocket.html)):

```nginx
map $http_upgrade $connection_upgrade { default upgrade; '' close; }

location /realtime/ {
    proxy_pass http://quarkino_api;
    proxy_http_version 1.1;                 # the default from nginx 1.29.7
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 75s;                 # longer than the heartbeat and the ping
}
```

**Traefik** (what Dokploy puts in front of [`deploy/dokploy`](../deploy/dokploy/README.md)). It
passes a response on as it is written unless a `buffering` middleware is attached to the router,
and it proxies a WebSocket with no configuration: so the rule is to attach no `buffering` (and no
`compress` that does not exclude `text/event-stream`) to the API's router. Its entry points have a
`respondingTimeouts.readTimeout` of 60 seconds in version 3
([entry points](https://doc.traefik.io/traefik/v3.5/reference/install-configuration/entrypoints/)).
**Not verified on the stage stack:** whether that timeout ends an idle upgraded connection there.
The heartbeat and the ping are both well under it, and `quarkino doctor` (below) tells you about
buffering; hold one socket open for two minutes behind your Traefik before you rely on it.

**HTTP/2 at the edge.** Over HTTP/1.1 a browser opens about six connections to one origin, and each
event stream is one of them for as long as it is open: three tabs with two streams each and the
page's own requests wait. Terminate HTTP/2 (or 3) at the proxy, where streams share one connection.
The proxy still speaks HTTP/1.1 to the API, which is what the settings above are about.

### Is it working: `quarkino doctor`

```
✓ real-time stream  the first event arrived after 41 ms
⚠ real-time stream  the first event took 3009 ms: something between here and the API holds a streamed response back
```

`doctor` reads `GET /realtime/probe` through `PUBLIC_APP_URL`, the address clients use. The probe
writes one event at once and holds the response open for three seconds; a reader behind something
that buffers has the event only when the response ends, at three seconds, and is warned at two.
Run it from outside the proxy (your own machine, with the instance's environment), not from inside
the container's network if `PUBLIC_APP_URL` resolves there without passing the proxy. It is a
warning and never a failure: the worker's start waits on `doctor`, and an API that is not up yet is
not an instance that is broken. With the feature `realtime` off the check is skipped. The probe
reads no topic, needs no session, is limited to ten a minute per address, and is not one of
anybody's connections.

### Deploying without dropping anybody

On `SIGTERM` the API closes, in this order: it stops taking new connections; every live connection
is told `rt.shutdown` and when to come back, and is ended; the places those connections held in
their owners' counts are given back; requests in flight are answered; the process exits 0. All of
it within `SHUTDOWN_GRACE_SECONDS` (10). What has not ended by then is left behind, the log says
`not closed after 10 s`, and the process exits 1. The worker does the same around its running jobs:
one that does not finish in time is found stalled by the queue and run again.

Three things to get right around it:

- **The balancer stops sending first, then the process is told to stop.** A process that has
  stopped accepting while the balancer still routes to it refuses those connections. Swarm with one
  replica has no overlap at all (`update_config.order` is `stop-first` by default
  ([`docker service create`](https://docs.docker.com/reference/cli/docker/service/create/))): the
  second or two between the old task's exit and the new one's start is what the `retry` of one to
  five seconds is sized for. With several replicas, or on Kubernetes, the removal from the
  balancer and the signal are not ordered for you
  ([_Pod Lifecycle_, termination](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-termination)):
  add a short `preStop` wait there.
- **The platform's own wait is longer than the grace period.** Docker and Swarm kill ten seconds
  after `SIGTERM` unless told otherwise
  ([`stop_grace_period`](https://docs.docker.com/reference/compose-file/services/#stop_grace_period));
  Kubernetes thirty. The deploy files here set `stop_grace_period: 15s` for a grace period of 10:
  the process decides, and its last log lines are written. Raise the two together.
- **Clients reconnect; that is the design.** Nothing was in the stopped process but connections. A
  client that obeys `retry` and sends its cursor resumes with nothing lost and nothing twice.

Two things the shutdown does that are not about streams, because they held `close()` just as well:
a connection resting between two requests is closed as it comes to rest and not only once at the
start (Node's `server.close()` looks once), and a connection that was opened and never sent a byte
(a browser's speculative connection) is destroyed. Measured, the second held `close()` until its
client let go.

### What an operator sees

`GET /admin/realtime` (capability `realtime:view`: the developer and the super-admin by default),
and the dashboard tile `kernel.realtime`, which is its total. Counts and settings only: no topic,
no person, no address.

A **process** is listed once it has held a connection or published an event, and for thirty
seconds after its last report (each writes one to Redis every ten seconds). The process that
answered is first and its figures are of this moment; the others' are up to ten seconds old. A
`worker` holds no connections: it is there for what it published.

| Figure                             | What it means                                                                                                                     | When to act                                                                                            |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `connections`, `byTransport`       | Open connections: event streams, and sockets (the deprecated inbox route's among them)                                            | Near `maxConnectionsPerProcess` on every process: add a process, or raise the ceiling if memory allows |
| `byKind[].subscriptions`           | Subscriptions by kind. A connection carries several topics, so these add up to more than the connections                          | Tells you which module the load is                                                                     |
| `topics`                           | Distinct topics somebody on the process reads: one Redis subscription each                                                        |                                                                                                        |
| `queue.events`, `queue.bytes`      | What waits now for readers whose sockets are full                                                                                 | Persistently above zero: slow clients, or a proxy that buffers                                         |
| `queue.highWaterBytes`             | The most one reader's queue has held since the process started. At 256 kB a reader is disconnected or loses its oldest events     | Near 262144: a kind publishes faster than its clients read                                             |
| `redisConnections`                 | Two at most, whatever the number of clients                                                                                       | More than two is a defect                                                                              |
| `lastHour.published`               | Events appended to a topic's log                                                                                                  |                                                                                                        |
| `lastHour.droppedFeatureOff`       | Events not published because the layer, or the kind's own feature, was switched off                                               | Expected while it is off                                                                               |
| `lastHour.droppedStoreUnreachable` | Events not published because Redis did not answer in 1.5 s. The module's own record is intact; clients were slower to learn of it | Above zero: look at Redis                                                                              |
| `lastHour.droppedSlowReader`       | Events dropped from a slow reader's queue, on a kind where only the latest matters                                                | By design; a flood of them is a kind publishing too often                                              |
| `lastHour.laggingDisconnects`      | Readers disconnected for not keeping up (`rt.lagging`). They resume from their cursor                                             | Many: the queue limit against the kind's rate                                                          |
| `lastHour.refusedPerPerson`        | Connections refused with 429: the person held as many as one may                                                                  | Many: a client that opens a connection per topic, or does not close them                               |
| `lastHour.refusedPerProcess`       | Connections refused with 503: the process was full                                                                                | Above zero: capacity                                                                                   |
| `complete: false`                  | Redis could not be read: `processes` is the answering process alone                                                               | Look at Redis                                                                                          |

The hour is each process's own and is kept in its memory: a process that restarted starts its hour
again, and one that died takes its hour with it.

### The settings

Group `realtime`, the instance's alone (an organisation cannot override them), read when a
connection opens: a change holds the next connection, with no restart. A value outside its range is
the nearest one inside it.

| Setting                                | Default | Range       | What it is                                                                                                                          |
| -------------------------------------- | ------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `realtime_heartbeat_seconds`           | 15      | 1 to 120    | The keep-alive on an idle stream. Also the unit of the person's count: three of them and a dead process's connections stop counting |
| `realtime_recheck_seconds`             | 60      | 1 to 3600   | How often an open connection's account, session and topics are asked about again                                                    |
| `realtime_max_connections_per_user`    | 5       | 1 to 1000   | Connections one person may hold at once, over every process                                                                         |
| `realtime_max_connections_per_process` | 2000    | 1 to 100000 | Connections one API process holds. Guests count against it and against nothing else                                                 |
| `realtime_max_topics_per_connection`   | 16      | 1 to 16     | Topics one connection carries. Sixteen is the contract's own ceiling; the setting lowers it                                         |
| `realtime_max_connection_minutes`      | 60      | 1 to 1440   | A connection is ended with `rt.reauth` no later than this, to be reopened by its client                                             |

**How the person's count is kept, and its two edges.** A sorted set per person in Redis, a member
per connection, scored by when its process last said it was alive; a place is taken by one script,
so two processes cannot both let a sixth in. A process that crashes removes nothing, and its
connections stop counting after three heartbeats: until then the person may be refused although
they hold nothing. A process that is paused for longer than that is counted as gone while its
connections are open, and the person may briefly hold more than the ceiling. The API processes'
clocks must agree to within a few seconds, as they do under NTP: the score is the process's own
clock.

**Nobody signed in** has no count of their own: a guest reads only a public kind, is held by the
process's ceiling and by ten openings a minute per address, and is ended after
`realtime_max_connection_minutes` like anybody else.

## For whoever adds a hook to the server

A stream is written to the raw socket, so **no `onSend` hook reaches it**. What the hooks add today
is added by hand in `src/services/realtime/serve.ts`. A global `onSend` hook added later is not on a
stream until it is added there as well; `test/endpoint/realtime/sse.test.ts` (S14) is where to
assert it.
