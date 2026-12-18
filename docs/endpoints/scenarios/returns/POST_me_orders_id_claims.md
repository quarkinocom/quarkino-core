---
id: POST /me/orders/{id}/claims
auth: user
feature: "—"
test: test/endpoint/returns/claims.test.ts
dependsOn:
  - GET /me/returns/reasons
  - GET /me/orders/{id}
  - POST /auth/otp/verify
settings: []
i18n: per-locale
notes: "The reason decides the window and whether evidence is required; since #1022 the evidence it demands is resolved, owner-checked and stored against the claim."
---

# POST /me/orders/{id}/claims — scenarios

- **Auth:** user · **Permission:** none beyond owning the order
- **Test:** `test/endpoint/returns/claims.test.ts`

## Everything is checked before anything is written

Ownership, the reason, the window, the quantities, the evidence requirement and the double-claim
rule, all before the transaction opens. A claim half-created because the fourth line failed is worse
than a refusal, and it is worse in a way the customer cannot see: they are told it failed and a
partial return exists.

Every refusal scenario here therefore asserts the **row count** afterwards, not only the status code.
"It 409s" and "it 409s and wrote nothing" are different claims, and only the second is the one the
sentence above makes.

## 🔴 The window is frozen onto the claim, and that is the half nothing else covers

`test/integration/claims.test.ts` proves the window is computed from the **delivery event** rather
than the order date — **"computes the window from the DELIVERY event, not from the order date"**.
What it does not carry is the freezing: the reason's `deadlineDays` is an owner's row, editable
without a deploy, so a claim raised under a fourteen-day rule must not become late because somebody
set the rule to two days the following week.

S2 raises a claim, asserts `deadlineAt` equals the delivery instant plus fourteen days, then edits
the reason to one day and reads the claim back through `GET /me/returns/{id}`. The value is
unchanged.

Measured: moving the anchor from the delivery event to `now` reddens S2 **and** S4, because S4's
fifteen-day-old delivery stops being late. Two reds, one behaviour — the naming half of S4 has its
own precise witness below.

## 🔴 A reason with no deadline does not need a delivery either

The case the old constant could not express. A piece does not become authentic because a fortnight
passed, and its provenance can be in question before it ever arrives. So `authenticity` is accepted
on an **undelivered** order, and `withdrawal` on the same order is refused with `claim.not_delivered`.

