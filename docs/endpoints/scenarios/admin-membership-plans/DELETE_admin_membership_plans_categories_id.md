---
id: DELETE /admin/membership-plans/categories/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/membership-plans.test.ts
dependsOn:
  - POST /admin/membership-plans/categories
settings: []
i18n: n/a
notes: "A category with plans on it is the one an operator most wants to delete and least should be able to."
---

# DELETE /admin/membership-plans/categories/{id} — scenarios

- **Auth:** admin · **Permission:** `membership_plans.destroy`
- **Test:** `test/endpoint/admin/membership-plans.test.ts`

## The refusal that matters

A category with plans on it is the one an operator most wants to delete and least should be able to:
the one-active-membership-per-category rule is checked against it, so removing it would silently let a
customer hold two memberships that were meant to exclude each other. The foreign key is `RESTRICT`; the
service counts first so the answer is a 409 with a sentence rather than a 500 with a constraint name.

S2 asserts the category **and its plans** are all still there afterwards.

## The order of the two checks is a small security property

`categoryOrThrow` runs before the plan count, so another organisation's category is a 404 and never a 409. Reversed, the refusal would leak whether a category the caller cannot see has plans on it — a
one-bit read of another tenant's catalogue, one probe at a time. S4 is that scenario, compared against
an id that never existed.

## 🔴 The acknowledgement is dropped, as on the plan delete

`response: { 200: { type: "object" } }` and a `{ deleted: true }` body: the caller gets `{}`. Part of
**#1042**.

## Not applicable

- `list`, `locale`, `feature-gate`, `ratelimit` — none apply.
- `pii` — the body is the removed category: a key, a name, a description, and two timestamps.

## Scenarios

| #   | Given / When                                                                                  | Then                                                                                                     | Class      |
| --- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | An empty category                                                                             | 200 with `{ category }` — the one that was removed (#895, §6.5) — and the row is gone                    | round-trip |
| S2  | 🔴 A category with two plans on it                                                            | 409, and the category **and both plans** are still there (AC7)                                           | conflict   |
| S3  | An id that was never issued                                                                   | 404                                                                                                      | notfound   |
| S4  | 🔴 Another organisation's category — one of them holding plans — and an id that never existed | 404 to both, identical bodies: the refusal never says whether a category the caller cannot see is in use | notfound   |
| S5  | An id longer than the schema's bound                                                          | 400 naming `id`                                                                                          | validation |
| S6  | No cookie, then a garbage token                                                               | 401 both times, and the category survives                                                                | unauth     |
| S7  | An operator holding `content:manage` and not `settings:manage`                                | 403, and the category survives                                                                           | forbidden  |
