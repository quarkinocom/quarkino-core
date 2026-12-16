# Wave 4 — A · Identity (task breakdown)

> **Status:** approved 2026-09-16. In progress on `wave4/identity`.
> **Source:** family **A** of `docs/milestones/issue-triage-2026-09-14.md`.
>
> 🔴 **The nine decisions in §6 were delegated, not answered.** The owner's instruction was to take
> them on product and engineering grounds, pick the standard answer, and implement it. Each one is
> therefore recorded below with the reasoning that produced it and the alternative it beat — the same
> record an owner's answer would have left, because a delegated decision that arrives undocumented is
> indistinguishable from one nobody made. Where a decision turned out to be wrong once the code was in
> front of me, the section says so rather than being quietly rewritten.

## 1. Recap

Auth, second factors, sessions, account takeover, guest-order access. The triage put this family
with **R** in one wave of 34; R shipped alone as wave 3 (!276), so A is on its own here.

**It is 21 issues, not 22.** #908 (newsletter account enumeration) was carried in wave 3's twelve and
is `closed` + `status::done`. The triage table was written on 2026-09-14 and is a snapshot; the live
query is the population.

> 🔴 **The wave numbering has diverged from the triage's table and this is the note that says so.**
> The triage planned wave 3 as R+A and wave 4 as M+V. The repository numbers its wave documents by
> execution order — `wave1-tenant-isolation`, `wave2-authorisation-vocabulary`, `wave3-races` — so
> this is **wave 4** and M+V becomes wave 5. Nothing is missing; the two schemes just count
> differently, and a reader holding the triage should know which one they are looking at.

Family A is where account takeover lives. Four of the five highest-consequence issues need a
**product decision before any code**, which is the defining property of this wave and the reason
§6 exists.

## 2. The census — and why the issue list is not the scope

Wave 1's lesson was that 23 issues were one registry. Wave 3's was that twelve were one idiom. This
wave is **not** one pattern — the triage says so, and it is right — but two of its six groups are,
and both are larger than their issues.

### 2.1 The sign-in doors — measured

Three first factors, two gates. Verified against `main` at `d4a3a557`:

| path                                             | eligibility (`deletedAt`, `status`)      | second factor              |
| ------------------------------------------------ | ---------------------------------------- | -------------------------- |
| `POST /auth/password` · `POST /admin/auth/login` | ✅ `eligible()` — `password-login.ts:81` | ✅ `password-login.ts:179` |
| `POST /auth/otp/verify`                          | ❌ nothing                               | ✅ `auth.service.ts:139`   |
| `POST /auth/google`                              | ❌ nothing                               | ❌ nothing                 |

`google-auth.service.ts` imports `issueTokenPair` and calls neither gate. `eligible()` is **private
to `password-login.ts`** and is called from nowhere else, which is the whole of #835.

### 2.2 The population is FIVE call sites, and one of them is a delegation

```
src/services/security/two-factor-login.service.ts:277
src/services/auth/google-auth.service.ts:123
src/services/auth/auth.service.ts:152
src/services/auth/admin-auth.service.ts:127
src/controllers/auth/auth.controller.ts:160     ← postPasswordLogin
```

🔴 **The fifth is a controller, and its gate lives one layer up.** `postPasswordLogin` mints the pair
itself; the eligibility and second-factor decisions happened inside `signInWithPassword`, which
returned an outcome. A registry keyed on _"the function that calls `issueTokenPair` must also call
the gate"_ would flag it as an offender and be wrong.

> That is wave 1's finding verbatim — **an exemption registry whose every instrument inspects a NODE
> cannot see a delegation living in an EDGE**. The registry in W4.1 must be delegation-aware in its
> first commit, not after it fails. `role-lookups.test.ts`'s `GUARD_DELEGATED_TO` is the shape to
> copy, including #1084's key: `file::function::symbol`, never a line number.

### 2.3 The refusal-shape family is at least nine surfaces, and the issues name three

#998 (report schedules), #1004 (imports) and #1050 (timeline) are each _"this surface hides a
catalogue by omission, and the route next door says 403, which recovers it one guess at a time"_.

Nine services in `src/services/` throw a `ForbiddenError` after resolving a catalogue entry:

```
timeline · history · import · order-desk · assist · export · reports/report · reports/annotations · reports/schedule
```

#1004's own text asks for `src/services/export/` to be checked "while this is open". So the issues
are a **sample**. Three of nine were found because three surfaces happened to get endpoint QA.

> 🔴 **When a count keeps growing, suspect the PREDICATE, not the population** — M30's #994 went
> 10 → 16 → 214 on exactly this shape. The scope here is _the rule over the nine_, with a declared
> exemption and a reason wherever 403 is the right answer, and **not** three patches. W4.17 is a
> census task before any of them is touched, and its output may well move the count in either
> direction.

### 2.4 What is NOT a shared shape

Said plainly so the wave is not over-unified: #862, #875, #856, #864, #803, #816 and #817 are seven
separate product questions. There is no registry that answers them and looking for one would waste
the wave. They are grouped below by the decision they need, not by a pattern.

## 3. Corrections to the issues' premises

Read the code before the issue. Four checks, all against `d4a3a557`:

### 3.1 #841 is still live, and the asymmetry is exactly as filed

`powPrefix`/`powSolution`/`captchaToken` are declared in `src/models/admin/admin.schemas.ts:12-14`
and in `ugc.schemas.ts`. They are **not** in the customer auth schema. The customer password body is
still two properties with `additionalProperties: false`. M64 touched the lockout; it did not touch
this.

### 3.2 #864's cheap fix is as cheap as the issue claims

`token.service.ts:35` is `fastify.jwt.sign({ userId }, …)` — a bare claim set. And the function
already holds `refreshTokenRow.id` twelve lines later, so putting the session id in the token costs
no new lookup at mint time. The cost is the **read on every authenticated request**, which is the
decision in §6.4, not the mint.

### 3.3 #857's two functions still disagree, and the disagreement is one line each

`two-factor.service.ts:104` — `Boolean(user.twoFactorEnabledAt)`.
`two-factor-login.service.ts:68-71` — TOTP **or** `userHasWebAuthn(user.id)`.

### 3.4 #853's guard is real; what is missing is the test

`lib/google/verify-id-token.ts` carries the `email_verified` check. `grep -rn "email_verified" test/`
still returns nothing. The issue asks for a **library-level unit test that fails when the check is
removed** — that is a sabotage requirement, not a repair, and it is the cheapest task in the wave.

## 4. The shape of the wave

