# A visitor's chat through a widget

Somebody on a seller's site opens the chat widget, writes, is answered by an operator, ends the chat
and rates it; when nobody is online, they leave a request instead (#183 D3,
`livechat-technical.md` §3.1). Every route is under the widget's public key, so the widget, and
with it the organisation, is known before anything else is read.

## Who, and what must be true first

- **A visitor** on a page of one of the widget's `allowedOrigins`, or on no browser page at all
  (no `Origin`: a native app). Their credential is the visitor token, sent in the
  `X-Helpdesk-Visitor` header and nowhere else. At a widget whose `identityMode` is `jwt`, the same
  header may carry instead the site's own signed token for the person signed in there (J5).
- The module `helpdesk` is composed and the feature `helpdesk_chat` is on (off by default); off,
  every route here answers 404 like an unknown route. The widget is active, not revoked, and its
  organisation is not suspended ([helpdesk-widgets.md](helpdesk-widgets.md)).
- An offline request (a ticket) needs `helpdesk_tickets` on as well. A transcript needs an email
  channel.

## The map

```mermaid
flowchart LR
  page[Page loads] --> config[GET widget]
  config --> start[POST visitors: token]
  start --> open[POST conversations]
  open -->|live, or queued_chat| chat[Queued chat]
  open -->|offline, ticket mode| ticket[A ticket, answered by email]
  chat --> thread[Messages, receipts, typing]
  thread --> ended[POST end]
  ended --> rate[POST rating]
  ended --> transcript[POST transcript]
  thread --> rt[POST realtime-tickets]
```

## Journeys

### J1. The page loads the widget

