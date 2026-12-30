# Coupons

A coupon is a word a buyer types. Behind it are rules: who may, when, on what, and what it takes off. The desk makes the word, watches it being used, and can switch it off at once.

## Who, and what must be true first

- **Merchandiser** with `coupons.list`, `.view`, `.create`, `.edit`, `.destroy`. A code belongs to an organisation, and its spelling is taken for **all** of them.
- The `coupons` feature. Off: the desk is `404`, and codes already in baskets are dropped with `coupon.no_longer_available`.
- `coupons_max_per_cart` of the product type: 1; 0 means no codes.
- **Screen.** `coupons` ([screens](../../admin-panel/screens.md)). The buyer's side is [codes in the cart](../12-buying/codes-in-the-cart.md).

## The map

```mermaid
flowchart TD
  N["Made: its own promotion, unpublished"] --> L{"Its promotion has a published version?"}
  L -->|"no"| O["The rules on the code itself decide"]
  L -->|"yes"| V["That version decides; the rules on the code decide nothing and cannot be changed"]
  O --> T["Typed in a basket"]
  V --> T
  T --> F["Frozen on the basket: the version, if there is one"]
  F --> H["Order made: a use is HELD, under the promotion's lock"]
  H -->|"paid"| P["CONFIRMED"]
  H -->|"cancelled, expired"| R["RELEASED: usable again"]
  P -->|"cancelled"| R
  S["isActive false"] -.->|"read live, every time"| T
```

## Journeys

### J1. Make a code

**Where they are.** Commerce → Coupons: `GET /admin/coupons/` → newest first; also by `code`, `timesUsed`; `q` over code and text; `rulebookId` for the codes of one promotion. `timesUsed` is a figure for the eye: limits are counted from the uses, not from it.

1. Code, text for the buyer, and rules from the list below → `POST /admin/coupons/` `{code: "spring", description, rules: [{type: "MIN_TOTAL", config: {cents: 5000}}, {type: "PERCENTAGE", config: {percent: 10}}]}` → `201`; the code comes back as `SPRING`.
2. A promotion was made with it: `rulebookId`, unpublished.
3. Tell people.

The rules. **Who and when:** `WINDOW`, `USAGE_LIMIT` (in all, per customer; per code or per promotion), `ONE_PER_CUSTOMER`, `FIRST_ORDER`, `NEW_CUSTOMER` (the same), `CUSTOMER_ALLOWLIST`, `CUSTOMER_GROUP`, `VIP_ONLY`, `AUDIENCE`, `COUNTRY`, `SHIP_TO_DIVISION`. **On what:** `SCOPE` (products, collections, brands, in or out), `MIN_TOTAL`, `MIN_ITEMS`, `CURRENCY`. **What for:** `PERCENTAGE`, `FIXED`, `CAP`, `TIERED`, `BUY_X_GET_Y`, `FREE_SHIPPING`. All of the first two must hold; the last are added up, capped, and never more than the things they apply to.

**Result.** Works at once, for whoever may.

**If, and else.**

| What is different                                                                  | The answer                                                                                                                                                                                                                                                                                    | What the person sees                                 | What they can do next |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | --------------------- |
| a wrong rule, an unknown key in one, an empty `SCOPE`, a limit that limits nothing | `400`: `details.fieldKeys` names the setting (`rules[1].config.percent`) and the reason (`coupon.rule_…`), `details.fields` says it in the reader's language; `message` is one sentence in that language too: the number of the rule counted from one, its kind, and the setting by its label | the first mistake only, at its setting               | correct, send again   |
| the code is taken; second click                                                    | `409` `coupon.code_exists`                                                                                                                                                                                                                                                                    |                                                      | another               |
| **taken by another organisation**                                                  | the same `409`                                                                                                                                                                                                                                                                                | learns that it exists somewhere, finds it on no list | another               |
| only spaces as a code                                                              | `201`, stored as the empty word                                                                                                                                                                                                                                                               | a code that cannot be typed                          | delete it             |
| no rules                                                                           | `201`: a code that takes nothing off                                                                                                                                                                                                                                                          |                                                      | J2                    |
| no limit                                                                           | anybody, any number of times                                                                                                                                                                                                                                                                  | the screen should ask "really?"                      |                       |
| `FIXED` without `CURRENCY`                                                         | the same number in whatever the basket's currency is                                                                                                                                                                                                                                          | 10 of a weak coin or of a strong one                 | add `CURRENCY`        |
| `MIN_TOTAL` not reached                                                            | `coupon.min_subtotal` with `amount`, written in the basket's currency and the shop's language (F-635)                                                                                                                                                                                         | the sum still to reach                               | add to the basket     |
| `MIN_ITEMS`, `BUY_X_GET_Y`                                                         | count pieces: five of one thing on a desk's draft are five                                                                                                                                                                                                                                    |                                                      |                       |
| `COUNTRY` with lower-case codes                                                    | accepted; compared upper-cased on both sides, so `it` is `IT` (F-488)                                                                                                                                                                                                                         | the rule works as meant                              |                       |
| the shop takes no codes                                                            | `201` all the same                                                                                                                                                                                                                                                                            | nobody can use it                                    | the sale rule         |
| session gone                                                                       | `401`                                                                                                                                                                                                                                                                                         | the form is kept by the screen                       |                       |

