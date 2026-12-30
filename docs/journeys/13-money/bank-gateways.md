# Bank gateways

Some gateways take the payer away to the bank's own page and send them back by the browser, with no
notice from server to server. Some accept no plain link: the browser must post a form to the bank. Some
send the payer back with a posted form rather than a link. The instance does both halves itself: a page
that posts the payer to the bank, and a return that believes nothing it is sent and asks the gateway.
Which gateways exist, their units and their limits, is in
[the gateway reference](../../payments-iran-gateways.md).

## Who, and what must be true first

- **Payer**: a customer paying for a record ([paying for a record](paying-for-a-record.md) J1), or a
  buyer paying an order ([paying an order](../12-buying/paying-an-order.md) J1). Neither the redirect page
  nor the return asks for a session.
- **The bank**: knows only the callback address and posts or links the payer back to it.
- The `payments` switch is on; off, both routes answer 404 `feature.not_found`.
- A **payment method** of the provider `{providerKey}`, enabled and holding every required credential
  and setting ([payment methods](payment-methods.md)). Credentials are read from the secret box, never
  from the environment. Optional settings: `callback_url` (default: the instance's own
  `/payments/return/{providerKey}`) and, where the gateway has a test host, `sandbox` (off unless set), and for one bank its own `service_url` (the service address issued with the terminal, with a default)
  [src/services/payments/providers/iran/config.ts:56-90].
- **Money**: only `IRR` and `IRT`, converted to the gateway's unit (rial or toman). Another currency is
  refused by the start before the attempt is written; an amount that does not convert exactly, or is
  outside the gateway's range, is refused after the attempt is written and before the gateway is called.
