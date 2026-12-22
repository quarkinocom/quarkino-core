---
id: GET /admin/inventory/items/{serial}
auth: admin
feature: "—"
test: test/endpoint/admin/inventory-vocabulary.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "Narrows to the acting organisation's reach (#1032, F-073); several organisations holding the serial resolve to the acting one, or 409. The cost is answered only with `inventory_cost.view`."
---

# GET /admin/inventory/items/{serial} — scenarios

- **Auth:** admin · **Permission:** `inventory.view`
- **Test:** `test/endpoint/admin/inventory-vocabulary.test.ts`

## A separate FUNCTION from the public verification, not a flag on it

`lookupSerialForAdmin` and `verifySerial` answer different questions for different audiences, and AC10
says they must stay two functions: one function with a `full` parameter is one wrong argument away from
publishing what a shop paid for a handbag. S6 asserts the separation the way it can be asserted from
outside — the same serial through both endpoints, and the operator's answer carrying `acquisitionCostMinor`
and the order lines while the public one carries neither whatever the disclosure settings say.

## It narrows to the acting organisation (#1032, F-073, F-632)

**#1032.** `InventoryItem` is declared `scoped()` and its key is `@@unique([organizationId, serial])`, so
two organisations may hold the same serial **by design**. The lookup used to carry no organisation: with two
tenants each holding `SN-SHARED`, an operator acting in the second was shown the FIRST organisation's piece,
cost and all. It now filters by the acting operator's reach (`whereForOrg`). When the reach covers several
organisations and several hold the serial, the acting organisation's own piece is answered, and without one
the answer is 409 `inventory.serial_in_several_organizations` rather than somebody's at random. S7 holds it.

## Not applicable

`round-trip` (a read), `conflict`, `list`, `feature-gate`, `locale`, `ratelimit` (tier
`authenticated-read`, derived and centrally asserted).

| #   | Given / When                                                                    | Then                                                                                   | Class              |
| --- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------ |
| S1  | a received piece                                                                | 200 with the serial, state, condition, acquisition cost, note and its product unit     | happy              |
| S2  | a piece that has been sold                                                      | 200 carrying the order lines it appears on, with the order number and date             | happy              |
| S3  | a serial that does not exist                                                    | 404 `NOT_FOUND` in the standard envelope — an operator may be told, a stranger may not | notfound           |
| S4  | an empty serial, and one of 129 characters                                      | 400 `REQUEST_VALIDATION` naming `serial`                                               | validation         |
| S5  | verification switched OFF at the public endpoint                                | 200 here regardless — the operator lookup does not consult the disclosure settings     | happy              |
| S6  | the same serial through this endpoint and through `/inventory/verify`           | the cost and the order lines here, neither there, whatever the settings say            | security           |
| S7  | two organisations holding the same serial, read from the second                 | 200 with the SECOND organisation's own piece; never the first's cost (#1032, F-073)    | ownership          |
| S8  | an admin holding none of the four capabilities, then a customer, then no cookie | 403 `FORBIDDEN`, 403, then 401 `UNAUTHORIZED`                                          | forbidden · unauth |
| S9  | the body read as raw text                                                       | no `passwordHash`, no buyer email, no full address of anybody                          | pii                |

## 🔴 S5 is the scenario that separates two switches that look like one

`inventory_serial_verification_enabled` is off by default, and the obvious wrong implementation makes it
gate both endpoints — after all, it is called "serial verification enabled". It must not: an operator
looking a piece up in the back office is not verifying anything publicly, and an instance that never
turns public verification on would otherwise have no serial lookup at all. The scenario is cheap and it
is the only thing standing between the two switches.

## What a piece cost, and whose piece it is (F-073)

`acquisitionCostMinor` is answered only to a caller holding `inventory_cost.view`; an `inventory.view`-only
caller gets every other field and the cost key is absent, not null. When the caller's reach covers several
organisations and several hold the serial, the acting organisation's piece is answered, and without one the
answer is 409 `inventory.serial_in_several_organizations`. Held in `test/endpoint/admin/inventory-vocabulary.test.ts`.
