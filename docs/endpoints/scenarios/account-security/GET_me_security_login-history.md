---
id: GET /me/security/login-history
auth: user
feature: "—"
test: test/endpoint/account-security/step-up-and-history.test.ts
dependsOn:
  - "GET /auth/me"
settings: []
i18n: n/a
notes: "IP and user agent are the point — they are how a person recognises an attempt as not theirs"
---

# GET /me/security/login-history — scenarios

- **Auth:** user · **Test:** `test/endpoint/account-security/step-up-and-history.test.ts`

## What this endpoint is for, and the thing a status code does not describe

It answers one question: _has anybody else been trying to get in?_ So **failures matter more than
successes**, and the two must both appear (S1) — a feed of successes only would hide exactly the
pattern it exists to reveal.

**IP and user agent are the payload, not decoration.** They are how a person decides an attempt was
not theirs, and S1 asserts both survive to the body rather than being dropped by the response schema.

The listing is scoped by `userId` in the query rather than filtered afterwards, and there is no route
parameter naming a person, so the only way another account's attempts could appear is if the scope
were dropped entirely. S5 asserts it with two real actors and also that the _other_ account's address
does not appear anywhere in the serialised body.

## The lenses

- **customer** — this is a surveillance feed about themselves, and its usefulness is entirely in the
  failures.
- **ux** — the `success=false` filter (S2) is the view somebody actually wants when they are worried.
- **security** — 🔴 S5. Also worth knowing: a **failed** attempt is recorded against an account even
  when the identifier typed was not theirs, because `recordAttempt` keys on what was typed. That is
  why the scope in the query is the whole protection.
- **operator** — reads the same data through the admin surface; not this endpoint.
- **super-admin / ui** — nothing.

| #   | Given / When                          | Then                                                                                | Class         |
| --- | ------------------------------------- | ----------------------------------------------------------------------------------- | ------------- |
| S1  | one success and one failure           | 200 with both, each carrying its IP and user agent                                  | happy 200     |
| S2  | a _different_ input: `?success=false` | 200 with only the failures, and the total to match                                  | list (filter) |
| S3  | page 2, and an account with nothing   | correct `page`/`total`; the **empty set** is `items: []`, `total: 0`                | list          |
| S4  | no credentials                        | 401 `UNAUTHORIZED`                                                                  | unauth        |
| S5  | 🔴 two accounts with attempts each    | only the caller's are returned, and the other's address appears nowhere in the body | ownership     |
| S6  | any success body                      | no credential material at any depth                                                 | pii           |

**Not applicable:** `forbidden` — no capability. `notfound` — no id or slug. `round-trip`,
`conflict`, `validation` — a read with no body. `locale`, `feature-gate` — no translatable content,
no flag. `ratelimit` — none.
