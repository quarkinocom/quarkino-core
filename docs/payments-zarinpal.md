# ZarinPal — the gateway reference for M62b T62.4 (#2)

**Chosen by the owner on 2026-09-04** as the second real payment provider, and therefore as the
experiment that tells us whether M29's provider seam is a seam or a hypothesis.

Source: the merchant's own integration document, supplied by the owner. This file is the reference
the implementing lane works from; it carries the protocol **and** the analysis of how it meets our
port, which is the part that is not in the vendor's document.

---

## The protocol, in three steps

### 1. Request — `POST https://payment.zarinpal.com/pg/v4/payment/request.json`

JSON in, JSON out. `Content-Type: application/json`, `Accept: application/json`.

| field                                      | type       | required | notes                                                       |
| ------------------------------------------ | ---------- | -------- | ----------------------------------------------------------- |
| `merchant_id`                              | string(36) | yes      | 🔒 a credential — the secret-box, never an env var          |
| `amount`                                   | integer    | yes      | see the currency trap below                                 |
| `currency`                                 | string     | no       | `IRR` (rials) or `IRT` (tomans)                             |
| `description`                              | string     | yes      | ≤ 500 characters, or `-9`                                   |
| `callback_url`                             | string     | yes      | its **domain must match the registered terminal**, or `-14` |
| `referrer_id`                              | string     | no       |                                                             |
| `metadata.mobile` / `.email` / `.order_id` | string     | no       |                                                             |

The gateway wants `callback_url` in each request, and the core always sends one. The payment method's own
`callback_url` is optional: left empty, this instance's `/payments/return/zarinpal` is sent (#349).

Success returns `data.code = 100`, `data.authority` (36 chars, starts with `A`), `data.fee_type`,
`data.fee`.

### 2. Redirect — `https://payment.zarinpal.com/pg/StartPay/{authority}`

The customer completes the payment at ZarinPal. Nothing of ours runs.

### 3. Return, then verify

The customer comes back to `callback_url` with **`Authority` and `Status` in the query string**, where
`Status` is `OK` or `NOK`. **`Status=OK` is not a payment.** Only then:

`POST https://payment.zarinpal.com/pg/v4/payment/verify.json` with `merchant_id`, `amount`,
`authority`. Success returns `code`, `ref_id`, `card_pan`, `card_hash`, `fee_type`, `fee`.

### Inquiry

