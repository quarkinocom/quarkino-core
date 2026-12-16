# D-007 — Services for app back ends: the wallet as a module, sign-in by code, token sessions, error keys

- **Status:** accepted. D80.1–D80.7 were approved by the owner with the M80 breakdown on 2026-10-10.
- **Author:** Quarkino Core maintainers
- **Date:** 2026-10-10
- **Issue:** #1357 · **Milestone:** M80, T80.1
- **Breakdown:** `docs/milestones/M80-services-for-app-back-ends.md` keeps the sources and the task
  list. This document keeps the decisions, the evidence on the day work started, and the task that
  implements each.

## The question

1.0.0 serves a content site and a shop, to a browser. The first custom project built on the core is
a native mobile app: its users sign in with a phone number, hold a prepaid balance, and spend it on
metered services that the project's own module provides. What does the core owe such a project, and
what stays the project's own?

Evidence is marked **[measured]** (this repository at `a437f810`, tag `v1.0.0`; `src/` is identical
at `41307868`, where the breakdown was written), **[cited]** (a linked source, in the breakdown), or
**[inference]**.

## Findings, re-measured

| #   | Finding                                                                            | Evidence **[measured]**                                                                                                                                                                                            | Still holds                                        | Removed by |
| --- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- | ---------- |
| 1   | The wallet lives inside `commerce`                                                 | routes mounted at `src/modules/commerce/module.ts:98` (`/me/wallets`) and `:161` (`/admin/wallets`); schema in `prisma/schema/commerce/wallet.prisma`; repository `src/repositories/commerce/wallet.repository.ts` | yes                                                | T80.2      |
| 1b  | Entry kinds are a closed enum of six                                               | `prisma/schema/commerce/wallet.prisma:34` (`enum WalletEntryKind`)                                                                                                                                                 | yes                                                | T80.3      |
| 2   | A code signs in an email address only; length, lifetime and attempts are constants | `src/config/constants.ts:6` (`OTP_CODE_LENGTH = 6`), `:7` (`OTP_EXPIRY_MINUTES = 10`), `:10` (`OTP_MAX_VERIFY_ATTEMPTS = 5`); `src/services/settings/auth-settings.ts:207` (`channels: ["email"]`)                 | yes                                                | T80.9      |
| 3   | The only SMS provider is Twilio, and the channel sends rendered text               | `src/services/notifications/providers/sms-twilio.provider.ts` is the only `sms-*` provider                                                                                                                         | yes                                                | T80.10     |
| 4   | A session **leaves** the server only as cookies                                    | `setAuthCookies`, `src/utils/cookies.ts:35`; OpenAPI declares `cookieAuth` alone, `src/plugins/swagger.plugin.ts:385`                                                                                              | yes, and narrower than written: see "Bearer" below | T80.11     |
| 5   | The error envelope carries a class code, not the precise key                       | `src/plugins/errorHandler.plugin.ts:377-379`: `{ error: { code, message, details? } }`                                                                                                                             | yes                                                | T80.6      |
| 6   | Nothing knows the client's version                                                 | no match for a client-version header anywhere under `src/`                                                                                                                                                         | yes                                                | T80.12     |

### The two points the breakdown had not run

**Bearer [measured].** `test/endpoint/auth/bearer-access-token.test.ts`: a valid access token sent
as `Authorization: Bearer`, with no cookie, is **accepted** by `GET /auth/me` (200). `@fastify/jwt`
is registered with a cookie name and without `onlyCookie` (`src/plugins/auth.plugin.ts:326-332`), so
it reads the header first and the cookie second. Two consequences:

- A forged token in the header is refused (401), and a malformed header is **not** rescued by a
  valid cookie in the same request (401). The header wins.
- **T80.11's scope is corrected.** Reading a Bearer token is not work to do; it works, undocumented
  and, until this test, unheld. What T80.11 owes is the other direction and the contract: handing
  the token pair to a client that asked for it (D80.5), accepting the refresh token outside a
  cookie, the device binding, and declaring `bearerAuth` in the OpenAPI document. The test stays as
  the guard against a later `onlyCookie: true`.