**What else changes.** Audit `coupon.create` with the id and not the word. The text can be [translated](../04-instance/translating-records.md). Global search finds it.

**Order and time.** The end of a `WINDOW` is not included: at `endsAt` the code is expired, as a campaign is (F-488).

**Can it be taken back.** J3.

### J2. Look at one, change it

1. `GET /admin/coupons/{id}` → the code, `rules`, `rulebookId`, `rulebookPublishedVersionId`. If the last is set, the screen shows the rules of the version (from [the promotion](coupon-rulebooks.md)), **not** these.
2. `PATCH /admin/coupons/{id}` `{description}`, `{code}`, `{rules}`, `{isActive}` → `200`.

**Result.** Baskets carrying it: an unpublished code's new rules count at their next read, and they are written to the promotion's draft as well, so a later publish freezes them (F-486); a published one's, as below.

**If, and else.**

| What is different                                      | The answer                                                                                                                                          | What the person sees                                                 | What they can do next |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | --------------------- |
| **rules, and its promotion is published**              | `409` `coupon.rules_governed_by_rulebook` naming the promotion, with `details.rulebookId`                                                           | "Change them in the promotion"                                       | the link              |
| **rules, unpublished**                                 | `200`; the same rules become the promotion's whole draft, in one transaction (F-486)                                                                | for a promotion of several codes, the draft is now this code's rules | publish when ready    |
| a stored `GIFT_WITH_PURCHASE` rule sent back unchanged | `200`: kept; a new or edited one is `400`                                                                                                           |                                                                      |                       |
| a new word, taken                                      | `409`                                                                                                                                               |                                                                      |                       |
| a new word, while baskets carry it                     | they follow by id                                                                                                                                   | another word in the basket                                           |                       |
| a new word, and orders that recorded the old           | `timesUsed` still rises when they are paid: the code is found through the order's held use, by id (_unverified_ beyond `effect.count_coupon_usage`) |                                                                      |                       |
| unknown, another organisation's                        | `404` `coupon.not_found`                                                                                                                            |                                                                      |                       |
| deleted between the look and the write                 | `404` `coupon.not_found` (F-487)                                                                                                                    |                                                                      | reload                |
| two people                                             | last wins                                                                                                                                           |                                                                      |                       |

**What else changes.** Audit `coupon.update`, the id only: neither the word nor what changed.

**Can it be taken back.** By hand.

### J3. A code has leaked

1. `PATCH /admin/coupons/{id}` `{isActive: false}` → `200`. At once, for every basket: it is dropped at the next read and told once. A checkout in the middle: the basket is read there too.
2. Or for good → `DELETE /admin/coupons/{id}` → `204`. Many at once: [bulk actions](../03-governance/bulk-actions.md).

**Result.** 2 takes the code **and its uses**: the counts of the whole promotion and of each customer go down by what it had.

**If, and else.**

| What is different                                       | The answer                                   | What the person sees | What they can do next          |
| ------------------------------------------------------- | -------------------------------------------- | -------------------- | ------------------------------ |
| second click; two at once                               | `404`                                        |                      |                                |
| orders made with it                                     | keep discount and word                       |                      |                                |
| **deleted and made again with the same word**           | `201`; everybody may use it again, once each | a budget spent twice | switch off instead of deleting |
| one of fifty codes of a promotion limited to 500 in all | its uses are given back to the 500           |                      |                                |
| an order with a held use is cancelled later             | nothing to give back                         |                      |                                |
| reports by code                                         | read the order's word                        | go on working        |                                |

