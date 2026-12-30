---
id: GET /cart/
auth: public
feature: cart
test: test/endpoint/cart/read.test.ts
dependsOn: []
settings:
  - coupons_max_per_cart
i18n: per-locale
notes: "🔴 The cookie IS the credential — there is no server-side owner check to fall back on. Totals are recomputed on every read; nothing is materialised."
---

# GET /cart/ — scenarios

- **Auth:** public (`authenticateOptional`) · **Feature:** `cart`
- **Test:** `test/endpoint/cart/read.test.ts`

## 🔴 The cookie is the whole security model

A guest cart has no owner. `cart_token` is an opaque CSPRNG value in an HttpOnly cookie, and
`findCartByToken` returns whichever cart carries it. So "customer A cannot read customer B's basket"
is true here **only because B's token is unguessable** — never because the server checks who is
asking. There is no ownership predicate anywhere on this path.

That makes the cookie's _attributes_ load-bearing in a way they are not on an authenticated route.
`HttpOnly` is the only thing standing between a script on the storefront and the bearer token for a
whole basket, and S3 asserts it rather than assuming it. `Secure` is deliberately **not** asserted:
`cookieBase` derives it from `NODE_ENV`/`COOKIE_SAMESITE`, so pinning it in a test would pin the
test to a deployment rather than to the code.

The ownership question is therefore asked twice, and the two halves fail differently: S8 proves a
token reaches exactly one cart, S7 proves a token naming nothing does not reach a random one.

## Why an unrecognised token opens a new cart instead of 404ing

`resolveCartForRequest` treats an unknown `cart_token` as no token at all. That is the right answer
for a shop — a cart the expiry job swept, or a cookie carried from another environment, must not
leave a customer on an error page they have no way to clear — and it is why the `notfound` class is
non-applicable on this endpoint. Recorded because an absent class reads as an oversight unless
something says otherwise.

## Totals are recomputed, never remembered

There is no materialised total on `carts`. `buildCartView` re-resolves every price, re-validates
every attached code and recomputes the money on **every** read. S5 proves it by moving a shelf price
behind the cart's back and re-reading, and it asserts two things because they are one mechanism seen
twice: the new total is reported, **and** the line's snapshot is updated. Without the second half the
same change would be announced in `repriced` for ever.

S6 is the same argument for tax: the same basket at the same price under a different `TaxRate`
returns a different component and a different net. VAT is derived, not written down.

The gift packaging is read the same way: `giftPackagingOptions` are the shop's wrappings priced in
the basket's currency, read on every call, and the chosen one's price is a charge in `money`. A
choice the shop has since switched off, or no longer prices in this currency, is taken off on the
read that finds it, and that read alone says so in `giftPackagingDropped` (see `POST_cart_gift.md`
S13–S17).

## 🔴 The response schema is the guard, not the mapper

`buildCartView` really does return a `contexts` object carrying the price list id and the tax zone.
It never reaches the wire because **Fastify strips what the schema does not declare** — and that is
the only thing stopping it. This is the exact shape `docs/milestones/lane-contract.md` warns about:
a leak assertion that is green because a layer above it compensates.

So the leak check is written in two parts. S11 asserts the wire is clean; S12 asserts the service
still produces the thing S11 is checking for, so S11 cannot quietly become vacuous. **Measured:**
adding `contexts` to `cartSchema` turns both red. Asserting only S11 would leave a widened schema
undetected on the day someone adds a field "for debugging".

## `requiresShipping` reaches the client — issue #840, repaired in W7.12

`buildCartView` has computed `requiresShipping` since M29 and its comment says it exists so checkout
can stop asking for an address on an all-digital basket. `cartSchema` did not declare it, so Fastify
stripped it from every response: the one thing it was for was the thing it could not do.

`test/integration/digital-sales.test.ts` asserted this field by calling `buildCartView` **as a
service** — below the layer that strips it — so it passed throughout and would pass again tomorrow.
S14 now asserts it at the HTTP layer, which is the only place the defect was visible.

It is answered on the CART rather than per line, deliberately: the decision checkout makes is about
the basket, and `kind` is the internal line vocabulary this surface does not publish. A client
reducing `kind` over the lines would be reimplementing `basketRequiresShipping` from a field it
cannot see — which is why S14 still asserts `kind` is absent.

