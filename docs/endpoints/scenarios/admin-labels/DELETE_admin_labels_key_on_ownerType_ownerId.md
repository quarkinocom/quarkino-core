---
id: DELETE /admin/labels/{key}/on/{ownerType}/{ownerId}
auth: admin
feature: "—"
test: test/endpoint/admin/labels.test.ts
dependsOn:
  - PUT /admin/labels/{key}/on/{ownerType}/{ownerId}
settings: []
i18n: n/a
notes: "The more destructive half: the mark it deletes was a claim somebody made."
---

# DELETE /admin/labels/{key}/on/{ownerType}/{ownerId} — taking the mark off, also an end state

The mirror of the `PUT`, with the same shape and for the same reason: the caller states the end state,
so removing a label that is not there is a 200 rather than a 404. A bulk clear over a selection where
only some rows carry the mark is the normal case.

**It is gated exactly as the apply is**, and the reasoning is worth being explicit about, because the
obvious reading goes the other way. #227 asks which labels an operator may _use_, and it would be easy
to treat removal as the harmless half. It is the more destructive one: the mark it deletes was a claim
somebody made about a record, and an operator who may not apply a label should not be able to clear a
colleague's off a record either.

## The same missing owner check (#1051)

`removeLabel` has the identical structure to `assignLabel` and the identical gap: it checks the owner
type against the actor's capabilities and never reads the owner. So the cross-organisation and
non-existent-record cases apply here too, in the direction of deleting somebody else's annotation rather
than adding one. The `PUT` document carries the measurement; this one inherits it.

## Scenarios

| #   | Given / When                                                             | Then                                                                    | Class              |
| --- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------- | ------------------ |
| S1  | a mark that is there                                                     | 200; the answer is the record's now-empty label set and the row is gone | happy · round-trip |
| S2  | the same call on a record that never had the mark                        | 200 — the end state is already true                                     | happy              |
| S3  | a label key nobody minted                                                | 404 in the standard envelope                                            | notfound           |
| S4  | an operator holding `content:manage` only, clearing a mark from an order | 403; the mark survives the refusal (AC3)                                | forbidden          |
| S5  | an operator not on a restricted label's list, naming its key directly    | 403 — removal is gated as tightly as application                        | security           |

**Not applicable.** `validation` — the owner type is the only shape that can be wrong and an unknown one
is a 400 the `PUT` document covers, on the same shared check. `conflict` — a repeat is deliberately not
one. `ownership` — see the `PUT` document and #1051. `list`, `locale`, `pii`, `feature-gate`,
`ratelimit` — as the sibling.

## What the sharp one is sharp about

**S4 asserts the row survived, not just the status code.** A 403 from a handler that had already deleted
the row before refusing would be indistinguishable from a correct refusal by status alone, and the order
of the gate against the write is exactly the kind of thing a refactor reorders. The claim is that nothing
happened, so the assertion is over the table.
