---
id: DELETE /admin/orders/drafts/{id}/lines/{lineId}
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk.test.ts
dependsOn: ["POST /admin/orders/drafts/{id}/lines"]
settings: []
i18n: error messages only
notes: "Returns 400 on a missing If-Match and declares it since #994 — one of the desk's ten that did not."
---

# DELETE /admin/orders/drafts/{id}/lines/{lineId} — taking a line off

- **Tier:** 3 · **Auth:** admin (`order_desk.edit`)
- **Test:** `test/endpoint/admin/order-desk.test.ts`

## The status it refuses with, declared since #994

Measured: with no `If-Match` header, **400 `REQUEST_VALIDATION`**. The route declared 200, 401, 403,
404 and 409 until W7.6, and declares the 400 now.

The header is `required` on the shared `draftMutationHeadersSchema`, so the refusal comes from
Fastify's schema compiler before the handler runs. The endpoint four screens up — `POST
/drafts/{id}/lines` — uses the same schema and always declared its 400. So the answer to "should this
be declared" was settled by a sibling; only the work was missing.

That is why the derivation is in the test file rather than a list. Reading `app.swagger()` for
"declares a required header or a required body field" against "declares 400" found **ten** desk routes
in this state. Filed once as **#994**; the derivation is still beside these scenarios, and its
assertion is no longer skipped. 🔴 Its own predicate was short in the other direction — it had no case
for a QUERYSTRING, so two lookup routes that take `q` were classified as unable to refuse. It now
shares one definition with the conformance sweep (`requestCanBeRefused`), which is also what caught
that sweep having no case for a required header.

## The scope of a line id is the guard, not its existence

S4 asks this draft to delete a line belonging to **another** draft. The refusal is 404 and the other
draft still has both its lines — asserted, because a 404 that had already deleted is the worse
failure. Replacing the scoped `order.lines.find(...)` with a global lookup turns it red, which is what
shows the guard is the scoping rather than the id being well-formed.

## The last line is a 409, and the release rides with the delete

`test/integration/order-desk-lines.test.ts` proves that removing a line releases its hold "in the same
breath". S1 asserts the hold count here too, because the endpoint's own contract is that the two
happen together and a partial success would leave a piece held by an order that no longer contains it.

| #   | Given / When                                | Then                                               | Class              |
| --- | ------------------------------------------- | -------------------------------------------------- | ------------------ |
| S1  | a two-line draft                            | 200; one line left, one active hold left           | happy + round-trip |
| S2  | 🔴 no `If-Match`                            | **400** `REQUEST_VALIDATION` — declared since #994 | validation         |
| S3  | the draft's only line                       | 409; the line survives                             | conflict           |
| S4  | a line id belonging to another draft        | 404; the other draft is untouched                  | notfound           |
| S5  | no cookie; a garbage token; `orders:manage` | 401, 401, 403                                      | unauth + forbidden |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`.
