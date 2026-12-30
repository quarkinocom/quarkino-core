# Coupon rulebooks

A rulebook is the promotion behind codes: one set of rules, written as a draft, tried, published as a version that never changes, and redeemed by one code or by two hundred. One person writes, another may publish.

## Who, and what must be true first

- **Merchandiser** with `coupons.list`, `.view`, `.create`, `.edit`. **Publisher** with `coupons.publish.create` (`coupon_publish:manage`), which `coupons:manage` does not hold.
- The `coupons` feature. A rulebook belongs to one organisation. The rule-type list needs `coupons.list`.
- For an audience: a [saved view](../03-governance/saved-views.md) of the users' list, owned by the person who points the draft at it; a colleague may publish it (F-144).
- **Screen.** `coupons`, the Promotions tab.

## The map

```mermaid
stateDiagram-v2
  [*] --> Draft: "made, or made by itself with a code"
  Draft --> Draft: "changed, not checked"
  Draft --> Live1: "publish, checked, version 1"
  Live1 --> Live1: "draft changed, nothing live changes"
  Live1 --> Live2: "publish, version 2"
  note right of Live2: "Baskets that took a code under version 1 keep it for reserve_ttl_hours, then read version 2"
```

## Journeys

### J1. Write a promotion

**Where they are.** Promotions: `GET /admin/coupon-rulebooks/` → every promotion, those that were made by themselves with a single code as well, each with its draft and the published version.

