---
id: DELETE /admin/i18n/glossary/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/glossary.test.ts
dependsOn:
  - POST /admin/i18n/glossary/
settings: []
i18n: n/a
notes: "🔴 The delete is why the revision is a counter and not max(updatedAt): a removed row has no timestamp left to read, and dropping a term changes what translation protects as much as adding one."
---

# DELETE /admin/i18n/glossary/{id} — scenarios

- **Auth:** admin (`content.*.edit` ← `content:manage`)
- **Test:** `test/endpoint/admin/glossary.test.ts`

## 🔴 The delete is the argument for the counter

Every other glossary write could, in principle, be detected by a watcher reading
`max(updatedAt)` over the terms. A delete cannot: the row is gone, and the maximum timestamp over
what remains can only go **down**. A memory that judged staleness that way would keep serving units
approved while a term was protected, after the protection was removed — publishing a fixed target
nobody has asked for since.

So the counter exists for this endpoint's sake, and T30.166 AC 2 asks for the delete's advance to be
asserted **separately** rather than inside a total. That distinction is not pedantry: the existing
suite asserted `base + 3` across create, patch and delete together, so a delete that stopped bumping
would have failed the test without naming the delete — and the natural repair to a failing total is to
change the number.

## 204, and nothing in the body

A successful delete answers `204` with a `null` body: the row is gone, there is nothing to describe,
and an operator's next read is the list. The route declares `{ type: "null" }` for it, which is what
keeps a helpful future handler from returning the deleted row.

## The second delete is a 404, and so is somebody else's

`deleteGlossaryTerm` looks the row up within `whereForOrg("own_org", …)` first, so a term belonging to
another organisation is indistinguishable from an id that never existed — the same answer, the same
code. That is AC 4's half for this endpoint. Deleting twice gives 204 then 404, which is the honest
pair: the second call did not do what it says.

## Scenarios

| #   | Given / When                                              | Then                                                                                          | Class      |
| --- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------- |
| S1  | An existing term of this organisation                     | 204 with an empty body; the row is gone from the list and the row count is 0                  | happy      |
| S2  | The same delete, watching the counter                     | The revision advanced by **exactly 1**, asserted on its own rather than inside a total (AC 2) | round-trip |
| S3  | The same id deleted twice                                 | 204 then 404 — the second call reports that it did nothing                                    | notfound   |
| S4  | An id that never existed, and one that is not cuid-shaped | 404 both times, same envelope, never a 500                                                    | notfound   |
| S5  | A term filed in another organisation                      | 404, identical to S4's answer — and the row still exists afterwards                           | ownership  |
| S6  | A refused delete (404), watching the counter              | The revision did **not** move: a write that did not happen must not cost the memory           | round-trip |
| S7  | No cookie; a garbage token; a signed-in customer          | 401, 401, 403                                                                                 | unauth     |
| S8  | An admin whose role does not hold `content:manage`        | 403, and the row survives                                                                     | forbidden  |

**Not applicable.** `validation` — the only input is a path parameter, and anything unusable is S4's 404. `conflict` — a delete has no uniqueness to violate; a second delete is S3's 404, not a 409.
`list`, `locale`, `pii` — no body. `feature-gate`, `ratelimit` — none declared.

## Cross-references, not copies

`test/integration/glossary.test.ts` asserts at the service level that a delete advances the counter
and that a glossary change stops the memory serving pre-glossary units. What is new here is the HTTP
claim — this endpoint, this status, this tenancy answer — and the separate assertion AC 2 asks for.
