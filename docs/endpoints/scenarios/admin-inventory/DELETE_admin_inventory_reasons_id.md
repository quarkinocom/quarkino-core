---
id: DELETE /admin/inventory/reasons/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/inventory-vocabulary.test.ts
dependsOn:
  - POST /admin/inventory/reasons
settings: []
i18n: n/a
notes: "Refused while any movement gives the reason, and always for a system one. Deactivation is the answer, and the refusal says so."
---

# DELETE /admin/inventory/reasons/{id} — scenarios

- **Auth:** admin · **Permission:** `inventory.config` (reachable from `settings:manage` and from `inventory_config:manage` — #1033)
- **Test:** `test/endpoint/admin/inventory-vocabulary.test.ts`

## 🔴 A used reason cannot be deleted, and that is the ledger's whole point

The stock ledger is append-only and its rows are the explanation of a stock figure. Deleting the reason a
movement points at would leave that movement saying "stock left, for a reason nobody recorded" — which is
exactly the state the ledger exists to make impossible. So a reason any movement cites is a 409, and
`isActive: false` is the answer: it leaves the picker and the movements that name it keep explaining
themselves.

There are two layers and only one of them is legible. `StockMovement.reason` is `onDelete: Restrict`, so
the database would refuse the delete on its own — as a constraint violation, which surfaces as a 500 or
an opaque error. The service's `count` on `StockMovement.reasonId` runs first and turns that into a keyed
409 that names the way forward. So the constraint is the backstop and the count is the message, and
breaking the count alone does not let a used reason be deleted: it changes a 409 into a 500. Worth
knowing before writing a sabotage against S2.

S2 asserts the code and S3 asserts the alternative works, because a refusal that does not leave a way
forward is a bug report waiting to happen.

## A system reason is refused before the usage check

Order matters here. A system reason that happens to be unused would otherwise be deletable — and it is
exactly the fresh instance, where nothing has been sold yet, where that is most likely. So `isSystem` is
tested first, and S4 uses a system reason with no movements at all to prove the ordering rather than
assume it.

## Not applicable

`list`, `ownership` (instance-wide by decision), `feature-gate`, `locale` (204 has no body), `pii` (204
has no body), `ratelimit` (tier `authenticated-write`, derived and centrally asserted).

| #   | Given / When                                                                                         | Then                                                                          | Class              |
| --- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------ |
| S1  | an operator reason no movement cites                                                                 | 204 with an empty body, and the row is gone                                   | happy · round-trip |
| S2  | a reason one movement cites                                                                          | 409 `CONFLICT` keyed `inventory.reason_in_use`, and the row survives          | conflict           |
| S3  | the same reason deactivated instead                                                                  | 200; out of the default list, still readable, and the movement still names it | round-trip         |
| S4  | a SYSTEM reason with no movements at all                                                             | 409 — `isSystem` is tested before usage, so a fresh instance cannot lose one  | conflict           |
| S5  | the same id deleted twice                                                                            | 204 then 404 `NOT_FOUND`                                                      | notfound           |
| S6  | an id that never existed                                                                             | 404 in the standard envelope, never a 500                                     | notfound           |
| S7  | a delete, then the audit log                                                                         | one `stock_reason.write` row naming the actor and the deletion                | round-trip         |
| S8  | a role with neither `settings:manage` nor `inventory_config:manage`, then a customer, then no cookie | 403 `FORBIDDEN`, 403, then 401 — and the row is still there afterwards        | forbidden · unauth |

## 🔴 S2 and S3 are one scenario written as two

The refusal is only defensible because deactivation exists. A test that asserted the 409 and stopped
would be asserting that the endpoint says no, which is easy to get right and worth nothing on its own —
the interesting claim is that the operator has a way to achieve what they wanted without destroying the
explanation of a stock figure. S3 is that claim, and it asserts the movement still resolves its reason
afterwards rather than just that the flag moved.

**Round 2 of #8.** A movement that names the reason after the check, or a delete that got there first, answers `409` `inventory.reason_in_use` or `404` (F-474).
