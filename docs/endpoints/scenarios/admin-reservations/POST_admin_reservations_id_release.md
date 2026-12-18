---
id: POST /admin/reservations/{id}/release
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk-lookups.test.ts
dependsOn: [GET /admin/reservations/]
settings: []
i18n: error messages only
notes: "400 on a missing reason, declared since #994. The round-trip crosses two tables, because the release is only useful if the piece is sellable again."
---

# POST /admin/reservations/{id}/release — letting a held piece go now

- **Tier:** 3 · **Auth:** admin (`order_desk.edit`)
- **Test:** `test/endpoint/admin/order-desk-lookups.test.ts`

## The round-trip is in the other table

Releasing a hold is not interesting; making the piece **sellable again** is. So S1 reads both: the
reservation is no longer `ACTIVE`, and the entry's availability is back to `in_stock`. A release that
closed the hold and left the piece marked sold would satisfy a single-table assertion and leave a
piece nobody can sell.

The release goes "through the same guarded availability update every other release uses. A second
implementation of that state machine is what M38 spent a milestone removing" — which is why the
assertion is on the availability rather than on the call.

## A second release is a conflict, not a no-op

S4 releases twice. The second is refused rather than accepted quietly, because a release that
reported success on an already-released hold would let an operator believe they had just freed
something that somebody else freed an hour ago.

| #   | Given / When                                | Then                                                  | Class              |
| --- | ------------------------------------------- | ----------------------------------------------------- | ------------------ |
| S1  | a live hold, with a reason                  | 200; hold not `ACTIVE`; the piece is `in_stock` again | happy + round-trip |
| S2  | 🔴 no `reason`                              | **400** — declared since #994                         | validation         |
| S3  | a hold id that is not a hold                | 404                                                   | notfound           |
| S4  | releasing an already-released hold          | refused                                               | conflict           |
| S5  | no cookie; a garbage token; `orders:manage` | 401, 401, 403                                         | unauth + forbidden |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`.

## The hold named, never the piece's (#8: F-090)

The release acts on the hold by its id. Releasing by piece let go of whichever hold the piece
carried. For a counted unit, the unit goes back on the shelf only when no other hold is left on it.
