# Live chat: product proposal

Status: proposal, 2026-12-22. Read `shared-foundations.md` first. Live chat is the `helpdesk_chat`
feature of the `helpdesk` module. A chat is a conversation of `type = CHAT`, and it shares
departments, routing, canned replies, attachments, notifications and the desk with tickets.
Markers: **[ext]** external practice (sources in `research-notes.md`), **[inference]** this
proposal.

## 1. The problem

A visitor on a site built on the core has no way to talk to someone now. The instance has a contact
form (an answer some time later), a messenger bot (outside the site), and an in-app notification
inbox (one way). A shop loses the sale whose question went unanswered for a minute.

A marketplace has a second problem: the buyer's question is for **the seller**, not for the
platform.

Live chat is the standard answer:

- a widget on the site;
- an operator answering from the desk, a secondary tool or a phone;
- an honest "we are offline, leave a message" when nobody is there;
- in this product, the ability for an operator who reads and writes only Persian to serve a visitor
  writing in English or Arabic.

## 2. Goals and non-goals

Goals:

- One widget contract that works for a simple shop and a marketplace seller page.
- Operators can work from the admin panel, a second tool or a mobile app. All three use one
  documented REST + WebSocket API, and the mobile app gets push while it is in the background.
- No lost or duplicated message across reconnects, deploys, and switching from Wi-Fi to mobile.
- Live translation as a first-class, controllable, metered option.
- Offline handling that never drops a visitor's message.

Non-goals for the first version (later work):

- a chatbot or AI first-line answers (the design leaves a hand-off seam);
- voice and video;
- co-browsing;
- proactive targeting rules beyond a simple greeting;
- WhatsApp, Instagram or messenger channels (Telegram and Bale can later reuse the `chat_bots`
  module).

## 3. Personas

| Persona                                         | Wants                                                                                                                                                                                                           |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Visitor (anonymous)**                         | To ask without signing up, see that someone is there or how long the wait is, not lose the chat when moving between pages, get the answer by email if they leave                                                |
| **Customer (signed in)**                        | The same, plus being recognised: their name, their orders, and earlier chats on another device                                                                                                                  |
| **Operator**                                    | A clear queue, several chats at once up to a limit they can see, canned replies, transfers, knowing the visitor is typing, never two operators answering one visitor, reading and writing in their own language |
| **Department lead**                             | To see who is online, the queue, waiting times and missed chats, and to take over or reassign                                                                                                                   |
| **Business owner**                              | To set the widget's look and text, hours, departments, the pre-chat form, offline behaviour and translation; to read every chat in the organisation                                                             |
| **Marketplace platform owner**                  | Each seller answers their own buyers; the platform can oversee according to permission, intervene in a dispute, moderate abuse, and see seller responsiveness                                                   |
| **Seller organisation**                         | Its own widget on its shop page, its own operators and departments, its chats private from other sellers                                                                                                        |
| **Developer of a secondary tool or mobile app** | A stable, documented API with events, push and catch-up                                                                                                                                                         |

## 4. Scenarios

### 4.1 A simple online shop

- **Setup:**
  - one organisation (root);
  - the business owner turns on chat and creates one widget: primary colour, "Hi! How can we
    help?", position bottom-right, pre-chat asks for a name (optional) and an email address
    (required only when offline);
  - office hours are Sat–Wed 9–18;
  - no departments: every operator with `helpdesk:work` takes chats;
  - assignment is **least loaded**, with a maximum of 3 chats per operator.
- **Online:**
  1. A visitor opens the widget. It shows "We typically reply in a few minutes" and the avatars of
     the online operators.
  2. The visitor writes, and the chat is assigned to Sara. Sara's desk shows it, with a sound and a
     push to her phone if the panel is not focused.
  3. Sara answers, sees "Visitor is typing…", and sends a product link.
  4. The visitor rates the chat 👍 when it ends.
  5. The chat is solved, and the transcript is emailed to the visitor if they asked.
