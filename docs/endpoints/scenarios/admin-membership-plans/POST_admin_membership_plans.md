---
id: POST /admin/membership-plans/
auth: admin
feature: "—"
test: test/endpoint/admin/membership-plans.test.ts
dependsOn:
  - POST /admin/membership-plans/categories
  - GET /admin/membership-plans/entitlements
settings: []
i18n: n/a
notes: "🔴 Answers 500 on success, having created the plan (#1042). Every refusal is correct; only the success is broken."
---

# POST /admin/membership-plans/ — scenarios

- **Auth:** admin · **Permission:** `membership_plans.create`
- **Test:** `test/endpoint/admin/membership-plans.test.ts`

## 🔴 The success path answers 500, and the plan is created anyway (#1042)

`response: { 201: planResponseSchema }` describes `{ id, key, name, … }`; the controller sends
`{ plan: { … } }`. fast-json-stringify raises on seven missing required properties, Fastify turns it
into a 500 — and the handler has already returned, so the row is committed.

The operator's experience is the worst version of this: create a plan, be told something went wrong,
try again, get `409 A plan with that key already exists`. **It did not work, and also it did.** S1 pins
that pair — the 500 and the row — because either alone reads as a different bug.

Every scenario below therefore asserts the **persisted plan**, read back through
`GET /admin/membership-plans/`, rather than the response body. That is not a workaround for a broken
assertion; it is the round-trip the contract asks for, and it keeps holding after #1042 is repaired.

## The volume model is a mode, not a shape to be guessed

`volumeType` says which of TIME, QUOTA and BOTH a plan is, and each is asserted **with the columns it
forbids as well as the ones it requires**. Inferring the mode from which columns are null is the
shortcut that passes a happy-path test and makes every later query ambiguous — the precedent stores
the discriminator, and it is the part of it worth following closely.

A refusal here is a 422 naming the field, not a dropped column: a QUOTA plan carrying a term is a plan
whose author believed it would expire, and silently dropping the column is how they find out otherwise
from a customer.

## 🔴 Where each half of the allowance rule is actually enforced

AC3 asks for a whole number in a declared unit. The three refusals do not come from the same place, and
the difference matters when reading a green:

| input                                 | answer                                                       | who refused it      |
| ------------------------------------- | ------------------------------------------------------------ | ------------------- |
| `quotaAmount: 1.5`                    | 400 `REQUEST_VALIDATION`, `"Must be of type integer, null."` | the **body schema** |
| `quotaAmount: 0`                      | 400 `REQUEST_VALIDATION`, `"Must be at least 1."`            | the **body schema** |
| `quotaAmount: 10` with no `quotaUnit` | 422 `VALIDATION_FAILED` naming `quotaUnit`                   | the **service**     |

So the service's `Number.isInteger` and `<= 0` checks are unreachable from this endpoint: the schema
refuses first. They are not redundant — the database check constraint and the service both exist for
the seed, the import and the fixture, which do not come through this route — but a sabotage of the
service half leaves S5 green, and that is a fact about the layering rather than about the test.

## A plan may not promise what nothing enforces, and the refusal names which key

An operator can invent a plan, a category and a price. They cannot invent an entitlement: the set is
declared in code, and a plan naming an unknown key is refused with **the offending keys in the
message** — somebody who pasted five and mistyped one needs to be told which one. S7 sends two bad keys
among good ones and asserts both appear.

## Not applicable

- `locale`, `feature-gate`, `ratelimit` — nothing translated, no flag, not rate-limited.
- `ownership` — see the list document.
- `list` — not a collection read.

## Scenarios

| #   | Given / When                                                                    | Then                                                                                                 | Class      |
| --- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 A valid TIME plan                                                            | **500** — and the plan exists, and a second attempt with the same key is a 409 (#1042)               | round-trip |
| S2  | A TIME plan with a term and no allowance                                        | persisted with `termUnit`/`termCount` set and `quotaAmount`/`quotaUnit` **null**                     | round-trip |
| S3  | A QUOTA plan with an allowance and no term                                      | persisted with the allowance set and the term columns **null**                                       | round-trip |
| S4  | A BOTH plan carrying both limits                                                | persisted with all four set — which is what makes "whichever is reached first" answerable            | round-trip |
| S5  | 🔴 An allowance on a TIME plan, then a term on a QUOTA plan                     | 422 each, naming `quotaAmount` and `termUnit`, and nothing is written (AC1)                          | validation |
| S6  | 🔴 `quotaAmount: 1.5`, then `0`, then an allowance with no unit                 | 400 (schema), 400 (schema), 422 (service) — three refusals from two layers (AC3)                     | validation |
| S7  | 🔴 `entitlements: ["content.read", "teleportation", "free_lunch"]`              | 422 whose message contains **both** unknown keys and not the known one, and nothing is written (AC4) | validation |
| S8  | Duplicate entitlements in one request                                           | persisted de-duplicated and sorted — asserted by reading the plan back                               | round-trip |
| S9  | A key already in use                                                            | 409, and the existing plan is unchanged                                                              | conflict   |
| S10 | 🔴 A `categoryId` belonging to another organisation, and one that never existed | 404 to both, identical bodies — never a 403 that would confirm the category exists (AC8)             | notfound   |
| S11 | 🔴 `priceCents: 1000` in the body                                               | 400 `Unknown field.` — the write surface cannot introduce a price even by accident (AC5)             | validation |
| S12 | `productEntryId` naming a PHYSICAL entry, then one that does not exist          | 422 naming `productEntryId` in both cases — a membership behind a parcel that never ships is refused | validation |
| S13 | A `productEntryId` naming a SERVICE entry                                       | accepted, and the plan is persisted pointing at it                                                   | round-trip |
| S14 | No cookie, then a garbage token                                                 | 401 both times, and nothing is written                                                               | unauth     |
| S15 | An operator holding `content:manage` and not `settings:manage`                  | 403, and nothing is written                                                                          | forbidden  |
