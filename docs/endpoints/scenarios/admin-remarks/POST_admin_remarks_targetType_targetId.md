---
id: POST /admin/remarks/{targetType}/{targetId}
auth: admin
feature: "—"
test: test/endpoint/admin/remarks.test.ts
dependsOn:
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "Reached through a TARGET, gated on that target's own capability — unreachable by construction rather than by a second check."
---

# POST /admin/remarks/{targetType}/{targetId} — a note against a record, attributed

The back office's working memory. An operator writes what they know about one record, it carries their
name, and a customer never sees it.

**The route is reached through a target, and the capability required is the target's own.** There is no
remarks permission: writing on an order needs `orders:manage`, on an entry `content:manage`, on a case
`cases:manage`. That is the AC1 design and the reason it is worth stating is the alternative — a
`remarks:manage` capability plus a second check that the caller may also read the record. The second
check is the one somebody forgets.

**The thread root is denormalised on write.** A reply to a reply carries the FIRST remark's id, not its
parent's, so a whole thread is one indexed query and never a recursive walk up `parentId`. The column
exists for that and for nothing else.

## 🔴 A parent is looked up narrowed to this target

`createRemark` finds the parent with `where: { id, targetType, targetId }`. Without the last two, a
caller holding a remark id could graft a reply onto a thread belonging to a different record — putting
one person's note inside another person's conversation, and making the export rule unanswerable, since
the export is keyed by target.

## Scenarios

| #   | Given / When                                                           | Then                                                                                                  | Class              |
| --- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a note on a user and a pinned note on an order                         | 201 for both; each read back from the row with its author, its target and its pin                     | happy · round-trip |
| S2  | a reply, and a reply to that reply                                     | 201; both carry the FIRST remark's id as `threadRootId`, and the nested one's `parentId` is the reply | happy              |
| S3  | an empty body, a body past 5000, and an undeclared property            | 400 `REQUEST_VALIDATION` for each; nothing is written                                                 | validation         |
| S4  | a `parentId` naming a remark on a DIFFERENT record                     | 404; the thread cannot be grafted across records                                                      | notfound           |
| S5  | a guest, then an operator holding `content:manage` writing on a user   | 401, then 403 — holding some admin capability is not holding this target's                            | unauth · forbidden |
| S6  | an operator with the right capability, on another organisation's order | 404, never 403                                                                                        | security           |
| S7  | a target type that carries no remarks                                  | 404 naming the type                                                                                   | notfound           |

**Not applicable.** `conflict` — two notes on one record are two notes; there is no unique key to
collide with, deliberately. `ownership` — authorship is recorded here and enforced on the edit and the
delete, which is where it can be violated. `list`, `locale` — a single write of the operator's own
words. `pii` — the body IS the operator's text and the endpoint exists to store it; what must not
happen is it reaching a customer, which `_meta/internal-annotations.test.ts` enforces over the whole
customer-facing surface rather than here. `feature-gate`, `ratelimit` — the target's capability, at
the shared tier.

## What the sharp one is sharp about

**S5 asserts 403 from an operator who holds a real capability, not from a customer.** A 403 for somebody
with no admin rights at all proves only that the admin gate works. The claim in AC1 is narrower: that the
capability checked is the TARGET's. An editor holding `content:manage` and refused on a user is the
only actor that distinguishes "gated on the target" from "gated on being an operator".

## Who a mention reaches (F-034)

A mentioned `@username` reaches only a live operator (role ADMIN, active, not deleted); a disabled, deleted or
demoted account is treated as an unknown handle, neither notified nor listed in `mentionsNotDelivered`. Whether the
mentioned operator may read the record is judged in the RECORD's organisation: a member there with the right
capability is notified whatever their other memberships, a non-member is listed as undelivered. Held in
`test/endpoint/admin/remark-mention-reach.test.ts`.
