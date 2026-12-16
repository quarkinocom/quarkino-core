---
id: PUT /admin/orders/drafts/{id}/provenance
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk-judgement.test.ts
dependsOn: [POST /admin/orders/drafts]
settings: [order_backdate_max_days]
i18n: error messages only
notes: "🔴 The audit assertion next door is `toMatchObject({ from: null })` on a FIRST backdate — it passes whether or not the `to` is recorded at all. Dropping the `to` leaves it green and this red."
---

# PUT /admin/orders/drafts/{id}/provenance — a date that is not today

- **Tier:** 3 · **Auth:** admin (`order_desk.process`)
- **Test:** `test/endpoint/admin/order-desk-judgement.test.ts`

## Backdating is bounded backwards and refused forwards, and those are different rules

Backdating is genuinely needed — a sale agreed on Friday and entered on Monday belongs to Friday — and
genuinely abusable, because moving revenue between periods is the oldest trick there is. So it is
bounded by a setting.

**Forward-dating is not bounded, it is refused**: "this sale happens next month" is a claim about
something that has not happened. S2 asserts both refusals and that nothing was written.

## 🔴 "Audited with the from AND the to" was half-asserted

`order-desk-provenance.test.ts` AC4 ends with `expect(audit.at(-1)?.metadata).toMatchObject({ from: null })`.
Two things about that:

- `toMatchObject` is a **partial** match, so it passes whether or not `to` is present at all;
- it runs on the **first** backdate, where `from` is `null` — the one case where `from` carries no
  information and `to` is the entire content of the row.

S3 moves the date **twice** and asserts the later row carries both keys **and both values**: `from`
is the first date and `to` is the second. That is the row an accountant asks about — _it used to say
the 3rd, who made it the 10th_ — and it is the row a from-only assertion cannot check.

**Measured:** removing `to:` from the audit metadata in `admin-order.controller.ts` leaves
`order-desk-provenance.test.ts` at **8 of 8 green** and turns S3 red.

The audit is correct today. The assertion was not, and a correct implementation with a weak assertion
is one refactor away from a wrong one with a green suite.

## `createdAt` never moves

Asserted here as part of S1, and its consequence — a report keyed on the effective date rather than
the entry date — is `order-desk-provenance.test.ts` AC5, which reaches into the tax report to prove
it. Referenced, not repeated.

| #   | Given / When                                   | Then                                                             | Class               |
| --- | ---------------------------------------------- | ---------------------------------------------------------------- | ------------------- |
| S1  | 3 days back                                    | 200; `effectiveAt` set, `createdAt` unmoved                      | happy + round-trip  |
| S2  | 60 days back; tomorrow                         | 422 both; `effectiveAt` still null                               | validation          |
| S3  | 🔴 the date moved twice                        | the later audit row carries `from` **and** `to`, with both dates | round-trip          |
| S4  | an over-long locale; an undeclared `createdAt` | 400 both                                                         | validation          |
| S5  | 🔴 no `If-Match`; an unknown draft; the actors | **400** (declared since #994); 404; 401; 403                     | validation + unauth |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`, `conflict`.
