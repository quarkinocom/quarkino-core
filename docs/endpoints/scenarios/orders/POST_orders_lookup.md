---
id: POST /orders/lookup
auth: public
feature: "—"
test: test/endpoint/orders/lookup.test.ts
dependsOn:
  - GET /me/orders/{id}
settings:
  - "rate limit: 10 / 10 minutes, bespoke, by IP"
  - auth_default_calling_code
i18n: per-locale
notes: "🔴 The two refusals are compared byte for byte. The order number carries five random characters since #875, so the pair is no longer an address plus an index."
perf:
  notBenchable: "rate-limited to 10 / 10 minutes by design — a load test would measure the limiter"
---

# POST /orders/lookup — scenarios

- **Auth:** public · **Test:** `test/endpoint/orders/lookup.test.ts`
- **Bundle AC 3:** requires the documented order number plus its email (or, since the phone
  lookup, the phone on its delivery address), is rate-limited, and does not confirm the existence
  of an order for a mismatched email or phone.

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

**Fixed in #875** by putting the entropy in the number: `<prefix><year>-<ordinal>-<5 random>`. The
ordinal stays consecutive, because operators read these as a sequence; the whole number is what names
an order, and it cannot be derived from a neighbour's. The alphabet has no `I`, `L`, `O`, `U`, `0` or
`1`, because these numbers are dictated over telephones.

S9 asserts both halves and drives the property rather than arguing it: take one order number, walk its
ordinal to a neighbour's, and the door does not open — even offering that neighbour's own address,
which is the strongest form of the guess.

🔴 S9's previous assertion survived the change it existed to detect. It read the LAST hyphen-separated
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

## Why this endpoint's budget can be spent and others cannot

The `POST /me/push-devices` document explains that exhausting a limiter in a test leaves every later
scenario sharing the remainder, because the limiter's state is not reset between tests the way the
database is. That is true here too — and this endpoint is keyed by **IP**, so a fresh
`remoteAddress` per scenario is a fresh budget. S7 spends one deliberately, and then proves the
isolation by succeeding from a different address immediately afterwards.

That second half matters on its own: a limiter keyed by the order **number** would be a
denial-of-service against whoever is looking up that order.

## By number and phone

A shop where people sign in by phone has buyers who never read an email. They prove the order with
the phone on its delivery address instead, beside the same order number: the number stays the
factor nobody can derive, and the phone takes the email's place. Exactly one of the two is sent.
The phone is compared as a number, not as text: the stored and the typed one are both completed to
E.164 with the instance's default calling code (`auth_default_calling_code`), else compared in the
loose lookup form sign-in uses. Every way of not matching is the one 404 the email door gives,
including a phone that has no orders anywhere and an order with no delivery address, and the phone
door spends the same per-address budget (P1, P3, P5).

### 🔒 A phone proves less, so it is answered less

The phone is printed on the parcel label beside the order number, and order numbers run in
sequence, so whoever holds the label, or guesses a neighbour's number, holds the pair. A phone proof
is answered `PhoneProofOrder`, an allow-list of its own (`PHONE_PROOF_ORDER_FIELDS` in
`customer-order.fields.ts`, read by its schema and its mapper), and never the customer's order with
fields deleted. It carries the status, the shipping and delivery fields and the lines' titles,
quantities and pictures, beside the same tracker. It leaves out the order's `id`, `email`,
`shipTo`, `invoiceNumber`, `consentMethod`, `agreedTerms`, `couponCode`, `walletAppliedCents`,
`lastPayment`, the buyer's note to the courier (`deliveryRequest`, which may hold a door code), and
every price and total, on the order and on each line (P8). The email proof answers the customer's
order as before (P9).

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