| #   | Given / When                                                 | Then                                                                                  | Class                |
| --- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------- | -------------------- |
| S1  | a first visit with no cookie                                 | 200; an empty basket costing nothing, still stating its currency; the cart row exists | happy + round-trip   |
| S2  | a second input — the same cart carrying one priced piece     | 200; the line, the subtotal and a 22% VAT component                                   | happy                |
| S3  | 🔴 the `Set-Cookie` line the first visit issued              | `HttpOnly`, `Path=/`, `SameSite` present — the only thing protecting a bearer token   | ownership            |
| S4  | any cart read                                                | `cache-control: private, no-store` — never cached, not even by a shared cache         | happy                |
| S5  | 🔴 a shelf price moves after the piece is in the basket      | the next read reports the NEW total and updates the line's snapshot                   | round-trip           |
| S6  | 🔴 the same basket under a 22% rate, then a 10% one          | a different tax component, label and net — VAT is derived, not a literal              | happy                |
| S7  | a `cart_token` no cart has ever carried                      | 200 and a fresh basket with a NEW token; not a 404, not the dead token echoed back    | notfound (n/a → 200) |
| S8  | 🔴 two guests, two tokens, one piece each                    | each token reaches exactly its own basket; two rows exist                             | ownership            |
| S9  | a stale or forged `access_token` cookie                      | 200 as a guest — a lapsed session must not break the shop with a 401                  | unauth               |
| S10 | a signed-in member                                           | their cart is keyed by the account and carries **no** bearer token to leak            | ownership            |
| S11 | 🔴 the serialised body of a priced basket                    | no `passwordHash`-class key, and no `zoneKey`/`priceListId`/`taxClass`/`contexts`     | pii                  |
| S12 | 🔴 the same read, compared against what the service returned | the service DOES return `contexts`; the schema is what removes it                     | pii                  |
| S13 | 🔴 the `cart` feature switched off                           | 404 — a disabled feature hides its existence (M23 D3), never 403                      | feature-gate         |
| S14 | `requiresShipping` on the wire, for a physical basket        | `true` in the serialised body (#840); `kind` still absent from the line               | contract             |

## What a line shows beside its money

`test/endpoint/cart/line-display.test.ts`. Every answer that carries a cart gives each line, saved ones
included, an `image`, a `path` and, for a variant's line, `variant.options` in the reader's language. They
are read once for the whole answer (`displayCartLines`), after the view is built, so checkout and the
coupon checks, which read the view for its numbers, pay nothing for them.

| #   | Given / When                                                   | Then                                                                                           | Class    |
| --- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | -------- |
| S15 | products with a featured picture, none, and a legacy one       | `image` equals the product's card in `/catalog/products`; null where the card has none         | happy    |
| S16 | a declared address, a type's path pattern, and neither         | `path` is the address the sitemap states: declared, else patterned or composed, else `/{slug}` | happy    |
| S17 | 🔴 a Persian reader; an add's answer; a line saved for later   | `options` with the field's and the value's labels, a missing one falling back as on the page   | locale   |
| S18 | 🔴 one line, then six                                          | the same number of statements                                                                  | contract |
| S19 | a variant capped at 3, a product capped at 20, one with no cap | `maxPerOrder` 3, 20 and null                                                                   | happy    |
| S20 | 🔴 what the lines show, counted apart from the money           | one statement: the picture, the address and the type in one read                               | contract |

**Not applicable:** `validation` (no body, no query this endpoint reads beyond `?locale`),
`forbidden` (public — S8/S10 carry the ownership question instead), `conflict` (idempotent read),
`list` (a cart is one object, not a collection), `ratelimit` — every endpoint here is rate-limited by the `public-unauthenticated` tier (100/minute, keyed by IP, `src/config/rate-limit-tiers.ts`); none declares a bespoke limit and none is in `METERED_ENDPOINTS`. Not asserted by exhausting it: the limiter's state is not reset between tests the way the database is, so 101 requests would leave every later scenario in the file sharing a spent allowance.

`locale` is exercised one document over, on `POST /cart/coupon` S10, because the only translatable
sentence a cart read can carry is a dropped code's reason and it takes a coupon to produce one. The
option labels are S17's.
