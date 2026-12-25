---
id: POST /inventory/waitlist
auth: public
feature: "—"
test: test/endpoint/inventory/waitlist.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "202 rather than 201, because whether a row was created is exactly what this must not disclose. Consent is a required literal true."
---

# POST /inventory/waitlist — scenarios

- **Auth:** public · **Permission:** none · **Rate limit:** bespoke, 10/minute keyed by address
- **Test:** `test/endpoint/inventory/waitlist.test.ts`

## 🔴 The status code is the security decision

**202, not 201.** A create returns 201 and a 201 says a row was made; whether an address is already on a
waitlist is exactly what this endpoint must not tell the person asking, because anybody can ask about
anybody's address. So the answer is the same three bytes whether the join created a row, found one
already there, or revived one that had unsubscribed. S4 asserts the three responses are identical and
then reads the DATABASE to show the three cases really were different — which is the only way to state
"indistinguishable" as something other than "the test only looked at one case".

## Consent is a literal `true`, not a boolean

`consent: { type: "boolean", const: true }`. Sending `false` is a 400 rather than a join without consent,
because the row IS the consent record: a subscription nobody can later justify holding is worse than no
subscription. S6 asserts both halves — `false` refused, and the field missing refused — since a schema
that merely required a boolean would accept the first.

## An unknown unit IS a 404, and that is reasoned rather than sloppy

The service says so: unit ids are not guessable and the caller had to get one from a product page. So
this endpoint, unlike its serial-verification neighbour, may say "no such thing" without becoming an
oracle. Worth writing down precisely because the sibling endpoint's whole design is the opposite
decision, and a reader moving between them should see that the difference is deliberate.

## What a product id and a unit id each reach (F-453, F-627)

`productEntryId` names a published product. A plain product's own unit is minted by the first join when
nobody has stocked it yet (S15), as the first sale mints it. A product sold by variant has no unit of its
own, so the product-id path refuses it with the same 404 as no product (S16); a variant is joined by its
own `productUnitId`, which works for any live unit of a published product. A waitlist per variant is
therefore built; it is reached by the unit id, not the product's.

## The locale is resolved, not read off the request

