---
id: POST /me/orders/attach
auth: user
feature: "—"
test: test/endpoint/orders/attach.test.ts
dependsOn:
  - POST /checkout/
settings:
  - "rate limit: 10 / 10 minutes, bespoke, by IP"
  - "failure budget: 10 / hour per phone, shared with POST /orders/lookup/phone"
i18n: per-locale
notes: "🔒 A phone is given out again, so an order placed with one never joins an account by itself: its number is asked too, and every miss is one 404."
perf:
  notBenchable: "rate-limited to 10 / 10 minutes by design — a load test would measure the limiter"
---

# POST /me/orders/attach — scenarios

- **Auth:** user · **Test:** `test/endpoint/orders/attach.test.ts`

A guest order placed with an email becomes the account's by itself once the address is proved
(F-262). One placed with a phone (`checkout_guest_contact`, #68) does not: mobile numbers are
reassigned, and the next holder would find the last one's orders, with their address. The buyer
names the order as well, and the account's **confirmed** phone must be the one the order was
**placed** with. The phone on its delivery address does not count: it is printed on the parcel, and
may be somebody else's.

| #   | Given / When                                                                                                                       | Then                                                                            | Class              |
| --- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 the number of an order placed with the account's phone; the same again                                                          | 200 with the order, twice; the row is theirs and `GET /me/orders/{id}` opens it | happy + round-trip |
| S2  | 🔒 an unknown number, an order somebody has, another phone's, one whose delivery phone it is, an account with an unconfirmed phone | the one 404 `order.not_found`; no order moves                                   | ownership          |
| S3  | 🔒 ten misses for the phone at `POST /orders/lookup/phone`, then the right number here                                             | 404: one budget for both doors                                                  | ratelimit          |
| S4  | signed out; no `orderNumber`                                                                                                       | 401; 400                                                                        | unauth, validation |

**Not applicable:** `forbidden` (no capability), `conflict` (the write moves an order nobody owns, or
nothing), `list`, `feature-gate`.