1. `POST /admin/coupon-rulebooks/` `{name: "Spring", draftRules: []}` → `201`.
2. "Add a rule" opens a picker → `GET /admin/coupons/rule-types` → `{items}`: every rule type the instance registers, a module's included, sorted by type. Each says `type`, `kind` (`gate`: whether the code applies; `effect`: what it takes off), `labelKey` and `descriptionKey` (`coupon.rule_type.<TYPE>` and `.description` in the catalogue), `legacy`, and its `settings`: `name`, `labelKey` (`coupon.rule_setting.<TYPE>.<name>`), `type`, `kind` (`number`, `text`, `select`, `list`, `rows`), `required`, and where they apply `min`, `max`, `options`, `unit` (`minor`, `percent`, `count`, `datetime`), `currency: "order"` on an amount (minor units of the basket's currency), `refersTo` (`product`, `collection`, `brand`, `user`, `division`, `country`, `currency`, `customer_group`) for a picker, and `fields` for the settings of one row. `atLeastOneOf` names the settings of which one must be filled (a limit needs a total or a per-customer figure), on the type or on a list of rows; `increasing` names pairs where the second must be later than the first (a window). It is read from the same declarations a code's write is checked against [src/services/coupon/rule-descriptors.ts:95-107], so a required setting there is refused when missing, with the same bounds. Not paginated: the list is the code's. The same picker serves a single code's rules ([coupons](coupons.md), J1).
3. Add rules, save as you go → `PATCH /admin/coupon-rulebooks/{id}` `{draftRules}` → `200`. The list is replaced whole; up to 100. Half a rule is saved too: nothing is checked until it is published.
4. For a segment: an `AUDIENCE` rule and `audienceViewId` of one's own saved view. Only role, status and from/to dates of the view count.
5. Come back later → `GET /admin/coupon-rulebooks/{id}`. `hasUnpublishedChanges` says that publishing would change something (the rules, or the question of the audience's view); `publishedVersion.publishedBy` names who published. Its codes: `GET /admin/coupons/?rulebookId=`.

**Result.** A draft. Nobody is affected.

**If, and else.**

| What is different                                                                            | The answer                                                                                   | What the person sees                | What they can do next                            |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------ |
| no name, over 200, over 100 rules                                                            | `400`                                                                                        |                                     |                                                  |
| an unknown rule type, a wrong key                                                            | `200`                                                                                        | looks fine                          | J2 tells                                         |
| a rule type marked `legacy` (`GIFT_WITH_PURCHASE`)                                           | listed, for reading stored rules                                                             | a choice that a new rule cannot use | hide it from "Add"; a stored one saves unchanged |
| a rule a module brings, the module off                                                       | not in the rule-type list                                                                    | no such choice                      |                                                  |
| no `coupons.list`; the `coupons` feature off                                                 | rule types: `403`; `404`                                                                     | no picker                           |                                                  |
| `SCOPE` with an empty list, a limit that limits nothing, a window that ends before it starts | each setting alone is optional; `atLeastOneOf` and `increasing` say what they owe each other | the form marks it                   | refused at publish (J3), or at a code's save     |
| a view that is somebody else's, shared or not; none                                          | `404` `coupon.audience_view_not_found`                                                       | "not found" of a view on their list | make their own copy                              |
| another organisation's, unknown                                                              | `404` `coupon.rulebook_not_found`                                                            |                                     |                                                  |
| second click on New                                                                          | two promotions of one name                                                                   | no route deletes one                | use either                                       |
| two people write                                                                             | the last list of rules wins whole                                                            | work lost                           | reload; no `If-Match`                            |

**What else changes.** Nothing is audited: neither making nor changing a draft.

**Can it be taken back.** By hand. A promotion cannot be deleted: the list only grows.

### J2. Try it

1. A made-up basket and buyer → `POST /admin/coupon-rulebooks/{id}/preview` `{currency, lines: [{unitPriceMinor: 8000, quantity: 2}], customer: {groupKey, isVip, tags}, inAudience: true, globalRedemptions: 480, at}` → `200` `{eligible, reasonKey, reason, discountMinor, freeShipping, giftProductIds}`; `reason` is the refusal's sentence in the operator's language, there when `reasonKey` is.

**Result.** The **draft** was worked out; nothing was counted or written. Everything the rules ask must be said; a real product's brand or collections are not looked up, a real customer neither.

**If, and else.**

| What is different                             | The answer                                                                                                                                         | What the person sees | What they can do next  |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ---------------------- |
| `inAudience` not said, and the draft asks     | `200`, `eligible: false`, `coupon.not_in_audience`                                                                                                 | learns that it asks  | say it                 |
| no destination, and it asks                   | not eligible, `coupon.destination_unknown`                                                                                                         |                      |                        |
| an unknown division                           | the same                                                                                                                                           |                      |                        |
| no lines, over 100, a currency of two letters | `400`                                                                                                                                              |                      |                        |
| a rule of an unknown type in the draft        | `200`, not eligible, `coupon.unknown_rule`; a wrong key of a known type is read as if it were not there                                            |                      | publishing tells which |
| `freeShipping: true`                          | shown; the checkout and the desk apply it to the order (F-136, [coupons](coupons.md))                                                              |                      |                        |
| quantities                                    | `lines[].quantity`, one when left out; `MIN_ITEMS` and `BUY_X_GET_Y` count pieces (F-138)                                                          |                      |                        |
| the reason in the reader's language           | a key and its parameters; the screen has the words. An amount comes as `amount`, written in the preview's currency and the shop's language (F-635) |                      |                        |

**What else changes.** Nothing. **Order and time.** `at` tries a day to come. **Can it be taken back.** A read in a `POST`'s clothes; pressing twice is harmless.

### J3. Publish

1. Someone else reads the draft and presses → `POST /admin/coupon-rulebooks/{id}/publish` → `201` `{rulebook, version}`.

**Result.** The draft is copied to a version with the next number, the audience's question with it; from now every **newly** typed code of this promotion is judged by it. Later changes of the view change nothing.

**If, and else.**

| What is different                                                   | The answer                                                                                                                                                                                                                                                                                               | What the person sees                                    | What they can do next                                                                           |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| no right                                                            | `403`                                                                                                                                                                                                                                                                                                    | hide the button; say who may                            |                                                                                                 |
| a wrong rule                                                        | `400` `coupon.rulebook_draft_invalid`; `details.fieldKeys` names the setting (`draftRules[1].config.maxTotal`) and what is wrong with it (`coupon.rule_…`), `details.fields` says it in the reader's language; `message` is one sentence in that language: the rule's number and kind, and what is wrong |                                                         | back to the writer                                                                              |
| an `AUDIENCE` rule, no view                                         | `400` `coupon.rulebook_audience_missing`                                                                                                                                                                                                                                                                 |                                                         |                                                                                                 |
| a view whose question holds something else than role, status, dates | `400` `coupon.rulebook_audience_invalid`                                                                                                                                                                                                                                                                 |                                                         |                                                                                                 |
| the view is the writer's and the publisher is another person        | `201`: whose view it is was settled when the draft was pointed at it (F-144)                                                                                                                                                                                                                             |                                                         |                                                                                                 |
| the view was deleted since                                          | `404` `coupon.audience_view_not_found`                                                                                                                                                                                                                                                                   |                                                         | point the draft at another view                                                                 |
| two publish at once                                                 | one `201`, one `409` `coupon.rulebook_version_taken` with the number that won                                                                                                                                                                                                                            |                                                         | look at it                                                                                      |
| **a second click**                                                  | `201`, version 2, the same rules                                                                                                                                                                                                                                                                         | numbers without meaning                                 | the screen blocks it                                                                            |
| nothing changed since the last version                              | the same                                                                                                                                                                                                                                                                                                 |                                                         |                                                                                                 |
| **an empty draft**                                                  | `201`: no rule is wrong [src/services/coupon/registry.ts:56-79]                                                                                                                                                                                                                                          | every code of it is accepted and takes nothing off      | publish again with rules                                                                        |
| a wrong version is live                                             | no un-publish and no going back                                                                                                                                                                                                                                                                          |                                                         | put the old rules in the draft (from where? only the newest version is shown) and publish again |
| baskets that already carry a code                                   | keep their version for `reserve_ttl_hours` (48 by default) after the code was applied, then read the version published now; the code's `rulesBasis` reads `fallback` (F-485). A desk draft keeps its version                                                                                             | a wrongly generous version lives on for up to that long | switch the code off: it is read live                                                            |

**What else changes.** Audit of the publish with the version's number. The rules on the codes themselves stop deciding ([coupons](coupons.md), J2).

**Order and time.** The order writes down the version it was made under. A basket honours the version recorded when the code was applied for `reserve_ttl_hours`, the time it holds its pieces, and no longer (F-485). Only redeeming takes the promotion's lock, publishing does not; a use claimed at that moment is claimed under the version its basket carried.

**Can it be taken back.** No.

### J4. Fifty codes for one promotion

1. `POST /admin/coupon-rulebooks/{id}/coupons` `{codes: ["ANNA", …], description}` → `201` with all of them; 1 to 200, all or none.
2. Give them out. `USAGE_LIMIT` with `scope: "rulebook"` counts over all of them.

**If, and else.**

| What is different                             | The answer                                                         | What the person sees       | What they can do next                                 |
| --------------------------------------------- | ------------------------------------------------------------------ | -------------------------- | ----------------------------------------------------- |
| twice in the list, also by other capitals     | `409` `coupon.bulk_code_duplicated` with `code`, `index`, `first`  | which rows                 |                                                       |
| one is taken, perhaps by another organisation | `409` `coupon.bulk_code_exists` with `code`, `index`; none is made | the first only             | change it, again                                      |
| second click, lost answer                     | `409` on the first                                                 | means "they are there"     | list by `q`                                           |
| **the promotion is not published**            | `201`: the codes are typed, accepted, and take **nothing** off     | buyers with a code worth 0 | publish first; they take the version when typed again |
| another organisation's promotion              | `404`                                                              |                            |                                                       |
| codes made by the system                      | none: they are made by the screen                                  |                            | a generator there                                     |

**What else changes.** One audit `coupon.create` per code. **Order and time.** One transaction. **Can it be taken back.** Switch off or delete one by one, or by [bulk actions](../03-governance/bulk-actions.md); `GET /admin/coupons/?rulebookId=` lists the codes of this promotion.

## Seen as a product

1. **Fixed (F-144):** whoever may publish may publish a promotion a colleague wrote, its audience included. Only the owner of a saved view can point a draft at it.
2. No un-publish, no list of versions, no comparing, no going back: only the newest is readable, and an order names an id that no screen can open.
3. Every press is a version, also of nothing new.
4. **Fixed (F-485):** a basket honours the version recorded when a code was applied for `reserve_ttl_hours` (48 by default) and no longer; after that the version published now applies and `rulesBasis` reads `fallback`. A desk draft has no end (`src/services/coupon/coupon-cart.service.ts`, `resolveRules`).
5. Codes on an unpublished promotion are accepted with a discount of 0: worse than a refusal. The fallback is at src/services/coupon/coupon-cart.service.ts:370-376.
6. Writing and changing a draft leaves no audit; the one who publishes cannot see who wrote.
7. Promotions made by themselves with single codes fill the list; nothing tells them apart, none can be deleted.
8. The repository can move a code to another promotion; the route does not offer it.
9. Open: should publishing one's own draft be refused, as a second pair of eyes?
10. **Fixed (#172):** the rule types say what holds between settings (`atLeastOneOf`, `increasing`), and a refusal names the setting by key [src/services/coupon/rule-descriptors.ts, src/services/coupon/registry.ts].

## Operations told here

| Operation                                   | Where | Scenario                                                                                               |
| ------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------ |
| `GET /admin/coupons/rule-types`             | J1    | [scenario](../../endpoints/scenarios/admin-coupons/GET_admin_coupons_rule-types.md)                    |
| `GET /admin/coupon-rulebooks/`              | J1    | [scenario](../../endpoints/scenarios/admin-coupon-rulebooks/GET_admin_coupon-rulebooks.md)             |
| `POST /admin/coupon-rulebooks/`             | J1    | [scenario](../../endpoints/scenarios/admin-coupon-rulebooks/POST_admin_coupon-rulebooks.md)            |
| `GET /admin/coupon-rulebooks/{id}`          | J1    | [scenario](../../endpoints/scenarios/admin-coupon-rulebooks/GET_admin_coupon-rulebooks_id.md)          |
| `PATCH /admin/coupon-rulebooks/{id}`        | J1    | [scenario](../../endpoints/scenarios/admin-coupon-rulebooks/PATCH_admin_coupon-rulebooks_id.md)        |
| `POST /admin/coupon-rulebooks/{id}/preview` | J2    | [scenario](../../endpoints/scenarios/admin-coupon-rulebooks/POST_admin_coupon-rulebooks_id_preview.md) |
| `POST /admin/coupon-rulebooks/{id}/publish` | J3    | [scenario](../../endpoints/scenarios/admin-coupon-rulebooks/POST_admin_coupon-rulebooks_id_publish.md) |
| `POST /admin/coupon-rulebooks/{id}/coupons` | J4    | [scenario](../../endpoints/scenarios/admin-coupon-rulebooks/POST_admin_coupon-rulebooks_id_coupons.md) |
