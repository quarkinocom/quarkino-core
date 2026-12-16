---
id: POST /me/profile/email
auth: user
feature: "—"
test: test/endpoint/account/email-change.test.ts
dependsOn:
  - POST /auth/otp/verify
settings:
  - "rate limit: 5 / hour"
i18n: n/a
notes: "🔴 The five-an-hour ceiling is keyed by ACCOUNT — an IP-keyed one would be no ceiling at all."
perf:
  notBenchable: "5 requests an hour by design — a load test would measure the limiter"
---

# POST /me/profile/email — scenarios

- **Auth:** user, **plus an unconditional fresh step-up**
- **Depends on:** `POST /auth/otp/verify`
- **Test:** `test/endpoint/account/email-change.test.ts`

## Where the coverage is, and what this bundle added

The flow — what moves when, who is told, what a mistyped address costs — is already covered, block
by block, against M34 T34.6b's own acceptance criteria in the same file (`nothing moves until the
link is followed`, `a typo expires harmlessly`, `a second request supersedes the first`, `an address
that is taken is refused without saying so`, `recent proof of identity is required`). It is **not**
duplicated: two tests of one rule disagree the day the rule changes.

🔴 Those blocks were titled by criterion rather than by endpoint, so `_meta/conventions.test.ts` —
which reads a file's endpoints out of its `describe` titles and splits on an em dash — registered the
whole suite as covering **nothing**. The endpoint-shaped block appended by this bundle is what puts
these three endpoints into the registry, and it carries the classes the flow tests do not ask.

## 🔴 The ceiling has to follow the account

This endpoint mails a message to an address the **caller names**. That makes an unmetered version a
relay for one message at a time at somebody else's domain, which is why the route sets five an hour
rather than inheriting a tier.

A ceiling is only a ceiling if it is keyed to something the caller cannot change. `keyGeneratorFor`
resolves the `actor` tier to `actor:<userId>` and falls back to the address only when nobody has
identified themselves — and this endpoint is authenticated, so the fallback never applies here. S1
sends every request from a **different** source address on one session and asserts that exactly five
succeed. An IP-keyed limiter would pass a naive "does it 429" test and fail this one.

## The weak body schema is deliberate, and it moves the class

`requestEmailChangeBodySchema` checks that `email` is a string of at most 254 characters and nothing
else. That is not an oversight: one place decides what an address is (T34.4b), and it normalises
before it validates. The consequence for this document is that a malformed address is a **422**
`VALIDATION_FAILED` from the service, not a 400 from Fastify — and `details.fields` must still name
`email`, because the form renders the message beside the input.

The 400 class still exists, for the two things the schema does own: a missing `email`, and any extra
property.

| #   | Given / When                                                    | Then                                                                                                         | Class      |
| --- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------- |
| S1  | 🔴 seven requests, one session, a different source address each | exactly five succeed; the sixth and seventh are 429                                                          | ratelimit  |
| S2  | the ceiling reached, then one more                              | 429 in the standard envelope, and the pending address is unchanged                                           | ratelimit  |
| S3  | `not-an-address`                                                | 422 with `details.fields` naming `email`                                                                     | validation |
| S4  | an empty body, then one carrying an extra property              | 400 `REQUEST_VALIDATION`, naming `email` in the first case                                                   | validation |
| S5  | no credentials, with a body that is not even an address         | 401 and **no** `details.fields` — the guard precedes the schema                                              | unauth     |
| S6  | a successful request                                            | the body is `{ pending: { email, expiresAt } }` and nothing else                                             | pii        |
| S7  | a request for `Round.Trip@Example.COM`                          | the address is stored normalised, AND the token hash and expiry beside it — the pair nothing else reads back | round-trip |

**Also covered, in the criterion-shaped blocks above it:** `happy` (two different addresses, one of
them needing normalisation), `round-trip` (the row's `pendingEmail` and token hash), `conflict` (a
taken address answered identically to a free one), `forbidden` (403 without a fresh step-up), and
the notification split between the two addresses.

**Not applicable:** `notfound` (the route addresses the caller, never an id), `ownership` (there is
no other person's resource to reach — see the DELETE, where there is), `feature-gate`, `locale`,
`list`.

## Step-up under a bearer access token (M80 T80.11)

A client that keeps its own tokens has no `step_up` cookie. It presents the proof it was answered
at sign-in, or by `POST /me/security/step-up`, as the `X-Step-Up-Token` header. Another person's
proof, or an access token in its place, is refused like no proof at all. Held by the `step-up`
scenarios of `test/endpoint/auth/token-transport.test.ts`.
