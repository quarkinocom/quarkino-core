# D-008 — Real-time delivery and services for a second product

- **Status:** accepted. D81.1–D81.13 were approved by the owner with the M81 breakdown on 2026-10-12.
- **Author:** Quarkino Core maintainers
- **Date:** 2026-10-12
- **Issue:** #1386 · **Milestone:** M81, T81.1
- **Breakdown:** `docs/milestones/M81-real-time-and-services-for-a-second-product.md` keeps the
  sources, the design of the real-time layer and the task list. This document keeps the decisions,
  the evidence on the day work started, and the task that implements each.

## The question

After M80 the core serves a shop, a content site, and an app whose users hold a prepaid balance. A
second product is to run on it: an assistant a person reaches from a web dashboard and from a bot
inside a messenger, with one account and one balance behind both, sold as packages paid for through
a bank gateway, by a card transfer an operator approves, and through the messenger's own invoice.
What does the core owe such a product, and what stays the product's own module?

Evidence is marked **[measured]** (this repository at `2673552f`, the branch `p1/m81`, cut from
`main` at `5bedc972` after M80 merged), **[cited]** (a linked source), or **[inference]**. The
breakdown was written against `baecf79d`, from reading; nothing in it had been run.

## Findings, re-measured

| #   | Finding                                                            | Evidence **[measured]**                                                                                                                                                                                                                                                                                                  | Still holds | Removed by     |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- | -------------- |
| 1   | An answer cannot arrive as it is produced                          | the one live transport is the inbox WebSocket, hidden from the API document (`src/routes/account/me-dashboard.routes.ts:82`), fed by pub/sub with a Redis connection per socket (`src/services/notifications/inbox-stream.ts:46`, `:63`); no `text/event-stream` under `src/`                                            | yes         | T81.2–T81.6    |
| 2   | Taking a payment is a part of the shop                             | providers registered by `commerce` (`src/modules/commerce/providers.ts:18`); tables in `prisma/schema/payments/payments.prisma`; the return route at `src/routes/checkout/checkout.routes.ts:268`; what a settlement does is an `if` over two values (`src/services/payments/payment-settlement.service.ts:196`, `:208`) | yes         | T81.7, T81.8   |
| 2b  | The offline flow knows an order only                               | `src/services/payments/offline-payment.service.ts:153`, `:280`, `:318`, `:323`, `:349`                                                                                                                                                                                                                                   | yes         | T81.8          |
| 3   | A top-up product cannot be bought with money the instance takes    | credited only by a store's receipt (`confirmTopUp`, `src/services/wallet/wallet-top-up.service.ts:389`); `TopUpPaymentSession` has a `clientSecret` and no redirect (`src/modules/wallet/public/points.ts:92`)                                                                                                           | yes         | T81.9, T81.10  |
| 4   | An account is an email address or a phone number, and nothing else | `src/services/auth/required-identifiers.ts:24`; `GoogleIdentity` has no provider column (`prisma/schema/kernel/identity.prisma:538`); `SIGN_IN_METHODS` is closed (`src/services/settings/auth-settings.ts:56`)                                                                                                          | yes         | T81.11, T81.12 |
| 5   | Nothing that is not a person can call the API                      | `RequestActor.kind` is `ADMIN \| CUSTOMER \| SYSTEM \| IMPERSONATED` (`src/lib/request-context.ts:50`)                                                                                                                                                                                                                   | yes         | T81.13         |
| 6   | A module cannot add a way of reaching a person                     | `CHANNEL_KINDS` (`src/services/notifications/channels/kinds.ts:27`, and a second copy at `src/models/notifications/notification.schemas.ts:57`); `enum ChannelType` (`prisma/schema/kernel/notifications.prisma:64`); providers registered by name (`src/services/notifications/providers/registry.ts:137-142`)          | yes         | T81.15, T81.17 |
| 7   | A customer cannot have a password                                  | `passwordHash` is written by `admin-user.service.ts`, `admin-auth.service.ts` and `admin-password-reset.service.ts` only                                                                                                                                                                                                 | yes         | T81.14         |
| 8   | Lists a module meets are closed                                    | `AuditActionValue` (`src/services/audit/audit.service.ts:530`); `REPORT_CATEGORIES` and `REPORT_DATASETS` (`src/services/reports/types.ts:36`, `:179`); the user list searches email and names (`src/repositories/user/user.repository.ts:150-152`)                                                                      | yes         | T81.19         |
| 9   | A module has no lock and no counter it is told to use              | `countAndCheck` exists (`src/services/security/degradable-counter.ts:121`) and is exported by no module's public entry                                                                                                                                                                                                   | yes         | T81.18         |
| —   | `deactivateUserForAdmin` has no rank check                         | `src/services/user/admin-user.service.ts:508`                                                                                                                                                                                                                                                                            | yes         | T81.20         |
| —   | Session lifetimes are environment values                           | `src/config/env.schema.ts:71-72`                                                                                                                                                                                                                                                                                         | yes         | T81.21         |

