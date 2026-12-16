# #547 + #548 — A person's data: access and erasure (task breakdown)

> Status: **COMPLETE — all six sub-tasks BUILT and green on `feat/547-personal-data-rights`, NOT
> merged. #548 (the erasure gap) and #547 (the right of access) are both answered.**
>
> Two issues, one programme. **#548** (the erasure gap) is a defect found while scoping **#547**
> (the right-of-access export), and the owner decided on 2026-08-26 to fix it FIRST, in its own MR,
> using the classification #547 needs anyway.

## Recap — goal (from → to)

- **From:** the two halves of the same law are in opposite states. **Erasure** exists but is a
  hand-written list: `softDeleteUserIfAllowed` scrubs the `users` row and handles nine related
  models, while **twenty-eight** of the thirty-seven models that carry a link to a person were never
  classified — including `PublicProfile` (a published handle, bio and avatar), the person's
  passkeys, their recovery codes and, since M34, a live routable address in `pending_email`.
  **Access** does not exist at all: there is GDPR erasure and three ADMIN CSV exports, and no way
  for a person to obtain their own data. M34 T34.3a assumed a `gdpr-export.service.ts` that has
  never been written, which is how this was found.
- **To:** one classification of every model, read by BOTH rights, so they cannot drift; an erasure
  that removes or deliberately retains every piece of personal data with the reason recorded; and a
  self-service, asynchronous export delivered by a single-use expiring link, in a structured JSON
  document that satisfies Art. 15 and Art. 20 at once.

**Effort:** L (six sub-tasks, all M). **Deps:** none — M34 is merged (`2446f9f`).

## Entry criteria

- [x] `main` at `2446f9f`, M34 merged, green gate (409 files / 3327 tests).
- [x] Owner decisions taken 2026-08-26 (below).
- [x] Research done and cited (below) — the Technical Research Rule.

## Owner decisions, 2026-08-26

| Decision         | Answer                                                                                                                                                                  |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The erasure gap  | **Fix the whole gap now, its own MR**, before the export.                                                                                                               |
| Retaining orders | **Confirmed 2026-08-26.** Orders, payments, the wallet ledger and the audit log are retained on accounting and audit grounds; the retained rows stop naming the person. |
| Delivery         | **Async job → emailed signed link.** Identity proved twice: recent re-auth AND control of the mailbox.                                                                  |
| Format           | **One versioned JSON document.** Media referenced by signed URL, not embedded.                                                                                          |
| Classification   | **One map, both readers.** Two lists would drift with nothing noticing.                                                                                                 |

## What the research says, and what it decided here

