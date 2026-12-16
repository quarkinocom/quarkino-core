---
id: PATCH /admin/content-types/{id}/fields/reorder
auth: admin
feature: "—"
test: test/endpoint/admin/content-types.test.ts
dependsOn:
  - POST /admin/content-types/{id}/fields
  - GET /admin/content-types/{id}
settings: []
i18n: error messages only
notes: "#843 closed — the request must now be a permutation of the attached set. The five rows below are 400 `BAD_REQUEST` and leave every position untouched; the check is `assertPermutation` (#975), shared with five other reorder surfaces."
---

# PATCH /admin/content-types/{id}/fields/reorder — scenarios

- **Auth:** admin · **Permission:** `content_types.edit`
- **Depends on:** `POST /admin/content-types/{id}/fields`, `GET /admin/content-types/{id}`
- **Test:** `test/endpoint/admin/content-types.test.ts`

## Atomic is not the same as total — this endpoint used to have only the first

The write is genuinely atomic: `reorderFields` issues one `updateMany` per id inside a single
`$transaction`, so a failure part-way leaves the previous order intact. That is the property the
implementation was built for and it holds.

**Totality was a different property and nothing checked it.** `reorderTypeFields` verified the type
exists and then handed the array straight to the repository, which wrote `sortOrder = index` for each
id. Nothing asked whether the list named every attached field, whether the ids belonged to this type,
or whether they were distinct. Measured then, on a type with `alpha=0, beta=1, gamma=2` — and measured
again now, with `assertPermutation` in front of the renumbering:

| Request                                        | Was | Result then                               | Now                   |
| ---------------------------------------------- | --- | ----------------------------------------- | --------------------- |
| `{ fieldIds: [gamma] }` — a subset             | 200 | `alpha=0`, **`gamma=0`**, `beta=1`        | **400**, order intact |
| `{ fieldIds: [a,b,c,<unknown>] }`              | 200 | unchanged; the unknown id is ignored      | **400**, order intact |
| `{ fieldIds: [] }`                             | 200 | unchanged                                 | **400**, order intact |
| `{ fieldIds: [a,a,b,c] }` — duplicates         | 200 | `1,2,3` — not contiguous from zero        | **400**, order intact |
| `{ fieldIds: [<another type's field>,a,b,c] }` | 200 | `1,2,3` — the foreign id consumed index 0 | **400**, order intact |

The refusal is `400 BAD_REQUEST` with `content.field_reorder_not_a_permutation`, thrown **inside** the
transaction that renumbers, so there is no window in which a read could see a half-applied order. The
empty list is not a special case and is not spelled `minItems: 1` in the schema: it is a subset of the
attached set like any other, and it earns the same message — which is the one a client can act on.

The subset case was the sharp one: **two fields end up at position 0**, so the order the editor
rendered was decided by a tiebreaker rather than by the operator, and two reads of the same type could
disagree.

The foreign-id case was the surprising one. The scoped `updateMany` correctly refuses to write across
types — that part is right, and the repository's comment said so on purpose. But the id still
_consumed an index_, so naming a field belonging to somebody else's type shifted this type's whole
order by one. **The guard against the cross-type write was what produced the cross-type effect**, and
that is why the repository's comment was wrong while every word in it was true: it described the
scoping accurately and recorded the consequence as intended.

## What the implementation asserts, and where

`0..n-1`, each exactly once — expressed as its precondition rather than its postcondition: the request
must be a permutation of the ids actually attached. One check catches every row of the table above,
and it is cheaper than any of the four input checks individually.

It is **not** written here. `assertPermutation` lives in `src/utils/ordering.ts` (#975) and is shared
by six reorder surfaces, of which four had this same defect and two had a weaker copy of the check.
The census and the registry that keeps a seventh surface from shipping without it are described in
`test/endpoint/_meta/reorder-sites.test.ts`.

## Lenses

- **operator** — claimed a drag-and-drop UI always sends the whole list, so the subset case is
  theoretical. Dismissed: an API is not defended by the manners of one client, and a partial send is
  what a dropped request or an optimistic UI produces. The refusal message says what the list must
  contain ("must list every field of this type, each exactly once") rather than which id offended,
  because a client that sent a subset has no id to point at.
- **ui** — claimed one screen needs the new order back without a second call. Served: the response is
  the full type with its ordered fields, and `GET /{id}` agrees. S2 asserts both.
- **super-admin / customer / ux** — dismissed. No tenant column, no user object, single call.

| #   | Given / When                                                    | Then                                                                        | Class              |
| --- | --------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------ |
| S1  | three attached fields, reversed as a complete list              | 200; persisted `sortOrder` is `0,1,2` — contiguous, each exactly once       | happy + round-trip |
| S2  | the same, read back                                             | the response's field order and `GET /{id}`'s agree with the persisted order | round-trip         |
| S3  | a second, different permutation on the same type                | 200; positions follow the new list — a different input, not one golden case | happy + round-trip |
| S4  | `{ fieldIds: [gamma] }` — a subset                              | 400; the positions afterwards are still `0,1,2` (#843)                      | validation         |
| S5  | an id not attached to this type                                 | 400, not a silent ignore (#843)                                             | validation         |
| S6  | a duplicated id                                                 | 400; nothing starts at 1 (#843)                                             | validation         |
| S7  | a field belonging to **another** content type                   | 400; this type's order does not shift (#843)                                | validation         |
| S7b | `{ fieldIds: [] }` — a list that describes no order             | 400 with the same message as any other subset; positions untouched (#843)   | validation         |
| S8  | `{ fieldIds: "nope" }`; then a missing `fieldIds`; then `{x:1}` | 400 `REQUEST_VALIDATION` each time with `details.fields`                    | validation         |
| S9  | a type id that does not exist                                   | 404 `NOT_FOUND`, never a 500                                                | notfound           |
| S10 | no cookie; then a garbage token                                 | 401 both times, and the order is unchanged afterwards                       | unauth             |
| S11 | an admin holding `media:manage` instead of `content:manage`     | 403, and the order is unchanged                                             | forbidden          |

**Not applicable:** `conflict` (no unique key is written), `list`, `ownership` (no owner column),
`feature-gate` (unflagged), `locale` (labels echoed as authored), `pii` (no user object), `ratelimit`
(admin default only).
