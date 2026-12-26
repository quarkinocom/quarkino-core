# Sale rules

A content type that is sold has rules: whether stock is held while a customer decides, which shipping
methods may carry it, how tax is shown, which payment methods are offered, what the wallet may pay.
They belong to the **type**, so two kinds of product can be sold differently in one shop. One screen
shows them as panels, each owned by a part of the product, and the server sends the form itself: the
panels, their fields, limits, choices and labels, and where each value comes from.

## Who, and what must be true first

- **Any operator** may call these three operations; the route asks for no permission. What they see
  and may write is decided panel by panel:

| Capability          | Panels                                                                                                                       |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `settings:manage`   | currencies, tax, general, product_code, inventory, customer, invoice, reservation; and the switch that makes a type sellable |
| `orders:manage`     | digital, payment, wallet, fulfillment                                                                                        |
| `coupons:manage`    | coupons, campaigns                                                                                                           |
| `shipping:manage`   | shipping                                                                                                                     |
| `order_desk:manage` | order_desk                                                                                                                   |

- **Feature switches** remove panels: `cart` off removes shipping, coupons, digital, payment, customer,
  invoice, reservation, order_desk and fulfillment; `wallet` off removes wallet.
- The commerce module must be in the instance, and the content type must exist. A type that is not
  sold has rules all the same; they wait for `enabled`.
- A save also asks the operator to speak for the instance (acting in the root organisation, or holding
  the permission with `:all_orgs`): otherwise 403 `sale_rules.rules_are_the_instances` (F-041). The
  read and the preview do not ask it.

## The map

```mermaid
flowchart TD
  q["What is the rule for this type?"] --> t{"stored on the type?"}
  t -->|"yes"| tv["source: type"]
  t -->|"no"| s{"one of six older settings?"}
  s -->|"has a value"| sv["source: setting"]
  s -->|"no"| d["panel default, then code default<br/>source: default"]
  tv --> use["cart, checkout, orders, tax"]
  sv --> use
  d --> use
  save["PUT"] -->|"writes type level"| tv
  tv -->|"PUT the key as null"| s
  use --> e{"type enabled?"}
  e -->|"no"| nf["commerce answers 404<br/>sale_rules.not_enabled"]
```

## Journeys

### J1. Open the sale rules of a type

**Where they are.** A content type's page, the "sale rules" tab.

1. It opens → `GET /admin/content-types/{key}/sale-rules`, by the type's **key** → `enabled`, the
   panels this person may see with fields, limits, choices and translated labels, their values, the
   `source` of each, and `updatedAt`. The answer must not be cached and says so.
2. The screen marks inherited values ("from settings", "default") and those set here.
3. A field with `dependsOn` is greyed until its controller has the needed value.

**Result.** The shop manager sees only what is theirs.

**If, and else.**

| What is different                                                                              | The answer                                                                       | What the person sees                  | What they can do next                                              |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------ |
| Unknown type key                                                                               | 404 `content.type_not_found`                                                     | not found                             | back                                                               |
| They hold none of the capabilities                                                             | **200**, no panels                                                               | an empty tab with a title             | the panel should hide the tab when `panels` is empty               |
| The cart is switched off                                                                       | 200 without the cart's panels                                                    | fewer panels                          | —                                                                  |
| The type is not sold                                                                           | 200, `enabled: false`                                                            | panels, greyed by the screen's choice | somebody with `settings:manage` turns it on                        |
| Money fields                                                                                   | whole minor units, no currency in the field                                      | a bare number                         | the screen formats by the base currency (13-money)                 |
| A select whose choices come from data: terms, shipping methods, currencies, tax classes, forms | the choices are loaded for the panels they see, forms by the acting organisation | a picker                              | a term picker lists **every** term of every taxonomy, inactive too |
| Another language                                                                               | labels follow                                                                    | —                                     | —                                                                  |

**What else changes.** Nothing.

**Order and time.** The rules are cached for 60 seconds per type for the shop; this read resolves
through that cache and takes `updatedAt` from the row.

**Can it be taken back.** A read.

### J2. Try a change before making it

**Where they are.** The same tab, a few values changed and not saved.

1. "What would change?" → `POST /admin/content-types/{key}/sale-rules/preview` with `values` → 200
   with `before`, `after` and `changes` (key, panel, from, to). Nothing is written.

**Result.** They see the difference, key by key. It is **not** a price preview: no product, no tax, no
total is computed.

**If, and else.**

