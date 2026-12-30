---
id: POST /admin/coupon-rulebooks/{id}/preview
auth: admin
feature: "—"
test: test/endpoint/admin/coupon-rulebooks.test.ts
dependsOn:
  - PATCH /admin/coupon-rulebooks/{id}
settings: []
i18n: n/a
notes: "A what-if against the DRAFT. It writes nothing, asserted with a whole-database fingerprint rather than a row count."
---

# POST /admin/coupon-rulebooks/{id}/preview — a what-if that touches nothing

The answer to "what would this actually give people". It evaluates the **draft** — the unpublished one —
against a cart the caller supplies entirely, and it writes nothing at all.

**Nothing is looked up.** The customer's history, the redemption counts, the VIP status: all of them are
hypotheses the operator states in the body rather than facts the server reads. That is what makes
"the preview writes nothing" a property of the request shape rather than a promise about the code, and
it is why the body schema is closed and required.

**It is `coupons.view`, not `coupons.edit`.** It evaluates something the same caller may already read.

## 🔴 "Writes nothing" is asserted on the whole database, not the coupon tables

AC5 asks for a row-and-version snapshot either side of the call. The existing assertion goes further and
fingerprints **every** table by row count _and_ by the transaction id that last wrote each row.

Both halves are deliberate. The failure mode is a write somewhere nobody thought to look — an audit row,
a cache table, a counter, a trigger — so narrowing the snapshot to the coupon tables would be looking
under the lamp post. And a count alone has been defeated twice in this project by an upsert against a row
that already existed: the count is identical and the row is different.

The scenario also asserts the preview **computed something** — 10% of €150 is €15 — because "it wrote
nothing" is trivially true of a handler that does nothing at all.

## Scenarios

| #   | Given / When                                                                      | Then                                                                                                        | Class              |
| --- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a rulebook published at 10% whose draft is then 50%, previewed                    | 200; the discount is **50%** — the draft, not what is live (AC5)                                            | 🔒 happy           |
| S2  | two carts of different sizes                                                      | 200; different figures — one golden cart would pass against a constant                                      | happy              |
| S3  | a furnished cart, with a whole-database fingerprint either side                   | 200 with a real figure, and **no row anywhere changed** (AC5)                                               | 🔒 round-trip      |
| S4  | a preview call                                                                    | no audit entry at all — a read is not an act (AC8)                                                          | audit              |
| S5  | no `lines`; an empty `lines`; a four-letter currency; an undeclared line property | 400 `REQUEST_VALIDATION` for each                                                                           | validation         |
| S6  | a rulebook in another organisation                                                | 404                                                                                                         | 🔒 security        |
| S7  | a guest, then an operator holding `media:manage`                                  | 401, then 403                                                                                               | unauth · forbidden |
| S8  | a basket under the least total, in English and in Persian                         | 200; `reason` is `reasonKey`'s sentence in that language with the amount in it; an eligible basket has none | i18n               |

**Not applicable.** `conflict` — it is a read with a body. `ownership` — the organisation is the
scope. `list`, `locale` — one evaluation of one cart. `pii` — the cart is the operator's own
hypothesis and no customer is looked up; that is the design, not an accident. `feature-gate`,
`ratelimit` — the permission, at the shared tier.

## What the sharp one is sharp about

**S1 uses 10% and 50% rather than two close figures.** The claim is that the preview reads the draft and
not the published version, and the only evidence is which number comes back. Two rates that could produce
the same figure through some arithmetic coincidence would leave the scenario unable to say which source
was used. The gap has to be wide enough that the answer names its own source.
