# Memberships and renewal

Holding a membership: it starts when an order is paid, unlocks things until its end, may renew itself with a kept card, falls into grace when a charge fails, and ends. Two consents are kept apart on purpose: "keep my card" and "charge it every period".

## Who, and what must be true first

- **Signed-in customer**: their own memberships and cards. No switch.
- **Operator** with `subscriptions.list` (`subscriptions:manage`): every membership of the organisation, `GET /admin/memberships/` (experimental; it has no menu item of its own). Granting and revoking happen on the customer's page (02-people and 10-promotions-tax-shipping neighbours).
- A plan ([membership plans](membership-plans.md)), and for cards a default provider that can keep them: the card gateway.
- Settings: `membership_grace_days` (14), `membership_dunning_attempts` (4), `membership_dunning_spacing_days` ([2, 4, 7]), `membership_lapse_threshold_days` (30). A plan's own `graceDays` wins.
- The hourly job: first charges, then grace and expiry [src/lib/queue/workers/subscription-lifecycle.worker.ts].

## The map

```mermaid
stateDiagram-v2
  [*] --> ACTIVE: "order paid, or granted"
  ACTIVE --> ACTIVE: "renewed by the kept card"
  ACTIVE --> GRACE: "end passed, hourly sweep"
  GRACE --> ACTIVE: "a retried charge succeeds"
  GRACE --> EXPIRED: "grace over"
  ACTIVE --> EXPIRED: "end passed, no grace"
  ACTIVE --> CANCELLED: "order refunded or cancelled, or revoked"
  GRACE --> CANCELLED: "same"
  note right of GRACE
    Stored as ACTIVE with graceEndsAt.
    Buying the same plan again extends the term.
  end note
```

## Journeys

### J1. A customer buys a membership and looks at it

**Where they are.** The checkout with a plan's product (12-buying), perhaps with "keep my card" ticked.

1. The payment is confirmed; in the order's "paid" move the membership is made `ACTIVE`, its end one term later (by the calendar, in UTC; the 31st becomes the month's last day), and the customer joins the plan's group [src/services/order/workflow/effects.ts].
2. After that, outside the transaction, the instance asks the gateway if a card was kept and hangs it on the membership. Renewal stays **off**.
3. `GET /me/memberships` → all theirs, newest first; `GET /me/memberships/{id}` → status, `inGrace`, start, end, what it unlocks, `autoRenew`.
4. Members-only pages open now.

**Result.** Access until the end.

**If, and else.**

| What is different                                         | Answer                                                                                                                                                                                            | What the person sees                     | What next                                                                                                         |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Not signed in                                             | 403 `membership.account_required` at the checkout                                                                                                                                                 | Sign in                                  | —                                                                                                                 |
| **They already hold one of that category, also in grace** | The same plan: buying it extends the term from its end (a paid cycle with the order). Another plan: 409 `membership.already_active_in_category` at the cart and at checkout, before money (F-153) | A new period, or a refusal before paying | If a race still gets past: the order stays paid, says so, and operators are told (`membership.not_activated.ops`) |
| The plan was deactivated before they paid                 | 409 `membership.plan_not_on_sale` at the cart and at checkout, before money (F-161)                                                                                                               | A refusal before paying                  | Remove the line                                                                                                   |
| A plan with `trialOffered` bought a second time, ever     | An ordinary purchase: the trial was recorded the first time only (F-152)                                                                                                                          | A new period                             | None                                                                                                              |
| The gateway kept no card                                  | Membership without a card                                                                                                                                                                         | `autoRenew` cannot be put on             | J2                                                                                                                |
| Payment confirmed twice                                   | One membership per order and plan                                                                                                                                                                 | —                                        | —                                                                                                                 |
| Two units of the plan                                     | One membership                                                                                                                                                                                    | Paid twice for one period                | Refund                                                                                                            |
| Another's membership                                      | 404 `membership.subscription_not_found`                                                                                                                                                           | —                                        | —                                                                                                                 |
| None                                                      | 200, empty                                                                                                                                                                                        | —                                        | —                                                                                                                 |

