---
id: DELETE /me/addresses/{id}
auth: user
feature: "—"
test: test/endpoint/account/addresses.test.ts
dependsOn:
  - POST /me/addresses/
settings: []
i18n: n/a
notes: "🔴 A placed order keeps its address because `Order.shipTo` is a SNAPSHOT — no foreign key exists to break."
---

# DELETE /me/addresses/{id} — scenarios

- **Auth:** user
- **Depends on:** `POST /me/addresses/`
- **Test:** `test/endpoint/account/addresses.test.ts`

## 🔴 AC 3 holds by construction, which is exactly why it needs a test

_"Deleting an address referenced by a placed order does not corrupt that order's snapshot."_

Nothing in `removeAddress` mentions orders, and that is correct: `Order.shipTo` is a `Json?` column
holding a **copy** of the address as it was when the order was placed, and there is no foreign key
from an order to an address. So the delete cannot reach it.

An invariant that holds because of an absent relation is the kind that disappears silently. Somebody
normalising `shipTo` into a relation — a reasonable-looking refactor — would make every deleted
address blank out the orders it once shipped to, and no test in the delete path would notice,
because there is no delete-path code to break. S7 is written to be that notice: it places an order
carrying a snapshot, deletes the address, and then reads the order back **through the customer's own
endpoint** as well as from the row. Reading only the row would pass for a mapper that had started
joining the address table.

This is a scenario asserting that something is already right, so that a fix does not undo it.

## Deleting the default promotes another

`removeAddress` calls `promoteLatestAddressToDefault` when the row it removed was the default, so
the book never ends up with entries and no default — which would leave checkout with nothing to
prefill while the customer has three addresses saved. Asserted as a count, like AC 1.

## A second delete is a 404, not a 204

The resource is named by an id the caller does not own any more. "It is gone" and "it was never
yours" are deliberately the same answer, which is the same reasoning that makes a foreign id a 404
rather than a 403.

| #   | Given / When                                       | Then                                                                        | Class      |
| --- | -------------------------------------------------- | --------------------------------------------------------------------------- | ---------- |
| S1  | an existing address                                | 204; the row is **gone**, not soft-deleted                                  | round-trip |
| S2  | 🔴 deleting the default with another address left  | 204; exactly one default remains, and it is the other one                   | round-trip |
| S3  | a **different** input: deleting the last one       | 204; the book is empty and the list says `total: 0`                         | round-trip |
| S4  | 🔴 A deletes B's address id (AC 2)                 | 404; B's row compares equal                                                 | ownership  |
| S5  | an id nobody has, then the same id twice           | 404 both — gone and never-yours are one answer                              | notfound   |
| S6  | no credentials                                     | 401                                                                         | unauth     |
| S7  | 🔴 an address a placed order was shipped to (AC 3) | 204; the order's snapshot is intact in the row **and** through `/me/orders` | round-trip |

**Not applicable:** `validation` (no body), `forbidden` (ownership is a 404), `conflict`,
`feature-gate`, `locale`, `list`, `pii` (204 has no body), `ratelimit` (app default).
