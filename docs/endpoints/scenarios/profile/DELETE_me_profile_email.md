---
id: DELETE /me/profile/email
auth: user
feature: "—"
test: test/endpoint/account/email-change.test.ts
dependsOn:
  - POST /me/profile/email
settings: []
i18n: n/a
notes: "🔴 Takes no id, so only the session decides whose request is cancelled — asserted with two actors."
perf:
  notBenchable: "behind the step-up wall — the harness mints a session, not a recent re-authentication, so every request would measure the 403"
---

# DELETE /me/profile/email — scenarios

- **Auth:** user, **plus an unconditional fresh step-up**
- **Depends on:** `POST /me/profile/email`
- **Test:** `test/endpoint/account/email-change.test.ts`

## 🔴 The ownership scenario needs two people, and this one nearly cannot have one

The route takes no identifier. Everything it acts on is derived from the session, which is exactly
the shape that makes an ownership bug invisible: a handler that cancelled by pending **address**, or
with an unscoped `updateMany`, would pass every single-actor test in this file — and there are
eleven of them.

S1 is therefore two people with a change open at the same time. Bob cancels; Alice's request has to
still be there. It is the only assertion in the file that could ever have caught that class of
mistake.

## Cancelling twice is a 200, on purpose

There is no 404 for "nothing to cancel". The resource being deleted is a **state**, not a row a
caller can name, and a browser that retries a request it is unsure about should not be told it did
something wrong. S2 asserts all three columns are clear afterwards rather than trusting the
response body, because "already clear" and "cleared again" have to be indistinguishable in the
database as well as on the wire.

| #   | Given / When                                             | Then                                                                   | Class      |
| --- | -------------------------------------------------------- | ---------------------------------------------------------------------- | ---------- |
| S1  | 🔴 Alice and Bob each have a change pending; Bob cancels | Bob's is cleared, **Alice's survives untouched**                       | ownership  |
| S2  | cancel, then cancel again                                | 200 `{ pending: null }` twice; address, token hash and expiry all null | round-trip |
| S3  | no credentials                                           | 401                                                                    | unauth     |

**Also covered, in the criterion-shaped blocks above it:** `happy` (a pending change cleared, the
current address untouched), `forbidden` (403 without a fresh step-up), and the no-op case as an
acceptance criterion in its own right.

**Not applicable:** `validation` (no body, no query), `notfound` (see above — absence is a 200),
`conflict`, `feature-gate`, `locale`, `list`, `ratelimit` (app default; the metered half of the pair
is the POST, which chooses a recipient).

## Step-up under a bearer access token (M80 T80.11)

A client that keeps its own tokens has no `step_up` cookie. It presents the proof it was answered
at sign-in, or by `POST /me/security/step-up`, as the `X-Step-Up-Token` header. Another person's
proof, or an access token in its place, is refused like no proof at all. Held by the `step-up`
scenarios of `test/endpoint/auth/token-transport.test.ts`.
