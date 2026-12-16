---
id: PUT /admin/labels/{key}/on/{ownerType}/{ownerId}
auth: admin
feature: "—"
test: test/endpoint/admin/labels.test.ts
dependsOn:
  - POST /admin/labels/
settings: []
i18n: n/a
notes: "An end state, not an operation — which is what makes a bulk apply over an already-labelled selection the normal case."
---

# PUT /admin/labels/{key}/on/{ownerType}/{ownerId} — a mark on a record, stated as an end state

`PUT` rather than `POST`, and the choice is the feature. The caller states the end state — _this label
is on this record_ — rather than an operation, so applying a label across a selection that already
includes labelled rows is the normal case instead of a partial failure. A bulk apply over three hundred
orders where forty already carry the mark returns 200 for all three hundred.

The answer is the record's **whole** label set rather than an echo of the write, which is what lets a
detail screen use it as its refresh.

## Three gates, in this order

1. **The owner type must be a known admin resource** — 400, not 404. A label on a typo is a label
   nobody finds.
2. **The actor must hold the OWNER's capability** (AC3). Putting a mark on an order is an act on the
   order, so it needs `orders:manage`, not a labels permission. There is no labels permission: the
   vocabulary itself is gated on `content:manage` and assignment is gated on whatever the target is.
3. **The actor must be allowed to use the label** (M56 T56.7 AC3) — 403, naming the key. Refused with
   403 rather than 404 deliberately: a restricted label is one a colleague is openly using, and
   answering "no such label" would send somebody to raise a bug about a label they can see in use.

Then the declaration check: an empty `applicableOwnerTypes` means every declared type, a non-empty one
is a closed list, and a mismatch is 422.

## 🔴 Nothing loads the owner (#1051)

Gate 2 checks the resource **type** against the actor's capabilities. The `ownerId` is a free string
that nothing validates, and no query ever reads the record it names. Two consequences, both measured:

| Call                                                    | Answer           |
| ------------------------------------------------------- | ---------------- |
| `PUT /admin/labels/chase/on/orders/ord_never_existed`   | 200, row written |
| `PUT .../on/entries/{an entry in another organisation}` | 200, row written |

`LabelAssignment` has no foreign key to the owner — it cannot have one, the owner type is polymorphic —
so the first is a permanent orphan that nothing sweeps and that inflates every count over the label. The
second is a cross-tenant write: an operator acting for one organisation annotates another's record.

The part that makes this a defect rather than a design is written in the scoped-tables registry, which
classifies `LabelAssignment` as global **because**:

> Polymorphic over owner types with different scoping, and every write reaches it through the owner,
> whose own capability check runs first.

The write reaches the owner's type. It never reaches the owner. Compare the entry beside it — `Remark`,
which says every read reaches it _through the target, whose own scoped read decides whether the caller
may be there at all_ — and that one describes a mechanism that exists.

The fix is a scoped read of the owner in `assignLabel` and `removeLabel`, which is shared logic across
every owner type, so it is not riding in this merge request. The scenarios assert the endpoint as it
behaves and are named after #1051.

## Scenarios

| #   | Given / When                                                                                     | Then                                                                                | Class              |
| --- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- | ------------------ |
| S1  | a label with a colour, on an entry                                                               | 200; the answer is the record's whole label set, and the row records WHO applied it | happy · round-trip |
| S2  | the same call a second time                                                                      | 200; still one row — the same fact stated twice is not a conflict                   | happy              |
| S3  | a label declared for `entries` only, applied to an order                                         | 422 `VALIDATION_FAILED`; nothing is written                                         | validation         |
| S4  | a label with an empty declaration, applied to an entry                                           | 200 — empty means every declared type                                               | happy              |
| S5  | `ownerType: "nonsense"`                                                                          | 400 `BAD_REQUEST` naming the resource                                               | validation         |
| S6  | an operator holding `content:manage` only, labelling an order — then one holding `orders:manage` | 403 then 200: the gate is the owner's capability, not the label's (AC3)             | forbidden          |
| S7  | an operator not on a restricted label's list, naming its key directly                            | 403, naming the key — a control, not a filtered dropdown                            | security           |
| S8  | `ownerId` naming an order that does not exist                                                    | 🔴 200 and a permanent orphan row (#1051)                                           | correctness        |
| S9  | `ownerId` naming an entry in another organisation                                                | 🔴 200 and a cross-tenant annotation (#1051)                                        | security           |
| S10 | a guest, then a signed-in customer                                                               | 401, then 403; nothing is written                                                   | unauth · forbidden |

**Not applicable.** `notfound` — a label key nobody minted answers 404, which the sibling `DELETE`
document carries; there is no id here whose absence is the subject. `conflict` — the whole design is
that a repeat is not one; S2 is the assertion. `ownership` — there is no per-row owner on this surface,
and S9 is the organisation question, filed. `list`, `locale`, `pii` — the answer is keys, names,
colours and dates. `feature-gate`, `ratelimit` — the capability is the gate, at the shared tier.

## What the sharp one is sharp about

**S6 asserts both directions and that is the point.** A 403 alone is satisfied by an endpoint that
refuses everybody, and this one refuses on three separate grounds — the owner's capability, the label
restriction, and the session. Following the refusal with the same call by somebody holding
`orders:manage` is what distinguishes "gated on the owner" from "gated on something".
