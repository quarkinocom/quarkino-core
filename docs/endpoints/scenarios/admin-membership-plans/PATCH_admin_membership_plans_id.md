---
id: PATCH /admin/membership-plans/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/membership-plans.test.ts
dependsOn:
  - GET /admin/membership-plans/
settings: []
i18n: n/a
notes: "🔴 Answers 500 on success, having applied the change (#1042). The volume model is validated as a WHOLE against the stored row."
---

# PATCH /admin/membership-plans/{id} — scenarios

- **Auth:** admin · **Permission:** `membership_plans.edit`
- **Test:** `test/endpoint/admin/membership-plans.test.ts`

## 🔴 The change lands and the operator is told it failed (#1042)

Same cause as the create: `200: planResponseSchema` against a `{ plan }` body. S1 pins both halves —
the 500 and the persisted change — because a 500 that changed nothing and a 500 that changed everything
are different bugs and this is the second.

## 🔴 The volume model is validated as a whole, from the row merged with the patch

The sharp scenario. Validating only the supplied fields would let a plan be moved from BOTH to TIME
while its allowance stayed behind: legal field by field, and a row the database's check constraint then
refuses with a message nobody can act on.

S4 sends `{ volumeType: "TIME" }` alone against a BOTH plan and asserts a 422 naming the **allowance**
— a field the request never mentioned. That is the whole point: the refusal is about the merged row,
not about the patch. S5 is its mirror, `{ volumeType: "BOTH" }` against a TIME plan, refused for the
allowance it now lacks.

## An empty patch is refused at the schema

`minProperties: 1`, so `{}` is a 400 rather than a no-op 200. A no-op success on a write endpoint is an
audit entry saying somebody changed something they did not.

## Editing what a plan confers drops the whole entitlement cache

`if (input.entitlements !== undefined) await bustEntitlements()` — the whole cache rather than one key,
because the holders of a plan are the customer base and enumerating them would be a query whose size is
the shop. Not asserted here: it is a cache behaviour with no endpoint-visible effect inside one request,
and `test/integration/entitlement.test.ts` owns it.

## 🔴 What the sabotage runs found about S4 itself

The obvious sabotage for the whole-row rule — replace `input.quotaAmount !== undefined ? … : current.quotaAmount`
with `input.quotaAmount ?? null`, so the patch stops merging the allowance — **reddened nothing**. S4
still failed the request, because the `quotaUnit` half of the merge was untouched and a TIME plan
carrying a unit is refused for the unit instead of for the amount. The assertion "the refused fields
contain `quotaAmount`" was passing on the wrong half.

Nulling **both** allowance columns is the sabotage that represents the defect, and it reddens S4 alone.
Recorded because the first result reads exactly like "this scenario does not cover the merge", and it
is the opposite: the scenario covers the merge, and the instrument was measuring one column of a rule
that has two.

## Not applicable

- `list` — not a collection.
- `locale`, `feature-gate`, `ratelimit` — nothing translated, no flag, not rate-limited.
- `pii` — the response cannot be read at all (#1042); the same DTO is asserted on the list.

## Scenarios

| #   | Given / When                                                   | Then                                                                                                    | Class      |
| --- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 A name changed on an existing plan                          | **500** — and the new name is persisted, read back through the list (#1042)                             | round-trip |
| S2  | A key changed to one already in use                            | 409, and the plan keeps its old key                                                                     | conflict   |
| S3  | `{}`                                                           | 400 — an empty patch is refused at the schema rather than answered as a no-op                           | validation |
| S4  | 🔴 `{ volumeType: "TIME" }` on a BOTH plan                     | 422 naming the **allowance**, a field the request never mentioned — the merged row is what is validated | validation |
| S5  | 🔴 `{ volumeType: "BOTH" }` on a TIME plan                     | 422 naming `quotaAmount` and `quotaUnit`, and the plan is still TIME                                    | validation |
| S6  | `{ entitlements: ["content.read", "teleportation"] }`          | 422 naming the unknown key, and the stored entitlements are unchanged                                   | validation |
| S7  | `{ categoryId: <another organisation's> }`                     | 404, identical to an id that never existed, and the plan keeps its category                             | notfound   |
| S8  | An unknown field in the body                                   | 400 `Unknown field.`                                                                                    | validation |
| S9  | An id that was never issued                                    | 404                                                                                                     | notfound   |
| S10 | No cookie, then a garbage token                                | 401 both times, and nothing is written                                                                  | unauth     |
| S11 | An operator holding `content:manage` and not `settings:manage` | 403, and nothing is written                                                                             | forbidden  |