| #    | Given / When                                                                                                    | Then                                                                                                                                            | Class      |
| ---- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1   | the matching number and email                                                                                   | 200 with the order **and** its tracker; `private, no-store`                                                                                     | happy      |
| S2   | 🔴 a signed-in customer's order, looked up with no cookie                                                       | 200 including the full `shipTo` — the pair is the whole authorisation (#875)                                                                    | happy      |
| S3   | 🔴 a wrong email, then a number that does not exist                                                             | 404 both; the bodies **and** `content-length` are identical (AC 3)                                                                              | notfound   |
| S4   | the number padded with spaces, the email in the wrong case                                                      | 200 — trimmed and compared case-insensitively                                                                                                   | happy      |
| S5   | each field missing, then a malformed email, then an empty number                                                | 400 `REQUEST_VALIDATION` each time, naming the field                                                                                            | validation |
| S6   | an undeclared field in the body                                                                                 | 400 naming it — refused, not ignored                                                                                                            | validation |
| S7   | 🔴 eleven attempts from one address                                                                             | ten 200s then a 429; a different address is still served (AC 3)                                                                                 | ratelimit  |
| S8   | a `draft` order's number and its email                                                                          | 404 — an operator's half-built order is not reachable                                                                                           | notfound   |
| S9   | 🔴 three orders placed in a row                                                                                 | their numbers are consecutive — the second factor is the email or phone (#875)                                                                  | ownership  |
| S10  | an order with a payment intent and a blunt operator note                                                        | no payment secret; the operator's words appear nowhere; no `events`                                                                             | pii        |
| S10b | 🔴 an order carrying an operator's id and a written reason on each of the six columns and on a line (**F-065**) | 200; none of the six keys, and no `reason` or `overrideReason` on any line (the order is an allow-list)                                         | pii        |
| S11  | a failed lookup, twice                                                                                          | nothing is written — no event, no claim                                                                                                         | round-trip |
| S12  | a successful lookup                                                                                             | nothing is written                                                                                                                              | round-trip |
| S13  | 🔴 a stored `shipTo` carrying two keys beside the address                                                       | the address answers with its own keys only; neither extra reaches the wire (#1096)                                                              | pii        |
| P1   | 🔴 a wrong phone, an unknown number with the right phone, a phone with no orders, a wrong email                 | 404 all four, status, body, `content-length` and `cache-control` equal; the right pair is 200                                                   | notfound   |
| P2   | the stored phone in national form, typed with spaces, `00`, Persian digits, a dash                              | 200 each, with the instance's calling code                                                                                                      | happy      |
| P3   | a pickup order (no delivery address), a draft                                                                   | the same 404 as an unknown number                                                                                                               | notfound   |
| P4   | both `email` and `phone`, neither, a phone of 33 characters, a word for a phone                                 | 400, 400, 400 naming `phone`; the word is the ordinary 404                                                                                      | validation |
| P5   | 🔴 five by email, then six by phone, from one address                                                           | the eleventh is 429: one budget for both doors                                                                                                  | ratelimit  |
| P7   | 🔴 an order whose stored phone is `n/a`, looked up with `n/a`, `nope`, `-`, `12`                                | the same 404 as an unknown number: a key needs six digits on both sides                                                                         | notfound   |
| P8   | 🔴 the right number and phone                                                                                   | 200 `PhoneProofOrder`: exactly its 18 keys, each line exactly `title`, `quantity`, `image`; no address, email, id or money anywhere in the body | pii        |
| P9   | the right number and email                                                                                      | 200 the customer's order, with `id`, `email`, `shipTo`, the totals and the line prices                                                          | happy      |
| P6   | a failed phone lookup                                                                                           | nothing is written                                                                                                                              | round-trip |

**Not applicable:** `unauth` (the endpoint is public by design — S3 is the refusal that matters),
`forbidden` (no capability to lack), `conflict` and `list` (a single read), `feature-gate` (not
gated). `locale` is exercised indirectly: the tracker's labels are rendered from the message
catalogue rather than from stored text, which S10 asserts by planting an operator's note and
requiring it not to appear.
