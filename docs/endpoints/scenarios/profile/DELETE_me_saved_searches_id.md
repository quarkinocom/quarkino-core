---
id: DELETE /me/saved-searches/{id}
auth: user
feature: "—"
test: test/endpoint/account/saved-searches.test.ts
dependsOn:
  - POST /me/saved-searches/
settings: []
i18n: n/a
notes: "deleteMany scoped by (id, userId) — a stranger's id is a 404 with the same code and message as an id that never existed."
perf:
  notBenchable: "deleting is not idempotent — after the first request every other one measures the 404"
---

# DELETE /me/saved-searches/{id} — scenarios

- **Auth:** user · **Feature:** none
- **Test:** `test/endpoint/account/saved-searches.test.ts`

## The narrowing is in the WHERE, and that is the whole security property

`deleteMany({ where: { id, userId } })`, then a 404 when nothing matched. The alternative — read the
row, compare the owner, refuse — answers a different question: _this exists but is not yours_. That
sentence is an enumeration oracle. It turns a guessed id into a membership test, and a saved
search's id is exactly the sort of value that ends up in a log, a URL or a support ticket.

🔴 So S4 asserts more than a status. **A 404 whose code or message differed from the 404 for an id
that never existed would still be an oracle**, so the scenario compares both against the
never-existed case rather than asserting `404` twice. Asserting only the status is how this class of
finding survives a green suite: three attachment scenarios in this lane's T30.26 were green on the
status and wrong about which rule had refused.

The delete is **hard**, not soft: `expectGone`. A stored question is the visitor's own and forgetting
it has to mean forgetting it.

| #   | Given / When                                        | Then                                                                                                | Class              |
| --- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | the owner deletes their search                      | 204 with an empty body; the row is gone; the list no longer shows it                                | happy · round-trip |
| S2  | the same delete twice                               | the second is 404 `NOT_FOUND` — refused, not silently accepted as a no-op                           | conflict           |
| S3  | an id that never existed, then a path-shaped string | 404 in the standard envelope both times, never a 500                                                | notfound           |
| S4  | a stranger deletes another visitor's search         | 404 with the **same code and the same message** as the never-existed case; the owner's row survives | ownership          |
| S5  | no cookie, then a garbage token                     | 401 both times; the row survives                                                                    | unauth             |

**Not applicable.** `validation` (one string path parameter; anything the database has never seen is
a 404 by S3), `forbidden` (a session is the only requirement — a 403 here would be the defect),
`happy` beyond S1 (there is one way to delete a thing), `list`, `feature-gate`, `locale`,
`ratelimit` (bounded by the ceiling: a visitor has at most 25 of these to delete).

## Audit — what already covered this before the bundle

`test/integration/saved-searches.test.ts` proves the delete (`AC 1 — forgets one`) and that a
stranger gets a 404 (`🔒 AC 6`). Not rewritten. What the scenarios above add is the round-trip to
the row, the second delete, the 401s, and the code-and-message comparison that makes S4 about the
oracle rather than about the status.
