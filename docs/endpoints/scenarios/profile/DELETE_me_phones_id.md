---
id: DELETE /me/phones/{id}
auth: user
feature: "—"
test: test/endpoint/account/user-phones.test.ts
dependsOn:
  - POST /me/phones/
settings: []
i18n: n/a
notes: "🔴 An address naming the number is left standing with a null reference — never a cascade."
---

# DELETE /me/phones/{id} — scenarios

- **Auth:** user
- **Depends on:** `POST /me/phones/`
- **Test:** `test/endpoint/account/user-phones.test.ts`

## 🔴 AC 5 is enforced by a relation, and nothing in this path mentions it

`Address.userPhone` is `onDelete: SetNull`, and the schema states the reason: a number
disappearing must never take an address with it. The delete path in the service says nothing about
addresses at all, because it does not have to — which is exactly what makes the invariant the kind
that vanishes quietly. Somebody changing the relation to `Cascade`, or normalising the reference
differently, would delete addresses as a side effect of tidying a contact list, and no test in the
delete path would notice.

This bundle brings that assertion to the **endpoint** level. It was proved in
`test/integration/user-phones.test.ts`, and B-AC2 asks for it here; the fixture is built through
the routes — add the number, save an address naming it, then delete — and the scenario first
asserts the address really does name the number, so it cannot pass on a fixture that never linked.

## Deleting the primary promotes another

Otherwise a person with three numbers can end up with a list none of which leads, and whatever reads
the primary gets nothing while the contact clearly exists. Asserted in the criterion block above.

## Two deletes at once

Both find the number; the delete that finds nothing left to delete is a 404 `contact.phone_not_found`,
the same as the later request, never a 500 (F-269).

## Gone and never-yours are one answer

A repeated delete is a 404, and so is a stranger's id. The resource is named by an id the caller does
not hold any more; distinguishing the two cases would tell a caller which ids exist.

| #   | Given / When                                                 | Then                                                                 | Class      |
| --- | ------------------------------------------------------------ | -------------------------------------------------------------------- | ---------- |
| S1  | 🔴 a number an address names (AC 5)                          | 204; the number is gone, the address stands with `userPhoneId: null` | round-trip |
| S2  | a **different** input: an unknown id, then the same id twice | 404, 204, 404 — gone and never-yours are one answer                  | notfound   |
| S3  | 🔴 a stranger's id                                           | 404; their row compares **equal**, `updatedAt` included              | ownership  |

**Also covered, in the criterion-shaped block above it:** deleting the primary promoting another,
an unauthenticated caller, and a stranger's id refused on this verb.

**Not applicable:** `validation` (no body), `forbidden` (ownership is a 404), `conflict`,
`feature-gate`, `locale`, `list`, `pii` (204 has no body), `ratelimit` (app default).
