---
id: GET /admin/orders/drafts/{id}/shipping-options
auth: admin
feature: "—"
permission: order_desk.view
test: test/endpoint/admin/order-desk.test.ts
dependsOn: ["PUT /admin/orders/drafts/{id}/address"]
settings: [shipping_active, shipping_allowed_methods]
i18n: the method titles in the request's language
notes: "The methods the draft's shipping write accepts, at the fee it would charge: one question, asked of the same composition (#222). Experimental."
---

# GET /admin/orders/drafts/{id}/shipping-options — what may carry this draft

- **Auth:** admin (`order_desk.view`)
- **Test:** `test/endpoint/admin/order-desk.test.ts`

The desk offered every shipping method of the shop, and the server refused the ones the address does not
get (400 `checkout.shipping_option_unavailable`). `GET /shipping/offers` is no answer for a draft: it has
no lines, no customer and no agreed prices. This read asks the order composition itself, with the draft's
own input, so an option in the list is one `PUT .../shipping` accepts at that fee. S1 proves it by
sending every option back, and by sending one that was left out.

A method that needs no address is quoted without one, as the order quotes it. A free-shipping code makes
every fee 0, as it does on the order. Nothing is written: unlike `GET /admin/orders/drafts/{id}`, asking
does not refresh the draft's money.

| #   | Given / When                                                                                    | Then                                                                               | Class                                     |
| --- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------- |
| S1  | 🔴 an Italian address; a courier for all, one for the United States only, a counter in the shop | 200 with the first and the counter; each is accepted at its fee, the other refused | happy                                     |
| S2  | 🔴 no address yet                                                                               | `addressMissing: true`, only the counter; the order's row is unchanged             | happy                                     |
| S3  | the shop's shipping switched off; then a draft of services only                                 | `unavailableReason: "shipping.inactive"`; then `needsShipping: false`              | happy                                     |
| S4  | another organisation's operator; an unknown id; no cookie; an admin without the desk            | 404, 404, 401, 403                                                                 | ownership + notfound + unauth + forbidden |
| S5  | 🔴 a free-delivery code put on the draft                                                        | the courier's fee was 15.00 and is 0, and 0 is what the order is charged           | happy                                     |

**Not applicable:** `validation` (an id alone), `list` (bounded by the shop's methods, not paginated), `conflict` (a placed order is 409 `order_desk.not_a_draft`, as on every draft operation), `round-trip`, `pii`, `ratelimit`.
