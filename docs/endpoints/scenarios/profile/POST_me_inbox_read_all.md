---
id: POST /me/inbox/read-all
auth: user
feature: "—"
test: test/endpoint/account/inbox.test.ts
dependsOn:
  - GET /me/inbox
settings: []
i18n: n/a
notes: "Returns how many rows it changed — so the second call returning 0 is the idempotence proof."
---

# POST /me/inbox/read-all — scenarios

- **Tier:** 2 · **Auth:** user
- **Depends on:** having something to clear
- **Test:** `test/endpoint/account/inbox.test.ts`

## The blast radius is one account, and that is the test

`markNotificationsRead(userId)` is a single scoped `updateMany`. The risk in an endpoint like this is
not that it fails — it is that it succeeds too widely, and a `where` that lost its `userId` would
look exactly like a working feature to whoever wrote it. So issue AC 3's real content is the second
account: **user B's unread count is unchanged after user A clears everything.**

## `updated` is the idempotence proof, not decoration

The response carries the number of rows it changed. That makes the second call self-describing:
`{ updated: 0 }` says "there was nothing left", where a bare 204 would leave a client unable to tell
a no-op from a success. It is also why S2 asserts the number rather than the status.

## What the recorded p95 actually measured

**9 ms, and it is the no-op branch.** The endpoint is idempotent, so of the ~15,000 requests in a
ten-second run exactly **one** cleared 267 rows and the rest found nothing to clear and returned
`{ updated: 0 }`. The number is therefore the cost of asking, not the cost of clearing, and it should
not be read as evidence that a large clear is cheap.

It is recorded anyway, because "asking" is what this endpoint mostly does in production too — a
client calls it on a bell menu the person has already emptied. A bench that measured the clear would
need a fresh unread set per request, which autocannon cannot express.

| #   | Given / When                                        | Then                                                                      | Class              |
| --- | --------------------------------------------------- | ------------------------------------------------------------------------- | ------------------ |
| S1  | three unread rows                                   | 200 `{ updated: 3 }`; every row has a `readAt` in the database            | happy + round-trip |
| S2  | calling it again immediately                        | 200 `{ updated: 0 }` — idempotent, and it says so                         | conflict           |
| S3  | an account with nothing to clear                    | 200 `{ updated: 0 }`, not an error and not a 404                          | happy              |
| S4  | 🔴 user A clears everything while user B has unread | B's unread count is **unchanged**, and B's rows still have `readAt: null` | ownership          |
| S5  | no cookie, then a garbage token                     | 401 both times, and nothing is marked                                     | unauth             |

**Not applicable:** `validation` (no body, no query), `forbidden`, `notfound` (no id), `list`,
`locale`, `feature-gate`, `pii`, `ratelimit` (app default).