Art. 15(3) requires "a commonly used electronic format"; the _structured, machine-readable_
requirement belongs to Art. 20 portability. **JSON satisfies both**, and a plain dump without field
labels satisfies neither — which is why the bundle is sectioned and versioned rather than a blob.
([Legiscope on Art. 20](https://www.legiscope.com/blog/data-portability-right.html) ·
[Art. 15 text](https://gdpr-library.com/article/15))

Recital 64 asks a controller to use **"all reasonable measures to verify the identity"** of a
requester, proportionate to the sensitivity of the data.
([Recital 64](https://gdpr-info.eu/recitals/no-64/) ·
[verification practice](https://complydog.com/blog/verify-identity-for-gdpr-requests)) A full export
is the most attractive request an attacker holding a stolen session can make, so a session cookie
alone is not "reasonable measures". The chosen shape asks for a **fresh step-up** to request and
delivers to the **account's own mailbox**, so the attacker needs the session _and_ the mailbox — and
the real owner is told either way.

Industry practice for the delivery itself is an asynchronous job, a link that expires in a defined
window, and a rate limit tight enough that a compromised account cannot scrape.
([SaaS export handler](https://yaro-labs.com/blog/gdpr-data-export-handler)) A self-service portal
where a person can obtain their data at any time **exceeds** the minimum, which is the standard this
codebase should hold itself to given it already ships erasure.

**The Quark precedent is empty.** `quark-core` mentions GDPR twice — a pricing-page bullet and a
roadmap line — and implements neither right. There is nothing to mirror and nothing to avoid; the
research and the existing code are the only two inputs.

## What the existing code already gives us

| Need                                                              | What is already there                                                                                               |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| A per-model map with a meta-test that fails when the schema grows | `src/services/authz/scoped-tables.ts` + `test/unit/scoped-tables.test.ts` — the exact shape, proved over 105 models |
| A single-use, IP-recorded, expiring download token                | `DownloadGrant` (M18) and `CaseDownloadToken` — two working precedents                                              |
| An unconditional recent-auth wall                                 | `buildFreshStepUpGuard` in `src/plugins/step-up-guard.ts` (M34 T34.1b)                                              |
| Background work with a queue and a worker                         | `src/lib/queue/queues.ts` + nine workers                                                                            |
| Object storage                                                    | S3-compatible, configured in `src/config/env.schema.ts`                                                             |
| The security section of the bundle                                | `listSecurityActivity(userId)` in `src/services/security/activity-feed.service.ts` (M34 T34.3a)                     |
| An erased actor rendered as a tombstone                           | `src/services/actor/actor.ts`                                                                                       |

## Task dependency order

```
T547.1a  the classification  ──┬──►  T547.1b  erasure reads it   [#548, ships first]
                               │
                               └──►  T547.2a  bundle: identity & security
                                        └──►  T547.2b  bundle: commerce, content, cases
                                                 └──►  T547.3a  request + job + state
                                                          └──►  T547.3b  delivery + notice + sweep
```

**Effort roll-up:** 6 × M. #548 closes after T547.1b; #547 after T547.3b.

---

### T547.1a — One classification of personal data `effort:M` · deps: none ✅ BUILT

**Goal / why:** Both rights ask the same question of every model — is this data about a person, and
what happens to it? Asked twice, the two answers drift: a model exported but not erased, or erased
but not exported, and nothing notices.

**Personas:** 🔒 Security · ⚖️ Legal · 🗄️ Data

**Current state:** No such map. Erasure hard-codes nine models inside a transaction in
`src/repositories/user/user.repository.ts`; nothing enumerates the rest. `scoped-tables.ts`
classifies all 105 models for a different question (which organisation owns a row) and its test
fails when the schema grows and the map does not — the mechanism exists, the map does not.

**Target state:** `src/services/privacy/personal-data.ts` classifying **every** model on two axes,
with the reason required wherever the answer is "no".

**Affected files (likely):** new `src/services/privacy/personal-data.ts`, new
`test/unit/personal-data.test.ts`.

**Sub-tasks:**

- [ ] The two axes: `export: "full" | "summary" | "none"` and `erase: "delete" | "detach" | "scrub" | "retain"`, each `none`/`retain` carrying a `reason`.
- [ ] How a row is found from a person: `by: "userId"` | a named parent it inherits through | `"email"` — because `OtpToken`, `NewsletterSubscriber`, `DownloadGrant` and a guest `FormSubmission` hold personal data with **no user link at all**.
- [ ] Classify all 105 models; the 37 person-linked ones are the substance.
- [ ] The meta-test: every model in `schema.prisma` appears exactly once; every `none`/`retain` has a reason over 30 characters; the map names no model that does not exist.

**Acceptance Criteria (AC):**

1. Given a model added to `schema.prisma` and not to the map, then `test/unit/personal-data.test.ts` fails naming it.
2. Given a model classified `export: "none"` or `erase: "retain"`, then a reason is required and the test fails on a missing or trivial one.
3. Given the map names a model that no longer exists, then the test fails — a stale entry is a hole.
4. Given `Order` / `PaymentTransaction` / `AuditLog`, then they are `retain` with the accounting-and-audit reason stated, **not** absent.
5. Given `OtpToken` / `NewsletterSubscriber` / `DownloadGrant`, then they are reachable `by: "email"`, so an erasure and an export both find rows that carry no `userId`.
6. Given the map, then it imports no service — pure data, like the notification-event and preference registries, so it cannot introduce an import cycle between erasure and export.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Every one of the 105 models classified, with a reason wherever the answer is negative
- [ ] `docs/authorization.md` (or a new `docs/privacy.md`) records the two axes and why they are one map
- [ ] Green gate; no AI trace

**Test notes:** the corpus is `schema.prisma` parsed at test time, exactly as `scoped-tables.test.ts`
does it — never a hand-copied list, which is the failure mode being designed out.

**Risks / edge cases:** a model whose rows are personal for one column and business for another
(`FormSubmission` holds both an answer and a submitter). The axis must be per-model with a documented
per-column note, not a silent whole-row verdict.

---

### T547.1b — Erasure reads the map, and closes what it finds `effort:M` · deps: T547.1a ✅ BUILT

**Goal / why:** #548. What survives an erasure today is not a decision — it is a hand-written list
that every schema change since has quietly fallen outside of.

**Personas:** 🔒 Security · ⚖️ Legal

**Current state:** `softDeleteUserIfAllowed` scrubs a fixed field list on `users` and handles nine
related models. Twenty-eight person-linked models are untouched. On the row itself, `pending_email`
(**a live routable address**, M34 T34.6b), `username`, `preferences`,
`email_verification_token_hash` and `password_changed_at` all survive. Whole tables survive:
`PublicProfile`, `WebAuthnCredential`, `RecoveryCode`, `TrustedDevice`, `PasswordHistory`,
`UserNotification`, `SavedView`, `SavedArticle`, `AdminNavPref`, `Cart`, `UserCustomerGroup`.

**Target state:** the erasure is DRIVEN by the map. A model classified `delete` is deleted, `detach`
is detached, `retain` is left alone **because somebody decided so**, and a model nobody classified
cannot exist — the meta-test refuses it.

**Affected files (likely):** `src/repositories/user/user.repository.ts`,
`src/services/user/admin-user.service.ts`, `src/services/admin-bulk/users.bulk.ts`, new
`src/services/privacy/erasure.service.ts`, new `test/endpoint/admin/user-erasure.test.ts`.

**Sub-tasks:**

- [ ] Move the erasure into `privacy/erasure.service.ts`, iterating the map inside one transaction.
- [ ] Replace the hand-written `users` field list with one derived from the map's column notes, so a new column cannot fall outside it silently.
- [ ] Close every gap the map exposes, including the M34 regression.
- [ ] Make the bulk erasure path (`users.bulk.ts`) call the same service — one door.

**Acceptance Criteria (AC):**

1. Given an erased account, then no column on its `users` row holds a routable identifier: `email` is the tombstone, and `pending_email`, `username` and `preferences` are null.
2. Given an erased account, then `PasswordHistory`, `WebAuthnCredential`, `RecoveryCode`, `TrustedDevice` and `PublicProfile` rows for it are **gone** — asserted by row count, not by an endpoint answering 404.
3. Given an erased account, then its `Order` and `PaymentTransaction` rows survive, and reading one renders the actor as the erasure tombstone rather than a name (`actor.ts`).
4. Given a model classified `delete` in the map, then a test derived FROM the map proves no row for the erased user remains — so adding a model to the map without wiring it fails.
5. Given the bulk erasure action, then it produces byte-identical database state to the single erasure — one door, proved by comparing both.
6. Given an erasure, then it is one transaction: a failure part-way leaves the account intact rather than half-erased.
7. Given a person with no rows in a classified model, then the erasure is still a success — an empty delete is not an error.

**Definition of Done (DoD):**

- [ ] All ACs verified, including the map-derived sweep (AC4)
- [ ] #548's table of survivors is empty when re-run against a freshly erased account
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC4 is the one that matters and the one that must not be hand-written — iterate the
map in the test, query each `delete` model by the erased user's id, assert zero. A sabotage probe
that removes one model from the erasure loop must turn it red.

**Risks / edge cases:** a `delete` on a model another row points at with a restrictive FK. Order
matters inside the transaction, and the map should carry it rather than the loop guessing.

---

### T547.2a — The bundle: identity, account and security `effort:M` · deps: T547.1a ✅ BUILT

**Goal / why:** The half of the export that is about the person themselves rather than what they
bought. It is also the half most likely to leak somebody else's data, because security records name
other actors.

**Personas:** 🔒 Security · ⚖️ Legal · 🌍 i18n

**Current state:** nothing. `listSecurityActivity(userId)` (M34 T34.3a) already composes the
security section's content and is allow-listed and address-free by construction.

**Target state:** `src/services/privacy/export-bundle.ts` producing a versioned document —
`{ schemaVersion, generatedAt, subject, sections: { … } }` — with the identity, account, security
and consent sections filled from the map.

**Affected files (likely):** new `src/services/privacy/export-bundle.ts`,
`src/services/security/activity-feed.service.ts` (reused, not changed), new
`test/integration/export-bundle.test.ts`.

**Sub-tasks:**

- [ ] The envelope: `schemaVersion` (so a future shape change is a version, not a surprise), `generatedAt`, and the subject's own identifiers.
- [ ] Sections: profile, addresses, identifiers and sign-in methods, preferences, consents (marketing + newsletter), security activity, sessions and trusted devices.
- [ ] Redaction rules: never a token, never a hash, never a secret — a passkey is listed by its label and creation date, never by its credential material.
- [ ] Every section is driven by the map, so a model classified `export: "full"` and not rendered fails a test.

**Acceptance Criteria (AC):**

1. Given a bundle, then it contains no `passwordHash`, no `twoFactorSecret`, no recovery code, no token hash and no session token, at any nesting depth.
2. Given a bundle, then it contains no other person's identifier — a security event caused by an operator names the ACT, not the operator's address (the T34.3a rule, carried forward).
3. Given a model classified `export: "full"` in the map, then a test derived from the map finds its section in the bundle — a model classified and not rendered fails.
4. Given a model classified `export: "none"`, then it appears nowhere in the bundle.
5. Given two accounts, then one account's bundle contains no row belonging to the other, asserted over ids rather than over a count.
6. Given a bundle, then `schemaVersion` is present and pinned by a test, so changing the shape is a deliberate act.
7. Given an account with nothing in it, then the bundle is still well-formed: empty sections, not missing ones.

**Definition of Done (DoD):**

- [ ] All ACs verified
- [ ] A sabotage probe that unscopes one section's query turns AC5 red
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC1 is a recursive walk of the serialised bundle against the forbidden-key list, not
a spot check on the top level — the existing `expectNoPii` helper is the model.

**Risks / edge cases:** the security section is the one that grows on its own as new audit actions
are added. It must inherit T34.3a's allow-list rather than starting a second one.

---

### T547.2b — The bundle: commerce, content and cases `effort:M` · deps: T547.2a ✅ BUILT

**Goal / why:** The rest of what a person can ask for, and the part with the most retained-business
tension: an order is the person's data AND the shop's accounting record.

**Personas:** ⚖️ Legal · 💳 Commerce · 📝 Content

**Current state:** nothing.

**Target state:** the remaining sections — orders and their lines, payments (never card data),
wallet ledger, cases and their documents (by reference), UGC posts and reactions, saved articles and
form submissions.

**Affected files (likely):** `src/services/privacy/export-bundle.ts`, new
`test/integration/export-bundle-commerce.test.ts`.

**Sub-tasks:**

- [ ] Orders, lines, shipments and the tax snapshot as they were at the time — the frozen snapshot, not a re-computation.
- [ ] Payments as records, never instrument data: a Stripe reference and an amount, never a PAN, never a token.
- [ ] Case documents and uploaded media by **signed reference**, not embedded — the format decision.
- [ ] UGC in the state it is in, including moderation outcome, because that is data about them.

**Acceptance Criteria (AC):**

1. Given an order in the bundle, then its totals match the stored snapshot exactly — the export reads history, it does not recompute it.
2. Given a payment, then no card number, no payment-method token and no provider secret appears anywhere.
3. Given a case document or an uploaded asset, then it is a signed, expiring reference rather than embedded bytes, and the reference resolves only for the subject.
4. Given a UGC post that was rejected, then the bundle says so — a moderation decision about a person is data about that person.
5. Given a guest order later claimed by the account, then it is included; given one that was never theirs, then it is not.
6. Given an account with a thousand orders, then the bundle builds within the job's budget and the test states the measured number.

**Definition of Done (DoD):**

- [ ] All ACs verified
- [ ] AC6 measured, not asserted vaguely
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC2 belongs in the recursive walk from T547.2a, extended with the payment key list.

**Risks / edge cases:** an account whose rows span organisations. The bundle is the PERSON's data
across the instance and must not be narrowed by the acting organisation — the one place in this
codebase where an org filter would be wrong.

---

### T547.3a — The request, the job and its state `effort:M` · deps: T547.2b ✅ BUILT

**Goal / why:** A full export is expensive to build and the most attractive request an attacker
holding a stolen session can make. Both facts point the same way: asynchronous, walled, and rate-limited.

**Personas:** 🔒 Security · ⚙️ Ops

**Current state:** nothing. BullMQ, nine workers and `buildFreshStepUpGuard` are all in place.

**Target state:** `POST /me/data-export` behind a fresh step-up and a rate limit; a
`DataExportRequest` row carrying the state; a worker that builds the bundle and stores it; and
`GET /me/data-export` reporting the state.

**Affected files (likely):** `prisma/schema.prisma` (+ migration), new
`src/services/privacy/data-export.service.ts`, new `src/lib/queue/workers/data-export.worker.ts`,
`src/lib/queue/queues.ts`, new `src/routes/account/data-export.routes.ts`,
`src/plugins/impersonation-denylist.ts`, `scripts/endpoint-inventory/bundle-map.ts`.

**Sub-tasks:**

- [ ] `DataExportRequest`: state (`pending` → `ready` | `failed` | `expired`), the token hash, the expiry, the stored object key.
- [ ] The endpoints, behind `fastify.authenticate` + `buildFreshStepUpGuard`, rate-limited to one live request at a time and a documented ceiling per day.
- [ ] The worker: build, store, stamp, notify. Failure is a recorded state, never a silent nothing.
- [ ] Deny both on the impersonation denylist — an operator must never be able to request a customer's whole data bundle.

**Acceptance Criteria (AC):**

1. Given a session with no recent re-auth, then the request is refused with the step-up challenge and no job is enqueued.
2. Given an impersonated session, then both routes are denied and the refusal is audited with both identities.
3. Given a request while one is already pending, then the second is refused (or supersedes, per the documented choice) — never two jobs building the same bundle.
4. Given a request, then the daily ceiling bites and the refusal is a documented 429.
5. Given a job that throws, then the row is `failed` with the reason, and the person is not left watching a `pending` that will never move.
6. Given a completed job, then no bundle content is written to a log, a job payload or an error message.
7. Given `GET /me/data-export`, then it reports the caller's own request only, and another account's id is unreachable — there is no id in the route.

**Definition of Done (DoD):**

- [ ] All ACs verified
- [ ] The endpoint inventory and bundle map regenerated; the new endpoints land inside the ten-endpoint cap
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC6 needs a real assertion over the captured log output, not a reading of the code.

**Risks / edge cases:** the M30 bundle cap. Bundle ids are contiguous and phase-ordered, so a NEW
bundle renumbers all 62 and desyncs the GitLab issues cut from them. Place these endpoints in a
bundle with room, as T34.6b had to.

---

### T547.3b — Delivery: one link, once, and then gone `effort:M` · deps: T547.3a ✅ BUILT

**Goal / why:** A built export sitting in object storage is the single most valuable object this
system produces. It should exist for as short a time as possible and be reachable exactly once.

**Personas:** 🔒 Security · 🔔 Notifications · ⚙️ Ops

**Current state:** nothing. `DownloadGrant` and `CaseDownloadToken` are two working precedents for a
single-use, IP-recorded, expiring token.

**Target state:** a notification carrying a single-use, expiring link; `GET /data-export/:token`
streaming the bundle once; and a sweep that deletes both the row and the stored object when the
window closes.

**Affected files (likely):** `src/services/privacy/data-export.service.ts`,
`src/services/notifications/events/account.events.ts`, new
`src/lib/queue/workers/data-export-retention.worker.ts`, `src/services/settings/*`.

**Sub-tasks:**

- [ ] `account.data_export_ready` — to the account's own address, and **never silenceable** (`silenceable.ts`): it answers a legal request the person made.
- [ ] The download route: token in the path, hashed at rest, single-use, expiring, IP recorded.
- [ ] A TTL setting in an instance-only group (a control, not a preference — the #153 classification).
- [ ] The sweep: expired requests lose their stored object as well as their row.

**Acceptance Criteria (AC):**

1. Given a completed export, then the notice goes to the account's **current** address — and a pending email change does not divert it (M34 T34.6b).
2. Given the link, then it works once; a replay is refused and the second attempt is recorded.
3. Given an expired link, then it is refused and the stored object is gone — asserted against storage, not against the row.
4. Given the token, then only its hash is stored, so a leaked database row cannot fetch the bundle.
5. Given a person who never downloads it, then the sweep removes the object within the configured window and the row records why.
6. Given the notification event, then a preference cannot silence it, proved by the T34.6a registry guard.
7. Given the download, then it requires the session too — possession of the URL alone is not enough (the research's explicit warning).

**Definition of Done (DoD):**

- [ ] All ACs verified, AC3 and AC5 asserted against storage
- [ ] `docs/privacy.md` records the delivery model and the TTL decision
- [ ] #547 closed; green gate; 🔒 security cleared; no AI trace

**Test notes:** AC7 is the one a reviewer should look for. A signed URL that works without a session
is the failure mode the research calls out by name.

**Risks / edge cases:** an export requested, then the account erased before download. The sweep must
handle a subject that no longer exists, and the erasure must delete the stored object — which is
itself a line in the T547.1a map.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-547.1 — One expiring-token model.** `DownloadGrant`, `CaseDownloadToken` and the new export token are the same object three times: a hashed token, an expiry, a single use, an IP. A shared model would make the security property provable once · target: after this lands · effort M.
- **IDEA-547.2 — A privacy dashboard.** One `/me/privacy` surface listing what is held, why, for how long, and the two buttons. The research calls this the standard that exceeds the minimum · target M40 · effort M.
- **IDEA-547.3 — Erasure preview.** Show a person exactly what an erasure would remove and what would be retained, from the same map, before they confirm · target M40 · effort S.
- **IDEA-547.4 — Retention horizons in the map.** A third axis: how long each model keeps a row. It would let the retention sweeps that exist (login attempts, audit) be generated rather than written · target M41 · effort M.

## Risks & open questions

- **The map is the whole programme.** If T547.1a is cut thin, both rights inherit the thinness. It is
  deliberately first and deliberately its own sub-task.
- **Retention vs erasure is a legal judgement, not an engineering one.** Orders, payments and audit
  rows are proposed as `retain` on accounting and audit grounds. That proposal needs the owner's
  confirmation before T547.1b ships, since it is the one part of this a court would read.
- **The M30 bundle cap** will bite T547.3a, as it bit T34.6b. Placement needs deciding before the
  endpoints are written, not after the generator refuses them.
- **Open question:** should an export be available to an account with a pending erasure, or does
  requesting erasure close the access window? The law allows both readings; the codebase has no
  pending-erasure state today, so the default answer is "not applicable" — worth recording rather
  than discovering later.
