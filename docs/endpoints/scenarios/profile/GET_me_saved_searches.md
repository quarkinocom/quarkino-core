---
id: GET /me/saved-searches/
auth: user
feature: "—"
test: test/endpoint/account/saved-searches.test.ts
dependsOn:
  - POST /auth/otp/verify
  - POST /me/saved-searches/
settings: []
i18n: n/a
notes: "Bounded by the per-visitor ceiling, so there is no page two — and it publishes the ceiling."
---

# GET /me/saved-searches/ — scenarios

- **Auth:** user · **Feature:** none
- **Test:** `test/endpoint/account/saved-searches.test.ts`

## Why this list has no pagination, and says so

The response is `{ data, limit }`, and `limit` is not decoration. A visitor may keep
`MAX_SAVED_SEARCHES_PER_USER` (25) searches; the list is therefore finite by construction, which is
why it is exempt from the pagination contract rather than an oversight. Being offered page two of
your own twenty-five saved searches is worse than being shown all of them, and a client that knows
the ceiling can say "24 of 25" instead of discovering it by being refused at it.

## 🔴 The absence assertion here is holding a schema, not a mapper

`listSavedSearches` returns the Prisma rows **whole**, `userId` included. What removes it is
`savedSearchListSchema` declaring the six properties it declares — Fastify's serialiser strips the
rest. So S5 is a test of the schema layer, and the sabotage that reddens it is a schema sabotage
(adding `userId` to `savedSearchProperties` turns S1, S5 and S14 of the POST red at once).

That matters beyond this endpoint. On a response declaring `additionalProperties: true` the
identical assertion would be testing the mapper instead, and **nothing in the test says which one
you have written**. A leak scenario copied from one surface to another can quietly change what it
proves. This document says which layer is load-bearing here so the next person does not have to
re-derive it.

| #   | Given / When                               | Then                                                                                                                    | Class        |
| --- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | ------------ |
| S1  | two searches kept, one after the other     | 200; newest first; `limit` is 25; each row carries exactly `id`, `name`, `typeKey`, `filters`, `createdAt`, `updatedAt` | happy · list |
| S2  | a visitor who has kept none                | 200 `{ data: [], limit: 25 }` — an empty list and the ceiling, never a 404                                              | list         |
| S3  | no cookie, then a garbage token            | 401 `UNAUTHORIZED` both times                                                                                           | unauth       |
| S4  | two real accounts, one search each         | 200; only the caller's row, and the other's name does not appear anywhere in the serialised body                        | ownership    |
| S5  | one search kept, response read as raw text | the owner's id and the string `userId` are both absent; `expectNoPii` over every depth                                  | pii          |
| S6  | 25 searches kept                           | 200; all 25 in one response — the ceiling is what makes the list finite                                                 | list         |

**Not applicable.** `validation` (no body and no query), `forbidden` (a session is the only
requirement; there is no capability above it), `notfound` (no identifier in the route),
`round-trip` (a read), `conflict`, `feature-gate` (not gated), `locale` (a visitor's own labels are
stored as typed, not translated), `ratelimit` (a bounded read of at most 25 of the caller's own
rows).

## Audit — what already covered this before the bundle

`test/integration/saved-searches.test.ts` proves the list from the feature's own side: it exists
(`AC 1 — saves and re-opens`), a stranger's list is empty (`🔒 AC 6`), and the ceiling is published
(`AC 8 — publishes the limit`). Those are referenced rather than rewritten. What it does not do is
assert the envelope, the key set, the absence of the owner, or the 401 on a garbage token — which is
what the scenarios above add.
