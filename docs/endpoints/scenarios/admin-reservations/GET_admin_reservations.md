---
id: GET /admin/reservations/
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk-lookups.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "🔴 Two assertions on one response and neither subsumes the other — two sabotages settled it. Also one of #994's ten, declared since W7.6."
---

# GET /admin/reservations/ — the pieces currently being held

- **Tier:** 3 · **Auth:** admin (`order_desk.list`)
- **Test:** `test/endpoint/admin/order-desk-lookups.test.ts`

## 🔴 The token check and the shape check catch different leaks

The guest cart token is a bearer credential: anyone holding it can read that basket, change it and
check out with it. So the holder is named by **who they are** and the shape is **closed**, and the
scenario asserts both — a body-wide search for the token, and an enumeration of the holder's keys.

Keeping both reads like redundancy. Two experiments settled it:

| Leak                                           | body search                                 | key list                         |
| ---------------------------------------------- | ------------------------------------------- | -------------------------------- |
| a `cart` object added to the holder            | **misses it** — the select carries no token | catches it                       |
| the token placed in the declared `email` field | catches it                                  | **misses it** — no key was added |

One assertion is about the **shape** and the other about the **value**, and a leak can be either.
The obvious tidy-up — dropping one as covered by the other — would have removed exactly half the
protection, and which half depends on the mistake somebody makes later.

There are three layers here, not two, and the file's own docblock names the first: the select list is
explicit "rather than an `include: { cart: true }`", the mapper describes the holder, and the schema
closes the shape. The token is kept out by the **select**; the schema keeps out whatever the mapper
adds. A mapper leak alone is invisible.

## 🔴 "Active" has to mean active AND in date

The sweep runs on a schedule, so between a hold expiring and the sweep noticing, the row still says
`ACTIVE`. An operator told a piece is still held when its time has passed refuses a sale that should
have gone through.

S3 sets a hold's expiry into the past, **asserts the row is still `ACTIVE`** — the fixture's premise,
without which the scenario proves nothing — and then asks for the active list. Reducing the filter to
the status column alone returns both holds and turns it red.

## The 400 it refuses with, declared since #994

`?status=whatever` is refused **400 `REQUEST_VALIDATION`**: `holdListQuerySchema` declares an enum
and closes the object. The route declared 200, 401 and 403 only until W7.6. All four routes under
`/admin/reservations` are in this state, and the derivation is in the test file beside these
scenarios, with the skipped assertion that turns green when they are fixed.

| #   | Given / When                                                                                 | Then                                                         | Class              |
| --- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------ |
| S1  | 🔴 a guest hold, token `guest-token-do-not-leak`                                             | 200; the token nowhere in the body; exactly four holder keys | happy + pii        |
| S2  | a hold whose cart was deleted                                                                | still listed, `kind: "orphaned"`                             | happy              |
| S3  | 🔴 a hold past its expiry, sweep not yet run                                                 | absent from `?status=active`                                 | list               |
| S4  | 🔴 `?status=whatever`                                                                        | **400** — declared since #994                                | validation         |
| S5  | no cookie; a garbage token; `orders:manage`                                                  | 401, 401, 403                                                | unauth + forbidden |
| S6  | a placed order's hold beside two that end, by `expiry` and `-expiry`, whole and paged (#358) | the placed order's last either way, on its page once         | list               |

**Not applicable:** `notfound`, `conflict`, `round-trip` (a read), `ownership`, `feature-gate`,
`locale`, `ratelimit`.
