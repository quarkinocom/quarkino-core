# The chat widget's public API: an example client

A minimal client of the helpdesk's widget routes (#183 D3, D9), with no dependency and no build
step. It is documentation, not a product: the core is a backend, and the real widget is its own
package (D-011, roadmap D11). [`index.html`](index.html) is the page; this file is the same sequence
as plain requests, then the `jwt` identity mode.

The routes, their refusals and their limits are told in
[`docs/journeys/15-data-support/helpdesk-widget-chat.md`](../../journeys/15-data-support/helpdesk-widget-chat.md).
Every route is under the widget's public `key`, needs the feature `helpdesk_chat`, and answers a
browser page only from one of the widget's `allowedOrigins`.

## Running the page

1. Create a widget (`POST /admin/helpdesk/widgets`) whose `allowedOrigins` holds the `https://`
   origin you will serve the page from, and switch `helpdesk_chat` on.
2. Serve this folder from that origin and open
   `index.html?api=<the API's origin>&key=<the widget's key>`.

## The sequence

`$API` is the API's origin, `$KEY` the widget's key. The token is sent in the `X-Helpdesk-Visitor`
header and **nowhere else**: never a URL, never a body (both are refused). A page never sends its
cookies to these routes: a session never counts from a widget's site.

### 1. The configuration

```http
GET $API/helpdesk/widgets/$KEY
Origin: https://shop.example
```

→ 200 `{ widget: { key, name, organization, identityMode, config, departments }, availability }`.
The same for every visitor, cacheable for 15 seconds. 404: no such widget here; 403: this page's
origin is not on the widget's list.

### 2. The visitor

```http
POST $API/helpdesk/widgets/$KEY/visitors
Origin: https://shop.example
Content-Type: application/json

{}
```

→ 201 `{ visitorId, token }`. The token is answered **this once**: keep it in the page's own
storage, per widget, and **drop it when the person signs out** of the site. On a later page load,
send it to resume:

```http
POST $API/helpdesk/widgets/$KEY/visitors
X-Helpdesk-Visitor: <token>

{}
```

→ 200 `{ visitorId }`. A 401 `helpdesk.visitor_token_invalid` means the token opens nothing any
more (forgotten, idle for 90 days, revoked, or refused for a reason the API does not tell): drop
it and start again without it. A 429 `helpdesk.visitor_start_limited` means wait for
`Retry-After` seconds.

### 3. The chat and its messages

```http
POST $API/helpdesk/widgets/$KEY/conversations
X-Helpdesk-Visitor: <token>
Content-Type: application/json

{ "body": "Where is my order?", "clientMessageId": "<a fresh UUID>" }
```

→ 201 `{ conversation, message }`. A 409 `helpdesk.chat_already_open` names the open chat in
`details.conversationId`: write there. Then:

```http
POST $API/helpdesk/widgets/$KEY/conversations/<id>/messages
X-Helpdesk-Visitor: <token>
Content-Type: application/json

{ "body": "It was order 1042.", "clientMessageId": "<a fresh UUID>" }
```

→ 201 the message. A retry with the same `clientMessageId` is answered 200 with the first one,
never a second message. `GET …/conversations/<id>/messages?afterSeq=<n>` reads the thread.

While the chat is on screen, say how far it was read, and say it again every 30 seconds:

```http
POST $API/helpdesk/widgets/$KEY/conversations/<id>/receipts
X-Helpdesk-Visitor: <token>
Content-Type: application/json

{ "readSeq": 7 }
```

The repeat raises nothing; it says the visitor is there. Stop when the page is hidden: an answer is then
pushed, or emailed to a visitor who left an address, once, with a link to the conversation.

### 4. Live replies

```http
POST $API/helpdesk/widgets/$KEY/realtime-tickets
X-Helpdesk-Visitor: <token>
```

→ 200 `{ ticket, expiresInSeconds, topics }`: a one-use ticket for 60 seconds, bound to this
page's origin, naming the visitor's open conversations. Present it once:

```js
const url = new URL(`${API}/realtime/sse`);
url.searchParams.set("topics", topics.join(","));
url.searchParams.set("ticket", ticket); // a ticket is the one credential a URL may carry
const stream = new EventSource(url);
stream.addEventListener("message", (e) => show(JSON.parse(e.data)));
stream.addEventListener("rt.reauth", () => {
  stream.close(); // routine: ask for a new ticket and reconnect
});
```

Events and their data are listed under `helpdesk.thread` in
[`docs/realtime-kinds.md`](../../realtime-kinds.md); the transport, its cursor and its `rt.*`
events in [`docs/realtime.md`](../../realtime.md).

## A site's signed-in users (`identityMode: "jwt"`)

A site with its own sign-in can vouch for its user, so that the person sees one history on every
browser and device they use. Create the widget with `identityMode: "jwt"`, then make its signing
secret with `POST /admin/helpdesk/widgets/{id}/rotate-secret` (a fresh step-up; the secret is
answered once). The secret lives on **the site's backend only**, never in a page.

The site's backend signs a short-lived token for the person signed in there:

```js
// Node, no dependency: an HS256 JSON Web Token (RFC 7519).
import { createHmac } from "node:crypto";

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

export function widgetToken(user, { secret, widgetKey }) {
  const now = Math.floor(Date.now() / 1000);
  const input = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({
    sub: String(user.id), // the site's own id for the person, 1 to 255 characters
    name: user.name, // optional: what the operator sees
    email: user.email, // optional: links nothing, it is only shown
    aud: widgetKey, // exactly the widget's public key
    iat: now,
    exp: now + 600, // at most ten minutes ahead
  })}`;
  // The secret is used as the string it is, not base64url-decoded.
  return `${input}.${createHmac("sha256", secret).update(input).digest("base64url")}`;
}
```

Any JWT library does the same with `sign(claims, secret, { algorithm: "HS256" })`. The page then
sends the signed token **in place of** a visitor token, in the same header, on every call:

```http
POST $API/helpdesk/widgets/$KEY/visitors
X-Helpdesk-Visitor: <the signed token>

{}
```

→ 200 `{ visitorId }`, and no visitor token: the signed token is the credential. The site user's
one visitor of the widget is started on their first arrival and the same one is answered from any
browser after. Every later call carries a signed token the same way; when one nears its expiry, or
a call answers 401, ask the site's backend for a fresh one.

What is refused, each as the same 401 an unknown visitor token gets: an algorithm other than HS256
(`none`, `HS512`, `RS256`); no `exp`, an expired one, or one more than ten minutes ahead; an `iat`
in the future or more than ten minutes before `exp`; an `nbf` still ahead; an `aud` that is not
exactly this widget's key; no `sub`; a bad signature, a token signed with the previous secret after
a rotation included. Rotating the secret refuses the old one at once: update the site's backend
first.

A signed token names the site's user, never an account of this instance: an id or an email equal
to an account's opens none of that account's conversations. A person who is not signed in on the
site chats as an anonymous visitor (step 2), on the same widget.
