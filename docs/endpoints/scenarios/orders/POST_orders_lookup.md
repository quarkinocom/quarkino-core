---
id: POST /orders/lookup
auth: public
feature: "—"
test: test/endpoint/orders/lookup.test.ts
dependsOn:
  - GET /me/orders/{id}
settings:
  - "rate limit: 10 / 10 minutes, bespoke, by IP, shared with POST /orders/lookup/phone"
  - "failure budget: 30 / hour per email, keyed digest, in Redis"
i18n: per-locale
notes: "🔴 The two refusals are compared byte for byte. The order number is eight random digits (#364), or a running count with five random characters (#875), so the pair is no longer an address plus an index."
perf:
  notBenchable: "rate-limited to 10 / 10 minutes by design — a load test would measure the limiter"
---

# POST /orders/lookup — scenarios

- **Auth:** public · **Test:** `test/endpoint/orders/lookup.test.ts`
- **Bundle AC 3:** requires the documented order-number-plus-email pair, is rate-limited, and does
  not confirm the existence of an order for a mismatched email.
- **Beside it:** `POST /orders/lookup/phone`, the same lookup by the phone on the delivery address,
  answered less (its own document).

## What this endpoint is for

A guest has no session, so this is the only way they ever see their order. It is a POST specifically
so an email address never travels in a URL or a query string, and D50.21 explains why the tracker
travels **inside** the response rather than living on its own endpoint: a guest tracker endpoint would
need both values to authorise the read, so it would be a GET with an email in the query — which the
house rule forbids — or a second POST that re-authenticates on every poll.

That decision is also why removing `events` from the customer projection did not take anything from
guests. Without the tracker in this response they would have been left with strictly less than they
had before.

## 🔴 The oracle test is a comparison, not two assertions

AC 3 asks that a mismatched email not confirm whether an order exists. Two separate `expect(404)`
assertions pass against a system that answers "no such order" to one caller and "that email does not
match" to the other — which is exactly the oracle the criterion is about.

S3 compares the two responses body to body **and** compares `content-length`, because a differing
length is the same oracle wearing different clothes. Both refusals come from one `NotFoundError` in
`loadGuestOrder`, which is what makes them identical; the sabotage pass removed the email comparison
and S3 went red on its own.

## What the pair is actually worth

The design is tokenless by decision — M6 T6.7 says so in those words — and the route's own comment
says it is "rate-limited to blunt enumeration". Both are stated, considered choices, and the
implementation matches them. What was nowhere written down was the entropy of the second factor:

```ts
const count = await tx.order.count({ where: { orderNumber: { startsWith: prefix } } });
return `${prefix}${String(count + 1).padStart(6, "0")}`;
```

Order numbers were a running count, so the pair was not two secrets — it was an address that is not
secret plus an INDEX that is not secret. The rate limit bounds how fast a range is walked rather than
making it unreachable, and a hit returns the recipient's name, the **full delivery address**, the line
items and the timeline.

**Since #364** a number is eight random digits, 9 x 10^7 of them, unless the shop sets `order_number_format` to
`sequence`. A guess has to name one order together with its email: thirty failures an hour against one email is
262,800 tries a year, a chance of about 0.3% at one order, and ten per ten minutes from one address before that. The
limits hold as they were. S9 tries a neighbour's number; S9b types the number in Persian and Arabic digits with
spaces around it. What follows is the `sequence` form, which S9c holds.

**Fixed in #875** by putting the entropy in the number: `<prefix><year>-<ordinal>-<5 random>`. The
ordinal stays consecutive, because operators read these as a sequence; the whole number is what names
an order, and it cannot be derived from a neighbour's. The alphabet has no `I`, `L`, `O`, `U`, `0` or
`1`, because these numbers are dictated over telephones.

S9c asserts both halves and drives the property rather than arguing it: take one order number, walk its
ordinal to a neighbour's, and the door does not open — even offering that neighbour's own address,
which is the strongest form of the guess.