- **Busy:** all operators are at 3 chats. The visitor sees "You are number 2 in line, about 3
  minutes". The first operator to free a slot gets the chat automatically.
- **Offline (outside hours, or nobody online):**
  1. The widget switches to "Leave us a message". Email is now required.
  2. The message becomes a **ticket** (if tickets are on) or a queued chat (if not).
  3. The visitor is told they will get an answer by email.
  4. When an operator comes online, the conversation is waiting in the queue.
  5. The operator's reply is emailed. The visitor, returning to the site, sees it in the widget.

### 4.2 A marketplace

- **Setup:**
  - each seller is an organisation;
  - its shop page embeds the widget with **its own widget key**, so the conversation is owned by
    the seller organisation;
  - the seller's owner creates departments (Sales, After-sales) and adds operators;
  - the pre-chat form asks "What is it about?", which routes to a department;
  - each seller sets its own hours and offline behaviour.
- **Buyer chats with a seller:**
  1. A signed-in buyer on seller X's product page opens chat. The conversation records the product
     as its source.
  2. X's operator sees the buyer's name and their orders **with X only**, not with other sellers.
- **Buyer chats with the platform:** the platform's own support widget, with the root
  organisation's key, is a separate conversation.
- **Platform oversight:**
  - a platform operator with `helpdesk:oversee:all_orgs` can open any seller's chats, read-only,
    and each read is audited;
  - they can intervene: post into the chat as "Platform support", audited, and shown to both sides;
  - they see seller responsiveness reports across sellers (first response time, missed chats);
  - the seller's operators **cannot** see the platform's or other sellers' chats.
- **Moderation:**
  - the platform can configure a message filter that flags phone numbers, emails and payment
    requests that move a transaction off-platform, which is common marketplace practice [ext:
    Etsy, Amazon];
  - the filter can be set to warn the sender, hold the message for review, or only flag it;
  - either side can **report** a conversation, and platform moderators review the reports.
- **No departments at a small seller:** chats go to any of the seller's operators. With no operator
  online, the chat becomes an offline message to the seller, and the seller's operators get a push
  and an email.

### 4.3 Operator surfaces

| Surface                                          | How                                                                                                                                                                                                                                                                 |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Admin panel (web)                                | The desk screen: queues, open chats as tabs, conversation, visitor panel, canned replies, transfer. WebSocket while open. Web push when the tab is in the background.                                                                                               |
| Secondary tool (desktop app, a custom dashboard) | The same REST + WebSocket API, with an operator's own session. A service client cannot act as an operator: operators are people, and service clients are only for integrations ([doc] `service-clients.md`).                                                        |
| Mobile app                                       | The same API. FCM push when backgrounded (`PUSH_FCM` [doc] `push-notifications.md`). A deep link opens the conversation. "Available on mobile" is an explicit toggle with a heartbeat, so an operator whose phone is in a pocket is not assigned chats by accident. |

All three can be used at once. Desk state (read, typing, assignment) is the same everywhere because
it lives in the server.

### 4.4 Live translation

- **Example:** a visitor writes in English or Arabic. Operator Reza reads and writes only Persian.
- **Settings:**
  - **instance:** translation available (the feature `helpdesk_translation`, also subject to the
    global AI kill switch), and which provider;
  - **organisation:** on or off; the default mode for incoming messages (`off`, `on_demand` (a
    button), `automatic`); outgoing translation on or off; the "messages may be machine-translated"
    notice text;
  - **operator:** "my language" (fa), and "auto-translate incoming" (inherit, on or off).
- **Incoming:**
  1. The widget sends the visitor's message, the server detects `en`, and the conversation's
     `customerLanguage` becomes `en`.
  2. Reza's desk shows the message. In `automatic` mode the Persian translation appears under or
     instead of the original, with "show original". In `on_demand` mode a "Translate" button
     appears under each foreign-language message.
  3. A translation is made once per message and target language, then cached and shown to every
     Persian-reading operator.
