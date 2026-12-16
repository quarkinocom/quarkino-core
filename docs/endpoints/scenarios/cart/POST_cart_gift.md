---
id: POST /cart/gift
auth: public
feature: cart
test: test/endpoint/cart/gift.test.ts
dependsOn:
  - GET /cart/
settings: []
i18n: n/a
notes: "🔴 `undefined` and `null` mean different things for `note` — leave it alone, versus clear it. A naive `note ?? null` erases what the customer typed."
---

# POST /cart/gift — scenarios

- **Auth:** public (`authenticateOptional`) · **Feature:** `cart`
- **Test:** `test/endpoint/cart/gift.test.ts`

## 🔴 One endpoint, two columns, and only one of them is optional

`postGift` always writes `giftPackaging`. It writes `note` **only when the body carries the key**:

```ts
let updated = await setCartGift(cart, request.body.giftPackaging);
if (request.body.note !== undefined) updated = await setCartNote(updated, request.body.note);
```

So `undefined` and `null` are different instructions — "leave the note alone" and "clear the note" —
and S5 and S6 are the two halves of that. The failure mode is specific and quiet: a client that
sends only `{ giftPackaging: false }` when the customer unticks the box would, under a
`note: body.note ?? null`, erase a gift message the customer had already typed. Nothing would report
it; the note would simply be blank at checkout.

**Measured:** replacing that line with `setCartNote(updated, request.body.note ?? null)` turns S5
red and leaves the other eleven scenarios green.

## The note is free text a stranger will read

It is the one place in the cart where a customer's own words are stored, and a person in a packing
room reads them out onto a card. S7 puts Persian and an emoji through the full round trip and reads
the value back **off the row**, not out of the response that wrote it — a byte-truncating column or
a mangled encoding shows there and nowhere else.

The bound is 500 characters and it belongs to the schema, not the service: `giftBodySchema` declares
`maxLength: 500`, so AJV answers 400 before `setCartNote` runs. S8 asserts both sides of the
boundary, because a bound that only rejects is a bound nobody has checked the inclusive edge of.

## Packaging is money, so the assertion is about money

Turning packaging on can add a charge. S4 therefore asserts against the `money` block rather than
only the boolean: the shop may charge nothing for packaging — that is configuration — but the money
must **know** about the toggle, or a priced packaging option is being given away with no error
anywhere. The scenario states the relation (`total = subtotal + charges`) rather than a number, so it
holds whether the shop charges for wrapping or not.

## What the lenses claimed, and what survived

The **customer lens** asked whether a gift note should be readable back by the person who wrote it.
It is — `GET /cart/` returns it — and the same fact is what makes it a leak question: the note rides
on every cart read, so anyone holding the `cart_token` reads it. That is the same exposure as the
rest of the basket and is answered by `GET_cart.md`'s ownership scenarios rather than duplicated
here.

The **UX lens** argued that clearing a note should not require sending `null`, since a client that
does not know the convention will send `""`. Dismissed: an empty string is a valid 500-character-
bounded note and is stored as one, which is a defensible reading of "the customer cleared the box".
Recorded because the next reader will ask the same question.

| #   | Given / When                                       | Then                                                                        | Class              |
| --- | -------------------------------------------------- | --------------------------------------------------------------------------- | ------------------ |
| S1  | `{ giftPackaging: true }`                          | 200; persisted on the row, and the next read agrees                         | happy + round-trip |
| S2  | a second input — packaging plus a note in one call | 200; both columns persisted                                                 | happy + round-trip |
| S3  | packaging turned back off                          | 200; the row says `false` — the off case is written, not ignored            | round-trip         |
| S4  | 🔴 packaging toggled on a priced basket            | the money block reports it; `total = subtotal + charges`                    | happy              |
| S5  | 🔴 a later call that omits `note` entirely         | the existing note **survives** — `undefined` is not a clear                 | round-trip         |
| S6  | 🔴 an explicit `note: null`                        | 200; the note is cleared on the row                                         | round-trip         |
| S7  | a Persian note with an emoji                       | 200; identical on the row and on the next read — no truncation, no mangling | validation         |
| S8  | a note of exactly 500, then 501                    | 200, then 400 naming `note`; the refusal wrote nothing                      | validation         |
| S9  | a body with no `giftPackaging`                     | 400 naming `giftPackaging`; nothing written                                 | validation         |
| S10 | a non-boolean flag, then an undeclared `ribbon`    | 400 both times; nothing written                                             | validation         |
| S11 | 🔴 two baskets each setting their own note         | each keeps its own; two rows                                                | ownership          |
| S12 | 🔴 the `cart` feature switched off                 | 404; the refusal wrote nothing                                              | feature-gate       |

**Not applicable:** `unauth`/`forbidden` (public), `notfound` (no id in the path — the cart is the
cookie's), `conflict` (last write wins; the toggle is not unique-keyed), `list`, `locale`
(`note` is the customer's own text and is never translated), `pii` (the response is a cart —
`GET_cart.md` S11/S12), `ratelimit` — every endpoint here is rate-limited by the `public-unauthenticated` tier (100/minute, keyed by IP, `src/config/rate-limit-tiers.ts`); none declares a bespoke limit and none is in `METERED_ENDPOINTS`. Not asserted by exhausting it: the limiter's state is not reset between tests the way the database is, so 101 requests would leave every later scenario in the file sharing a spent allowance.
