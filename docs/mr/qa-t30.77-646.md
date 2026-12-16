# T30.77 — Cross-entity labels

Closes #646.

Seven endpoints. A label is the cheapest way for a team to model a process the software has not
formalised, and the bundle exists to keep one from becoming something else: it is not taxonomy, it never
reaches a customer payload, and it cannot be stuck on a record type nobody declared it for.

## 🔴 Thirty-two tests existed and the registry could not see one of them

`labels.test.ts` and `label-operators.test.ts` between them covered most of the acceptance criteria
already — the closed owner-type list, the idempotent apply, the audited delete count, the nesting cap,
the restriction enforced on the write and not only on the dropdown, the marks surviving a revoked grant.

Their describe titles were `admin labels` and `label visibility per operator`. Real titles, no endpoint
in either, so `conventions.test.ts` read **zero** endpoints out of both files and all seven showed as
untested. This is the fifth and sixth instance of the shape in as many bundles: `link-check.test.ts`,
`short-links.test.ts`, `redirects.test.ts` and `not-found-collector.test.ts` all had it.

Both files now carry endpoint-titled describes nested inside the existing suites, so the round-trip rule
applies to these seven endpoints for the first time.

## Seven scenario documents

52 scenarios: 10 / 7 / 3 for the vocabulary, 10 / 5 for assignment, 5 / 10 for the operator grants.

## The tests

| File                                          | Tests | Note                               |
| --------------------------------------------- | ----- | ---------------------------------- |
| `test/endpoint/admin/labels.test.ts`          | 34    | 15 kept and regrouped, 19 appended |
| `test/endpoint/admin/label-operators.test.ts` | 21    | 17 kept and regrouped, 4 appended  |

What was genuinely missing rather than merely invisible: **`POST /admin/labels/` had no 201 at all** —
every one of its existing tests was a refusal, so nothing asserted what a created label looks like or
that the defaults are defaults. `GET /admin/labels/` had no pagination, ordering, empty-set or
querystring test. `DELETE /admin/labels/{id}` had no 404. Neither assignment endpoint asserted its own
round-trip, and none of the seven asserted 401.

## The acceptance criteria

| AC                                                        | Verified by                         | Holds                |
| --------------------------------------------------------- | ----------------------------------- | -------------------- |
| 1 — a closed owner-type list, empty means all             | assign S3, S4                       | yes                  |
| 2 — applying twice is idempotent                          | assign S2                           | yes                  |
| 3 — gated on the OWNER's capability                       | assign S6 · unassign S4             | yes                  |
| 4 — deleting a label audits how many marks went           | delete S1                           | yes                  |
| 5 — no label in a customer payload                        | the T37.3b sweep, as the AC directs | yes, elsewhere       |
| 6 — a restricted label is absent AND refused by key       | list S7 · assign S7 · unassign S5   | yes                  |
| 7 — an empty operator list means everyone                 | list S8 · operators-read S2         | yes                  |
| 8 — revoking the grant keeps the marks                    | operators-write S6                  | yes                  |
| 9 — the grant list needs the label's gate, and is audited | operators-write S8, S9              | yes                  |
| 10 — ids, never names or addresses                        | operators-read S1, S3               | yes, on three layers |

## Defects found

| Issue | Sev    | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #1051 | medium | An assignment never loads the owner. `PUT /admin/labels/{key}/on/orders/ord_never_existed` answers 200 and writes a permanent orphan — `LabelAssignment` has no foreign key to the owner and cannot have one. The same missing read makes it a cross-tenant write: an operator acting for root annotates another organisation's entry, also 200. `DELETE` on the same path has the identical shape, so a colleague's mark can be cleared off another tenant's record. |

Asserted as the endpoint behaves, in two scenarios named after the issue. The fix is a scoped read of
the owner across every owner type, which is shared logic, so it is not riding here. Nothing is skipped
and no product behaviour was changed.

**The registry documents the guard that is missing.** `scoped-tables.ts` classifies `LabelAssignment` as
global because "every write reaches it through the owner, whose own capability check runs first". The
write reaches the owner's _type_. It never reads the owner. The entry beside it, `Remark`, describes a
mechanism that does exist — "every read reaches it THROUGH the target, whose own scoped read decides
whether the caller may be there at all" — and the contrast is what turns this from a design into a gap.

## Sabotage

Fifteen sabotages, each at an anchor asserted unique and restored with `git checkout -- <path>`.

| Sabotage                                                        | Scenario           | Result    |
| --------------------------------------------------------------- | ------------------ | --------- |
| assignment gated on the label capability instead of the owner's | assign S6          | red       |
| the declared owner types stop being a closed list               | assign S3          | red       |
| the assignment stops being an upsert                            | assign S2          | red       |
| the vocabulary sorts alphabetically instead of as arranged      | list S1            | red       |
| the key stops having to be a machine key                        | create S2          | red       |
| the nesting cap is raised                                       | create S6          | red       |
| the delete audits without the count it cannot recover           | delete S1          | red       |
| the restriction stops guarding the write                        | assign S7          | red       |
| the restriction stops narrowing the list                        | list S7            | red       |
| the total is counted from a different predicate than the rows   | list S10           | red       |
| an unknown operator id is dropped instead of refused            | operators-write S4 | red       |
| revoking the grant also revokes the marks already applied       | operators-write S6 | red       |
| the operator query SELECTS the names and the address            | operators-read S3  | **green** |
| …and the mapper passes the whole row through                    | operators-read S3  | **green** |

### The two that stayed green

Both halves of the disclosure sabotage leave S3 green, and the reason is the response schema typing the
array as `items: { type: "string" }`. Fastify does not strip an object there — it **coerces** it — so
with the query reading `email`, `firstName` and `lastName` and the mapper returning whole rows, the body
is:

```json
{ "userIds": ["[object Object]"] }
```

So the schema is the strongest of the three layers rather than the last of them: the query and the
mapper can both be wrong and the contract still holds. Worth knowing, because the weaker two defend
something no response can show. A widened `select` puts an address into process memory, a query log and
the text of any error raised nearby, and no assertion over a response body will ever see it. The schema
defends the reader; the `select` defends the address; they fail independently.