- **Outgoing:**
  1. Reza writes in Persian and presses Enter.
  2. With outgoing translation on and `customerLanguage ≠ fa`, the message is translated to English
     and the visitor receives the English text.
  3. Reza's desk shows his Persian original, with a small "sent as English" badge that he can
     expand to see what was sent.
  4. Optionally (an organisation setting), the visitor can expand "Translated from Persian" to see
     the original.
  5. If translation fails or takes longer than the timeout, the organisation's rule applies: **send
     the original** with an automatic notice to the visitor ("This message could not be
     translated") and a warning on the desk, or **hold** it and let Reza retry or send as-is. The
     default is to hold with a one-click "send original".
- **Language change:** a visitor who switches to Arabic mid-chat is detected per message.
  `customerLanguage` follows the last confident detection, and outgoing translation follows it.
- **Operators who speak the language** set "I also read: en". Messages in that language are then
  not translated for them, which saves cost.
- **Privacy:** messages are sent to a third-party translation provider only when the organisation
  enabled it. Emails, phone numbers and similar data are masked before sending. Internal notes and
  files are never sent automatically.
- **Cost:** each translation is recorded in the usage ledger with the organisation. The owner sees
  the spend in the existing AI usage screens, and alerts fire as for content automation. There is
  deliberately no hard ceiling (rule 8). The default "translate when an operator views it" keeps
  anonymous traffic from driving cost.

## 5. Journeys (sequence)

### 5.1 A visitor's first message, online

```mermaid
sequenceDiagram
  participant W as Widget
  participant API
  participant RT as Realtime
  participant Op as Operator desk
  W->>API: GET /helpdesk/widgets/{key} (config, availability)
  W->>API: POST /helpdesk/widgets/{key}/visitors → visitorToken
  W->>API: POST /helpdesk/widgets/{key}/conversations {body, preChat, clientMessageId}
  API-->>W: 201 {conversationId, publicSeq:1, liveState: "queued", queuePosition: 1}
  API->>RT: publish queue:dept (new chat)
  API->>API: job helpdesk.route → assign Op (least loaded)
  RT-->>Op: agent:me "assigned"; Op subscribes desk:conv
  W->>API: POST /helpdesk/realtime-ticket (visitor) → ticket
  W->>RT: WS /realtime/ws?ticket=… subscribe thread:conv, typing:conv
  RT-->>W: agent_joined
  Op->>API: POST /admin/helpdesk/conversations/{id}/messages
  RT-->>W: message {seq:2} (publicSeq: the visitor never sees internal events' numbers)
```

### 5.2 Reconnect

1. The visitor's phone switches networks and the socket drops.
2. The widget reconnects with its cursor, as the realtime layer does.
3. If it was told `rt.reset`, or sees a `seq` gap, it calls `GET …/messages?afterSeq=<last>`.
   Nothing is lost and nothing is shown twice: messages are deduplicated by id.
4. A send made while offline is retried with the same `clientMessageId`, and the server returns
   the original.

### 5.3 Transfer

1. Operator A transfers to the "Technical" department with a note.
2. The visitor sees "You are being transferred to Technical".
3. The conversation is unassigned in Technical's queue, then routed. A can also transfer to a
   specific online operator, who must accept within 60 s or it returns to the queue.
4. Transfers to an inactive department, or to an offline operator, are refused. This is the
   Rocket.Chat rule [ext].

### 5.4 End of chat

- **Ended by:**
  - the visitor ("End chat");
  - the operator (solve);
  - inactivity (no message from either side for `helpdesk_chat_idle_minutes`, default 30, after a
    warning to the visitor at 25 minutes) [ext: LiveChat's inactivity timeouts].
- **After it ends:**
  - the visitor gets a rating prompt;
  - if the visitor left an email address, they can ask for a transcript by email.
- **If it is not resolved,** the operator converts it to a ticket. The type becomes `TICKET`, the
  thread continues, the SLA starts, and the visitor is told "We'll follow up by email".
- **A visitor who writes again** within `helpdesk_chat_reopen_minutes` (default 60) reopens the same
  conversation. After that, they start a new one that links to the previous one.

## 6. Feature list

| Area            | Feature                                                                                                                                                                         | MVP             | Later                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | -------------------------------- |
| Widget contract | Public config (colours, position, greeting, avatar, texts per locale, pre-chat fields, office-hours text, offline form, attachment allowance, rating on or off, privacy notice) | ✔               |                                  |
|                 | Availability (`online`, `busy`, `offline`) with an expected wait                                                                                                                | ✔               |                                  |
|                 | Allowed origins per widget (CORS and the WebSocket origin)                                                                                                                      | ✔               |                                  |
|                 | A reference web widget (a small JS bundle) is **out of the core**: the core ships the contract and a reference client example, and the widget UI is the product's [inference]   |                 | ✔                                |
|                 | Proactive greeting (after N seconds on page, or on a URL pattern)                                                                                                               |                 | ✔                                |
| Identity        | Anonymous visitor token (localStorage)                                                                                                                                          | ✔               |                                  |
|                 | Signed-in customer of the instance                                                                                                                                              | ✔               |                                  |
|                 | Signed JWT identity for a third-party host app                                                                                                                                  |                 | ✔                                |
|                 | Link the visitor's chats on sign-in                                                                                                                                             | ✔               |                                  |
| Messaging       | Text with a restricted markdown subset, links, emoji; attachments (images, PDF) with scanning                                                                                   | ✔               |                                  |
|                 | Typing indicators (both sides)                                                                                                                                                  | ✔               |                                  |
|                 | Read receipts ("Seen")                                                                                                                                                          | ✔               |                                  |
|                 | Delivery state on the sender's side (sending, sent, failed)                                                                                                                     | ✔               |                                  |
|                 | Typing preview for operators (sneak peek)                                                                                                                                       |                 | ✔ (privacy setting, default off) |
| Routing         | Department choice in the pre-chat form, or by widget                                                                                                                            | ✔               |                                  |
|                 | Least loaded, round robin, or manual pickup; per-operator concurrency limit                                                                                                     | ✔               |                                  |
|                 | Queue with position and estimated wait                                                                                                                                          | ✔               |                                  |
|                 | Transfer to an operator or department; invite a second operator (internal only)                                                                                                 | ✔ (transfer)    | ✔ (invite)                       |
|                 | Accept or decline an offered chat (accept timeout, then re-route)                                                                                                               |                 | ✔                                |
| Presence        | Operator status: online, away, offline; auto-away when no connection                                                                                                            | ✔               |                                  |
|                 | Office hours per department, or the organisation's calendar                                                                                                                     | ✔               |                                  |
| Offline         | Leave-a-message form → ticket or queued chat; email notification                                                                                                                | ✔               |                                  |
| Operator tools  | Canned replies, internal notes, visitor panel (identity, pages visited (later), orders, earlier conversations), end, convert to ticket                                          | ✔               |                                  |
|                 | Collision prevention: one assignee; others see "Sara is handling this"; stale-send guard                                                                                        | ✔               |                                  |
| Mobile          | Push for a new chat, an assignment and a visitor message while backgrounded                                                                                                     | ✔               |                                  |
|                 | "Available on mobile" heartbeat                                                                                                                                                 | ✔               |                                  |
| Translation     | Detection; incoming on-demand or automatic; outgoing on send; originals and translations stored and shown; failure rule                                                         |                 | ✔ (phase 5)                      |
| Quality         | Rating at the end (👍 / 👎 + comment)                                                                                                                                           | ✔               |                                  |
|                 | Transcript by email                                                                                                                                                             | ✔               |                                  |
| Insight         | Live dashboard (online operators, queue length, longest wait, chats in progress)                                                                                                | ✔               |                                  |
|                 | Reports: chats, missed chats, wait time, first response, chat duration, rating, per operator and department                                                                     |                 | ✔ (phase 4)                      |
| Safety          | Rate limits; ban a visitor, email or IP (expiring); spam marking; message report; marketplace moderation filter                                                                 | ✔ (limits, ban) | ✔ (filter, report)               |
| Data            | Retention, erasure, export, audit                                                                                                                                               | ✔               |                                  |
| Integration     | Webhooks for chat started, message, ended; bot hand-off seam                                                                                                                    |                 | ✔                                |

## 7. Settings

### 7.1 Instance (super admin)

| Setting                                          | Default | Organisation can override                          |
| ------------------------------------------------ | ------- | -------------------------------------------------- |
| Feature `helpdesk_chat`                          | off     | —                                                  |
| Feature `helpdesk_translation`                   | off     | —                                                  |
| `helpdesk_chat_max_message_chars`                | 4000    | no (safety)                                        |
| `helpdesk_visitor_messages_per_minute`           | 20      | no (safety)                                        |
| `helpdesk_visitor_conversations_per_hour`        | 5       | no (safety)                                        |
| `realtime_max_connections_per_visitor`           | 3       | no                                                 |
| `helpdesk_auto_away_seconds`                     | 120     | yes                                                |
| `helpdesk_translation_max_chars`                 | 2000    | no                                                 |
| `helpdesk_push_preview` (message text in a push) | off     | yes (it can only turn on what the instance allows) |

### 7.2 Organisation (`helpdesk:configure`)

- **Widgets:** look, texts per locale, pre-chat fields, departments offered, allowed origins,
  identity mode, attachments on or off, rating on or off, transcript on or off.
- **Offline behaviour:** form → ticket, or queued chat.
- **Chat idle and reopen minutes.**
- **Default concurrency** per operator.
- **Translation:** on or off, incoming mode, outgoing on or off, the failure rule (`hold` or
  `send_original`), whether to show the original to the visitor, and the masking of contact data
  (on, and cannot be turned off when the instance requires it).
- **Moderation filter** (marketplace): off, flag, warn or hold.
- **Retention days.**

### 7.3 Operator (self)

- Status.
- Available on mobile.
- My language, and the languages I also read.
- Auto-translate incoming (inherit, on or off).
- Sounds and push preferences.
- Personal canned replies.

### 7.4 Department (`helpdesk:configure`)

Assignment mode, concurrency override, calendar, greeting, offline email recipients, and maximum
queue length. Beyond that length, new visitors get the offline form.

## 8. Permissions matrix (chat-specific additions to the ticketing matrix)

| Action                                | Visitor (own) | `work:own`    | `work`          | Lead            | Org admin    | Platform `oversee:all_orgs` |
| ------------------------------------- | ------------- | ------------- | --------------- | --------------- | ------------ | --------------------------- |
| Start a chat, send, upload, end, rate | ✔             | —             | —               | —               | —            | —                           |
| See the queue of a department         | —             | —             | own departments | own departments | all          | all (read)                  |
| Pick up from the queue (manual mode)  | —             | —             | ✔               | ✔               | ✔            | —                           |
| Set my status, available on mobile    | —             | ✔             | ✔               | ✔               | ✔            | ✔                           |
| Transfer to an operator or department | —             | ✔ (own chats) | ✔               | ✔               | ✔            | —                           |
| Take over another operator's chat     | —             | —             | —               | ✔ (`assign`)    | ✔            | audited intervention        |
| See the live dashboard                | —             | —             | own departments | department      | organisation | all                         |
| Configure widgets and translation     | —             | —             | —               | —               | ✔            | instance-level only         |
| Ban a visitor                         | —             | —             | —               | ✔ (`moderate`)  | ✔            | ✔                           |
| Request a translation (on demand)     | —             | ✔             | ✔               | ✔               | ✔            | ✔                           |

## 9. Notifications

| Event                                                 | To                                               | Channels                   | Note                                                                 |
| ----------------------------------------------------- | ------------------------------------------------ | -------------------------- | -------------------------------------------------------------------- |
| New chat waiting in my department                     | Available operators of the department            | in-app, web push, FCM      | Only when it is not auto-assigned within 10 s, to avoid noise        |
| Chat assigned to me                                   | Operator                                         | in-app, web push, FCM      | Always (a sound in the desk)                                         |
| Visitor message in my chat while I am backgrounded    | Operator                                         | web push, FCM              | Batched: at most one push per chat per 30 s                          |
| Transfer offered to me                                | Operator                                         | in-app, push               | With accept or decline (later)                                       |
| Offline message left                                  | Department's offline recipients and operators    | email, in-app, push        |                                                                      |
| Operator replied while the visitor was away           | Visitor (if they left an email or are signed in) | email, push (customer app) | After `helpdesk_email_delay_seconds`, only if not read in the widget |
| Transcript                                            | Visitor                                          | email                      | On request                                                           |
| Chat missed (nobody answered before the visitor left) | Department lead                                  | in-app                     | Daily digest option                                                  |
| Moderation hold                                       | Platform moderators                              | in-app                     | Marketplace                                                          |

## 10. Edge cases

1. **The visitor opens the site in two tabs.** One visitor token, both tabs subscribe, and the
   visitor's connection limit is 3. Typing state is per visitor, not per tab.
2. **The visitor clears storage.** They are a new visitor. A signed-in customer finds their chats
   again through the account; an anonymous one cannot, by design.
3. **The operator closes the laptop mid-chat.** They go away after the auto-away delay. Their
   active chats stay assigned. The lead's dashboard flags "assignee away" after N minutes (setting).
   An optional auto-return to the queue after M minutes (default off) re-routes them.
4. **Every operator goes offline while chats are queued.** Queued visitors are told "Our team is
   offline now. Leave your email and we'll reply", and their chat becomes an offline message.
5. **Hours end during an active chat.** It continues. Hours affect new chats only.
6. **Two operators type at once to one visitor.** Impossible by design (one assignee). An invited
   second operator can write internal notes only. A platform intervention is a deliberate, audited
   act.
7. **Translation provider down.** The circuit breaker is open, so the failure rule applies at once
   with no wait. The desk shows "translation unavailable". Incoming messages are shown untranslated
   with a retry button.
8. **The visitor writes in Persian to a Persian operator.** Nothing is translated and nothing is
   spent.
9. **Mixed-language message** (Persian with English product names). Detection uses the dominant
   script. Product names are protected by the glossary.
10. **Very short messages** ("ok", "👍"). They are not translated. Emoji- or symbol-only messages
    are skipped [ext: Intercom].
11. **A visitor floods messages.** Rate limit (20 per minute). Further sends answer 429, and the
    widget shows "slow down". Repeat offenders can be banned for a time.
12. **A banned visitor.** The widget is told `offline` with no reason given. Sends are 403
    `helpdesk.blocked` with a generic message.
13. **Seller organisation suspended.** Its widget is offline, its open chats are ended with a
    neutral notice, and the platform can still read them under oversight.
14. **An operator's membership is suspended mid-chat.** Their realtime subject fails its recheck,
    their chats are released to the queue, and the visitor sees "transferring".
15. **The server deploys mid-chat.** Clients receive `rt.shutdown` with a jittered retry and resume
    from the cursor. Sends in flight are retried by `clientMessageId`.
16. **Clock skew on the visitor's device.** Ordering is by server `seq`, and displayed times are
    server times.
17. **A signed-in customer chats with seller A, then seller B.** These are two separate
    conversations in two organisations. Each seller sees only their own.
18. **A file is still scanning when the operator opens it.** A placeholder is shown, and a
    `message_updated` event arrives when the scan finishes.