| phase                                  | issues                          | what it is                                             | needs an owner decision |
| -------------------------------------- | ------------------------------- | ------------------------------------------------------ | ----------------------- |
| **1 — the sign-in gate**               | #834 #835 #838 #841 #853        | one composed gate, three doors, a fail-closed registry | no                      |
| **2 — sessions & second-factor truth** | #864 #856 #857                  | revocation that revokes; what "has 2FA" means          | **yes ×2**              |
| **3 — the admin credential surface**   | #803 #804 #805                  | one stolen cookie is currently a durable takeover      | **yes ×1**              |
| **4 — an admin acting on a customer**  | #816 #817                       | silent takeover; grants that survive demotion          | **yes ×2**              |
| **5 — identity as a credential**       | #862 #875                       | an id treated as a bearer token, on money              | **yes ×2**              |
| **6 — refusals that answer two ways**  | #836 #870 #946 #998 #1004 #1050 | census first, then one rule                            | **yes ×2**              |

**Phase 1 blocks nothing else and nothing else blocks it**, so it goes first: it is the only phase
that can start before the owner has answered anything.

## 5. The plan

Nineteen tasks. Effort is S/M/L in the house scale; the wave is roughly the size of wave 2.

### Phase 1 — the sign-in gate (starts immediately, blocks nothing)

#### W4.1 — one gate every sign-in door passes through `effort:M` · deps: none

**Goal:** make "may this account be signed in, and has it presented what it owes" a single decision
that no path can skip, and make skipping it fail a test rather than a review.

**Current state:** `eligible()` is private to `password-login.ts:81`; `userRequiresSecondFactor` is
called from two of three doors; `google-auth.service.ts` calls neither.

**Target state:** a shared `assertSignInPermitted(user, context)` (name to be chosen in review)
holding both decisions, called by every path before a token pair, plus a `_meta` registry pinning the
five `issueTokenPair` sites with the gate each one relies on — **delegation-aware**, because
`postPasswordLogin`'s gate is in `signInWithPassword`.

**AC:**

