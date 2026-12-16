---
id: POST /admin/orders/drafts/{id}/free-lines
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk-judgement.test.ts
dependsOn: [POST /admin/orders/drafts]
settings: [free_line_max_unit_cents, free_line_max_total_cents]
i18n: error messages only
notes: "✅ #1020 fixed at BOTH sites — the insert and the spend bound. Repairing only the visible one would have traded a 500 for a silent bound bypass."
---

# POST /admin/orders/drafts/{id}/free-lines — a line an operator typed in

- **Tier:** 3 · **Auth:** admin (`order_desk.edit`; above the bound, `order_desk.discounts.create`)
- **Test:** `test/endpoint/admin/order-desk-judgement.test.ts`

## ✅ A valid request that answered 500 — #1020, fixed in wave 5 at BOTH sites

`draftOrderFreeLineBodySchema` declares `quantity` optional with **no default**, so a body without it
is valid and reaches the handler. The service then computes `Math.max(1, input.quantity)`, and
`Math.max(1, undefined)` is `NaN`, which Prisma refuses for an `Int` column.

The `?? 1` that makes this right is present at both sibling sites — the draft-create path three
hundred lines up, and `order-edit.service.ts` one file over — and missing at both free-line sites.

**The second site is the one that mattered.** `assertWithinFreeLineBounds` computed the line total
the same way, and `NaN > bound` is always `false`. It was not exploitable while the request 500'd
before anything was written — which is exactly what made it dangerous: repairing the visible site
alone would have removed the 500 and left the total bound dead for any shop that set one below its
unit bound, which `getFreeLineBounds` permits because it reads the two independently.

Both were repaired, and each is sabotage-verified in its own direction: reverting the insert brings
the 500 back, and reverting the bound check lets a line over the total bound through.

The bound half is asserted in `test/integration/order-desk-free-line-bounds.test.ts`, against a shop
whose TOTAL bound sits **below** its unit bound — the only shape in which `overTotal` is the check
that can fire.

🔴 **That file used to mock `getFreeLineBounds`**, because
`order_free_line_max_total_cents` was registered on no panel and in no legacy list (#1059) and no
shop could set it. Both money bounds are fields on the `order_desk` sale panel since W5.9, so the
fixture now writes the rule the way an operator does and the scenario drives the real resolve chain.
The difference is not cosmetic: a mock proves the service honours a number it is HANDED, and #1059 is
exactly the case where the number a shop types never arrived.

## 🔴 A tax class that exists and has no rate here is refused, by name

AC2, and the reason it matters is that the failure is **silent**: an unrated class otherwise composes
without complaint and charges the default rate, so the order is taxed at 22% under a class the
operator chose precisely because it is not 22%. That is the shape of #550.

S3 asserts the refusal **and** that the message names the class **and** that no line was written.
Removing `assertTaxClassApplies` answers **201** and creates the line.

## 🔴 Taxed by the destination, and the comparison had to be rebuilt twice

AC5 asks that a free line is taxed by the same place-of-supply rules as a catalogue line **of the same
kind**, per treatment rather than on a sample. S6 composes two drafts differing only in destination —
Italy and the United States — and asserts the free line and the catalogue line agree about each.

The scenario's own premise assertion, that the two destinations are genuinely taxed differently,
fired twice while it was being written and both times it was right to:

- the shop had no `tax_origin_country`, so the place-of-supply rules read the origin **as** the
  destination and every cross-border sale composed as domestic;
- and the first draft compared **SERVICE** lines, where the European place-of-supply rule is the
  **supplier's** country — a service is taxed in Italy wherever it is sold, so a destination
  comparison on one can never move.

**Both failures produce two equal numbers and a green comparison.** A rule that reads the origin as
the destination makes every sale domestic; a service taxed in the supplier's country is taxed there
wherever it is sold. Neither announces itself, neither is a bug, and a comparison satisfied by two
identical answers is indistinguishable from one satisfied by two correct ones. That is the argument
for a premise pin in a paragraph: the scenario has to assert that the thing it varies actually
varies, or it is asserting that two constants are equal.

That second one is why the criterion says _a catalogue line of the same kind_. Measured: the domestic
free line carries 9016 of tax and the exported one carries 0.

## AC4's four inspections, done as four

"No stock movement, no reservation, no shipment item and no fulfilment obligation — asserted by
inspecting each, not by reasoning about it." S7 uses a **PHYSICAL** free line, which is the case that
breaks if anything infers stock from the kind rather than from the origin, and reads the movement
count, the shipment items, the product unit, the inventory item and the entry link.

The order's shipping **requirement** does change for a physical free line — `order-desk-free-lines.test.ts`
AC6 — which is not a contradiction of "no fulfilment obligation" but is worth knowing while reading
it: the obligation that is excluded is against **stock**, not against a courier.

| #   | Given / When                                | Then                                                  | Class               |
| --- | ------------------------------------------- | ----------------------------------------------------- | ------------------- |
| S1  | a service line with a class and a reason    | 201; its own net and tax, summing to the price        | happy + round-trip  |
| S2  | no `taxClassKey`; no `reason`               | 400 both — neither has a default                      | validation          |
| S3  | 🔴 `taxClassKey: "unrated"`                 | refused, naming the class; no line written            | validation          |
| S4  | a negative unit price                       | 400 — the adjustment is the right instrument          | validation          |
| S5  | 🔴 no `quantity` (#1020)                    | 201, and the stored line's quantity is **1**          | validation          |
| S6  | 🔴 the same line to IT and to US            | free and catalogue lines agree about each destination | round-trip          |
| S7  | 🔴 a PHYSICAL free line                     | no movement, no shipment item, no unit, no entry link | round-trip          |
| S8  | no `If-Match`; an unknown draft; the actors | 400; 404; 401; 403                                    | validation + unauth |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`.
