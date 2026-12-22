---
id: GET /me/security/activity
auth: user
feature: "—"
test: test/endpoint/account-security/step-up-and-history.test.ts
dependsOn:
  - "GET /auth/me"
settings:
  - security_activity_retention_days
i18n: per-locale
notes: "carries NO email address — not even the caller's own (M34 T34.3a)"
---

# GET /me/security/activity — scenarios

- **Auth:** user · **Test:** `test/endpoint/account-security/step-up-and-history.test.ts`

## What this endpoint is for, and the thing a status code does not describe

**One feed, merged from two sources**: the sign-in record and the account changes the audit log holds.
That merge is the reason it exists — a person asking "what happened to my account" should not have to
read two screens and interleave them by hand.

**Whose act it is.** An operator's act on a customer (`user.*`, `impersonation.*`) appears in the
customer's feed, where it names the operator, and not in the operator's own (F-267).

🔴 **It carries no email address at all — not even the caller's own** (M34 T34.3a). S5 asserts it over
the whole serialised body rather than key by key, because the failure available here is a _new_ key
rather than a known-bad one, and a key-by-key check passes the day somebody adds `actorEmail` to an
item. The rule is stricter than it first looks: the caller obviously knows their own address, so the
point is not secrecy but that this feed is designed to be safe to render, forward and screenshot.

**Labels are localised**, which is why `i18n: per-locale` — the items carry human-readable text rather
than raw event keys, so the client renders the feed without a translation table of its own.

Bounded by the same retention setting the prune worker uses, so there is **one** retention policy
rather than two that drift.

## The lenses

- **customer** — the merged feed is the product; two separate lists would be the same data and a
  worse answer.
- **ux** — an account with no history gets an empty feed, not an error (S2). This screen is often
  opened by somebody anxious, and an error reads as "something is wrong".
- **security** — 🔴 S5 and S6: no address anywhere, and no trace of another account — S6 asserts the
  other actor's IP is absent from the body, not merely that the item count is right.
- **operator** — the admin equivalent names the subject with the closed actor shape; this one has no
  subject to name because it is always the caller.
- **super-admin** — owns the retention setting, which bounds this feed's window.

| #   | Given / When                                                                                                     | Then                                                                                                                                                                                                                       | Class            |
| --- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| S1  | an account with a sign-in on record                                                                              | 200; items carry non-empty localised labels                                                                                                                                                                                | happy 200        |
| S2  | a _different_ input: an account with no history                                                                  | 200 `{ items: [], total: 0 }` — the **empty set**                                                                                                                                                                          | happy 200 · list |
| S3  | page 2                                                                                                           | the requested page is echoed back                                                                                                                                                                                          | list             |
| S4  | no credentials                                                                                                   | 401 `UNAUTHORIZED`                                                                                                                                                                                                         | unauth           |
| S5  | 🔴 any success body                                                                                              | **no email address anywhere**, including the caller's own                                                                                                                                                                  | pii              |
| S6  | 🔴 two accounts with activity                                                                                    | the other account's IP and address appear nowhere                                                                                                                                                                          | ownership        |
| S7  | any success body                                                                                                 | no credential material at any depth                                                                                                                                                                                        | pii              |
| S8  | 🔴 a sign-in three days ago and an account change yesterday; `?sort=createdAt`, each date bound, `ids`, `notIds` | each applied to BOTH halves of the merge, `total` counts the filtered set (#1127) — credited to `applies the sort, both date bounds and the id set, across both sources` in `test/endpoint/auth/security-activity.test.ts` | list             |

**Not applicable:** `forbidden` — no capability. `notfound` — no id or slug. `round-trip`,
`conflict`, `validation` — a read with no body. `feature-gate` — no flag. `ratelimit` — none.