1. The registry pins all five sites by `file::function::symbol`, never by line (#1084's rule).
2. A sixth site added anywhere in `src/` fails the registry, naming the file and function.
3. `postPasswordLogin` is declared a delegation to `signInWithPassword` with the reason, and the test
   reads THAT function — asserted by a sabotage that removes the gate from the delegate.
4. Removing the gate call from any one door turns the registry red naming that door.
5. The refusal is indistinguishable from a wrong credential on every door (no ban oracle).

**Test notes:** registry under `test/endpoint/_meta/`; the behaviour belongs in W4.2/W4.3.
**Risks:** the gate must not be a `boolean` both callers interpret — wave 2's lesson is that a check
with an empty refusal set passes everything. The non-vacuity clause is part of this task.

#### W4.2 — #834 the Google path composes the second factor `effort:M` · deps: W4.1

**AC:**

1. An account with TOTP or a passkey signing in through `POST /auth/google` receives
   `{ twoFactorRequired: true, challengeToken }` and **no cookies** — byte-identical in shape to what
   `/auth/otp/verify` returns.
2. `isTrustedDevice` is honoured exactly as `verifyOtpAndLogin` does it.
3. A `LoginAttempt` row is written for the Google path (today `recordAttempt` is never called, so a
   Google sign-in is invisible to the soft lockout and to the security feed).
4. `assessSignIn` runs on this path, or the decision not to run it is written in the file.
5. `authResultSchema` already spreads `...twoFactorChallengeProps`, so no contract change — confirmed
   by `spec:diff` reporting no change.

**Risks:** 3 and 4 are listed in the issue as "the same omission, decide together". A repair that
composes the factor and leaves the path invisible to the lockout has fixed the smaller half.

#### W4.3 — #835 one eligibility rule on all three doors `effort:S` · deps: W4.1

**AC:**

1. `DISABLED` and `deletedAt` accounts are refused by `/auth/otp/verify` and `/auth/google`, with the
   same answer a wrong code gives.
2. **The OTP code is still consumed on the refused attempt** — a refusal must not leave a live code.
3. No `RefreshToken` row, no `lastLoginAt` bump and no `consumeOtpToken` userId backfill for a refused
   account, asserted by reading the rows back.
4. The 200 body never carries the profile of a disabled or tombstoned account.

#### W4.4 — #841 the customer password body can answer its own challenge `effort:S` · deps: none

**AC:**

1. `passwordLoginBodySchema` accepts optional `powPrefix`, `powSolution`, `captchaToken`, as
   `adminLoginBodySchema` already does.
2. `postPasswordLogin` forwards all three, as `admin-auth.controller.ts:23-25` does.
3. Three wrong guesses then the correct password with a solved challenge signs in.
4. A row in `docs/api-versioning.md`: the request contract widens. Additive, so not a break — the row
   says why, and `spec:diff` is read rather than predicted.
5. The gate returning before the password check means failures stay pinned at 3 and the soft lockout's
   threshold of 5 is unreachable from this endpoint — either repaired here or filed, not left unsaid.

#### W4.5 — #838 a challenge is spent once `effort:M` · deps: W4.1

**AC:**

1. One challenge redeemed twice with two different valid second factors: the second is a 401.
2. The spend happens **after** the factor verifies and **before** `issueTokenPair`, so a wrong code
   does not burn a challenge the legitimate person is still using.
3. One login attempt leaves exactly one live refresh chain.
4. A double-submitted redemption is refused or idempotent, never two sessions.

**Risks:** the storage choice (a `jti` + Redis `SETNX`, or a row) is an implementation decision with an
availability question behind it — if Redis is unreachable, does the challenge fail open or closed?
Answer it in the file.

#### W4.6 — #853 the `email_verified` check has a test that can fail `effort:S` · deps: none

**AC:**

1. A unit test on `verifyGoogleIdToken`: a payload with an unverified address is refused, the same
   payload with the claim set is accepted.
2. **Sabotage-verified** — removing the check from `lib/google/verify-id-token.ts` turns it red. This
   is the whole point of the task; a test that passes either way is the defect it exists to prevent.
3. The check is confirmed to sit on the right side of the linking decision, and the answer is written
   in the file: refusing the token outright is a different guarantee from accepting it and refusing to
   link it to an existing account by address.

### Phase 2 — sessions and the truth about second factors (needs §6.3, §6.4)

#### W4.7 — #864 revoking a session ends it `effort:L` · deps: §6.4 answered

**AC:**

1. A revoked session's access token is refused on the next request, not in fifteen minutes.
2. **Independently of 1**, a session that is already revoked cannot revoke anything — this is the
   one-line guard the issue names and it removes the worst outcome on its own.
3. It holds for `DELETE /me/security/sessions/{id}`, `POST /me/security/sessions/revoke-others`,
   `POST /auth/logout-all` and `DELETE /admin/users/{id}/sessions/{sessionId}`.
4. The rotation-chain walk via `replacedByTokenId` still works — `sessions.test.ts` S2 must stay green.
5. The added per-request cost is measured and written down, not estimated.

**Risks:** this changes the shape of the access token and the shared auth guard. Every existing
session becomes unverifiable at deploy unless the guard treats a token with no session claim as valid
until it expires — decide, and write the migration window in the file.

#### W4.8 — #856 a passkey-only account has a way back `effort:M` · deps: §6.3 answered

**AC:**

1. An account with a passkey and no TOTP can recover without a database edit.
2. `regenerateRecoveryCodes` answers such an account rather than `security.2fa_not_enabled`.
3. Whichever shape is chosen, enrolling a passkey on an account with no other factor tells the person
   what they now depend on.
4. A TOTP account's ten recovery codes are unchanged.

#### W4.9 — #857 the 2FA status tells the truth `effort:S` · deps: §6.3 answered

**AC:**

1. `GET /me/security/2fa` reports the factors the account actually has; a passkey-only account is not
   reported as unprotected.
2. `enabledAt` and `recoveryCodesRemaining` stay TOTP facts and are not overloaded.
3. A `breaking-change` label and a row in `docs/api-versioning.md` **if** `enabled` changes meaning
   for any reader — read every BREAKING row first, try to make it additive, and say whether a client
   exists (the owner's 2026-09-07 rule).
4. One function answers "does this account have a second factor", and `two-factor.service.ts` and
   `two-factor-login.service.ts` both call it — pinned so they cannot drift apart again.

### Phase 3 — the admin credential surface (needs §6.5)

#### W4.10 — #804 changing the login email needs the password `effort:S` · deps: none

**AC:**

1. `PATCH /admin/auth/me` changing `email` requires the current password or a valid step-up token.
2. A refused attempt leaves the row unchanged, asserted by reading it back.
3. `admin-session-and-self.test.ts` S3 is **inverted, not deleted**.
4. Changing only `panelLocale` still needs nothing — it is a preference.

#### W4.11 — #805 a password change ends the other sessions `effort:M` · deps: none

**AC:**

1. A session established before the change cannot read an authenticated admin endpoint after it.
2. The session that performed the change still works.
3. S4 is **inverted, not deleted**.
4. The decision about access tokens issued before `passwordChangedAt` is written down with the window
   it leaves.
5. The admin is notified — a password change is a security event and the channel exists.

#### W4.12 — #803 an admin can recover their own password `effort:L` · deps: §6.5, W4.11

The wave's only `type::feature`. Two new endpoints.

**AC:** the six the issue already carries, which are good and are adopted unchanged — end-to-end
recovery with no second admin, an unknown address indistinguishable from a known one in status, body
**and timing class**, single-use expiring tokens, other sessions ended on completion, a bespoke rate
ceiling asserted from the response header rather than by exhausting the budget, and audit rows for
both the request and the completion.

**Risks:** it must not become a way around M64's first-factor lockout, and a failed reset must not
feed it. That interaction is AC 4 of the issue and is the part most likely to be missed.

### Phase 4 — an admin acting on a customer (needs §6.6, §6.7)

#### W4.13 — #816 moving a customer's email is visible `effort:M` · deps: §6.6

**AC:**

1. The **old** address is notified before the column is replaced.
2. The audit row carries `{ from, to }` — today it records neither address, so the one fact an
   investigation needs is the one fact absent.
3. `admin-users-privileged.test.ts` is inverted where it pins the silence.
4. Whether an unverified address may be a login identity is answered in §6.6 and implemented or
   recorded.

#### W4.14 — #817 demotion and grants agree with the words `effort:S` · deps: §6.7

**AC:**

1. Whichever option §6.7 picks, the reason is written next to it.
2. The audit row and the response say what happened to the grants.
3. Consistent with `PUT /admin/users/{id}/roles`, which carries the escalation guards this coarse flip
   never had.
4. Demote → re-promote is driven end to end and the assertion matches the chosen behaviour.

### Phase 5 — identity as a credential (needs §6.1, §6.2 — the critical one)

#### W4.15 — #862 a guest order has a credential `effort:L` · deps: §6.1 · 🔴 `priority::critical`

**AC:**

1. An anonymous caller holding only an order id cannot start a card payment, open an offline payment,
   or submit a receipt against it.
2. The refusal stays a **404**, so it does not confirm the id is real.
3. The legitimate guest path still works end to end from the storefront's own flow.
4. Both policy comments — `payment.service.ts` and `offline-payment.service.ts` — are rewritten to
   state the new rule; they currently document the old one, twice, independently.
5. A migration if the credential is stored on the order; existing guest orders must not become
   unreachable, or the fallback for them is written down.
6. A row in `docs/api-versioning.md` and a `breaking-change` decision.

#### W4.16 — #875 the guest lookup's second factor carries entropy `effort:M` · deps: §6.2

**AC:**

1. Whatever §6.2 decides, `/orders/lookup` and the #862 surface **agree** — one story about what
   authorises a guest.
2. If the decision is "accept", it is written in the file with the reasoning, and this AC is met by
   that paragraph existing.
3. Refusals stay byte-identical between a wrong email and an unknown number.
4. `lookup.test.ts` S9, which pins the sequential-numbering premise, is revisited either way.

### Phase 6 — refusals that answer two ways (census first)

#### W4.17 — the census `effort:M` · deps: none · **blocks W4.18**

**Goal:** count the surfaces before repairing three of them.

**AC:**

1. Every service that resolves a catalogue entry and then throws `ForbiddenError` is listed with its
   sibling read's answer — the nine found so far are a starting point, not the answer.
2. For each, one of: **hide** (404, matching the catalogue's omission), or **declared exemption** with
   the reason, in a registry.
3. The registry fails when a new catalogue surface arrives undeclared.
4. The count is cross-checked against an invariant the system already enforces, not trusted because
   a grep produced it.

#### W4.18 — #998 #1004 #1050 #836 #870 under one rule `effort:M` · deps: W4.17, §6.8, §6.9

**AC:** each surface answers the way W4.17's registry declares; the distinction stays in the **log**,
where precision belongs (`password-login.ts` already draws this line); `docs/api-versioning.md` rows
for any status that changes on a documented contract.

#### W4.19 — #946 a path that names a case checks the case `effort:S` · deps: none

**AC:**

1. `docId` is resolved **within** `id`; a document from another case is a 404 in the same envelope an
   unknown document id already gives.
2. All three handlers — review, download-token, download.
3. `accessibleDocument` takes the case and uses it.
4. A census of sibling `/{parent}/{child}` routes for the same shape — the issue says this becomes a
   security bug the day per-case scoping lands, and assignment already exists.

## 6. Decisions the owner owns

Nine. Six of them block a task; three only shape one. **Nothing in phases 2–6 should start before its
decision is answered** — each one changes what the code is, not how it is written.

### 6.1 🔴 #862 — what authorises a guest to act on their order? (CRITICAL)

Today: knowledge of the order id. It is written down twice, in two services, as policy — so this is a
decision being revisited, not a forgotten guard.

The load-bearing argument is _"the id is unguessable"_. A cuid is unguessable; it is not **secret**.
It travels in URLs, `Referer` headers, browser history, screenshots and support email, none of which
treat it as a credential because nothing tells them it is one. The policy is defensible for reading an
order and arguable for paying one. It is a different question for
`POST /checkout/{orderId}/offline-payment/receipt`, where a stranger **asserts that money has moved**
and an operator's queue exists to act on that assertion. Forge one and the shop ships for free.

| option                                          | cost                                                            | note                                                                  |
| ----------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------- |
| **1. the cart token**                           | smallest — record the originating cart on the order, compare it | the guest already holds it                                            |
| **2. an order access token** minted at checkout | medium                                                          | `authorisedByLink` shows the pattern is already here                  |
| **3. email + order number**                     | medium                                                          | agrees with `/orders/lookup`, but see §6.2 — that pair has no entropy |
| **4. split the policy**                         | —                                                               | keep id-only for read and pay, require a credential for the receipt   |

Option 4 is worth naming because it matches where the consequence actually is, and the issue's own
analysis points at it: one policy is applied uniformly across endpoints of very different consequence.

**A recommendation, since one is owed:** option 1 for the whole surface. It restores a credential the
guest already has, needs no new token to deliver or lose, and makes the receipt endpoint no longer a
bearer-token surface. Option 3 should not be chosen while §6.2 is open.

### 6.2 🟠 #875 — is email + a consecutive order number an authenticator?

Order numbers are `ORD-2026-000001`, `-000002`, a running count — asserted in `lookup.test.ts` S9. So
the pair is one address that is not secret plus an index that is not secret. A successful guess returns
the full delivery address of a named buyer.

Options: a lookup token in the confirmation email · non-sequential order numbers (cheap, but invoice
sequences may need to be gapless — an owner question) · a second factor from the order (postcode,
total) · **accept it and write down why**.

Accepting is defensible for a shop with few customers. It must then be written as accepted, with the
reasoning, so the next reader does not re-derive it — and this AC is met by that paragraph existing.
**This decision and §6.1 must agree.**

### 6.3 🟠 #856 / #857 — what does "this account has a second factor" mean?

One answer serves both issues. Three shapes, not equivalent: issue recovery codes on passkey enrolment
too · let a recovery code satisfy a passkey-only challenge (needed anyway if codes exist, useless
alone) · refuse to leave an account single-credentialled.

**Recommendation:** the first two together. The third is a product change that will annoy exactly the
people who adopted the stronger factor.

### 6.4 🟠 #864 — how immediate must revocation be?

Session id in the access token and one indexed lookup per authenticated request · a Redis denylist (no
database read, a new dependency on every request, and fail-open-or-closed becomes a decision) ·
shorten `ACCESS_TOKEN_TTL` (narrows, does not close).

**Recommendation:** the first — the guard already does a `findUserById`, so it is a second read on a
path that is not read-free today, and it is the only one with no new failure mode. Whichever is
chosen, **the `revoke-others` guard is independent and should land regardless.**

### 6.5 🟠 #803 — the admin reset flow's delivery and shape

Six sub-decisions already enumerated in the issue: delivery channel, enumeration, rate limiting, the
M64 lockout interaction, whether completion revokes other sessions, and audit. The issue's own answers
are sound; this decision is mostly a confirmation, plus the one genuinely open question — **for a
single-admin white-label instance, is email the only channel, and what happens when that mailbox is
the thing that was lost?**

### 6.6 🟠 #816 — may an unverified address be a login identity?

Notifying the old address and recording `{ from, to }` are a few lines and change nothing for the
legitimate use; they should land whatever else is decided. The open question is the third suggestion:
a `pendingEmail` that swaps on verification. It changes the operator's flow, and `markVerified` exists
precisely for the "customer on the phone, address mistyped" case.

### 6.7 🟡 #817 — does demotion drop the role grants?

**Drop them** — "demote" then means what it reads as, at the cost of losing grants on an accidental
demotion — or **keep and say so**, returning the retained keys in the response and the audit. Both are
defensible; the current state, where the retention is invisible, is not.

### 6.8 🟡 #998 / #1004 / #1050 — hide the catalogue, or refuse actionably?

For a **write**, an actionable refusal is worth something: an operator who typed a real key and lacks
the grant can be told which grant to ask for. Against it, the reads on the same surfaces already chose
secrecy for the same information. One surface answering both ways is the state that cannot be right.

**This is one decision, not three**, and W4.17's census may add surfaces to it before it is answered.

### 6.9 🟡 #870 — does the product say whether a phone number is registered?

The two-phase email change already answered this the other way (M34 T34.6b AC 6: _"an address that is
taken is refused without saying so"_), and a phone number is the more sensitive identifier — it is a
direct channel and it is the second factor on SMS accounts. So the product currently holds both
positions, and that is the defect rather than either position being obviously wrong.

Match the email flow (costs a phone-verification flow that does not exist) or keep the message and
meter the probe. Either way **the two identifiers should stop disagreeing**.

## 7. Risks and open questions

### 7.1 🔴 The registry must be delegation-aware in its first commit

§2.2. `postPasswordLogin` gates one layer up. A registry written node-wise will flag it, and the
tempting repair — moving the gate into the controller — would put sign-in policy in a controller to
satisfy a test. Copy `GUARD_DELEGATED_TO`, key it the way #1084 settled, and pin the delegate.

### 7.2 🔴 Several of these issues pin the CURRENT behaviour, and the pins must be inverted in the fix's own commit

At least six say so explicitly: #862, #870, #875, #804 (S3), #805 (S4), #816, #817, #1004, #1050,
#946. **Inverted, not deleted** — a deleted assertion is invisible in review, and wave 3 lost time to
exactly this. Each task's commit carries its own inversion.

### 7.3 🔴 A wave about refusals will be full of tests that pass for the wrong reason

An oracle test asserts that two answers are **identical**. It passes when both are broken in the same
way, and it passes when the endpoint 500s twice. Every such assertion in this wave needs a positive
control in the same file — a case where the two answers legitimately differ — or it is asserting
nothing. This is `4a-quinquagies`' shape and it will recur here more than in any previous wave.

### 7.4 🟠 Timing is an oracle this wave will not close

#803 AC 2 asks for indistinguishable "status, body and timing class". Constant-time behaviour across
a mail send is not achievable by the same means as a byte-identical body, and a test that asserts
wall-clock equality will be flaky. Decide what "timing class" means before writing it, or the AC
produces a test that gets deleted.

### 7.5 🟠 Two contract changes and possibly a third

#857's response shape and #841's request schema are certain; #862's may be. Each needs the row in
`docs/api-versioning.md` **before** the label, every BREAKING row read, an additive form attempted,
and the "does a client exist" sentence written — the owner's 2026-09-07 rule.

### 7.6 🟠 Phase 1 changes login for every user of the instance

Three doors, one gate, in one wave. The eligibility rule newly applies to two paths that did not have
it, so any account that is `DISABLED` or tombstoned and currently signing in through OTP or Google
stops being able to. That is the point, and it should still be checked against the instance's real
data before deploy rather than discovered from it.

### 7.7 Open questions

1. Does any client render `challengeRequired` on the customer sign-in screen at all (#841)? A back end
   that can answer a challenge nobody displays is half a fix.
2. Is `/admin/cases/{id}/documents/{docId}` the only place a path asserts a parent nothing checks
   (#946)? W4.19's census answers it; if the answer is "no", that census becomes its own task.
3. Should #862 and #875 be one task rather than two? They are one story about what authorises a guest,
   and splitting them risks two answers.

## 8. What this wave does not do

- **It does not unify the three sign-in doors into one endpoint.** The gate is shared; the doors stay.
- **It does not add SMS or a phone-verification flow.** §6.9 may ask for one; it would be its own
  milestone.
- **It does not touch M+V** (money, write-path validation), which is the next wave by the triage's
  count and wave 5 by this repository's.

## 9. Decisions taken under the owner's delegation

The owner delegated §6 with a standing instruction: take the product and technical call, pick the
best and most standard option, and record it. Each entry below says what was chosen, what was
rejected, and what it costs — so a later reader can overturn it on the argument rather than on taste.

### 9.1 §6.3 — what "this account has a second factor" means (#856 / #857)

**Chosen: a second factor is TOTP _or_ a passkey, and the two functions that disagreed now read the
same predicate** (`hasAnySecondFactor`). `GET /me/security` gained `hasSecondFactor` and
`passkeys: { count }` **additively**; `enabled` keeps its old meaning — TOTP — so no client that
reads it changes behaviour.

Rejected: redefining `enabled`. It is the field every existing caller reads, and widening a boolean
in place is a change no client can detect.

Cost: two fields where one would do, for as long as `enabled` is kept.

### 9.2 §6.4 — how immediate must revocation be (#864)

**Chosen: the access token carries its session id (`sid`) and the shared guard checks the row.**
Revocation takes effect on the revoked session's very next request.

Rejected: a Redis denylist (a new dependency on every authenticated request, and a new fail-open /
fail-closed decision to own) and shortening `ACCESS_TOKEN_TTL` (narrows the window without closing
it, and slows every session down to pay for it).

Cost: one indexed point read per authenticated request, on a path that already loads the user. And
one deploy window: a token minted before the change carries no `sid` and is honoured until it
expires. Refusing those would sign out everyone holding a live session at the moment of deploy; the
gap is one access-token lifetime, closes by itself, and cannot re-open.

### 9.3 #805 AC4 — access tokens issued before `passwordChangedAt`

**Chosen: no `iat >= passwordChangedAt` floor. The session ROW is the discriminator.** A password
change revokes every other refresh row, and §9.2's guard refuses their access tokens on the next
request — so the window the issue worried about is already closed for any session that has a `sid`.

Rejected: the floor the issue suggests. It cannot tell the acting session from the others, because
the token that _performed_ the change was also issued before `passwordChangedAt`. Honouring AC2 —
"the admin does not sign themselves out" — would then require the response to mint and set a fresh
pair, which is a second mechanism doing the first one's job. The row says WHICH session; the
timestamp only says WHEN.

**The window this leaves**, stated as AC4 asks: an access token minted before §9.2 deployed carries
no `sid` and survives a password change for at most one access-token lifetime. It is the same window
§9.2 already owns, it closes by itself, and nothing mints such a token any more.

### 9.4 §6.5 / #803 AC2 — what "the same timing class" means

**Chosen: neither branch performs an operation whose cost is visible above ordinary request noise.**
Concretely: nothing on the request path hashes a password (the argon2 call happens only on
completion, where the caller already holds the token), and the mail is enqueued rather than sent.
Both branches are one indexed lookup; the eligible one adds one small write.

Rejected: a claim of constant time. It is not achievable across a mail send by the same means as a
byte-identical body, and §7.4 predicted that asserting wall-clock equality would produce a flaky test
that somebody eventually deletes.

The test asserts the order of magnitude — five samples each, medians compared with a deliberately
loose bound. It must never fail on a loaded machine, and it would still fail on a ~100 ms password
hash added to one branch. That is the whole of what the claim is worth, and it is worth stating
rather than implying.

### 9.5 §6.5 / #803 decision 4 — M64's first-factor defences

**Chosen: the reset flow neither reads nor clears it, and a failed completion records no login
attempt.**

Not reading it is what makes a reset a way back IN rather than a second door that is also locked.
Not clearing it is what stops the reset becoming a way AROUND it: a lockout is a statement about a
stream of guesses from somewhere, and it expires on its own.

Not feeding it is the half that matters most and is easiest to miss. If a bad token counted as a
failed attempt, anybody could lock an administrator out of sign-in by posting nonsense at an
unauthenticated endpoint — a recovery path turned into a denial of service, which is the shape M64
itself shipped once (three wrong guesses disabling the correct password).

Cost, stated: an administrator who has tripped the defences AND forgotten their password completes
the reset and still has to get past them before signing in. That is a few minutes, once, in a
situation that is already rare — against the alternative of an unauthenticated endpoint that can
clear a security control.

🔴 **Correction found by the test, not by reading: the defence that engages first is the
anti-automation CHALLENGE, not the lockout.** Three failures from one address and the sign-in answers
`200 { challengeRequired: true }` — to the correct password as well — so the lockout's five is never
reached on this path. The decision above is unchanged and now names the right mechanism; the control
that proves it is live had to be rewritten, and a control asserting the wrong mechanism would have
been retired as flaky rather than read as a finding.

### 9.6 §6.5 — delivery, and the mailbox that was lost

**Chosen: email only, one channel.** The notification engine already carries it and already addresses
an account; a second channel would need a second thing to verify, and there is nothing verified on an
admin account today but the address.

The genuinely open half — _what happens when the mailbox is the thing that was lost_ — has an answer
and it is not a feature: **that case is not a password reset, it is a lost account, and it is settled
out of band.** Adding a second self-service channel would mean adding a second thing an attacker can
take. What this wave does instead is remove the way an address could be taken in the first place
(#804), which is the case that turned "I lost my mailbox" from an operator task into a permanent
lockout.

**Shape:** a single-use, 30-minute, opaque token, stored only as a hash, in the shape the pending
email change and the case-download token already use. Thirty minutes rather than the address
change's twenty-four hours, because following this link REPLACES the credential with no other proof
asked for — the window is the whole of the exposure.

**Completion ends every session** (issue decision 5, "it should"): the person completing it is not
signed in, so every live session belongs to somebody else or to a device they have decided to stop
trusting.

**Audit is two entries, not one** (decision 6). A request is somebody claiming to be this account
from an unauthenticated endpoint; a completion is somebody who read the mailbox. Collapsing them
would lose the only distinction that matters afterwards, and requests with no completion are exactly
the pattern worth looking at. Both are in the customer's own security feed, the REQUEST especially —
"somebody asked to reset your password" is the signal a person can still act on.

### 9.7 §6.6 / #816 — may an unverified address be a login identity?

**Chosen: notify the old address and record both addresses. No pending state, and no change to what
counts as a login identity.**

The measurement in #816 is exact: an operator moves the address, asks for a sign-in code at the new
one, and arrives as the customer with their name attached. Three things could be done about it, and
only two of them are worth doing.

**Done — the old address is told, before the column is replaced.** That is the last moment at which
the real owner can be reached there. The same product already notifies a customer when ONE of their
sessions is ended by support, on the grounds that being signed out by somebody else looks exactly like
a compromise; moving the whole account told nobody. It is also sent on the `markVerified` path, which
is the path an operator taking an account over would actually use — putting the notice beside the
verification mail it skips would have left exactly that path silent.

**Done — the audit row carries `{ from, to, markVerified }`.** The destination was the one fact an
investigation needs and the one fact absent; the only place it could be read was the current row,
which the same actor can change again. The row moved from the controller into the service, because
the service is the last layer that still knows the address being left behind.

**Declined — a pending state that swaps on verification.** It does not close the takeover: an operator
who wants the account passes `markVerified: true`, which exists precisely so an operator can vouch
("customer on the phone, address mistyped"). So it would cost the legitimate flow and leave the
illegitimate one intact — the worst trade available. #816 itself lists it third and frames the fix as
items 1 and 2.

**AC 4, answered: `emailVerifiedAt` is not the lever.** In an OTP-first product, receiving the code IS
the proof of the address — that is why nothing consults `emailVerifiedAt` at sign-in, and it is
coherent rather than an oversight. The lever is who may point an account at an address, and that is
`users:manage`: a permission the product grants deliberately, to insiders, and whose use is now
announced and recorded. An operator entrusted with editing customer records can take an account over;
what changed is that they cannot do it quietly.

**Not done, deliberately: sessions are not revoked.** The account identity is unchanged, and signing a
customer out of their own account because somebody corrected their typo is a worse trade than it
looks.

### 9.8 §6.7 / #817 — does demotion drop the role grants?

**Chosen: option 2 — the grants are KEPT, and the answer says so.** `PATCH /admin/users/{id}/role`
now returns `roleKeys` in both directions, and the audit row carries it.

**Why not option 1, which matches the words better.** Dropping the assignments would turn this coarse
flip into a grant-stripping path with **no rank guard** — doing silently what
`PUT /admin/users/{id}/roles` refuses outright, because that endpoint checks both directions on the
grounds that "a level-40 operator must not be able to remove a super-admin's role and then be the
most powerful account left standing". An operator holding `users:manage` could have demoted a
super-admin and destroyed grants they are explicitly forbidden from removing. The words would have
matched; the security property would have got worse.

There is a second cost: an accidental demotion would destroy grants that, by the rule above, only a
higher-ranked operator may restore. Keeping them makes an accidental demotion recoverable by the
person who caused it.

**AC 3, the consistency the issue asked for, is implemented rather than argued.** Demotion now
requires the actor to outrank every role the target holds — the same `assertOutranks` the grant
surface applies when a role is removed, and for the same reason: demotion leaves the rows and ends the
person's ability to use them, which from the instance's point of view is the same act by another verb.

🔴 **Consequence, stated because it is a real tightening:** `assertOutranks` is strict, so a
super-admin can no longer demote another super-admin — only the `developer` role outranks them. That
is exactly the rule already in force on `PUT /admin/users/{id}/roles`; what changes is that the coarse
flip can no longer be used to get around it. An instance that needs peer-on-peer demotion has the
developer role for it.

**One field, not two.** `roleKeys` reads as "retained" after a demotion and "restored" after a
promotion, and they are one fact: what this account holds. Two names would disagree the first time
somebody read only one.

### 9.9 §6.1 / #862 — what authorises a guest to act on their order? (CRITICAL)

**Chosen: option 1, the cart token, for the whole surface.** A guest order records the SHA-256 of the
`cart_token` it was placed from, and the three endpoints compare it.

**Why not "the id is the credential", which is what it was.** The load-bearing argument was that a
cuid is unguessable. It is — and it is not **secret**. An order id travels in URLs, `Referer` headers,
browser history, screenshots, support tickets and email, and none of those treat it as a credential
because nothing ever told them it is one. It is an identifier being used as a bearer token for a
money-moving action, and the action at the end of the ladder is a stranger asserting that money has
moved, into a queue whose whole purpose is that an operator acts on the assertion.

**Why not options 2 or 3.** An order access token (option 2) is a new artefact to mint, deliver, store
and lose, for a credential the guest already has. Email + order number (option 3) is the pair §6.2 is
about, and choosing it here would have made this surface depend on an authenticator with no entropy.
The cart token is the only option that adds nothing to the flow.

**Why not option 4, splitting the policy by consequence.** It is the tempting one, because the receipt
endpoint is where the damage is. But two policies on one surface is exactly the shape that produced
this: the rule was written twice, in two services, and the receipt endpoint inherited it without
anybody re-examining the trade-off. The structural half of this fix is that the rule now exists ONCE,
in `order-access.ts`, and a future endpoint gets it by asking rather than by somebody copying a
sentence.

**The second path, and why it is not "email is a credential".** A signed-in caller may act on a guest
order carrying their own address. Without it, signing in would LOSE the order — `resolveCartForRequest`
merges and clears the guest cart cookie on the first authenticated request. The address is read off a
session the sign-in already proved and is never compared to anything the caller typed, which is the
whole difference from §6.2's question. An anonymous caller cannot reach that branch.

**AC 5 — the migration, stated.** The column cannot be backfilled: an order does not reference the cart
it came from, so for an order placed before this there is no record of which token it was. Such an
order keeps `NULL`, which the rule treats as "no guest credential", and it is **unreachable by a
guest**. An operator settles it through a payment link — `authorisedByLink`, the mechanism the product
already has for "somebody who cannot authenticate must pay this order". Returning true for a missing
credential "for compatibility" was rejected: it would keep exactly the hole this closes, on every
order an attacker already cares about.

**The refusal stays a 404** (AC 2). A 403 would confirm the id names a real order, which is the one
bit an attacker holding a leaked id is missing.

### 9.10 §6.2 / #875 — is email + a consecutive order number an authenticator?

**Chosen: option 2 — put entropy in the order number.** `nextOrderNumber` now emits
`<prefix><year>-<6-digit ordinal>-<5 random>`, drawn from a 30-symbol alphabet with no character a
person can misread (`I`, `L`, `O`, `U`, `0`, `1` are absent). The ordinal stays, because operators
read these numbers as a sequence and an order placed after another should look like it.

**No, it was not an authenticator.** The pair was one address that is not secret plus an INDEX that is
not secret: `nextOrderNumber` was `count + 1`, so anybody holding one order number — their own —
held the whole range, and a successful guess returns the full delivery address of a named buyer. The
rate limit bounds how FAST a range is walked; it does not make the range unreachable, and a shop with
a few thousand orders a year has a range small enough to walk from one address in a day.

**Why not "accept it and write down why",** which #875 allows and §6.2 repeats. Accepting is
defensible for a shop whose customers are few — but the smallness that makes the shop low-risk is
exactly what makes the range easy to walk, and what a guess returns here is the delivery address of a
named buyer of one-of-one pieces at these values. The argument for accepting gets weaker as the
consequence gets worse, which is the wrong direction.

**🔴 The objection to this option does not apply in this repository.** #875 lists "some jurisdictions
want invoice sequences gapless" as the cost. Invoice numbers are a SEPARATE sequence here —
`nextInvoiceNumber`, its own prefix, counted over `invoice_number` — and they are untouched. That fact
is what made the cheap option available, and it was found by reading the file rather than by
accepting the issue's framing.

**Why not a lookup token in the confirmation email** (option 1): it makes the guest's own path depend
on still having that email, and it changes the storefront. **Why not a second factor from the order**
(option 3): a postcode is absent on an order with no address, and a total is guessable in a shop with
list prices — and both add a field to a form that a person fills in while looking at a screen.

**This agrees with §9.9, which is what §6.2 required.** Acting on an order needs the cart token, a
credential the guest already holds. READING one needs the whole order number, which is now a
credential rather than an index. Neither answer is "an email address authenticates somebody".

**Cost, stated:** the number is five characters longer and less tidy to dictate; the alphabet was
chosen to make dictating it survivable. Orders numbered before this keep their old format and keep
the old property — the space closes as those orders age out of usefulness, and nothing new is issued
without entropy.

### 9.11 §6.8 / #998 · #1004 · #1050 — hide the catalogue, or refuse actionably?

**Chosen: hide it everywhere, and say exactly where "everywhere" stops.** A surface whose catalogue
endpoint publishes only what the caller's grants cover must refuse a withheld key with the same
status and the same body an unknown key gets. A surface whose vocabulary is public may refuse
actionably, and is written down as an exemption with the reason.

**The three issues are one property, and treating them as three is how the third one happened.**
#1004's defect sits on the route NEXT DOOR to a route whose own comment already names the pattern an
oracle — _"a list that hides an importer beside a route that says '403, and yes it exists' tells an
operator exactly what has been kept from them, one probe at a time."_ The argument had been written
down, on the same surface, and the sibling route still shipped the other way. So the deliverable here
is not three patches; it is `test/endpoint/_meta/catalogue-refusals.test.ts`, which derives every
place a caller is refused by comparing their grants against a definition's own `permission` and fails
when a new one arrives undeclared.

**The census found two more than the issues did.** `assertMayAnnotate` (report annotations, reachable
with a GET — the cheapest probe of the four) and `assertMayExport` (the direct export request path).
The second is the more interesting: **two of that function's three callers had already reached the
right conclusion and papered over it locally** — `requireOwnExportSchedule` catches its refusal and
rethrows a 404 with the comment _"so the surface does not confirm what the catalogue withheld"_, and
`requireVisibleExporter` in `presets.ts` throws the 404 directly for the identical condition. Only
the path an operator can actually probe still answered 403. Three places agreeing pairwise and
disagreeing globally is what a per-issue fix produces and what a census prevents.

**The argument for the other option, and why it loses.** An actionable refusal is worth something on
a write: an operator who typed a real key and lacks the grant can be told which grant to ask for,
where a 404 sends them hunting for a typo. That is real, and it is why these were filed as decisions.
It loses because the same surfaces already chose secrecy for the same information on their reads, and
a catalogue that is hidden in one place and confirmed in another is hidden nowhere — the operator
pays the whole usability cost of the hiding and gets none of the protection. Either position is
defensible; holding both is the state that cannot be right, and that is what #998 and #1004 actually
report.

**Byte-identical, not merely the same status.** `report.unknown_report` interpolates the key, so a
refusal thrown without `params: { key }` would answer with different TEXT after being made to answer
with the same code — a shared status with two messages is the same oracle wearing a different hat.
The endpoint tests assert the two bodies match; the registry asserts the error class, because a
structural check cannot read a rendered message.

**#1050 is exempted, and the reason is the distinction the rule turns on.** `confirmTimelineNode`
resolves the node before it can know which capability governs it, because the node is what says so —
the asymmetry is structural, not an oversight. But there is no withheld SET to recover: node ids are
cuids, nothing enumerates them, and the vocabulary (target types, kinds) is public to every admin.
The only fact disclosed is "a node with this id exists", to somebody who already has the id. Accepted,
with the reasoning at the `findUnique` so the next reader does not "fix" it into disagreement with
the tests. The same applies to the history sibling.

**Also exempt, and for a different reason: the export worker.** `runReportExport` refuses a requester
who has LOST the report's permission with a 403 and names it. That is the requester's own job, on a
key they were permitted to use when they asked for it — nothing is learned — and naming it is the one
thing an operator can act on: ask for the access back. Without it the job fails as
`transfer.failed_unknown`, which is strictly worse for the person and no better for anybody else. The
permission is re-checked on that path explicitly, through the same predicate, so the 404 the run path
now throws does not silently become "unknown failure".

**Cost, stated:** an operator who mistypes a report or exporter key and one who lacks its grant now
get the same answer, and the panel cannot tell them apart either. The precise reason is in the log on
every one of these paths. This is the same trade `password-login.ts` made first and states in one
line: the attempt log is precise, and the answer is not.

### 9.12 §6.9 / #870 — does the product say whether a phone number is registered?

**Chosen: meter the probe, keep the message, and state plainly that this narrows the oracle rather
than closing it.**

**What was decided and what was not.** `User.phone` is `@unique`, so a write that collides answers 400
and one that does not answers 200. **The signal is the status, not the message** — which is why the
obvious-looking half of option 1, genericising `account.phone_in_use`, was rejected: it would remove
the only usable hint from the one person with a legitimate collision and leave the enumeration
entirely intact. Closing the oracle means the email flow's shape: accept the write, hold the number as
pending, commit it only when a code sent TO that number comes back. That needs a phone-verification
flow this product does not have — the schema says so in as many words (`UserPhone.verifiedAt` is
_"always null in M54"_, riding on M41's channels, IDEA-54.4). Building it is a milestone, not a task
in this wave.

**So the deliverable is the honest half.** A per-account ceiling of six phone CHANGES an hour,
fail-closed, on `PATCH /me/profile`. Generous for a person — most people change their number a
handful of times in a lifetime — and expensive for an enumerator, who needs one write per candidate.

**Counted on the CHANGE, not on the collision, and that is the whole design.** Metering only the 400s
would leave the complement free, and "this number has no account here" is the same fact read from the
other side. A ceiling on failures would have looked like the fix and measured the wrong event.

**Fail-closed, because `User.phone` is a sign-in IDENTIFIER** — `identifiers.ts` resolves it — and the
degradable counter's own comment names authentication-adjacent actions as the one case that must not
fall back to a per-instance count an attacker multiplies by the number of instances.

**Not a blanket limit on the endpoint.** A request that repeats the number already stored changes
nothing and is not charged, and every other profile field stays editable at the ceiling. A limiter
that stopped somebody fixing their own name would be a bug wearing this decision's clothes; S9c and
S9b assert both.

**Cost, stated:** an authenticated caller can still determine, six numbers an hour, whether a given
mobile has an account here. That is a narrowing of roughly two orders of magnitude on the rate and
not a closure, and this document says so rather than letting the ceiling read as a fix. The two
identifiers still do not agree in KIND — the email change refuses silently, the phone change refuses
and says why — and they cannot until the pending-phone flow exists. What has changed is that the
disagreement is now written down with its price, instead of being the accident #870 found.

**Found in passing, filed rather than fixed:** `PATCH /me/profile` writes `User.phone` — a sign-in
identifier — with no verification at all, so a person can claim a number that is not theirs before its
real owner ever registers. That is a different defect from the oracle, it is out of this wave's scope,
and it is the thing the pending-phone flow would also close.

## 10. Close-out — what shipped, and where each issue's repair lives

Nineteen tasks, twenty-one issues, one branch. Each repair has its own commit; the table is the map,
and it exists because six months from now the label on the merge request is a boolean and this is not.

| Task  | Issue | Commit     | What it does                                                        |
| ----- | ----- | ---------- | ------------------------------------------------------------------- |
| W4.1  | —     | `bbf00541` | one eligibility rule, and a registry over all five token-mint sites |
| W4.2  | 834   | `153a7ca7` | the Google door composes the second factor                          |
| W4.3  | 835   | `092c31d9` | the OTP and Google doors ask whether the account may sign in        |
| W4.4  | 841   | `30cef5f4` | the customer password body can answer its own challenge             |
| W4.5  | 838   | `c22a9b93` | a second-factor challenge is spent once                             |
| W4.6  | 853   | `dfd90ae0` | the `email_verified` check has a test that can fail                 |
| W4.7  | 864   | `78c4a97b` | revoking a session ends it, on the next request                     |
| W4.8  | 856   | `c219e810` | a passkey is not a one-way door                                     |
| W4.9  | 857   | `b7e583ce` | the 2FA status and the login flow give one answer                   |
| W4.10 | 804   | `5ee54a77` | the admin's login email is a credential                             |
| W4.11 | 805   | `d8b2eb92` | a password change ends the other sessions                           |
| W4.12 | 803   | `93da0e3c` | an administrator can recover their own password                     |
| W4.13 | 816   | `12bc84f5` | moving a customer's address is visible from both ends               |
| W4.14 | 817   | `279f7e95` | demotion and the grants agree with the words                        |
| W4.15 | 862   | `3a8cff99` | a guest order has a credential                                      |
| W4.16 | 875   | `485b2c59` | the order number carries its own entropy                            |
| W4.17 | —     | `52d2c213` | the catalogue-refusal census, as a registry                         |
| W4.18 | 1004  | `e62d0fc2` | a withheld importer or exporter is refused as an unknown one        |
| W4.18 | 998   | `b7e6b83d` | a report the caller may not run is refused as an unknown key        |
| W4.18 | 1050  | `52d2c213` | the timeline exemption, with the reasoning at the lookup            |
| W4.18 | 836   | `bcf8bdc8` | the OTP refusal no longer says whether a code is in flight          |
| W4.18 | 870   | `62b9371b` | the phone-number probe is metered                                   |
| W4.19 | 946   | `62b72b55` | a path that names a case checks the case                            |

One commit is not a task: `138d9af2` carries three things the wave's first full gate found — three
unbounded request inputs W4.4 had just shipped, two conformance-allowlist entries for W4.12's public
routes, and a scenario whose premise W4.3 had inverted underneath it.

### What the wave found that no issue reported

- **The `sid` check was in `authenticate` and not in `authenticateAdmin`.** Every one of the session
  issue's own scenarios is a customer one, so a revoked ADMIN session kept full panel access after
  the repair that was supposed to end it. Found by the NEXT task's test.
- **A whitelist that looks like a spread.** `createOrder`'s data literal names every column, so the
  guest credential added to its input type typechecked cleanly and was dropped on the floor — every
  guest order refused its own guest. A comment on the neighbouring write already warned about this.
- **Two more catalogue surfaces than the three issues named**, both found by the census and not by
  reading the issues: the report annotations, and the direct export request path whose own sibling
  callers had already worked around it locally.
- **A sign-in identifier written with no verification at all.** Filed separately; it is the same gap
  that made the phone enumeration impossible to close rather than merely narrow.

### The recurring shape, stated once

Most first-attempt test failures in this wave were **controls that measured something other than the
property they claimed**: a permission gate standing in for a rank guard, a schema bound standing in
for a password policy, `expect(NaN).toBe(NaN + 1)` passing because `Object.is(NaN, NaN)` is true, a
lockout scenario whose random tokens resolved to no account so nothing could be recorded, and a
sabotage that compiled and threw before reaching the line under test. Every one of them was green
before it was right.