It still needs a **sale** (#9: F-127). Before, the reason answered before the order's state was asked,
so `authenticity` was accepted on an order nobody had paid, and on one already cancelled or refunded.
The state is now asked first: an unpaid order is **409** `claim.order_not_paid`, a cancelled or
refunded one `claim.not_eligible`, and a paid order on its way or delivered is accepted. S3's order
is paid and not delivered (`test/integration/claims.test.ts` asserts every category).

S3 asserts both halves in one test, because either alone is satisfied by a service that answers the
same thing to everything.

## The refusal carries the number the storefront renders

`claim.window_closed` travels with the days the reason allowed, because "too late" without the
deadline sends the customer to support to ask what it was. S4 asserts the number is in the body and
carries its own control: a delivery thirteen days ago is accepted, so the refusal is about the date
rather than about the reason being unusable.

## 🔴 The evidence a reason demands — counted and discarded until W6.24 (#1022)

Three reasons require evidence, and the requirement was enforced by COUNTING `evidenceAssetIds`. The
ids were never resolved to an `Asset`, never checked against the caller, and **never stored**. So an
empty list was correctly refused and forty characters of `x` was a 201, with no trace of the string
on the stored claim or in the response. The customer believed their photographs were attached; the
inspector opening an authenticity claim — the reason that exists _because_ provenance is in question
— had nothing to look at.

**And there was no door.** The issue assumed "the ids already come from the media pipeline, so the
asset rows exist". They do not: no customer-facing endpoint accepted an upload at all. The only
upload paths are a form field, a UGC attachment and the operator's own media library — so the
requirement could only ever be satisfied with a string, which is what it was being satisfied with.
That is why the repair is an endpoint AND a check: adding the check alone would have refused every
evidence-bearing claim rather than accepting a fake one.

### What a cited id must now be

`POST /me/orders/{id}/claims/evidence` stamps each upload with the ORDER it was made against, and a
citation goes through the rule the form and UGC doors share (`asset-intent.ts`, #910): the asset must
have been uploaded for **this order**, by **this caller**, and **not cited before**. Duplicates
inside one request are refused rather than collapsed — citing the same photograph twice is a mistake
in the request, and silently de-duplicating would mean the answer does not describe what was sent.

🔒 **One message for every reason**, on the same rule the form door follows: "that file is not
yours" and "no such file" would together tell a customer holding a guessed id that the file is there.
E4 asserts the refusal is byte-identical to the one an id that never existed gets.

**Stored as an `Attachment`, under the owner type `claim` and the group `evidence`** — the polymorphic
index M36 T36.2a built for exactly this, so there is no new column and no new relation. `claim_item`
already declared `evidence` and `inspection` groups; the customer's raise-time list stays at CLAIM
level because that is the shape the request has and the shape the customer thinks in. Writing one
list onto every claimed line would assert that each photograph shows that line, which the customer
never said.

**Volunteered evidence on a reason that needs none is STORED, not refused** (E7). A customer who
photographs a withdrawal is being helpful; it goes through exactly the same checks, and the only
difference is whether it was demanded.

**Nothing is backfilled and nothing could be.** Claims raised before this read back
`evidenceAssetIds: []`, which is what is true of them (E8).

## The double-claim rule, and the half that makes it bearable

A second claim for a line already coming back is a 409 **naming the item**, because an order of forty
lines needs to say which. A claim the customer **withdrew** does not hold the item hostage: the
already-claimed query excludes cancelled claims, so the line is free again. S8 asserts both in
sequence, which is also the only way to tell the rule from a service that simply refuses second
claims.

### 🔴 What is counted is the quantity, not the line (#9: F-126)

The rule used to look at the line: any claim on it that was not cancelled closed it, whole. A return
of one pair of socks out of three left the other two unreturnable, and a **refused** return closed
the line for good, so a customer whose withdrawal was refused could never ask again under a reason
that fits. Under the same order lock it now counts, per line, what is still coming back:

| An earlier item is                              | It counts             |
| ----------------------------------------------- | --------------------- |
| undecided, on a claim raised or being processed | the quantity asked    |
| accepted                                        | the quantity accepted |
| refused, or on a claim rejected or cancelled    | nothing               |

Asking for more than is left is **409** `claim.quantity_exceeds_unclaimed`, with `item` and
`remaining`; nothing left keeps `claim.item_already_claimed`. Asserted in
`test/integration/claims.test.ts` (F-126): one, then one, then two refused with one left, then the
first rejected and two accepted.

## Scenarios

| #   | Given / When                                                                                                    | Then                                                                                                                                              | Class      |
| --- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | A delivered two-line order, one line claimed under `withdrawal` with a note                                     | 201; the stored claim carries the caller, the reason, the note, one item with its quantity and the customer's own wording; the order is untouched | round-trip |
| S2  | 🔴 A claim raised three days after delivery, then the reason's window shortened to one day                      | `deadlineAt` is the delivery instant plus fourteen days, and reading the claim back afterwards returns the same value                             | round-trip |
| S3  | 🔴 An undelivered order, claimed under `withdrawal` and then under `authenticity`                               | 409 naming delivery and nothing written; then 201 with `deadlineAt` null — not a computed one                                                     | conflict   |
| S4  | 🔴 A delivery fifteen days ago under a fourteen-day reason, and one thirteen days ago                           | 409 carrying the number 14 and writing nothing; then 201                                                                                          | conflict   |
| S5  | A delivered order claimed under a reason that requires evidence, with none attached                             | 422, and no claim and no claim item written                                                                                                       | validation |
| S6  | 🔴 The same request with `evidenceAssetIds: []`                                                                 | 422 — the rule that does hold, pinned beside the part that does not                                                                               | validation |
| S7  | 🔴 The same request with forty characters of nothing as the evidence                                            | 422 since W6.24 — this exact request used to answer 201 (#1022)                                                                                   | validation |
| E1  | 🔴 A file uploaded against the order, then cited                                                                | 201; an `Attachment` row under `claim`/`evidence`, and the id on the claim DTO and on the read                                                    | round-trip |
| E4  | 🔴 Another customer's evidence, then an id that never existed                                                   | 422 for both, **byte-identical** — the refusal is not an oracle for which assets exist                                                            | ownership  |
| E5  | 🔴 Evidence this customer uploaded against a DIFFERENT order                                                    | 422 — the actor matches, so only the intent can refuse it                                                                                         | ownership  |
| E6  | 🔴 The same file cited by a second claim                                                                        | 422, the first claim stands, and the file is filed against exactly one claim                                                                      | conflict   |
| E7  | 🔴 Evidence volunteered on a reason that requires none                                                          | 201, and it is stored — decided, not inherited                                                                                                    | happy      |
| E8  | 🔴 A claim raised with no evidence at all                                                                       | 201, and the read gives `evidenceAssetIds: []` rather than omitting the property                                                                  | round-trip |
| S8  | 🔴 One line claimed twice, then the first claim withdrawn and the line claimed again                            | 409 naming the item, with one claim stored; then 200 on the withdrawal; then 201, with two claims stored                                          | conflict   |
| S9  | 🔴 A quantity of two against a line of which one was ordered                                                    | 422, nothing written                                                                                                                              | validation |
| S10 | No reason key; no items; an empty item list; a quantity of zero; an undeclared field; a note of 2001 characters | 400 `REQUEST_VALIDATION` naming the field, nothing written                                                                                        | validation |
| S11 | An unknown reason key, and a line belonging to a different order of the caller's own                            | 404 for both, nothing written                                                                                                                     | notfound   |
| S12 | 🔴 Another customer's order, and an order id that never existed                                                 | 404 for both, byte-identical, nothing written — holding a real line id of theirs changes nothing                                                  | ownership  |
| S13 | No session                                                                                                      | 401, nothing written                                                                                                                              | unauth     |

**Not applicable.** `forbidden` — there is no 403 on this surface; an order that is not the caller's
is S12's 404, on purpose. `feature-gate` — returns are not behind a flag. `list` — a create.
`pii` — the response is the caller's own claim about their own order. `ratelimit` — not metered
today. Worth saying plainly rather than leaving blank: this is an unauthenticated-adjacent write that
allocates a claim number from a shared series, so a limit would be defensible. It is not a defect and
not this bundle's to add.

## i18n

The claim stores the **negotiated** locale of the request, so a claimant is answered about their own
return in the language they raised it in. That is `claim-locale.test.ts`'s subject and is not
repeated here; it exists because the handler previously read a memo the locale plugin fills in an
`onSend` hook, which runs after the handler returns, so every claim ever raised stored null (#685).

## Perf

`pending`. Benchmarking is serial and belongs to the coordinator.
