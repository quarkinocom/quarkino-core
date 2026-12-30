# Campaigns

A campaign cuts the price itself, for a while, for some things or for all: "20 % off coats until Sunday". The buyer types nothing; they see the old price struck out, the new one, a badge and perhaps a countdown.

## Who, and what must be true first

- **Making, changing or removing a campaign is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
- **Merchandiser** with `coupons.list`, `.create`, `.edit`, `.destroy`. Campaigns belong to the whole instance.
- The `coupons` feature, for the desk and for the prices: off, no campaign applies to any price (F-139).
- Sale rules of a type: `campaigns_enabled` (on) decides whether its things take campaigns at all; `campaigns_max_discount_percent` is the most a per-cent campaign that can reach the type may take off, and the most that campaigns that stack take off together (#268), and `campaigns_stackable_default` answers for a campaign that does not say. One that reaches several types has the lowest ceiling of them, and stacks by default only when all of them say so.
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
  A --> R["Only a step that lowers the price and stays at or above 0 counts; the old price struck out; badge, end"]
  S --> R
  R --> K["Codes work on this price"]
```

**What else it tells.** Making, changing or deleting a campaign states `commerce.campaign.changed`
with its id, key, scope, switch and window (`startsAt`, `endsAt`), in the same transaction. When
it begins to run `commerce.campaign.started` is stated, and when it stops `commerce.campaign.ended` (#295):
by its window, within a minute of the edge; or with the change that did it, when it was made running, moved
across its own edge, switched off, or deleted while it ran. A storefront that caches prices rebuilds on
these ([webhooks](../../webhooks.md#the-events-a-storefront-rebuilds-on)).

## Journeys

### J1. Announce a sale

**Where they are.** Commerce → Campaigns: `GET /admin/campaigns/` → by priority, highest first, then key; also sorted by `key`, `createdAt`; `q` over key and name; ranges of making and changing; `state` for those in force now, waiting or over. Each has `isActive` (the switch) and `active` (in force this moment): a sale that is on and waiting says `true` and `false`. One campaign opens from its own link: `GET /admin/campaigns/{id}`, the list's item, behind `coupons.list`, with `targetNames`: what each of `targets` is called, null for one that is gone or kept from the reader; an unknown id is `404` `campaign.not_found`. There is no filter "in force now".

1. New. Name, key, badge of up to 60 letters.
2. How much: `PERCENT` in hundredths of a per cent (2000 is 20 %, so 12.5 % is exact), `FIXED` in minor units, `PRICE_OVERRIDE` in minor units.
3. On what: `ALL`, `CONTENT_TYPE`, `TERM`, `ENTRY`, `PRICE_LIST`, with up to 500 targets.
4. When: `startsAt` included, `endsAt` **not**. Either may be left out.
5. `priority`, `stackable`.
6. `POST /admin/campaigns/` → `201` with `percent` for show, `active`.

**Result.** From `startsAt` by the clock, every price read gives it: grid, page, cart, desk. Nothing runs at the boundary; nothing has to.

**If, and else.**

| What is different                                                                                                 | The answer                                                                                                                                                                                                                                     | What the person sees        | What they can do next                            |
| ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------ |
| a key with spaces (after trimming and lower case)                                                                 | `422` `key`: `campaign.invalid_key`                                                                                                                                                                                                            |                             | correct                                          |
| the key exists; a second click; two at once                                                                       | `409` `campaign.exists` with `key`: the index decides                                                                                                                                                                                          |                             | reload                                           |
| more than the ceiling: the lowest `campaigns_max_discount_percent` of the types it reaches, 90 by default (F-210) | `422` `value`: `campaign.percent_too_high` with `max`                                                                                                                                                                                          |                             | at most `max`                                    |
| a fixed sum without a currency                                                                                    | `422` `currencyCode`: `campaign.currency_required`                                                                                                                                                                                             |                             | pick                                             |
| a currency nobody keeps, for a fixed sum                                                                          | `422` `campaign.currency_unknown`                                                                                                                                                                                                              |                             |                                                  |
| the same, for a per cent                                                                                          | looked up as well: `422` `currencyCode`: `campaign.currency_unknown` (F-483)                                                                                                                                                                   |                             | leave it out, or pick                            |
| a target list that is needed and empty                                                                            | `422` `targets`: `campaign.targets_required`                                                                                                                                                                                                   |                             |                                                  |
| targets that are nothing                                                                                          | `201`: never checked                                                                                                                                                                                                                           | a sale on nothing           | pick, do not type                                |
| the end not after the start                                                                                       | `422` `endsAt`: `campaign.window_inverted`                                                                                                                                                                                                     |                             |                                                  |
| a date that is none                                                                                               | `422` `campaign.invalid_date`                                                                                                                                                                                                                  |                             |                                                  |
| `FIXED` 50 on a thing of 40                                                                                       | the price stands, no badge: a sum larger than the price is skipped (F-481). A sum equal to the price makes it free                                                                                                                             |                             |                                                  |
| `PRICE_OVERRIDE` 90 on a thing of 60                                                                              | 60 stands, no badge: an override at or above the price is skipped (F-481)                                                                                                                                                                      |                             |                                                  |
| `FIXED` in another currency than the price                                                                        | it does not match: no sale for those buyers                                                                                                                                                                                                    |                             | one campaign per currency                        |
| two campaigns of 60 % that stack                                                                                  | 84 % off: each takes its share of what the last left. Never more than the type's `campaigns_max_discount_percent` together: 70 % off under a ceiling of 70 (#268). One that goes deeper by itself (an override to a price) keeps its own price |                             |                                                  |
| the badge in another language                                                                                     | [translating records](../04-instance/translating-records.md)                                                                                                                                                                                   | the source words until then |                                                  |
| "until Sunday" meant with Sunday                                                                                  | `endsAt` is the first moment after                                                                                                                                                                                                             | a day short                 | the screen sends Monday 00:00 of the shop's zone |
| lost answer                                                                                                       | the key decides                                                                                                                                                                                                                                |                             |                                                  |
| `coupons` off                                                                                                     | `404`                                                                                                                                                                                                                                          |                             |                                                  |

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

1. **Fixed (F-139):** with the `coupons` feature off no campaign discounts anything, as no code does.
2. **Fixed (F-481):** an override at or above the price, and a fixed sum larger than the price, leave the price alone and wear no badge; only a sale that lands exactly on 0 is free (`src/services/catalog/campaign.ts`, `reduce`, `applyCampaigns`).
3. **Fixed (F-210):** a type's own ceiling and stacking default count, by the types the campaign can reach. A campaign over a ceiling that was lowered later can still be renamed, ended or switched off.
4. **Fixed (F-482, #268):** stacked campaigns combine multiplicatively, and together never take off more than the type's `campaigns_max_discount_percent`, or than the deepest of them takes alone (`src/services/catalog/campaign.ts`, `stackedFloor`). A lowered ceiling holds the stacks already running at once; a single campaign is still asked only when it is written.
5. **Fixed (F-483):** a per-cent campaign that names a currency has it looked up; an unknown one is `422` `currencyCode`: `campaign.currency_unknown` (`src/services/commerce/campaign-admin.service.ts`).
6. A preview "what will this do to which products, and from what to what" does not exist; the only way is to switch it on.
7. Targets are free strings of up to 500, unchecked.
8. Stale: the scenarios still skip the races as `500`; they are `409` and `404`.
9. Open: should two overlapping sales on one product be shown to whoever makes the second?

## Operations told here

| Operation                      | Where | Scenario                                                                          |
| ------------------------------ | ----- | --------------------------------------------------------------------------------- |
| `GET /admin/campaigns/`        | J1    | [scenario](../../endpoints/scenarios/admin-commerce/GET_admin_campaigns.md)       |
| `GET /admin/campaigns/{id}`    | J1    | [scenario](../../endpoints/scenarios/admin-commerce/GET_admin_campaigns_id.md)    |
| `POST /admin/campaigns/`       | J1    | [scenario](../../endpoints/scenarios/admin-commerce/POST_admin_campaigns.md)      |
| `PATCH /admin/campaigns/{id}`  | J2    | [scenario](../../endpoints/scenarios/admin-commerce/PATCH_admin_campaigns_id.md)  |
| `DELETE /admin/campaigns/{id}` | J3    | [scenario](../../endpoints/scenarios/admin-commerce/DELETE_admin_campaigns_id.md) |
