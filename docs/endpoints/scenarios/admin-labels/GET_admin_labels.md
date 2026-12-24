---
id: GET /admin/labels/
auth: admin
feature: "—"
test: test/endpoint/admin/labels.test.ts
dependsOn:
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "The vocabulary, in the order the team arranged it. A label kept for other operators is listed, flagged `canApply: false` (#133)."
---

# GET /admin/labels/ — the vocabulary, in the order the team arranged it

A label is the cheapest way for a team to model a process the software has not formalised, and this is
the list they read it from. Two things make it more than a CRUD index.

**The order is a decision, not a sort.** The default is `sortOrder` then `key`: a vocabulary is read in
the order somebody arranged it, and alphabetically only where they did not arrange it. A list that
defaulted to alphabetical would silently discard the arrangement, and nobody would notice until they
went looking for the label they had put at the top.

**It shows every label, and says which the caller may apply (M56 T56.7, #227; changed by #133).** A
label restricted to particular operators used to be absent from everybody else's list, so an operator
who found one on a record could not read its name. It is listed now, with `canApply: false` for an
operator not on its list, `true` otherwise. What guards the write is unchanged: `assertLabelUsable`
still refuses applying or removing it with 403 `label.not_yours_to_use`, so the list is information and
the control stays where it was. A row also carries `displayName` (the name in the request's language)
and `translations` (locale → name).

## 🔴 Empty means everybody, and that has to be asserted on an untouched instance

An empty operator list means every operator holding the gate, not nobody. It is what keeps the feature
off until somebody uses it: an instance that has never restricted a label behaves exactly as it did,
and no migration made any label invisible. Asserting it on a label that was deliberately unrestricted
is weaker than asserting it on one nobody has touched, which is what the operator file does.

## Scenarios

| #   | Given / When                                                  | Then                                                                                 | Class              |
| --- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| S1  | three labels with two different `sortOrder` values            | 200; ordered by `sortOrder` then `key`, so the tie breaks alphabetically             | happy              |
| S2  | four labels, asked for `?sort=key&pageSize=2` and then page 2 | 200; the two halves in key order, and `total` is 4 on **both** pages                 | list               |
| S3  | an instance with no labels at all                             | 200 with an empty array and `total: 0` — not a 404                                   | list               |
| S4  | `?colour=red`, `?page=0`, `?pageSize=101`                     | 400 `REQUEST_VALIDATION` for each: the querystring is closed and the bounds are real | validation         |
| S5  | a guest, then a signed-in customer                            | 401, then 403                                                                        | unauth · forbidden |
| S6  | an operator who IS on a restricted label's list               | 200; the label is there                                                              | happy              |
| S7  | an operator who is NOT on it                                  | 200; the label is listed with `canApply: false`, the rest with `true` (#133)         | security           |
| S8  | a label nobody has restricted                                 | 200; visible to everybody, asserted on an untouched instance                         | security           |
| S9  | a restricted label whose operator list is then emptied        | 200; it comes back for everybody                                                     | security           |
| S11 | `?ownerType=orders`; a kind nobody has                        | the labels for orders and for every kind, in the rows and `total`; 400 naming it     | list · validation  |
| S12 | any page                                                      | `ownerTypes` lists every kind that can carry a label                                 | happy              |
| S10 | a restricted label, read by an operator not on the list       | 200; `total` counts every label, as the rows show them                               | list               |

**Not applicable.** `notfound` — it takes no identifier. `round-trip`, `conflict` — it is a read.
`ownership` — the vocabulary is instance-wide; what narrows it is the operator grant, which S7 to S10
cover as `security` rather than as ownership of a row. `feature-gate` — the capability is the gate.
`locale` — a label's name is the operator's own word, stored once and not translated. `pii` — the rows
carry keys, names, colours and dates, and the operator ids live on the sibling endpoint.

## What the sharp one is sharp about

**S10 holds the count to the rows.** `listLabels` builds one
`where` and hands it to both `findMany` and `count` inside a transaction, precisely so the two cannot
disagree — and the comment above it says why the visibility fragment is combined with `AND` rather than
spread: the contract's own `where` may already carry an `OR` from a filter, and a spread would replace
it. A test that only asserted which rows came back would pass against a total computed from the
unfiltered set, which is the shape #531 was opened about.