`resolveRequestLocale(request)` rather than `request.localeCode` — the locale plugin fills that in an
`onSend` hook which has not run yet, so reading it stored `undefined` and every waiting visitor was told
in the instance default (#685). S7 asserts the stored locale follows the request's `Accept-Language`,
which is the assertion that failed before the fix and is the reason the route has a comment.

## 🔴 The signed-in caller was read and was never there — fixed in W6.27 (#1039)

The handler passed `userId: request.user?.userId ?? null`, and this route file registered no `onRequest`
hook — so `request.user` was always undefined and the line was dead. Every other public route that wants
an optional identity registers `fastify.authenticateOptional`; this one did not.
`StockWaitlistEntry.userId` was therefore never set from the only path a customer uses, while the column,
its relation and the code all read as though the linkage worked.

**The hook is per-route, on the two handlers that read an identity** (AC3). `verify` and `unsubscribe`
never read one, and a file-level `addHook` would decode a session on two more public handlers for
nothing.

🔴 **And the handlers now read `request.authUserId`, not `request.user.userId`.** They are not the same
value: the first is what `authenticateOptional` DECIDED, and it excludes a 2FA challenge token and a
deactivated or deleted account, both of which the guard downgrades to a guest. Adding the hook and
keeping the payload read would have linked a user the system had switched off — and every scenario here
except S2d would still have been green. That is what S2d is for.

**The account does not overwrite the address** (S2c). Somebody may put a gift on a waitlist, or use a
work address for one thing and a personal one for another: the identity says WHO asked, the address says
where to write, and they stay independent.

**An expired or rotten token is a guest, not a 401** (S2b) — that is what `authenticateOptional` means,
and it is the regression this change could have introduced.

## The mail it promises — F-218, F-219

A join is a promise to be told. Two things kept it from being kept:

- **Told once, never again.** Rejoining after leaving clears the earlier notification on purpose,
  but the delivery key was the place alone (`waitlist:<id>`), so the second mail had the first one's
  key and the delivery layer dropped it as a repeat. The key now carries the moment the sweep told
  them; one sweep is still one mail (`test/integration/waitlist-restock.test.ts`, "F-218").
- **Two broken links.** The shop link's address was the site's NAME, and the unsubscribe link a path
  with no host. The mail now carries `shopUrl` (the storefront the unit's organisation answers on)
  and `leaveUrl` (this API's own unsubscribe route), both absolute; the test follows the second and
  sees the row unsubscribed ("F-219"). A template an operator customised before keeps its own text,
  and can use the two new variables.

## Not applicable

`unauth` and `forbidden` (public by design), `conflict` (a repeat join is deliberately a 202, not a 409 —
S4), `list`, `ownership`, `round-trip` in the response (the 202 says nothing; the round-trip is asserted
against the row), `feature-gate`.

| #   | Given / When                                                    | Then                                                                                    | Class               |
| --- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------- |
| S1  | a real unit, a new address, `consent: true`                     | 202 `{ ok: true }`; a row with the address lower-cased and an unsubscribe token         | happy · round-trip  |
| S2  | a signed-in caller, then a guest                                | 202 both times; the first row carries their `userId`, the second `null` (#1039)         | round-trip          |
| S2b | a rotten session cookie                                         | 202 and an anonymous row — optional means optional, not 401                             | round-trip          |
| S2c | a signed-in caller typing somebody else's address               | 202; the row keeps the address they typed AND their `userId`                            | round-trip          |
| S2d | 🔴 a DEACTIVATED account's token                                | 202 and an anonymous row — `authUserId` is the guard's answer, not the token's          | security            |
| S3  | the same address in a different case, with spaces               | 202; one row, not two — the address is trimmed and lower-cased before the unique key    | edge · round-trip   |
| S4  | a new address · one already waiting · one that had unsubscribed | three identical 202 bodies, and three different database outcomes underneath            | happy · security    |
| S5  | a unit id that does not exist                                   | 404 — reasoned, because unit ids are not guessable and came from a product page         | notfound            |
| S6  | `consent: false` · `consent` missing · an unknown key           | 400 `REQUEST_VALIDATION` naming the field in each case                                  | validation          |
| S7  | `Accept-Language: fa` on the join                               | the row stores `fa`, so the back-in-stock message is sent in the language they asked in | round-trip · locale |
| S8  | a malformed address                                             | 400 naming `email` — the format is validated, not stored and discovered later           | validation          |
| S9  | 11 joins from one address inside a minute                       | the 11th is 429 `RATE_LIMITED` in the standard envelope                                 | ratelimit           |
| S11 | a published product's id                                        | 202; the row is on that product's own unit                                              | happy · round-trip  |
| S15 | 🔴 a published product with no unit minted yet                  | 202; its implicit unit is minted and the row is on it (**F-453**)                       | round-trip          |
| S16 | a product whose units are all variants, named by its product id | 404, nothing minted, nothing written (**F-627**)                                        | notfound            |
| S10 | any 202 body read as raw text                                   | `{"ok":true}` and nothing else — no id, no token, no count                              | pii                 |

## 🔴 S4 is two assertions that have to be in one test

Asserting the three responses are identical proves nothing on its own — three calls that all failed the
same way are also identical. Asserting the three database outcomes differ proves the cases were really
different but says nothing about what the caller learned. The claim is the CONJUNCTION, so splitting it
into two tests would leave each of them true and the property unproved.

## Signed in, without an address

A signed-in caller may leave `email` out. The account's own address is taken; an account made by a phone number, which
has none, waits as the account (email null, one row per account and unit by a partial unique index) and is told by text
and inbox. A guest without `email` is 422 `inventory.waitlist_email_required`, nothing written. `consent: true` is still
required of everybody: the row is the consent record. Pinned in `test/endpoint/inventory/waitlist-account.test.ts`.