Two line numbers moved since the breakdown (`me-dashboard.routes.ts` 81 → 82, `request-context.ts`
47 → 50). No finding fell.

### The four points the breakdown had not run

**A hijacked reply streams [measured].** `test/integration/raw-stream-response.test.ts`, on the
application as `buildApp()` makes it, listening on a port: a handler that calls `reply.hijack()` and
writes three chunks to `reply.raw` delivers three separate reads to a `fetch` client, each before
the server wrote the next. No global hook joins or rewrites them.

**`app.close()` and an open response [measured], and narrower than assumed.** The same file: a
`preClose` hook runs before anything is waited for, and `close()` does not return while a hijacked
response is open. It also does not return once the response has **ended**: the socket was busy when
Fastify swept the idle connections, it is a keep-alive socket afterwards, and the server waits for
the client to release it. `close()` returned when the socket was destroyed. **T81.4's scope is
corrected:** on shutdown the transport ends each response **and destroys its socket** (or answers
`Connection: close` from the start); ending alone would hold every deploy for the keep-alive
timeout. `SHUTDOWN_GRACE_SECONDS` is not in `src/` today; T81.4 adds it.

**A free-amount deposit under `payments_default_provider = offline` [measured].**
`test/integration/offline-deposit-is-not-credited.test.ts` (renamed `offline-deposit-is-credited-once.test.ts` when T81.8 reversed it): the deposit answers 201 with an empty
session (no secret, no redirect, no instructions), a `PENDING` transaction with
`relatedType = "wallet_deposit"` is written, an operator's `POST
/admin/payments/transactions/{id}/confirm` answers 200 and marks it `CONFIRMED`, and the deposit
stays `PENDING` with the wallet at zero. The money is recorded as received and the person has none
of it. As the breakdown said; T81.8's scope stands.

**An amount past 2^31−1 [measured].** `test/endpoint/wallet/amount-ceiling.test.ts`: a credit that
takes a balance to exactly 2,147,483,647 succeeds; one more unit answers **500 `error.internal`**;
and an `amountMinor` of 2,147,483,648 passes the route's schema and answers the same 500. T81.10
replaces both with a refusal that has a key, and owes the schema a maximum.

## Who imports payments (T81.7's map)

`src/services/payments/**` and `src/repositories/commerce/payment-*.ts`, tests excluded
**[measured]**. By owner:

- **`commerce` (moves with payments or calls its public entry):**
  `src/controllers/payments/{offline-payment,payment-link,payment-method,payment-return}.controller.ts`,
  `src/controllers/webhooks/payment-webhook.controller.ts`,
  `src/routes/admin/{payment-methods,payment-transactions}.routes.ts`,
  `src/routes/checkout/checkout.routes.ts`, `src/modules/commerce/{domain,providers,slots}.ts`.
- **`commerce`, staying in commerce and importing the new module's public entry:**
  `src/controllers/order/admin-order.controller.ts`, `src/models/order/order.mappers.ts`,
  `src/routes/admin/orders.routes.ts`, `src/routes/account/me-memberships.routes.ts`,
  `src/services/checkout/{payment,stripe-webhook}.service.ts`,
  `src/services/membership/mandate.service.ts`, `src/services/order/refund-claim.ts`.
- **The kernel: none.** `src/services/wallet/wallet-deposit.service.ts` names the path in a comment
  and imports nothing from it; the wallet reaches payments only through its own
  `wallet.topUp.payment` point.

So T81.7 moves a subtree that only `commerce` reads, as T80.2 did for the wallet.

## Who reads the channel lists (T81.15's map)

**`ChannelType`** (the database enum), generated code excluded **[measured]**:
`src/models/notifications/notification.schemas.ts`,
`src/repositories/notifications/notification.repository.ts`,
`src/services/notifications/{channel-admin.service,notify}.ts`,
`src/services/notifications/channels/{identity,kinds}.ts`,
`src/services/notifications/events/define.ts`,
`src/services/notifications/providers/{registry,types}.ts`. All kernel.

**`CHANNEL_KINDS`**: `src/services/notifications/channels/kinds.ts` (the definition),
`src/models/notifications/notification.schemas.ts` (a second literal copy),
`src/models/account/notification-preferences.schemas.ts`,
`src/services/account/notification-preferences.service.ts`,
`src/services/notifications/marketing-opt-out.service.ts`,
`src/services/notifications/providers/registry.ts`,
`src/services/reports/definitions/notification.reports.ts`. All kernel. Each is a place T81.15 must
reach when a kind is added, and the second copy is a place where the two can disagree.

## The decisions

| #      | Decision                                                                                                                                              | Implemented by |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| D81.1  | Real-time is a kernel service with one log (a Redis Stream per topic, an offset this layer assigns, an epoch) and one hub per API process             | T81.2, T81.3   |
| D81.2  | Two transports, one contract; what a client sends goes by ordinary HTTP routes. A kind may later declare what it accepts, as an addition              | T81.3, T81.5   |
| D81.3  | What takes long is produced in the worker; the topic outlives every connection                                                                        | T81.6          |
| D81.4  | Payments become their own module, `payments`, which `commerce` brings and which depends on `wallet`                                                   | T81.7          |
| D81.5  | What a payment is for is a registry of payable kinds                                                                                                  | T81.8          |
| D81.6  | One settle, and it compares the amount and the currency                                                                                               | T81.8          |
| D81.7  | A top-up product has a price and a credit, each in its own currency, and one or more ways of being sold                                               | T81.9          |
| D81.8  | A messenger bot runs inside the instance, not as an outside client that acts for people                                                               | T81.16         |
| D81.9  | Outside identities are a table with a provider column, and a provider is a contribution; Google's becomes one of them                                 | T81.11, T81.22 |
| D81.10 | Two accounts of one person become one by absorption, never by sharing; a model that says nothing about a merge does not compose                       | T81.12         |
| D81.11 | A service client is a principal of its own kind: never a user with a flag, never on `/me` or `/admin`                                                 | T81.13         |
| D81.12 | The conversation, the model catalogue and the model vendor are the product's module                                                                   | (none here)    |
| D81.13 | Talking to a messenger's bot API is a module of its own, `chat-bots`; the kernel's part is a channel provider, a chat kind, an identity and a payment | T81.15, T81.16 |

The reasons, the options rejected and the owner's answers to Q81.1–Q81.9 are in the breakdown and
are not restated.

## The sources, re-read

Re-read on 2026-10-12 **[cited]**; the breakdown's other sources were read the same day for the
breakdown and are not repeated here.

- **Vercel AI SDK, _Chatbot Resume Streams_** (<https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-resume-streams>),
  which the breakdown had from a search's summary only. It says what was quoted: the stream is kept
  in Redis by an id the application persists per chat, and a later `GET` re-attaches. On stopping:
  "In a resumable stream setup, client-side aborts are treated as disconnects", so a stop needs an
  endpoint of its own that cancels the work. That is D81.3 and T81.6's `requestStop`.
- **Ably, _AI chat stream resumption_** (<https://ably.com/blog/ai-chat-stream-resumption>), a
  vendor's critique: the SDK's resumption serves one device, leaves the stop, the session's
  authorisation and a Redis failure to the application, and leans on a primitive of one framework.
  The first three are what D81.1 and D81.3 own here: several connections read one topic, a kind
  declares its audience, and a publish that cannot reach Redis does not fail its caller.
- **Redis, _Streams_** (<https://redis.io/docs/latest/develop/data-types/streams/>): an id may be
  supplied by the caller and "the command will not accept an ID equal or smaller than a previous
  one", which is what lets the layer use its own counter as the id; a range may be read exclusively
  with the `(` prefix; trimming with `MAXLEN ~` is approximate. The page read does not say by how
  much; T81.2's AC4 is written to "a small multiple" and measures it.
