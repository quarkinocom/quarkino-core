# Campaigns

A campaign cuts the price itself, for a while, for some things or for all: "20 % off coats until Sunday". The buyer types nothing; they see the old price struck out, the new one, a badge and perhaps a countdown.

## Who, and what must be true first

- **Merchandiser** with `coupons.list`, `.create`, `.edit`, `.destroy`. Campaigns belong to the whole instance.
- The `coupons` feature, for the desk. **It does not govern the prices**: see Seen as a product, 1.
- Sale rules of a type: `campaigns_enabled` (on) decides whether its things take campaigns at all; `campaigns_max_discount_percent` and `campaigns_stackable_default` are on the panel and decide nothing (Seen as a product, 3).
- Currencies for a fixed sum ([currencies](../09-catalogue/currencies-and-rates.md)); price lists, terms, types to aim at.
- **Screen.** `campaigns` ([screens](../../admin-panel/screens.md)).

## The map

```mermaid
flowchart TD
  P["The price: typed, or from a price list"] --> C["Campaigns on, inside their dates, aimed at this thing, in this currency"]
  C -->|"none"| N["The price stands"]
  C -->|"some"| W{"The highest priority; ties by key"}
  W -->|"not stackable"| A["It alone"]
  W -->|"stackable"| S["It and every other stackable one, strongest first, each on what the last left"]
  A --> R["Never below 0; the old price struck out; badge, end"]
  S --> R
  R --> K["Codes work on this price"]
```

## Journeys

### J1. Announce a sale

**Where they are.** Commerce → Campaigns: `GET /admin/campaigns/` → by priority, highest first, then key; also sorted by `key`, `createdAt`; `q` over key and name; ranges of making and changing. Each has `isActive` (the switch) and `active` (in force this moment): a sale that is on and waiting says `true` and `false`. There is no route for one, and no filter "in force now".

1. New. Name, key, badge of up to 60 letters.
2. How much: `PERCENT` in hundredths of a per cent (2000 is 20 %, so 12.5 % is exact), `FIXED` in minor units, `PRICE_OVERRIDE` in minor units.
3. On what: `ALL`, `CONTENT_TYPE`, `TERM`, `ENTRY`, `PRICE_LIST`, with up to 500 targets.
4. When: `startsAt` included, `endsAt` **not**. Either may be left out.
5. `priority`, `stackable`.
6. `POST /admin/campaigns/` → `201` with `percent` for show, `active`.

**Result.** From `startsAt` by the clock, every price read gives it: grid, page, cart, desk. Nothing runs at the boundary; nothing has to.

**If, and else.**

| What is different                                 | The answer                                                                    | What the person sees        | What they can do next                            |
| ------------------------------------------------- | ----------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------ |
| a key with spaces (after trimming and lower case) | `422` `key`: `campaign.invalid_key`                                           |                             | correct                                          |
| the key exists; a second click; two at once       | `409` `campaign.exists` with `key`: the index decides                         |                             | reload                                           |
| more than 90 %                                    | `422` `value`: `campaign.percent_too_high` with `max`                         |                             | at most 90                                       |
| a fixed sum without a currency                    | `422` `currencyCode`: `campaign.currency_required`                            |                             | pick                                             |
| a currency nobody keeps, for a fixed sum          | `422` `campaign.currency_unknown`                                             |                             |                                                  |
| **the same, for a per cent**                      | not looked at; the database refuses: a bare `500`                             | "something went wrong"      | leave it out                                     |
| a target list that is needed and empty            | `422` `targets`: `campaign.targets_required`                                  |                             |                                                  |
| targets that are nothing                          | `201`: never checked                                                          | a sale on nothing           | pick, do not type                                |
| the end not after the start                       | `422` `endsAt`: `campaign.window_inverted`                                    |                             |                                                  |
| a date that is none                               | `422` `campaign.invalid_date`                                                 |                             |                                                  |
| **`FIXED` 50 on a thing of 40**                   | 0: free. There is no ceiling on sums                                          |                             |                                                  |
| **`PRICE_OVERRIDE` 90 on a thing of 60**          | 90, with the badge and "on sale"                                              | a dearer sale               | aim narrowly                                     |
| `FIXED` in another currency than the price        | it does not match: no sale for those buyers                                   |                             | one campaign per currency                        |
| two campaigns of 60 % that stack                  | 84 % off; three make 93.6 %: the limit of 90 is for each one, not for the sum |                             |                                                  |
| the badge in another language                     | [translating records](../04-instance/translating-records.md)                  | the source words until then |                                                  |
| "until Sunday" meant with Sunday                  | `endsAt` is the first moment after                                            | a day short                 | the screen sends Monday 00:00 of the shop's zone |
| lost answer                                       | the key decides                                                               |                             |                                                  |
| `coupons` off                                     | `404`                                                                         |                             |                                                  |

