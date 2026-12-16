---
id: GET /me/security/trusted-devices
auth: user
feature: "—"
test: test/endpoint/account-security/trusted-devices.test.ts
dependsOn:
  - "POST /auth/2fa"
settings:
  - trusted_device_days
i18n: n/a
notes: "a trusted device can only ever skip the SECOND factor — it can never stand in for the first"
---

# GET /me/security/trusted-devices — scenarios

- **Auth:** user · **Test:** `test/endpoint/account-security/trusted-devices.test.ts`

## What this endpoint is for, and the thing a status code does not describe

These rows are "remember this browser" grants, minted when somebody ticks the box while completing a
second factor. The rule that bounds the whole feature: **a trusted device can only ever let a person
skip step two, never stand in for step one.** The cookie is a high-entropy opaque token stored as a
sha256 hash, so a forged value matches nothing and is silently ignored rather than erroring.

`expiresAt` is the field that makes a row actionable (S2). A person deciding whether to revoke needs
to know it lapses on its own next month; without it the list is a set of opaque strings and the only
safe action is to revoke everything.

## The lenses

- **customer** — IP, user agent and last-used are how they recognise a browser as theirs.
- **ux** — the empty set is a present, empty page (S1), so the screen renders "no remembered
  browsers" instead of choosing between a crash and a default.
- **security** — 🔴 S6: neither the raw token nor its hash reaches the body. The token is a
  credential — it skips a factor — and it is minted exactly once, in the response to `POST /auth/2fa`.
- **operator / super-admin / ui** — nothing; no admin surface for this list.

| #   | Given / When                                   | Then                                                             | Class            |
| --- | ---------------------------------------------- | ---------------------------------------------------------------- | ---------------- |
| S1  | nothing remembered                             | 200 `{ devices: [], total: 0 }` — the **empty set**              | happy 200 · list |
| S2  | a _different_ input: two remembered browsers   | 200 with both, their user agents, and a parseable `expiresAt`    | happy 200        |
| S3  | page 2, and a page past the end                | correct `page`/`total`; past the end is empty, not an error      | list             |
| S4  | no credentials                                 | 401 `UNAUTHORIZED`                                               | unauth           |
| S5  | 🔴 two accounts each with a remembered browser | each sees only its own                                           | ownership        |
| S6  | 🔴 any success body                            | neither the raw trusted-device token nor its `tokenHash` appears | pii              |

**Not applicable:** `forbidden` — no capability. `notfound`, `validation` — no id, no body beyond the
list query. `round-trip` — a read. `conflict`, `locale`, `feature-gate` — no write, no translatable
content, no flag. `ratelimit` — none.