| What is different                             | The answer                                                             | What the person sees                 | What they can do next    |
| --------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------ | ------------------------ |
| Any value the save would refuse               | the same refusal as the save, see J3                                   | the same message                     | correct it here          |
| They flip only `enabled`                      | 200, `changes` holds `enabled`, and `before` and `after` say it (#341) | "products of this type will be sold" | save                     |
| They flip `enabled` without `settings:manage` | 403 `sale_rules.panel_forbidden`, as the save                          | refused                              | ask                      |
| A list field sent unchanged                   | 200, not a change: lists compare by content (F-604)                    | "nothing changes"                    | —                        |
| A key sent as `null`                          | 200; `after` shows the inherited value and its source                  | the value it would fall back to      | save it to inherit again |
| `updatedAt` is stale                          | 200: not looked at                                                     | a difference against newer values    | the save will refuse     |

**What else changes.** Nothing: no audit, no alert.

**Order and time.** Any time; it promises nothing about the moment of saving.

**Can it be taken back.** Nothing to take back.

### J3. Change how a type is sold

**Where they are.** The same tab.

1. They change two values and press Save → `PUT /admin/content-types/{key}/sale-rules` with only the
   changed `values` and the `updatedAt` they read → **200** with the whole fresh view.
2. A controller and its dependent may be sent together: dependence is judged on the state the write
   would produce. A panel may also tidy its own fields (tax does), so the answer can hold a change
   nobody typed.

**Result.** The rules are stored on the type. From the next request the shop uses them: the cache for
the type is dropped.

**If, and else.**

| What is different                                                                                                                              | The answer                                                                                                                                                                                                                 | What the person sees    | What they can do next                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------- |
| Somebody saved the type since they read, sale rules or anything else                                                                           | 409 `sale_rules.stale_write`                                                                                                                                                                                               | "changed meanwhile"     | reload, put their values back, save            |
| They sent no `updatedAt`                                                                                                                       | 200, whatever happened meanwhile                                                                                                                                                                                           | nothing                 | the screen must always send it                 |
| A tenant operator, not acting for the instance                                                                                                 | 403 `sale_rules.rules_are_the_instances`                                                                                                                                                                                   | a refusal               | ask an operator of the root organisation       |
| They may write no panel at all, an empty save included                                                                                         | 403 `auth.you_do_not_have_permission_to`, unless they hold `settings:manage` (#181); nothing is written, no audit row                                                                                                      | a banner                | the tab should be read-only for them           |
| A value in a panel that is not theirs, or a field a permitted panel withholds from them                                                        | 403 `sale_rules.panel_forbidden`, naming the fields; before any other error (F-357)                                                                                                                                        | a banner                | leave those out; nothing was saved             |
| A key no panel has                                                                                                                             | 422 `sale_rules.field_unknown` on the key                                                                                                                                                                                  | on it                   | reload the form                                |
| The panel's feature is off                                                                                                                     | 422 `sale_rules.panel_unavailable`                                                                                                                                                                                         | on it                   | turn the feature on (04-instance)              |
| A dependent value while its controller is not set                                                                                              | 422 `sale_rules.field_unavailable`                                                                                                                                                                                         | on it                   | send both                                      |
| Wrong type, fraction where whole is needed, out of range, too long, wrong format, not a choice, repeated or too many items, required and empty | 422 `sale_rules.field_invalid_type`, `.field_not_integer`, `.field_out_of_range`, `.field_too_long`, `.field_invalid_format`, `.field_invalid_option`, `.field_duplicate_item`, `.field_too_many_items`, `.field_required` | on each                 | correct them: all come at once                 |
| A notice (display-only copy) is sent back                                                                                                      | 422 `sale_rules.field_not_writable`                                                                                                                                                                                        | —                       | a fault of the screen                          |
| They clear a value (`null`) to inherit again                                                                                                   | 200; the type's override is removed and the rule inherits again, source "setting" or "default" (F-356)                                                                                                                     | the inherited value     | —                                              |
| One of several values is wrong                                                                                                                 | nothing is saved                                                                                                                                                                                                           | —                       | all or nothing                                 |
| A second click                                                                                                                                 | with `updatedAt` from the first read: 409; the first answer's token must be used                                                                                                                                           | a conflict with oneself | the screen replaces the token from each answer |
| Lost answer                                                                                                                                    | unknown                                                                                                                                                                                                                    | —                       | reload and compare                             |

**What else changes.**

- Audit: `SaleRulesUpdate` on the type, its **id** as the target, as the type's own config audit
  records it (F-606), with the changed keys from and to; a list sent unchanged is no change (F-604).
- If the alert is switched on in settings, a notification `commerce.sale_rules.changed` per panel,
  naming the changed keys and who did it, never the values; one per type, panel and minute.
- The type's sale cache is dropped. Composed pages of the type are not refreshed.
- Every organisation's shop follows: types are the instance's.

**Order and time.** A cart opened before the change meets the new rule at its next step; holds already
made keep the time they were given (_unverified_ here; 12-buying tells holds). `updatedAt` is checked
once on reading and again under the type's lock at the write, so of two saves sent with the same token
the second answers 409 `sale_rules.stale_write`. Each save writes only the `sale` section, merged into
what the locked row holds, so a colleague saving the type's settings
([content-types.md](content-types.md), J5) at the same moment keeps both changes (F-177).

**Can it be taken back.** By saving the earlier values, which the audit row holds, or by sending a key
as `null` to inherit again.

### J4. Start or stop selling a type

**Where they are.** The same tab, the switch at the top.

1. They turn it on → `PUT /admin/content-types/{key}/sale-rules` with `enabled: true` → 200. It needs
   `settings:manage`.
2. Off → the same with `false`.

**Result.** Off, every commerce path for that type answers 404 `sale_rules.not_enabled`: products of
it cannot be priced, put in a cart or sold.

**If, and else.**

| What is different                    | The answer                                         | What the person sees                     | What they can do next         |
| ------------------------------------ | -------------------------------------------------- | ---------------------------------------- | ----------------------------- |
| Without `settings:manage`            | 403 `sale_rules.panel_forbidden`, fields `enabled` | refused                                  | ask                           |
| Open carts hold products of the type | 200, no warning                                    | customers meet the 404 later (12-buying) | announce first                |
| Turning it on with no rules set      | 200: defaults apply                                | it sells                                 | look through the panels first |

**What else changes.** One audit row whose `changes` holds `{ key: "enabled", panel: "enabled", from,
to }`, and, when the alert is on, a `commerce.sale_rules.changed` notification for the panel `enabled`
(F-043).

**Order and time.** Immediate.

**Can it be taken back.** Flip it again; values were kept.

## Seen as a product

1. **Fixed (F-041):** `saveSaleRulesForAdmin` takes the caller's reach and refuses one who does not speak for the instance (`assertSpeaksForTheInstance` in `src/services/commerce/sale-rules/admin.service.ts`).
2. **Fixed (F-177):** the sale-rules save writes the `sale` section alone, merged into what the row holds
   now, and the config save keeps the `sale` section the row holds now: both run under the row's lock,
   so a save of one and a save of the other made together keep both changes. The token, when sent, is
   judged under that lock. It is still optional.
3. **Fixed (F-178):** `autoShortLink` is a section `readContentTypeConfig` keeps, so saving a shipping
   rule no longer erases it.
4. **Fixed (F-043, #341):** flipping `enabled` puts `{ key: "enabled", panel: "enabled", from, to }` in the
   audit row's changes and sends the alert (`saveSaleRulesForAdmin` in
   `src/services/commerce/sale-rules/admin.service.ts`). The preview ignored it: it is one of its
   `changes` now, `before` and `after` say `enabled`, and it is refused where the save is.
5. **Fixed (F-604):** change detection compares by content (`isDeepStrictEqual`), so a list sent
   unchanged is no change, in the preview and in the audit row.
6. **Fixed (F-356):** a key sent as `null` removes the type's override and the rule inherits again
   (`mergeContentTypeSale` with `unset`, `src/repositories/content/content-type.repository.ts`).
7. **Fixed (F-605):** the three older rules without a panel (`shipping_vat_inclusive`,
   `checkout_auto_reserve`, `consent_doc_version`) are left out of `values` and `source` for a reader
   without `settings:manage` (`src/services/commerce/sale-rules/resolve.ts` `forReader`). They still
   cannot be written here (`sale_rules.field_unknown`).
8. **Fixed (F-357):** a field a permitted panel withholds is refused on writing, 403
   `sale_rules.panel_forbidden` (`src/services/commerce/sale-rules/validate.ts`).
9. **Fixed (F-606):** the audit target is the type's id, as in the type's own config audit
   (`src/controllers/commerce/admin-sale-rules.controller.ts` `putSaleRules`).
10. The preview should show money: one product, before and after. Today it shows settings.
11. Works well: the form comes from the server, and all field errors come together.

## Operations told here

| Operation                                            | Journey | Scenario document                                                                                         |
| ---------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------- |
| `GET /admin/content-types/{key}/sale-rules`          | J1      | [scenario](../../endpoints/scenarios/admin-sale-rules/GET_admin_content-types_key_sale-rules.md)          |
| `PUT /admin/content-types/{key}/sale-rules`          | J3, J4  | [scenario](../../endpoints/scenarios/admin-sale-rules/PUT_admin_content-types_key_sale-rules.md)          |
| `POST /admin/content-types/{key}/sale-rules/preview` | J2      | [scenario](../../endpoints/scenarios/admin-sale-rules/POST_admin_content-types_key_sale-rules_preview.md) |