1. The page asks for the widget → `GET /helpdesk/widgets/{key}` → 200: its name, its organisation,
   its configuration (texts, appearance, pre-chat form, features), the teams it offers and whether
   a chat is taken now (`availability`, D5's: inside the team's office hours, with an operator
   available who has room, or with the queue below its limit; `busy` reads `online`). Offline
   carries a `reason`: `outside_hours` with `opensAt`, else `unavailable`; no operator is named or
   counted. Each team has its own state; the overall one is what a chat with no team picked gets
   (the widget's only team, else the unrouted queue). Cacheable for 15 seconds, and kept 5 seconds per widget; no token or session is read.
2. A page that has no token yet starts a visitor → `POST /helpdesk/widgets/{key}/visitors` (empty
   body) → 201 `{visitorId, token}`. The token is answered **once**; the page keeps it in its own
   storage. A page with a token sends it in the header → 200 `{visitorId}`.

**If, and else.**

| What is different                                                       | Answer                                                               | What they see              | Next                  |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------- | --------------------- |
| The widget is unknown, off, revoked, or its organisation suspended      | 404 `helpdesk.widget_not_found`                                      | No widget                  | None                  |
| The page's origin is not on the widget's list                           | 403 `helpdesk.origin_not_allowed`                                    | No widget                  | None                  |
| The token opens nothing (unknown, revoked, another widget's, idle 90 d) | 401 `helpdesk.visitor_token_invalid`                                 | Nothing; the page drops it | Start without a token |
| An eleventh new visitor in a minute from one address (an IPv6 /64)      | 429 `helpdesk.visitor_start_limited`                                 | "Try again in a minute"    | Wait                  |
| The 601st new visitor of this widget in a minute, from any addresses    | 429 `helpdesk.visitor_start_limited`                                 | "Try again in a minute"    | Wait                  |
| The visitor, its address or its /64 is banned by the organisation       | The 401 above with a token, the 429 above without one, word for word | As above                   | As above              |
| `token` sent in the body or the query, beside the header                | 400: the field is not allowed (alone, with no header: the 401 above) | Nothing                    | Use the header        |

**What else changes.** Starting writes a visitor row (the token's sha256, never the token; the
address as a keyed digest). A returning visitor's `lastSeenAt` is written at most every few
minutes. Nothing links an account here, even when the page carries a session: linking is done by
the visitor's act (J2), never by a page load.

**A ban is never told** (#183 D9, [helpdesk-bans.md](helpdesk-bans.md)). A banned visitor is
answered at every route here exactly as an unknown token is (401 `helpdesk.visitor_token_invalid`),
and a new visitor from a banned address or /64 exactly as a busy address is (429
`helpdesk.visitor_start_limited`, its `Retry-After` counted down like a real limit's). The design's
403 `helpdesk.blocked` would tell the visitor they were banned; it is not used. The configuration
(`GET /helpdesk/widgets/{key}`) is not changed by a ban: it reads no token or address and is cached
for every visitor alike.

**The visitor before the body.** Every route after the start (J2 to J5) decides who is asking
before it reads the body, once per request: no header at all is the 401 before anything else, the
widget's 404 and 403 included; with one, the widget's 404 and 403, then the token's 401 (a ban
answered as an unknown token). A body is checked only for a visitor the token opens, so a caller
with no token, or a refused or banned one, gets the same 401 whatever it sent, never a body's
validation details (a banned visitor's invalid body is answered as its valid one is).

### J2. They write to the team

1. They fill the pre-chat form, if the widget has one, and write → `POST
/helpdesk/widgets/{key}/conversations` `{body, clientMessageId, preChat?: {name?, email?, phone?, departmentId?},
pageUrl?}` → 201 `{conversation, message}`.
2. Live or offline is D5's start plan (`chatStartPlan`), read afresh: the team's office hours, who
   is available, their capacity and the queue limit. Live (online or busy), or offline with the
   widget's offline mode `queued_chat`: a **queued chat** (`chat.state: queued`, with its place in
   the queue where the widget shows it), and routing is asked to hand it to an operator. Offline
   (outside the hours, nobody available, the queue full) in `ticket` mode with tickets on: a
   **ticket** (`kind: ticket`, `chat: null`, D5's `openOfflineTicket`), answered by email like a
   guest's ([helpdesk-guest-tickets.md](helpdesk-guest-tickets.md)).
3. They read the thread → `GET …/conversations/{id}` and `GET …/conversations/{id}/messages`
   (`afterSeq` pages forward after a reconnect, `beforeSeq` scrolls back), write → `POST
…/conversations/{id}/messages`, tell how far they read → `POST …/receipts` (the last one
   again every 30 s while the chat is on screen: it says they are there, for 75 s, #340), and that they are
   typing → `POST …/typing` (204). The list of their conversations is `GET …/conversations`.
4. For live updates the page takes a realtime ticket → `POST /helpdesk/widgets/{key}/realtime-tickets`
   → `{ticket, expiresInSeconds, topics}` and opens the stream with it (D-011 §5.1).

**Result.** A conversation on the `widget` channel naming the visitor, its first message, and a
chat session `QUEUED` (or a ticket NEW). The pre-chat name and email are kept on the visitor the
first time they are given, except a name at a `jwt` widget: a site user's visitor keeps only the
name its site's token gave, and the typed one stays on the conversation, where the desk reads it as
`typed` (`requester.identity`). `pageUrl` is kept without its query and fragment.

**If, and else.**

| What is different                                                            | Answer                                                                                      | What they see          | Next               |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------- | ------------------ |
| The same `clientMessageId` again                                             | 200, the first answer; nothing opened                                                       | The same chat          | Carry on           |
| A chat of theirs has not ended                                               | 409 `helpdesk.chat_already_open`, `details.conversationId`                                  | The open chat          | Carry on in it     |
| Offline (outside hours, nobody, queue full), ticket mode, no email           | 422 `preChat.email`: `helpdesk.offline_email_required`                                      | The email field marked | Give it            |
| A team the widget does not offer                                             | 422 `preChat.departmentId`: `helpdesk.widget_department_invalid`                            | The form again         | Pick another       |
| A sixth conversation in an hour (21st from one address)                      | 429 `helpdesk.rate_limited`                                                                 | "Try again later"      | Wait               |
| A 21st message in a minute (61st from one address)                           | 429 `helpdesk.rate_limited`                                                                 | "Slow down"            | Wait               |
| A message within `helpdesk_chat_reopen_minutes` of the chat's end            | 201: the same conversation takes a new session (D6's reopen), queued or with the last agent | The chat again         | Carry on           |
| A message after that window, or once the conversation closed                 | 409 `helpdesk.chat_ended`                                                                   | "This chat has ended"  | Start a new one    |
| A message within the window while another chat of theirs is live             | 409 `helpdesk.chat_already_open`, `details.conversationId`                                  | The live chat          | Carry on in it     |
| Another visitor's conversation, another widget's, or one that does not exist | 404 `helpdesk.conversation_not_found`                                                       | Nothing                | None               |
| The conversation became a ticket                                             | A message is the visitor's reply on the ticket, reopening it as tickets do                  | Their reply            | Wait for the email |

**Signed in.** On a widget whose identity mode is `instance_session`, where the organisation has
not switched `helpdesk_link_visitor_on_sign_in` off, a visitor whose page carries a session of the
instance, **sent from one of the instance's own origins** (or from no browser page), is linked to that account by their first act
(opening, writing, uploading): their earlier conversations naming nobody, and what they wrote in
them, are stamped with the account. From then on a conversation naming the account opens **only
beside that account's session**; the token alone opens just the ones naming nobody, and the page
may start a new chat as a new visitor would. A session from the seller's site (a cookie it managed
to send, a bearer token it holds) never counts. A visitor linked to another account is 409
`helpdesk.visitor_linked_elsewhere`: the widget drops its token and starts a new visitor. **The
widget drops its token when the person signs out** (the client note in
[experimental.md](../../admin-panel/experimental.md)), so a shared device does not hand the next person the previous
one's anonymous chats.

**What else changes.** The first message is published to the thread's subscribers; a ticket opened
offline by a visitor naming no account is acknowledged by the guest-link email (the ticket's number
and the link, nothing the visitor typed; not sent, and no link minted, once the address has had
its five helpdesk emails today, while the ticket still opens), and an account's by its inbox; a chat asks routing. A message in a chat notifies nobody by
email (the operator is in the chat); one on a ticket follows the ticket's notifications. An answer to a
visitor who left an address and is away is emailed to them once, with a link to this conversation and
without the words (#340, [helpdesk-guest-tickets.md](helpdesk-guest-tickets.md) J2).

### J3. The chat ends, and they rate it

1. The visitor ends the chat → `POST …/conversations/{id}/end` → 200, the conversation with
   `chat.state: ended` and `isOpen: true`: it stays open for `helpdesk_chat_reopen_minutes`
   (default 60), and a message within that window continues it (J2). An operator ending it (D6)
   reads the same.
2. They rate it → `POST …/conversations/{id}/rating` `{up, comment?}` → 200, the rating on the
   chat.
3. They ask for the transcript → `POST …/conversations/{id}/transcript` `{email?}` → 202. The public
   thread is emailed to the requester's own address: for a conversation that names an account, the
   account's address, whatever the body or the visitor holds (on a shared computer the visitor may
   still carry an address a guest typed before somebody else signed in); for one that names
   nobody, the address the visitor gave (pre-chat or here, then kept). An operator's name shows
   where the widget shows names.

**If, and else.**

| What is different                                                                                             | Answer                                            | What they see                          | Next                |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------- | ------------------- |
| The chat already ended                                                                                        | 200, as it stands                                 | The ended chat                         | Rate it             |
| The conversation is a ticket                                                                                  | 409 `helpdesk.not_a_chat`                         | Nothing to end                         | None                |
| Rating before the end                                                                                         | 409 `helpdesk.chat_not_ended`                     | The rating hidden                      | End it first        |
| Rating twice                                                                                                  | 409 `helpdesk.already_rated`                      | The rating given                       | None                |
| The widget offers no rating, no files or no transcript                                                        | 403 `helpdesk.widget_feature_off`                 | The control hidden                     | None                |
| No address known and none given                                                                               | 422 `email`: `helpdesk.transcript_email_required` | The email field                        | Give it             |
| The conversation names an account that has no email address                                                   | 422 `helpdesk.transcript_account_no_email`        | "Add an address to your account"       | Add one             |
| An address nobody proved (typed, or an account's unverified one) and no operator has answered yet             | 409 `helpdesk.transcript_awaits_answer`           | "Available once the team has answered" | Wait for the answer |
| The address has had five helpdesk emails today (transcripts and acknowledgements, any widget or organisation) | 429 `helpdesk.rate_limited`                       | "Try again tomorrow"                   | Wait                |
| An address other than the one kept                                                                            | 409 `helpdesk.transcript_address_fixed`           | "We send to the address you gave"      | Leave it empty      |
| A second transcript of the conversation within the hour; a sixth a day                                        | 429 `helpdesk.rate_limited`                       | "Try again later"                      | Wait                |

**What else changes.** Ending is D6's end (`endChatByRequester`), the one writer of a chat's end:
it writes a PUBLIC `chat_ended` event to the thread (`by: requester`, `missed`), which the visitor
reads as "this chat has ended" and the widget as its cue for the rating prompt; ends the session
(`endedBy`, `missed` when no operator answered in it, its range closed at that event); marks the
visitor as having read that event; and leaves
the conversation open. D6's idle sweep closes a ticketless conversation once the reopen window has
passed; until then a message reopens it, after it the visitor starts a new conversation. The
reopened chat goes back to the last agent only when they can take it now, under their chat limit
(their own, else the team's, else 3, the one routing counts); at it, it is queued and routed. (Before the
reconcile of D3 with D6, the widget's end closed the conversation at once.) The rating is stored on the chat session (`ratingUp`, `ratingComment`, `ratedAt`), is part of
the requester's export, and its comment is erased with the requester.

### J4. They send a file

1. They pick a file → `POST …/conversations/{id}/attachments` (multipart, field `file`) → 201
   `{id, …}`. The `helpdesk_attachment` policy decides: private; JPEG, PNG, WebP or PDF; at most
   10 MB. The file is bound to this conversation.
2. They send it by naming it in a message's `attachmentIds` (J2).
3. Either side opens it → `GET /helpdesk/widgets/{key}/attachments/{id}/link` → a link valid for a
   few minutes, asked again when opened. If the team redacts the message, its files go with the
   text: the chat lists them no more, a new link is a 404, and one already minted no longer opens.

**If, and else.**

| What is different                                         | Answer                          | What they see     | Next            |
| --------------------------------------------------------- | ------------------------------- | ----------------- | --------------- |
| A type the policy refuses                                 | 422 `upload.type_not_allowed`   | "Not this file"   | Pick another    |
| Over 10 MB                                                | 422 `upload.too_large`          | "Too large"       | Pick another    |
| The conversation is closed                                | 409 `helpdesk.closed_read_only` | Read only         | Start a new one |
| A 21st file in an hour                                    | 429 `helpdesk.rate_limited`     | "Try again later" | Wait            |
| A note's file, another visitor's, one that does not exist | 404                             | Nothing           | None            |

A file cannot ride on the opening message: an upload is bound to a conversation, and the
conversation does not exist until it is opened. The page opens with text and sends the file next.

### J5. A site's signed-in user chats, on any of their browsers (`jwt`)

**Where they are.** A page of a site with its own sign-in, whose widget's `identityMode` is `jwt`
(#183 D9). The site's backend holds the widget's signing secret
([helpdesk-widgets.md](helpdesk-widgets.md) J3).

1. The site's backend signs a token for the person signed in there: HS256 with the secret (the
   43-character string as it is), with `sub` its own id for them, `aud` the widget's `key`, `exp` at
   most ten minutes ahead, and optionally `iat`, `nbf`, `name` and `email`. The page receives it.
2. The page starts the visitor with it in the header → `POST /helpdesk/widgets/{key}/visitors` →
   200 `{visitorId}`, no token: the signed token is the credential. The site user's one visitor of
   this widget is started on their first arrival (counted as a new visitor against the address's and
   the widget's limits) and the same one answered on every later arrival, from any browser. The
   `name` and `email` it carries are kept on the visitor as the site's latest word.
3. Every later call carries a signed token in the same header (J2 to J4 unchanged). When it nears
   its expiry the page asks the site for a fresh one; a 401 means "ask again".

**Result.** One history across the person's browsers and devices, keyed by (widget, the site's user
id). It never opens an account of this instance: an id or an address equal to an account's links
nothing, and a session beside it is not read.

**If, and else.** Each of these is the one 401 `helpdesk.visitor_token_invalid`, exactly as an
unknown visitor token: an algorithm other than HS256 (`none`, `HS512`, `RS256`); no `exp`, or an
expired one; an `exp` more than ten minutes ahead (beyond 30 s of clock tolerance), or an `iat` more
than ten minutes before it or in the future; an `nbf` still ahead; an `aud` that is not exactly
this widget's key (another widget's, a list); no `sub`; a bad signature (a tampered payload, the
previous secret after a rotation); a widget not in `jwt` mode, with no secret, switched off; a
banned site user, address or /64. A visitor token still opens an anonymous visitor at a `jwt`
widget, for a page whose person is not signed in.

**Order and time.** Rotating the secret refuses every token signed with the previous one from the
next call: the site switches first. No `jti` is kept: a token is presented on every call while it
lives, so its ten-minute lifetime is what bounds a stolen one.

## Seen as a product

- A visitor without an account chats as easily as one with: the token is the identity, and the
  account joins only when the person proves it on the instance's own page.
- The seller's site is trusted to embed the widget, not to speak for the person: its origin opens
  the widget's answers to its scripts (`Access-Control-Allow-Origin`, never with credentials), and
  nothing else.
- Every refusal names what to do next; none is a dead end except reaching for somebody else's
  conversation, which is the same 404 as one that never existed.

## Operations told here

| Operation                                                     | Journey | Scenario document                                                                                        |
| ------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------- |
| `GET /helpdesk/widgets/{key}`                                 | J1      | [scenario](../../endpoints/scenarios/helpdesk/GET_helpdesk_widgets_key.md)                               |
| `POST /helpdesk/widgets/{key}/visitors`                       | J1      | [scenario](../../endpoints/scenarios/helpdesk/POST_helpdesk_widgets_key_visitors.md)                     |
| `GET /helpdesk/widgets/{key}/conversations`                   | J2      | [scenario](../../endpoints/scenarios/helpdesk/GET_helpdesk_widgets_key_conversations.md)                 |
| `POST /helpdesk/widgets/{key}/conversations`                  | J2      | [scenario](../../endpoints/scenarios/helpdesk/POST_helpdesk_widgets_key_conversations.md)                |
| `GET /helpdesk/widgets/{key}/conversations/{id}`              | J2      | [scenario](../../endpoints/scenarios/helpdesk/GET_helpdesk_widgets_key_conversations_id.md)              |
| `GET /helpdesk/widgets/{key}/conversations/{id}/messages`     | J2      | [scenario](../../endpoints/scenarios/helpdesk/GET_helpdesk_widgets_key_conversations_id_messages.md)     |
| `POST /helpdesk/widgets/{key}/conversations/{id}/messages`    | J2      | [scenario](../../endpoints/scenarios/helpdesk/POST_helpdesk_widgets_key_conversations_id_messages.md)    |
| `POST /helpdesk/widgets/{key}/conversations/{id}/receipts`    | J2      | [scenario](../../endpoints/scenarios/helpdesk/POST_helpdesk_widgets_key_conversations_id_receipts.md)    |
| `POST /helpdesk/widgets/{key}/conversations/{id}/typing`      | J2      | [scenario](../../endpoints/scenarios/helpdesk/POST_helpdesk_widgets_key_conversations_id_typing.md)      |
| `POST /helpdesk/widgets/{key}/realtime-tickets`               | J2      | [scenario](../../endpoints/scenarios/helpdesk/POST_helpdesk_widgets_key_realtime-tickets.md)             |
| `POST /helpdesk/widgets/{key}/conversations/{id}/end`         | J3      | [scenario](../../endpoints/scenarios/helpdesk/POST_helpdesk_widgets_key_conversations_id_end.md)         |
| `POST /helpdesk/widgets/{key}/conversations/{id}/rating`      | J3      | [scenario](../../endpoints/scenarios/helpdesk/POST_helpdesk_widgets_key_conversations_id_rating.md)      |
| `POST /helpdesk/widgets/{key}/conversations/{id}/transcript`  | J3      | [scenario](../../endpoints/scenarios/helpdesk/POST_helpdesk_widgets_key_conversations_id_transcript.md)  |
| `POST /helpdesk/widgets/{key}/conversations/{id}/attachments` | J4      | [scenario](../../endpoints/scenarios/helpdesk/POST_helpdesk_widgets_key_conversations_id_attachments.md) |
| `GET /helpdesk/widgets/{key}/attachments/{id}/link`           | J4      | [scenario](../../endpoints/scenarios/helpdesk/GET_helpdesk_widgets_key_attachments_id_link.md)           |
