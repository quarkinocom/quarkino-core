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

**Where they are.** Commerce → Coupons: `GET /admin/coupons/` → newest first; also by `code`, `timesUsed`; `q` over code and text. `timesUsed` is a figure for the eye: limits are counted from the uses, not from it.

1. Code, text for the buyer, and rules from the list below → `POST /admin/coupons/` `{code: "spring", description, rules: [{type: "MIN_TOTAL", config: {cents: 5000}}, {type: "PERCENTAGE", config: {percent: 10}}]}` → `201`; the code comes back as `SPRING`.
2. A promotion was made with it: `rulebookId`, unpublished.
3. Tell people.

The rules. **Who and when:** `WINDOW`, `USAGE_LIMIT` (in all, per customer; per code or per promotion), `ONE_PER_CUSTOMER`, `FIRST_ORDER`, `NEW_CUSTOMER` (the same), `CUSTOMER_ALLOWLIST`, `CUSTOMER_GROUP`, `VIP_ONLY`, `AUDIENCE`, `COUNTRY`, `SHIP_TO_DIVISION`. **On what:** `SCOPE` (products, collections, brands, in or out), `MIN_TOTAL`, `MIN_ITEMS`, `CURRENCY`. **What for:** `PERCENTAGE`, `FIXED`, `CAP`, `TIERED`, `BUY_X_GET_Y`, `FREE_SHIPPING`, `GIFT_WITH_PURCHASE`. All of the first two must hold; the last are added up, capped, and never more than the things they apply to.

**Result.** Works at once, for whoever may.

**If, and else.**

| What is different                                                                  | The answer                                                               | What the person sees                                       | What they can do next |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------- | --------------------- |
| a wrong rule, an unknown key in one, an empty `SCOPE`, a limit that limits nothing | `400`: one English sentence "rules[1] (PERCENTAGE): …"                   | the first mistake only, not at its field                   | correct, send again   |
| the code is taken; second click                                                    | `409` `coupon.code_exists`                                               |                                                            | another               |
| **taken by another organisation**                                                  | the same `409`                                                           | learns that it exists somewhere, finds it on no list       | another               |
| only spaces as a code                                                              | `201`, stored as the empty word                                          | a code that cannot be typed                                | delete it             |
| no rules                                                                           | `201`: a code that takes nothing off                                     |                                                            | J2                    |
| no limit                                                                           | anybody, any number of times                                             | the screen should ask "really?"                            |                       |
| `FIXED` without `CURRENCY`                                                         | the same number in whatever the basket's currency is                     | 10 of a weak coin or of a strong one                       | add `CURRENCY`        |
| `MIN_TOTAL` not reached                                                            | the buyer is told a sum with a euro sign, in every currency and language |                                                            | see below             |
| `MIN_ITEMS`, `BUY_X_GET_Y`                                                         | count **lines**, not pieces: five of one thing on a desk's draft are one |                                                            |                       |
| `COUNTRY` with lower-case codes                                                    | accepted; never equal to the upper-case destination                      | `in`: refused for everybody; **`notIn`: shuts nobody out** | type capitals         |
| the shop takes no codes                                                            | `201` all the same                                                       | nobody can use it                                          | the sale rule         |
| session gone                                                                       | `401`                                                                    | the form is kept by the screen                             |                       |

**What else changes.** Audit `coupon.create` with the id and not the word. The text can be [translated](../04-instance/translating-records.md). Global search finds it.

**Order and time.** The end of a `WINDOW` is included, that of a campaign is not.

**Can it be taken back.** J3.

### J2. Look at one, change it

1. `GET /admin/coupons/{id}` → the code, `rules`, `rulebookId`, `rulebookPublishedVersionId`. If the last is set, the screen shows the rules of the version (from [the promotion](coupon-rulebooks.md)), **not** these.
2. `PATCH /admin/coupons/{id}` `{description}`, `{code}`, `{rules}`, `{isActive}` → `200`.

**Result.** Baskets carrying it: an unpublished code's new rules count at their next read; a published one's, as below.

**If, and else.**

| What is different                            | The answer                                                                      | What the person sees                          | What they can do next |
| -------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------- | --------------------- |
| **rules, and its promotion is published**    | `409` `coupon.rules_governed_by_rulebook` with `rulebookId`                     | "Change them in the promotion"                | the link              |
| **rules, unpublished**                       | `200`; the promotion's draft keeps the **old** ones                             | publishing it later brings the old rules back | change the draft too  |
| a new word, taken                            | `409`                                                                           |                                               |                       |
| a new word, while baskets carry it           | they follow by id                                                               | another word in the basket                    |                       |
| a new word, and orders that recorded the old | `timesUsed` no longer rises for those still to be paid: it is found by the word |                                               |                       |
| unknown, another organisation's              | `404` `coupon.not_found`                                                        |                                               |                       |
| deleted between the look and the write       | a bare `500` (from the code)                                                    |                                               | reload                |
| two people                                   | last wins                                                                       |                                               |                       |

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

**Where they are.** A code with `FREE_SHIPPING`; the basket says `freeShipping: true`; the order has a delivery fee.

1. Open the code: the rule is there. Open the order: the fee is there. Both are "right"; see below.
2. The only ways to give free delivery today: a rate of 0 for a zone, `free_over_threshold`, a [membership](../13-money/membership-plans.md), or the desk's own discount on a draft.

**If, and else.** The same with `GIFT_WITH_PURCHASE`: no gift is put in the basket or on the order; the basket's `gift` is wrapping. **Dead end** for the buyer.

## Seen as a product

1. **Found (checked):** nothing reads `freeShipping` to change a fee. The basket and the preview show it (src/services/cart/cart.service.ts:354, src/services/coupon/rulebook-admin.service.ts:385); the order takes the quoted fee (src/services/order/order-composition.ts:418, :575) under a comment at :564 that says otherwise; the desk passes the flag to a function that ignores it (src/services/order/order-desk.service.ts:728, :775). The promise is shown and not kept.
2. **Found (checked):** `giftProductIds` is collected (src/services/coupon/coupon-cart.service.ts:532) and shown in the preview; nobody turns it into a line.
3. **Found (checked):** src/services/coupon/rules/gates.ts:45 and src/services/coupon/rules/effects.ts:156-158 count lines. At the desk a line may hold many (src/services/order/order-desk.service.ts:756 multiplies the price), so "buy two, get one" never sees three of one thing. A cart of the site holds one of each (whether it can hold more is _unverified_; the sum at src/services/coupon/coupon-cart.service.ts:470 would then be too small).
4. **Found (checked):** src/services/coupon/rules/gates.ts:17: the euro sign and two decimals are fixed, for every currency and language.
5. Deleting gives the uses back: **deliberate** by its comment (prisma/schema/commerce/coupons.prisma:225-233), and still a way to spend a budget twice, also for the other codes of the promotion. The screen must say it; the scenario says the opposite.
6. **Found (checked):** src/services/coupon/coupon-admin.service.ts:111-116 changes the rules of an unpublished code and not the draft of its promotion.
7. **Found (from the code):** src/services/coupon/coupon-admin.service.ts:118-121 has no answer for a row that went: `500`.
8. **Found (checked):** `COUNTRY` compares as typed; `WINDOW` includes its end while campaigns do not (src/services/coupon/rules/gates.ts:124).
9. **Found (checked):** `timesUsed` rises only for the first code of an order (`effect.count_coupon_usage` reads the order's one code; src/services/order/workflow/effects.ts:305-311), so a second stacked code shows 0 for ever.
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
