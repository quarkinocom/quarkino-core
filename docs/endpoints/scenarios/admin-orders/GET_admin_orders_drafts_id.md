---
id: GET /admin/orders/drafts/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk.test.ts
dependsOn: [POST /admin/orders/drafts]
settings: []
i18n: error messages only
notes: "The only endpoint of the nine that genuinely cannot return 400, and the only one whose omission of it is correct. Pinned from both sides."
---

# GET /admin/orders/drafts/{id} — reading a draft, re-priced

**A read does not fail on what is wrong with the draft (F-513).** The draft is re-priced on every read; when a shipping choice no longer prices (the courier was switched off, the address left its zone) the read answers 200 with the draft as stored and `problems` listing why (`key`, `fields`, `message`), so the page where the choice would be changed stays reachable and `PUT .../shipping` with a null method recovers it. The first prices of a draft are resolved for its customer, as these reads are (F-514).

- **Tier:** 2 · **Auth:** admin (`order_desk.view`)
- **Test:** `test/endpoint/admin/order-desk.test.ts`

## The promise is an arithmetic one, so the assertion is too

Every read re-runs the composition pipeline over the draft's whole input and rewrites the order's
money and every line's together, "so an operator can never be looking at a draft whose lines do not
sum to its total". S1 asserts that as the identity of the **body** — the lines priced out equal
`subtotalCents`, and `subtotal − discount + shipping` equals `totalCents` — because the body is what
the operator's screen reads. A row-level check would not exclude a response assembled wrongly.

## A malformed id is a 404, and that is why there is no 400

The route declares 200, 401, 403, 404 and 409, and no 400. That is correct and it is the only one of
the nine for which it is: `orderIdParamsSchema` is `{ id: string }` with no pattern, there is no body
and no header schema, so **nothing on this endpoint can fail validation**. S3 pins it by asking for a
path-traversal-shaped id and getting a 404.

The pin matters because the omission is only correct while the premise holds. Adding a format to the
param would make 400 reachable and the declaration wrong, and this scenario is where that would
surface rather than in a generated client's untested branch. The same derivation, applied to the
whole desk, found ten routes where the premise does **not** hold — see #994 and the note under
`POST /admin/orders/drafts/{id}/abandon`.

| #   | Given / When                                | Then                                           | Class              |
| --- | ------------------------------------------- | ---------------------------------------------- | ------------------ |
| S1  | a two-line draft                            | 200; lines, subtotal, shipping and total agree | happy              |
| S2  | an id that is not an order                  | 404, standard envelope                         | notfound           |
| S3  | a path-traversal-shaped id                  | 404 — never 400, which is why none is declared | notfound           |
| S4  | a draft body                                | no `passwordHash`, no token, no secret         | pii                |
| S5  | no cookie; a garbage token; `orders:manage` | 401, 401, 403                                  | unauth + forbidden |

**Not applicable:** `validation` (no input can fail), `round-trip` (a read), `conflict`, `list`,
`ownership`, `feature-gate`, `locale`, `ratelimit`.
