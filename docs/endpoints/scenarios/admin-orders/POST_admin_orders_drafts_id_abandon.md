---
id: POST /admin/orders/drafts/{id}/abandon
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk.test.ts
dependsOn: [POST /admin/orders/drafts]
settings: []
i18n: error messages only
notes: "Two 400s, declared since #994 — the required If-Match header and an unknown body property. One of ten desk routes in that state (#994)."
---

# POST /admin/orders/drafts/{id}/abandon — giving up on a draft

- **Tier:** 3 · **Auth:** admin (`order_desk.edit`)
- **Test:** `test/endpoint/admin/order-desk.test.ts`

## AC4 is about the ROUTE the release takes, not the fact of it

The criterion: abandoning releases every hold "**through the workflow's own edge, so the release is
the same effect a cancelled checkout runs rather than a second implementation of it**".

A test that asserted only "the holds are gone" would pass against a second implementation, which is
precisely what the criterion forbids. So the sabotage is the assertion's real specification: replacing
`transitionOrder(orderId, edge.toKey, …)` with a direct `prisma.order.update({ stateKey })` produces an
order that **is** cancelled and **still holds** both its pieces, and S1 goes red. The state write and
the release are the same act, and that is what is being pinned.

`test/integration/order-desk-drafts.test.ts` proves the complementary halves: the expiry sweep kills a
stale draft and a second run changes nothing, and the scheduled worker is what actually runs it.
Referenced, not repeated.

> **Noted while reading it, not filed.** That idempotence assertion is
> `expect(events).toBeLessThanOrEqual(1)`, which also passes at zero — it would stay green if the
> cancellation stopped emitting its event entirely. And the criterion's ordering claim, that the sweep
> takes drafts **before** raw holds, is not visible to a test that sets both past and asserts the end
> state: sweeping holds first reaches the same end state. Both belong to the sweep rather than to this
> endpoint, so they are recorded here rather than rewritten from another bundle's file.

## The 400s it refuses with, declared since #994

Measured: no `If-Match` → **400 `REQUEST_VALIDATION`**. An unknown property on the body → **400**.
Both are declared since W7.6; the route declared 200, 401, 403, 404 and 409 before it.

Two independent sources, and neither was declared: the shared `draftMutationHeadersSchema` marks the header
`required`, and `draftOrderAbandonBodySchema` is `additionalProperties: false`. The neighbouring
`POST /drafts/{id}/lines` uses the same header schema and declares its 400.

Ten of the desk's twenty-one routes were in this state. See #994 and the note under
`DELETE /admin/orders/drafts/{id}/lines/{lineId}` for the derivation.

| #   | Given / When                                | Then                                                      | Class              |
| --- | ------------------------------------------- | --------------------------------------------------------- | ------------------ |
| S1  | 🔴 a two-piece draft, abandoned             | 200; no active hold remains — via the workflow edge       | happy + round-trip |
| S2  | 🔴 no `If-Match`                            | **400** — declared since #994; the draft is not cancelled | validation         |
| S3  | 🔴 `{ reason, force: true }`                | **400** — the second undeclared source                    | validation         |
| S4  | abandoning an abandoned draft               | 409                                                       | conflict           |
| S5  | an unknown draft                            | 404                                                       | notfound           |
| S6  | no cookie; a garbage token; `orders:manage` | 401, 401, 403                                             | unauth + forbidden |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`.
