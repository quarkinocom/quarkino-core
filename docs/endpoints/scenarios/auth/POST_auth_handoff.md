---
id: POST /auth/handoff
auth: public
feature: "—"
test: test/endpoint/auth/handoff.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "M81 T81.11. A single-use code a MODULE was issued for a person it verified, exchanged for that person's session. 🔴 One answer (401 `auth.handoff_invalid`) for a spent, an expired and an unknown code and for an account that may not sign in. 🔒 No step-up window is opened."
perf:
  notBenchable: "rate-limited to 10 per 10 minutes per address, and every successful call spends a code only a module can issue: a load test would measure the limiter"
---

# POST /auth/handoff — a link that opens the dashboard signed in

- **Auth:** public → issues a session
- **Rate limit:** 10 / 10 minutes per IP, the ceiling of the other sign-in doors
- **Test:** `test/endpoint/auth/handoff.test.ts`

## What it is for

A person is talking to a messenger's bot. The bot's module has verified, in that messenger, who it
is talking to, and the person asks for something that lives on the web: the dashboard. The module
asks the kernel for a code (`identityApi.createSessionHandoff(userId)`), puts it in a link and sends
the link into the chat. The page the link opens posts the code here and is signed in as that person.

Nobody can ask THIS door for a code. That is the difference from a sign-in code sent to an address,
and it is why the door is not one of the methods of `GET /auth/config` and is not switched by
`auth_methods`: where no module issues a code, it answers 401 to everything.

## The thing a status code does not describe: where the code has been

The code travels through a chat history, possibly a link preview, and a browser's address bar. All
three keep what passes. So the code is built as OAuth's authorization code is (RFC 6749 §4.1.2), for
the same reason:

- **short-lived**: 120 seconds by default, 600 at most whatever a module asks for (S5);
- **single use**: one conditional `UPDATE` spends it, and a second exchange updates nothing (S3). The
  test runs that statement twice against one row, because two requests under `Promise.all` serialise
  on the pool and would pass against a read-then-write;
- **worth nothing at rest**: only its SHA-256 is stored, as a refresh token's is. S5 reads every
  column of the row, and of the audit log, as text and finds no code;
- **not guessable**: 48 random bytes. The rate limit bounds abuse of the door, not a search.

## 🔴 One refusal, on purpose

A spent code, a lapsed one, one nobody issued, and a good code for an account that was deactivated
after it was issued are all 401 `auth.handoff_invalid`, byte for byte (S4, S7). A different answer
for the last would tell whoever holds a link which accounts are disabled. The code is spent BEFORE
the account is looked at, as the OTP door does it, so a refusal leaves no live code behind (S7).

## The second factor, and what is deliberately not given

The code stands in for the first factor: it proves the module's word, and nothing the person knows.
An account with two-factor on is therefore answered the challenge and no session (S6), exactly as
`POST /auth/otp/verify` answers it; the client goes on to `POST /auth/2fa`. A remembered browser
skips the second step, as elsewhere.

🔒 No step-up window is opened. Every other door opens one, because a completed sign-in there is the
person re-authenticating. Here a module vouched for them, and what stands behind a step-up (moving
the recovery address) is worth more than a module's word. S1 asserts there is no step-up cookie and
no step-up token.

A document the instance requires acceptance of is asked for where it always is: by the routes that
are guarded with it. The session issued here is an ordinary session and passes none of them early.

## 🔒 Not for an account that holds a role (M81 review A5)

A code is a module's word turned into a web session. For an operator that session is the panel, and
a link in a chat history is the weakest proof any door here accepts. So an account that holds a role
(its `role` is not `CUSTOMER`, or it has any role assignment: the predicate a merge refuses an
administrator by) is issued no code (S10), and a code issued before the role was granted buys
nothing (S11). At this door the refusal is the 401 of every other refusal, with the same body: the
door does not say that the code was an operator's. The second factor would still have been asked;
the rule is that the panel is not reached this way at all. An operator inside the chat is not this
route's subject.

## The lenses

- **customer**: the answer is `{ user, isNewUser: false }`. `isNewUser` is always false: an account
  is made by `identityApi.signIn`, in the messenger, never here. Claim "the body could carry the
  provider's id for the person" dismissed: it goes through `userProfileSchema`, which has no such
  field.
- **ux**: a link opened twice (a preview fetcher, then the person) fails for the person. That is the
  price of single use, and it is the module's to avoid: a link that needs a tap to POST, not a GET
  that spends. Written into `docs/identities.md`.
- **super-admin**: nothing here is per organisation; a session's organisation is chosen per request.

| #   | Given / When                                                        | Then                                                                                                       | Class      |
| --- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | a fresh code, a browser (AC10)                                      | 200 `{ user, isNewUser: false }`; session cookies; `GET /auth/me` answers that person; no step-up; audited | happy      |
| S2  | a fresh code, `X-Session-Transport: token` (AC10)                   | 200 with `accessToken` and `refreshToken` in the body, no cookie, `no-store`; the session row says `token` | happy      |
| S3  | 🔴 the same code a second time (AC10)                               | 401 `auth.handoff_invalid`; no second session; the spending statement run twice spends once                | conflict   |
| S4  | 🔴 an expired code; a code nobody issued (AC10)                     | 401 each, the same body; the expired row is not marked used                                                | notfound   |
| S5  | the row and the audit log, read as text (AC10)                      | neither holds the code; the row holds its hash; it expires 120 s after issue, 600 s at most                | pii        |
| S6  | 🔴 the account has two-factor on (AC11)                             | 200 `{ twoFactorRequired, challengeToken }`; no cookie, no session row; the code is spent                  | happy      |
| S7  | 🔴 the account was deactivated after the code was issued            | 401, the body of an unknown code; the code is spent                                                        | forbidden  |
| S8  | no code; a short one; a number; a 300-character one; an extra field | 400 `REQUEST_VALIDATION` each; no session                                                                  | validation |
| S9  | eleven attempts from one address                                    | ten 401, then 429                                                                                          | ratelimit  |
| S10 | 🔴 an account that holds a role asks for a code (review A5)         | none is issued: `identity.handoff_role_holder`, no row, no audit; a customer's same call is a code         | forbidden  |
| S11 | 🔴 a role granted after the code was issued (review A5)             | 401, the body of an unknown code; the code is spent, no session; an account given no role gets its session | forbidden  |

**Not applicable:** `unauth` (the door is how somebody becomes authenticated), `ownership` (the code
names its person; there is no id in the request), `round-trip` (S1 and S3 read the session and the
hand-off rows back), `feature-gate` (no feature; a provider's own feature stops the module issuing a
code, not this door), `locale` (error messages only), `list`.
