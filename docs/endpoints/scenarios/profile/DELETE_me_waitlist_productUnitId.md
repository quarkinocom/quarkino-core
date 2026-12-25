---
id: DELETE /me/waitlist/{productUnitId}
auth: user
feature: catalog
test: test/endpoint/inventory/waitlist-account.test.ts
dependsOn:
  - POST /inventory/waitlist
settings: []
i18n: n/a
notes: "The account leaves a unit's list: every open request of the account for that unit, whatever address it holds. Idempotent, and the same 204 for a unit the account was not waiting for."
perf:
  notBenchable: "one indexed update of the caller's own rows"
---

# DELETE /me/waitlist/{productUnitId} — scenarios

- **Auth:** user · **Test:** `test/endpoint/inventory/waitlist-account.test.ts`

The signed-in twin of the mail's unsubscribe link. Every open request of the account for the unit is marked left,
whatever address it holds; a request an address made before signing in is not the account's and stays (its mail's link
leaves it). The answer is the same 204 whether anything was left, so it tells nothing about another person's list.

| #   | Given / When                          | Then                                                | Class      |
| --- | ------------------------------------- | --------------------------------------------------- | ---------- |
| S1  | the account waits for the unit        | 204; `unsubscribedAt` set; `GET /me/waitlist` empty | round-trip |
| S2  | the same again                        | 204                                                 | conflict   |
| S3  | 🔴 another account waits for the unit | 204; their row unchanged                            | ownership  |
| S4  | nobody signed in                      | 401                                                 | unauth     |

**Not applicable.** `notfound` (deliberately the same 204), `list`, `locale`, `pii`, `ratelimit`, `forbidden`.
