---
id: PATCH /admin/tax/rates/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/tax.test.ts
dependsOn: [POST /admin/tax/rates]
settings: []
i18n: error messages only
notes: "AC3 holds: editing a rate leaves every placed order's `taxBreakdown` byte-identical. It holds by construction — no code path reaches from a rate to an order — so the scenario is a regression guard rather than a test of a guard."
---

# PATCH /admin/tax/rates/{id} — changing a number orders were priced with

- **Tier:** 3 · **Auth:** admin (`tax.edit` ← `settings:manage`)
- **Test:** `test/endpoint/admin/tax.test.ts`

## The snapshot is the invoice (AC3)

An order freezes its `taxBreakdown` as a JSON column with no relation to `TaxRate`. So editing a rate
cannot reach a placed order, and S1 asserts it directly: the rate goes from 22% to 25% and the order's
breakdown and `vatCents` come back unchanged.

Worth being honest about what that scenario is. The immutability holds **by construction** — there is
no code path from this handler to an order — so S1 is not exercising a guard, it is a regression guard
against someone adding one. That is the same category as the placed-order assertion on
`PATCH /admin/orders/{id}/status`, and it is worth having for the same reason: "no code does this
today" is a property of today's code, and an `include` or a recompute-on-edit convenience added later
would be a quiet restatement of what customers were charged.

There was nothing to sabotage here, and that is recorded rather than glossed: a sabotage would mean
_adding_ a write to orders, which tests my imagination rather than the code.

## What the handler actually returns

`{ id, name }` — an acknowledgement, not the updated rate. A client wanting the new effective
percentage reads the list again. S1 therefore asserts persistence from the database rather than from
the response, which it would have to do anyway.

| #   | Given / When                                                    | Then                                                                   | Class              |
| --- | --------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 a rate edited 22% → 25%, with an order already priced at 22% | 200; the order's `taxBreakdown` and `vatCents` are unchanged (**AC3**) | round-trip         |
| S2  | an unknown id                                                   | 404 `NOT_FOUND`                                                        | notfound           |
| S3  | no cookie; an admin without `settings:manage`; a customer       | 401, 403, 403 — and the rate unchanged                                 | unauth + forbidden |

**Not applicable:** `conflict` (the overlapping-window refusal is proved in `admin-tax.test.ts`),
`list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`.
