---
id: POST /admin/orders/drafts/{id}/lines
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk.test.ts
dependsOn: [POST /admin/orders/drafts]
settings: []
i18n: error messages only
notes: "Declares its 400, unlike the DELETE beside it. The If-Match header is where that 400 comes from on both."
---

# POST /admin/orders/drafts/{id}/lines — putting one more piece on a draft

- **Tier:** 3 · **Auth:** admin (`order_desk.edit`)
- **Test:** `test/endpoint/admin/order-desk.test.ts`

## The version is the concurrency contract, and it is a header

Every mutating desk call carries the version the caller read, as `If-Match`. `draftMutationHeadersSchema`
marks it `required`, so a missing one is refused by the schema — 400 `REQUEST_VALIDATION`, before the
handler runs — and a **stale** one is refused by the service with 409. Those are different refusals
from different layers and S2 and S3 separate them, because a test that accepted either would pass
with the schema check deleted.

S2 also asserts the draft's version is unchanged after the refusal. A 400 that had already mutated is
the failure a status-only assertion cannot see.

`test/integration/order-desk-locks.test.ts` proves the rest of the lock: two operators racing, exactly
one winning, every round; a read leaving the version alone; the SERVICE refusing a missing version
rather than only the route schema. Referenced, not repeated.

## What the recomputation already guarantees

`test/integration/order-desk-lines.test.ts` covers the money: a mutation rewrites the order and every
line and they sum to the cent, a piece someone else holds is refused with the draft untouched, a
failure mid-recompute leaves the money exactly as it was. This file asserts the endpoint's contract
around those — the status classes and the hold count — not the arithmetic again.

| #   | Given / When                                | Then                                                 | Class              |
| --- | ------------------------------------------- | ---------------------------------------------------- | ------------------ |
| S1  | a draft and a second published piece        | 201; two lines, two active holds, version +1 exactly | happy + round-trip |
| S2  | no `If-Match`                               | 400 `REQUEST_VALIDATION`; the version has not moved  | validation         |
| S3  | an `If-Match` that is behind                | 409, not 400 — a different layer refusing            | conflict           |
| S4  | an empty body                               | 400, `details.fields` naming `productEntryId`        | validation         |
| S5  | a draft id that is not an order             | 404                                                  | notfound           |
| S6  | no cookie; a garbage token; `orders:manage` | 401, 401, 403                                        | unauth + forbidden |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`.

## A product sold by variant (M79 IDEA-79.4, #1350)

Held in `test/endpoint/admin/order-desk-variants.test.ts`.

| #   | Given / When                                             | Then                                                                                         | Class              |
| --- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------ |
| V5  | the product alone; then size L; then that line taken off | 422 naming `productUnitId`; 201 and L alone is held; 200 and L is back, M never having moved | validation + happy |
| V6  | a draft of both sizes, L re-priced, then L retired       | each line is re-priced as its own unit; L's line is flagged `unavailableAt`, M's is not      | round-trip         |

## A product that is not published (F-084)

Adding an unpublished product to an open draft is refused with 422 `order_desk.piece_not_sellable` and writes neither
the line nor a hold, unless the operator holds `order_desk.unpublished.create`; the version still moves, as for
every desk mutation. Held in `test/endpoint/admin/order-desk.test.ts`.
