---
id: POST /orders/lookup/phone
auth: public
feature: "—"
test: test/endpoint/orders/lookup.test.ts
dependsOn:
  - POST /orders/lookup
settings:
  - "rate limit: 10 / 10 minutes, bespoke, by IP, shared with POST /orders/lookup"
  - "failure budget: 10 / hour per phone, keyed digest, in Redis"
  - auth_default_calling_code
i18n: per-locale
notes: "🔒 A phone is on the parcel label beside a number that runs in sequence, so it is answered less: PhoneProofOrder, never the address, the email or any price."
perf:
  notBenchable: "rate-limited to 10 / 10 minutes by design, shared with POST /orders/lookup — a load test would measure the limiter"
---

# POST /orders/lookup/phone — scenarios

- **Auth:** public · **Test:** `test/endpoint/orders/lookup.test.ts`
- **Beside:** `POST /orders/lookup`, the same lookup by email. Read its document first: the oracle
  comparison, the entropy of the order number (#875) and the per-address budget are the same here.

## What this endpoint is for

A shop where people sign in by phone has buyers who never read an email. They prove the order with
the phone the order was placed with (#68), or the one on its delivery address, beside the same order number: the number stays the factor
nobody can derive, and the phone takes the email's place. It is a route of its own, not a second
shape of the email lookup's answer, so each route answers one plain object a client can be generated
from.

The phone is compared as a number, not as text: the stored and the typed one are both completed to
E.164 with the instance's default calling code (`auth_default_calling_code`), else compared in the
loose lookup form sign-in uses (P2). Every way of not matching is the one 404 the email door gives,
including a phone that has no orders anywhere and an order with no delivery address (P1, P3, P7).

## 🔒 A phone proves less, so it is answered less

The phone is printed on the parcel label beside the order number, and order numbers run in sequence,
so whoever holds the label, or guesses a neighbour's number, holds the pair. The answer is
`PhoneProofOrder`, an allow-list of its own (`PHONE_PROOF_ORDER_FIELDS` in `customer-order.fields.ts`,
read by its schema and its mapper), and never the customer's order with fields deleted. It carries the
status, the shipping and delivery fields and the lines' titles, quantities and pictures, beside the
same tracker. It leaves out the order's `id`, `email`, `shipTo`, `invoiceNumber`, `consentMethod`,
`agreedTerms`, `couponCode`, `walletAppliedCents`, `lastPayment`, the buyer's note to the courier
(`deliveryRequest`, which may hold a door code), and every price and total, on the order and on each
line (P8). It has no `refunds` either: those are amounts (`refunds.test.ts` R7).

## 🔒 Ten failed tries per phone, per hour

The ten tries per address per ten minutes are shared with the email door (P5), and they do not stop
someone with many addresses walking order numbers against one phone. So each phone has ten failed
tries per hour from any address (`guest-lookup-budget.ts`). Past them, every try with that phone,
**the right pair included**, is the same 404 as a miss until the hour ends: a budget that still let the
right pair through would stop no one, since wrong pairs are refused anyway (B1).

Only failures count. Each try takes a hit before the order is read, atomically, and a match gives it
back, so a right pair costs nothing (B2, B3) and misses arriving together cannot pass ten. The cost of
that: while more than ten tries on one phone are in flight, the right pair waits like the rest. The key
is an HMAC of the normalised phone (the comparison's own form, so `00`, spaces and Persian digits share
one budget, B4), keyed with the instance's `address_hash_key` under a context of its own, never the
phone in the clear (B6). A phone with fewer than six digits can match nothing and is not counted. When
Redis is unreachable the counter falls back to each instance's own window rather than closing guest
lookup for everyone.

A spent budget reads as "not found", and that is all a storefront sees; on any not-found it can offer
the email form or signing in. The person whose phone is being tried can still look the order up by its
email, which has a budget of its own (B1); the route's description says so.

| #   | Given / When                                                                                                          | Then                                                                                                                                            | Class      |
| --- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| P1  | 🔴 a wrong phone, an unknown number with the right phone, a phone with no orders, and a wrong email at the email door | 404 all four, status, body, `content-length` and `cache-control` equal; the right pair is 200                                                   | notfound   |
| P2  | the stored phone in national form, typed with spaces, `00`, Persian digits, a dash                                    | 200 each, with the instance's calling code                                                                                                      | happy      |
| P9  | 🔴 an order placed with this phone and no delivery address (`attach.test.ts`)                                         | 200, and the phone nowhere in the body                                                                                                          | happy      |
| P3  | a pickup order (no delivery address), a draft                                                                         | the same 404 as an unknown number                                                                                                               | notfound   |
| P4  | an `email` beside the phone, no phone, a phone of 33 characters, a word for a phone                                   | 400, 400 naming `phone`, 400 naming `phone`; the word is the ordinary 404                                                                       | validation |
| P5  | 🔴 five at the email door, then six here, from one address                                                            | the eleventh is 429: one budget per address for both routes                                                                                     | ratelimit  |
| P7  | 🔴 an order whose stored phone is `n/a`, looked up with `n/a`, `nope`, `-`, `12`                                      | the same 404 as an unknown number: a key needs six digits on both sides                                                                         | notfound   |
| P8  | 🔴 the right number and phone                                                                                         | 200 `PhoneProofOrder`: exactly its 18 keys, each line exactly `title`, `quantity`, `image`; no address, email, id or money anywhere in the body | pii        |
| B1  | 🔴 ten misses on one phone from ten addresses, fired together, then the right pair                                    | 404, byte for byte a miss on an untried phone; the same order by email is 200                                                                   | ratelimit  |
| B2  | nine misses, the right pair twice, one more miss, the right pair                                                      | 200, 200, then 404: the boundary, and a match counted once                                                                                      | ratelimit  |
| B3  | the right pair twelve times, then nine misses, then the right pair                                                    | 200 throughout: a right pair spends nothing                                                                                                     | ratelimit  |
| B4  | ten misses with the phone written five ways                                                                           | the right pair is 404: one budget, not five                                                                                                     | ratelimit  |
| B6  | a miss by phone and one by email                                                                                      | two Redis keys, each a 64-hex digest; no phone or email in them                                                                                 | pii        |
| P6  | a failed phone lookup                                                                                                 | nothing is written                                                                                                                              | round-trip |

**Not applicable:** `unauth` (public by design — P1 is the refusal that matters), `forbidden` (no
capability to lack), `conflict` and `list` (a single read), `feature-gate` (not gated). `locale` is
exercised by the tracker's labels, rendered from the message catalogue as at the email door.