`POST https://payment.zarinpal.com/pg/v4/payment/inquiry.json` with `merchant_id` and `authority`
answers `data.status`: `PAID` (paid, not verified yet), `VERIFIED`, `IN_BANK`, `FAILED` or `REVERSED`
([documentation](https://www.zarinpal.com/docs/paymentGateway/otherMethods/Inquiry.html), read
2026-12-26, which says it must never be used to verify). The scheduled re-check (#338) asks it about a
payer who never came back:

| `status`             | what the re-check does                                            |
| -------------------- | ----------------------------------------------------------------- |
| `PAID`, `VERIFIED`   | `verify.json` with our amount: `100` or `101` settles the attempt |
| `IN_BANK`            | nothing yet; still so when the window ends, an operator is told   |
| `FAILED`, `REVERSED` | not paid: the attempt is `FAILED` when its window ends            |
| error `-54`          | the authority is not known: nothing is settled                    |
| anything else        | no answer: asked again on the next run                            |

### Sandbox

Swap the host: `payment.zarinpal.com` → `sandbox.zarinpal.com`. **Any UUID works as `merchant_id`**,
and sandbox authorities start with `S` instead of `A`. **No merchant account is needed to build and
test this** — which removes what M62b listed as an entry criterion for this task.

---

## How it meets `PaymentProvider` — and the one place it does not

`src/services/payments/providers/types.ts`.

| port member        | ZarinPal                                                                                                                                                                                      |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `startPayment`     | `request.json`, returning `kind: "redirect"`, `redirectUrl` = `StartPay/{authority}`, `providerRef` = the authority. The port's own comment already says `redirect` is _"most bank gateways"_ |
| `resume`           | not implemented: a new authority is a new payment                                                                                                                                             |
| `recheck`          | `inquiry.json`, then `verify` only for a payment it calls paid (below)                                                                                                                        |
| `publicConfig`     | nothing to publish — the browser never talks to us mid-flow                                                                                                                                   |
| `supportsMandates` | **`false`.** Nothing in the protocol holds an off-session authorisation                                                                                                                       |
| `supportsCurrency` | **`IRR` and `IRT` only.** Must return `false` for everything else                                                                                                                             |
| **`refund`**       | 🔴 **not in the documented API** — see below                                                                                                                                                  |

### 🔴 `refund` is required by the port and ZarinPal does not document one

`refund` is **not optional** on `PaymentProvider`, and its return is not optional either: a
reconciliation joins on the gateway's own id (#677). The document describes **`PaymentReverse`** —
error codes `-60`…`-63` — and a reverse is not a refund:

- `-63` — _"Maximum time (30 minutes) for reverse this session is expired"_;
- `-61` — the session must still be in success status and not already reversed.

**A thirty-minute window on the same transaction is a cancellation, not a refund.** A customer
returning a product a week later cannot be paid back through this path at all.

**This is T62.4 AC 7 arriving on the first day, and it is the milestone's actual finding.** Do not
paper over it. The honest options, in order of preference:

1. **Implement `refund` as an explicit, classified failure** — a `ProviderError` whose class says
   _this provider cannot refund_, so a refund attempt is recorded (#667's ledger) with a reason
   rather than crashing or silently succeeding. Then implement `reverse` as what it is, if a
   capability for it is added to the port.
2. **Add an optional `reverse` to the port** — with the window as a declared property, so the order
   desk can tell an operator _"this can still be cancelled for 22 more minutes"_ rather than
   discovering `-63` at the click.
3. Out-of-band refunds recorded as an offline transaction. Least good; it puts money movement
   outside the ledger the whole of M50 exists to build.

**Since 1.0.0 (#79): both 1 and 3.** `refund` still refuses, but an order's refund no longer asks it: the shop sends the
money back by a transfer and records it on the order (`POST /admin/orders/{id}/payments/returns`), which counts
it, dates it for the reports and moves the order.

**Whichever is chosen, say so in the merge request as an answer to AC 7** — this is exactly the
"which port capability was missing, and why it belongs to every provider" question that makes the
seam real or shows it is not.

---

## Six things that will bite

**1. 🔴 `code: 101` means SUCCESS.** Verify returns `100` **once** and `101` on every subsequent call
for the same transaction — _"the transaction was successful and has already been verified"_. Treating
`101` as an error is the classic ZarinPal integration bug, and it turns a double-click into a
customer who paid and has no order. **This is a gift, not a hazard**: the gateway itself distinguishes
first-verify from re-verify, which makes T62.4 AC 3 (a duplicated return is idempotent) directly
implementable rather than something we have to invent.

**2. 🔴 The currency trap.** `request` takes a `currency` of `IRR` or `IRT`. The `verify` parameter
table specifies `amount` **in rials**. Sending tomans to one and rials to the other produces `-50`
— _"amounts values is not the same"_ — which reads like a tampering error and is a unit bug. Pin the
unit in one place and assert it in a test with a non-round number.

**3. 🔒 `verify` hands back `card_pan` and `card_hash`.** `PaymentTransaction` has **no card column at
all** today — `bankRef` is a reference number and nothing else is PAN-shaped. **The default is to
drop both.** Storing a masked PAN or a card hash is a deliberate decision with a `personal-data.ts`
classification and a stated retention, and it is not this task's to make quietly. `ref_id` → `bankRef`
is the mapping that already exists.

**4. IP allow-listing and callback-domain matching are deployment facts, not code.** `-10` is a wrong
merchant id **or an unregistered server IP**; `-14` is a `callback_url` whose domain does not match
the registered terminal. Both will look like authentication bugs the first time. Sandbox avoids them;
production will not.

**5. The maximum is 100,000,000 tomans** (`-41`), and `description` is capped at 500 characters
(`-9`). Both are `supportsCurrency`-adjacent guards that belong before the call, not after it.

**6. The return is unsigned.** `Authority` and `Status` arrive as query parameters on a browser
redirect, from a route reachable by anyone holding an order id. **T62.4 AC 2 is the security property
of the milestone**: confirm only after the server-to-server `verify`, and never on `Status=OK`. The
test that proves it forges a successful-looking return for an unpaid order and asserts it is refused.

---

## Error codes worth handling by name

Everything else can be one class.

| code          | meaning                                                           | what we do                                                                                      |
| ------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `100`         | success                                                           | first verify — settle                                                                           |
| `101`         | **already verified**                                              | settle idempotently; **not** an error                                                           |
| `-9`          | validation (merchant id, callback, description, amount, referrer) | the setup's, if `validations` names fields and `amount` is not one; else this payment's refusal |
| `-10` / `-11` | merchant id or IP wrong; terminal inactive                        | configuration; an ops alert. At verify the attempt stays open                                   |
| `-12`         | too many attempts                                                 | no answer: at start 502, try again; at verify the attempt stays open                            |
| `-14`         | callback domain mismatch                                          | configuration                                                                                   |
| `-41`         | over 100,000,000 tomans                                           | refuse before calling                                                                           |
| `-50`         | amount mismatch at verify                                         | the currency trap, or tampering — never settle                                                  |
| `-51`         | not a paid session                                                | the ordinary "customer abandoned" path                                                          |
| `-53`         | session belongs to another merchant                               | 🔒 never settle; alert; the attempt stays open                                                  |
| `-54`         | invalid authority                                                 | refuse                                                                                          |
| `-60`…`-63`   | reverse-specific                                                  | only if option 2 above is taken                                                                 |

At verify only `-51` says "not paid". `-50` ends the attempt too, flagged for an operator; every other refusal
leaves it open for the re-check. The codes are ZarinPal's
[error list](https://www.zarinpal.com/docs/paymentGateway/errorList), read again on 2026-12-30. No public page shows the
body of a refusal, so the shape of `validations` under `-9` is not documented: a `-9` that cannot be read is taken as
this payment's refusal.

🔒 **None of ZarinPal's own message strings reach a log, an alert or a ledger row** — the M45 rule
(record the error **class**, never the provider's words) applies here, and a gateway error string is
exactly the kind that can carry a credential or a customer identifier back.