**What else changes.** Audit `coupon.delete` with the id: which word it was is not written.

**Order and time.** The last use: two checkouts, one lock on the promotion; the loser gets `409` with the rule's reason and no order [src/services/checkout/checkout.service.ts:394-402]. An unpaid order holds its use until it is cancelled or expires, up to 48 hours.

**Can it be taken back.** The switch yes, the deletion no. A single use can be given back by an operator: [the order desk](../11-order-desk/working-an-order.md).

### J4. A buyer complains that free delivery was not given

**Where they are.** A code with `FREE_SHIPPING`; the order has a delivery fee.

1. Open the code: is the rule there, and was the code still on the order when it was placed? If so the fee is 0 (F-136, fixed); an order placed before that fix has the full fee.
2. The other ways to give free delivery: a rate of 0 for a zone, `free_over_threshold`, a [membership](../13-money/membership-plans.md), or the desk's own discount on a draft.

**If, and else.** `GIFT_WITH_PURCHASE` is refused on a new or edited rule (400): nothing puts a gift in the basket or on the order. One stored before and sent back unchanged is kept. A free item is `BUY_X_GET_Y` at 100 %. The basket's `gift` is wrapping.

## Seen as a product

1. **Fixed (F-136):** a free delivery code makes the chosen delivery cost nothing, at the checkout and on a desk's draft.
2. **Fixed (F-137):** a rule `GIFT_WITH_PURCHASE` is refused where it is written, since nothing puts the gift on an order. One stored before still answers in the preview.
3. **Fixed (F-138):** `MIN_ITEMS` and `BUY_X_GET_Y` count pieces and not lines. The preview takes a `quantity` for each line.
4. **Fixed (F-635):** `MIN_TOTAL` hands back `amountMinor`, and the refusal's `amount` is written with the basket's currency (its symbol and decimals) in the shop's language, in the cart, the dropped-code list and the rulebook preview (`src/services/coupon/reason-params.ts`).
5. Deleting gives the uses back: **deliberate** by its comment (prisma/schema/commerce/coupons.prisma:225-233), and still a way to spend a budget twice, also for the other codes of the promotion. The screen must say it; the scenario says the opposite.
6. **Fixed (F-486):** editing the rules of a code whose promotion has no published version also writes the promotion's draft, in one transaction (`src/repositories/coupon/coupon.repository.ts`, `updateCoupon`).
7. **Fixed (F-487):** a code whose row goes between the read and the write answers `404` `coupon.not_found` (`src/services/coupon/coupon-admin.service.ts`, `updateCouponForAdmin`).
8. **Fixed (F-488):** `COUNTRY` compares country codes upper-cased on both sides, and `WINDOW` excludes its end, as a campaign does (`src/services/coupon/rules/gates.ts`).
9. **Fixed (F-489):** `effect.count_coupon_usage` in `src/services/order/workflow/effects.ts` raises `timesUsed` for every code the order claimed, not only the first.
10. The audit rows of codes hold an id and no word; after a deletion nobody can tell which code it was.
11. No list of the orders or customers who used a code from here.
12. Open: should a code be unique per organisation?

## Operations told here

| Operation                    | Where  | Scenario                                                                       |
| ---------------------------- | ------ | ------------------------------------------------------------------------------ |
| `GET /admin/coupons/`        | J1     | [scenario](../../endpoints/scenarios/admin-coupons/GET_admin_coupons.md)       |
| `POST /admin/coupons/`       | J1     | [scenario](../../endpoints/scenarios/admin-coupons/POST_admin_coupons.md)      |
| `GET /admin/coupons/{id}`    | J2     | [scenario](../../endpoints/scenarios/admin-coupons/GET_admin_coupons_id.md)    |
| `PATCH /admin/coupons/{id}`  | J2, J3 | [scenario](../../endpoints/scenarios/admin-coupons/PATCH_admin_coupons_id.md)  |
| `DELETE /admin/coupons/{id}` | J3     | [scenario](../../endpoints/scenarios/admin-coupons/DELETE_admin_coupons_id.md) |
