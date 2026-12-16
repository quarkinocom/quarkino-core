---
id: GET /admin/membership-plans/
auth: admin
feature: "—"
test: test/endpoint/admin/membership-plans.test.ts
dependsOn:
  - POST /admin/membership-plans/
settings: []
i18n: n/a
notes: "The one plan surface that serialises correctly — and therefore the read-back every write scenario in this bundle has to use (#1042)."
---

# GET /admin/membership-plans/ — scenarios

- **Auth:** admin · **Permission:** `membership_plans.list`
- **Test:** `test/endpoint/admin/membership-plans.test.ts`

## What this endpoint is for

Everything the operator offers, invite-only plans included. Sorted by `key` by default, because a plan
catalogue is read as a catalogue: an operator comparing tiers wants them in a stable order, not
newest-first.

## 🔴 It is also the only working read on this surface

`GET /admin/membership-plans/{id}`, `POST /`, `PATCH /{id}` and `POST /categories` all answer **500 on
success** — their response schemas describe the bare entity where the controllers send an envelope
(**#1042**). The list schema describes its envelope and works, which is the contrast that proves the
diagnosis and the reason this document's endpoint carries the round-trip for every write in the bundle:
a create is asserted by reading the plan back **here**.

## There is no price field, and that is the design rather than an omission

A plan points at a catalogue entry and that entry's price is resolved by the ordinary machinery, with
the reader's currency, group, price list and tax class. The precedent gave its subscription order its
own currency, its own paid-at and its own coupon discount, and the consequence was that its membership
revenue sat outside every report the main pipeline produced.

S9 asserts it over the **serialised body** rather than over the DTO, because that is where a future
"just for display" field would actually surface. The table-level statement — that no such column exists
— is `test/integration/membership-plans.test.ts`'s, and is not restated here.

## The paired guard under that assertion

Two independent layers keep a price out: the mapper (`describePlan`) names its keys by hand, and the
response schema declares a closed set that fast-json-stringify serialises from. Breaking either alone
changes nothing observable. That is worth knowing before trusting a green: a leak assertion on this
surface is evidence about the **pair**, and a single-layer sabotage that leaves it green has found the
other layer rather than a weak test.

## 🔴 What the sabotage runs proved about the pair

Adding `priceCents: 9900` to `describePlan` and nothing else leaves S9 **green** — the response schema
declares a closed set and fast-json-stringify serialises only from it, so an undeclared key never
reaches the wire. That is the fifth instance of the paired-guard shape in this programme: a leak
suppressed by two independent layers, where breaking either alone reddens nothing.

So S9 is not evidence that the mapper is careful. It is evidence about the **pair**, and it does bite
where it can: leaking a price through a field the schema _does_ declare — `quotaUnit` set to
`"price per month"` — reddens S9 and two other scenarios, because the assertion is over the serialised
body rather than over a key list.

## Not applicable

- `round-trip`, `conflict` — a read.
- `notfound` — the collection takes no id; an empty filter is a 200 with an empty page.
- `feature-gate`, `ratelimit` — no flag, not rate-limited.
- `locale` — plan names are an operator's own text, stored as written; nothing here is translated at
  read time.
- `ownership` — a plan has no owner; the organisation reach is the equivalent and lives in
  `test/endpoint/_meta/organization-scope-reads.test.ts` and the integration suite (#692).

## Scenarios

| #   | Given / When                                                      | Then                                                                                                                                                  | Class      |
| --- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | Three plans created with keys out of alphabetical order           | 200, sorted by `key` — asserted against a corpus whose insert order is not its key order                                                              | happy      |
| S2  | A TIME, a QUOTA and a BOTH plan                                   | each comes back with the columns its mode requires **and null in the ones its mode forbids** — the mode is not inferred from nullability              | happy      |
| S3  | `?categoryId=…`, then `?active=false`                             | each narrows to its own subset, and the two subsets differ                                                                                            | list       |
| S4  | Four plans, `?pageSize=2` over a filter that excludes one of them | the pages tile the filtered set — each plan once, none twice — and `total` equals the size of the union, not of the table                             | list       |
| S5  | A filter matching nothing                                         | 200 with `plans: []` and `total: 0`, never a 404                                                                                                      | list       |
| S6  | `?sort=name_desc`, then `?pageSize=0`, then an unknown parameter  | 400 each, naming the field; the sort refusal lists the allow-list                                                                                     | validation |
| S7  | An invite-only plan and an inactive one                           | both present for the operator — the catalogue is what is _offered_, not what is _on the shelf_ (AC6, and see #1043 for the half that has no endpoint) | happy      |
| S8  | No cookie, then a garbage token                                   | 401 both times                                                                                                                                        | unauth     |
| S9  | 🔴 The whole serialised body                                      | no `price`, `priceCents`, `currency` or `discount` key at any depth, and no credential material (AC5)                                                 | pii        |
| S10 | An operator holding `content:manage` and not `settings:manage`    | 403 — defining what is sold is shop configuration                                                                                                     | forbidden  |
| S11 | A plan in another organisation                                    | absent from this operator's list, which is asserted as an omission from a list that is otherwise non-empty                                            | list       |
