# Milestone M80 — Services for App Back Ends (task breakdown)

**Status:** ✅ **APPROVED by the owner (2026-10-10).** No feature code written.
**Programme:** P1 Core Foundation — 1.x track. **Pulled ahead of M76** by the owner (2026-10-10):
the first custom project is named, and it is not a shop.
**Standing rules:** `docs/milestones/lane-contract.md`. **Re-verify before dispatch:** this
breakdown was written against `41307868`. Its findings are re-measured by T80.1 before any task
starts (`memory/planning-run-2026-09-05.md`: an issue's premise goes stale; read the code first).

---

## Recap

**From:** 1.0.0 serves two kinds of instance well, a content site and a shop, to a **browser**.
The first custom project is neither: a native mobile app whose users sign in with a phone number,
hold a prepaid balance, and spend it on metered services the project's own module provides. Measured
against `41307868`, the product stops short of that in six places:

- **The wallet lives inside the commerce module.** Its ledger is general (append-only entries, an
  idempotency key, holds that settle or release, a balance that cannot go negative:
  `src/repositories/commerce/wallet.repository.ts`), but its routes, feature and schema belong to
  `commerce`, and its entry kinds are a closed enum of six (`ORDER_PAYMENT`, `ORDER_REFUND`,
  `CASHBACK`, `DEPOSIT`, `TRANSFER`, `ADMIN_ADJUST`). A project that is not a shop cannot have a
  wallet, and no module can say "this debit paid for my service".
- **A code signs in an email address, and nothing else.** `POST /auth/otp/request` takes `email`;
  `OTP_CODE_LENGTH = 6` and `OTP_EXPIRY_MINUTES = 10` are constants (`src/config/constants.ts`);
  the sign-in descriptor answers `channels: ["email"]` (`src/services/settings/auth-settings.ts`).
  Phone is a stored identifier (`src/services/auth/identifiers.ts`) and SMS a channel, but the two
  do not meet at sign-in.
- **The only SMS provider is Twilio** (`src/services/notifications/providers/`), and the channel
  sends rendered text. Iranian gateways deliver a one-time code only through a **pattern**: a
  template registered with the gateway, sent by id with named values.
- **A session is two cookies.** `setAuthCookies` (`src/utils/cookies.ts`) is the only way a token
  leaves the server, and the OpenAPI document declares `cookieAuth` alone. A native client has no
  cookie jar worth trusting and no origin.
- **An error says what kind it is, not which one.** The envelope is
  `{ error: { code, message, details? } }` with a class-level code (`FORBIDDEN`, `CONFLICT`). The
  precise key exists, 985 of them (`wallet.insufficient_funds`, `auth.refresh_reused`), and stays
  inside the server as the message's catalogue key. A client that shows its own wording cannot
  tell two conflicts apart.
- **Nothing knows the client's version**, so nothing can ask an old build to update.

**To:**

- The wallet is **its own module**, `wallet`, with a contract any module calls: charge, credit, and
  hold-then-capture-or-release, each with an idempotency key, a kind the caller registered, and a
  reference to the caller's own record. The shop is one consumer of that contract among others.
- A person signs in with a code sent to an email address, to a phone number, or to either, as the
  instance's settings say; the code's length and its lifetime are settings too. The first SMS
  provider is IPPanel, and the next one is one file.
- A non-browser client asks for, and gets, its session as tokens in the response body.
- Every error carries a stable `key`. Lists that grow under the reader page by cursor. A write
  that must not happen twice takes an `Idempotency-Key`.
- A client too old to be served is told so (426).
- A wallet is topped up by fixed products through a payment provider, including a store's
  purchase receipt verified by the server.
- A person's acceptance of a versioned document (terms, a consent text) is a record.
- **A project author has one document** that takes them from an empty repository to a deployed
  module, and a reference module in this repository that the document is checked against.

**Effort:** XL — 15 tasks: 3 S · 9 M · 3 L. About 7–9 weeks.

**Depends on:** M75 (1.0.0). Everything here is additive, so each task ships in a minor release.
**Changes:** M76's order (T76.3's domain events are used by T80.3 if they exist, and not required),
and answers M78's Q78.1 (the pilot is chosen). **Blocks:** the first custom project's back end.

---

## Entry criteria

- [x] Owner approval of this breakdown and of D80.1–D80.7 (2026-10-10).
- [ ] 1.0.0 released (M75).
- [ ] T80.1's inventory re-run on the current `main`.

## Exit criteria (the milestone DoD)

1. A fixture module **outside** `src/modules/commerce` charges a wallet for a metered call, with a
   hold that is captured on success and released on failure, in a composition where `commerce` is
   not enabled.
2. On an instance whose settings allow only `phone`, a person signs in with an SMS code, and the
   session arrives as tokens for a client that asked for them. On one that allows only `email`,
   every 1.0.0 sign-in test passes unchanged.
3. `docs/endpoints/error-keys.md` lists every key the API can answer with, generated, and a test
   fails a key that is thrown and not listed.
4. `docs/building-a-project.md` exists, and the reference module it describes is built and tested
   by the gate.
5. Full gate green; `spec:diff` additive only (no `breaking-change` label on any MR of the
   milestone).

---

## What the wider practice says

