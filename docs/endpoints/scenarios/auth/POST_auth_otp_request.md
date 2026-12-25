---
id: POST /auth/otp/request
auth: public
feature: "—"
test: test/endpoint/auth/otp-request.test.ts
dependsOn: []
settings:
  - auth_methods
  - auth_otp_identifiers
  - auth_otp_code_length
  - auth_otp_code_ttl_seconds
  - auth_otp_resend_after_seconds
  - auth_default_calling_code
  - auth_registration_open
  - auth_required_identifiers
  - OTP_REQUEST_MAX_PER_WINDOW
  - OTP_REQUEST_WINDOW_MINUTES
  - SMS_TEST_NUMBERS
i18n: per-locale
notes: "two throttles set to the same number — told apart by their error codes, RATE_LIMITED vs OTP_RATE_LIMITED"
perf:
  notBenchable: "rate-limited on two axes at 3 per 10 minutes — a load test would spend its whole run measuring the limiter"
---

# POST /auth/otp/request — scenarios

- **Auth:** public. It is the front door, read before anybody has authenticated.
- **Rate limit:** two independent layers, both at 3 per 10 minutes — per IP at the route, per email inside the service
- **Notifications:** `auth.otp_code`, pinned to the request's negotiated locale (M27 T27.11)
- **Test:** `test/endpoint/auth/otp-request.test.ts`

## What this endpoint is for, and the thing a status code does not describe

It answers **200 for everything**, including an address no account holds. That is the design: any
other answer is an account-enumeration oracle, and this endpoint is reachable by anyone. So the
status code carries almost no information, and every interesting property is somewhere else — in the
row, in the mail, or in which of two throttles refused.

**What is stored is not what is mailed.** The code goes out in the email; only a peppered hash is
written (`hashOtpCode(code, OTP_PEPPER)`). S1 asserts both halves — that a row exists at all, because
a code that was mailed and never persisted can never be verified, and that the stored value is not
the six digits.

## 🔴 Two throttles, one number

Both limits are set to `OTP_REQUEST_MAX_PER_WINDOW = 3`:

| Layer            | Keyed on | Where                                  | Error code         |
| ---------------- | -------- | -------------------------------------- | ------------------ |
| route limiter    | IP       | `config.rateLimit` on the route        | `RATE_LIMITED`     |
| service throttle | email    | `countRecentOtpRequests` in `issueOtp` | `OTP_RATE_LIMITED` |

Because the numbers are equal, **a test that fires everything from one address cannot say which layer
it proved** — both would answer 429 at the same request. That is the shape the lane contract calls
green for the wrong reason, and S3 alone had it. S3b and S3c fix it by varying one axis at a time:
three requests for one address from three _different_ IPs (only the email layer can fire), and three
requests from one IP for three _different_ addresses (only the route limiter can fire). Each asserts
the specific error code, which is the only thing that tells them apart.

Both refuse the **work**, not just the answer: S3, S3b and S3c all count `OtpToken` rows afterwards.
A limiter that returned 429 while still writing a token would leave the throttle decorative.

## A trim that cannot be reached

`issueOtp` calls `.trim()` on the address, but `format: "email"` in the request schema rejects
surrounding whitespace first, so that trim is unreachable from this endpoint. S3e pins the 400 so the
next reader does not take the trim as evidence that padded input is accepted. The **lower-casing** in
the same line _is_ load-bearing and is asserted (S3d): `POST /auth/otp/verify` looks the token up by
the lower-cased address, so a code stored verbatim would be a code that can never be spent.

## An identifier, a challenge, and the instance's own numbers (M80 T80.9)

Asserted in `test/endpoint/auth/otp-by-identifier.test.ts`.

The body is `{ identifier }`, an email address or a phone number, or `{ email }` as 1.0 took it;
exactly one of the two. Which kinds take a code is `auth_otp_identifiers` (`email` by default). A
kind the instance does not send to is 422 `auth.otp.identifier_not_allowed`, and what is neither is
422 `auth.otp.identifier_invalid`. A phone number is held to E.164: one written in its national
form is completed with `auth_default_calling_code`, and without that setting it is not a number
here, because guessing a country sends a stranger somebody's code.