- The storefront's address (`storefront_url`, else `PUBLIC_WEB_URL`, else `http://localhost:3000`), where the browser lands at the end: the organisation's own when the paid record belongs to one that set it (#242), the instance's otherwise.
- Other origins a client may name for the return, one per line (`storefront_return_origins`, empty by default, per organisation): an app's web view, a second address of the same shop.

## The map

```mermaid
stateDiagram-v2
  [*] --> PENDING: "started by POST /me/payments/ or POST /checkout/{orderId}/pay"
  PENDING --> AtBank: "a link, or GET /payments/redirect/{providerKey} posts the form"
  AtBank --> Return: "GET or POST /payments/return/{providerKey}"
  Return --> Verify: "our attempt found, of this provider"
  Return --> Cancelled303: "no attempt, 303 status=cancelled, no payment named"
  Verify --> CONFIRMED: "paid, our amount"
  Verify --> FAILED: "not paid or given back, or another amount (reversed where it can be)"
  Verify --> CANCELLED: "the payer left the bank's page"
  Verify --> PENDING: "no answer in 10 s, or one that says nothing of the money: nothing written"
  PENDING --> CONFIRMED: "the re-check: the bank says paid, our amount"
  PENDING --> FAILED: "the re-check: its window ended, or another amount"
  FAILED --> CONFIRMED: "a later return the gateway confirms"
  CANCELLED --> CONFIRMED: "a later return the gateway confirms"
  CONFIRMED --> [*]
```

## Journeys

### J1. The payer is sent to a bank that takes a posted form

**Where they are.** They pressed "Pay"; the start answered `next.kind: redirect` with a `redirectUrl`
([paying for a record](paying-for-a-record.md) J1, steps 1 to 3). The client does what it does for any
gateway: it sends the browser there.

1. The kit has already asked the gateway for a token, and keeps it as the attempt's reference. For a
   gateway that takes a link, `redirectUrl` is the bank's page. For one that takes a posted form it is
   `{api}/payments/redirect/{providerKey}?ref=<reference>` [src/services/payments/providers/iran/gateway.ts:138-140].
2. → `GET /payments/redirect/{providerKey}?ref=…` → 200 `text/html`: one form with hidden fields, its
   address the bank's, compiled into the code and never taken from a request; one script submits it.
3. The browser posts to the bank at once. Without scripts, a single button `→` submits it.

**Result.** The payer is on the bank's page. Nothing was written; the attempt is still `PENDING`.

**If, and else.**

| What is different                                                                                                  | The answer                                                                                                                                                                                                                                                                            | What the person sees                 | What they can do                                                                     |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------ |
| `ref` missing, or over 200 characters                                                                              | 400                                                                                                                                                                                                                                                                                   | An error on the API's address        | Only a broken client does this                                                       |
| Unknown provider, or one that takes a link                                                                         | 404 `payment.provider_unknown`                                                                                                                                                                                                                                                        | The same                             |                                                                                      |
| A `ref` this provider did not start, or no longer `PENDING`                                                        | 404 `payment.provider_unknown`, the same body                                                                                                                                                                                                                                         | A bare error                         | Back to the record; its page reads the attempt                                       |
| Back from the bank's page, the attempt still `PENDING`                                                             | 200, the form again                                                                                                                                                                                                                                                                   | Sent to the bank again               | Pay, or leave again                                                                  |
| Back from the bank's page, the attempt settled                                                                     | 404                                                                                                                                                                                                                                                                                   | A bare error: **dead end** on screen | The record's own page shows the outcome                                              |
| The method lost a credential, or is gone for good, since the start (switched off or trashed, it still works: #338) | 400 `payment_gateway.not_configured`                                                                                                                                                                                                                                                  | An error                             | An operator restores the method; the payer starts again                              |
| The currency is not `IRR`/`IRT`, at the start                                                                      | 422 `payments.currency_not_supported` (field `methodKey`), before any attempt is written: the provider says it cannot take the currency [src/services/payments/payment-start.service.ts:122-131]; the kit's own 400 `payment_gateway.currency_not_supported` is not reached from here | An error at "Pay"                    | Another method; such a method is not offered for that currency anyway                |
| The amount does not convert, or is out of range, at the start                                                      | 400 `payment_gateway.amount_out_of_range`                                                                                                                                                                                                                                             | An error at "Pay"                    | Another method; the attempt already written stays `PENDING` with no reference        |
| The gateway refuses the token request                                                                              | 400 `payment_gateway.gateway_refused`; `…gateway_unavailable` when the cause is the instance's configuration                                                                                                                                                                          | "Cannot pay now"                     | Try again, or another method; the attempt is closed `FAILED`, an order stays payable |
| The gateway does not answer the token request in 10 s                                                              | 502 `payment_gateway.gateway_unavailable`                                                                                                                                                                                                                                             | "Try again"                          | The attempt stays `PENDING` with no reference                                        |

**What else changes.** Nothing. The page is `no-store`, `noindex`, and its policy allows only that one
script, a form only to the bank's origin, and no framing [src/services/payments/payment-redirect.service.ts:37-61].

**Order and time.** Some gateways sign the token request with the bank's local date and time; it is read
in `Asia/Tehran` from the zone database, whatever zone the server runs in, and only at the start
[src/services/payments/providers/iran/tehran-time.ts]. What a bank does with a skewed server clock is
_unverified_.

**Can it be taken back.** The payer can leave the bank's page; the attempt stays `PENDING` (J3).

### J2. The bank sends the payer back

**Where they are.** On the bank's page, paid or not. The bank sends the browser to the callback address:
a link (`GET /payments/return/{providerKey}`, told in [paying for a record](paying-for-a-record.md) J1,
step 5) or, for most banks, an auto-submitted form.

1. → `POST /payments/return/{providerKey}`, `application/x-www-form-urlencoded`, at most 16 KB, from the
   bank's origin. The cross-site write guard does not refuse it, cookie or not: the route reads none
   [src/plugins/cors.plugin.ts:94-104]. The form's fields and the query are read together, as opaque
   strings (a field in both: the form's wins).
2. The kit finds **our** attempt from the reference the return names, or, for a gateway whose return
   names none, the attempt id the start put in the callback address. An attempt of another provider is
   nobody's here.
3. Already `CONFIRMED`: answered from our own row; the gateway is not asked again.
4. Otherwise the gateway is asked, with our amount in its unit [src/services/payments/providers/iran/gateway.ts:281-287].
   The answer is the evidence; the form is a claim.
5. Paid, for our amount: settled `CONFIRMED` with the bank's receipt as the attempt's charge id and its
   reference as `bankRef`, in one transaction with the record ([paying for a record](paying-for-a-record.md)).
6. 303, `Cache-Control: no-store`, with `payment=<id>&status=paid|failed|cancelled|pending` set over the page's own,
   to the first of: the `returnUrl` the client named when it started the attempt (#281); the page the kind
   names (none does today); the storefront's `/payments/result`. All on the storefront of the
   organisation the record belongs to (#242). A `returnUrl` is on an origin that organisation allows,
   checked at the start and again here, so an origin taken off the list in between is not gone to. The
   return request itself is never read for an address. The same two parameters come back for an order,
   a top-up and any other payment: `payment` is the attempt's id, `status` one of the four; both are
   set over the page's own of the same name, and its other parameters stay. No order or deposit id is
   added: a signed-in payer reads it in `payable` of `GET /me/payments/{id}`; a guest, who has no such
   read, finds it in what the client put on its own `returnUrl`. `payment` is absent when the return
   names no attempt of ours, and then the page is always `/payments/result`.
7. The result page reads the payment (`GET /me/payments/{id}`) or the order. `status=` in the address
   is not the truth.

**Result.** `CONFIRMED`, the record paid, the browser on the result page; or `FAILED` or `CANCELLED`
with the same page saying so.

**If, and else.**

| What is different                                                                                                                                                                                                      | The answer                                                                                                                                                                                                                                                              | What the person sees                        | What they can do                                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| The payer cancelled at the bank, or the return says the card was refused                                                                                                                                               | 303 `status=cancelled` or `failed`, as the return says; the attempt is closed only when the gateway, asked, says so too; else it stays `PENDING` and the re-check (J3) closes it. Mellat, Saman, BitPay, PayPing and Iran Kish cannot be asked without a receipt (#338) | "Cancelled" or "Failed"                     | Pay again: a new attempt starts beside the open one. Changing the basket first needs the open one withdrawn (409 `checkout.payment_in_flight`) |
| The gateway, asked, says it was not paid                                                                                                                                                                               | `FAILED`; 303 `status=failed`                                                                                                                                                                                                                                           | "Failed"                                    | Pay again; a new attempt                                                                                                                       |
| The same form posted twice (double submit, Back, refresh)                                                                                                                                                              | The first settles; the second asks nothing and answers the same                                                                                                                                                                                                         | The same page                               |                                                                                                                                                |
| The return arrives after the attempt was settled by another return                                                                                                                                                     | Answered from our row; 303 `status=paid`                                                                                                                                                                                                                                | "Paid"                                      |                                                                                                                                                |
| A return for an attempt closed earlier (withdrawn, failed)                                                                                                                                                             | The gateway is asked; a confirmation reopens it to `CONFIRMED`                                                                                                                                                                                                          | "Paid", if the record still takes the money | Else flag `payments.not_applied`, an operator told                                                                                             |
| A reference nobody holds, or another provider's                                                                                                                                                                        | No gateway call; 303 `status=cancelled`, no `payment` named                                                                                                                                                                                                             | "Cancelled"                                 | The record's own page                                                                                                                          |
| The gateway does not know the payment                                                                                                                                                                                  | Nothing written; 303 `status=cancelled`                                                                                                                                                                                                                                 | "Cancelled"                                 |                                                                                                                                                |
| The gateway reports another amount                                                                                                                                                                                     | Reversed where the gateway can; `FAILED`, flag `payments.amount_mismatch`, an operator told once with both amounts, and told again when the gateway did not give the money back (#338); 303 `status=failed`                                                             | "Failed" though money moved                 | Support; the desk sees the flag                                                                                                                |
| The bank's receipt already paid another attempt                                                                                                                                                                        | Nothing settled; flag `payments.charge_reused`; 303 `status=failed`                                                                                                                                                                                                     | "Failed"                                    | An operator looks                                                                                                                              |
| The record refuses the money (a wallet's ceiling; a frozen wallet still receives)                                                                                                                                      | Attempt as it was; flag `payments.apply_refused`; 303 `status=failed`                                                                                                                                                                                                   | "Failed"                                    | Support; coming back again tries again                                                                                                         |
| The gateway does not answer in 10 s, answers no JSON, a SOAP fault, or a code that does not say whether it was paid: a rate limit, a fault of its own, the shop's merchant or address refused, a code nobody documents | 303 `status=pending` (#338); attempt `PENDING`, nothing written                                                                                                                                                                                                         | "Not known yet"                             | Wait: the re-check (J3) asks again; the page reads `GET /me/payments/{id}`                                                                     |
| The method was switched off or put in the trash since the start                                                                                                                                                        | Verified with the terminal the attempt was started on (#338). Gone for good: nobody is asked, 303 `status=pending`                                                                                                                                                      | The payment's own result                    |                                                                                                                                                |
| Unknown provider, or one that does not finish on a return                                                                                                                                                              | 404 `payment.provider_unknown`                                                                                                                                                                                                                                          | A bare error                                | Only a wrong callback address does this                                                                                                        |
| `payments` switched off while the payer was at the bank                                                                                                                                                                | 404 `feature.not_found`; nothing written                                                                                                                                                                                                                                | A bare error                                | J3                                                                                                                                             |
| A body over 16 KB                                                                                                                                                                                                      | 413                                                                                                                                                                                                                                                                     | A bare error                                | Not a bank's                                                                                                                                   |
| The payer's session ended while away                                                                                                                                                                                   | The return needs none                                                                                                                                                                                                                                                   | The result page asks for sign-in            | Sign in; the payment is settled                                                                                                                |

**What else changes.** A `failed` answer counts one failure toward `commerce.payment_attempt` for the
caller's address [src/controllers/payments/my-payments.controller.ts:189-191]; the route itself is never
refused by a block and has no rate limit of its own. A gateway's settlement writes no audit row. The
payer is told as in [paying for a record](paying-for-a-record.md) J1; an order moves on as in
[paid online](../00-whole-journeys/paid-online.md). The gateway's words never reach the log: its name,
the stage and the code do.

**Order and time.** These gateways send no notice, so the return is the only report. Two returns at once
settle by conditional update: one writes, the other finds it done. A bank wants the verification within
its own window (where documented, 10 to 30 minutes; for some it is not documented, per the reference), or
it gives the money back itself. No pending gateway attempt expires, and nothing asks the gateway again
after the window.

**Can it be taken back.** Not by the payer once confirmed. No kit gateway refunds through the instance:
the shop sends the money back by a transfer and records it on the order
([refunds, J3](../11-order-desk/refunds.md#j3-money-received-by-hand-is-given-back)). Until then a refund of the
order is 422 `order.refund_return_by_hand_first`, and a cancelled one says what is due (#79).

### J3. A payment whose return never came

**Where they are.** The payer paid and closed the tab, lost the network, or was sent to the result page with `status=pending`.

1. The attempt stays `PENDING` while the payer may still come back. From 2 minutes after the start, the
   worker's re-check (#174) asks the attempt's own gateway about it every 3 minutes, at most 200
   attempts a run, oldest first [src/services/payments/payment-recheck.service.ts].
2. It asks as a return would: with what the payer's return carried, or by our reference where the
   gateway can find a payment by it. Mellat, Saman, BitPay, PayPing and Iran Kish can only be asked
   with what the return carried, so for a payer who never came back they are not asked at all.
3. If the bank says paid, in our amount, the attempt is settled exactly as a return settles it:
   compared, written once, the payer told. Another amount fails it, and the kit gives the money back
   where the gateway can.
4. Any other answer inside the window (not paid yet, cancelled, unknown, one that says nothing of the money, the bank unreachable) changes
   nothing. The window is `payments_recheck_window_minutes` (30) from the start; Asan Pardakht, which
   settles a payment by itself after 12 hours, is asked for 24 hours, hourly after the first 30 minutes.
5. When the window ends without a payment, the attempt is `FAILED`, and `GET /me/payments/{id}` shows
   `rejectionReason` in the payer's language ("the bank did not confirm this payment in time…"). Where
   the bank never answered, or never said whether it was paid, it is flagged `payments.recheck_unresolved` and an operator is told.
6. The payer may withdraw before that (`POST /me/payments/{id}/cancel`,
   [paying for a record](paying-for-a-record.md) J4) or pay again. A later return the gateway confirms
   still reopens a withdrawn or failed attempt to `CONFIRMED`.

**Result.** Within the window (24 hours for Asan Pardakht) the attempt is `CONFIRMED` or `FAILED`; it no
longer waits for ever.

**If, and else.**

| What is different                                         | The answer                              | What the person sees               | What they can do                              |
| --------------------------------------------------------- | --------------------------------------- | ---------------------------------- | --------------------------------------------- |
| Paid, the bank confirms it to the re-check                | `CONFIRMED`, as a return confirms it    | Paid; told by `payments.confirmed` | Nothing                                       |
| Paid, the bank gave the money back (never verified)       | `FAILED` at the window's end            | The reason: not confirmed in time  | Pay again                                     |
| The bank never answered, or never said, within the window | `FAILED`, flagged; an operator told     | The same reason                    | Support compares the bank's statement by hand |
| A gateway that can only be asked with the return's data   | Not asked; `FAILED` at the window's end | The same reason                    | Pay again; a later return still confirms      |

**What else changes.** The payer is told of a confirmation as on a return; an operator is told of an
attempt the bank never answered for. **Order and time.** Asked every 3 minutes from minute 2 to the
window's end (30 minutes, or 24 hours for Asan Pardakht, hourly past 30 minutes); a return arriving at the
same moment settles nothing twice. **Can it be taken back.** Withdraw (J4 of
[paying for a record](paying-for-a-record.md)); a failed attempt is reopened by a later confirmation.

## Seen as a product

1. **Narrowed (#338):** a return that says "not paid" closes nothing by itself. The payer is told what it says; the
   gateway is asked where it can be (by our reference), and its word closes the attempt, or pays it
   (`completeReturn` in src/services/payments/providers/iran/gateway.ts). Where only a receipt finds the
   payment, the attempt waits for the re-check. The price: until then the basket of an unpaid order cannot
   be checked out again unless the payer withdraws the attempt. What is left: a stranger who holds the
   reference can still make the instance ask while the payer is at the bank (with a made-up receipt, or a
   made-up "cancelled" at a gateway asked by our reference), and a gateway that answers "not paid" then
   closes the attempt. No money is lost: a payment the gateway confirms later reopens it.
2. **Fixed (#338):** a different amount is flagged `payments.amount_mismatch` and told to an operator, with
   whether the money went back (`reportTakenMismatch` in src/services/payments/payment-settlement.service.ts).
3. **Fixed (#338):** a verification with no answer is a 303 to the result page with `status=pending`.
4. **Fixed (#174):** the reconciliation the code promised now exists: the re-check of J3 asks the gateway
   again [src/services/payments/payment-recheck.service.ts]. It asks only with what the return carried
   for Mellat, Saman, BitPay, PayPing and Iran Kish, so a payer who never came back is failed at the
   window's end without the bank being asked.
5. **Fixed (#338):** a method switched off or trashed while the payer is at the bank still verifies the payments
   started on it (`startedMethod` in src/services/payments/providers/iran/config.ts), and an attempt that named
   no method keeps the one the provider chose. An attempt older than this names none and uses the
   provider's first enabled method, as before.
6. Every `failed` return counts against the caller's address, including the instance's own faults (a
   reused receipt, a refused record, a mismatch). A `pending` one does not.
7. The redirect page's `ref` is written to the request log in the clear: only `ticket` and `token` are
   redacted from a query [src/config/log-redact.ts:50-56]. It pays only for that payment, but whoever
   holds it can still have the gateway asked too early (1).
8. With no refund through the gateway, every refund of these payments is a manual transfer; the desk
   should say so before an operator presses "Refund".
9. **Fixed:** a verification refused for a rate limit, the shop's own setup (a merchant id, an address not
   registered), a fault of the gateway's or a code it does not document closed the attempt `FAILED`, though
   the payer may have paid. Only an answer that says it was not paid, was given back, or was another
   amount ends it now (`undecided` in src/services/payments/providers/iran/gateway.ts). A settle Mellat refuses ends
   it only once Mellat says the money was reversed.

## Operations told here

| Operation                              | Journey | Scenario document                                                                   |
| -------------------------------------- | ------- | ----------------------------------------------------------------------------------- |
| `GET /payments/redirect/{providerKey}` | J1      | [scenario](../../endpoints/scenarios/payments/GET_payments_redirect_providerKey.md) |
| `POST /payments/return/{providerKey}`  | J2      | [scenario](../../endpoints/scenarios/payments/POST_payments_return_providerKey.md)  |