🔴 Its previous assertion survived the change it existed to detect. It read the LAST hyphen-separated
segment as the ordinal; with the new format that segment is the random suffix, `Number("K4QF2")` is
`NaN`, and `expect(NaN).toBe(NaN + 1)` passes, because `Object.is(NaN, NaN)` is true. It now reads the
second-to-last segment, and the scenario says so.

S2 records the other half: a **signed-in** customer's order answers through this same public door.
Having an account does not put an order behind the session.

This was the same shape as #862 — an authorisation argument sound about its own reasoning and silent
about the distribution of the values it rests on. Both are now answered, and §9.9/§9.10 of
`docs/milestones/wave4-identity.md` record that they agree: acting on an order needs the cart token,
reading one needs the whole number, and an email address authenticates nobody.

## What the customer's order carries is an allow-list — F-065

`customerOrderSchema` was the operator's order minus `events`, so every field the operator's desk added
reached the buyer, and a guest looking an order up by number and address. The customer's order is now the
list written out in `src/models/order/customer-order.fields.ts`, read by both the schema and the mapper.
It no longer carries `closedByAdminId`, `createdByAdminId`, `priceLockedBy`, `referrerUserId`,
`manualDiscountReason` or `suppressionReason`, and a line no longer carries `reason` or `overrideReason`.
A field added to the order reaches the customer only by being named in that list. S10b plants an operator's id and a written reason on every one of those columns and asserts none of the keys is in the body (`test/endpoint/orders/lookup.test.ts`, "S10b 200 🔒 — no operator's id and no operator's written reason (F-065)").

The order carries its `refunds`, as `GET /me/orders/{id}` describes them: an allow-list of its own,
never a gateway reference or an operator's id or words (`refunds.test.ts` R1, R6).

## Why this endpoint's budget can be spent and others cannot

The `POST /me/push-devices` document explains that exhausting a limiter in a test leaves every later
scenario sharing the remainder, because the limiter's state is not reset between tests the way the
database is. That is true here too — and this endpoint is keyed by **IP**, so a fresh
`remoteAddress` per scenario is a fresh budget. S7 spends one deliberately, and then proves the
isolation by succeeding from a different address immediately afterwards.

That second half matters on its own: a limiter keyed by the order **number** would be a
denial-of-service against whoever is looking up that order.

The ten per address are **shared with `POST /orders/lookup/phone`**: a route's own limit counts in a
store of that route's alone, so on its own it would give an address ten tries on each door. One
limiter, made once in `orderLookupRoutes` and called by both routes, holds the address's count for
both (P5).

## 🔒 Thirty failed tries per email, per hour

The budget per address does not stop someone with many addresses walking order numbers against one
email. So each email has thirty failed tries per hour from any address (`guest-lookup-budget.ts`); the
phone door's number is ten, because a phone is printed on the parcel label and an email is not. Past
them every try with that email, **the right pair included**, is the same 404 as a miss until the hour
ends: a budget that still let the right pair through would stop no one, since wrong pairs are refused
anyway. Only failures count: each try takes a hit before the order is read, atomically, and a match
gives it back, so a right pair costs nothing. The key is an HMAC of the lower-cased email, keyed with
the instance's `address_hash_key` under a context of its own, never the email in the clear (B5, B6).

A spent budget reads as "not found", and that is all a storefront sees; on any not-found it can offer
the phone form or signing in. The phone door keeps its own budget, so spending the email's leaves it
open (B5). Someone who knows a buyer's email can spend that buyer's budget for an hour; the phone door
and signing in stay open to the buyer.

## What the lenses produced

- **The security lens** asked about a timing oracle — `loadGuestOrder` returns early for an unknown
  number and compares the email for a known one. Real in principle, not measurable through
  `app.inject`, and dominated by the enumeration property above. Dismissed and recorded.
