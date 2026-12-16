---
id: POST /admin/auth/logout
auth: public
feature: "—"
test: test/endpoint/admin/admin-session-and-self.test.ts
dependsOn:
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "🔴 Answers 200 with no session at all — by design, and one of the two conformance exemptions."
perf:
  notBenchable: "after the first request every other one takes the no-token early return, so a bench would measure an empty function and never catch a regression in the real path"
---

# POST /admin/auth/logout — scenarios

- **Auth:** none required, by design · **Test:** `test/endpoint/admin/admin-session-and-self.test.ts`

## 🔴 Why it requires no session (T30.52 AC 4)

This is one of the two entries in `docs/endpoints/conformance-allowlist.json` exempted from
`spec-security`, and the exemption is still right.

A sign-out that demanded a valid session would refuse the caller in **the one state where they most
want it to work**: a session that has already expired, or one they believe is compromised. The
button would fail exactly when it mattered. So `logout()` takes the refresh token if there is one,
revokes it if it is live, and returns 200 either way.

Asserted rather than trusted — S2 calls it with no cookie and with a garbage one.

## What it does and does not end

It revokes **this** session's refresh token. It does not touch the account's others; that is
`POST /auth/logout-all`.

"This session" is found two ways, and the second is the one a browser uses (#1298). The refresh
cookie's path is `/auth`, so a browser never sends it here: the session is then the one the access
token names (`sid`, #864), read by an optional authentication that refuses nobody. Before that, a
sign-out from the panel cleared the cookies and revoked nothing (S5).

Worth writing down because "sign out" reads as "sign out everywhere" to almost everyone, and a panel
that offers one button while the operator believes they got the other is a security problem made of
wording. S4 asserts the other session survives.

🔴 It also does not help with a **stolen** session, which is the case an operator would reach for it
in — signing out your own browser revokes your own token, not theirs. The account-wide operation is
the one that does, and a password change does not do it either (**#805**).

## Idempotent, and the timestamp is the reason

`logout()` skips a token that is already revoked rather than revoking it again. That is not
micro-optimisation: `revokedAt` is when the session ended, and a second call that re-stamped it would
move a recorded fact. S3 signs out twice and asserts the timestamp did not move.

## Not applicable

`validation` (no body), `notfound`, `conflict`, `list`, `locale`, `feature-gate`, `pii` (the response
is one message), `forbidden` and `unauth` — a caller with no credentials is the **supported** case,
which is the whole point above.

| #   | Given / When                                     | Then                                                                      | Class              |
| --- | ------------------------------------------------ | ------------------------------------------------------------------------- | ------------------ |
| S1  | a signed-in admin                                | 200; the refresh token is revoked and both cookies come back empty        | happy + round-trip |
| S2  | 🔴 no cookie, then a garbage refresh token       | 200 both times — an expired session can still sign out                    | happy              |
| S3  | signing out twice with the same cookie           | 200 both times, and `revokedAt` does **not** move                         | round-trip         |
| S4  | 🔴 two sessions, one signs out                   | the other still reads `GET /admin/me` — this is not sign-out-everywhere   | ownership          |
| S5  | 🔴 the access token alone, as a browser sends it | 200; the session it names is revoked, and its refresh token opens nothing | security           |
