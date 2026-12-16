# Milestone M81 — Real-time Delivery and Services for a Second Product (task breakdown)

**Status:** ✅ **APPROVED by the owner (2026-10-12)**, with the answers recorded under _Open
questions_ and one change of shape (D81.13: the bot is a module of its own). No feature code written.
**Programme:** P1 Core Foundation — 1.x track, after M80.
**Standing rules:** `docs/milestones/lane-contract.md`. **Re-verify before dispatch:** this
breakdown was written against `baecf79d` (the branch `p1/m80-ideas`: `main`, merge request !321 and
two commits not yet merged). T81.1 re-measures every finding on the `main` of the day work starts
(`memory/planning-run-2026-09-05.md`: an issue's premise goes stale; read the code first).

---

## Recap

**From:** After M80 the core serves a shop, a content site, and an app whose users hold a prepaid
balance and pay for metered calls. A second product is to run on it: an AI assistant a person
reaches from a web dashboard and from a bot inside a messenger, with one account and one balance
behind both, sold as packages of a unit of its own, paid for through a bank gateway, by card
transfer with a receipt an operator approves, and through the messenger's own invoice. Other
services may take payments through it. Measured against `baecf79d`, the core stops short of that in
nine places:

- **An answer cannot arrive as it is produced.** The one live transport is a WebSocket for the
  inbox (`src/routes/account/me-dashboard.routes.ts:81`), fed by Redis pub/sub
  (`src/services/notifications/inbox-stream.ts`). It opens **one Redis connection per socket**
  (`:63`), loses whatever is published while a client is away (pub/sub keeps nothing), has no
  heartbeat, no limit and no resumption, is hidden from the API document (`schema: { hide: true }`),
  and nothing but the inbox can use it. There is no `text/event-stream` anywhere, and no way for a
  job in the worker to reach a connected client.
- **Taking a payment is a part of the shop.** The providers (`stripe`, `zarinpal`, `offline`), the
  `PaymentTransaction` and `PaymentMethod` tables, the gateway return route
  (`GET /checkout/return/:providerKey`, behind the `checkout` feature) and the offline flow all
  belong to `commerce` (`src/modules/commerce/providers.ts:18`, `prisma/schema/commerce/payments.prisma`).
  A payment is recorded against a `relatedType` and a `relatedId`, but what happens when it settles
  is an `if` over two values, `"order"` and `"wallet_deposit"`
  (`src/services/payments/payment-settlement.service.ts:196,208`), and the offline flow knows an
  order only (`offline-payment.service.ts:153,322`). A module cannot be paid for a record of its own.
- **A top-up product cannot be bought with money the instance takes itself.** A product is credited
  only by a store's receipt (`confirmTopUp`, `src/services/wallet/wallet-top-up.service.ts:389`);
  nothing starts a payment for one. A free amount asks `wallet.topUp.payment`, which only `commerce`
  answers, and its answer drops the gateway's redirect: `TopUpPaymentSession`
  (`src/modules/wallet/public/points.ts:92`) has a `clientSecret` and no `redirectUrl`, so a redirect
  gateway cannot be reached even with the shop enabled. With `payments_default_provider = offline`
  a free-amount deposit opens a transaction that nothing can ever credit: the operator's confirm
  acts only when `relatedType === "order"`. A product also has **one** currency for what it credits
  and what it costs (`WalletTopUpProduct.currencyCode`), no title, and no state between "on sale"
  and "off"; a person cannot list what they bought (`GET …/deposits` does not exist).
- **An account is an email address or a phone number, and nothing else.** "Whatever is configured,
  an account keeps at least one of the two" (`src/services/auth/required-identifiers.ts:24`). The
  only outside identity is Google's, in a table of its own with no provider column
  (`GoogleIdentity`, `prisma/schema/kernel/identity.prisma:538`), and the sign-in methods are a
  closed list (`SIGN_IN_METHODS`, `src/services/settings/auth-settings.ts:56`). A person who arrives
  from a messenger, known only by the messenger's id, cannot have an account; and when the same
  person later proves the phone number of an account they already have, nothing can make the two
  one.
- **Nothing that is not a person can call the API.** There is no key for an outside service:
  `RequestActor.kind` is `ADMIN | CUSTOMER | SYSTEM | IMPERSONATED`
  (`src/lib/request-context.ts:47`), and the inbound webhooks each verify one provider's signature.
- **A module cannot add a way of reaching a person.** Channel kinds are a constant
  (`CHANNEL_KINDS = ["email","inbox","sms","push"]`), channel types a database enum
  (`ChannelType`), and providers are registered by name in a kernel file
  (`src/services/notifications/providers/registry.ts:137`). There is no contribution for one, so a
  message cannot be sent into a messenger, and there is no way to say one thing to many people and
  count who it reached.
- **A customer cannot have a password.** `POST /auth/password` signs in with an identifier and a
  password, and the phone is an accepted identifier, but no route lets a customer set one:
  `passwordHash` is written only for operators.
- **Five lists a module meets are closed.** An audit action is a member of a kernel registry
  (`AuditActionValue`, `src/services/audit/audit.service.ts:530`), so a module cannot record what its
  operators did; a report names one of four cache datasets and one of five categories
  (`src/services/reports/types.ts:36,179`); an upload names one of four intents; and the user list
  searches email and name, not phone (`src/repositories/user/user.repository.ts:148`), on instances
  where the phone is the identifier.
- **A module has no lock and no counter it is told to use.** A fixed-window counter exists
  (`countAndCheck`, `src/services/security/degradable-counter.ts:121`) and a route may carry its
  own limit, keyed by person; "one request of this kind at a time for this person" has no helper.

And one defect found in passing: `deactivateUserForAdmin`
(`src/services/user/admin-user.service.ts:508`) refuses the operator's own account and the last
administrator, and has no rank check, so whoever holds `users.block` can deactivate somebody who
outranks them; reactivating asks for `users.edit`, a different permission.

**What already holds, and is not rebuilt** (each verified in the code, T81.1 re-verifies):

- Sign-in by a code sent to a phone, with the code's length (4 to 8), lifetime (60 to 900 s),
  attempt limit (3 to 10) and resend wait as settings (`src/services/settings/auth-settings.ts:129-134`),
  and three requests per identifier per ten minutes (`src/config/constants.ts:18`).
- Sessions as cookies or as tokens (`X-Session-Transport: token`), a refresh token that rotates,
  and an access token accepted as `Authorization: Bearer`. Lifetimes are `ACCESS_TOKEN_TTL` (15m)
  and `REFRESH_TOKEN_TTL` (30d), environment values (`src/config/env.schema.ts:71`); the refresh
  lifetime slides and there is no absolute cap.
- A deactivated account is refused **on every request**, not only at sign-in
  (`src/plugins/auth.plugin.ts:385`), and its refresh tokens are revoked.
- The wallet's contract for modules: charge, credit, hold, a capture of **less** than was held
  (`src/repositories/wallet/wallet.repository.ts:591`), release, `withCharge`, the charge guard, the
  hold sweep, the reconciliation.
- A currency is a three-letter code an operator adds, with 0 to 8 minor digits and no test of
  ISO membership (`src/services/currency/currency-admin.service.ts:42`); a person may hold wallets
  in several. A wallet in a zero-decimal currency is tested for credit, hold, settle and release
  (`test/endpoint/wallet/zero-decimal-currency.test.ts`). Amounts are 32-bit integers.
- A manual credit or debit by an operator, with a reason, audited, refused on the operator's own
  wallet (`POST /admin/wallets/:id/adjust`, `wallet_adjust:manage`).
- Dashboard widgets, navigation entries, capabilities, settings, features, notification events,
  queues, schedules and domain events as contributions of a module.
- A limit per route and per person: `config: { rateLimit: { max, timeWindow } }` on an
  authenticated route is keyed by the person (`src/plugins/rateLimit.plugin.ts:236`).
- `Idempotency-Key`, cursor pagination, error keys, versioned document acceptance, the client
  version gate, a module's sealed column, push to phones.

**To:**

- The kernel has a **real-time layer**: named kinds of stream a module declares, topics a person
  subscribes to and is authorised for, a bounded log in Redis that both processes write, a hub in
  each API process, Server-Sent Events and WebSocket as two transports of one contract, heartbeats,
  resumption from the last event a client saw, limits per person and per process, and a clean
  hand-over on deploy. Its first consumers are the reference module's streamed answer and the
  inbox.
- **Payments are a module of their own.** A module declares a kind of thing that can be paid for,
  and is told when it was. A redirect gateway, a card transfer with a receipt, and a confirmation
  that arrives through another party all settle through one door, which checks the amount.
- A **top-up product** is bought through a payment method as well as with a store's receipt, has a
  price in one currency and a credit in another, a title, and can be sold without being listed. A
  person lists what they bought.
- An account can **start from an outside identity** a module vouches for, gain a phone number
  later, and **absorb** the account that phone number already had.
- An outside service calls the API with **its own key**, scoped, rate-limited, audited.
- A module contributes a **notification channel provider**; a `chat` kind exists; a provider for
  bot APIs of the Telegram shape ships, with the webhook that receives; an operator **broadcasts**
  to an audience and reads the counts.
- A customer sets a password. A module records its own audit actions, declares its own report
  dataset, and takes a lock and a count from the kernel's public entry.

**Effort:** XL — 20 tasks: 5 S · 8 M · 7 L. About 10–13 weeks for one lane; the four groups below
are independent after T81.1 and can run as lanes.

**Depends on:** M80 merged (`walletApi`, top-up products, sign-in by code, token sessions, error
keys, the project guide and its reference module). Everything here is additive, so each task ships
in a minor release. **Blocks:** the second product's module, in the order of
[What a project needs first](#what-a-project-needs-first).

---

## Entry criteria

- [ ] Owner approval of this breakdown, of D81.1–D81.12, and an answer to the open questions
      Q81.1–Q81.9 (each has a recommendation the breakdown is written to).
- [ ] M80 merged to `main` (!321 and the two commits after it).
- [ ] T81.1's inventory re-run on that `main`.

## Exit criteria (the milestone DoD)

1. A fixture module's job, running in the worker, publishes an answer in pieces; a client connected
   to the API receives them in order over SSE, is disconnected in the middle, reconnects with
   `Last-Event-ID`, and has every piece exactly once. The same over WebSocket.
2. With `QUARKINO_MODULES=wallet,payments` and no `commerce`, a person buys a top-up product priced
   in one currency and credited in another: through a redirect gateway (a fixture provider), and by
   a transfer whose receipt an operator approves. Each credits once; a confirmation for another
   amount credits nothing.
3. A fixture module is paid for a record of its own through `paymentsApi`, composed without
   `commerce`.
4. An account is created from an outside identity with neither email nor phone, gains a phone, and
   absorbs the account that held the phone: one account, one balance, nothing orphaned, and the
   model registry refuses a model that did not say what a merge does to it.
5. A service client's key reaches a `service` route in its scope and nothing else; a revoked key is
   refused on its next request.
6. A module's channel provider delivers a notification; a broadcast to an audience ends with counts
   that equal its delivery rows.
7. Full gate green on every MR; `spec:diff` additive only.

---

## What the wider practice says

- **Server-Sent Events are the plain way to push from a server, and the specification already has
  resumption and keep-alive.** An event carries an `id`; on reconnecting the browser sends the last
  one it saw as `Last-Event-ID`; `retry:` sets the reconnection delay; a comment line "every 15
  seconds or so" keeps proxies from closing an idle connection; and a browser limits connections
  per server, which is an argument for **one connection carrying several subscriptions**
  ([WHATWG HTML, §9.2 Server-sent events](https://html.spec.whatwg.org/multipage/server-sent-events.html),
  read 2026-10-12). → T81.3: `id` on every event, a 15-second comment, several topics on one
  connection, `retry:` with jitter on shutdown.
- **The argument against SSE**, and what it costs here. `EventSource` cannot send a header, so a
  token client either reads the stream with `fetch` or presents a one-time ticket in the URL; over
  HTTP/1.1 six connections per origin is the browser's limit; and it is one-way. A WebSocket is
  two-way and has none of the three, and has its own costs: no automatic reconnection, no
  resumption in the protocol, and a handshake that also cannot carry an `Authorization` header from
  a browser ([RFC 6455](https://www.rfc-editor.org/rfc/rfc6455)). → D81.2: both, behind one hub;
  what a client sends still goes by ordinary HTTP routes.
- **Pub/sub delivers at most once; a log is what makes resumption possible.** Centrifugo, the
  closest open implementation of this layer, publishes through Redis pub/sub and keeps a bounded
  history per channel; a client holds an `offset` and an `epoch`, recovers what it missed on
  reconnecting, and is told `recovered: false` when the history no longer reaches back, at which
  point it reloads state from the application's own database. Its documentation is explicit that
  the history "is mainly a hot cache", that the application database stays the source of truth, and
  that new data should also be returned by the request that created it so that a failure of the
  real-time path costs latency and not correctness
  ([Centrifugo, _Design overview_](https://centrifugal.dev/docs/getting-started/design);
  [_History and recovery_](https://centrifugal.dev/docs/server/history_and_recovery), read
  2026-10-12). → D81.1: an offset and an epoch per topic, a bounded Redis Stream as the log, pub/sub
  only to wake subscribers, a `reset` event when the log cannot answer.
- **A generated answer that survives a disconnect is produced away from the connection.** The
  Vercel AI SDK's resumable streams register the stream in Redis by an id and let a later `GET`
  attach to it; the documentation notes the cases it does not cover (a stop from the client is not
  compatible with it out of the box)
  ([AI SDK, _Chatbot Resume Streams_](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-resume-streams);
  a vendor's critique of its limits: [Ably](https://ably.com/blog/ai-chat-stream-resumption);
  both from a search's summary on 2026-10-12, neither page opened: T81.1 opens them). → D81.3: the producer is a job in the
  worker, the topic outlives every connection, and a stop is a control message the producer reads
  (T81.6), designed in from the start.
- **Redis pub/sub loses what nobody was listening for; Redis Streams keep it.** "Redis' Pub/Sub
  exhibits at-most-once message delivery semantics … If the subscriber is unable to handle the
  message (for example, due to an error or a network disconnect) the message is forever lost", and
  the same page points at Streams for anything stronger
  ([Redis, _Pub/sub_](https://redis.io/docs/latest/develop/pubsub/), read 2026-10-12). A Stream is
  an append-only log with ids that only grow, a capped length (`XADD … MAXLEN ~`) and a range read
  from an id ([Redis, _Streams_](https://redis.io/docs/latest/develop/data-types/streams/); not
  re-read for this breakdown, T81.1 does).
- **Topics are authorised by the server, by name.** Mercure, a protocol built on SSE, authorises a
  subscription by topic matchers carried in a signed token, and replays from `Last-Event-ID` or a
  `last_event_id` query parameter ([Mercure specification](https://mercure.rocks/spec), read
  2026-10-12). → A kind declares who may subscribe; the check runs in this process against the
  session, so no second token format is introduced; the cursor travels in the header or the query.
- **A key for a machine has a recognisable prefix.** GitHub's token format puts a prefix before a
  random secret so that a leaked key is recognised by a scanner, and a checksum so that a fake is
  told from a real one without a database read
  ([GitHub, _Behind GitHub's new authentication token formats_](https://github.blog/engineering/platform-security/behind-githubs-new-authentication-token-formats/),
  read 2026-10-12). The page does not say how a token is stored. Storing only a SHA-256 of a
  256-bit random secret is this breakdown's choice, and it is what the core already does for a
  refresh token and a password-reset token: there is nothing to guess, so nothing a slow hash would
  slow. → T81.13.
- **A WebSocket's credentials stay out of the URL, and its `Origin` is checked.** "Avoid tokens in
  URL query strings because they can leak into access logs"; "Validate the `Origin` header on every
  handshake"
  ([OWASP, _WebSocket Security Cheat Sheet_](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html),
  read 2026-10-12). A browser cannot set a header on the handshake, so something has to travel in
  the URL: T81.5 makes it a ticket that is single-use and lives a minute, so what a log keeps is
  already spent, and checks `Origin` against the CORS allow-list. The ticket is this breakdown's
  design; the page does not prescribe it.
- **A redirect gateway's return is asked about, never believed**, and the amount it reports is
  compared with the amount that was asked for. The port already says the first
  (`src/services/payments/providers/types.ts`, `PaymentReturnInput`); T81.8 adds the second for
  every path, because a confirmation relayed by another party (a messenger's invoice) carries an
  amount that party set.
- **Acting for a user from another service** has a standard, token exchange
  ([RFC 8693](https://www.rfc-editor.org/rfc/rfc8693)), and it is the most dangerous capability
  on this list: a key that can become any person. → D81.8 rejects it for now; IDEA-81.3 keeps it.

## What the Quark precedent actually shows

Not studied again for this breakdown; `memory/quark-reference-study.md` is the record. Two things
it left in this repository's own comments bear on M81. Its payment `Gateway` contract and its
polymorphic `related_models` are what `PaymentProvider` and `relatedType`/`relatedId` were modelled
on (`src/services/payments/providers/types.ts`), and there too the gateways were not the shop's: a
project with no basket took payments. And its whole AI module was one table whose column was named
for one vendor's concept (`src/services/automation/providers/types.ts`), which is why nothing in
M81 puts a model vendor, or a messenger, into a kernel table. Whether Quark had a real-time layer
was **not checked**.

---

## Decisions (approved by the owner, 2026-10-12)

- **D81.1 — Real-time is a kernel service with one log and one hub.** The log is a Redis Stream per
  topic, capped by length and by time, with a numeric offset this layer assigns and an epoch that
  changes when the log is lost. Publishing appends and wakes; a hub in each API process holds
  **two** Redis connections whatever the number of clients (one for commands, one subscribed).
  _Rejected:_ pub/sub alone (what the inbox stream does today: nothing to resume from); PostgreSQL
  `LISTEN/NOTIFY` (an 8 kB payload and a database connection per listener); a separate broker
  (Centrifugo, Mercure: a third process in every white-label instance, with its own configuration
  and its own token format); BullMQ's queue events (a job's progress, not a stream of data).
- **D81.2 — Two transports, one contract; a client speaks to the server by HTTP.** SSE first
  (T81.3), WebSocket second (T81.5), both adapters of the same hub, the same topics, the same
  authorisation and the same cursor. In this milestone a WebSocket carries subscriptions and
  events, not application messages: a message a person sends is a `POST` with a schema, an
  idempotency key and a rate limit, as every other write is. Inbound frames for a kind are
  IDEA-81.5, deferred: sending by HTTP covers a conversation, and what is left for a frame
  (typing, presence) has no consumer. The stream-kind contract keeps the door open (T81.1's ADR
  states that a kind may later declare what it accepts, as an addition).
- **D81.3 — What takes long is produced in the worker.** A route that starts a long answer writes
  its record, enqueues a job, and answers with the topic (or, where the client asks for it, with
  the stream itself). The job publishes. So an answer survives the client's disconnection and the
  API's deploy, and the money held for it is captured or released by the job, not by a request
  that may be gone.
- **D81.4 — Payments become their own module, `payments`, which `commerce` brings.** The same move
  as D80.2, for the same reason: a project that is not a shop must be able to take a payment.
  `payments` declares `dependsOn: ["wallet"]`, because it answers the wallet's `wallet.topUp.payment`
  and settles its deposits, exactly as `commerce` does today. _Rejected:_ the product enabling
  `commerce` with its features off (it also brings `content`, 36 route groups, and still cannot buy
  a product with a gateway); an optional dependency between modules, so that `payments` needs no
  wallet (a composition feature nobody else needs yet: IDEA-81.6, Q81.3).
- **D81.5 — What a payment is for is a registry.** A module contributes a **payable kind**: how to
  read what is owed from its record, who may pay, and what to do when the money arrived or did not.
  The `if` over two strings becomes a lookup, and `order` and `wallet_deposit` are its first two
  entries.
- **D81.6 — One settle, and it compares the amount.** Every confirmation (a webhook, a return, an
  operator's approval, a module relaying another party's notice) goes through one function that
  refuses an amount or a currency that is not the transaction's.
- **D81.7 — A top-up product has a price and a credit, each in its own currency, and one or more
  ways of being sold.** A store receipt stays one way; a payment method is the other.
- **D81.8 — A messenger bot runs inside the instance, not as an outside client that acts for
  people.** It receives the messenger's updates on a verified webhook, and calls the kernel's and
  the wallet's public functions as any module does. _Rejected:_ a bot process with a key that
  exchanges a messenger id for a person's session (Q81.1, IDEA-81.3).
- **D81.9 — Outside identities are a table with a provider column, and a provider is a
  contribution.** Google's identity becomes one of them in the same milestone (T81.22): two tables
  and two code paths for one idea would be a debt this milestone made and left.
- **D81.10 — Two accounts of one person become one by absorption, never by sharing.** One account
  survives, the other's rows move to it by steps each owner declares, and a model that says nothing
  about a merge does not compose (Q81.2).
- **D81.11 — A service client is a principal of its own kind.** It is never a user with a flag, it
  never reaches `/me` or `/admin`, and its scopes are capabilities modules declare for it.
- **D81.12 — The conversation, the model catalogue and the model vendor are the product's module.**
  The kernel's generation port is built so that no caller can put words in front of a model
  (`src/services/automation/providers/types.ts`, `TranslateBatchInput.guidance`); a chat is the
  opposite by nature. The module declares its own provider slot and meters itself by the standing
  policy (`memory/metered-provider-policy.md`). A conversational port in the kernel is IDEA-81.4
  (Q81.8).

- **D81.13 — Talking to a messenger's bot API is a module of its own, `chat-bots`, not a part of
  the kernel** (the owner's decision, 2026-10-12). One module serves the messengers whose bot APIs
  share a shape (Telegram's, and Bale's, which follows it), each as a dialect. An instance that has
  no bot does not compose it and carries none of it. What grows later (a mini app inside the
  messenger, the messenger's in-chat invoice) is added to that module and not to the kernel. The
  kernel's part is what any such module needs and cannot do alone: a channel provider and a chat
  kind as contributions (T81.15), an outside identity (T81.11), a payment for any record (T81.8).
  A project's own module is then only what its bot says: it depends on `chat-bots` and contributes
  an update handler. _Rejected:_ the provider and the webhook in the kernel (what this breakdown
  first proposed, as an SMS gateway is): every instance would carry a webhook route, a queue and a
  worker for a messenger it never talks to.

## Out of scope, and why

- **The assistant itself**: conversations, the memory window, titles, the model catalogue and its
  sync, pricing per model, the call to a model vendor. A project's module (D81.12).
- **The bot's menus and flows**: a project's module, on the `chat-bots` module (T81.16). The
  messenger's in-chat invoice as a payment provider is part of `chat-bots` (T81.16), not the
  kernel's and not a project's.
- **A mini app inside a messenger.** Named by the owner as what `chat-bots` grows into; not
  specified here.
- **A front end.** The admin panel and the product's web pages are built elsewhere.
- **64-bit amounts** (IDEA-81.1, deferred): T81.10 makes the 32-bit limit a refusal with a key.
- **Voice and images in a conversation.** Planned by the product, not specified.

---

## The real-time layer, as designed

This section is the design T81.2–T81.6 implement. It is here once so the tasks can be short.

### Words

- A **kind** is what a module declares: `assistant.reply`, `kernel.inbox`. It fixes who may
  subscribe, which events exist and their shapes, how much is kept, and what happens to a slow
  reader.
- A **topic** is one stream of a kind: `<kind>:<id>`, as `assistant.reply:cm4x…`. The id is the
  module's (`[A-Za-z0-9_-]{1,64}`); for a kind whose audience is `owner` it is a user id.
- An **event** has a name the kind declared, data matching that name's schema, and an **offset**:
  1, 2, 3… within the topic.
- An **epoch** is a random string made when a topic's log is first written. A cursor is
  `<epoch>:<offset>`. When the log was lost (expired, or Redis emptied) the epoch differs, and the
  reader is told `rt.reset`: reload from the HTTP API, then go on from the stream's present.

### What a module writes

```ts
// src/services/realtime/define.ts, re-exported from src/modules/kernel/public/realtime.ts
export interface StreamSubject {
  readonly userId: string | null; // null: nobody is signed in
  readonly sessionId: string | null;
  readonly isOperator: boolean;
  can(capability: string): boolean;
}

export type StreamAudience =
  /** The topic's id is a user id, and only that person reads it. */
  | { readonly type: "owner" }
  /** The module answers, per topic. Asked at subscribe and again every `recheckSeconds`. */
  | {
      readonly type: "authorize";
      authorize(subject: StreamSubject, topicId: string): Promise<boolean>;
    }
  /** Operators holding a capability. */
  | { readonly type: "capability"; readonly capability: string }
  /** Anybody, signed in or not. */
  | { readonly type: "public" };

export interface StreamKind extends PointLifecycle {
  /** `<unit>.<subject>`: the unit owns it. */
  readonly key: string;
  readonly since: string;
  readonly description: string;
  readonly audience: StreamAudience;
  /** Every event name the kind may carry, with the JSON schema of its data (closed, bounded). */
  readonly events: Readonly<Record<string, SchemaNode>>;
  /** Names after which a topic is closed: a later publish is refused, readers are told and let go. */
  readonly terminal: readonly string[];
  /** How much of a topic is kept for a reader who comes back. Both are ceilings. */
  readonly retention: { readonly maxEvents: number; readonly ttlSeconds: number };
  /**
   * A reader that cannot keep up: `disconnect` (it resumes from its cursor; nothing is lost while
   * the log reaches back) or `drop_oldest` (for a kind where only the latest matters).
   */
  readonly slowConsumer: "disconnect" | "drop_oldest";
  /** One event name whose queued neighbours may be joined into one: text arriving in pieces. */
  readonly coalesce?: { readonly event: string; merge(earlier: unknown, later: unknown): unknown };
  /** The feature that switches the kind off. */
  readonly feature?: string;
}

export function defineStreamKind(kind: StreamKind): StreamKind;
// in a module's definition: contributes: { streamKinds: [assistantReply] }
```

```ts
// src/modules/kernel/public/realtime.ts
export interface PublishedEvent {
  readonly offset: number;
  readonly epoch: string;
}

export interface RealtimeApi {
  /** Append one event. Refused for an undeclared kind or name, data off its schema, a closed topic. */
  publish(topic: string, event: { name: string; data: unknown }): Promise<PublishedEvent>;
  /** A writer that joins pieces arriving faster than `flushMs` into one event (default 40 ms). */
  writer(topic: string, options?: { flushMs?: number; maxBytes?: number }): StreamWriter;
  /** Read from a cursor, without a connection: the catch-up read, and what a test asserts on. */
  read(
    topic: string,
    options: { after?: string | null; limit?: number },
  ): Promise<{ events: StreamEvent[]; cursor: string; reset: boolean; closed: boolean }>;
  /** Ask the producer of a topic to stop. Best effort: the producer decides. */
  requestStop(topic: string, reason?: string): Promise<void>;
  /** A topic name from a kind and an id; refuses an id outside the pattern. */
  topic(kind: StreamKind, id: string): string;
}

export interface StreamWriter {
  /** Queue a piece; resolves when it is in the log. Rejects once the topic is closed. */
  write(name: string, data: unknown): Promise<void>;
  /** Flush, then publish the terminal event. */
  end(name: string, data: unknown): Promise<void>;
  /** Aborted when a reader asked for a stop, or the kind's feature went off. */
  readonly stopRequested: AbortSignal;
}
```

### The log, in Redis

Per topic: a Stream `rt:log:<topic>` and a hash `rt:meta:<topic>` (`epoch`, `seq`, `closed`). One
Lua script per publish, so the append and the wake are one step: read or create the epoch,
`HINCRBY seq`, `XADD rt:log:<topic> MAXLEN ~ <maxEvents> <seq>-0 n <name> d <json>`, `EXPIRE` both
keys to `ttlSeconds`, `PUBLISH rt:wake:<topic> <seq>`. The offset is this layer's own counter and
not Redis's time-based id, so a reader can tell "the next one" from "a gap".

A hub subscribes to `rt:wake:<topic>` on its **one** subscriber connection when the first local
reader of a topic arrives, and unsubscribes when the last leaves. On a wake it reads
`XRANGE rt:log:<topic> (<last>-0 +` and hands the events to the topic's readers. Because the wake
carries no data, a lost wake is repaired by the next one, and by a sweep every 5 seconds over
topics with local readers. Redis keys carry no per-instance prefix anywhere in this code base
(isolation is by `REDIS_URL`); this layer follows that.

### On the wire

`GET /realtime/sse?topics=<t1>,<t2>` answers `200 text/event-stream`:

```
retry: 3000

event: rt.subscribed
data: {"topics":[{"topic":"assistant.reply:cm4x","cursor":"e9f1:0","closed":false}]}

id: eyJhc3Npc3RhbnQucmVwbHk6Y200eCI6ImU5ZjE6MSJ9
event: delta
data: {"topic":"assistant.reply:cm4x","offset":1,"data":{"text":"Hel"}}

: hb

id: eyJhc3Npc3RhbnQucmVwbHk6Y200eCI6ImU5ZjE6MiJ9
event: done
data: {"topic":"assistant.reply:cm4x","offset":2,"data":{"usage":{"units":412}}}
```

- The `id` is the **connection's** cursor: every subscribed topic's `<epoch>:<offset>`, as
  base64url JSON. A browser sends the last one back as `Last-Event-ID` by itself; a client that
  cannot set the header sends `?cursor=`. One id therefore resumes several topics.
- `: hb` every `realtime_heartbeat_seconds` (15).
- Events the layer itself sends are named `rt.*`: `rt.subscribed`, `rt.denied` (a topic the
  subject may not read, or that does not exist: the same answer for both), `rt.reset` (the cursor's
  epoch is gone), `rt.closed` (the topic ended), `rt.lagging` (the reader fell behind and is being
  disconnected), `rt.reauth` (the session's access token has run out: reconnect with a fresh one),
  `rt.shutdown` (this process is stopping: reconnect).
- Headers: `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`, `Connection:
keep-alive`, and the CORS and `Vary` headers the `onSend` hooks would have added (the response is
  written to the raw socket, so they are set by hand, from the same functions).

A WebSocket (`GET /realtime/ws`) carries the same things as JSON frames: the client sends
`{"op":"subscribe","topics":[…],"cursor":"…"}`, `{"op":"unsubscribe","topics":[…]}` and
`{"op":"ping"}`; the server sends `{"type":"event","name":"delta","topic":…,"offset":…,"data":…,
"cursor":…}` and `{"type":"rt.subscribed",…}` and so on. Subscriptions can change during the
connection, which SSE cannot do.

### Who may connect, and for how long

- SSE with a cookie session: the browser sends it (`EventSource(url, { withCredentials: true })`).
  SSE or WebSocket with a token session: `Authorization: Bearer` where the client can set it
  (`fetch`), otherwise a **ticket**: `POST /realtime/tickets` (authenticated) answers
  `{ ticket, expiresInSeconds: 60 }`; the ticket is single-use, names the person and the session,
  and is presented as `?ticket=`. An access token is never put in a URL.
- A connection lives no longer than its session's access token (15 minutes by default), and no
  longer than `realtime_max_connection_minutes`. When it ends for that reason the client is told
  `rt.reauth`, refreshes, and reconnects with its cursor. So a session that was revoked, or an
  account that was deactivated, stops receiving within one access-token lifetime, and sooner: every
  `realtime_recheck_seconds` (60) the hub re-reads the account's status and re-asks an `authorize`
  audience.
- Limits, all settings in the group `realtime`: connections per person (`…_per_user`, 5),
  connections per process (`…_per_process`, 2000), topics per connection (16), and the route's own
  rate limit on opening (30 a minute per person). Over a limit is 429
  `realtime.too_many_connections` before any stream starts. The per-person count is kept in Redis
  (a sorted set of connection ids scored by a heartbeat), so it holds across API processes.
- A reader that does not drain: each connection has a queue bounded in events and in bytes. When
  the socket's buffer is full the hub stops writing and queues; the kind's `coalesce` joins queued
  pieces; when the queue is full the kind's `slowConsumer` decides.

### On deploy

The API on `SIGTERM`: stop accepting, send every connection `rt.shutdown` and a `retry:` between 1
and 5 seconds (spread, so reconnections do not arrive at once), end the responses, then close the
app; all within `SHUTDOWN_GRACE_SECONDS` (10), after which the process exits whatever remains.
Clients reconnect to a process that is up and resume from their cursor; nothing was in the stopped
process but connections. The worker on `SIGTERM` lets a running job finish, as it does today; a
producer that is killed leaves a topic that never ends, and the job's own retry or the wallet's
hold sweep is what resolves the record (T81.6 says what a module owes there).

A reverse proxy must not buffer the route and must allow a long response: T81.4 documents the two
settings for the proxy this project deploys behind, and `quarkino doctor` checks that an SSE
response's first bytes arrive.

### How it is tested without a browser

`test/helpers/realtime.ts`: `openSse(app, { topics, headers, cursor })` listens on an ephemeral
port, reads the response with `fetch`, parses it, and returns `{ next(timeoutMs), close(), events
}`; `openWs(app, …)` the same with a WebSocket client. Real Redis, as every test here. The cases
that matter: resume with no gap and no repeat; two apps on one Redis (publish through one, read
from the other); a reader that never reads; the log deleted under a reader; the limits; shutdown.

## What a project needs first

For a product whose first screens are a conversation and a purchase: **T81.2, T81.3, T81.6** (a
streamed answer); **T81.7, T81.8, T81.9, T81.10** (a package bought with a gateway or a receipt);
**T81.11** (an account from a messenger); **T81.15, T81.16** (the bot, as the `chat-bots`
module); **T81.18, T81.19** (a lock,
an audit action). Then T81.12 (two accounts become one), T81.13 (partners), T81.17 (broadcast),
T81.5 (WebSocket), T81.14 (a password), T81.4 and T81.20 whenever a lane is free.

---

## Task dependency order

```
T81.1   inventory + ADR D-008
-- real time ------------------------------------------------------------------
T81.2   the log: stream kinds, topics, publish, read       (after T81.1)
T81.3   the hub and the SSE transport                      (after T81.2)
T81.4   limits, shutdown, and what an operator sees        (after T81.3)
T81.5   WebSocket, tickets, the inbox on the layer         (after T81.3)
T81.6   a streamed answer from the worker; the guide       (after T81.3)
-- payments -------------------------------------------------------------------
T81.7   payments become their own module                   (after T81.1)
T81.8   payable kinds: a payment for any module's record   (after T81.7)
T81.9   a top-up product bought through a payment method   (after T81.8)
T81.10  what a person bought; amounts that refuse first    (after T81.9)
-- identity and clients -------------------------------------------------------
T81.11  outside identities; an account that starts from one (after T81.1)
T81.12  one account from two                               (after T81.11)
T81.13  service clients                                    (after T81.1)
T81.14  a customer's own password                          (after T81.1)
T81.21  how long a session lasts, as the instance's settings (after T81.1)
T81.22  Google's identity as one of the outside identities  (after T81.12)
-- reaching people ------------------------------------------------------------
T81.15  channel providers as a contribution; a chat kind   (after T81.11)
T81.16  the `chat-bots` module: send, receive, be paid     (after T81.15, T81.11, T81.8)
T81.17  broadcasts                                         (after T81.15)
-- what a module meets --------------------------------------------------------
T81.18  a count and a lock a module can call               (after T81.1)
T81.19  five closed lists, opened                          (after T81.1)
T81.20  deactivating somebody who outranks you             (after T81.1)
```

**Effort roll-up:** T81.1 S · T81.2 M · T81.3 L · T81.4 M · T81.5 M · T81.6 M · T81.7 L ·
T81.8 L · T81.9 M · T81.10 S · T81.11 L · T81.12 L · T81.13 L · T81.14 S · T81.15 M · T81.16 L ·
T81.17 M · T81.18 S · T81.19 M · T81.20 S · T81.21 S · T81.22 M.

---

### T81.1 — Inventory, and ADR D-008 `effort:S` · deps: M80

**Goal / why:** Re-measure the recap's findings on the day work starts, and write the twelve
decisions down once, with their evidence, where the next reader looks for decisions.

**Personas:** 📊 Product · 🔒 Security · 👨‍💻 DX

**Current state:** The findings were read from `baecf79d`, a branch that is not `main`. Four things
this breakdown asserts were **not** verified by running anything: that Fastify 5 lets a handler
write an open-ended response to the raw socket after `reply.hijack()` with the global hooks listed
in `src/app.ts` (none of them rewrites a body); that `app.close()` waits for an open response and a
`preClose` hook runs before it does; that a free-amount deposit under `payments_default_provider =
offline` leaves a transaction nothing credits; and that a ledger amount above 2^31−1 fails at the
database and not with a typed error.

**Target state:** `docs/decisions/D-008-real-time-and-services-for-a-second-product.md` records
D81.1–D81.12, each with the file and line that shows its finding on the current `main`, the four
unverified points each answered by a test, and the sources of "What the wider practice says"
re-read, with any that no longer says what is quoted corrected.

**Affected files (likely):** `docs/decisions/D-008-real-time-and-services-for-a-second-product.md`
(new), `docs/decisions/README.md`, `test/integration/raw-stream-response.test.ts` (new),
`test/integration/offline-deposit-is-not-credited.test.ts` (new),
`test/endpoint/wallet/amount-ceiling.test.ts` (new).

**Sub-tasks:**

- [ ] Re-run each finding of the recap; record file, line and commit.
- [ ] List every importer of `src/services/payments/**` and
      `src/repositories/commerce/payment-*.ts`, grouped by the module that owns it (T81.7's map).
- [ ] List every reader of `ChannelType` and of `CHANNEL_KINDS` (T81.15's map).
- [ ] Write the three tests; record what they show.
- [ ] Re-read the cited sources; write the ADR.

**Acceptance Criteria (AC):**

1. Given the ADR, then each of the recap's nine findings names a file and a line on the current
   `main`, or says the finding no longer holds and which task that removes or shrinks.
2. Given a route that hijacks its reply and writes three chunks one second apart, when a client
   reads it, then the test records whether each chunk arrives before the next is written, and
   whether `app.close()` returns while the response is open.
3. Given `payments_default_provider = offline` and a free-amount deposit an operator then confirms,
   then the test records whether the wallet was credited. The ADR states which, and T81.8's scope
   is corrected to match.
4. Given an admin credit that would take a balance past 2,147,483,647, then the test records the
   status and the error key answered today.
5. Given the two import lists, then every importer is assigned to an owner, and each importer in
   the kernel is named as a problem for the task that moves the thing it imports.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests or by the ADR's cited evidence.
- [ ] The ADR is linked from `docs/decisions/README.md` and from this breakdown.
- [ ] No feature code changed; typecheck, lint and the unit suite green.
- [ ] No AI trace; style matches the neighbouring ADRs.

**Test notes:** The three tests are characterisation tests: they assert what happens today and are
rewritten by the task that changes it (T81.3, T81.8, T81.10).

**Risks / edge cases:** A finding that no longer holds changes a later task's size. Say so in the
ADR and on that task's issue the same day.

---

### T81.2 — The real-time log: stream kinds, topics, publish and read `effort:M` · deps: T81.1

**Goal / why:** Both processes must be able to say "this happened on this stream", and a reader
who was away must be able to ask what it missed. That is a log, and it comes before any transport.

**Personas:** 🗄️ Data · 🔒 Security · ⚙️ DevOps · 👨‍💻 DX · 🧪 QA

**Current state:** `publishUserNotification` (`src/services/notifications/inbox-stream.ts:41`)
publishes to a pub/sub channel and keeps nothing. `createRedisConnection`
(`src/lib/queue/connection.ts:13`) makes a new connection per call. No Stream, no Lua script and no
contribution for a kind of stream exists.

**Target state:** As in [the design](#the-real-time-layer-as-designed), the parts "Words", "What a
module writes" and "The log, in Redis":

- `defineStreamKind` and the `streamKinds` contribution, held to its rules at load: a key
  `<unit>.<subject>` owned by its unit, at least one event, every event schema a closed object,
  `terminal` naming declared events, `retention.maxEvents` 1 to 10,000 and `ttlSeconds` 10 to
  86,400, a `coalesce.event` that is declared. Two units declaring one key do not compose.
- `realtimeApi.publish`, `read`, `topic` and `requestStop`, exported from
  `src/modules/kernel/public/realtime.ts`, usable from the API and from the worker.
- The publish script (epoch, offset, capped append, expiry, wake) loaded once per process with
  `defineCommand`. Event data is validated against the kind's schema **before** the script runs and
  is refused above 16 kB (`realtime.event_too_large`).
- A publish while the feature `realtime` is off, or while Redis cannot be reached, never throws
  into its caller unless the caller asks (`{ strict: true }`): what a module was doing does not
  fail because nobody could be told. It answers `{ offset: 0, epoch: "" }` and counts the loss.
- Error keys: `realtime.unknown_kind`, `realtime.unknown_event`, `realtime.invalid_event`,
  `realtime.invalid_topic`, `realtime.topic_closed`, `realtime.event_too_large`.

**Affected files (likely):** `src/services/realtime/{define,log,api,keys}.ts` (new),
`src/services/realtime/publish.lua` (new), `src/modules/kernel/public/realtime.ts` (new),
`src/modules/{contributions,composition}.ts`, `src/services/features/` (the `realtime` feature),
`src/i18n/` (the keys), `docs/extension-points.md`, `docs/extension-points.json`,
`test/contract/stream-kinds.test.ts` (new), `test/integration/realtime-log.test.ts` (new).

**Sub-tasks:**

- [ ] The kind's definition, its checks, the contribution and its contract test.
- [ ] The Redis layout and the publish script; `read` over `XRANGE`.
- [ ] `requestStop` (a key `rt:stop:<topic>` with the topic's expiry, and a wake).
- [ ] The feature, the error keys in two languages, the extension-point entries.

**Acceptance Criteria (AC):**

1. Given three publishes to a new topic, then `read` answers offsets 1, 2, 3 in order, one epoch,
   and `cursor` `<epoch>:3`.
2. Given `read` with `after: "<epoch>:1"`, then it answers offsets 2 and 3 only.
3. Given a cursor whose epoch is not the topic's (the keys were deleted and a publish made new
   ones), then `read` answers `reset: true` and the events from the new log's start.
4. Given a kind with `maxEvents: 5` and twenty publishes, then the log holds no more than a small
   multiple of 5 (the cap is approximate by design) and `read` from offset 0 answers `reset: true`
   with what is left, never a silent gap.
5. Given a terminal event, then the topic is closed: a later publish is refused with
   `realtime.topic_closed`, and `read` answers `closed: true`.
6. Given data that does not match the event's schema, a name the kind did not declare, or a kind
   nobody declared, then nothing is appended and the caller gets the matching key.
7. Given fifty concurrent publishes to one topic from two processes, then the offsets are 1 to 50
   with none repeated and none missing.
8. Given Redis unreachable, then `publish` resolves with offset 0 and a counter is incremented;
   with `{ strict: true }` it rejects with `realtime.unavailable`.
9. Given a topic of a kind whose `ttlSeconds` is 10, then eleven seconds after its last publish
   neither of its keys exists.
10. 🔒 Given an event schema that declares a property named in `NEVER_IN_A_PAYLOAD`
    (`src/services/events/define.ts`) on a kind whose audience is `public`, then the definition is
    refused at load.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests on a real Redis.
- [ ] `streamKinds` is in the extension-point catalogue as `experimental`, with `since`.
- [ ] 🔒 Nothing is published that the kind's schema does not allow; the test that proves it is
      sabotage-verified (remove the validation, watch AC6 fail, restore with `git checkout --`).
- [ ] Full gate green; no AI trace.

**Test notes:** Integration tests on Redis. AC7 uses two connections in one process: the script's
atomicity is what is under test, not the process boundary.

**Risks / edge cases:** `MAXLEN ~` trims in whole nodes, so "five" may be a hundred: AC4 is written
to that. Redis Cluster would need both keys of a topic in one slot (a hash tag); the project
deploys a single Redis, and the key builder is one function so that the tag is one edit.

---

### T81.3 — The hub and the SSE transport `effort:L` · deps: T81.2

**Goal / why:** A person's client holds one connection and receives what is published to the
topics it may read, in order, with nothing lost across a reconnection.

**Personas:** 🌐 API · 🔒 Security · ⚙️ DevOps · 🧪 QA · 👨‍💻 DX

**Current state:** No route answers `text/event-stream`. The global hooks (`src/app.ts`) set
headers and never rewrite a body: the two `onSend` hooks are locale and storefront `Vary`
(`src/plugins/locale.plugin.ts:18`, `src/plugins/storefront.plugin.ts:70`). CORS origins come from
the environment (`src/plugins/cors.plugin.ts:18`). No server timeout is configured
(`src/server.ts:14`).

**Target state:** As in the design, "On the wire" and "Who may connect, and for how long":

- A **hub** per app (`src/services/realtime/hub.ts`): the registry of local connections, one
  subscriber connection, the wake handler, the 5-second sweep, the per-connection queue with
  backpressure, coalescing and the slow-consumer rule. A transport is an adapter with `send(frame)`,
  `close(reason)` and a `writable` signal.
- `GET /realtime/sse`: query `topics` (1 to 16, comma-separated), `cursor` (optional). It
  authenticates with `fastify.authenticateOptional`; a topic of a kind that is not `public` needs a
  subject. Each topic is authorised by its kind; a refusal and an unknown topic are both
  `rt.denied` for that topic, and the others are served. With no topic left the answer is 403
  `realtime.no_topic_allowed` and no stream starts.
- Resumption from `Last-Event-ID` or `cursor`: per topic, events after the cursor are sent first,
  then live ones, with no gap and no repeat between the two (the hub subscribes before it reads the
  backlog and drops what the backlog already covered). A cursor of another epoch gets `rt.reset`.
- Heartbeat, `retry`, the `rt.*` events, the headers, the end at the session's expiry
  (`rt.reauth`), and the recheck of the account and of an `authorize` audience.
- `GET /realtime/topics/:topic/events?after=&limit=`: the same authorisation, the log by HTTP, for
  a client that polls and for the cases a stream cannot serve.
- `streamTopic(request, reply, topic, { cursor? })`, exported for a module's route that answers
  with the stream of a topic it has just made, where the client sent `Accept: text/event-stream`.
- The routes are in the OpenAPI document: `text/event-stream` as the 200 content, the `rt.*` events
  described, and a generated page `docs/realtime-kinds.md` listing every composed kind, its
  audience and its events (`npm run gen:realtime`, checked by the gate).
- Error keys: `realtime.no_topic_allowed`, `realtime.too_many_topics`, `realtime.invalid_cursor`,
  `realtime.unavailable` (503 when the hub has no Redis).

**Affected files (likely):** `src/services/realtime/{hub,connection,sse,cursor}.ts` (new),
`src/routes/realtime/realtime.routes.ts` (new), `src/models/realtime/realtime.schemas.ts` (new),
`src/modules/kernel/module.ts`, `src/config/rate-limit-tiers.ts`, `test/helpers/realtime.ts` (new),
`test/endpoint/realtime/*.test.ts` (new), `docs/realtime.md` (new),
`docs/api-contract-standards.md` (a section 10), `scripts/gen/realtime-kinds.ts` (new).

**Sub-tasks:**

- [ ] The hub: registry, subscriber connection, wake and sweep, queue, backpressure, coalescing.
- [ ] The SSE adapter: headers by hand, framing, heartbeat, the cursor as the `id`.
- [ ] Authorisation per topic; the session-bound lifetime; the recheck.
- [ ] Backlog-then-live with no gap and no repeat.
- [ ] The catch-up route; `streamTopic`.
- [ ] The test helper; the endpoint tests; the scenario documents.
- [ ] The OpenAPI entries; the generated kinds page; `docs/realtime.md`.

**Acceptance Criteria (AC):**

1. Given a subscriber to a topic and three publishes made through a second app on the same Redis,
   then it receives the three events in order, each with the topic, its offset and an `id`.
2. Given a subscriber that received offset 2 and was disconnected, and two publishes made while it
   was away, when it reconnects with the `Last-Event-ID` it last saw, then it receives offsets 3
   and 4 once each, then live events.
3. Given a publish that lands between the backlog read and the subscription taking effect, then it
   is delivered exactly once (the test holds the backlog read open and publishes into the window).
4. Given two topics on one connection, when the client reconnects with the last `id`, then each
   topic resumes from its own offset.
5. Given a cursor whose epoch is gone, then the first event for that topic is `rt.reset`.
6. Given a topic the subject may not read, and one it may, then the answer is a stream with
   `rt.denied` for the first and events for the second; a topic that does not exist is answered
   exactly as one that is refused (the two responses are compared byte for byte but for the name).
7. Given a kind with audience `owner`, then another signed-in person asking for its topic gets
   `rt.denied`, and nobody signed in gets 401.
8. Given no data for 15 seconds, then a comment line arrives; given a terminal event, then
   `rt.closed` follows and the topic is dropped from the connection; given every topic closed, the
   response ends.
9. Given a reader that stops reading and a kind with `slowConsumer: "disconnect"`, when its queue
   fills, then it is sent `rt.lagging` and closed, and the process's memory for that connection is
   bounded by the queue's byte limit (asserted on the hub's own counter).
10. Given a kind with `coalesce` and a reader that reads late, then queued pieces arrive joined,
    and the text they add up to equals the text published.
11. Given an access token that expires in two seconds, then the connection is sent `rt.reauth` and
    closed at that time; given an account deactivated during a connection, then it is closed
    within `realtime_recheck_seconds`.
12. Given an allowed cross-origin page, then the response carries the CORS headers a JSON route of
    the same app answers with; given an origin that is not allowed, then it carries none.
13. Given `Accept: text/event-stream` on a module route that calls `streamTopic`, then the answer
    is the stream; given another `Accept`, the route's JSON.
14. Given the feature `realtime` off, then the routes answer 404.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests that read a real response from a listening app; scenario documents
      written for the two routes.
- [ ] 🔒 The equality-of-refusals test (AC6) is sabotage-verified: make an unknown topic answer
      differently, watch it fail.
- [ ] A hub holds two Redis connections with one client and with five hundred (asserted).
- [ ] `spec:diff` additive; `docs/realtime.md` written for a client author.
- [ ] Full gate green; no AI trace.

**Test notes:** `openSse` listens on port 0 and reads with `fetch`; `app.inject` buffers a response
and cannot be used. Every test closes its connections in `afterEach`, or the suite hangs on
`app.close()`: the helper tracks them.

**Risks / edge cases:** The response is written to the raw socket, so everything a hook would have
added is added by hand: AC12 is the test of that, and a new global `onSend` hook added later would
not reach this route (say so in `docs/realtime.md` and in the hook-ordering section of the lane
contract). A response behind HTTP/1.1 counts against the browser's six connections: the reason one
connection carries several topics.

---

### T81.4 — Limits, shutdown, and what an operator sees `effort:M` · deps: T81.3

**Goal / why:** A long-lived connection is a resource a person can hold for free. It needs a
ceiling, a kill switch, a number an operator can read, and a deploy that does not hang on it.

**Personas:** ⚙️ DevOps · 🔒 Security · 🎨 Admin experience · 🧪 QA

**Current state:** `SIGTERM` runs `await app.close()` with no time limit (`src/server.ts:23`). The
existing WebSocket has no limit of any kind. Nothing reports open connections.

**Target state:**

- Settings (group `realtime`, reference data): `realtime_max_connections_per_user` (5),
  `realtime_max_connections_per_process` (2000), `realtime_max_topics_per_connection` (16),
  `realtime_heartbeat_seconds` (15), `realtime_recheck_seconds` (60),
  `realtime_max_connection_minutes` (60). Over a ceiling: 429 `realtime.too_many_connections`,
  with `Retry-After`.
- The per-person count across processes: a sorted set `rt:conns:<userId>` of connection ids scored
  by their last heartbeat; an id not refreshed for three heartbeats no longer counts, so a process
  that died does not leave a person locked out.
- Opening a connection has its own rate limit (30 a minute per person, 10 per address for nobody
  signed in), declared on the route.
- Shutdown as designed: a `preClose` step tells every connection `rt.shutdown` with a `retry`
  spread over 1 to 5 seconds and ends it; `server.ts` and `worker.ts` gain
  `SHUTDOWN_GRACE_SECONDS` (10), after which the process exits.
- `GET /admin/realtime` (a new capability `realtime:view`, granted to `developer` and
  `super_admin`): per process, connections by transport and by kind, the queue high-water mark,
  events published and dropped in the last hour, and the settings in effect. A dashboard widget
  `kernel.realtime` (category `system`) shows the total.
- `quarkino doctor` opens an SSE connection to the instance's own public URL and reports whether
  the first event arrived within two seconds (a buffering proxy fails this).
- `docs/realtime.md` gains "Running it": the proxy settings (no response buffering for
  `/realtime/`, a read timeout longer than the heartbeat), HTTP/2 at the edge, what the numbers
  mean.

**Affected files (likely):** `src/services/realtime/{limits,shutdown,stats}.ts` (new),
`src/server.ts`, `src/worker.ts`, `src/config/env.schema.ts`, `src/routes/admin/realtime.routes.ts`
(new), `src/services/settings/` (reference data), `src/services/dashboard/widgets/`,
`src/cli/doctor*`, `deploy/dokploy/`, `docs/realtime.md`, `docs/production-checklist.md`.

**Sub-tasks:**

- [ ] The settings; the three ceilings; the route's rate limit.
- [ ] The cross-process count and its expiry.
- [ ] The shutdown step and the grace period in both processes.
- [ ] The admin read, the capability, the widget.
- [ ] The doctor check; the operating documentation; the deploy files.

**Acceptance Criteria (AC):**

1. Given a person with five connections, then a sixth is 429 `realtime.too_many_connections`, and
   after one closes a new one is accepted.
2. Given two apps on one Redis and three connections of a person on each, then a seventh on either
   is refused.
3. Given a process that stops without closing its connections (the test deletes nothing and stops
   the heartbeat), then within three heartbeats the person can connect again.
4. Given `app.close()` with ten connections open, then each receives `rt.shutdown` and a `retry`
   between 1000 and 5000, every response ends, and `close()` resolves within the grace period.
5. Given a response that would not end, then the process exits when the grace period is over (the
   test asserts on the timer, not on `process.exit`).
6. Given an operator without `realtime:view`, then `GET /admin/realtime` is 403; with it, the
   counts equal the hub's.
7. Given the settings changed in the panel, then a new connection is held to the new values with
   no restart.
8. Given the per-process ceiling reached, then a new connection is 503 `realtime.unavailable` with
   `Retry-After`, and the health endpoint still answers.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests.
- [ ] The capability is registered with its grant, and the permission test lists it for the two
      roles and no other.
- [ ] `docs/production-checklist.md` names the proxy settings; the deploy files carry them.
- [ ] Full gate green; no AI trace.

**Test notes:** AC3 uses a controlled clock for the heartbeat score. AC4 runs against a listening
app; it is the test that would have hung before this task.

**Risks / edge cases:** A grace period shorter than the load balancer's drain is a dropped request:
the documentation states the order (the balancer stops sending, then `SIGTERM`). The exact proxy
directives for the deployment platform were not verified; T81.4 verifies them on the stage stack.

---

### T81.5 — The WebSocket transport, tickets, and the inbox on the layer `effort:M` · deps: T81.3

**Goal / why:** A client that needs to change its subscriptions on a live connection, or that
cannot read a streamed HTTP response, gets the same streams over a WebSocket; and the one stream
the core already has stops being a special case.

**Personas:** 🌐 API · 🔒 Security · 🔔 Notifications · 🧪 QA

**Current state:** `GET /me/dashboard/notifications/stream` (`me-dashboard.routes.ts:81`) is a
WebSocket authenticated by `fastify.authenticate`, hidden from the schema, with a Redis connection
per socket and no resumption. `@fastify/websocket` is registered (`src/app.ts:230`).

**Target state:**

- `GET /realtime/ws`: a hub adapter with the frames of the design. `subscribe` and `unsubscribe`
  at any time; a ping from either side every 25 seconds, and a close after two missed.
- `POST /realtime/tickets` (authenticated; body `{ topics?: string[] }`): answers
  `{ ticket, expiresInSeconds: 60 }`. A ticket is 256 random bits, stored hashed in Redis with the
  person, the session and the optional topic list, and spent by the first connection that presents
  it (`?ticket=`), on SSE or WebSocket. Spent or unknown: 401 `realtime.ticket_invalid`.
- The handshake's `Origin` is checked against the CORS allow-list for a browser; a request with no
  `Origin` (an app) is accepted on its credentials.
- A kernel kind `kernel.inbox`, audience `owner`, events `notification` (the inbox row's public
  shape) and `read`; the inbox provider publishes to it.
- The old route keeps working for one minor release as an adapter over `kernel.inbox`, sends the
  frames it always sent, and is marked deprecated in the code and in an upgrade note; its
  per-socket Redis connection is gone.
- A client→server frame the layer does not know is answered `{"type":"rt.error","key":
"realtime.unknown_op"}` and the connection stays open; a frame over 4 kB closes it.

**Affected files (likely):** `src/services/realtime/{ws,tickets}.ts` (new),
`src/routes/realtime/realtime.routes.ts`, `src/services/notifications/inbox-stream.ts` (reduced to
the adapter), `src/services/notifications/providers/inbox.provider.ts`,
`src/routes/account/me-dashboard.routes.ts`, `src/modules/kernel/` (the kind),
`docs/upgrade-notes/`, `docs/realtime.md`, `test/endpoint/realtime/ws.test.ts` (new).

**Sub-tasks:**

- [ ] The WebSocket adapter and its frames; ping and close.
- [ ] Tickets: issue, store, spend, expire.
- [ ] The `Origin` check.
- [ ] `kernel.inbox`; the inbox provider publishes; the old route as an adapter.
- [ ] The upgrade note; the client documentation.

**Acceptance Criteria (AC):**

1. Given a WebSocket subscribed to a topic, then it receives what an SSE reader of the same topic
   receives, with the same offsets and an equal cursor.
2. Given a connection that subscribes to a second topic later, with a cursor, then that topic
   resumes from the cursor and the first is undisturbed.
3. Given a ticket, then the first connection that presents it is the person it was issued to, and
   a second presentation is 401 `realtime.ticket_invalid`; after 60 seconds an unused ticket is
   refused the same way.
4. Given a ticket issued for a list of topics, then a subscription to another topic on that
   connection is `rt.denied`.
5. Given a browser handshake from an origin that is not allowed, then it is refused before a
   frame is read.
6. Given a notification delivered to a person's inbox, then a subscriber to `kernel.inbox:<their
id>` receives it, another person's subscriber does not, and a client of the old route receives
   the frame it received before this task (the old route's test passes unedited).
7. Given a person who was away for three notifications, when they reconnect with their cursor,
   then they receive the three (the thing the old route could not do).
8. Given five hundred sockets on the old route, then the process holds two real-time Redis
   connections.
9. Given an access token put in the URL, then it is ignored: only a ticket is read from the query.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; scenario documents for the two new routes.
- [ ] 🔒 A ticket is never logged: the request logger's redaction covers `ticket`, proved by a test
      that reads the log line.
- [ ] An upgrade note of kind `api`, action `none`, naming the deprecated route and its successor.
- [ ] Full gate green; no AI trace.

**Test notes:** The `ws` client `@fastify/websocket` already brings is the test client; no new
dependency.

**Risks / edge cases:** A WebSocket behind a proxy needs the upgrade headers passed; T81.4's
documentation gains the line. Inbox retention on the stream (a day at most) is not the inbox: the
REST feed stays the truth, as its own comment says.

---

### T81.6 — A streamed answer from the worker, and the guide `effort:M` · deps: T81.3

**Goal / why:** The layer's first consumer, built where every project author will look: a module
whose answer arrives in pieces from a job, can be stopped, is paid for only as far as it got, and
is still there after the client reconnects.

**Personas:** 👨‍💻 DX · 💰 Finance · 🧪 QA · 🌐 API

**Current state:** The reference module (`test/fixtures/modules/metered-lookup/`) answers a lookup
inside the request, with `walletApi.withCharge` and a 15-second timeout
(`lookup.service.ts`, `runLookup`). `docs/building-a-project.md` has sixteen steps and none about
a stream.

**Target state:**

- `realtimeApi.writer` (T81.2 declared it; this task builds it): joins pieces written within
  `flushMs` into one event, resolves a write when it is in the log, exposes `stopRequested`.
- The reference module gains a streamed lookup: `POST /me/lookups/streamed` writes the row, places
  a hold for the most the answer can cost (`walletApi.hold`), enqueues a job, and answers 202
  `{ lookup, stream: { topic, cursor } }`, or the stream itself for `Accept: text/event-stream`.
  The job writes `delta` events as the provider yields, and at the end captures what the answer
  did cost (`walletApi.capture(holdId, { amountMinor })`, less than or equal to the hold), stores
  the whole answer on the row, and ends the topic with `done` and the cost. A provider that fails
  releases the hold and ends with `failed` and an error key. A stop
  (`POST /me/lookups/{id}/stop`) calls `requestStop`; the job sees `stopRequested`, captures for
  what was produced, and ends with `stopped`.
- The kind `metered_lookup.answer`: audience `authorize` (the row's owner), events `delta`, `done`,
  `failed`, `stopped`, the last three terminal, `coalesce` on `delta`, retention 500 events and one
  hour.
- A second provider for the fixture that yields its answer in pieces, with no network.
- `docs/building-a-project.md` gains step 10b, "An answer that arrives in pieces", and
  `docs/realtime.md` gains "For a module": the route, the job, the hold and the capture, the stop,
  what the client does on `rt.reset` (reads the row), and what the module owes when its job dies
  (the job is retried by its queue; on the last failure it releases the hold and ends the topic;
  the wallet's hold sweep is the backstop, and `wallet.hold.expired` marks the row).
- `one request at a time per person` in the reference module, with T81.18's lock when it has
  landed, and a note where it goes until then.

**Affected files (likely):** `src/services/realtime/writer.ts` (new),
`test/fixtures/modules/metered-lookup/{stream,routes,jobs,providers,lookup.service,schemas,module}.ts`,
`test/fixtures/modules/metered-lookup/metered-lookup.test.ts`, `docs/building-a-project.md`,
`docs/realtime.md`, `test/unit/building-a-project.test.ts`.

**Sub-tasks:**

- [ ] The writer: batching, back-pressure on the log, `stopRequested`.
- [ ] The fixture's kind, route, job and streaming provider.
- [ ] Hold, partial capture, release; the stop.
- [ ] The guide's step and the module section; the path test covers them.

**Acceptance Criteria (AC):**

1. Given a streamed lookup, then the reader receives `delta` events whose text adds up to the
   answer stored on the row, then `done` with the cost, then `rt.closed`.
2. Given the job running in a worker and the reader connected to an API that shares only Redis and
   the database with it, then AC1 holds (the test starts the fixture's worker and an app apart).
3. Given a hold of 500 and an answer that cost 180, then the ledger has one debit of 180, the hold
   is settled, and 320 is available again.
4. Given a provider that fails after three pieces, then the hold is released, nothing is debited,
   the topic ends with `failed`, and the row says so.
5. Given a stop after three pieces, then the job ends, the debit is the cost of three pieces, and
   the topic ends with `stopped`.
6. Given a reader disconnected in the middle and reconnected with its cursor, then the text it
   has at the end equals the stored answer.
7. Given a reader who arrives after the topic expired, then it gets `rt.reset`, and
   `GET /me/lookups/{id}` has the whole answer.
8. Given a job killed in the middle and not retried, then the hold sweep releases the hold and the
   row is marked failed by the module's handler of `wallet.hold.expired`.
9. Given a person who is not the row's owner, then the topic is `rt.denied` to them.
10. Given the guide, then every path and command the new step names exists (the existing test).
11. Given the composition `["wallet", meteredLookup]`, with no `commerce` and no `payments`, then
    every test above passes.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; the fixture's tests are written to be read.
- [ ] The guide's new step names no project and no vendor.
- [ ] 💰 The drift guard passes for the wallet after every case, including the killed job.
- [ ] Full gate green; no AI trace.

**Test notes:** AC8 is the first production-shaped use of a domain event handler in this
repository (`defineEventHandler` has no caller outside tests today): budget for what that finds.

**Risks / edge cases:** A capture needs the hold to be alive: the hold's expiry must exceed the
job's own timeout (`hold(input, { expiresInMs })`). A job that is retried must not publish the
answer's first half twice: the fixture ends the old topic and writes from the start under a new
attempt number carried in the event, and the guide says why.

---

### T81.7 — Payments become their own module `effort:L` · deps: T81.1

**Goal / why:** A project that is not a shop must be able to take a payment, and a shop must not
notice the move (D81.4).

**Personas:** 🗄️ Data · 🔒 Security · 🧪 QA · ⚙️ DevOps · 👨‍💻 DX · 💰 Finance

**Current state:** `prisma/schema/commerce/payments.prisma` (`PaymentTransaction`,
`PaymentMethod`); `src/services/payments/` (eleven files and `providers/`);
`src/repositories/commerce/payment-*.repository.ts`; the routes under `/checkout` (start, offline
payment, receipt, return), `/webhooks/payment`, `/webhooks/stripe` and `/admin/payments`,
registered by `src/modules/commerce/module.ts`; the `paymentProviders` slot declared by commerce
(`src/modules/commerce/slots.ts`). Mandates (memberships), refunds (claims) and the order workflow
import the payment services directly.

**Target state:**

- A fifth first-party module, `payments` (`src/modules/payments/`), `dependsOn: ["wallet"]`. Its
  schema is `prisma/schema/payments/`, its code `src/{repositories,services,routes,controllers}/payments/`.
- It owns the two tables, the providers and their slot (now `payments.paymentProviders`), the
  payment methods and their admin routes, the transaction admin routes, the generic webhook and the
  Stripe webhook, and the feature `payments`.
- `commerce` declares `dependsOn: ["content", "wallet", "payments"]` and `brings: ["wallet",
"payments"]`, and reaches payments only through `src/modules/payments/public/`.
- No table, column, route path, permission key, settings key or provider key changes. The
  `/checkout/*` payment routes stay commerce's and call the public entry.
- `wallet.topUp.payment` is answered by `payments` (the decorator moves with its service).
- What settles an order stays in commerce; T81.8 gives it a registered place. Until then the
  settle function calls a commerce function through a decoratable `payments.settle.order`, so no
  file under `payments` imports an order.

**Affected files (likely):** `src/modules/payments/{unit,module,domain,models,slots,back-office}.ts`
(new), `src/modules/payments/public/index.ts` (new), `src/modules/commerce/{unit,module,domain,
slots,providers}.ts`, `src/modules/first-party-units.ts`, `prisma/schema/payments/payments.prisma`
(moved), the payment repositories, services, routes and controllers (moved),
`.dependency-cruiser.cjs`, `docs/modules.md`, `docs/modules-inventory.md`,
`docs/module-boundaries.md`, `docs/payments.md`, `docs/upgrade-notes/payments-is-a-module.md` (new).

**Sub-tasks:**

- [ ] The unit and the definition; the first-party list.
- [ ] Move schema, repositories, services, routes, controllers; fix imports.
- [ ] Move the slot, the feature, the settings, the navigation entries and the permissions.
- [ ] `commerce` depends on and brings `payments`; its imports go through `payments/public`.
- [ ] The `deps:check` rules, both directions.
- [ ] The model declarations for the two tables; the registries a moved model owes
      (`memory/new-model-registry-checklist.md`).
- [ ] The upgrade note; the module documents.

**Acceptance Criteria (AC):**

1. Given `QUARKINO_MODULES=wallet,payments`, then the instance boots, `/admin/payments/methods`
   answers, no `/checkout` route exists, and no order table is queried at boot.
2. Given `QUARKINO_MODULES=content,commerce` (what a 1.x instance wrote), then the composition
   includes `wallet` and `payments`, and `quarkino doctor` reports both as enabled by dependency.
3. Given `deps:check`, when a file under `payments` imports a commerce file, then it fails and
   names the edge; when a commerce file imports a payments file outside `payments/public`, then it
   fails (both sabotage-verified).
4. Given the full suite with every module enabled, then every checkout, order-payment, offline,
   return, webhook, mandate, refund and deposit test passes without an edit to its assertions.
5. Given `spec:diff` against `main`, then it reports no change.
6. Given an instance at the previous release with payment methods configured and transactions
   recorded, when it upgrades, then every method is still configured (its encrypted credentials
   open), every transaction reads as before, and a payment started before the upgrade settles
   after it.
7. Given the migration this task adds, if any, then it renames no table and no column, and
   `db:check` passes without a waiver.
8. Given one organisation's operator, then the leakage matrix passes for every payments route as
   before the move.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests.
- [ ] `gen:modules`, `gen:bundles`, `gen:inventory` regenerated and committed.
- [ ] An upgrade note of kind `module`, action `none`.
- [ ] `deps:check` ratchet not raised.
- [ ] 🔒 No permission widened: the permission test lists the same keys for the same roles.
- [ ] Full gate green; no AI trace.

**Test notes:** AC6 is `upgrade_test`'s shape. Add a payment method and a pending transaction to
the bundle test's smoke state.

**Risks / edge cases:** The slot's id changes owner (`commerce.paymentProviders` to
`payments.paymentProviders`): the catalogue keeps the old id as `deprecated` for one minor release
and a provider contributed under either is accepted. A feature key that changes owner must not be
reset by the reference sync (as in T80.2). Mandates and refund claims import deep into payment
services: each becomes a call to `payments/public` or stays in commerce; T81.1's import list is the
map.

---

### T81.8 — A payment for any module's record: payable kinds `effort:L` · deps: T81.7

**Goal / why:** A module says "this record of mine can be paid for" and is told when it was; a
person pays for it by a gateway or by a transfer and a receipt; and every confirmation is checked
against what was owed (D81.5, D81.6).

**Personas:** 💰 Finance · 🔒 Security · 🌐 API · 🔔 Notifications · 👨‍💻 DX · 🧪 QA

**Current state:** `settlePaymentByProviderRef` (`payment-settlement.service.ts:185`) branches on
`"order"` and `"wallet_deposit"`. The offline flow's start, receipt and upload are
`/checkout/:orderId/offline-payment…` and load an order
(`offline-payment.service.ts:153,229`); `confirmOfflinePayment` (`:322`) acts for an order only and
calls `settlePaymentTransaction` directly, so a confirmed transaction for anything else settles
nothing. The return route is `/checkout/return/:providerKey`, behind the `checkout` feature. The
operator's confirm and reject need `orders.create`
(`src/routes/admin/payment-transactions.routes.ts:26`). No notification tells a customer that a
receipt was approved or refused. Nothing compares the amount a confirmation reports with the amount
the transaction asked for.

**Target state:**

A strategy slot `payments.payable` and `definePayableKind`:

```ts
// src/modules/payments/public/payables.ts
export interface Payable {
  readonly amountMinor: number;
  readonly currencyCode: string;
  /** Whose it is; null for something a guest may pay for. */
  readonly userId: string | null;
  readonly organizationId: string | null;
  /** One line for a gateway's page and an operator's queue; no personal data. */
  readonly description: string;
  /** After this, a payment is not started and a late confirmation is refunded or flagged. */
  readonly expiresAt?: Date | null;
}

export interface PayActor {
  readonly userId: string | null;
  readonly clientId?: string | null; // a service client (T81.13)
  readonly guestToken?: string | null;
}

export interface ConfirmedPayment {
  readonly transactionId: string;
  readonly providerKey: string;
  readonly amountMinor: number;
  readonly currencyCode: string;
  readonly confirmedBy: { kind: "gateway" | "operator" | "relay"; userId?: string };
}

export interface PayableKind {
  /** `<unit>_<record>`: wallet_deposit, order. What `PaymentTransaction.relatedType` holds. */
  readonly key: string;
  readonly label: string;
  /** What is owed NOW, read from the record. Null: there is no such record, or nothing is owed. */
  describe(id: string): Promise<Payable | null>;
  /** Whether this caller may pay for it. A refusal is answered as "not found". */
  mayPay(id: string, actor: PayActor): Promise<boolean>;
  /** The money arrived. Runs in the settle's transaction; must be idempotent by `transactionId`. */
  onConfirmed(tx: Prisma.TransactionClient, id: string, payment: ConfirmedPayment): Promise<void>;
  /** It did not: failed, cancelled by the payer, or refused by an operator. */
  onClosed(
    tx: Prisma.TransactionClient,
    id: string,
    outcome: { status: "FAILED" | "CANCELLED"; reason?: string },
  ): Promise<void>;
  /** Where a browser returning from a gateway is sent. Null: the instance's default page. */
  returnUrl?(id: string, status: "paid" | "failed" | "cancelled"): Promise<string | null>;
}
```

and one contract, `paymentsApi` (`src/modules/payments/public/api.ts`), `experimental`:

```ts
export interface PaymentSession {
  readonly transactionId: string;
  readonly trackingCode: string;
  readonly status: "PENDING" | "CLAIMED" | "CONFIRMED" | "FAILED" | "CANCELLED";
  readonly amountMinor: number;
  readonly currencyCode: string;
  readonly method: { key: string; label: string };
  /** How the payer finishes. `relay`: another party will report it (a messenger's invoice). */
  readonly next:
    | { kind: "redirect"; redirectUrl: string }
    | { kind: "client_secret"; clientSecret: string; publishableKey: string }
    | { kind: "offline"; instructions: string | null }
    | { kind: "relay"; reference: string };
}

paymentsApi.listMethods({ currencyCode, payableKind });
paymentsApi.start({ payable: { kind, id }, methodKey, actor, idempotencyKey });
paymentsApi.submitReceipt(transactionId, { reference?, receiptAssetId? }, actor);
/** For a provider whose confirmation reaches a module, not a webhook of ours. */
paymentsApi.confirmByRelay({ providerKey, providerRef, amountMinor, currencyCode, bankRef? });
paymentsApi.find(transactionId, actor);
```

- **One settle.** `settle(transactionId, outcome, evidence)` is the only writer of a terminal
  status. For a confirmation it compares `evidence.amountMinor` and `evidence.currencyCode` with
  the transaction's; a difference leaves the transaction `PENDING`, records
  `payments.amount_mismatch` on it, tells ops (`payments.amount_mismatch`), and calls nothing. An
  operator's approval of a receipt is evidence of the transaction's own amount. Then it looks the
  payable kind up and calls `onConfirmed` or `onClosed` in the same transaction as the status. A
  transaction whose kind no composed module declares is settled and flagged for ops, never dropped.
- **Routes** (feature `payments`):
  - `GET /payments/methods?currency=&kind=`: public; the enabled methods that can take it.
  - `POST /me/payments` `{ payable: { kind, id }, methodKey }`, `Idempotency-Key` accepted: 201
    `{ payment: PaymentSession }`. 404 `payments.payable_not_found` (unknown, not theirs, nothing
    owed), 422 `payments.method_unavailable`, 422 `payments.currency_not_supported`, 409
    `payments.already_paid`, 410 `payments.payable_expired`.
  - `GET /me/payments` (by cursor; filter `status`, `kind`) and `GET /me/payments/{id}`.
  - `POST /me/payments/{id}/receipt/upload` (multipart, the `payment_receipt` policy, private) and
    `POST /me/payments/{id}/receipt` `{ reference?, receiptAssetId? }`: `PENDING` to `CLAIMED`. 409
    `payments.not_awaiting_receipt`.
  - `POST /me/payments/{id}/cancel`: a `PENDING` or `CLAIMED` payment of the caller's.
  - `GET /payments/return/{providerKey}`: the gateway return, outside any shop feature. It asks the
    gateway, settles, and redirects to the kind's `returnUrl` (or the default) with
    `?payment=<id>&status=`. `/checkout/return/{providerKey}` stays and calls the same function.
- **The operator's queue.** A capability `payments:review` (granted to every role that holds
  `orders.create` today, so nobody loses the action) guards confirm and reject for a payment that
  is not an order's; an order's keeps its permission. The list filters by `kind` and `status`, and
  shows the receipt through the private-asset read. A reject takes a reason (1 to 300 characters)
  the payer is shown.
- **Notifications:** to ops `payments.receipt_submitted` (a new claim to review, with the kind,
  the amount and the payer's display name); to the payer `payments.confirmed` and
  `payments.rejected` (with the reason). Each can be routed to any channel.
- `order` and `wallet_deposit` become payable kinds (commerce's and payments' own). The order
  routes under `/checkout` are rewritten onto `paymentsApi` and answer as before.
- The upload intent is `payment_receipt:<transactionId>` for the new routes; the order routes keep
  theirs.

**Affected files (likely):** `src/modules/payments/public/{api,payables}.ts` (new),
`src/modules/payments/{slots,domain}.ts`, `src/services/payments/{settle,payment-start,receipt,
payable-registry}.ts` (new or rewritten from `payment-settlement`, `offline-payment`),
`src/routes/payments/{me-payments,return,methods}.routes.ts` (new),
`src/routes/admin/payment-transactions.routes.ts`, `src/modules/commerce/domain.ts` (the `order`
kind), `src/services/payments/wallet-top-up.*` (the `wallet_deposit` kind),
`src/services/notifications/events/`, `src/services/authz/` (the capability),
`docs/payments.md`, `docs/extension-points.md`, `docs/endpoints/scenarios/payments/`.

**Sub-tasks:**

- [ ] The slot, `definePayableKind`, its contract test (a probe kind).
- [ ] `settle`, with the amount check; every existing caller moved onto it.
- [ ] `paymentsApi.start` and the provider call; the session's four shapes.
- [ ] The `/me/payments` routes; the receipt upload and claim for any kind.
- [ ] The return route; the old one as an alias.
- [ ] The operator's queue, the capability, the reason on a reject.
- [ ] The three notification events and their default templates in two languages.
- [ ] `order` and `wallet_deposit` as kinds; the checkout routes on the contract.
- [ ] A fixture provider of each shape (redirect, offline, relay) with no network, for tests.

**Acceptance Criteria (AC):**

1. Given a fixture module with a payable kind and a record owing 50,000, when its owner starts a
   payment by a redirect method, then a `PENDING` transaction exists for 50,000 with the kind and
   the id, and the session carries the gateway's URL.
2. Given the gateway confirms, when the browser returns, then the transaction is `CONFIRMED`, the
   kind's `onConfirmed` ran once, and the browser is sent to the kind's `returnUrl`.
3. Given the return requested twice, or the webhook and the return both arriving, then
   `onConfirmed` ran once (asserted on the module's row, not on the status).
4. Given a confirmation whose amount or currency differs from the transaction's, by any path, then
   the transaction is not confirmed, `onConfirmed` did not run, and ops is told once.
5. Given a return whose query names a reference the gateway does not confirm, then nothing settles
   (the existing rule, now tested for a kind that is not an order).
6. Given an offline method, when the payer uploads a receipt and claims, then the transaction is
   `CLAIMED`, ops is told with the kind and the amount, and the receipt asset is private and
   readable by an operator holding `payments:review` and by nobody else.
7. Given an operator approves, then the transaction is `CONFIRMED`, `onConfirmed` ran once, the
   payer is told, and the act is audited with the operator's id; a second approval changes nothing.
8. Given an operator rejects with a reason, then the transaction is `FAILED`, `onClosed` ran, and
   the payer is told the reason.
9. Given another person's payment, record or receipt asset, then every route answers 404, and a
   receipt asset uploaded for one payment cannot be claimed on another.
10. Given a record that owes nothing, or whose kind nobody declares, then start is 404
    `payments.payable_not_found` and no transaction is written.
11. Given a method that cannot take the currency, then 422 `payments.currency_not_supported`,
    before any gateway call.
12. Given `confirmByRelay` for a provider reference of a `PENDING` transaction and the right
    amount, then it settles once; for an unknown reference it answers `found: false` and writes
    nothing.
13. Given T81.1's characterisation test (a free-amount deposit under the offline method), then an
    operator's approval now credits the wallet once.
14. Given every checkout payment test, then it passes without an edit to its assertions.
15. Given the composition `["wallet", "payments", fixture]` with no `commerce`, then ACs 1 to 12
    pass.
16. Given an operator who holds `orders.create` and not `payments:review`, then they confirm an
    order's payment and are refused another kind's (403), and the reverse.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; scenario documents for the new routes.
- [ ] 🔒 The amount check is sabotage-verified on each of the four confirmation paths, and the
      sabotage plan predicts which assertions fail before it is run.
- [ ] 🔒 Registering `payments:review` follows the lane contract's rule for a new capability: the
      grant is stated, and the permission test lists it.
- [ ] `payments.payable` and `paymentsApi` are in the extension-point catalogue as `experimental`.
- [ ] `spec:diff` additive; the published error keys regenerated.
- [ ] Full gate green; no AI trace.

**Test notes:** No test calls a gateway: the three fixture providers stand in. The duplicate
confirmation (AC3) is a concurrency test with two real connections, written by the lane contract's
recipe for a unique-constraint guard, not two sequential requests.

**Risks / edge cases:** `onConfirmed` runs in the settle's transaction, so a slow handler holds a
row lock: the contract says it writes its own rows and nothing else, and leaves anything slow to a
domain event. A payment confirmed after its payable expired (a late bank transfer) is money
received for nothing: the settle confirms the transaction, calls `onConfirmed` with `late: true`,
and the kind decides; the default for `wallet_deposit` is to credit.

---

### T81.9 — A top-up product bought through a payment method `effort:M` · deps: T81.8

**Goal / why:** An instance sells packages of credit for money it takes itself: a price in one
currency, a credit in another, by a gateway or by a receipt an operator approves, some of them not
on the public list (D81.7).

**Personas:** 💰 Finance · 🌐 API · 🗄️ Data · 🔒 Security · 🎨 Admin experience · 🌍 i18n

**Current state:** `WalletTopUpProduct` (`prisma/schema/wallet/wallet.prisma:242`): `key`,
`creditMinor`, `priceMinor`, one `currencyCode`, a required `providerKey` and `providerProductId`
(a store's), `sortOrder`, `enabled`. No title. `startTopUp`'s product branch
(`wallet-top-up.service.ts:278`) opens a deposit for a receipt and never asks
`wallet.topUp.payment`. `TopUpPaymentSession` has no `redirectUrl`. The create body accepts any
price of 1 or more.

**Target state:**

- The product gains: `title` (required; translatable through the `translatables` registry),
  `description` (optional), `priceCurrencyCode` (backfilled from `currencyCode`), `visibility`
  (`listed` or `unlisted`, text checked in code, default `listed`), and `soldByPayment` (boolean,
  default false). `providerKey` and `providerProductId` become optional: a product is sold by a
  store's receipt, by a payment method, or by both, and by at least one
  (`wallet.top_up_product_unsellable`).
- An `unlisted` product is absent from `GET /wallet/top-up-products` and is bought by its key like
  any other: a sale an operator arranges, by a link that carries the key.
- A floor an operator sets: `wallet_top_up_min_price` (a map of currency code to minor units;
  empty by default). A create or an edit under it is 422 `wallet.top_up_price_below_minimum`.
- `POST /me/wallets/{id}/deposits` accepts `{ productKey, methodKey }`. The wallet opens the deposit
  for the product's credit, with the price and its currency recorded on it, and asks
  `wallet.topUp.payment`, whose request gains `depositId`, `methodKey`, `priceMinor` and
  `priceCurrencyCode`, and whose answer is T81.8's `PaymentSession`. The response carries
  `payment`. With `productKey` and no `methodKey` the store-receipt flow runs as today.
- The `wallet_deposit` payable kind answers the price for a product's deposit and the amount for a
  free one; on confirmation it credits the deposit's `amountMinor` (the product's credit) once, by
  the key it always used (`deposit:<id>`).
- A free amount still needs a wallet whose currency the method can take; a product removes that
  limit, because what is paid and what is credited are separate.
- The public list answers each product's `title`, `description`, `creditMinor`, `currencyCode`,
  `priceMinor`, `priceCurrencyCode`, and `sales: { receipt?: { providerKey, providerProductId },
payment: boolean }`.
- The deposit's response and the fix the recap names: a redirect is never dropped.

**Affected files (likely):** `prisma/schema/wallet/wallet.prisma`, a migration (expand only),
`src/services/wallet/wallet-top-up.service.ts`, `src/modules/wallet/public/points.ts`,
`src/models/wallet/wallet-top-up.schemas.ts`, `src/routes/admin/wallet-top-up-products.routes.ts`,
`src/services/payments/wallet-top-up.{service,decorator}.ts`, `src/modules/wallet/models.ts`,
`src/services/settings/setting-specs.ts`, `docs/wallet.md`, `docs/upgrade-notes/`.

**Sub-tasks:**

- [ ] The columns, the backfill, the migration held to `docs/migrations.md`.
- [ ] Admin create and edit: the new fields, the floor, "sold by at least one way".
- [ ] The deposit start with a method; the point's wider request and answer.
- [ ] The payable kind's price; the credit on confirmation.
- [ ] The public list's new shape; the unlisted rule.
- [ ] `docs/wallet.md`; the upgrade note; the scenario documents.

**Acceptance Criteria (AC):**

1. Given a product crediting 10,000 of currency `TKN` (0 decimals) for 50,000 of `IRT`, and a
   redirect method that takes `IRT`, when a person with a `TKN` wallet starts it with that method,
   then the transaction is for 50,000 `IRT`, and on confirmation the wallet is credited 10,000
   `TKN` once.
2. Given the same product by an offline method, then after the operator's approval the wallet is
   credited 10,000 once, and after a rejection nothing is credited and the deposit is `FAILED`.
3. Given a confirmation of 5,000 `IRT` for that deposit, then nothing is credited (T81.8's check,
   asserted here on the wallet).
4. Given the product's price edited after a deposit was opened, then the open deposit is paid at
   the price it recorded.
5. Given an `unlisted` product, then the public list does not carry it, a deposit for its key
   starts, and an unknown key answers exactly as before (404 `wallet.top_up_product_not_found`).
6. Given a product with neither a store nor `soldByPayment`, then it cannot be saved enabled.
7. Given a floor of 50,000 for `IRT`, then a product priced 49,999 `IRT` is refused at create and
   at edit, and one priced in a currency with no floor is accepted.
8. Given a product sold only by a store, then `{ productKey, methodKey }` is 422
   `wallet.top_up_method_unavailable`, and the receipt flow is unchanged (T80.5's tests pass
   unedited).
9. Given a product sold by payment on an instance without the `payments` module, then it is not
   listed and cannot start, as a product whose store is not connected.
10. Given a frozen wallet, then a start is refused before a transaction is written.
11. Given the upgrade of an instance with products, then each has `priceCurrencyCode` equal to its
    currency, `visibility` `listed`, a title equal to its key, and sells as before.
12. Given a free-amount deposit through a redirect method, then the response carries the redirect
    (the dropped field of the recap).

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; the zero-decimal case is an endpoint test on a real database.
- [ ] A `migration` upgrade note; `db:check` passes; `ANALYZE` after any rewrite
      (`docs/migrations.md`).
- [ ] 💰 The drift guard and the reconciliation pass after every case.
- [ ] `spec:diff` additive: every new response field is optional or new.
- [ ] Full gate green; no AI trace.

**Test notes:** The price and the credit being in different currencies is the case no existing
test has; write it first.

**Risks / edge cases:** `wallet.topUp.payment`'s signature widens: it is `experimental`, the one
decorator is the core's own, and the upgrade note says so. A product's `title` backfilled from its
key is ugly and correct; an operator renames it.

---

### T81.10 — What a person bought, and amounts that refuse before they overflow `effort:S` · deps: T81.9

**Goal / why:** A client shows a purchase history with its states, an operator finds a deposit
without knowing the wallet, and a balance that would pass what the column holds is refused with a
key instead of failing in the database.

**Personas:** 🌐 API · 💰 Finance · 🎨 Admin experience · 🧪 QA

**Current state:** `src/routes/wallet/wallet.routes.ts` has two `POST`s for deposits and no `GET`.
`GET /admin/wallets` requires `userId` (`wallet.schemas.ts:117`); there is no list of deposits for
staff. Every amount is a 32-bit `Int`; `appendEntryLocked` checks
`Number.isSafeInteger(amountMinor)` (`wallet.repository.ts:243`), which is not the column's limit.
The zero-decimal test covers credit, hold, settle and release, not a deposit, a product or
`walletApi`.

**Target state:**

- `GET /me/wallets/{id}/deposits` (by cursor; filter `status`) and
  `GET /me/wallets/{id}/deposits/{depositId}`: status (`PENDING`, `PAID`, `FAILED`, `CANCELLED`,
  `SUPERSEDED`, `REVERSED`), credit and its currency, price and its currency, the product's key
  and title as they were, how it was paid (a store, or a method's key and label), the payment's
  tracking code and status where there is one, the reject reason where there is one, and the times.
- `GET /admin/wallet/deposits` (a new capability `wallet_deposits:view`, granted to every role
  that holds `users.view` today): by cursor; filters `status`, `userId`, `productKey`, `method`, a date
  range; and `GET /admin/wallet/deposits/{id}`.
- A ceiling in code: an entry, a hold, a deposit or a product amount above 2,147,483,647, or one
  that would take a balance above it, is refused with 422 `wallet.amount_too_large` before the
  write. `docs/wallet.md` states the ceiling and what it means for a unit an instance invents (a
  balance in a unit worth a millionth of a dollar tops out near 2,147 dollars).
- The zero-decimal test widened to a product deposit, a free deposit, `walletApi.withCharge` with a
  partial capture, a transfer and the summary.

**Affected files (likely):** `src/routes/wallet/wallet.routes.ts`,
`src/routes/admin/wallet-deposits.routes.ts` (new), `src/services/wallet/wallet-deposit.service.ts`,
`src/repositories/wallet/{wallet,wallet-deposit}.repository.ts`, `src/models/wallet/`,
`src/services/authz/`, `test/endpoint/wallet/zero-decimal-currency.test.ts`, `docs/wallet.md`.

**Sub-tasks:**

- [ ] The two reads for a person; the two for staff; the capability.
- [ ] The ceiling, at the one place every amount passes.
- [ ] The wider zero-decimal test.

**Acceptance Criteria (AC):**

1. Given a person with a paid, a pending, a rejected and a reversed deposit, then the list answers
   the four, newest first, each with its state, and pages by cursor without a repeat.
2. Given another person's wallet or deposit, then 404.
3. Given a deposit rejected by an operator with a reason, then its detail carries the reason.
4. Given staff with `wallet_deposits:view`, then the admin list filters by each declared filter;
   without it, 403; and one organisation's operator does not see another's (the leakage matrix).
5. Given a credit that would take a balance to 2,147,483,648, then 422 `wallet.amount_too_large`
   and nothing is written (T81.1's characterisation test, now asserting this).
6. Given a currency with no decimals, then every amount the widened test writes is the integer it
   reads back, through each of the five paths.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; scenario documents for the four routes.
- [ ] The capability is registered with its grant and the permission test lists it.
- [ ] `spec:diff` additive.
- [ ] Full gate green; no AI trace.

**Test notes:** Endpoint tests. The leakage matrix needs a deposit factory if it has none.

**Risks / edge cases:** Widening the amount columns to 64 bits is IDEA-81.1, not this task: it
rewrites the ledger's largest tables.

---

### T81.11 — Outside identities, and an account that starts from one `effort:L` · deps: T81.1

**Goal / why:** A person who arrives through another system (a messenger, a partner's sign-on) is
known here by that system's id, has an account from the first moment, and gains a phone number or
an email address later (D81.9).

**Personas:** 🔒 Security · 🗄️ Data · 🌐 API · 👨‍💻 DX · 🧪 QA · 📊 Product

**Current state:** `GoogleIdentity` (`identity.prisma:538`) is one-to-one with a user and has no
provider. `assertHoldsRequiredIdentifiers` (`required-identifiers.ts:60`) refuses an account with
neither email nor phone. `createUser` and `createUserByPhone` are the two ways an account is made
by a person; each emits `kernel.user.registered` and the door then runs `kernel.account.provision`
(`auth.service.ts:243`). `SIGN_IN_METHODS` is a closed list.

**Target state:**

```prisma
/// A person as another system knows them (M81 T81.11). The provider is a key a module declares.
model ExternalIdentity {
  id     String @id @default(cuid())
  userId String @map("user_id")
  user   User   @relation(fields: [userId], references: [id], onDelete: Cascade)

  provider String
  /// The provider's own id for the person, as text. Not secret; personal.
  subject  String
  /// What the provider said of the person when last seen: a display name, a handle. Personal.
  profile  Json?

  verifiedAt DateTime  @map("verified_at")
  lastSeenAt DateTime? @map("last_seen_at")
  createdAt  DateTime  @default(now()) @map("created_at")
  updatedAt  DateTime  @updatedAt @map("updated_at")

  @@unique([provider, subject])
  @@unique([userId, provider])
  @@map("external_identities")
}
```

- The registries it owes (a kernel model): personal data `holds: "personal"`, linked by `userId`,
  exported in a new section `identities`, erased with the account; `global_` in the scoped-tables
  registry with the reason that it belongs to a person and not to an organisation; `retained`
  while the account lives; a furnishing row for the export test.
- A contribution `identityProviders`:
  `defineIdentityProvider({ key, label, labelKey, createsAccounts, feature? })`. A key two units
  declare does not compose.
- A setting `auth_identity_providers_creating_accounts` (a list of provider keys, empty by
  default): a provider creates accounts only where an operator listed it.
- The rule becomes: an account keeps at least one of an email address, a phone number, and an
  outside identity. An account made from an identity reports the instance's required identifiers
  as `missingIdentifiers`, as one made by a code does.
- `identityApi` (`src/modules/kernel/public/identities.ts`), for a module that has **itself**
  verified who it is talking to (the provider's signed callback, a webhook's secret):

```ts
export interface IdentityRef {
  readonly provider: string;
  readonly subject: string;
}

identityApi.find(ref): Promise<{ userId: string } | null>;
/** Find the account, or make one where the provider may. Refuses a deactivated account. */
identityApi.signIn(ref, { profile?, locale? }): Promise<{ userId: string; isNewUser: boolean }>;
identityApi.link(userId, ref, { profile? }): Promise<void>; // identity.already_linked (409)
identityApi.unlink(userId, provider): Promise<void>; // identity.last_identifier (409)
/** The provider vouches for a phone number of this person. */
identityApi.attachVerifiedPhone(
  userId,
  phone,
  { provider },
): Promise<{ outcome: "attached" | "unchanged" | "held_by_other"; otherUserId?: string }>;
/** A single-use code a client exchanges for a session of this person: 120 s by default. */
identityApi.createSessionHandoff(userId, { ttlSeconds? }): Promise<{ code: string }>;
```

- `signIn` for a new person writes the user and the identity in one transaction, emits
  `kernel.user.registered`, and runs `kernel.account.provision`, so a module's welcome grant and
  the wallet's provisioning behave as for any other new account. For a deactivated or deleted
  account it throws `identity.account_disabled`: a module that serves people outside an HTTP
  session has no `authenticate` hook to refuse them, and this is its check.
- `POST /auth/handoff` `{ code }`: exchanges a hand-off code for a session, by cookie or by token
  as the client asks; 401 `auth.handoff_invalid` for a spent, expired or unknown code; rate-limited
  as the other sign-in doors; two-factor and required document acceptance apply as at any sign-in.
  This is how a link sent into a messenger opens the web dashboard signed in.
- `GET /me/identities` (provider, label, when linked, never the subject of another person) and
  `DELETE /me/identities/{provider}`.
- The operator's user detail lists a person's identities; the user list and the admin search match
  a subject exactly.
- Audit: an identity linked, unlinked, a phone attached by a provider, a hand-off issued and used.

**Affected files (likely):** `prisma/schema/kernel/identity.prisma`, a migration,
`src/services/identity/{define,identity.service,handoff}.ts` (new),
`src/modules/kernel/public/identities.ts` (new), `src/modules/{contributions,composition}.ts`,
`src/services/auth/required-identifiers.ts`, `src/repositories/user/user.repository.ts`,
`src/routes/auth/auth.routes.ts`, `src/routes/account/` (the two `/me` routes),
`src/services/user/admin-user.service.ts`, `src/services/privacy/{personal-data,export-sections,
export-bundle}.ts`, `src/services/authz/scoped-tables.ts`, `src/services/retention/policy.ts`,
`src/services/settings/auth-settings.ts`, `docs/extension-points.md`, `docs/identities.md` (new).

**Sub-tasks:**

- [ ] The model and every registry it owes.
- [ ] The contribution, the setting, the changed identifier rule.
- [ ] `identityApi`: find, sign in, link, unlink.
- [ ] `attachVerifiedPhone`, with the phone normalised as the sign-in door normalises it.
- [ ] The hand-off: issue, store hashed, exchange once.
- [ ] The `/me` and admin reads; the search; the audit actions.
- [ ] The documentation and the extension-point entries.

**Acceptance Criteria (AC):**

1. Given a provider listed in the setting, when `signIn` is called with a new subject, then an
   account exists with no email and no phone, the identity is linked, `isNewUser` is true,
   `kernel.user.registered` was emitted once, and the account's wallets were provisioned.
2. Given the same subject again, then the same account is answered and nothing is created.
3. Given a provider that is not listed, then `signIn` for a new subject is refused with
   `identity.account_creation_closed` and no row is written; for a known subject it answers.
4. Given two concurrent first `signIn` calls for one subject, then one account exists.
5. Given a deactivated account, then `signIn` throws `identity.account_disabled`.
6. Given an account made from an identity on an instance that requires a phone, then its profile
   reports `missingIdentifiers: ["phone"]`.
7. Given `attachVerifiedPhone` with a number nobody holds, then the account has the phone with
   `phoneVerifiedAt` set, and signs in by a code to that phone afterwards.
8. Given a number another account holds, then nothing changes and the answer is `held_by_other`
   with that account's id (for T81.12).
9. Given an account whose only identifier is one identity, then `unlink` is 409
   `identity.last_identifier`.
10. Given a hand-off code, then the first exchange issues a session of that person and the second
    is 401; an expired one is 401; and the code is stored hashed (a database read finds no code).
11. Given an account with two-factor on, then a hand-off exchange answers the two-factor challenge
    and no session.
12. Given the data export, then it has an `identities` section with provider, subject and times;
    given an erasure, then the identities are gone.
13. Given `GET /me/identities`, then a person sees their own and nobody else's (404 for another's
    on delete).
14. Given a key two modules declare, then the composition is refused.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; scenario documents for the three routes.
- [ ] 🔒 `identityApi.signIn` cannot be reached from any HTTP route of the core: a test lists the
      importers of the function and they are a module's or a test's.
- [ ] The nine-file checklist walked for the model, and the gate run as part of adding it.
- [ ] A `migration` upgrade note; `spec:diff` additive.
- [ ] Full gate green; no AI trace.

**Test notes:** AC4 is a race: two real connections and the unique index, by the lane contract's
recipe. A fixture module with a provider stands in for a messenger.

**Risks / edge cases:** `signIn` is as strong as the module's own verification of the subject: the
documentation says in bold what a module must have checked before it calls, and T81.16 is the
core's own example. A provider's subject may be reused by that system after the person leaves it:
`lastSeenAt` is what an operator reads; nothing unlinks by itself.

---

### T81.12 — One account from two `effort:L` · deps: T81.11

**Goal / why:** A person used a product through a messenger and, separately, on the web with their
phone. When they prove both are theirs, there must be one account, one balance and one history
(D81.10).

**Personas:** 🗄️ Data · 🔒 Security · 💰 Finance · 🧪 QA · 👨‍💻 DX · 🎨 Admin experience

**Current state:** Nothing merges accounts. `User.phone` and `User.email` are unique, so the second
account cannot simply be given the first one's identifier. A model's declaration says whose a row
is and how it leaves in an export and an erasure (`defineModel`, `src/data/models/define.ts`); it
says nothing of a merge. An erased account is a tombstone row.

**Target state:**

- `accountApi.absorb({ fromUserId, intoUserId, actor, reason })`
  (`src/modules/kernel/public/accounts.ts`): in one transaction, under a lock on both accounts,
  runs every **merge step** in order, then leaves `from` as a tombstone (`deletedAt`, status
  `DISABLED`, a new column `mergedIntoId`), revokes its sessions, and audits. It is not undone.
- A contribution `accountMergeSteps`:
  `defineAccountMergeStep({ key, order, run(tx, { fromUserId, intoUserId }) })`.
- **Every model that points at a user says what a merge does to it**, in its declaration:
  `merge: "moves" | "stays" | { step: "<key>" } | "not_personal"`. `moves` re-points the declared
  user column in one statement the kernel writes; `stays` leaves the row with the tombstone (a
  login attempt, an audit entry: history of what that account did); a `step` names the merge step
  that handles it. A model with a user link and no `merge` fails at load, for first-party and
  project models alike.
- The kernel's steps: identities and outside identities (moved; a clash on a provider keeps
  `into`'s and drops `from`'s), identifiers (`into` gains an email or a phone it lacks and `from`
  has), push devices, the inbox, preferences (`into`'s win), document acceptances (the later
  acceptance of each document is kept), addresses.
- The wallet's step: for each currency, `from`'s balance moves to `into`'s default wallet as a pair
  of entries of two new kinds, `account_merge_out` and `account_merge_in`, under one idempotency
  key; a wallet with an active hold stops the merge (`account.merge_blocked` with the reason
  `wallet_hold`), as does a frozen one. The ledger's rows are not re-pointed: the history of the
  absorbed account stays its own, and reads as closed.
- Commerce's and engagement's steps for their own rows (orders, carts, reviews), each `moves`
  unless it has a reason.
- A setting `auth_account_merge` (`off` or `on_verified_identifier`, default `off`).
  `identityApi.attachVerifiedPhone`, where the answer was `held_by_other`, gains
  `{ absorb: true }`: with the setting on, the account holding the identity is absorbed **into the
  account holding the phone**, and the answer is `absorbed` with the surviving id.
- `POST /admin/users/{id}/absorb` `{ fromUserId, reason }`: a new capability `users:merge`
  (granted to `super_admin` only), behind step-up, refusing an operator's own account, an
  administrator on either side, and accounts of two organisations.
- A domain event `kernel.user.absorbed` `{ fromUserId, intoUserId }` for what a module wants to do
  afterwards and outside the transaction.

**Affected files (likely):** `src/services/account/merge/{absorb,steps,define}.ts` (new),
`src/modules/kernel/public/accounts.ts`, `src/data/models/define.ts`, every `models.ts` and the
kernel's model maps, `prisma/schema/kernel/identity.prisma` (`mergedIntoId`), a migration,
`src/modules/wallet/{domain,models}.ts`, `src/services/wallet/account-merge.step.ts` (new),
`src/modules/commerce/`, `src/modules/engagement/`, `src/routes/admin/users.routes.ts`,
`src/services/identity/identity.service.ts`, `docs/identities.md`,
`docs/extension-points.md`, `docs/building-a-project.md` (step 3 gains the `merge` decision).

**Sub-tasks:**

- [ ] The `merge` decision on a model's declaration; the load-time refusal; every existing model
      classified (a decision each, not a default).
- [ ] The step contribution and the runner; the lock order (the lower id first).
- [ ] The kernel's steps; the tombstone and `mergedIntoId`.
- [ ] The wallet's step and its two kinds; the refusals.
- [ ] Commerce's and engagement's steps.
- [ ] The setting; `attachVerifiedPhone` with `absorb`; the admin route and capability.
- [ ] The event; the documentation.

**Acceptance Criteria (AC):**

1. Given an account from an identity with a balance of 1,500 and an account with a phone and a
   balance of 10,000 in the same currency, when the first is absorbed into the second, then the
   second has 11,500, the identity, and both histories of entries (its own, and two merge
   entries); the first is a tombstone with `mergedIntoId`, no sessions, and a zero balance.
2. Given the absorb called twice, or twice at once, then the result is that of once.
3. Given `from` with an active hold, then the merge is refused with `account.merge_blocked`, and
   nothing at all changed (asserted table by table).
4. Given a step that throws, then nothing changed.
5. Given a model with a link to a user and no `merge` decision, then the app does not start and
   the message names the model (sabotage-verified on a first-party model and on a fixture's).
6. Given a fixture module with a `moves` table and one with a step, then after an absorb the rows
   are the survivor's.
7. Given the setting `off`, then `attachVerifiedPhone` with `absorb` answers `held_by_other` and
   merges nothing.
8. Given the setting on and a phone held by an administrator, then nothing is merged
   (`account.merge_refused`).
9. Given both accounts with an identity of one provider, then the survivor keeps its own and the
   other's is dropped, and the audit entry says so.
10. Given the survivor's data export afterwards, then it holds the moved rows; given a sign-in by
    the absorbed account's old identity, then it signs in the survivor.
11. Given an operator without `users:merge`, or without a fresh step-up, then the admin route
    refuses.
12. Given the drift guard and the reconciliation after a merge, then both pass for both wallets.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests on a real database.
- [ ] Every model's `merge` decision is written with its reason where it is not `moves`.
- [ ] 🔒 An absorb is audited with both ids, the actor and the reason, and cannot be started by a
      person for an account they did not prove (the only self-service path is
      `attachVerifiedPhone`, called by a module that verified the provider's word).
- [ ] 💰 Value is conserved: Σ of both wallets before equals the survivor's after, per currency.
- [ ] A `migration` upgrade note; the extension-point entries.
- [ ] Full gate green; no AI trace.

**Test notes:** AC3 and AC4 are the tests that matter: assert that nothing was written, table by
table, not that an error came back.

**Risks / edge cases:** The direction is fixed (into the account with the verified phone) because
the web account is the one with purchases and a history of consent. A welcome grant given to every
new account is given twice to a person with two accounts, and a merge adds them: a module that
grants decides whether its grant survives a merge, with a step of its own; the documentation says
so. Classifying every existing model is the bulk of the task and the part a lane will want to
default: the DoD forbids it.

---

### T81.13 — Service clients: a key for an outside service `effort:L` · deps: T81.1

**Goal / why:** Another service (a partner's back end, an integration) calls this API as itself:
with its own key, only what it was given, counted and audited apart from every person (D81.11).

**Personas:** 🔒 Security · 🌐 API · 🎨 Admin experience · 👨‍💻 DX · 🧪 QA

**Current state:** `RequestActor.kind` is `ADMIN | CUSTOMER | SYSTEM | IMPERSONATED`
(`src/lib/request-context.ts:47`). Route scopes are `public`, `me`, `admin`
(`src/modules/types.ts:26`). The rate tier of a path under `/webhooks` is `webhook`, keyed by
address (`src/config/rate-limit-tiers.ts`). `StorefrontKey` is public and "grants nothing". No key
authenticates a caller.

**Target state:**

```prisma
/// A caller that is not a person (M81 T81.13): a partner's back end, an integration.
model ServiceClient {
  id          String   @id @default(cuid())
  /// A slug an operator chose; what logs and audit entries name it by.
  key         String   @unique
  name        String
  description String?
  status      String   @default("ACTIVE") // ACTIVE | DISABLED, checked in code
  /// Scopes it holds: keys modules declared (`clientScopes`).
  scopes      String[]
  /// Addresses it may call from (CIDR). Empty: any.
  allowedIps  String[] @map("allowed_ips")
  /// Requests a minute; null: the tier's.
  ratePerMinute Int?   @map("rate_per_minute")
  createdById String   @map("created_by_id")
  createdAt   DateTime @default(now()) @map("created_at")
  updatedAt   DateTime @updatedAt @map("updated_at")
  keys        ServiceClientKey[]

  @@map("service_clients")
}

model ServiceClientKey {
  id         String    @id @default(cuid())
  clientId   String    @map("client_id")
  client     ServiceClient @relation(fields: [clientId], references: [id], onDelete: Cascade)
  /// The public part of the key, by which the row is found. Not secret.
  prefix     String    @unique
  /// SHA-256 of the secret part. The secret is shown once and never stored.
  secretHash String    @map("secret_hash")
  label      String?
  expiresAt  DateTime? @map("expires_at")
  revokedAt  DateTime? @map("revoked_at")
  lastUsedAt DateTime? @map("last_used_at")
  createdAt  DateTime  @default(now()) @map("created_at")

  @@index([clientId])
  @@map("service_client_keys")
}
```

- Both models: `NO` personal data, `global_` (an instance's configuration) unless an organisation
  owns its clients (Q81.9), `retained`.
- A key is `qsk_<prefix>_<secret>`: a 10-character prefix and 43 characters of base64url from 32
  random bytes. Presented as `Authorization: Bearer qsk_…`. The secret is compared in constant
  time against the stored hash.
- A fourth route scope, `service`: registered at the root under `/service/…`, every route of it
  behind `fastify.authenticateClient`, each guarded by `fastify.requireScope("<scope>")`. The
  request carries `request.client = { id, key, scopes }` and no `request.user`; the actor kind is
  `SERVICE`. A service key presented to a `me` or `admin` route is 401; a session presented to a
  `service` route is 401.
- A contribution `clientScopes`: `defineClientScope({ key: "<unit>:<verb>", label, description })`.
  A client is given scopes from the composed list only.
- A rate tier `service`, keyed by the client, 300 a minute, lowered or raised per client by
  `ratePerMinute`. `Idempotency-Key` works for a client as for a person (the record's owner
  becomes the client).
- `/admin/service-clients` (a new capability `service_clients:manage`, granted to `developer` and
  `super_admin`, behind step-up): list, create, read, change (name, scopes, addresses, rate,
  status), `POST /{id}/keys` (answers the whole key **once**), `DELETE /{id}/keys/{keyId}`. Two
  live keys per client at most, so a key is rotated with an overlap.
- Every write by a client is audited with the client as the actor; `lastUsedAt` is updated at most
  once a minute per key.
- Error keys: `client.key_invalid` (401: unknown, revoked, expired, malformed, all the same
  answer), `client.disabled` (403), `client.scope_required` (403), `client.address_not_allowed`
  (403).
- The OpenAPI document gains a `serviceKey` security scheme, and `service` routes are tagged so a
  partner's client can be generated from them alone.

**Affected files (likely):** `prisma/schema/kernel/access.prisma`, a migration,
`src/services/clients/{service-clients,keys,define}.ts` (new), `src/plugins/client-auth.plugin.ts`
(new), `src/lib/request-context.ts`, `src/modules/{types,contributions,composition}.ts`,
`src/routes/index.ts` (the scope), `src/config/rate-limit-tiers.ts`,
`src/plugins/idempotency.plugin.ts`, `src/routes/admin/service-clients.routes.ts` (new),
`src/services/audit/`, `src/plugins/swagger.plugin.ts`, the model registries,
`docs/service-clients.md` (new), `docs/building-a-project.md` (step 4's table gains the scope),
`docs/extension-points.md`.

**Sub-tasks:**

- [ ] The models and their registries.
- [ ] Key generation, the hash, the lookup by prefix, the constant-time compare.
- [ ] The scope, the hook, `requireScope`, the actor kind.
- [ ] The scope contribution and its contract test.
- [ ] The rate tier; idempotency for a client.
- [ ] The admin routes, the capability, the once-only answer.
- [ ] The audit actor; the security scheme; the documentation.

**Acceptance Criteria (AC):**

1. Given a client with a scope and a key, when it calls a `service` route of that scope, then it
   is served and `request.client` names it.
2. Given a route of another scope, then 403 `client.scope_required`.
3. Given a revoked, an expired, an unknown and a malformed key, then each is 401
   `client.key_invalid` with identical bodies, and the time taken does not tell them apart beyond
   noise (the lookup is by prefix; an unknown prefix still computes a hash).
4. Given a disabled client, then its keys are refused on the next request.
5. Given a service key on `/me/…` or `/admin/…`, then 401; given a person's session on
   `/service/…`, then 401.
6. Given a client limited to an address range, then a call from outside is 403
   `client.address_not_allowed`.
7. Given a key created through the admin route, then the response is the only place the secret
   appears: the database holds a hash, the audit entry and the logs hold the prefix.
8. Given a client over its rate, then 429, and another client is not slowed.
9. Given a write by a client, then the audit entry's actor is the client.
10. Given a scope no composed module declares, then it cannot be given to a client.
11. Given an operator without `service_clients:manage`, or without a fresh step-up, then the admin
    routes refuse.
12. Given a module's `service` route with no `requireScope`, then the app does not start.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; scenario documents for the admin routes.
- [ ] 🔒 Security review label on the MR; the key never appears in a log (a test reads the log
      line of an authenticated request and of a refused one).
- [ ] The two capabilities' grants stated and listed by the permission test.
- [ ] A `migration` upgrade note; `spec:diff` additive.
- [ ] Full gate green; no AI trace.

**Test notes:** AC12 is a registration-time guard, the shape `idempotency.plugin.ts` already uses
for "must be authenticated".

**Risks / edge cases:** A client is not a tenant: where organisations are in use, a `service`
route must still say whose data it reads, and the scope does not answer that (Q81.9). A key in a
partner's repository is the common leak: the prefix is what a secret scanner matches, and the
documentation gives the pattern.

---

### T81.14 — A customer's own password `effort:S` · deps: T81.1

**Goal / why:** Where an instance offers password sign-in, a customer must be able to have a
password. Today the door exists and nobody can hold the key.

**Personas:** 🔒 Security · 🌐 API · 🧪 QA

**Current state:** `POST /auth/password` resolves an identifier over the enabled ones, the phone
among them (`src/services/auth/password-login.ts:89`), and needs `password` in `auth_methods`.
`passwordHash` is written for operators only (`admin-auth.service.ts:249`,
`admin-password-reset.service.ts:188`). The password policy and its history exist
(`src/services/auth/password-policy.ts`).

**Target state:**

- `PUT /me/security/password` `{ newPassword, currentPassword? }`, only where `password` is in
  `auth_methods` (404 otherwise). With a password already set, `currentPassword` is required;
  with none, a fresh step-up is (a code to the account's identifier), so a stolen session cannot
  set one. The policy applies. Every other session of the account is revoked. The account's owner
  is told (`account.password_changed`, an existing security notification if one fits, else new).
- `DELETE /me/security/password` (step-up): back to codes only, refused when a code could not
  reach the account.
- `GET /me/security` reports `hasPassword`.
- A forgotten password is recovered by signing in with a code and setting a new one; no separate
  reset flow.

**Affected files (likely):** `src/routes/auth/me-security.routes.ts`,
`src/services/auth/customer-password.service.ts` (new), `src/repositories/user/user.repository.ts`,
`src/models/auth/`, `docs/api-contract-standards.md` (section 9).

**Sub-tasks:**

- [ ] Set, change and remove; the step-up; the policy.
- [ ] Session revocation; the notification; the audit entries.

**Acceptance Criteria (AC):**

1. Given an account made by a phone code and a fresh step-up, when it sets a password, then it
   signs in at `POST /auth/password` with its phone and that password.
2. Given no step-up and no current password, then 403 with the step-up's own key.
3. Given a wrong current password, then 401 and nothing changes; five wrong tries are limited as
   the sign-in door is.
4. Given a password the policy refuses, then 422 with the policy's key.
5. Given a change, then every other session of the account is revoked and this one stays.
6. Given `password` not in `auth_methods`, then the routes are 404.
7. Given an operator's account, then these routes do not change an operator's password (the
   operator's own route does).

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; scenario documents.
- [ ] 🔒 The password is never logged or audited; the audit entry records that it changed.
- [ ] `spec:diff` additive. Full gate green; no AI trace.

**Test notes:** Endpoint tests with token and cookie transport.

**Risks / edge cases:** A password on an account whose only other identifier is an outside
identity cannot be recovered by a code: removing the last way in is refused.

---

### T81.15 — Channel providers as a contribution, and a chat kind `effort:M` · deps: T81.11

**Goal / why:** A module must be able to add a way of reaching a person without a kernel edit, and
"a message in a chat with a bot" must be a kind the notification engine knows, so that an event can
be routed to it like to an SMS.

**Personas:** 🔔 Notifications · 🗄️ Data · 👨‍💻 DX · 🧪 QA · 🌍 i18n

**Current state:** `ChannelType` is a database enum of six values
(`prisma/schema/kernel/notifications.prisma:64`); `CHANNEL_KINDS`, `KIND_FOR_TYPE`,
`CHANNEL_ADDRESS`, `CHANNEL_KIND_FEATURE`, `CHANNEL_ADDRESSING`, `CONTRACT_FOR_KIND` and
`RENDER_CONTRACTS` are constants; `registry.ts:137` registers six providers by name. The provider
contract itself is general (`NotificationChannelProvider`,
`src/services/notifications/providers/types.ts:313`).

**Target state:**

- A contribution `notificationChannelProviders`: `defineChannelProvider(provider)`. The six shipped
  providers are contributed by the kernel the same way; the by-name registration goes.
- The channel's `type` column becomes text, checked against the composed providers at write and at
  boot (`lifecycle.verify`): a stored channel whose provider no composed module declares is
  reported and switched off, not a crash.
- A fifth kind, `chat`: addressed by an **outside identity** (the provider's config names which
  identity provider's subject is the address), with a render contract `chat`:

```ts
export interface ChatChannelMessage {
  readonly shape: "chat";
  /** The recipient's subject at the identity provider the channel names. */
  readonly to: string;
  readonly text: string;
  readonly format: "plain" | "markdown";
  /** One private or public asset, sent as a photo or a document. */
  readonly media?: { readonly assetId: string; readonly caption?: string };
  /** Up to eight buttons: a link, or data the bot receives back. */
  readonly buttons?: ReadonlyArray<{ text: string; url?: string; data?: string }>;
}
```

- The feature `chat_notifications`; the kind is not metered (no cost per message) and is
  rate-limited by its provider's declared limits like every other.
- A person with no identity at the channel's provider is **passed over** (`reaches`), as a person
  with no device is for push.
- Templates for the kind: a body, and optional buttons, per locale.
- Kinds stay a kernel list in this task; a module adds providers, not kinds.

**Affected files (likely):** `prisma/schema/kernel/notifications.prisma`, migrations (expand and
contract, by `docs/migrations.md`), `src/services/notifications/providers/{registry,define}.ts`,
`src/services/notifications/channels/kinds.ts`, `src/services/notifications/render/contracts.ts`,
`src/modules/kernel/providers.ts`, `src/modules/{contributions,composition}.ts`,
`src/services/features/`, `docs/extension-points.md`, `docs/push-notifications.md`,
`docs/sms-gateways.md`.

**Sub-tasks:**

- [ ] The contribution; the six providers through it; the contract test (a probe provider).
- [ ] The enum to text, on every table that carries it, expand then contract, lock time measured.
- [ ] The `chat` kind: address, contract, feature, templates, `reaches`.
- [ ] The boot check for a stored channel with no provider.

**Acceptance Criteria (AC):**

1. Given a fixture module contributing a provider of kind `chat`, then an operator creates a
   channel of its type, routes an event to it, and a notification to a person with an identity at
   its provider is delivered through it, with the attempt recorded.
2. Given a person with no such identity, then the channel is passed over, the next on the route is
   tried, and nothing is counted against the channel.
3. Given a type two units declare, then the composition is refused.
4. Given a stored channel whose provider is not composed, then the instance boots, the channel is
   reported as unavailable in the panel's list, and a send through it is recorded as refused.
5. Given every existing notification test, then it passes without an edit to its assertions.
6. Given the migration, then `db:check` passes, no table is locked for longer than the budget
   `docs/migrations.md` sets, and the values of every row are what they were.
7. Given a `chat` message with nine buttons, or a button with neither a link nor data, then the
   render refuses it before a send.
8. Given the feature `chat_notifications` off, then no `chat` channel sends.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests.
- [ ] `notificationChannelProviders` is in the catalogue as `experimental`; the doc for adding a
      provider (`docs/push-notifications.md`'s last section is the model) is updated.
- [ ] A `migration` upgrade note; `ANALYZE` after any rewrite.
- [ ] Full gate green; no AI trace.

**Test notes:** The enum-to-text change is the risk: T81.1 lists every reader of `ChannelType`,
and the attempt table is among the largest in an instance.

**Risks / edge cases:** Prisma's generated types for the enum are used across the notification
code: the change is wide and mechanical. Dropping the enum type is the contract step and ships a
release after the expand.

---

### T81.16 — The `chat-bots` module: a provider that sends, a webhook that receives, an invoice that is paid `effort:L` · deps: T81.15, T81.11, T81.8

**Goal / why:** A product reaches its people inside a messenger. Sending is a notification
channel; receiving is a webhook whose secret, order and duplicates are handled once, so that a
project's module is only what the bot says (D81.8). All of it is one module, `chat-bots`, which an
instance without a bot does not compose (D81.13).

**The module.** `src/modules/chat-bots/`, first-party and **not** in the default composition: an
instance names it in its modules to have it. `dependsOn: ["payments"]` (which brings `wallet`), for
the in-chat invoice. It contributes the channel provider, the webhook route, a queue and its
worker, the slot `chatBots.updateHandlers`, an identity provider per dialect, a payment provider,
its settings, its messages and its feature `chat_bots`. Everything below named "the kernel's" in
the first draft of this task is the module's; the kernel gains nothing in this task.

**Personas:** 🔔 Notifications · 🔒 Security · 🌐 API · 👨‍💻 DX · 🧪 QA

**Current state:** No provider of the `chat` kind exists (T81.15 makes the kind). The inbound
webhooks are four routes, each for one provider (`src/routes/webhooks/`). The bot APIs of several
messengers share one shape: an HTTPS endpoint per bot token, `sendMessage`, `sendPhoto`,
`sendInvoice`, `setWebhook`, and updates posted to a URL (Telegram's Bot API; Bale's bot API at
`https://tapi.bale.ai` is published as compatible with it, **not verified for this breakdown**: its
documentation, `https://docs.bale.ai`, is read when the task starts).

**Target state:**

- A provider `CHAT_BOT_API` of kind `chat`. Config: `dialect` (`telegram` or `bale`; each fixes
  its own API host as a constant, so the host is never an operator's to edit), `token` (secret),
  `webhookSecret` (generated). The dialect also names the identity provider whose subject is the
  chat id (`telegram`, `bale`), which the module contributes. `verify` calls `getMe`. `send` maps the chat message to
  `sendMessage`, `sendPhoto` or `sendDocument`, with `markdown` in the messenger's dialect.
  Declared limits: 20 a second per channel. `classify`: a recipient who blocked the bot is final
  for that person and stamps the identity (`unreachableAt`), 429 waits for what the API says, 5xx
  is retried.
- A typed client for a module, `chatBotApi(channelId)`, exported from the module's public entry
  (`src/modules/chat-bots/public/`):
  `call(method, params)` with the channel's token and limits, for what is not a notification (a
  menu, an invoice, an answer to a button). It is the only place the token is read.
- `POST /webhooks/chat/{channelId}`: verifies the secret (the header the messenger sends, or a
  path segment where it sends none), answers 200 at once, and enqueues the update. Duplicates are
  dropped by the update's id; updates of one chat are handled **in order** and one at a time (a
  queue group per chat), so a module's conversation state is never raced.
- A slot the module declares, `chatBots.updateHandlers`:

```ts
export interface ChatUpdate {
  readonly channelId: string;
  readonly updateId: string;
  /** The sender's subject at the channel's identity provider. */
  readonly from: { subject: string; displayName: string | null; locale: string | null };
  readonly kind: "message" | "button" | "contact" | "payment" | "other";
  /** The messenger's own object, as it sent it. Untrusted input. */
  readonly raw: unknown;
}

defineChatUpdateHandler({
  key: "<unit>.<name>",
  /** Which channels it serves: by the channel's identity provider. */
  identityProvider: string,
  handle(update: ChatUpdate, bot: ChatBotClient): Promise<void>,
});
```

- A handler runs in the worker. One identity provider has one handler; two do not compose.
- **The messenger's in-chat invoice, as a payment provider** (`chat_bot_invoice`, on T81.8's
  contract): `sendInvoice` for a transaction, the pre-checkout question answered only for a
  transaction that is still open and whose amount and currency are the invoice's, and the
  successful-payment update relayed to T81.8's one settle, which compares the amount again. A
  payment notice that names no open transaction settles nothing and is kept for an operator.
- Room for what comes next is a folder and not a design: a mini app served to a messenger is added
  to this module, with its own task, when a project asks.
- `quarkino` gains `chat:webhook:set <channelId>` to register the URL with the messenger, and the
  channel's admin detail shows whether it is set.
- `docs/chat-bots.md`: connecting a bot, what a module's handler may rely on (order per chat, at
  least once, the dedupe), and the four checks a module makes before it trusts an update for
  `identityApi.signIn` (it came through this route; the sender is the chat; a shared contact's
  user id is the sender's own; a payment notice's amount and payload are compared, T81.8).

**Affected files (likely):** `src/modules/chat-bots/{module,unit,domain,models}.ts` and
`src/modules/chat-bots/public/` (new), `src/services/chat-bots/{provider,dialects,client,updates,define,invoice-provider}.ts`
(new), `src/routes/webhooks/chat-bots.routes.ts` (new), `src/lib/queue/workers/chat-bot-updates.worker.ts`
(new), `src/modules/index.ts` (the module is known and not composed by default),
`scripts/deps/owners.ts`, `src/cli/`, `docs/chat-bots.md` (new), `docs/modules.md`,
`docs/extension-points.md`.

**Sub-tasks:**

- [ ] Read both messengers' current bot API documentation; record what is used, with the date,
      and every place the two differ (the owner supplies Bale's).
- [ ] The module: manifest, feature, settings, owners, composed only where named.
- [ ] The provider: dialects, config, verify, send, classify, limits.
- [ ] The in-chat invoice as a payment provider.
- [ ] The client for a module.
- [ ] The webhook: secret, immediate answer, dedupe, per-chat order.
- [ ] The handler contribution and its contract test.
- [ ] The CLI command; the documentation.

**Acceptance Criteria (AC):**

1. Given a channel of this provider and a recorded API, when a notification is routed to it, then
   one `sendMessage` is made to the recipient's subject with the rendered text.
2. Given a message with an asset, then the asset's bytes are sent as a photo, and a private asset
   is read through the kernel's own reader, never by a public URL.
3. Given the API answering that the bot was blocked, then the delivery is final, the identity is
   stamped unreachable, and the channel's breaker is not opened by it.
4. Given 429 with a wait, then the send is retried after it and not before.
5. Given an update with a wrong or missing secret, then 401 and nothing is enqueued.
6. Given the same update id twice, then the handler runs once.
7. Given three updates of one chat delivered close together, then the handler sees them in order,
   never two at once; updates of two chats are handled in parallel.
8. Given a handler that throws, then the update is retried with backoff and, after the last try,
   kept for an operator to see; later updates of that chat are not blocked for ever.
9. Given two modules declaring a handler for one identity provider, then the composition is
   refused.
10. Given the token, then it appears in no log line, no error, and no admin response.
11. Given a fixture module's handler that calls `identityApi.signIn` and answers through the
    client, then a first message from a new subject makes an account and gets a reply (the whole
    path, against the recorded API).
12. Given an instance composed without `chat-bots`, then there is no webhook route, no queue, no
    worker and no `CHAT_BOT_API` channel type, and the boot and the gate are as they were.
13. Given each dialect, then the same send and the same update are read correctly from that
    messenger's recorded answers, and every recorded difference between the two has a test.
14. Given a successful-payment update whose amount or currency is not the open transaction's, then
    nothing is settled and an operator is told; given the same update twice, then one settlement.
15. Given a pre-checkout question for a transaction that is closed or unknown, then it is answered
    "no" and nothing is charged.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests over recorded answers; no test calls the network.
- [ ] The documentation states what was read of each messenger's API and when, and what was
      **not verified against a real bot**.
- [ ] 🔒 The webhook's secret check is sabotage-verified.
- [ ] Full gate green; no AI trace.

**Test notes:** The per-chat order (AC7) is a concurrency property: the test delivers the three
updates from three connections and asserts on timestamps the handler records.

**Risks / edge cases:** "Compatible" APIs differ in the corners (markdown dialect, invoice fields,
whether a webhook secret header exists): each is a line in the dialect and a row in the document,
never an `if` on the messenger's name outside `dialects.ts`. This is the first module that
contributes a channel provider and a payment provider from outside the kernel and `payments`, so
it is also the proof that T81.15 and T81.8 opened what they say they opened. A long-polling mode for a messenger with no webhooks is not
built; the documentation says so.

---

### T81.17 — Broadcasts: one message to an audience `effort:M` · deps: T81.15

**Goal / why:** An operator tells many people one thing, sees it before it goes, and reads
afterwards how many it reached. A notification is one message because something happened; this is
one message because somebody decided.

**Personas:** 🔔 Notifications · 🎨 Admin experience · 🔒 Security · 📊 Product · 🧪 QA

**Current state:** `notify()` takes one event and one or several people
(`src/services/notifications/notify.ts:1033`); there is no record of "this send", no audience, no
preview, no count and no cancel. Deliveries and attempts are recorded per message, and a channel's
rate limit is enforced by the worker. Issue #1385 holds the idea for SMS campaigns.

**Target state:**

- A model `Broadcast`: title (for operators), the channel, the audience (a key and its
  parameters), the content per locale (text, an optional asset, optional buttons where the kind
  has them), a class (`service` or `marketing`), a status (`DRAFT`, `QUEUED`, `SENDING`, `SENT`,
  `CANCELLED`, `FAILED`), `scheduledAt`, who made it, who sent it, and the times. Deliveries gain a
  nullable `broadcastId`. Counts (total, sent, failed, skipped, pending) are **read from the
  deliveries**, never stored beside them.
- A contribution `broadcastAudiences`:
  `defineBroadcastAudience({ key, label, params?, count(params), page(params, cursor) })`,
  answering user ids by cursor. The kernel ships `all_users` and `with_identity` (a provider). A
  module adds its own ("bought in the last thirty days").
- `/admin/broadcasts` (a new capability `broadcasts:manage`, granted to `super_admin`; sending is
  behind step-up): create and edit a draft; `POST /{id}/preview` sends it to the operator's own
  address on that channel; `POST /{id}/send` (with `Idempotency-Key`) queues it; `POST
/{id}/cancel` stops what has not gone; `GET /{id}` answers the counts; `GET /{id}/deliveries`
  the failures, by cursor.
- The fan-out is a job that pages the audience and enqueues deliveries in batches; the channel's
  own rate limit paces them. A class `marketing` honours each person's marketing consent
  (`kernel.notifications.consent`) and is skipped where it is absent; `service` does not ask. A
  person a channel cannot reach is `skipped`, not `failed`.
- A cost estimate before sending, for a metered kind: the audience's count times the channel's
  price per message; the response of `preview` carries it.
- To the operator who sent it: `broadcasts.finished`, with the counts.

**Affected files (likely):** `prisma/schema/kernel/notifications.prisma`, a migration,
`src/services/notifications/broadcasts/{broadcast.service,fan-out,audiences,define}.ts` (new),
`src/routes/admin/broadcasts.routes.ts` (new), `src/lib/queue/workers/`, the model registries,
`src/modules/{contributions,composition}.ts`, `docs/broadcasts.md` (new),
`docs/extension-points.md`.

**Sub-tasks:**

- [ ] The model, its registries, the delivery's `broadcastId` (an index built concurrently).
- [ ] The audience contribution and the two kernel audiences.
- [ ] Draft, preview, send, cancel, the reads.
- [ ] The fan-out job; consent by class; the counts.
- [ ] The estimate; the finished notification; the capability.

**Acceptance Criteria (AC):**

1. Given a draft and an audience of 250 people, when it is sent, then 250 deliveries carry its id,
   and when the worker is done its counts add up to 250.
2. Given `preview`, then exactly one message goes, to the operator, and no delivery carries the
   broadcast's id.
3. Given `send` twice with one `Idempotency-Key`, or twice at once, then one fan-out runs.
4. Given a cancel during the fan-out, then no further delivery is enqueued or sent, the status is
   `CANCELLED`, and the counts say how many had gone.
5. Given class `marketing` and a person without marketing consent, then they are `skipped` with
   that reason; given class `service`, they are sent to.
6. Given a channel that limits to 20 a second, then no second of the run carries more than 20
   sends (asserted on the attempts' times).
7. Given a person the channel cannot reach, then `skipped`; given a send that fails finally, then
   `failed` with the provider's class, listed by the failures read.
8. Given an operator without `broadcasts:manage`, or a send without step-up, then refused.
9. Given an audience key no composed module declares, then the draft cannot be saved.
10. Given the worker restarted in the middle of a fan-out, then nobody is sent to twice and nobody
    is missed (the page cursor and a dedupe key per person and broadcast).

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; scenario documents.
- [ ] 🔒 The capability's grant is stated; the permission test lists it; every send is audited
      with the audience's key and its count.
- [ ] #1385 is updated: what of it this delivers, and what stays an idea (a gateway's own bulk
      kinds, a schedule a person can cancel after it started).
- [ ] A `migration` upgrade note. Full gate green; no AI trace.

**Test notes:** AC10 kills the job between two pages. AC6 measures; it does not sleep and hope.

**Risks / edge cases:** Which class a product's announcement is, is the operator's legal question
and not the engine's; the form makes the operator choose, with no default (Q81.4). An audience of
every user on a metered channel is a bill: the estimate is shown before the send, and the standing
policy's two alerts apply.

---

### T81.18 — A count and a lock a module can call `effort:S` · deps: T81.1

**Goal / why:** "Fifteen messages a minute for this person" and "one answer at a time for this
person" are two lines in a module when the kernel offers them, and a hand-rolled Redis script in
every project when it does not.

**Personas:** 👨‍💻 DX · 🔒 Security · 🧪 QA

**Current state:** `countAndCheck(key, { limit, windowSeconds, expectedInstances, failClosed })`
(`src/services/security/degradable-counter.ts:121`) is a fixed-window counter with a local fallback,
written for the sign-in doors and not exported for a module. No lock exists but PostgreSQL advisory
locks used ad hoc (`src/services/authz/guards.ts:204`).

**Target state:** `limitsApi` (`src/modules/kernel/public/limits.ts`), documented in step 4 of
the project guide:

```ts
/** Count one, and say whether it is within the limit. Keys begin with the module's id. */
limitsApi.hit(key: string, rule: { limit: number; windowSeconds: number }):
  Promise<{ allowed: boolean; remaining: number; retryAfterSeconds: number }>;

/** Run `work` while holding `key`; refuse at once when somebody holds it. */
limitsApi.withLock<T>(key: string, options: { ttlMs: number }, work: () => Promise<T>): Promise<T>;

/** For work that outlives a request: a lock a job takes over, extends and releases. */
limitsApi.acquire(key: string, options: { ttlMs: number }): Promise<LockHandle | null>;
interface LockHandle { readonly token: string; extend(ttlMs: number): Promise<boolean>; release(): Promise<void>; }
limitsApi.resume(key: string, token: string): LockHandle;
```

- A lock is `SET key token NX PX ttl`; release and extend compare the token in a script, so one
  holder cannot release another's. A lock always has a lifetime: a holder that died frees it.
- `withLock` throws `LockBusyError`, which a route turns into 409 with the module's own key.
- A helper `tooManyRequests(result, messageKey)` builds the 429 with `Retry-After`.
- Redis unreachable: `hit` follows `countAndCheck`'s rule (`failClosed` is an option, default
  open); a lock is refused (`limits.unavailable`), because a lock that cannot be taken is not held.

**Affected files (likely):** `src/services/limits/{lock,limits}.ts` (new),
`src/modules/kernel/public/limits.ts` (new), `test/integration/limits-api.test.ts` (new),
`docs/building-a-project.md`, `docs/extension-points.md`,
`test/fixtures/modules/metered-lookup/lookup.service.ts` (one streamed answer at a time).

**Sub-tasks:**

- [ ] `hit` over the existing counter.
- [ ] The lock, its two scripts, the handle a job resumes.
- [ ] The guide; the reference module uses both.

**Acceptance Criteria (AC):**

1. Given a rule of 3 in 60 seconds, then the fourth `hit` is refused with a `retryAfterSeconds`
   no greater than 60, and another key is unaffected.
2. Given two concurrent `withLock` calls for one key, then one runs and the other gets
   `LockBusyError`; after the first ends, a third runs.
3. Given a holder that never releases, then the key is free after its lifetime.
4. Given a handle acquired in one process and resumed by its token in another, then the second
   extends and releases it; a wrong token does neither.
5. Given a lock whose lifetime ran out and was taken by somebody else, then the first holder's
   `release` leaves the second's lock in place.
6. Given the reference module, then a second streamed lookup by one person while the first runs is
   409 with the module's key, and one by another person is served.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests on a real Redis.
- [ ] `limitsApi` is in the extension-point catalogue as `experimental`.
- [ ] Full gate green; no AI trace.

**Test notes:** AC5 is the property a naive `DEL` gets wrong; write it first and watch it fail
against a `DEL`.

**Risks / edge cases:** This is a lock on one Redis, good for "do not start two"; it is not a
guarantee across a failover, and the documentation says a module must not hang money on it: the
wallet's idempotency key is what makes a charge happen once.

---

### T81.19 — Five closed lists, opened `effort:M` · deps: T81.1

**Goal / why:** Each of these stops a project's module at a kernel file. None is a design; each is
a list that was closed before modules existed.

**Personas:** 👨‍💻 DX · 🎨 Admin experience · 🗄️ Data · 🧪 QA

**Current state:**

1. `recordAudit`'s `action` is `AuditActionValue`, the kernel's registry or `bulk.*`
   (`audit.service.ts:530`).
2. A report's `cachePolicy.dataset` is one of `orders`, `inventory`, `notifications`, `prices`,
   and its `category` one of five (`src/services/reports/types.ts:36,179`).
3. A dashboard widget's `category` is one of a fixed list
   (`src/services/dashboard/widgets/types.ts:22`).
4. An upload's intent kind and policy key are kernel constants (`ASSET_INTENT_KIND`, `POLICY_KEY`,
   `src/services/media/`), so a module cannot accept a person's file for a record of its own.
5. The operator's user list matches `q` against email and names
   (`src/repositories/user/user.repository.ts:148`); the phone is not searched.

**Target state:**

1. A contribution `auditActions`: `defineAuditAction({ key: "<unit>.<subject>.<verb>", label })`,
   and `recordAudit` accepts a composed action. An action nobody declared is still a compile error
   for the kernel's own, and a refusal at run time for a module's.
2. Contributions `reportDatasets` (a key, and how a closed period is invalidated: `append_only`
   with the reason, or `epoch`, with the function that bumps it) and `reportCategories`.
3. A contribution `widgetCategories`.
4. Contributions `uploadPolicies` and `assetIntents`: a module declares a policy (types, sizes,
   private or public, how many) and an intent (`<unit>_<record>`), and calls `acceptUpload` and
   `assetReferenceRefusal` with them. The four existing ones are contributed the same way.
5. `q` also matches a phone number: digits only, compared against the stored form by suffix of at
   least four digits; the admin search provider for users does the same.

**Affected files (likely):** `src/services/audit/{audit.service,define}.ts`,
`src/services/reports/{types,define}.ts`, `src/services/dashboard/widgets/{types,define}.ts`,
`src/services/media/{asset-intent,policy-defaults,define}.ts`,
`src/repositories/user/user.repository.ts`, `src/services/admin-search/users.search.ts`,
`src/modules/{contributions,composition}.ts`, `docs/extension-points.md`,
`docs/building-a-project.md`, `test/fixtures/modules/metered-lookup/` (an audit action and a
report).

**Sub-tasks:**

- [ ] One contribution per list, each with its contract test and catalogue entry.
- [ ] The kernel's and the modules' existing entries contributed, with no change to what they are.
- [ ] The phone in the two user searches.
- [ ] The reference module records an audit action and contributes a report on a dataset of its
      own; the guide's steps 5 and 13 say how.

**Acceptance Criteria (AC):**

1. Given a module's declared audit action, then `recordAudit` writes it and
   `GET /admin/audit-logs?action=` finds it; an undeclared one is refused and logged, and never
   throws into the caller.
2. Given a module's report on its own dataset, then it runs, is cached, and a closed period is
   invalidated as the dataset says.
3. Given a module's upload policy and intent, then a person uploads a file for the module's
   record, a file of a type the policy refuses is 422, and an asset uploaded for one record cannot
   be attached to another.
4. Given a key two units declare in any of the five lists, then the composition is refused.
5. Given `q=4567` on an instance with a user whose phone ends in 4567, then the list answers that
   user; given three digits, then the phone is not matched.
6. Given every existing audit, report, widget and upload test, then it passes unedited.
7. Given an operator of one organisation, then the phone search does not reach another's users.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; five catalogue entries, each `experimental`.
- [ ] No existing key changes: the audit registry's values, the dataset names, the policy keys are
      asserted equal before and after.
- [ ] Full gate green; no AI trace.

**Test notes:** One contract test file per list, each with a probe.

**Risks / edge cases:** Opening the audit registry must not bring back the defect #1071 closed
(actions written that nothing declares): the run-time refusal is the guard, and its test is
sabotage-verified.

---

### T81.20 — Deactivating somebody who outranks you `effort:S` · deps: T81.1

**Goal / why:** An operator who may block customers must not be able to block the instance's
owner; and what one permission closes, the same permission should open.

**Personas:** 🔒 Security · 🎨 Admin experience · 🧪 QA

**Current state:** `deactivateUserForAdmin` (`src/services/user/admin-user.service.ts:508`) refuses
the actor's own account, the last active administrator and the last holder of the instance grant.
It makes no rank check; `assertMayDemote` (`:494`, on `assertOutranks`) exists in the same file and
is not called here. `POST /admin/users/:id/deactivate` asks for `users.block` and
`POST /admin/users/:id/activate` for `users.edit` (`src/routes/admin/users.routes.ts:278,303`). The
bulk action runs the same service.

**Target state:** Deactivating and reactivating an account that holds any operator role requires
the actor to outrank it (`assertOutranks`), on the single route and in the bulk action; a customer's
account is unchanged. Reactivating is guarded by `users.block` as well as by what it asks today,
for one release, with an upgrade note, and then by `users.block` alone (Q81.5 asks whether the
owner wants that second step).

**Affected files (likely):** `src/services/user/admin-user.service.ts`,
`src/services/admin-bulk/users.bulk.ts`, `src/routes/admin/users.routes.ts`,
`docs/upgrade-notes/`, `test/endpoint/admin-users/`.

**Sub-tasks:**

- [ ] The rank check on both acts, single and bulk.
- [ ] The permission on reactivate; the upgrade note.

**Acceptance Criteria (AC):**

1. Given an operator with `users.block` and a lower rank than the target, then deactivating the
   target is 403 with the rank refusal's existing key, and the target's sessions are untouched.
2. Given the same through the bulk action, then that row fails with the same key and the others
   succeed.
3. Given an operator who outranks the target, then it works as today.
4. Given a customer as the target, then it works as today for anybody holding `users.block`.
5. Given the last-administrator and self refusals, then they answer as today.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; the scenario documents of the two routes updated.
- [ ] 🔒 Sabotage-verified: remove the check, watch AC1 and AC2 fail.
- [ ] Full gate green; no AI trace.

**Test notes:** Endpoint tests with three operators of three ranks.

**Risks / edge cases:** An instance where a low-ranked operator has been deactivating senior ones
on purpose changes behaviour: the upgrade note says so.

---

### T81.21 — How long a session lasts, as the instance's settings `effort:S` · deps: T81.1

**Goal / why:** How long a person stays signed in is a product's decision, and today it is two
environment values with no upper bound: a refresh token slides for as long as it is used. A product
that says "a session is good for seven days" cannot say it in the panel, and no instance can say
"signed out after N days whatever the activity".

**Personas:** 🔒 Security · ⚙️ DevOps · 🧪 QA

**Current state:** `ACCESS_TOKEN_TTL` (15 minutes) and `REFRESH_TOKEN_TTL` (30 days) are read from
the environment. The refresh lifetime is sliding: each rotation issues a token good for the full
lifetime again, and a session family has no absolute end. T81.1 records the exact lines.

**Target state:**

- Two settings in the `auth` group, each with bounds refused at save as the sign-in code's are
  (`settings.value_out_of_bounds`): `auth_session_idle_days` (how long an unused session lasts;
  default: what `REFRESH_TOKEN_TTL` gives today, so nothing changes on upgrade) and
  `auth_session_max_days` (the longest a session lasts whatever the activity; default `0`, which
  means no absolute end, as today).
- A session family records when it began. A rotation issues a token that expires at the earlier of
  "idle days from now" and "max days from the family's start". A refresh past the absolute end is
  refused with the key a lapsed session has, and the family is closed.
- The environment values stay as the fallback for an instance that never saved the settings, and
  as the access token's lifetime, which is not a product decision.
- Both settings are denied per organisation, for the reason the other sign-in settings are
  (`SIGN_IN_IS_INSTANCE_WIDE`).
- `GET /auth/config` says neither: how long a session lasts is not a client's to plan around.

**Affected files (likely):** `src/services/settings/auth-settings.ts`,
`src/services/settings/setting-specs.ts`, `src/services/settings/setting-overrides.ts`, the refresh
token service and its repository, one migration (a nullable `family_started_at`, backfilled by the
row's own creation time where a family has one row), `docs/upgrade-notes/`.

**Sub-tasks:**

- [ ] The two settings, their bounds and their denial per organisation.
- [ ] The family's start, and the expiry computed from both.
- [ ] The refusal past the absolute end.

**Acceptance Criteria (AC):**

1. Given no setting saved, then a session lasts exactly as it did before this task.
2. Given `auth_session_idle_days = 7`, then a session unused for seven days is refused, and one
   used on the sixth day is good for seven more.
3. Given `auth_session_max_days = 30`, then a session refreshed every day is refused on the
   thirty-first, and the refusal closes the family.
4. Given a value outside the bounds, or an idle lifetime longer than a non-zero maximum, then the
   save is refused and nothing changes.
5. Given a session issued before the upgrade, then it is held to the maximum from its own start,
   not from the upgrade.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests with a controlled clock.
- [ ] 🔒 The absolute end is sabotage-verified: with it removed, AC3 fails.
- [ ] Upgrade note; full gate green; no AI trace.

**Test notes:** Time is the whole subject: no test sleeps.

**Risks / edge cases:** A setting read on every refresh is a query on a hot path; it is read
through the settings cache the other sign-in settings use.

---

### T81.22 — Google's identity as one of the outside identities `effort:M` · deps: T81.12

**Goal / why:** T81.11 makes outside identities a table with a provider column. Google sign-in,
built before it, has a table and a code path of its own. Left so, the core has two answers to
"which account is this outside person", and every later rule (linking, merging, unlinking) is
written twice or, worse, once.

**Personas:** 🔒 Security · 🌐 API · 🧪 QA · ⚙️ DevOps

**Current state:** `GoogleIdentity` and the Google sign-in door are as M80 left them; T81.11 leaves
them alone and T81.12 gives `GoogleIdentity` its merge decision as one more model.

**Target state:**

- A `google` identity provider, contributed by the kernel through T81.11's own contract, with the
  subject Google gives (`sub`).
- The Google door calls `identityApi.signIn` like any other provider's: one path for finding,
  creating, linking and refusing.
- A migration in two releases, by `docs/migrations.md`: this task copies every `GoogleIdentity` row
  into `ExternalIdentity` and reads from the new table; the old table is kept, unread, and dropped
  by a contract migration in the release after, so a rollback to the previous release still signs
  people in.
- What `GoogleIdentity` owed the registries (personal data, export section, erasure, merge) is
  owed by `ExternalIdentity` already; the export shows a Google link where it showed one before.
- The API's shapes do not change: `POST /auth/google` answers what it answered.

**Affected files (likely):** the Google sign-in service and its repository,
`src/services/identity/` (T81.11's), one expand migration and its upgrade note, the personal-data
and export registries, `docs/api-versioning.md` (no entry expected; the check says so).

**Sub-tasks:**

- [ ] The `google` provider on T81.11's contract.
- [ ] The door on `identityApi.signIn`.
- [ ] The copy migration, idempotent, and the read switched.
- [ ] The contract migration filed as its own issue for the next release.

**Acceptance Criteria (AC):**

1. Given an account that signed in with Google before the upgrade, then it signs in after it, to
   the same account, with no step of its own.
2. Given the upgrade run twice, then one `ExternalIdentity` row per Google identity.
3. Given the previous release's code on the upgraded database (`rollback_test`), then a Google
   sign-in still works.
4. Given a Google account whose email belongs to another account, then the answer is what it was
   before this task, byte for byte.
5. Given a personal-data export and an erasure, then the Google link appears in the first and is
   gone after the second, as before.
6. Given `spec:diff`, then no change.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; the existing Google sign-in suite passes unchanged.
- [ ] `upgrade_test` and `rollback_test` green in the pipeline.
- [ ] Full gate green; no AI trace.

**Test notes:** The existing suite is the specification: it is not edited to pass.

**Risks / edge cases:** Sign-in is the one door an instance cannot have broken. The copy keeps the
old table readable for one release for that reason, and the task is last in its group so that
T81.11 and T81.12 have been exercised first.

---

## 🔔 Notifications sweep

- **New, to a person:** a payment's receipt approved, and refused with a reason (T81.8); a
  password changed (T81.14).
- **New, to ops:** a receipt waiting for review, and a confirmation whose amount did not match
  (T81.8); a stored channel whose provider is gone (T81.15); a chat update that failed for the last
  time (T81.16); a broadcast finished, to the operator who sent it (T81.17).
- **A new way to be told:** the `chat` kind (T81.15), and the inbox over the real-time layer with
  resumption (T81.5).
- **Deliberately none:** an identity linked or an account absorbed (audited; a module that wants
  to tell the person does, from `kernel.user.absorbed`); a service client's key created or revoked
  (audited; an operator did it); a stream opened or closed; a top-up started (the payment's own
  notices cover it).

## Candidate ideas (decided by the owner, 2026-10-12)

Two became tasks; one was folded into a task; five are set aside, each with what would bring it
back. None is owed.

- **IDEA-81.1: Wallet amounts as 64-bit integers** — **deferred.** A rewrite of the ledger's
  tables and a change of every amount in the API from a number to a string. A balance tops out at
  2,147,483,647 minor units; T81.10 refuses a movement before it overflows, with a key. Back when a
  project's real balances approach the limit.
- **IDEA-81.2: An absolute lifetime for a session** — approved → **T81.21**.
- **IDEA-81.3: A session for a person, issued to a service client that vouches for them** —
  **deferred.** Needed only for a bot that runs outside the instance, which D81.8 decided against.
- **IDEA-81.4: A conversational generation port in the kernel** — **deferred.** D81.12: the first
  conversation is a project's module. Back when a second project wants one, with the first as the
  evidence of what the port must be.
- **IDEA-81.5: Frames from the client on a WebSocket topic** — **deferred.** D81.2: a client
  speaks by HTTP. Back when a project has two people in one conversation and needs typing or
  presence.
- **IDEA-81.6: An optional dependency between modules** — **deferred.** D81.4: `payments` depends
  on `wallet`. Back when a module is asked for without the one it adds to.
- **IDEA-81.7: Google's identity as one of the outside identities** — approved → **T81.22**.
- **IDEA-81.8: A payment provider for a messenger's in-app invoice** — folded into **T81.16**: it
  is a part of the `chat-bots` module (D81.13), not a later addition to the kernel.

---

## Risks & open questions

**The questions, as the owner answered them (2026-10-12).** Each was answered as this breakdown
was written, except Q81.7.

- **Q81.1 — Is the bot a module inside the instance, or a program outside it?** Written to:
  inside (D81.8, T81.16). Outside keeps a bot that already exists in another language, and costs
  IDEA-81.3 (a key that can become any person, the largest security surface on this list) plus a
  second deployment. Changes: T81.16 shrinks to the provider; IDEA-81.3 becomes a task after
  T81.13.
- **Q81.2 — When a phone proves two accounts are one person, do they merge?** Written to: yes, by
  absorption, behind a setting that is off by default (T81.12). The alternative is to refuse the
  link (`held_by_other`) and keep two accounts: no L task, and a person with a balance in each.
  Changes: T81.12 is dropped or deferred.
- **Q81.3 — `payments` depends on `wallet`?** Written to: yes (D81.4). The alternative is
  IDEA-81.6 first. Changes: T81.7's manifest and one more task.
- **Q81.4 — Is a broadcast in this milestone, and what is an operator's announcement in a bot:
  service or marketing?** Written to: in, last of its group, and the operator chooses the class
  per broadcast with no default (T81.17). Changes: T81.17 moves to a later milestone.
- **Q81.5 — Should reactivating an account ask for `users.block` alone, after one release of
  asking for both?** Written to: yes (T81.20).
- **Q81.6 — The audit trail is kept for ever, on purpose** (`src/services/retention/policy.ts:342`:
  "an audit trail with a purge job is an audit trail an attacker can wait out"). A product that
  wants "the last sixty days of activity" gets it as a filter on a read. Written to: unchanged.
- **Q81.7 — Does the core ship the bot-API provider, or does the first project?** **Answered:
  neither. A module of its own, `chat-bots`, in this repository and composed only where an instance
  names it (D81.13, T81.16).** One module for the messengers that share the shape; a project's
  module depends on it.
- **Q81.8 — Is a conversation with a model a kernel service?** Written to: no, the project's
  module (D81.12, IDEA-81.4).
- **Q81.9 — Does a service client belong to the instance or to an organisation?** Written to: the
  instance (T81.13). An organisation-owned client needs the scope question answered for every
  `service` route.

**Risks.**

1. **Scope.** Twenty-two tasks. The order in "What a project needs first" lets a project start on
   T81.6's reference module while the rest lands; T81.12, T81.13 and T81.17 can each slip to a
   later milestone without blocking the others.
2. **The real-time layer is new ground for this code base**: the first raw-socket response, the
   first Lua script, the first long-lived connection under a deploy. T81.1's characterisation
   tests are there to find out before T81.3 is built on an assumption.
3. **Two modules are extracted in two milestones running** (wallet in M80, payments here). T80.2's
   upgrade test and `deps:check` rules are the template; the risk is the entanglement with orders
   that T81.1's import list measures.
4. **A messenger's API was not read for this breakdown.** T81.16 begins by reading it.
5. **Classifying every model for a merge** (T81.12) is wide, and the default a tired lane reaches
   for is `moves`. The DoD forbids a default.
6. **Not verified by running anything:** every finding of the recap was read in the code, none was
   exercised. T81.1 says which four matter most.
