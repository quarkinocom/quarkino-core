---
id: POST /auth/google
auth: public
feature: "—"
test: test/endpoint/auth/google.test.ts
dependsOn: []
settings:
  - auth_methods
  - auth_google_enabled
i18n: n/a
notes: "The link is an outside identity under the provider `google` (M81 T81.22). The second factor is composed and a disabled account refused, by its subject as by its address (#834, #835)."
perf:
  notBenchable: "verifies an id_token against Google's keys and is rate-limited to 20/10min — a load test would measure Google and the limiter"
---

# POST /auth/google — scenarios

- **Auth:** public → issues a session
- **Rate limit:** 20 / 10 minutes per IP (a generous abuse ceiling, not a security control — no brute-forceable secret is involved, the token is signed by Google)
- **Test:** `test/endpoint/auth/google.test.ts`, and `test/endpoint/auth/google-identity.test.ts` for T1 to T14

## What this endpoint is for, and the thing a status code does not describe

It turns a Google credential into one of **our** accounts, and the interesting decision is not
authentication — Google did that — but **identity resolution**. Three cases, in order
(`google-auth.service.ts:50`): a known `sub` reuses its link; an unknown `sub` whose email matches
an existing account **links to that account** rather than creating a second one; neither exists and
both are created.

That middle case is the one to understand. It means **the email claim is a key into existing
accounts**, so everything downstream depends on `verifyGoogleIdToken` refusing a credential whose
`email_verified` is false (`lib/google/verify-id-token.ts:41`). If that check ever went away,
anybody able to mint a Google account bearing another person's address would inherit that person's
account here. The check is a single `if` in a library this endpoint's tests mock out, which is
worth knowing: **no endpoint scenario in this file can prove it**, and nothing else in the suite
asserts it either. Recorded rather than papered over.

## The link is an outside identity (M81 T81.22)

The door used to keep its link in a table of its own (`google_identities`). It is now a row of
`external_identities` under the provider `google`, declared by the kernel as a module declares a
messenger, with Google's `sub` as the subject: the door finds, links and refuses through the
identity service ([`identities.md`](../../../identities.md)), so unlinking and merging are written
once. What the door answers did not change, and `google.test.ts` passes as it stood. The scenarios
of the move are T1 to T14 of the table below, in `test/endpoint/auth/google-identity.test.ts`.

- **The middle case above stays the door's own.** The identity contract never finds an account by
  an address a provider reports. Google's verified address is the one this instance has always
  taken on a provider's word, so the account is found or made here by email, as before, and then
  linked through the service.
- **In steps.** A migration copies every old row (T1: one copy per row, by the row's own id, so
  a second run changes nothing; T2: a row it cannot place fails it with the count). The door reads
  the new table only (T3 with the copy, T4 without it, the same request) and writes it alone (T5). The
  old table is empty since the release after `1.0.0-rc.5` (T14), nothing asks for it (T13), and the
  release after that one drops it.
- **The service's refusals are answered as a token that did not verify is** (401, one key): a
  deactivated account found by its subject (T8), and an address whose account already has another
  Google account linked (T7), which the old table refused with an unhandled error.
- **A Google link is now read and removed like any identity**: `GET /me/identities` lists it and
  `DELETE /me/identities/google` removes it (T11). The address still signs the
  person in afterwards, and links again.

## Two defects this bundle found here, both repaired

- ✅ **#834 — FIXED in wave 4.** The second factor is composed: like every other first factor the
  door asks `userRequiresSecondFactor`, and for an account with a second step answers 200
  `{ twoFactorRequired, challengeToken }` with no cookies and no session. The challenge is redeemable
  at `POST /auth/2fa` (S7, T9).
- ✅ **#835 — FIXED in wave 4.** A deactivated or soft-deleted account is refused, by its subject as
  by its address, byte-identically to a token that does not verify (S8, T8).

A Google sign-in now writes a `LoginAttempt` row, so it shows in the soft lockout and the
security-activity feed. `assessSignIn` (the risk evaluation) is still not called on this door, as on
`/auth/otp/verify`: it is one decision for both passwordless doors.

## The lenses

- **customer** — the response is `{ user, isNewUser }`. `isNewUser` is the only thing that tells
  somebody their account was just created versus recognised, and it is load-bearing for the client's
  onboarding fork. Claim "the body might carry the Google picture URL or the raw `sub`" — dismissed,
  the response goes through `userProfileSchema` and S6 asserts the whole body against the PII list.
- **ux** — a person who signed up by email code and later uses the Google button lands in the _same_
  account (S3). The alternative, two accounts on one address, is the failure this linking exists to
  prevent, and it is worth a scenario of its own rather than a line in the happy path.
- **super-admin** — `auth_methods` turns the whole method off, and `GET /auth/config` also folds in
  `GOOGLE_CLIENT_ID` being present. Claim "`assertMethodEnabled` should refuse when the client id is
  missing too, since the descriptor reports it as disabled" — **survives as a note, not a scenario**:
  the endpoint answers 401 in that case anyway, because `verifyGoogleIdToken` calls
  `requireEnv("GOOGLE_CLIENT_ID")`. The refusal is right; the _reason_ differs from the descriptor's,
  which is a wrinkle, not a hole.
- **operator / ui** — nothing here. The endpoint has no admin surface and returns no list.

