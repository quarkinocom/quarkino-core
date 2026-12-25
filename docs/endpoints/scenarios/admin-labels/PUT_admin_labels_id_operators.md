---
id: PUT /admin/labels/{id}/operators
auth: admin
feature: "—"
test: test/endpoint/admin/label-operators.test.ts
dependsOn:
  - POST /admin/labels/
  - GET /admin/labels/{id}/operators
settings: []
i18n: n/a
notes: "Who may use a label is a GRANT, so it is audited — and revoking it does not revoke what was already applied."
---

# PUT /admin/labels/{id}/operators — who may use a label is a grant

The end state rather than an add-and-remove pair, matching how assignment already works on this surface.
An empty array gives the label back to everybody.

**Gated exactly as editing the label is.** Deciding who may use a label is deciding what the label IS,
and splitting the two would let somebody who may not rename a label decide who may apply it. Both need
`content:manage`.

**Audited, because it is a grant.** The metadata carries the key, the operation and the operator ids —
ids rather than names, for the same reason the read does: an audit entry is not a place to accumulate a
directory.

## 🔴 An unknown id is refused, not dropped

A list that quietly lost an id reads as a grant that was made. The person it was meant for finds out by
not being able to work, and the operator who made the grant has no reason to look. So every id is
checked against the administrator set first and the whole call is refused 422 if any of them is not
one — the failure is at the moment of the mistake rather than three weeks later.

## 🔴 Revoking the right to apply is not revoking what was applied

Taking an operator off a label leaves every mark they already made in place. A label assignment is a
historical claim with an author, and the two questions — _may this person apply this label from now on_
and _was this label applied to this record_ — have separate answers. Rewriting the second when the first
changes would quietly edit the record of what a team did.

This is AC8 and it is the scenario most likely to be broken by a well-meaning cascade: the obvious
implementation of "remove an operator" is a `deleteMany` on the grant, and the obvious _next_ thought is
that their assignments should go too.

## Scenarios

| #   | Given / When                                                                   | Then                                                                                         | Class              |
| --- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ------------------ |
| S1  | one operator named on a label                                                  | 200 with the ids back; the rows exist and the label is now absent from everybody else's list | happy · round-trip |
| S2  | the same label set twice, with overlapping lists                               | 200; the second replaces rather than accumulates — the end state, not a diff                 | happy              |
| S3  | an empty array on a restricted label                                           | 200; the label returns to everybody                                                          | happy              |
| S4  | a list containing an id that is not an administrator                           | 422 naming `userIds`; **no** grant is written, not even for the valid ids                    | validation         |
| S5  | a label id that never existed                                                  | 404                                                                                          | notfound           |
| S6  | an operator granted the label, then removed from it                            | 200; every mark they already applied is still there                                          | 🔒 correctness     |
| S7  | the label is deleted, and separately the operator's account is deleted         | the grants go in both cases — a grant over a label that does not exist grants nothing        | round-trip         |
| S8  | any successful change                                                          | an audit entry carrying the key, `operation: "set_operators"` and the operator ids           | audit              |
| S9  | an operator without `content:manage`                                           | 403 — the same gate that edits the label                                                     | forbidden          |
| S10 | an anonymous caller                                                            | 401 from `onRequest`, ahead of the body                                                      | unauth             |
| S11 | an operator of one organisation of several, with `content:manage` there (#222) | 403 `label.operators_instance_only`, and the list stands                                     | forbidden          |

**Not applicable.** `conflict` — the write is a replacement, so there is no state it can collide with;
S2 is the assertion that says so. `ownership` — the grants are instance-wide. `list` — the response is
one label's operator ids, bounded by the administrator count. `locale`, `pii` — ids and nothing else, as
the sibling read. `feature-gate`, `ratelimit` — the capability, at the shared tier.

## What the sharp ones are sharp about

**S4 asserts that nothing was written, not that the status was 422.** The service validates the whole
list before the transaction, so a partial grant is impossible — but the natural implementation is a loop
that writes as it goes and throws on the first bad id, and that one also returns 422. The row count is
what tells the two apart.

**S6 is the scenario this endpoint exists to protect.** It needs two actors and two phases: an operator
who is granted the label, applies it to a record, and is then removed. Asserting the mark survives is
cheap; the reason it is worth a named scenario is that the failure mode is a cascade somebody adds
later, believing they are tidying up.
