---
id: POST /admin/orders/{id}/reopen
auth: admin
feature: "—"
test: test/endpoint/orders/order-close.test.ts
dependsOn:
  - POST /admin/orders/{id}/close
settings: []
i18n: n/a
notes: "🔴 Reopens any organisation's order and writes a history row attributed to the foreign operator (#1052)."
---

# POST /admin/orders/{id}/reopen — scenarios

- **Auth:** admin · **Permission:** `orders.reopen.create`, which `orders:manage` does not carry
- **Test:** `test/endpoint/orders/order-close.test.ts`

## The gate, and why both directions were already asserted

Reopening restates a period that has already been reported on, so `orders:manage` must not carry it.
The trap is testing only that half: a capability no role expands to is refused for everybody, which
looks exactly like a working gate until somebody needs to pass it — #691, twice over.

Both halves are already in the file and are **credited rather than rewritten**:
`lets an orders:manage holder close, and refuses them the reopen` and
`lets a holder of orders.reopen.create actually reopen — the other half`, where the operator holding
`order_reopen:manage` is **built** rather than checked against a catalogue. Two tests of one rule
disagree the day the rule changes.

## AC4 is already covered, and covered better than the AC asks

`refuses a reopen with no usable reason — at the schema, and then at the service` drives all three
shapes — absent, empty, whitespace — asserts 400 for the first two and **422** for the third, and then
asserts no row was written and the order is still closed. The two layers are not interchangeable and the
existing test says so; nothing here restates it.

## 🔴 Append-only is a claim about the EARLIER row, not about the count

An order reopened twice has two rows — already asserted by
`returns the history paginated, with the operator resolved beside their id`. What that does not assert
is the property the design turns on: that the **first row is unchanged** by the second reopen. A
`reopenedAt` column would have overwritten it, and a count of two is satisfied by an implementation that
rewrote the first row's reason and inserted a fresh one.

S3 reads the first row before the second reopen and compares it field by field afterwards, and asserts
each row carries **the closure it reverses** — copied rather than joined, because the order's `closedAt`
is overwritten by the next closure and a row pointing at it would describe a closure that never
happened.

## 🔴 It reopens other organisations' orders (#1052)

And writes a history row into their audit trail, attributed to an operator who is not theirs. S1 records
it.

## Not applicable

- `list` — not a collection.
- `locale`, `feature-gate`, `ratelimit` — nothing translated, no flag, not rate-limited.
- `validation` beyond the reason — the body has one field; the reason cases are the existing test's.

## Scenarios

| #   | Given / When                                            | Then                                                                                                                                                  | Class      |
| --- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 A closed order belonging to another organisation     | **200** — reopened, with a history row in their audit trail attributed to this operator (#1052)                                                       | ownership  |
| S2  | A closed order reopened with a reason                   | 200; `closedAt` and `closedByAdminId` are both null on the row, and one history row carries the reason and the closure it reverses                    | round-trip |
| S3  | 🔴 An order closed, reopened, closed and reopened again | two rows for **that order**, the earlier one byte-for-byte unchanged, each carrying its own `closedAt` (AC5)                                          | round-trip |
| S4  | An order that was never closed                          | 409, and no history row is written                                                                                                                    | conflict   |
| S5  | An id that was never issued                             | 404                                                                                                                                                   | notfound   |
| S6  | No cookie, then a garbage token                         | 401 both times, and no row is written                                                                                                                 | unauth     |
| S7  | An `orders:manage` holder without the reopen grant      | 403 — credited to `lets an orders:manage holder close, and refuses them the reopen`                                                                   | forbidden  |
| S8  | A holder of `order_reopen:manage`                       | 200 — credited to `lets a holder of orders.reopen.create actually reopen — the other half`                                                            | happy      |
| S9  | The reason absent, empty, then whitespace               | 400, 400, 422 naming the field, nothing written — credited to `refuses a reopen with no usable reason — at the schema, and then at the service` (AC4) | validation |
| S10 | An admin holding neither grant                          | 403 — credited to `refuses an admin holding neither grant every one of the three routes`                                                              | forbidden  |
