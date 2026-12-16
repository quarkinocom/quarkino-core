---
id: DELETE /admin/entries/{id}/pin
auth: admin
feature: "—"
test: test/endpoint/admin/entry-structure.test.ts
dependsOn:
  - POST /admin/entries/{id}/pin
i18n: per-locale
notes: "Idempotent, and it reaches every locale of the piece. 🔴 #1010 — it also reaches another organisation's, which demotes the lead article they chose."
---

# DELETE /admin/entries/{id}/pin — scenarios

- **Auth:** admin · **Permission:** `content.*.publish` · **Feature:** none
- **Depends on:** `POST /admin/entries/{id}/pin`
- **Test:** `test/endpoint/admin/entry-structure.test.ts`

## The mirror of the pin, with one property of its own

Everything true of the pin is true here: the write applies to the whole translation group in one
statement, it is captured once per row under a single change-history batch, and the response says how
many rows went with it.

What is different is **idempotence**. Unpinning a piece that is not pinned is a 200 with a count,
not a 404. That is the right answer for a button in a panel: the operator's intent is "this should
not be pinned", and the state they asked for is the state they get. A 404 would make the panel
handle a case that is not an error, and would leak whether somebody else had already unpinned it.

The response is the same DTO the pin returns, with every field null — so a client renders one shape
whichever way the toggle went, and `affected` remains the honest count of rows touched.

## Removing a pin is an editorial act, and it is somebody's decision being undone

Pinning is how an editor says _this is the lead_. Unpinning is how that decision is reversed, and it
is reversible by anybody the gate admits — which is why the access model matters as much here as on
the write that set it.

## 🔴 #1010 — and it admits anybody, in any organisation

`deletePinEntry` passes the entry id and the actor id, and `loadPinnable` resolves through
`findEntryById` with neither the organisation nor the viewer. So an editor with no membership of
another tenant can take down the article that tenant chose to lead with, across every locale, in one
call that answers 200.

Of the two halves, this is the one an operator notices and cannot explain: their lead article is
simply no longer first, the change history names a user they have never heard of, and nothing in
their own organisation was touched.

## Scenarios

| #   | Given / When                                   | Then                                                                                                            | Class        |
| --- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------ |
| 1   | 🔴 A pinned three-locale piece                 | 200 `{affected: 3, pinnedAt: null, pinnedOrder: null, pinnedUntil: null}`, and no row in the group stays pinned | `round-trip` |
| 2   | An unpinned piece, twice                       | 200 both times — the intent is the state, not the transition                                                    | `conflict`   |
| 3   | An id no entry has                             | 404 `NOT_FOUND`                                                                                                 | `notfound`   |
| 4   | No cookie                                      | 401                                                                                                             | `unauth`     |
| 5   | An admin holding every capability but this one | 403 `FORBIDDEN`                                                                                                 | `forbidden`  |
| 6   | 🔴 Another organisation's pinned piece         | **should** 404; today 200 with `affected: 3` and their lead demoted — `skip`, #1010                             | `ownership`  |

**Not applicable.** `validation` — no body and no query; the only input is a path parameter, and a
malformed one is the 404 of scenario 3. `happy` beyond scenario 1 — there is one outcome, and
scenario 2 is the second input worth having. `list`, `pii` — the response is four scalars, three of
them null. `locale` — as with the pin, the endpoint takes no locale parameter because it applies to
every one. `feature-gate` — a type with pinning off has nothing pinned to remove; the refusal is
asserted on the write. `ratelimit` — the ordinary admin write tier.
