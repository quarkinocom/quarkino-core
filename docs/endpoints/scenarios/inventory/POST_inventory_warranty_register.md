---
id: POST /inventory/warranty/register
auth: public
feature: "—"
test: test/endpoint/inventory/verification.test.ts
dependsOn: []
settings:
  - warranty_months
i18n: n/a
notes: "The order reference is what stops it being a lookup service. Four different failures give one refusal, and the budget is per serial PREFIX rather than per address."
---

# POST /inventory/warranty/register — scenarios

- **Auth:** public · **Permission:** none · **Rate limit:** bespoke, 10 per 10 minutes by address, plus a per-serial-prefix budget in the service
- **Test:** `test/endpoint/inventory/verification.test.ts`

## 🔴 The order reference is the security decision, and it is in the contract

Registering on a serial alone would be a serial oracle with a warranty attached: anybody could walk the
numbering space and be told, one success at a time, which pieces a shop has sold. So the body requires
`orderReference` as well, and the piece must have been **sold on that order** — not merely exist and not
merely appear on some paid order. Without that last check the order number would be a password shared by
everything in one delivery, and worse, any paid order's number would unlock any serial in the shop.

## Four failures, one refusal

A serial that does not exist, one on no paid order, one not sold on THAT order, and one somebody else has
already registered all produce the same `ValidationError`. Two distinguishable messages would be a lookup
service with extra steps. S6 asserts the four against each other, for the reason the sibling verification
endpoint's uniform 404 is asserted that way: the property is sameness, and comparing each to a literal
would stay green while all four drifted together.

The one case that is NOT a refusal is the same buyer registering twice: that returns the existing cover,
because a second submission of a form is not an attack and a 409 would send a real customer to support.
It is distinguishable from the others by design, and it is distinguishable only to somebody who already
knows the registered address.

## The budget is per serial PREFIX, and that is the interesting bound

The route's address limit is the outer bound. The one that matters is `warranty:prefix:<org>:<prefix>` in
the service, because the attack is BREADTH across a numbering space rather than depth on one serial — a
hundred serials tried once each defeats a per-serial limit entirely and defeats a per-address limit only
until the attacker has a hundred addresses.

It is consulted **before anything is looked up**, and the comment says why: a limiter consulted after the
lookup is a limiter that has already answered the question it exists to refuse. It is also `failClosed`,
so a limiter that cannot reach its store refuses rather than waves through.

## 🔴 The address must be the order's, or the caller must be its account — F-072

The order reference said which order, not whose. Anyone holding a serial and an order number could
register the cover under an address of their own choosing. The email must now be the one the order was
placed with (compared case-insensitively), **or** the caller must be signed in as the account that placed
the order, which is how a gift is registered under the recipient's address (S2c). Anything else is the
same 422 refusal an unknown serial gets, so the check adds no new answer to tell apart. Tests: "S5b 422
🔒 — an address that is not the order's is refused like an unknown serial; the order's own account may
name another (F-072)" in `test/endpoint/inventory/verification.test.ts`, and "🔒 refuses an address that
is not the order's, identically to an unknown serial (F-072)" in
`test/integration/warranty-registration.test.ts`.

## Cover runs from the order's payment date

Not from the registration. Registering late does not extend the cover, which is the whole reason the
start date is read from the order rather than taken as `now` — otherwise a customer who registers a year
after buying gets a year more warranty than one who registered on the day.

## The signed-in caller was read and was never there — fixed in W6.27 (#1039)

Same shape as the waitlist join, and the same issue: the handler passed `userId: request.user?.userId ??
null` on a route with no `authenticateOptional` hook, so `WarrantyRegistration.userId` was never set from
the public path. The privacy export already worked around it by matching on the address as well
(`OR: [{ userId }, { email }]`, with a comment saying a guest checkout has no user), so nothing was
broken — what was wrong is that the line read as though the registration was attributed to an account.

The repair is the same, and so are its two subtleties: the hook is registered per-route rather than for
the file, and the handler reads **`request.authUserId`** — what the guard decided — rather than
`request.user.userId`, which is whatever the token said and includes a deactivated account the guard
downgraded to a guest (S2d).

**The account does not overwrite the address** (S2c): registering a warranty for a gift is an ordinary
thing to do, and the person to write to is not always the person signed in.

## Not applicable

`unauth` and `forbidden` (public), `list`, `notfound` (deliberately absent — every miss is the uniform
422), `ownership` (the order reference is the authorisation), `feature-gate`, `locale`.

| #   | Given / When                                                                                                                      | Then                                                                                            | Class                 |
| --- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------- |
| S1  | a serial sold on a paid order, that order's number, an address                                                                    | 201 with the serial, the cover window and its length in months                                  | happy · round-trip    |
| S2  | the same, then the row read back                                                                                                  | one `WarrantyRegistration` naming the item, the address and the window                          | round-trip            |
| S2b | 🔴 a signed-in buyer, then a guest                                                                                                | 201 both times; the first row carries their `userId`, the second `null` (#1039)                 | round-trip            |
| S2c | 🔴 a rotten token, then a signed-in buyer typing the recipient's address                                                          | 201 and an anonymous row; then the typed address kept beside their `userId`                     | round-trip            |
| S2d | 🔴 a DEACTIVATED account's token                                                                                                  | 201 and an anonymous row — `authUserId` is the guard's answer, not the token's                  | security              |
| S3  | an order paid six months ago                                                                                                      | cover STARTS at the payment date, not at the registration — registering late does not extend it | happy                 |
| S4  | the same buyer registering a second time                                                                                          | 201 with the identical window — a resubmitted form is not an attack                             | conflict · happy      |
| S5  | a DIFFERENT address on an already-registered serial                                                                               | the uniform refusal — that somebody else registered it is not disclosed                         | security              |
| S5b | 🔴 a guest naming an address that is not the order's; then the order's own account, signed in, naming the recipient's (**F-072**) | 422, byte-identical to an unknown serial, and no row; then 201 with the typed address kept      | security              |
| S6  | an unknown serial · a serial on no paid order · one not on THAT order · one taken                                                 | four byte-identical 422 refusals                                                                | validation · security |
| S7  | a cancelled order, and an unpaid one                                                                                              | the uniform refusal — `paidAt` and `cancelledAt` are both in the query, not checked after       | validation            |
| S8  | `{}` · a malformed address · an unknown key · a 121-character serial                                                              | 400 `REQUEST_VALIDATION` naming the field in each case                                          | validation            |
| S9  | whitespace-only serial or reference                                                                                               | the uniform refusal — trimmed first, so a space is not a serial                                 | validation            |
| S10 | the same prefix tried past the service budget                                                                                     | the uniform refusal shape, from the limiter, before any lookup runs                             | ratelimit · security  |
| S11 | a 201 body read as raw text                                                                                                       | the four declared fields only — no item id, no order id, no cost, no buyer name                 | pii                   |

## 🔴 S10 cannot be asserted by its status code alone

The limiter's refusal and a wrong serial are deliberately the same `ValidationError`, so a test that only
looked at the status could not tell whether the budget fired or the serial was simply wrong. What
separates them is that the budget's refusal happens **before the lookup**, so the assertion is made
against a serial that WOULD have succeeded: exhaust the prefix budget, then submit a valid serial with
its real order and watch it be refused anyway. That is the only formulation that distinguishes the two.

**Round 2 of #8.** A double submit at the same moment is answered as a repeat: the same buyer gets the first's cover, anybody else the common refusal, never a `500` (F-471).