- **The customer lens** asked whether a retyped address should fail on capitalisation. It does not:
  the number is trimmed and the email compared lowercase (S4). Worth a scenario because the failure
  would look exactly like a lost order.
- **The operator lens** asked whether a refused lookup should be recorded, for support. It writes
  nothing (S11), which is the right default for an unauthenticated endpoint — a row per attempt is an
  unbounded table keyed by a stranger's input.

| #    | Given / When                                                                                                    | Then                                                                                                    | Class      |
| ---- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------- |
| S1   | the matching number and email                                                                                   | 200 with the order **and** its tracker; `private, no-store`                                             | happy      |
| S2   | 🔴 a signed-in customer's order, looked up with no cookie                                                       | 200 including the full `shipTo` — the pair is the whole authorisation (#875)                            | happy      |
| S3   | 🔴 a wrong email, then a number that does not exist                                                             | 404 both; the bodies **and** `content-length` are identical (AC 3)                                      | notfound   |
| S4   | the number padded with spaces, the email in the wrong case                                                      | 200 — trimmed and compared case-insensitively                                                           | happy      |
| S5   | each field missing, then a malformed email, then an empty number                                                | 400 `REQUEST_VALIDATION` each time, naming the field                                                    | validation |
| S6   | an undeclared field in the body                                                                                 | 400 naming it — refused, not ignored                                                                    | validation |
| S7   | 🔴 eleven attempts from one address                                                                             | ten 200s then a 429; a different address is still served (AC 3)                                         | ratelimit  |
| S8   | a `draft` order's number and its email                                                                          | 404 — an operator's half-built order is not reachable                                                   | notfound   |
| S9   | 🔴 the number before and after a neighbour's, with the right email (#364)                                       | 404 each; the number itself is 200                                                                      | ownership  |
| S9b  | 🔴 the number in Persian and in Arabic digits, with spaces, by email and by phone                               | 200 each                                                                                                | happy      |
| S9c  | `order_number_format` is `sequence`; two orders in a row (#875)                                                 | the counts are consecutive, and the neighbour's count with one's own suffix is 404                      | ownership  |
| S10  | an order with a payment intent and a blunt operator note                                                        | no payment secret; the operator's words appear nowhere; no `events`                                     | pii        |
| S10b | 🔴 an order carrying an operator's id and a written reason on each of the six columns and on a line (**F-065**) | 200; none of the six keys, and no `reason` or `overrideReason` on any line (the order is an allow-list) | pii        |
| S11  | a failed lookup, twice                                                                                          | nothing is written — no event, no claim                                                                 | round-trip |
| S12  | a successful lookup                                                                                             | nothing is written                                                                                      | round-trip |
| S13  | 🔴 a stored `shipTo` carrying two keys beside the address                                                       | the address answers with its own keys only; neither extra reaches the wire (#1096)                      | pii        |
| P4   | a `phone` in the body, with or without an email; neither                                                        | 400 each: the body is main's, an email and nothing else                                                 | validation |
| P5   | 🔴 five here, then six at `POST /orders/lookup/phone`, from one address                                         | the eleventh is 429: one budget per address for both routes                                             | ratelimit  |
| P9   | the right number and email                                                                                      | 200 the customer's order, with `id`, `email`, `shipTo`, the totals and the line prices                  | happy      |
| B5   | 🔴 twenty-nine misses on one email in another case, the right email, one more miss, the right email             | 200, then 404 byte for byte a miss; the phone door for the same order is 200                            | ratelimit  |
| B6   | a miss by email and one by phone                                                                                | two Redis keys, each a 64-hex digest; no email or phone in them                                         | pii        |

**Not applicable:** `unauth` (the endpoint is public by design — S3 is the refusal that matters),
`forbidden` (no capability to lack), `conflict` and `list` (a single read), `feature-gate` (not
gated). `locale` is exercised indirectly: the tracker's labels are rendered from the message
catalogue rather than from stored text, which S10 asserts by planting an operator's note and
requiring it not to appear.