The answer is a challenge beside the `message` 1.0 answered:
`{ challengeId, channel, codeLength, validForSeconds, resendAfterSeconds }`. It is the same in shape
and status whether or not an account exists. Where none exists and none may be made
(`auth_registration_open` off, or an identifier this instance does not make accounts by), the
challenge is stored and answered and **nothing is sent**: its code was told to nobody.

A phone is sent to by the event `auth.otp_code_sms`, on the SMS kind. With the kind stopped, no
gateway, or none that reaches the number's prefix, the request is 503
`auth.otp.channel_unavailable` and no code is stored. A second request inside
`auth_otp_resend_after_seconds` is 429 `auth.otp.too_soon` with `details.retryAfterSeconds`, and
sends nothing; the default is no wait, as before.

The code appears in no response and no log line, in any environment: the development-only log line
that printed it is gone.

## The lenses

- **customer** — they are told a code was sent whether or not one was. The alternative leaks.
- **ux** — 🔴 the dead end is three requests in ten minutes, after which a person who never received
  the first email has no way forward and is told only "too many". Recorded, not filed: any message
  precise enough to help is precise enough to enumerate.
- **security** — the claim "the 429 tells an attacker the address exists" — **dismissed**, and it is
  worth writing down why: both throttles are keyed on what was _typed_, not on whether an account
  exists, so an unknown address hits the same wall at the same count.
- **super-admin** — `auth_methods` gates it, and the gate is on **both halves** of the flow; asserted
  in `sign-in-methods.test.ts`.
- **operator / ui** — nothing.

| #   | Given / When                                             | Then                                                                                                                                   | Class                      |
| --- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| S1  | a fresh address                                          | 200; `auth.otp_code` raised; **round-trip** — an `OtpToken` row exists with `attempts: 0`, and its `codeHash` is not the mailed digits | happy 200 · **round-trip** |
| S2  | a _different_ input: an address no account holds         | the same 200 — no enumeration oracle                                                                                                   | happy 200                  |
| S3  | over the ceiling from one IP for one address             | 429; and only `OTP_REQUEST_MAX_PER_WINDOW` rows written                                                                                | ratelimit                  |
| S3b | 🔴 over the ceiling for one address from _different_ IPs | 429 `OTP_RATE_LIMITED` — the email layer, isolated                                                                                     | ratelimit                  |
| S3c | over the ceiling from one IP for _different_ addresses   | 429 `RATE_LIMITED` — the route layer, isolated; nothing written for the refused address                                                | ratelimit                  |
| S3d | a mixed-case address                                     | 200; the row is stored lower-cased, so the code is spendable                                                                           | **round-trip**             |
| S3e | a padded address                                         | 400 `REQUEST_VALIDATION` naming `email` — the schema refuses before the service trims                                                  | validation                 |
| S4  | body with no `email`                                     | 400 `REQUEST_VALIDATION` + `details.fields`                                                                                            | validation                 |
| S5  | a malformed address                                      | 400 `REQUEST_VALIDATION`                                                                                                               | validation                 |

**Not applicable:** `unauth`, `forbidden` — the endpoint is the way in. `notfound` — an unknown
address is a 200, deliberately. `conflict` — a repeated request is not a conflict; it is a second
code, and the newest one is the one that verifies. `ownership`, `list` — no owner-scoped resource, no
collection. `locale` — the _response_ carries no translatable content; the email does, and its
locale is pinned at send from the request's negotiated locale (M27 T27.11), which the notification
suites assert. `pii` — the body is `{ message }` and carries no user object. `feature-gate` —
asserted once, in `sign-in-methods.test.ts`.

## Test phone numbers (`SMS_TEST_NUMBERS`)

A number on the list is sent no text: the code is its fixed one, `codeLength` is that code's length,
and no gateway is needed for it. The challenge is otherwise the real one (the wait, the request
limit, the lifetime, the tries). Each code issued is an `auth.otp.test_number` audit entry on the
challenge, and the sign-in by it another on the account; neither holds the number or the code. Any
number not on the list is answered as before, exactly in E.164. A process with `NODE_ENV=production`
refuses to start with the list set, and the lookup answers nothing in production whatever the boot
saw. After Firebase Authentication's phone numbers for testing. Pinned in
`test/endpoint/auth/otp-test-numbers.test.ts` and `src/config/sms-test-numbers.test.ts`.