**Zero-decimal currency [measured].** `test/endpoint/wallet/zero-decimal-currency.test.ts`: a
wallet in a currency whose `minorUnit` is 0 is credited 50 000, holds 12 001, settles it, places and
releases a hold of 1, and `/me/wallets/{id}` answers every amount as the integer written
(balance 37 999, nothing held, not drifted). The wallet path does no scaling by `minorUnit`; amounts
are integers of the minor unit from the request to the row and back. **[inference]** Display
formatting (`wallet-notify.ts`, the currency's own formatter) is where `minorUnit` is read, and that
is the currency module's tested concern, not the ledger's.

## Who imports the wallet

`rg "commerce/wallet|wallet.repository|wallet-deposit|wallet.service" src`, tests excluded
**[measured]**. Every importer is owned by `commerce`; **none is in the kernel**, so T80.2 moves a
closed set.

| Group                   | Files                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | After T80.2                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| The wallet itself       | `src/repositories/commerce/wallet.repository.ts`, `wallet-deposit.repository.ts`; `src/services/commerce/wallet/{ledger,wallet.service,wallet-deposit.service,wallet-transfer.service,wallet-notify,new-account.decorator}.ts`; `src/services/commerce/wallet.panel.ts`; `src/controllers/commerce/wallet.controller.ts`; `src/routes/commerce/wallet.routes.ts`, `src/routes/admin/wallet.routes.ts`; `src/models/commerce/wallet.schemas.ts`; `src/modules/commerce/messages/{en,fa}/wallet.ts`; `src/services/notifications/events/wallet.events.ts` | owned by `wallet`                                               |
| Composition             | `src/modules/commerce/module.ts` (routes), `src/modules/commerce/domain.ts` (events, the new-account decorator), `src/services/admin-nav/commerce.nav.ts` (the `commerce.wallets` entry)                                                                                                                                                                                                                                                                                                                                                                | the declarations move to `src/modules/wallet/`                  |
| The shop, as a consumer | `src/services/checkout/checkout.service.ts`, `src/services/checkout/stripe-webhook.service.ts`, `src/services/payments/payment-settlement.service.ts`, `src/services/order/workflow/effects.ts`, `src/services/order/claim/effects.ts`                                                                                                                                                                                                                                                                                                                  | stay in `commerce`, and import the wallet's public surface only |
| Mentions in comments    | `src/utils/ordering.ts:128`, `src/repositories/dashboard/dashboard-widget.repository.ts:46`                                                                                                                                                                                                                                                                                                                                                                                                                                                             | no import; nothing to do                                        |

One thing in that table is a problem for T80.2 and T80.5 rather than a move: a wallet **top-up** is
settled from `payment-settlement.service.ts` and `stripe-webhook.service.ts`, which are the shop's
payment path. A wallet without the shop still needs to be topped up, so the settlement of a deposit
must be reachable without `commerce` being selected. T80.2 records where that seam falls; T80.5
builds on it.

## The message keys

**[measured]** 985 distinct literal `messageKey: "…"` values under `src/`. T80.6's scan reads
literals; these are the places a key is **not** a literal at the throw site, and the scan cannot see
them:

| Shape                                                                                                         | Sites                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Assembled from a template                                                                                     | `src/services/order/workflow/workflow-admin.service.ts:127` (`` `order_workflow.${code}` ``), `src/services/content/collection-admin.service.ts:390` (`` `collection.arrangement_${reason}` ``)                                                                                                                                                                                                                                                                                                                                                                                                   |
| A value computed elsewhere and passed through                                                                 | `transition.service.ts:165,229` and `claim-transition.service.ts:162` (`denial`), `order-edit.service.ts:203` (`policy.refusedBecause`), `redirect.service.ts:166` (`error.reason`), `import.controller.ts:292` (`check.key`), `test-send.service.ts:121` (`own.refusal`), `menu-item-validation.ts:167` (`key`), `password-policy.ts:189` (`broken`), `claim.service.ts:214` and `redemption.service.ts:129` (`reasonKey ?? "<literal>"`), `entry.repository.ts:931` and `cart.service.ts:158` (`refusal.messageKey`), `order-desk.service.ts:1948,1956` and `byte-size.ts:85-90` (`messages.*`) |
| A `refuse(path, messageKey)` helper whose callers pass literals as arguments, not as a `messageKey:` property | `content-type-admin.service.ts:157`, `entry-slug.ts:119`, `config-validation.ts:50`, `content-relations.config.ts:353`, `shipping-admin.service.ts:422`, `fields/compute.ts:246`, `order-desk.service.ts:1150`, plus the field-type and value-filter definitions that carry a `messageKey` member                                                                                                                                                                                                                                                                                                 |

51 non-literal sites in all, 18 more written as the shorthand `{ messageKey }`. **[inference]** The
keys these produce are, almost all, literals somewhere else in the tree (an argument, a table), so
the catalogue of keys is better taken from the message catalogue itself (every key has an English
message, a parity the repository already enforces) than from a scan of throw sites. T80.6 takes
that as its source and uses the throw-site scan only as a cross-check.

## Decisions

1. **D80.1 — A metered service call is a wallet charge, not an order.** An order brings tax, an
   invoice, shipping, a state machine and a checkout; a charge is a hold, a call, and a capture or
   a release. → T80.3.
2. **D80.2 — The wallet becomes its own module, `wallet`, not a part of the kernel.** The kernel
   holds what every instance needs, and a content site needs no ledger. A module has what the wallet
   needs in order to differ per project without being edited: its own feature and settings, a
   registry of entry kinds, policy slots, events. `commerce` declares `dependsOn: ["wallet"]`. No
   table, route or message key changes name. → T80.2.
3. **D80.3 — Entry kinds are a registry.** A module declares `{ key, direction, labelKey }`; the
   column is text checked against the registry. → T80.3.
4. **D80.4 — The error envelope gains `key`; it is not replaced by `application/problem+json`.**
   Additive, so a minor release. → T80.6.
5. **D80.5 — A client asks for token transport explicitly** (`X-Session-Transport: token`). Cookies
   stay the default, so no browser client changes and no token is put in a body a browser script
   could read. Reading a Bearer access token already works (above) and stays. → T80.11.
6. **D80.6 — Custom projects start as incremental forks**: a `projects/<name>/` folder in a fork, a
   CI check that no core file is edited, a rebase per core release. Packaging waits for the third
   project. → T80.14.
7. **D80.7 — Sign-in by code is configured, not built in.** Which identifiers take a code (`email`,
   `phone`, or both), the code's length, its lifetime, the resend delay and the attempt limit are
   security settings an operator changes in the panel. → T80.9.

## What T80.2 settled while moving the wallet

Decided in the work, on the owner's standing mandate, and read in its merge request.

- **A dependency a module gained is brought, not demanded** (`brings`). A selection names every
  dependency, and `QUARKINO_MODULES=content,commerce` was complete before `wallet` was an id. An
  upgrade must not turn that line into a refusal to start, so `commerce` declares
  `brings: ["wallet"]`: the wallet is enabled with it, and the boot log and `doctor` say that it was.
  The rule for every other dependency is unchanged.
- **A top-up stays commerce's until payments have a home of their own.** The wallet opens a deposit
  and credits it once; starting the payment needs a provider, and the providers are commerce's. So
  the deposit route is registered by commerce at the wallet's prefix, and an instance of the kernel
  and the wallet has none. T80.5 builds on this seam: a project that is not a shop needs a payment
  path, and where the providers live is that task's first question.
- **The conversion fee is a question the wallet asks** (`wallet.transfer.conversionFee`). It answers
  0; commerce answers with its sale rule. This was the wallet's one import of the shop's rules.
- **The `wallet` feature no longer depends on `cart`.** A balance needs no basket.
- **Keys that are stored keep their spelling; keys that are not, take the unit's.** The dashboard
  widget stays `commerce.wallet`, because dashboards store widget keys; the sidebar entry stays
  `commerce.wallets` at `/commerce/wallets`, placed in commerce's section where there is one and
  under People where there is not. The decorator and the two currency-use checks, which exist only
  in code, are `wallet.new-accounts`, `wallet.wallets` and `wallet.deposits`.

## What T80.3 and T80.4 settled in the wallet's contract

- **The contract is documented where the wallet is** (`docs/wallet.md`), and is not a row of the
  extension-point catalogue: it is a module's public API, called by name, and not a slot an
  operator fills.
- **An entry's number is a sequence of the database's own** (`wallet_ledger_entries.code`). The
  numbering series are commerce's, and the wallet depends on nothing.
- **The hold sweep releases only a hold that carries an expiry.** An order's hold has none and is
  resolved by the order's own lifecycle: a sweep that released it under a payment still in flight
  would let one credit be spent twice. What that leaves, a checkout hold whose process died, is
  #1378.
- **Reconciliation reports and changes nothing.** A balance that disagrees with its ledger is an
  ops event; freezing a wallet on a job's say-so is a decision for a person.
- **`wallet.entry.appended` is emitted where the entry is written**, one outbox row per entry, so
  no writer can forget it.
- **A statement is ordered by the entry's number**, and a `limit` outside its bounds is refused,
  not clamped: a client that asks for a thousand and silently gets a hundred pages wrongly.
- **An entry that is not the reader's and one that does not exist are one 404.**

## What T80.8, T80.11, T80.12 and T80.15 settled

- **A refusal is an answer to its `Idempotency-Key`** (T80.8). Every status under 500 is stored,
  so a transfer refused for insufficient funds is refused again under the same key after the funds
  arrive. A new attempt is a new key. This is what Stripe does and what the IETF draft allows.
- **A repeat waits two seconds for a first attempt still running, then gets 409**, and an attempt
  with no answer after a minute can be taken over. The header is the transport's guarantee on top
  of the domain's own key, never in its place.
- **Both shipped opt-ins are `required: false`.** Requiring the header would refuse every 1.0
  client. The top-up's confirmation is the provider's webhook and cannot opt in: it has no user.
- **One session, one transport** (T80.11). A refresh token is honoured only the way its session was
  opened, and a request with both a cookie and a bearer header is refused; the header used to win
  in silence. An expired access token has its own key on both transports.
- **The trusted-device cookie is not available to token transport**, and the step-up proof is: a
  customer route (the email change) is behind step-up, so a client that keeps its own tokens is
  handed the proof and presents it as a header. The back-office sign-in stays cookie-only.
- **The leakage matrix is transport-agnostic by construction.** It runs at the data layer, below
  HTTP. T80.11's AC2 is therefore held by the bearer scenarios on real routes, not by a second run
  of the matrix.
- **The version gate refuses on a fact and never on a doubt** (T80.12), and its setting is a line
  per client. "The newest version this instance has seen" is not built.
- **The acceptance models are `Terms…`** (T80.15): `LegalDocument` is commerce's fiscal document.
  A module declares a document with a function (`declareDocument`), not through a new extension
  point. An acceptance goes with its account and is on no retention clock. Requiring a document at
  registration is #1377.

## What this does not decide

The project's own features, mobile push, the admin panel and M76's commerce seams: see "Out of
scope" in the breakdown.