- **A wallet is a ledger, and a ledger is immutable.** Money movement is recorded as entries that
  are never edited; a reversal is a new entry; a pending amount is a hold that is later captured or
  released; and a balance stored beside the entries is a derived, verifiable optimisation, not the
  truth ([Modern Treasury, _Accounting for Developers_](https://www.moderntreasury.com/journal/accounting-for-developers-part-ii);
  [_Building a Digital Wallet_](https://www.moderntreasury.com/resources/ebooks/building-a-digital-wallet-from-ledger-to-launch)).
  → The existing ledger already works this way. T80.2 and T80.3 move and open it; they do not
  redesign it. T80.3 adds the running balance per entry.
- **A machine reads a type, a person reads a title.** RFC 9457 separates a stable, documented
  problem `type` from the human `title` and `detail`, and admits extension members for what the
  client needs to act ([RFC 9457](https://www.rfc-editor.org/rfc/rfc9457)). → T80.6 adds `key` to
  the existing envelope rather than replacing the envelope: the envelope is released, and
  RFC 9457's own media type would be a breaking change.
- **Refresh tokens rotate, and a reused one is theft.** The OAuth 2.0 Security BCP requires
  sender-constraining or rotation for refresh tokens of public clients, and revocation of the
  family when an old one is replayed ([RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html)).
  → `rotateRefreshToken` already does this (`auth.refresh_reused`). T80.11 changes how the tokens
  travel, not how they are made.
- **`Idempotency-Key`** is an IETF HTTPAPI draft on the standards track: a client-chosen key on
  POST or PATCH, the same key with a different payload is an error, and the server documents how
  long it remembers
  ([draft-ietf-httpapi-idempotency-key-header-07](https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-idempotency-key-header)).
  → T80.8.
- **A store purchase is verified by the server, with the store.** The client's word is not a
  receipt: the server asks the store's developer API about the purchase token, checks product and
  consumption state, and grants once per token
  ([Cafe Bazaar developer API, as wrapped by `cafebazaar-purchase-validator`](https://www.npmjs.com/package/cafebazaar-purchase-validator)).
  → T80.5's `receipt` capability, T80.13's first provider.
- **Iranian SMS gateways send codes by pattern.** IPPanel's API sends a pattern by code with named
  values; free text is a different, slower route
  ([IPPanel REST SDK](https://github.com/ippanel/php-rest-sdk)). → T80.10 gives the SMS contract a
  template send beside the text send.

## What the Quark precedent actually shows

Quark's wallet, SMS drivers and OTP sign-in were used by every project, and none of the three was
a shop feature (`memory/quark-reference-study.md`). What Quark lacked was a contract: a project
that needed a new kind of charge edited the wallet's own tables and code (grievance 2, "features
forked into the core"). This milestone keeps the reach and adds the contract.

---

## Decisions (approved by the owner, 2026-10-10)

- **D80.1 — A metered service call is a wallet charge, not an order.** An order brings tax, an
  invoice, shipping, a state machine and a checkout. A charge is a hold, a call, and a capture or
  a release.
- **D80.2 — The wallet becomes its own module, `wallet`, not a part of the kernel.** The kernel
  holds what every instance needs, and a content site needs no ledger. A module also has what the
  wallet needs in order to behave differently per project without being edited: its own feature
  and settings, its own registry (entry kinds), its own policy slots (who gets which wallet, what
  a charge is refused for), its own events. `commerce` declares `dependsOn: ["wallet"]`.
- **D80.3 — Entry kinds are a registry.** A module declares `{ key, direction, labelKey }`; the
  column is text checked against the registry. Three generic enum values could not tell two
  modules' charges apart in a report.
- **D80.4 — The error envelope gains `key`; it is not replaced by `application/problem+json`.**
  Additive, so a minor release.
- **D80.5 — A client asks for token transport explicitly** (`X-Session-Transport: token`). Cookies
  stay the default, so no browser client changes and no token is put in a body a browser script
  could read.
- **D80.6 — Custom projects start as incremental forks** (M77's Q77.1): a `projects/<name>/`
  folder in a fork, a CI check that no core file is edited, a rebase per core release. Packaging
  (M77) waits for the third project.
- **D80.7 — Sign-in by code is configured, not built in.** Which identifiers take a code
  (`email`, `phone`, or both), the code's length, its lifetime, the resend delay and the attempt
  limit are security settings an operator changes in the panel.

## Out of scope, and why

- **The project's own features**: its service catalogue, the provider adapters behind it, its
  records and documents. They are the project's module, and nothing about them is named here.
- **Mobile push (FCM)** (IDEA-80.1). The in-app inbox (`/me/inbox`) serves the first need.
- **The admin panel.** The owner builds it separately; T80.14 documents how a module's admin
  routes and navigation entries reach it.
- **M76's commerce seams** (order-line kinds, price filters, search provider). Not needed here.

---

## Task dependency order

```
T80.1   inventory + ADR D-007
T80.2   the wallet becomes its own module              (after T80.1)
T80.3   the wallet contract for modules                (after T80.2)
T80.4   wallet reads: cursor, summary, entry detail    (after T80.3, T80.7)
T80.5   top-up products + the receipt capability       (after T80.3)
T80.6   error keys in the envelope                     (after T80.1)
T80.7   cursor pagination                              (after T80.1)
T80.8   Idempotency-Key                                (after T80.6)
T80.9   sign-in by code: email, phone or both          (after T80.6, T80.10)
T80.10  SMS: template sends + IPPanel                  (after T80.1)
T80.11  token sessions for non-browser clients         (after T80.6)
T80.12  the client version gate                        (after T80.6)
T80.13  Cafe Bazaar receipt provider                   (after T80.5; needs the owner's store account)
T80.14  the project author's guide + reference module  (after T80.3, T80.6, T80.8)
T80.15  versioned document acceptance                  (after T80.6)
```

T80.6, T80.7 and T80.10 have no dependency on the wallet tasks and can run beside them.

**Effort roll-up:** T80.1 S · T80.2 L · T80.3 L · T80.4 M · T80.5 M · T80.6 M · T80.7 S · T80.8 M ·
T80.9 M · T80.10 M · T80.11 M · T80.12 S · T80.13 M · T80.14 L · T80.15 M.

---

### T80.1 — Inventory, and ADR D-007 `effort:S` · deps: M75

**Goal / why:** Re-measure the six findings of the recap on the day work starts, and write the
seven decisions down once, with their evidence, where the next reader looks for decisions.

**Personas:** 📊 Product · 🔒 Security · 👨‍💻 DX

**Current state:** The findings above were read from `41307868`. Two things this breakdown asserts
were **not** verified by running anything: that `@fastify/jwt`, configured as it is in
`src/plugins/auth.plugin.ts` (a cookie name and no `onlyCookie`), accepts an
`Authorization: Bearer` access token; and that a currency with `minorUnit: 0`
(`prisma/schema/kernel/money.prisma`) passes every wallet and money path.

**Target state:** `docs/decisions/D-007-services-for-app-back-ends.md` records D80.1–D80.7, each
with the file and line that shows the finding on the current `main`; the list of every importer of
the wallet's repository and services; the count of distinct `messageKey` values thrown under
`src/`; and the two unverified points, each answered by a test.

**Affected files (likely):** `docs/decisions/D-007-services-for-app-back-ends.md` (new),
`docs/decisions/README.md`, `test/integration/wallet-zero-decimal-currency.test.ts` (new),
`test/endpoint/auth/bearer-access-token.test.ts` (new).

**Sub-tasks:**

- [ ] Re-run each finding of the recap; record file, line and commit.
- [ ] List the wallet's importers (`rg "commerce/wallet|wallet.repository" src`), grouped by module.
- [ ] Count and list the `messageKey` values; note any that are built dynamically.
- [ ] Write the two tests; record what they show.
- [ ] Write the ADR.

**Acceptance Criteria (AC):**

1. Given the ADR, then each of the six findings names a file and a line on the current `main`, or
   says the finding no longer holds and which task that removes or shrinks.
2. Given a wallet in a currency whose `minorUnit` is 0, when it is credited, held, settled and
   read through `/me/wallets/{id}`, then every amount is the integer that was written.
3. Given a valid access token sent as `Authorization: Bearer` with no cookie, when `GET /auth/me`
   is called, then the test records the answer (200 or 401). The ADR states which, and T80.11's
   scope is corrected to match.
4. Given the list of importers, then every one is assigned to the module that owns it, and any
   importer in the kernel is named as a problem for T80.2.
5. Given the `messageKey` list, then keys assembled at run time are listed apart, because T80.6's
   scan cannot see them.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests or by the ADR's cited evidence.
- [ ] The ADR is linked from `docs/decisions/README.md` and from this breakdown.
- [ ] No feature code changed; typecheck, lint and the unit suite green.
- [ ] No AI trace; style matches the neighbouring ADRs.

**Test notes:** The zero-decimal test is an integration test on a real database: it is the one
that would find a division by `10 ** minorUnit`.

**Risks / edge cases:** A finding that no longer holds changes a later task's size. Say so in the
ADR and on that task's issue the same day.

---

### T80.2 — The wallet becomes its own module `effort:L` · deps: T80.1

**Goal / why:** A project that is not a shop must be able to enable a wallet, and a project that
is a shop must not notice the move (D80.2).

**Personas:** 🗄️ Data · 🔒 Security · 🧪 QA · ⚙️ DevOps · 👨‍💻 DX · 💰 Finance

**Current state:** `prisma/schema/commerce/wallet.prisma` (five models, six enums);
`src/repositories/commerce/wallet.repository.ts` and `wallet-deposit.repository.ts`;
`src/services/commerce/wallet/` (`wallet.service.ts`, `wallet-deposit.service.ts`,
`wallet-transfer.service.ts`, `wallet-notify.ts`); `src/routes/commerce/wallet.routes.ts` and
`src/routes/admin/wallet.routes.ts`, registered by `src/modules/commerce/module.ts` under the
`wallet` feature at `/me/wallets` and `/admin/wallets`. Importers outside the wallet: checkout,
order workflow effects, claim effects, payment settlement, the Stripe webhook, history capture, the
dashboard widgets, the commerce admin navigation.

**Target state:**

- A fourth first-party module, `wallet` (`src/modules/wallet/`), `dependsOn: []`. Its schema is
  `prisma/schema/wallet/`, its code `src/{repositories,services,routes,controllers}/wallet/`.
- It owns the `wallet` feature, the wallet's settings, its reference data, its notification
  events, its admin navigation entry and its permissions.
- `commerce` declares `dependsOn: ["wallet"]` and reaches the wallet only through
  `src/modules/wallet/public/` (the functions it calls today, re-exported; T80.3 widens this).
- No table, column, route path, permission key, feature key or settings key changes.
- The ledger's `orderId` column stays as a plain reference. Nothing under the wallet imports an
  order, a cart or a checkout.

**Affected files (likely):** `src/modules/wallet/{unit,module,domain,models,back-office}.ts` (new),
`src/modules/commerce/{unit,module,domain,models}.ts`, `src/modules/first-party-units.ts`,
`prisma/schema/wallet/wallet.prisma` (moved), the wallet's repositories, services, routes and
controllers (moved), `.dependency-cruiser.cjs`, `docs/modules.md`, `docs/modules-inventory.md`,
`docs/module-boundaries.md`, `docs/upgrade-notes/wallet-is-a-module.md` (new).

**Sub-tasks:**

- [ ] Create the module's unit and definition; register it in the first-party units.
- [ ] Move schema, repositories, services, routes, controllers; fix imports.
- [ ] Move the feature, settings, reference data, events, navigation entry and permissions.
- [ ] Add `dependsOn: ["wallet"]` to `commerce`; route its imports through `wallet/public`.
- [ ] Add the `deps:check` rule: `wallet` imports no other module; other modules import only
      `wallet/public`.
- [ ] Composition: an instance that names `commerce` and not `wallet` gets `wallet` through the
      dependency, and `doctor` says so.
- [ ] Upgrade note; module docs; the new-model registry checklist for the moved models.

**Acceptance Criteria (AC):**

1. Given `QUARKINO_MODULES=kernel,wallet` and the `wallet` feature on, when a user is created,
   then their wallet is provisioned, an admin adjustment credits it, and `GET /me/wallets` reads
   it back.
2. Given `QUARKINO_MODULES=kernel,content` (no wallet), then no `/me/wallets` or `/admin/wallets`
   route exists and no wallet table is queried at boot.
3. Given `QUARKINO_MODULES` naming `commerce` and not `wallet`, then the composition includes
   `wallet`, and `quarkino doctor` reports it as enabled by dependency.
4. Given `deps:check`, when a file under the wallet imports a commerce file, then it fails and
   names the edge; when a commerce file imports a wallet file outside `wallet/public`, then it
   fails (both sabotage-verified).
5. Given the full suite with every module enabled, then every wallet, checkout, claim, deposit and
   transfer test passes without an edit to its assertions.
6. Given `spec:diff` against `main`, then it reports no change.
7. Given an instance at 1.0.0 with the `wallet` feature on and balances, when it upgrades, then
   the feature is still on, every balance is unchanged, and the drift guard passes for every
   wallet.
8. Given the migration this task adds, if any, then it renames no table and no column, and
   `db:check` passes without a waiver.
9. Given a customer of one organisation, then the leakage matrix passes for every wallet route as
   it did before the move.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests.
- [ ] `gen:modules`, `gen:bundles`, `gen:inventory` regenerated and committed; the module appears
      in `docs/modules-inventory.md`.
- [ ] An upgrade note of kind `module`, action `none`, saying what moved and that nothing is asked.
- [ ] `deps:check` ratchet not raised.
- [ ] 🔒 No permission widened: the permission test lists the same keys for the same roles.
- [ ] Full gate green; no AI trace; style matches the other modules.

**Test notes:** The upgrade AC is `upgrade_test`'s shape: install 1.0.0's image, seed balances,
upgrade, assert. Add the wallet rows to the bundle test's smoke state.

**Risks / edge cases:** A feature key that changes owner must not be reset by the reference sync
(`upgrade` treats an operator's value as customised: assert it). History capture and the dashboard
read wallet rows from outside: each becomes a call to `wallet/public` or moves with the wallet.

---

### T80.3 — The wallet contract for modules `effort:L` · deps: T80.2

**Goal / why:** "From outside, in projects, we must be able to add to it and take from it"
(owner, 2026-10-10), cleanly: one place, typed, impossible to use without an idempotency key, and
open to behaviour that differs per project without the wallet's code being edited.

**Personas:** 💰 Finance · 🔒 Security · 🗄️ Data · 🌐 API · 👨‍💻 DX · 🧪 QA · 🔔 Notifications

**Current state:** The primitives exist in `wallet.repository.ts`: `appendEntry` /
`appendEntryInTx` (lock, idempotency, drift guard, funds check), `placeHold`, `settleHold` /
`settleHoldInTx`, `releaseHold` / `releaseHoldInTx`, `transfer`, `ensureWallet`. They take a
`WalletEntryKind` enum value, an `orderId`, and are called directly by commerce. An entry does not
store the balance after it, and has no code a person can quote. Nothing releases a hold whose
caller died.

**Target state:** One exported contract, `walletApi` (`src/modules/wallet/public/api.ts`), listed
in `docs/extension-points.md` with stability `experimental` and `since`:

- `charge({ owner, currencyCode, amountMinor, kind, reference, idempotencyKey, reason? })`
  debits, or refuses with `wallet.insufficient_funds`.
- `credit({ …same… })` credits: a grant, a manual top-up, a refund a module decides itself.
- `refundCharge({ idempotencyKey, kind })` credits back exactly what the charge with that key
  took, once, however often it is asked; unknown key is `wallet.charge_not_found`.
- `hold(…)`, `capture(holdId, { amountMinor? })`, `release(holdId)`.
- `withCharge(input, work, { timeoutMs })`: hold, run `work`, capture when it resolves, release
  when it throws or exceeds the timeout. The metered-call shape, in one call.
- Every function has an `…InTx` twin taking the caller's transaction, so a module's own row and
  the ledger entry commit together.
- `owner` is `{ userId }`; the wallet is resolved (and provisioned, if the policy allows) by
  owner and currency. A module never handles another user's wallet id.
- **Kinds are a registry** (D80.3): a module contributes
  `walletEntryKinds: [{ key, direction, labelKey }]` in its definition. An unregistered kind is
  refused at write time; a key two modules declare fails the composition. The column becomes text.
  The six existing kinds are registered by `wallet` and `commerce`.
- **A reference** on every entry and hold: `{ type, id }`, strings the calling module owns,
  indexed together. `orderId`, `depositId` and `transferId` keep working and are also readable as
  references.
- **`balanceAfterMinor`** on each entry, written under the wallet lock.
- **A public code** per entry: numeric, unique across the instance, from the numbering service.
- **Two policy slots**, each with a default that is today's behaviour: `wallet.provision` (which
  wallets a user gets, and when) and `wallet.chargeGuard` (a module may refuse a charge before
  the funds check, with its own error key: a daily limit, a frozen feature).
- **Events after commit**, on the existing event vocabulary: an entry appended, a hold released
  by the sweep.
- **A sweep**: a hold `ACTIVE` longer than the `wallet.hold_max_age` setting is released by a
  scheduled job, and ops is told with the hold's reference.
- **A reconciliation job**: for every wallet, Σ entries equals the stored balance and the last
  entry's `balanceAfterMinor`; a mismatch raises the ops alert and freezes nothing by itself.

**Affected files (likely):** `src/modules/wallet/public/api.ts` (new),
`src/modules/wallet/{slots,domain}.ts`, `src/modules/{types,contributions,declared-slots}.ts`,
`src/repositories/wallet/wallet.repository.ts`, `prisma/schema/wallet/wallet.prisma`, a migration,
`src/services/wallet/{hold-sweep,reconciliation}.ts` (new), `src/modules/commerce/domain.ts`,
`docs/extension-points.md`, `docs/extension-points.json`, `docs/upgrade-notes/` (a `migration`
note).

**Sub-tasks:**

- [ ] Schema: `kind` to text, `referenceType` + `referenceId`, `balanceAfterMinor`, `code`;
      backfill; indexes; the migration's lock time measured on the perf database.
- [ ] The kind registry as a module contribution; register the six existing kinds.
- [ ] `walletApi` and its `…InTx` twins over the existing primitives.
- [ ] `withCharge`, with the timeout and the release path.
- [ ] The two policy slots, with defaults and contract tests.
- [ ] The hold sweep (worker, schedule, setting, ops event).
- [ ] The reconciliation job and its alert.
- [ ] Move commerce's calls onto `walletApi`.
- [ ] Extension-point entries; the contract's page in the docs.

**Acceptance Criteria (AC):**

1. Given the same `idempotencyKey` twice, then one entry exists and both calls return it with
   `created: true` then `false`.
2. Given the same `idempotencyKey` with a different amount, then the call is refused with
   `wallet.idempotency_mismatch` and no entry is written.
3. Given two concurrent charges whose sum exceeds the available balance, then exactly one
   succeeds and the other is refused with `wallet.insufficient_funds` (a real interleaving held
   open in the test, not a delay).
4. Given an active hold, then the amount is not available to a charge, and the stored balance is
   unchanged until capture.
5. Given `withCharge` whose work resolves, then one `DEBIT` entry exists with the caller's kind
   and reference and the hold is `SETTLED`; whose work throws, then no debit exists, the hold is
   `RELEASED`, and the error the caller sees is the work's own.
6. Given `withCharge` whose work outlives `timeoutMs`, then the hold is released and the caller
   gets `wallet.charge_timed_out`; a late resolution of the work does not capture.
7. Given a process killed between hold and capture, when the sweep runs after
   `wallet.hold_max_age`, then the hold is `RELEASED`, the available balance is restored, and one
   ops notification names the reference.
8. Given a kind no module registered, then the write is refused with `wallet.unknown_kind` naming
   the kind; given two modules declaring one key, then the application does not start and names
   both.
9. Given `refundCharge` called three times for one charge, then one credit exists; given a key
   with no charge, then `wallet.charge_not_found`.
10. Given a frozen wallet, then a charge and a hold are refused and a credit lands, as today.
11. Given a `wallet.chargeGuard` that refuses, then no hold or entry is written and the caller
    gets the guard's error key.
12. Given every existing entry, when the migration runs, then each has `balanceAfterMinor` equal
    to the running sum in creation order and a unique code, and the reconciliation job reports no
    mismatch.
13. Given an entry written through the contract in the caller's transaction, when that
    transaction rolls back, then neither the caller's row nor the entry exists.
14. Given a module that imports the wallet's repository instead of `walletApi`, then
    `deps:check` fails (sabotage-verified).
15. Given a ledger of 100 000 entries in one wallet, then a charge is inside the tier-3 budget
    (no aggregate over the ledger on the write path).

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; a contract test per `walletApi` function and per slot.
- [ ] `db:check` green; invariant 9's waiver, if needed, states the measured lock time.
- [ ] A `migration` upgrade note; the new-model registry checklist re-run for the changed model.
- [ ] 🔒 No function accepts a wallet id from a route parameter without the owner check; the
      leakage matrix covers the new reads.
- [ ] 🔔 The two ops events are registered with templates and routes in reference data.
- [ ] `docs/extension-points.md` regenerated; the contract documented with one worked example.
- [ ] Full gate green; no AI trace.

**Test notes:** Integration tests on a real database for 3, 7 and 13. The race in AC3 holds one
transaction open at the lock and starts the second (`memory/reproducing-a-race.md`: a delay is not
an interleaving). Bench the charge with the perf seed's wallet.

**Risks / edge cases:** Changing an enum column to text rewrites the table: small today, and the
note says to expect it. `balanceAfterMinor` must be written in the same statement group as the
balance update or the two can disagree after a crash. A guard that calls the network would hold
the wallet lock: guards run **before** the lock.

---

### T80.4 — Wallet reads a client can page and total `effort:M` · deps: T80.3, T80.7

**Goal / why:** A client shows the balance, a statement that grows while it is read, one entry in
full, and totals for a period. Today it gets a wallet with "its recent transactions" by page.

**Personas:** 🌐 API · 🔒 Security · 🧪 QA · 💰 Finance

**Current state:** `GET /me/wallets/`, `GET /me/wallets/{id}` (entries paged by number, each with
`id`, `direction`, `amountMinor`, `kind`, `createdAt`, `orderId`, `reason`),
`POST /me/wallets/{id}/deposits`, `POST /me/wallets/{id}/transfers`.

**Target state:**

- `GET /me/wallets/{id}/entries?cursor=&limit=&kind=&from=&to=`: newest first, by cursor
  (T80.7). Each entry: `id`, `code`, `kind`, `direction`, `amountMinor`, `balanceAfterMinor`,
  `currencyCode`, `createdAt`, `reference`, `reason`.
- `GET /me/wallets/{id}/entries/{entryId}`: one entry, with its reference.
- `GET /me/wallets/{id}/summary?from=&to=`: per kind, the count and the total, computed by the
  database; and the opening and closing balance of the range.
- `GET /me/wallets/{id}` keeps its shape, and gains `availableMinor` (balance less active holds).
- The admin reads gain the same fields and the same filters.

**Affected files (likely):** `src/routes/wallet/wallet.routes.ts`,
`src/controllers/wallet/wallet.controller.ts`, `src/repositories/wallet/wallet.repository.ts`,
`src/routes/admin/wallet.routes.ts`, `docs/endpoints/scenarios/`,
`docs/endpoints/bench-manifest.json`.

**Sub-tasks:**

- [ ] The three reads, their schemas and scenario documents.
- [ ] The index the cursor needs (`walletId, createdAt, id`).
- [ ] The summary query; the admin equivalents.
- [ ] Bench records for the three reads.

**Acceptance Criteria (AC):**

1. Given entries written while a client pages, then no entry is skipped or repeated across pages.
2. Given another user's wallet id or entry id, then 404 on every read (leakage matrix).
3. Given `from` and `to`, then the summary's total per kind equals the sum of the entries the
   list returns for the same range and kind.
4. Given a `kind` that is not registered, then 400 with its own error key, not an empty list.
5. Given `limit` above the maximum, then it is clamped and the answer says the limit used.
6. Given a wallet with an active hold, then `availableMinor` is the balance less the hold.
7. Given the perf seed, then each read is inside its tier and has a bench record.
8. Given `spec:diff`, then every change is additive.

**Definition of Done (DoD):**

- [ ] All ACs verified by endpoint tests; scenario documents written with the five lenses.
- [ ] Every new route is in the inventory with its tier and bench record.
- [ ] 🔒 Ownership checked from the database on every read.
- [ ] Full gate green; no AI trace.

**Test notes:** Endpoint tests; AC1 writes between two page requests.

**Risks / edge cases:** A date range is in UTC instants; a client that thinks in a local calendar
sends the instants. Say so in the scenario document.

---

### T80.5 — Top-up products, and the receipt capability `effort:M` · deps: T80.3

**Goal / why:** An app store sells only fixed products, and its receipt is verified by the
server. Today a deposit takes any `amountMinor` and assumes a provider that returns a client
secret.

**Personas:** 💰 Finance · 🔒 Security · 🌐 API · 🗄️ Data · 🧪 QA · 🔔 Notifications

**Current state:** `POST /me/wallets/{id}/deposits` with `{ amountMinor }` answers
`{ deposit: { depositId, status, amountMinor, currencyCode, clientSecret?, publishableKey? } }`
(`wallet-deposit.service.ts`). Providers: `stripe`, `zarinpal`, `offline`
(`src/services/payments/providers/`). `PaymentProvider` has no way to verify a receipt.

**Target state:**

- **Top-up products**: reference data managed in the panel (`/admin/wallet/top-up-products`):
  `key`, `creditMinor` (what reaches the wallet), `priceMinor` (what the buyer pays),
  `currencyCode`, `providerKey`, `providerProductId` (the store's SKU), `sortOrder`, `enabled`.
  `GET /wallet/top-up-products` lists the enabled ones, cheapest first.
- A setting, `wallet.deposit_mode`: `free_amount` (today), `products`, or `both`.
- **A provider capability `receipt`**: `verifyReceipt({ productId, receipt, payload })` returns
  `{ state: "purchased" | "consumed" | "refunded" | "unknown", purchasedAt }`, and
  `acknowledgeReceipt?` marks it consumed where the store asks for that.
- **The deposit in two calls**: `POST /me/wallets/{id}/deposits` with `{ productKey }` answers a
  deposit id and an opaque `payload` the client hands to the store;
  `POST /me/wallets/{id}/deposits/{depositId}/confirm` with `{ receipt }` verifies and credits.
  One receipt credits once, on whichever deposit first confirms it.
- **A reversal**: a purchase the provider later reports as refunded writes a debit of kind
  `DEPOSIT_REVERSAL`. If the balance does not cover it, the wallet is frozen and ops is told;
  nothing goes negative.

**Affected files (likely):** `prisma/schema/wallet/wallet.prisma` (`WalletTopUpProduct`, the
receipt on `WalletDeposit`), `src/services/wallet/wallet-deposit.service.ts`,
`src/services/payments/providers/{types,define,registry}.ts`, the wallet's routes and admin
routes, reference data, `docs/extension-points.md`.

**Sub-tasks:**

- [ ] The product model, its admin CRUD, its public list, reference data and the new-model
      checklist.
- [ ] The `receipt` capability in the provider contract; a fake provider for tests.
- [ ] The two-call deposit; the unique receipt; the opt-in to `Idempotency-Key` (T80.8, when it
      lands).
- [ ] The reversal path and its two ops events.
- [ ] Scenario documents.

**Acceptance Criteria (AC):**

1. Given `wallet.deposit_mode = products`, when a deposit names an `amountMinor`, then 422 with
   its own key; given a `productKey`, then it starts.
2. Given the same receipt confirmed twice concurrently, then one credit exists and both answers
   show the same entry.
3. Given a receipt whose product or payload differs from the deposit's, then it is refused with
   its own key and nothing is credited.
4. Given a receipt the provider calls `unknown`, then nothing is credited and the deposit stays
   open for a later confirm.
5. Given a confirm that never arrived, when the client later confirms the same receipt on a new
   deposit, then it is credited once, and the first deposit is closed as superseded.
6. Given a provider without the `receipt` capability named by a product, then the product cannot
   be enabled, and the admin answer says why.
7. Given a refunded purchase and enough balance, then one `DEPOSIT_REVERSAL` debit exists; given
   too little, then no debit exists, the wallet is `FROZEN`, and ops is notified once.
8. Given another user's deposit id, then 404.
9. Given the fake provider, then the whole flow passes with no network call.
10. Given the price shown by `GET /wallet/top-up-products`, then the credit equals that
    product's `creditMinor` whatever the client sends.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; the provider contract documented in `docs/extension-points.md`.
- [ ] 🔒 A receipt is never logged; it is stored hashed, with the provider's purchase id beside it.
- [ ] 🔔 The reversal and the frozen-wallet events are registered with templates.
- [ ] Reference data, permissions and navigation for the products; the registry checklist done.
- [ ] Full gate green; `spec:diff` additive; no AI trace.

**Test notes:** Integration tests for 2 and 5 (uniqueness under concurrency). Endpoint tests for
the rest.

**Risks / edge cases:** The price a store shows is the store's; `priceMinor` here is for the
operator's reports and must not be trusted as what was paid. A store can refund weeks later: the
reversal is driven by a provider poll or webhook, which T80.13 supplies.

---

### T80.6 — Every error says which one it is `effort:M` · deps: T80.1

**Goal / why:** A client that shows its own wording needs to know which of two conflicts it got.
The server already knows, and keeps it to itself.

**Personas:** 🌐 API · 👨‍💻 DX · 🔒 Security · 🧪 QA · 🌍 i18n

**Current state:** `src/plugins/errorHandler.plugin.ts` answers
`{ error: { code, message, details? } }`. `code` is from `ERROR_CODES` by class. Every `AppError`
is thrown with a `messageKey` (985 distinct ones), used to resolve `message` in the reader's
locale and then dropped. Framework-level errors (a malformed URL, 414, the rate limiter's 429) are
answered from separate branches of the same file.

**Target state:**

- The envelope is `{ error: { code, key, message, details? } }`. `key` is the `messageKey`. Every
  branch of the handler sets one, including the framework ones and the not-found handler.
- `details` is documented per key where a key carries any: `fields` for validation,
  `retryAfterSeconds` for a limit, and whatever a specific error declares.
- `npm run gen:error-keys` writes `docs/endpoints/error-keys.json` and
  `docs/endpoints/error-keys.md` (key, status, code, the module that throws it).
  `gen:error-keys:check` is a gate step.
- From the release this ships in, a key is contract: `spec:diff` reads the list, and a removed or
  renamed key is breaking.

**Affected files (likely):** `src/plugins/errorHandler.plugin.ts`, `src/utils/app-error.ts`,
`src/plugins/swagger.plugin.ts` (the shared error schema), `scripts/error-keys/` (new),
`scripts/spec-diff/`, `scripts/gate/definition.ts`, `docs/api-versioning.md`,
`docs/api-contract-standards.md`.

**Sub-tasks:**

- [ ] Add `key` in every branch of the handler; update the shared error schema.
- [ ] The generator: statically read thrown keys; a declared list for keys built at run time.
- [ ] The both-directions test (thrown and not listed; listed and not thrown).
- [ ] Teach `spec:diff` the list; the contract rule in `api-versioning.md`.
- [ ] Regenerate the typed client and the OpenAPI document.

**Acceptance Criteria (AC):**

1. Given any 4xx or 5xx from any route, then `error.key` is a non-empty string in the list.
2. Given a validation failure, then `error.key` is `validation.failed` and
   `error.details.fields` names each rejected field with its own key.
3. Given a 429, then `error.details.retryAfterSeconds` equals the `Retry-After` header.
4. Given a 500 from an unexpected exception, then the key is the generic one and nothing of the
   exception is in the body.
5. Given a key thrown in `src/` and absent from the list, then the gate fails and names the file
   (sabotage-verified); given a listed key nothing throws, then it fails too.
6. Given a key renamed between the last release and this tree, then `spec:diff` reports a
   breaking change.
7. Given `Accept-Language: fa`, then `message` is localised and `key` is unchanged.
8. Given `spec:diff` against 1.0.0, then the envelope change is reported as additive.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; the generator has both-direction coverage of itself.
- [ ] `docs/api-versioning.md` states that keys are contract, and since which release.
- [ ] 🔒 No key or detail discloses whether an account exists, a block's expiry, or an internal id
      (the existing disclosure tests still pass).
- [ ] The typed client regenerated; the gate has one more command and its count is updated where
      the gate's size is recorded.
- [ ] Full gate green; no AI trace.

**Test notes:** A meta test over the built app's routes, like `_conformance`, asserts AC1 against
the built artifact rather than the tree.

**Risks / edge cases:** 985 keys were named for translators, not for clients; some are
near-duplicates. This task publishes them as they are and files an issue for the ones worth
merging before the first release that carries them, because afterwards a merge is breaking.

---

### T80.7 — Cursor pagination, as a second convention `effort:S` · deps: T80.1

**Goal / why:** A page number skips or repeats rows in a list that grows while it is read. The
convention exists for tables an operator sorts; a feed needs the other one.

**Personas:** 🌐 API · 👨‍💻 DX · 🧪 QA

**Current state:** `src/utils/pagination.ts` and `src/utils/list-query.ts` define the page
contract (`page`, `pageSize`, `total`) that #530–#532 made a rule
(`docs/api-contract-standards.md`). No cursor helper exists.

**Target state:** `src/utils/cursor.ts`: `?cursor=&limit=` answering
`{ items, nextCursor, limit }`; a cursor is opaque, carries the sort key and the row id, and is
signed so that an edited one is refused. A schema fragment for routes.
`docs/api-contract-standards.md` says when a list pages by cursor (an append-only feed read
newest first) and when by page (a table with a total). No existing list changes.

**Affected files (likely):** `src/utils/cursor.ts` (new), `src/utils/list-query.ts`,
`docs/api-contract-standards.md`, `test/endpoint/_meta/` (the convention test).

**Sub-tasks:**

- [ ] The helper, the fragment, the signing.
- [ ] The convention test and the standard's text.

**Acceptance Criteria (AC):**

1. Given a cursor edited by the client, then 400 with `pagination.invalid_cursor`.
2. Given a cursor from one list sent to another, then 400 with the same key.
3. Given rows sharing a timestamp, then paging returns each once (the id breaks the tie).
4. Given the last page, then `nextCursor` is null.
5. Given a route that uses the cursor fragment and also declares `page`, then the convention test
   fails and names the route.

**Definition of Done (DoD):**

- [ ] All ACs verified by unit and meta tests.
- [ ] The standard documents both conventions and the rule for choosing.
- [ ] Full gate green; no AI trace.

**Test notes:** Unit tests for the codec; the meta test reads the built app's schemas.

**Risks / edge cases:** The signing key is the cookie secret's sibling, not the same secret; use
the existing derived-key helper.

---

### T80.8 — Idempotency-Key on a write that must not happen twice `effort:M` · deps: T80.6

**Goal / why:** A phone on a bad connection repeats a request. A write that moves money or
creates a record must answer the repeat with what it answered the first time.

**Personas:** 🌐 API · 🔒 Security · 🗄️ Data · 🧪 QA

**Current state:** Idempotency is domain by domain: the wallet ledger, deposits, payment
transactions, notifications and a few schedules each have their own key column. A route has no
general way to be idempotent.

**Target state:**

- A route opts in with `config.idempotency = { required: boolean, sensitive?: boolean }`.
- The server stores, per authenticated user and key: a hash of method, route and body; the status
  and body it answered; when. A repeat is answered from the store with an
  `Idempotent-Replayed: true` header.
- The same key with a different request is 422 `idempotency.key_reused`. A request whose first
  attempt is still running is 409 `idempotency.in_progress`.
- A 5xx is not stored: the client may retry.
- Records are kept for `security.idempotency_retention_days` (default 7) and swept by the
  retention registry. A `sensitive` response is stored secret-boxed.
- A key is a string of 16 to 128 characters; a UUID is the documented choice.

**Affected files (likely):** `src/plugins/idempotency.plugin.ts` (new),
`prisma/schema/kernel/` (`IdempotencyRecord`), `src/services/retention/registry.ts`, the wallet
deposit routes, `docs/api-contract-standards.md`, security settings reference data.

**Sub-tasks:**

- [ ] The model and its registry checklist; the plugin; the retention entry.
- [ ] Opt in the wallet's deposit start and confirm, and the transfer.
- [ ] The standard's text; the OpenAPI header parameter on opted-in routes.

**Acceptance Criteria (AC):**

1. Given two identical requests in parallel with one key, then the handler runs once and both get
   the same status and body.
2. Given the same key from two users, then neither sees the other's response.
3. Given the same key with a different body, then 422 `idempotency.key_reused` and the handler
   does not run.
4. Given a first attempt that ended in 500, then a retry with the same key runs the handler.
5. Given a route with `required: true` and no header, then 400 with its own key.
6. Given a record past its retention, then the sweep removes it and a repeat runs the handler.
7. Given a `sensitive` route, then the stored body is not readable in the table.
8. Given an unauthenticated route, then it cannot opt in (the composition refuses it), because
   the store is keyed by user.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; the race in AC1 is a real interleaving.
- [ ] 🔒 The store is scoped by user and by organisation where the route is; the leakage matrix
      has a row for it.
- [ ] The retention registry lists the model; the new-model checklist is done.
- [ ] Full gate green; `spec:diff` additive; no AI trace.

**Test notes:** Integration test for AC1 with a handler that blocks on a latch.

**Risks / edge cases:** Storing responses stores personal data: the retention entry and the
`sensitive` flag are the answer, and the data-export registry must name the model.

---

### T80.9 — Signing in with a code: email, phone, or both `effort:M` · deps: T80.6, T80.10

**Goal / why:** Which identifiers a code may be sent to, how long the code is and how long it
lives are an instance's decisions (D80.7). Today they are an email address, six digits and ten
minutes, in code.

**Personas:** 🔒 Security · 🌐 API · 📊 Product · 🧪 QA · 🔔 Notifications · 🌍 i18n

**Current state:** `POST /auth/otp/request` `{ email }` answers `{ message }`;
`POST /auth/otp/verify` `{ email, code }` with `code` matching `^\d{6}$`
(`src/routes/auth/auth.routes.ts`, `src/services/auth/otp.service.ts`). `OTP_CODE_LENGTH`,
`OTP_EXPIRY_MINUTES`, `OTP_MAX_VERIFY_ATTEMPTS`, `OTP_REQUEST_WINDOW_MINUTES` and
`OTP_REQUEST_MAX_PER_WINDOW` are constants. `OtpToken` has an `email` column and an `OtpChannel`
enum. `auth-settings.ts` already holds the enabled identifiers and methods, and answers
`GET /auth/config`; its OTP method says `channels: ["email"]`. `phone-change.service.ts` already
sends a code by SMS to confirm a phone on an account.

**Target state:**

- **Settings** (security group, validated, in the panel): `auth.otp.identifiers`
  (`["email"]`, `["phone"]` or both; a subset of the instance's enabled identifiers),
  `auth.otp.code_length` (4 to 8), `auth.otp.code_ttl_seconds` (60 to 900),
  `auth.otp.resend_after_seconds` (30 to 300), `auth.otp.max_attempts` (3 to 10), and the request
  limits per identifier. Defaults are today's values, so an upgraded instance behaves as before.
- **Request**: `POST /auth/otp/request` accepts `{ identifier }`; `{ email }` keeps working. The
  answer is a challenge: `{ challengeId, channel, codeLength, validForSeconds,
resendAfterSeconds }`, identical in shape and status whether or not an account exists.
- **Verify**: `POST /auth/otp/verify` accepts `{ challengeId, code }`; `{ email, code }` keeps
  working. Each failure has its own key: `auth.otp.wrong_code`, `auth.otp.expired`,
  `auth.otp.too_many_attempts`, and on request `auth.otp.too_soon` with
  `details.retryAfterSeconds`.
- **Delivery** follows the identifier's kind: email through the email channel, phone through the
  SMS channel, by the notification event for sign-in codes with a template per channel.
- **A new account** created by a phone sign-in has that phone, verified, and no email;
  `registrationOpen` still decides whether one may be created.
- `GET /auth/config` reports the identifiers that take a code, the channels, and the code length.
- `OtpToken` stores the normalised identifier and its kind; codes stay hashed with the pepper.

**Affected files (likely):** `src/services/auth/otp.service.ts`,
`src/services/settings/auth-settings.ts`, `src/routes/auth/auth.routes.ts`,
`src/controllers/auth/auth.controller.ts`, `src/repositories/auth/otp-token.repository.ts`,
`prisma/schema/kernel/identity.prisma`, `src/config/constants.ts`, security settings and
notification reference data, `docs/upgrade-notes/` (a `migration` note).

**Sub-tasks:**

- [ ] The settings, their validation, their reference data and panel descriptor.
- [ ] `OtpToken`: identifier and kind; the migration and backfill from `email`.
- [ ] The challenge answer; `challengeId` on verify; the four keys.
- [ ] Delivery by kind; the sign-in code event and its SMS template (with a provider template id,
      T80.10).
- [ ] Account creation by phone; `GET /auth/config`.
- [ ] Limits per identifier, per device id and per address on the existing tiers.
- [ ] Scenario documents; the typed client.

**Acceptance Criteria (AC):**

1. Given `auth.otp.identifiers = ["phone"]`, when a code is requested for an email, then 422
   `auth.otp.identifier_not_allowed`; for a phone, then an SMS is queued and a challenge returned.
2. Given `["email"]` (the default), then every 1.0.0 OTP test passes unchanged, and a request for
   a phone is refused as in AC1.
3. Given both, then each identifier kind is delivered on its own channel.
4. Given `auth.otp.code_length = 5`, then the code sent has five digits, the challenge says 5,
   and a six-digit code is refused by validation; given a change of the setting while a challenge
   is open, then that challenge keeps the length it was issued with.
5. Given `auth.otp.code_ttl_seconds = 120`, then a code is refused with `auth.otp.expired` at
   121 seconds and accepted at 119 (a controlled clock).
6. Given `auth.otp.max_attempts` wrong codes on one challenge, then the challenge is burnt, the
   answer is `auth.otp.too_many_attempts`, and the right code no longer works.
7. Given a second request before `resend_after_seconds`, then `auth.otp.too_soon` with the
   seconds left, and no second code is sent.
8. Given a phone with an account and one without, when `registrationOpen` is false, then the two
   request answers are identical in status and body, and no code is sent to the one without.
9. Given a new phone and `registrationOpen` true, when the code is verified, then an account
   exists with that phone verified and no email, and `isNewUser` is true.
10. Given a phone typed as `+98 912 …`, `0098912…` and `0912…` on an instance whose default
    country is Iran, then all three reach the same account.
11. Given the SMS kind stopped (the kill switch) or no SMS channel configured, then the request
    is refused with `auth.otp.channel_unavailable` and no code is stored.
12. Given a setting outside its bounds, then the panel's save is refused and names the bound.
13. Given the code, then it appears in no log line and no response, in every environment.
14. Given an account with two-factor on, then a phone sign-in is followed by the same challenge
    an email sign-in gets.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; the abuse tests (enumeration, limits) are part of them.
- [ ] 🔒 `security-review` label: the disclosure, limit and hashing ACs read by a second pass.
- [ ] 🔔 The sign-in code event has an email and an SMS template in every seeded locale.
- [ ] A `migration` upgrade note; `db:check` green; the registry checklist for the changed model.
- [ ] `spec:diff` additive: `email` still accepted on both endpoints.
- [ ] Scenario documents; the typed client regenerated.
- [ ] Full gate green; no AI trace.

**Test notes:** Endpoint tests with a fake SMS provider and a controlled clock. One integration
test sends through the notification pipeline end to end.

**Risks / edge cases:** SMS is metered: the request limit per identifier and per address is what
keeps a script from spending the instance's credit, and the usage ledger's alert covers the rest.
Phone normalisation needs a default country setting; without one, only `+` numbers are accepted.

---

### T80.10 — SMS by template, and the IPPanel provider `effort:M` · deps: T80.1

**Goal / why:** "We start with IPPanel, and our hands must stay open for other providers"
(owner, 2026-10-10). The gateways this market uses send codes by a registered pattern, which the
channel contract cannot express.

**Personas:** 🔔 Notifications · 🔒 Security · 👨‍💻 DX · 🧪 QA · 💰 Finance

**Current state:** `src/services/notifications/providers/`: `registry.ts`, `types.ts`
(`NotificationChannelProvider`, `ChannelConfigField` with secret-boxed fields),
`sms-twilio.provider.ts`, `smtp.provider.ts`, `push.provider.ts`, `inbox.provider.ts`. An SMS
message is rendered text. Sends are metered by the usage ledger, with a kill switch per kind.

**Target state:**

- The SMS message contract gains an optional template form: `{ templateId, values }` beside
  `text`. A notification template may carry a provider template id per channel; when it does and
  the provider declares `supportsTemplates`, the template form is sent, else the text.
- `sms-ippanel.provider.ts`: config fields (API key secret-boxed, sender number), declared
  dialling codes, text send and pattern send, failures mapped to the existing failure classes
  (bad credentials, no credit, invalid number, throttled, temporary).
- The provider is one file and one registry line.
- `docs/extension-points.md` documents the SMS provider contract, with the file to copy.

**Affected files (likely):** `src/services/notifications/providers/{types,registry}.ts`,
`src/services/notifications/providers/sms-ippanel.provider.ts` (new) and its test,
`src/services/notifications/render/contracts.ts`, the notification template model (a provider
template id per channel), reference data, `docs/extension-points.md`.

**Sub-tasks:**

- [ ] Read IPPanel's current API documentation; record the version and endpoints used.
- [ ] The template form in the contract; the template id on notification templates.
- [ ] The provider, with recorded responses as fixtures.
- [ ] The extension-point documentation.

**Acceptance Criteria (AC):**

1. Given the provider's recorded responses (accepted, bad credentials, no credit, invalid number,
   throttled, a 5xx), then each maps to the right failure class, and a temporary one is retried
   by the queue while a permanent one is not.
2. Given a template with a provider template id and a provider that supports templates, then the
   request carries the id and the values and no rendered text.
3. Given a template without one, then rendered text is sent.
4. Given a provider that does not support templates and a template id, then text is sent, and
   the channel's health page says the id is unused.
5. Given a send, then the usage ledger records one metered unit, as for the Twilio provider.
6. Given the provider's config read through the API, then the key is `hasApiKey: true` and never
   the value; given a changed endpoint field, then the key must be supplied again (the scoped
   credential rule).
7. Given a number outside the provider's declared dialling codes, then the provider is not chosen
   for it.
8. Given a second fake provider added in a test, then no file outside its own and the registry
   line changes.
9. Given any log line of a send, then it holds neither the message values nor the API key.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests against recorded fixtures; no test calls the network.
- [ ] 🔒 The provider's egress host is fixed in code, not a config field.
- [ ] The SMS provider contract is documented; the provider appears in the channel admin list.
- [ ] A live send is recorded on the issue by the owner, with their own account.
- [ ] Full gate green; `licences:check` green for any new dependency (none is expected: `fetch`).

**Test notes:** Unit tests over fixtures, as `sms-twilio.provider.test.ts` does.

**Risks / edge cases:** IPPanel has more than one API generation and the public SDKs differ; the
first sub-task settles which one, in writing. A pattern must be approved by the gateway before it
sends: the template id is configuration an operator enters, not reference data shipped here.

---

### T80.11 — Sessions as tokens, for a client that is not a browser `effort:M` · deps: T80.6

**Goal / why:** A native app keeps its tokens in the platform's keystore and sends a header. The
server only hands a session out as cookies.

**Personas:** 🔒 Security · 🌐 API · 🧪 QA · 👨‍💻 DX

**Current state:** Every sign-in path ends in `setAuthCookies` (`src/utils/cookies.ts`):
`access_token` and `refresh_token`, HttpOnly. `POST /auth/refresh` reads the refresh cookie;
`rotateRefreshToken` (`src/services/auth/token.service.ts`) rotates and revokes the family on
reuse. `RefreshToken` stores `userAgent` and `ipAddress`. The abuse gate already recognises a
bearer header as "authenticated-looking". T80.1 measured the other half (D-007, "Bearer"):
`authenticate` **already accepts** an `Authorization: Bearer` access token, because `@fastify/jwt`
is registered without `onlyCookie`; the header is read first, and a bad header is not rescued by a
good cookie. That is undocumented and absent from the OpenAPI document.

**Target state:**

- A request to a sign-in endpoint (`/auth/otp/verify`, `/auth/password`, `/auth/google`,
  `/auth/2fa`) or to `/auth/refresh` carrying `X-Session-Transport: token` (D80.5) is answered
  with `{ accessToken, refreshToken, expiresInSeconds, refreshExpiresInSeconds }` beside what it
  answers today, and sets **no** cookie.
- `authenticate` keeps accepting `Authorization: Bearer <access token>` (held by
  `test/endpoint/auth/bearer-access-token.test.ts` since T80.1). A request carrying both a cookie
  and a header is refused, so a session has one transport; today the header silently wins.
- `/auth/refresh` and `/auth/logout` take the refresh token in the body under token transport.
- `RefreshToken` records the transport and the `X-Device-Id` the client sent;
  `/me/security/sessions` shows both, and revoking a session there ends a token session too.
- The OpenAPI document declares `bearerAuth` beside `cookieAuth` on every authenticated route.
- Step-up and trusted-device, which are cookies today, have a token-transport equivalent or are
  declared unavailable to it, route by route, in the scenario documents.

**Affected files (likely):** `src/utils/cookies.ts`, `src/plugins/auth.plugin.ts`,
`src/controllers/auth/auth.controller.ts`, `src/services/auth/token.service.ts`,
`src/plugins/step-up-guard.ts`, `prisma/schema/kernel/identity.prisma`,
`src/plugins/swagger.plugin.ts`, `test/helpers/` (a bearer actor for the leakage matrix).

**Sub-tasks:**

- [ ] The transport switch at each sign-in path and at refresh and logout.
- [ ] Bearer in `authenticate`; the one-transport rule.
- [ ] Transport and device id on the session; the sessions list.
- [ ] Step-up and trusted device under token transport: decide and document each.
- [ ] `bearerAuth` in the OpenAPI document; a bearer actor in the test helpers.

**Acceptance Criteria (AC):**

1. Given token transport, then the answer has no `Set-Cookie`; given none, then no token is in
   the body (both asserted on every sign-in path).
2. Given a bearer access token, then every route the leakage matrix covers passes the matrix as
   it does with a cookie.
3. Given a rotated refresh token replayed, then every token of that family is revoked and the
   answer is `auth.refresh_reused`.
4. Given an expired access token, then 401 `auth.access_expired`, distinct from a missing or
   malformed one.
5. Given a request with both a session cookie and a bearer header, then 400 with its own key.
6. Given logout with a refresh token that is already revoked or unknown, then 200.
7. Given a session revoked from `/me/security/sessions` or by an admin, then its access token is
   refused on the next request, within the same bound a cookie session's is.
8. Given a cross-site write check (`auth.origin_not_allowed`), then a bearer request with an
   `Origin` and no cookie is not refused by it.
9. Given `X-Device-Id` longer than its bound or malformed, then it is ignored and not stored.
10. Given the access token's lifetime, then it is the same setting for both transports.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; the leakage matrix runs under both transports.
- [ ] 🔒 `security-review` label; tokens appear in no log (the redaction list covers the new body
      fields) and in no URL.
- [ ] `spec:diff` additive; the typed client regenerated with the bearer scheme.
- [ ] A `migration` upgrade note for the session columns; `db:check` green.
- [ ] Scenario documents for the changed endpoints.
- [ ] Full gate green; no AI trace.

**Test notes:** Parametrise the existing auth endpoint tests over the two transports instead of
copying them.

**Risks / edge cases:** A token in a response body is logged by a careless proxy or client: the
header makes it opt-in, and the log redaction covers the server's side. A PWA is a browser: it
keeps cookies, and nothing here changes for it.

---

### T80.12 — A client too old to be served `effort:S` · deps: T80.6

**Goal / why:** An installed app cannot be redeployed. The server needs a way to say "update
first" that the app understands.

**Personas:** 🌐 API · 📊 Product · ⚙️ DevOps · 🧪 QA

**Current state:** `GET /config/` answers `branding`, `commerce`, `features`, `settings`. No
request header names the client or its version, and no status says "upgrade".

**Target state:** A settings group, `clients`: per client id, `minimumVersion`,
`recommendedVersion`, `storeUrl`. A request carrying `X-Client-Id` and `X-Client-Version` (SemVer,
build metadata ignored) below the minimum is answered 426 `client.upgrade_required` with
`details: { minimumVersion, storeUrl }`. `GET /config/` adds `client` (the two versions and the
URL for the caller's id) and `maintenance` (a message, when one is set). A request without the
headers, or naming an unknown client id, is served.

**Affected files (likely):** `src/plugins/client-version.plugin.ts` (new),
`src/services/config/`, settings reference data, `docs/api-contract-standards.md`.

**Sub-tasks:**

- [ ] The settings group and its validation.
- [ ] The plugin; the exempt routes.
- [ ] `/config`; the standard's text.

**Acceptance Criteria (AC):**

1. Given a version below the minimum, then 426 on every route except `/config/`, `/health` and
   `/health/ready`.
2. Given a version equal to the minimum, then it is served.
3. Given no setting for the client id, or no headers, then nothing is refused.
4. Given a malformed version, then it is treated as absent and the request is served.
5. Given `1.4.0+12` against a minimum of `1.4.0`, then it is served (build metadata ignored).
6. Given `GET /config/` with the headers, then `client` reports the versions for that id.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests.
- [ ] The headers and the 426 are in the OpenAPI document and the standard.
- [ ] Full gate green; `spec:diff` additive; no AI trace.

**Test notes:** Endpoint tests; a meta test asserts the exempt list.

**Risks / edge cases:** A minimum set above every released build locks every user out: the panel
shows the newest version it has seen from that client beside the field.

---

### T80.13 — The Cafe Bazaar receipt provider `effort:M` · deps: T80.5

**Goal / why:** The first real consumer of the `receipt` capability, and the store the first
project is published in. It needs the owner's store developer account to be finished.

**Personas:** 💰 Finance · 🔒 Security · 🧪 QA · ⚙️ DevOps

**Current state:** No provider talks to an app store.

**Target state:** `cafebazaar.provider.ts`, a payment provider with the `receipt` capability:
it asks the store's developer API about a purchase token for a package and product, maps the
answer to the capability's states, acknowledges consumption where the API asks, and refreshes its
own access token. Its settings (package name, client id, client secret, refresh token) are
secret-boxed. A scheduled job re-checks recent purchases for refunds and feeds T80.5's reversal.

**Affected files (likely):** `src/services/payments/providers/cafebazaar.provider.ts` (new) and
its test, `src/services/payments/providers/registry.ts`, a schedule in the wallet module,
`docs/extension-points.md`.

**Sub-tasks:**

- [ ] Read the store's current developer API documentation; record what is used.
- [ ] The provider over recorded answers; token refresh.
- [ ] The refund re-check schedule.

**Acceptance Criteria (AC):**

1. Given recorded answers (purchased, consumed, refunded, unknown token), then each maps to the
   capability's state.
2. Given an expired access token, then it is refreshed once and the call retried once; given a
   refresh that fails, then the provider reports "not configured" and ops is told.
3. Given no credentials, then the provider is listed as not configured and no deposit starts
   with it.
4. Given a purchase of package A presented for package B, then `unknown`.
5. Given the refund re-check, then a purchase refunded after it was credited produces T80.5's
   reversal exactly once.
6. Given any log line, then it holds no token and no secret.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests against recorded fixtures.
- [ ] 🔒 The egress host is fixed in code; secrets are secret-boxed and write-only.
- [ ] A real purchase verified once on the stage box, by the owner, recorded on the issue.
- [ ] Full gate green; no AI trace.

**Test notes:** Unit tests over fixtures; no test calls the network.

**Risks / edge cases:** The store's sandbox behaviour is not documented publicly, and its API may
be unreachable from the stage box's network. Both are found by the owner's one real purchase,
which is why it is in the DoD.

---

### T80.14 — The project author's guide, and a reference module `effort:L` · deps: T80.3, T80.6, T80.8

**Goal / why:** "When we want to build a custom project on the core, what do we do, from zero to
a hundred: from registering an endpoint and showing it in the admin panel, to a great many other
things" (owner, 2026-10-10).

**Personas:** 👨‍💻 DX · 📚 Docs · 🧪 QA · 🔒 Security · 📊 Product

**Current state:** `docs/modules.md`, `docs/module-boundaries.md`, `docs/extension-points.md`,
`docs/install.md` and the new-model checklist each describe a part, for a reader who already
works in this repository. No document starts from an empty repository, and no module outside the
three first-party ones exists to copy.

**Target state:**

- `docs/building-a-project.md`, for someone who has never opened this repository. In order:
  1. the project's repository (the incremental fork of D80.6, the `projects/<name>/` folder, the
     CI check that no core file is edited, the rebase per core release);
  2. a module: its folder, unit and definition, and enabling it;
  3. a table: the schema folder, a migration, `db:lock`, and every registry a new model owes;
  4. a public route, a `/me` route and an admin route, with schemas and the response contract;
  5. how an admin route, a permission and a navigation entry reach the panel;
  6. a feature flag and a setting, and reading them;
  7. an error key, and messages in two locales;
  8. a notification event with its template and route;
  9. a worker, a queue and a schedule;
  10. charging the wallet for a call (`withCharge`), and registering an entry kind;
  11. a provider slot of the project's own, with two providers;
  12. reference data and a recipe;
  13. tests (unit, integration, endpoint, the leakage matrix) and the gate;
  14. the OpenAPI document and the typed client for the project's front end;
  15. deploying on Dokploy, secrets, backups;
  16. what a core release asks of the project, and how to ask the core for a missing seam.
- **A reference module**, `test/fixtures/modules/metered-lookup/`, built and tested by the gate:
  one table, one metered call priced from a setting and charged with `withCharge`, a provider
  slot with a fake provider, a `/me` history list by cursor, an admin list with a permission and
  a navigation entry, an error key, a notification event, a schedule, a recipe.
- Every section of the guide links to a file of the reference module.

**Affected files (likely):** `docs/building-a-project.md` (new),
`test/fixtures/modules/metered-lookup/**` (new), `test/unit/building-a-project.test.ts` (new),
`docs/modules.md` (a pointer), `.dependency-cruiser.cjs` (the fixture obeys the module rules).

**Sub-tasks:**

- [ ] The reference module, section by section, each with its tests.
- [ ] The guide, written against the module.
- [ ] The test that every path and command the guide names exists.
- [ ] A dry run on a clean checkout, timed; every gap filed as an issue.

**Acceptance Criteria (AC):**

1. Given the reference module, then the gate builds it and runs its tests, and `deps:check` shows
   it imports only module contracts and public folders.
2. Given the guide, then every repository path and every `npm run` command it names exists
   (a test reads the guide).
3. Given the composition with the reference module enabled and `commerce` disabled, then its
   metered call charges the wallet, and a failing provider releases the hold.
4. Given the reference module's admin route, then it appears in the admin navigation answer for
   a role holding its permission, and not for one without.
5. Given a person following the guide on a clean checkout, then they reach a running instance
   with their own module's route answering. Timed once; the time is recorded in the guide.
6. Given a step the guide has to describe as not possible yet, then it names the issue that
   tracks it.
7. Given the guide, then it names no client and no project.

**Definition of Done (DoD):**

- [ ] All ACs verified; the owner reads the guide.
- [ ] Every gap found is an issue named after the concept, linked from the guide.
- [ ] The reference module is excluded from release images and from the OpenAPI document.
- [ ] Full gate green; no AI trace.

**Test notes:** The reference module's tests are the examples the guide points at: write them to
be read.

**Risks / edge cases:** A guide rots when the code moves. The path test catches a moved file; a
changed behaviour is caught only because the reference module's tests run in the gate. Keep
prose that the module does not exercise to a minimum.

---

### T80.15 — Versioned document acceptance `effort:M` · deps: T80.6

**Goal / why:** "By continuing you accept the terms" is a claim an operator must be able to
prove: which text, which version, when. And a text that changes must be able to ask again.

**Personas:** 🔒 Security · 📊 Product · 🗄️ Data · 🌐 API · 🌍 i18n

**Current state:** Marketing consent exists for notifications
(`src/services/notifications/consent.ts`, `marketing-opt-out.ts`). There is no record that a
person accepted a document, and no way for a module to require one before an action.

**Target state:**

- **Documents**: managed in the panel: a `key` (`terms`, `privacy`, or one a module declares),
  versions with a body per locale and an effective date, and whether acceptance is required.
- **Acceptance**: `POST /me/documents/{key}/accept` `{ version }` records user, document,
  version, time, and the transport's address and device id.
- **Reads**: `GET /documents/{key}` (the current version, public); `GET /me/documents` (each
  required document, its current version, and the version this person accepted, if any).
- **A guard** a route or a module opts into: `requiresAcceptance("key")` refuses with 403
  `documents.acceptance_required` and `details: { key, version }` until the current version is
  accepted. Registration can be set to require chosen documents.
- Acceptance records are part of the data export, and are kept after an account is erased only
  as the retention registry says.

**Affected files (likely):** `prisma/schema/kernel/` (`LegalDocument`, `LegalDocumentVersion`,
`DocumentAcceptance`), `src/services/documents/` (new), routes under `/documents`,
`/me/documents` and `/admin/documents`, `src/plugins/require-acceptance.ts` (new),
`src/services/privacy/export-sections.ts`, `src/services/retention/registry.ts`, reference data.

**Sub-tasks:**

- [ ] The three models and their registry checklist.
- [ ] Admin CRUD with versions; the public and `/me` reads; accept.
- [ ] The guard; the registration setting.
- [ ] Export and retention entries; scenario documents.

**Acceptance Criteria (AC):**

1. Given a required document and no acceptance, then a guarded route answers 403
   `documents.acceptance_required` with the key and the current version.
2. Given acceptance of the current version, then the guarded route is served.
3. Given a new version becoming effective, then the guard refuses again until it is accepted.
4. Given an acceptance of a version that is not the current one, then 409 with its own key.
5. Given a published version, then its body cannot be edited; a change is a new version.
6. Given the data export, then it lists every acceptance with document, version and time.
7. Given another user, then nobody reads or writes this user's acceptances (leakage matrix).
8. Given a document a module declares, then it appears in the panel without a core edit.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; scenario documents written.
- [ ] 🔒 An acceptance cannot be written on another person's behalf, including by an admin.
- [ ] Export, retention and the new-model checklist done for the three models.
- [ ] A `migration` upgrade note; `spec:diff` additive.
- [ ] Full gate green; no AI trace.

**Test notes:** Endpoint tests; the effective-date AC uses a controlled clock.

**Risks / edge cases:** The acceptance's address and device id are personal data kept for proof:
the retention entry states for how long and why.

---

## 🔔 Notifications sweep

- **New, to the user:** the sign-in code by SMS (T80.9), beside the email one that exists.
- **New, to ops:** a hold released by the sweep and a reconciliation mismatch (T80.3); a deposit
  reversed and a wallet frozen by a reversal (T80.5); a receipt provider that lost its
  credentials (T80.13).
- **Deliberately none:** a charge or a credit through the contract. The module that charges
  decides what its user is told, with its own event. A document accepted (T80.15). A client
  refused for its version (T80.12).

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-80.1: Mobile push (FCM) as a channel provider** — the push kind exists and is web push
  only · after the first project's inbox proves insufficient · M
- **IDEA-80.2: Organisation-owned wallets** — the owner-type enum reserves the value · when a
  project needs a shared balance · M
- **IDEA-80.3: A column-encryption helper for a module's sensitive columns** — on the secret box,
  with a searchable hash beside it · with the first project's module · S
- **IDEA-80.4: Wallet balance expiry** — a grant that lapses, as a policy slot · when a project
  asks · M

## Risks & open questions

1. **Scope.** Fifteen tasks before the project's own module is complete. T80.6, T80.9, T80.10 and
   T80.11 are what its first screen (sign-in) needs; T80.2 to T80.4 what its second needs. The
   project starts on T80.14's module skeleton while the rest lands.
2. **The module API is experimental**, and T80.14 is its first real consumer outside the three
   first-party modules. Each gap it finds is an issue, not a patch in a project.
3. **T80.13 cannot be finished without a store account.** It is last on purpose.
4. **IPPanel's current API version** must be read from its own documentation when T80.10 starts.
5. **985 error keys become contract** with T80.6. The task publishes them as they are; pruning
   happens before the release that first carries them, or not at all.