| #   | Given / When                                                                | Then                                                                                                                                                                                                     | Class                  |
| --- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | a first-time verified credential                                            | 200 `{ isNewUser: true, user }`; **round-trip** — the `User` row is stored lower-cased with `emailVerifiedAt` set, the Google link carries the `sub`, and the issued cookie authenticates `GET /auth/me` | happy 200 · round-trip |
| S2  | a _different_ input — the same `sub` a second time                          | 200 `isNewUser: false`; exactly one `User` and one `ExternalIdentity`                                                                                                                                    | happy 200              |
| S3  | a `sub` never seen, whose email already has an account from the code flow   | 200 `isNewUser: false`; the identity links to the **existing** user; no duplicate account                                                                                                                | happy 200 · round-trip |
| S4  | body with no `idToken`                                                      | 400 `REQUEST_VALIDATION` with `details.fields` naming `idToken`                                                                                                                                          | validation             |
| S5  | a credential Google refuses                                                 | 401; no cookies; no `User` created                                                                                                                                                                       | negative               |
| S6  | any success body                                                            | no `passwordHash`, `twoFactorSecret`, recovery codes or raw token, at any depth                                                                                                                          | pii                    |
| S7  | 🔴 an account with a second factor enrolled                                 | 200 `{ twoFactorRequired, challengeToken }` with no cookies, and the challenge is redeemable (#834)                                                                                                      | security               |
| S8  | 🔴 an account with `status: DISABLED`                                       | refused, byte-identically to a token that does not verify (#835)                                                                                                                                         | security               |
| T1  | three rows as the release before wrote them; the migration's file run twice | one `google` identity per row: same id, account, subject, what Google said, both moments; the old table unchanged                                                                                        | round-trip             |
| T2  | a row whose account already has another `google` identity                   | the migration fails naming 1 row; what it copied stays                                                                                                                                                   | conflict               |
| T3  | 🔴 an account linked before the upgrade, whose address has changed since    | 200 `isNewUser: false`, the same account, found by its subject; the snapshot refreshed, the link's age kept                                                                                              | happy 200 · round-trip |
| T4  | 🔴 the same request without the copy                                        | a NEW account: the old table is not read                                                                                                                                                                 | security               |
| T5  | a link made after the upgrade, then a returning sign-in                     | one row in each table, the old one readable as the release before reads it                                                                                                                               | round-trip             |
| T5b | a first Google sign-in, and a link to an existing account                   | `identity.linked` audited, `newAccount` true then false                                                                                                                                                  | round-trip             |
| T6  | a `sub` never seen, whose address is another account's                      | 200 `{ user, isNewUser: false }` and no other key; linked to that account                                                                                                                                | happy 200              |
| T7  | 🔴 an address whose account already has another Google account              | 401, byte-identical to a bad token; nothing linked, no session; the first Google account still signs in                                                                                                  | security               |
| T8  | 🔴 a deactivated account, found by its subject                              | 401, byte-identical to a bad token; nothing written; reopened, it signs in                                                                                                                               | security               |
| T9  | 🔴 an account found by its subject, with a second factor                    | `{ twoFactorRequired, challengeToken }`, no cookie, no session                                                                                                                                           | security               |
| T10 | an export, then an erasure                                                  | the `google` line of `signIn` with its four keys, and the identity; after, no link is left                                                                                                               | pii · round-trip       |
| T11 | the person lists and removes the link                                       | listed without a subject; gone; the address signs in and links again                                                                                                                                     | round-trip             |
| T12 | a merge of the linked account into another                                  | the link names the survivor; `google` is named once in the audit entry; the link signs in there                                                                                                          | round-trip             |
| T13 | the old table gone, as the release after this one leaves it                 | sign-in, unlink, merge, export and erasure all work: nothing asks for it                                                                                                                                 | round-trip             |
| T14 | the migration that empties the old table                                    | every link as it was; a link a person removed does not come back                                                                                                                                         | round-trip             |

**Not applicable:** `unauth` and `forbidden` — the endpoint is the way in, so there is no credential
to be missing and no capability to lack. `notfound` — it takes no id or slug. `conflict` — a
double-submitted popup is handled as an idempotent link rather than a 409, which S2 covers.
`ownership`, `list`, `locale` — no owner-scoped resource, no collection, no translatable content.
`feature-gate` — the method gate is real and is asserted once, in
`test/endpoint/auth/sign-in-methods.test.ts` ("refuses Google when the instance turned it off"); a
second copy here would be a second test of one rule.
`ratelimit` — 20/10min, not asserted here: it is the one class in this file whose test would have to
fire twenty requests through a mocked Google to prove a ceiling that is an abuse bound rather than a
security control. `POST /auth/otp/request` S3 covers the limiter's behaviour on the endpoint where
the ceiling _is_ a security control.

## Token transport (M80 T80.11)

A client that is not a browser sends `X-Session-Transport: token`. The rule and its reasons
are `docs/api-contract-standards.md` §9; the scenarios are in
`test/endpoint/auth/token-transport.test.ts` and, for this endpoint, scenario `S-T` of `test/endpoint/auth/google.test.ts`.

- The answer carries the token fields beside `user` and `isNewUser`, and sets **no** cookie.
- **Trusted device: not available**, as on the other sign-in paths.

## Guest orders (F-262, F-263)

When this proves the account's address, guest orders placed with that exact address and owned by nobody become the account's, with the guest's deliveries and consent; an order that already has an owner is never moved. Held by `test/endpoint/auth/guest-orders-link.test.ts`.