**What else changes.** History of the membership; group; cached rights dropped; the order's own effects. No "welcome" message is sent on a purchase.

**Order and time.** Membership with the payment, card after.

**Can it be taken back.** By refund of the order: `CANCELLED`, out of the group.

### J2. A customer turns automatic renewal on

**Where they are.** The membership's page.

1. `GET /me/payment-cards` → brand and last four of each kept card. The token is never shown.
2. `GET /me/memberships/{id}/next-charge` → all empty: it does not renew.
3. "Renew automatically" → `POST /me/memberships/{id}/auto-renew` `true` → 200. After a card was replaced, `POST /me/memberships/{id}/card` first chooses the new one.
4. `next-charge` again: when (its end), how much (the product's price **now**), which card.

**Result.** At the end, the card is charged.

**If, and else.**

| What is different                                                 | Answer                                                               | What the person sees                                     | What next                                            |
| ----------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------- |
| No card **on this membership**, though one is kept on the account | 409 `membership.auto_renew_needs_card`                               | "Add a card"                                             | They add one (J3) and get the same 409: **dead end** |
| The card was removed or refused for good                          | Same                                                                 | Same                                                     | Same **dead end**                                    |
| Membership expired or cancelled                                   | 200 when a live card hangs on it                                     | "Renews", and never will                                 | Buy again                                            |
| In grace                                                          | 200; charged within the hour, if no attempt for this period was made | Charged sooner than the page suggests                    | —                                                    |
| A plan with no term                                               | 200; `chargeAt` empty                                                | Never charged                                            | —                                                    |
| The product has no usable price                                   | 200; amount empty                                                    | Nothing will be charged; the job logs an error each hour | It falls into grace with no word                     |
| Off                                                               | 200; email `membership.auto_renew_off`, once                         | —                                                        | Access to the end                                    |
| Second click                                                      | 200                                                                  | —                                                        | —                                                    |
| Another's                                                         | 404 `membership.subscription_not_found`                              | —                                                        | —                                                    |
| Another currency                                                  | The product's own, else "EUR"                                        | May differ from what they paid the first time            | —                                                    |

**What else changes.** Nothing but the flag. **Order and time.** A charge already begun is not stopped by "off". **Can it be taken back.** Yes, any time.

### J3. A customer replaces a card that will expire

**Where they are.** "Cards".

1. `POST /me/payment-cards/setup` → provider, reference and `clientSecret`; the browser shows the gateway's own form. The number never passes here.
2. `POST /me/payment-cards` with `providerRef` and `replaces` → the instance asks the gateway what was set up, stores the new card, then revokes the old one.
3. `GET /me/payment-cards` → the new one.
4. They open the membership: renewal is **off**, with no card on it. Turning it on: 409.

**Result.** A new card on the account that renews nothing. The memberships of the old card stopped renewing the moment it was revoked.

**If, and else.**

| What is different                         | Answer                                                        | What the person sees | What next              |
| ----------------------------------------- | ------------------------------------------------------------- | -------------------- | ---------------------- |
| The default provider keeps no cards       | 400 `membership.mandate_unsupported`                          | —                    | **Dead end**           |
| The default provider is gone              | 503 `payment.provider_unknown`                                | —                    | —                      |
| Gateway form not finished                 | 400 `membership.mandate_setup_incomplete`                     | —                    | Finish it              |
| A setup of another account                | 400 `membership.mandate_not_chargeable`                       | —                    | —                      |
| More than 10 in a minute                  | 429                                                           | —                    | Wait                   |
| Old card cannot be revoked at the gateway | 201 all the same; a log line                                  | Both cards listed    | Remove it by hand (J4) |
| `replaces` names somebody else's card     | 201; nothing revoked                                          | —                    | —                      |
| The same reference sent twice             | _unverified_; the first is not doubled by the gateway's token | —                    | —                      |
| They leave the gateway's form open        | Nothing stored                                                | —                    | —                      |

**What else changes.** `autoRenew` off and card cleared on every membership of the old card, with no email. The message `membership.mandate_changed` exists and is never sent. **Order and time.** New first, then old, so there is never none. **Can it be taken back.** No.

### J4. A customer removes their card

**Where they are.** "Cards".

1. `DELETE /me/payment-cards/{id}` → revoked at the gateway, marked here, every membership on it stops renewing.

**Result.** Nothing can be charged. Access stays to the end.

**If, and else.** Another's or unknown: 404 `membership.mandate_not_found`. Again: 200. The gateway fails: the mark is taken back and it is an error, 5xx; try again. A provider that cannot revoke: 200, and the log says the gateway's permission may live on. A charge running this very moment: it may succeed, after which nothing more.

**What else changes.** Renewals off without an email. **Order and time.** The charge and the removal both write the card's row, so one goes before the other. **Can it be taken back.** Add it again; memberships are not hung back on it.

### J5. The card is charged, and then it is not

**Where they are.** Nobody is looking. A membership's end has passed; the hourly job runs.

1. One attempt per period and number is written, then the kept card is charged by the price in force now.
2. Paid: the end moves one term from the **old** end (from now, if more than 30 days late), grace is cleared, email `membership.renewed`.
3. Refused for now: email `membership.charge_failed` with the day of the next try; in the same run the membership enters grace, email `membership.grace_started`. Tries follow after 2, 4 and 7 days.
4. Refused for good: the card becomes unusable, every membership on it stops renewing, `membership.charge_failed_final`, operators told `membership.renewal_failed.ops`.
5. The bank wants the person: the same final message; there is no page where they could confirm.
6. Grace over: `EXPIRED`, out of the group, email `membership.expired`.

**Result.** Renewed, or ended after grace.

**If, and else.**

| What is different                                           | What happens                                                               | What the person sees                                     | What next                  |
| ----------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------- | -------------------------- |
| Between the end and the next hourly run                     | No access: grace is not set yet and the charge is not made yet             | Up to an hour locked out, every period, also when paying | Wait                       |
| Default settings, four failures                             | Tries on days 0, 3, 8 and 15; grace ends on day 14: the last is never made | Told of a try that never comes; no final message         | —                          |
| They want to pay now by hand, in grace                      | Buying again is refused after payment (J1)                                 | —                                                        | **Dead end** until expired |
| They get a new card in grace                                | It cannot be hung on the membership (J3)                                   | —                                                        | **Dead end**               |
| The process dies between writing the attempt and the answer | The attempt has no outcome for ever; no second try                         | Perhaps charged; grace, then expired                     | Support                    |
| It dies after the answer and before the end moves           | Attempt `SUCCEEDED`, end as before                                         | Charged, and falls into grace                            | Support                    |
| The gateway cannot be reached                               | As "refused for now", with a new idempotency key for the next try          | Told it failed, though it may have been taken            | Support                    |
| The plan has no term any more                               | Charged; the end does not move                                             | Paid for nothing                                         | Support                    |
| A plan of both time and allowance                           | The time renews, the allowance does not                                    | —                                                        | —                          |
| The plan was deactivated                                    | Charged as before                                                          | —                                                        | —                          |
| The price changed                                           | The new one is taken; no word before                                       | A surprise                                               | —                          |
| They hold a group price, a tax rate, a coupon               | Not considered: the product's plain price                                  | Another amount than the first time                       | —                          |
| They look at `next-charge` while tries go on                | `chargeAt` in the past                                                     | A date that is gone                                      | —                          |
| Amount in `membership.charge_failed`                        | Minor units with no currency: "2999"                                       | "We could not take 2999"                                 | —                          |
| Phone-only account                                          | Messages go by email only                                                  | Silence                                                  | —                          |

**What else changes.** A charge attempt row. **No payment, no order, no invoice**: it is not in "My payments" and not in the order list. History of the membership. Cached rights dropped.

**Order and time.** Oldest first, 100 a run, one after another. Charges before grace, so one who renews is never put in grace.

**Can it be taken back.** Only by a refund at the gateway, which changes nothing here.

### J6. An operator asks who is about to leave

**Where they are.** A list of memberships.

1. `GET /admin/memberships/?status=ACTIVE&expiringBefore=…` → of their organisation, by plan, status, source, customer; paged. Each names the customer by id only.
2. They open the customer (02-people) to grant or revoke.

**Result.** A list to act on, one by one.

**If, and else.** Wrong status: 400. No permission: 403. In grace has no filter: it is `ACTIVE` with an end in the past, so `expiringBefore` now finds it. Whether it renews, and why a charge failed, is not shown. Empty: an empty list.

**What else changes.** Nothing. **Order and time.** — **Can it be taken back.** —

## Seen as a product

1. **Fixed (F-153):** buying the same plan again (also in grace) extends the term from its end by the renewal's rule, lapse threshold included, refills the allowance and records a paid cycle carrying the order; a replayed effect does nothing twice. Another plan of the category is refused 409 `membership.already_active_in_category` at the cart add and at checkout, before money. If a race still gets past, the order stays paid, an order event says the membership was not activated and operators get `membership.not_activated.ops`; the payment is never refused. A membership line has quantity 1 (409 `membership.quantity_must_be_one`). A repeat purchase of a trial plan is no longer refused (F-152).
2. **Fixed (F-154):** `POST /me/memberships/{id}/card` puts one of the customer's own ACTIVE cards on one of their ACTIVE memberships (404 for another account's card or membership, 409 for a card that cannot be charged or a membership that is not active). It only chooses the card: renewal is still switched on at `/auto-renew`. A membership already renewing is moved with its renewal left as it was, so removing the card it replaces no longer switches renewal off.
3. **Fixed (F-155):** the attempt's answer and the new end date are written in one transaction under the subscription's lock. The sweep finishes a charge that was answered `SUCCEEDED` whose end never moved (without charging again), and asks an attempt that never got an answer again, on the same row with the same key, once it is 30 minutes old. After an `ERROR` the same row is asked again an hour later with the same key and amount, silently and without using an attempt number, while it is under 20 hours old (a gateway forgets a key after about a day); past that the schedule goes on with a new attempt and a key of its own, and an error is logged so an operator can check the gateway.
4. **Fixed (F-156):** src/services/membership/renewal.service.ts — a plan with no term (a time plan edited to a metered one) is checked before anything is claimed: nothing is charged, and the row is logged for somebody to look at.
5. **Fixed (F-157):** the default spacing is 2, 4 and 7 days, so the fourth try falls on day 13 and its final message goes out inside the default grace of 14. A configured schedule that runs past a plan's grace is not cut: the grace is moved out to a day after the last scheduled try.
6. **Fixed (F-524):** the entitlement answer derives the grace from the end when the sweep has not written it (the plan's own `graceDays`, else `membership_grace_days`), the same sum the sweep makes, so there is no gap of up to an hour without access after the end; a written `graceEndsAt` still wins.
7. **Fixed (F-525):** the failed-charge message carries the amount as money, with the currency's symbol and separators, in the member's own language.
8. **Fixed (F-234):** `membership.charge_upcoming` is sent from the sweep `membership_charge_notice_days` (default 3) before the end, once per period, with the amount formatted as money; `membership.mandate_changed` is sent when a card is attached to a membership, replaced, or becomes unusable (its copy now says the card on file changed and names it); `membership.new_member.ops` is sent when a membership is bought, after the settlement commits.
9. **Fixed (F-158):** a renewal is priced as checkout prices an order (`resolveRenewalPrice`): the catalogue's price for this member (group, price list) in the currency of the subscription's first order, else the instance's default, with the tax `composeOrder` works out from the member's tax profile and the place of the first order. A price that cannot be resolved charges nothing and is logged. `nextCharge` shows the same figure through the same function, and never a date in the past.
10. **Fixed (F-159):** every renewal is a cycle (`SubscriptionCycle`): its number, period, amount (net, tax, gross, currency), status `OPEN`/`PAID`/`FAILED`, and the attempts that tried to take it. A paid cycle gets one invoice, through the numbering and content hash an order's uses, with no order behind it and none created; the invoice is issued after the money is recorded and a failure to issue it never undoes the renewal (it is logged, `membership.invoice_not_issued.ops` tells operators, and the sweep issues it later). The member's own read and the operator's list of one customer's memberships show the history (cycle number, period, amount, status, document number, each attempt's state and date; never the provider's reference). The member opens a renewal's invoice as a PDF at `GET /me/memberships/{id}/renewals/{cycleNumber}/invoice` (the same render as an order's document; owner only, and the same 404 for another account's membership, a cycle that does not exist and one not yet paid). Cycles count renewals; the first purchase is the membership's own order.
11. **Fixed (F-160):** a renewal gives the new period the plan's whole allowance: the cached figure is set to it and the difference is written as one adjustment row in the same transaction, so the ledger still reconciles. Nothing is written when the allowance is untouched.
12. **Fixed (F-526):** turning renewal ON for a membership that is not ACTIVE is refused 409 `membership.not_active`; turning it off stays allowed on any status.
13. After an error the next try asks the gateway with the key of the attempt that errored, so a charge taken but never answered is not taken again (F-155).
14. A customer cannot end a membership, only its renewal.
15. No page to confirm a charge the bank wants confirmed.
16. The operator's list shows no names and no renewal trouble, and has no menu item.
17. **Fixed (F-161):** the product of an inactive plan is refused at the cart add and at checkout with 409 `membership.plan_not_on_sale`, before money.
18. Several units of one plan in an order make one membership: limit the quantity to one.

## Operations told here

| Operation                                                 | Journey | Scenario document                                                                                   |
| --------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------- |
| `GET /me/memberships`                                     | J1      | [scenario](../../endpoints/scenarios/profile/GET_me_memberships.md)                                 |
| `GET /me/memberships/{id}`                                | J1      | [scenario](../../endpoints/scenarios/profile/GET_me_memberships_id.md)                              |
| `POST /me/memberships/{id}/auto-renew`                    | J2      | [scenario](../../endpoints/scenarios/profile/POST_me_memberships_id_auto-renew.md)                  |
| `POST /me/memberships/{id}/card`                          | J2      | [scenario](../../endpoints/scenarios/profile/POST_me_memberships_id_card.md)                        |
| `GET /me/memberships/{id}/next-charge`                    | J2, J5  | [scenario](../../endpoints/scenarios/profile/GET_me_memberships_id_next-charge.md)                  |
| `GET /me/memberships/{id}/renewals/{cycleNumber}/invoice` | J5      | [scenario](../../endpoints/scenarios/profile/GET_me_memberships_id_renewals_cycleNumber_invoice.md) |
| `GET /me/payment-cards`                                   | J2, J3  | [scenario](../../endpoints/scenarios/profile/GET_me_payment-cards.md)                               |
| `POST /me/payment-cards`                                  | J3      | [scenario](../../endpoints/scenarios/profile/POST_me_payment-cards.md)                              |
| `POST /me/payment-cards/setup`                            | J3      | [scenario](../../endpoints/scenarios/profile/POST_me_payment-cards_setup.md)                        |
| `DELETE /me/payment-cards/{id}`                           | J4      | [scenario](../../endpoints/scenarios/profile/DELETE_me_payment-cards_id.md)                         |
| `GET /admin/memberships/`                                 | J6      | [scenario](../../endpoints/scenarios/admin-memberships/GET_admin_memberships.md)                    |