**What else changes.** Audit `campaign.write` with the record after. Carts are priced anew at their next read and say what moved ([cart](../12-buying/cart.md)). Pages kept by a cache may be a minute late. The daily price history takes the price of its moment.

**Order and time.** An order made at 23:59:59 has it, one made at midnight has not; what counts is the making, and a total that moved is refused if the client sent the one it showed ([checkout](../12-buying/checkout.md)). The order keeps the campaign's key.

**Can it be taken back.** J2, J3. Orders keep their price.

### J2. Change a sale that runs

1. `PATCH /admin/campaigns/{id}` `{value: 3000}` or `{endsAt: null}` → `200`. `null` clears; the key is not among the fields. What is checked is the record the change would leave.

**If, and else.**

| What is different                        | The answer                         | What the person sees           | What they can do next |
| ---------------------------------------- | ---------------------------------- | ------------------------------ | --------------------- |
| the key, an empty body                   | `400`                              |                                |                       |
| only `currencyCode: null` on a fixed sum | `422` `campaign.currency_required` |                                |                       |
| only an end before the stored start      | `422` `campaign.window_inverted`   |                                |                       |
| deleted meanwhile                        | `404` `campaign.not_found`         |                                | reload                |
| two people                               | the last wins, field by field      |                                | reload first          |
| stop it now                              | `{isActive: false}`                | prices are up at the next read |                       |

**What else changes.** Audit with before and after: the one record in this folder whose history can be read.

**Order and time.** A buyer on the checkout page sees `409` `checkout.price_changed` if their page compares.

**Can it be taken back.** From the audit row, by hand.

### J3. Delete it

1. `DELETE /admin/campaigns/{id}` → `204`. Second click, two people: `404`.

**Result.** Prices are up at once. The audit row says `deleted: true` and not even the key. Orders keep the key they had; it can be given to another campaign, which then looks like the old one in their history.

**Can it be taken back.** No. `isActive: false` is the better button.

## Seen as a product

1. **Found (checked):** src/modules/commerce/module.ts:163 closes the desk with `coupons` off, and src/services/catalog/price.service.ts:90 asks only `campaigns_enabled`: the sale goes on and nobody can stop it but by the sale rule of each type. Codes were mended so that they stop with the feature [src/services/coupon/coupon-cart.service.ts:458]; campaigns were not.
2. **Found (checked):** src/services/catalog/campaign.ts:138-139: an override may raise; a fixed sum may make a thing free; both wear the badge.
3. **Found (checked):** src/services/commerce/campaign-admin.service.ts:121 asks the rules without a type, so a type's own `campaigns_max_discount_percent` is never read and the limit is 90 everywhere; `campaigns_stackable_default` (src/services/commerce/campaign.panel.ts:28) is read nowhere.
4. **Found (checked):** src/services/catalog/campaign.ts:123-124, 158-159: stacked per cents multiply without any ceiling.
5. **Found (checked):** src/services/commerce/campaign-admin.service.ts:150-160: a per cent's currency is not looked up; a wrong one is a `500`.
6. A preview "what will this do to which products, and from what to what" does not exist; the only way is to switch it on.
7. Targets are free strings of up to 500, unchecked.
8. Stale: the scenarios still skip the races as `500`; they are `409` and `404`.
9. Open: should two overlapping sales on one product be shown to whoever makes the second?

## Operations told here

| Operation                      | Where | Scenario                                                                          |
| ------------------------------ | ----- | --------------------------------------------------------------------------------- |
| `GET /admin/campaigns/`        | J1    | [scenario](../../endpoints/scenarios/admin-commerce/GET_admin_campaigns.md)       |
| `POST /admin/campaigns/`       | J1    | [scenario](../../endpoints/scenarios/admin-commerce/POST_admin_campaigns.md)      |
| `PATCH /admin/campaigns/{id}`  | J2    | [scenario](../../endpoints/scenarios/admin-commerce/PATCH_admin_campaigns_id.md)  |
| `DELETE /admin/campaigns/{id}` | J3    | [scenario](../../endpoints/scenarios/admin-commerce/DELETE_admin_campaigns_id.md) |
