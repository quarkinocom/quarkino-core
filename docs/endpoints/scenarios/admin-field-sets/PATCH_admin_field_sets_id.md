---
id: PATCH /admin/field-sets/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/field-sets.test.ts
dependsOn:
  - POST /admin/field-sets/
settings: []
i18n: the refusals are keyed messages carrying the member, the owning field and the count
notes: "One edit re-applies the set to every owner in one transaction. A retype has no force path; a removal has one and is audited. #954 closed — a rename onto an existing key is the 409 the create gives, not a 500."
perf:
  notBenchable: "the route carries its own 20-a-minute limit, and one edit's cost is proportional to the instance rather than to the request — a load test measures the limiter"
---

# PATCH /admin/field-sets/{id} — scenarios

- **Auth:** admin · **Permission:** `content_types.edit` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/field-sets.test.ts`

## A set is applied by COPY, so the round-trip is into the OWNERS

This is the fact that decides how every scenario here is written. The set's own row is not where an
edit lands: each owner keeps its own copy of the members in its config, under a slot chosen by the
owner's **type** — `subFields` for a content `GROUP`, `itemFields` for an `ALBUM` or a `GALLERY`, and
`subFields` on a spec key. So asserting the set's row after an edit proves nothing about the thing a
reader will actually see, and a scenario that assumed one slot name would pass on the other kind of
owner by accident.

S2 therefore reads the definition's own config and the spec key's own config. Removing the
re-application from the transaction reddens it and nothing else, which is a fair measure of how much of
this endpoint lives in that one line.

## The three kinds of change, answered differently on purpose

- **Gains a member** — applied everywhere; stored values stay valid; the new member is
  absent-and-optional. Nothing to decide.
- **Loses a member entries answer** — refused with the member, the owning field **and** the count.
  Forced explicitly, the values are **retained and unreachable** rather than deleted, because a member
  removed by mistake must not take the data with it. The force is audited: an irreversible act is
  answerable to somebody.
- 🔴 **Retypes a member** — refused outright, with **no force path at all**. `"12"` read as text and
  `"12"` read as a number are the same bytes and a different fact, and nothing downstream would report
  the change. S5 asserts the refusal _and_ that passing `force` does not open a door, because a force
  flag that worked here would be the quietest possible data-meaning change.

Every refusal runs **before** the first write, which is what makes an edit land completely or not at
all. S3 asserts that too: after the 409 the set still has its three members.

## Renaming the key moves the pointers with it

`fieldSetKey` on every content definition and every spec key is re-pointed **in the same transaction**
as the set's own row. A failure part-way would leave an owner pointing at a key that no longer exists,
which nothing downstream would report. S6 asserts both surfaces moved and that no owner is left on the
old key, and S11 asserts the other half — when the write fails, nothing moved.

## A key collision answered 500 — issue #954, closed

The create path caught the unique violation and answered 409; this path did not, so a rename onto an
existing key escaped as a raw database error on a route whose own response schema declares 409. Nothing
was corrupted — the transaction rolls the set and its owners back together — so what was wrong was the
answer, and S11 asserts the rollback that made the 500 the wrong answer to the right behaviour.

Now 409 `field_set.key_exists`, the same answer the create gives, and the **catch is outside the
transaction** so the rollback is complete before the answer is built. S10b is the discriminating
half: a `catch` that answered 409 for anything the transaction threw would pass S10 and would turn
every later fault on this path into "that key is taken", so an id naming nothing must still read as
a 404.

## The route carries its own limit

20 a minute, tighter than the global tier, because one edit re-applies the set to every definition that
named it and counts the stored values behind each removed member — the cost is proportional to the
instance rather than to the request. S9 asserts the 429 arrives, and it arrives for **one account**
making the requests, which is what the limiter keys on.

| #    | Given / When                                           | Then                                                                                             | Class              |
| ---- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ------------------ |
| S1   | a new `name` only                                      | 200; the row's name changes; the owner still points at the same key                              | happy · round-trip |
| S2   | a gained member, with a content owner and a spec owner | 200; the member appears in the definition's `subFields` **and** the spec key's                   | round-trip         |
| S3   | a member removed while an entry answers it             | 409 naming the member, the field and the count; the set is unchanged                             | conflict           |
| S4   | the same removal with `force`                          | 200; the stored value survives in the entry; an audit row names `billing.postcode` and the force | round-trip         |
| S5   | a retyped member, then the same with `force`           | 422 both times, naming the member; the stored type is untouched                                  | validation         |
| S6   | a new `key`, with both kinds of owner                  | 200; the set and both owners move; nothing left on the old key; `usedBy` follows                 | round-trip         |
| S7   | an id that does not exist                              | 404                                                                                              | notfound           |
| S8   | `key: "Postal Address"` · an undeclared property       | 400 naming `key`; the unknown property refused                                                   | validation         |
| S9   | 22 edits by one account                                | at least one 429 — the route's own limit, keyed on the account                                   | ratelimit          |
| S10  | a rename onto a key that exists                        | 409 `CONFLICT` `field_set.key_exists`; the set keeps its key (#954 closed)                       | conflict           |
| S10b | an id naming no set, on the same path                  | 404 — the catch is narrow, and does not relabel every failure as a collision                     | notfound           |
| S11  | the same collision, asserting the rollback             | the set keeps its key and the owner keeps pointing at it                                         | round-trip         |

**Not applicable.** `list`, `feature-gate`, `locale` (operator text, stored as typed), `pii`,
`unauth`/`forbidden` beyond the sibling routes' scenarios (the same two guards, asserted on the create,
the list, the read and the delete).

## Audit — what already covered this

`test/integration/field-sets.test.ts` proves the gain, the refusal-then-force with the values surviving,
the retype with no force path, and the per-item condition. Referenced by block name, not rewritten. What
these scenarios add is the round-trip into **both** owners' configs, the key rename on both surfaces, the
audit row's contents, the 404, the malformed body, the rate limit, and the collision above.
