---
id: POST /admin/orders/drafts/{id}/finalise
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk.test.ts
dependsOn: ["PUT /admin/orders/drafts/{id}/shipping"]
settings: [order_number_format, order_number_prefix]
i18n: error messages only
notes: "Its own capability — `order_desk.process`, not `order_desk.edit`. Building an order and committing one are different acts, and only the second is irreversible."
---

# POST /admin/orders/drafts/{id}/finalise — committing the order

- **Tier:** 3 · **Auth:** admin (`order_desk.process`)
- **Test:** `test/endpoint/admin/order-desk.test.ts`

## The number changing is the whole event, compressed

Finalisation re-composes with the shipping requirement back on, freezes the rules from the values in
force **now** rather than at draft creation, books the delivery slot in the same transaction, takes
its number from the same sequence a storefront order draws from, and enters the workflow through the
graph's own edge.

S1 asserts the two ends of that: the number stops being a `DRAFT-` one, and the state has moved. The
number is the useful assertion because it is the only externally visible thing that cannot happen
twice — `assignOrderNumber` is idempotent by design, so an order that already has a real number keeps
it and a retried finalisation cannot renumber it.

`test/integration/order-parity.test.ts` proves the rest and proves it better than a route test could:
identical inputs produce identical orders column by column, the permitted-difference list is exactly
what it claims, both paths emit the same events, and the rules are frozen at finalisation rather than
at draft creation. Referenced, not repeated.

## Consent is required and never inferred

`draftOrderFinaliseBodySchema` requires `consent`, and `consent` requires both `channel` and
`docVersion`. S2 and S3 are the two halves — a missing object and an incomplete one — and S2 also
asserts the draft is **still a draft** afterwards, because a finalisation that committed and then
refused is the failure a status assertion cannot see.

The reason there are two scenarios rather than one: "consent to text nobody can name" is the thing
the design refuses, so a body carrying `channel` alone has to fail for the same reason an empty one
does, and only an explicit scenario says that a default was not quietly supplied.

`order-parity.test.ts` carries the related rule — operator-recorded consent is a distinct value from
consent the customer gave themselves, and is never presented as the latter.

## Twice is a conflict

S4 finalises the same draft twice and expects 409 on the second. The draft is no longer in the draft
state, so `loadDraft` refuses it — which is the same guard that refuses building on any non-draft, and
the reason this endpoint needs no idempotency key of its own.

| #   | Given / When                                   | Then                                           | Class                 |
| --- | ---------------------------------------------- | ---------------------------------------------- | --------------------- |
| S1  | an addressed, couriered draft, with consent    | 200; a real order number; the state has moved  | happy + round-trip    |
| S2  | no consent at all                              | 400 naming `consent`; still a draft afterwards | validation            |
| S3  | consent with a channel and no document version | 400 — no default is supplied                   | validation            |
| S4  | a second finalise of the same draft            | 409                                            | conflict              |
| S5  | no `If-Match`; an unknown draft                | 400; 404                                       | validation + notfound |
| S6  | no cookie; a garbage token; `orders:manage`    | 401, 401, 403                                  | unauth + forbidden    |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`.

## The draft holds what it sells (#337)

In the transaction that writes the order, every stock-holding line must be held by this draft, by its
whole quantity. A hold let go since is taken again where the piece is free; where somebody else has it the
answer is **409** `order_desk.piece_taken` with the piece's `reference`, and nothing is written. A draft
past its `expiresAt` that the sweep has not reached is **409** `order_desk.draft_expired`. Tested in
`test/integration/order-desk-piece-ownership.test.ts`.
