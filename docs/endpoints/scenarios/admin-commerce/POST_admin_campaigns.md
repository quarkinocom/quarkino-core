---
id: POST /admin/campaigns/
auth: admin
feature: "—"
test: test/endpoint/admin/campaigns.test.ts
dependsOn: []
settings:
  - campaigns_max_discount_percent
i18n: error messages only
notes: "🔴 A concurrent duplicate `key` answers 500, not 409 (#842) — the sibling coupon create maps the same error correctly. #859 closed: an unknown currency is a 422 naming `currencyCode`, like every other bad field here."
perf:
  notBenchable: "`key` is unique, so every request after the first is a 409 — a bench would measure the conflict path and the harness's 99%-2xx floor refuses the record"
---

# POST /admin/campaigns/ — scheduling a sale

- **Tier:** 4 · **Auth:** admin (`coupons.create` ← `coupons:manage`)
- **Test:** `test/endpoint/admin/campaigns.test.ts`
- **Named references (#932):** `test/endpoint/admin/named-reference-refusals.test.ts` — the 422-with-its-field rows, beside the 404 control

## The guard this endpoint exists for

A mistyped `9500` where `950` was meant is a 95% sale. `campaigns_max_discount_percent` defaults to 90,
`value` is in **basis points**, and the ceiling is applied at write time — so the refusal reaches the
operator while they are typing rather than reaching a customer paying €60 for a €1,200 bag.

S5 asserts the boundary from both sides, 9000 accepted and 9001 refused, and also that the refusal
message names the ceiling as a percentage. A refusal that only says "too high" leaves an operator
guessing what the limit is, and guessing downwards costs the shop a sale it meant to run.

The second guard is quieter: a scope of `CONTENT_TYPE`, `TERM`, `ENTRY` or `PRICE_LIST` with an empty
`targets` list would be a campaign that looks scheduled and applies to nothing. S6 asserts all four,
and also that `ALL` needs none — which is what makes it a rule rather than a blanket requirement.

## Three refusal shapes, and one of them is in the wrong family

| Cause                                                | Status | Code                 | `details.fields`? |
| ---------------------------------------------------- | ------ | -------------------- | ----------------- |
| schema — missing `key`, a bad enum, a stray property | 400    | `REQUEST_VALIDATION` | yes               |
| the service — key shape, ceiling, targets, window    | 422    | `VALIDATION_FAILED`  | yes               |
| a currency that does not exist                       | 422    | `VALIDATION_FAILED`  | yes (#859)        |

The third row **answered 404 with no `details.fields` until #859**, and it is the canonical instance
of the rule now written in `docs/api-contract-standards.md` §1. `validate` called `getCurrency`,
which throws `NotFoundError` — so a bad **body field** produced a status that reads as "the campaign
was not found" and that no panel would render against the currency input, one line below a
`ValidationError` naming `currencyCode`.

The part of that issue worth more than this endpoint, and the reason the repair is a new helper
rather than a `catch`: `getCurrency` is a lookup and is right to throw a not-found **to its own
callers**. What was wrong is a validator resolving a reference on a field's behalf and inheriting the
lookup's status — and **five validators had done it**, because it is the obvious name and it asks for
nothing. `findCurrency` returns null; `test/endpoint/_meta/named-reference-answers.test.ts` fails any
field-error validator whose call graph can still reach a `NotFoundError`.

Note also that the coupon side of this bundle answers **400 `BAD_REQUEST`** for its equivalent
domain refusals. Three sibling endpoints in one bundle, three different families for "the values you
sent are wrong".

## 🔴 The pre-check is not a guard (#842)

`createCampaignForAdmin` reads `findCampaignByKey(key)` and, finding nothing, calls `createCampaign`
with no `try`/`catch`. Sequentially that produces a clean 409. Concurrently both callers pass the
pre-check, the loser hits P2002 on the unique index, and the raw Prisma error escapes as a **500** —
three whole-file runs out of three.

Exactly one row is still created; the index sees to that. What is wrong is the answer, and the fix
already exists one file over: `createCouponForAdmin` catches the same error and maps it. S11 is
written the way it should behave and skipped against #842; the coupon endpoint's own double-submit
scenario stays green as the positive control.

## The window, proved on a price rather than on a flag

A campaign is a **price**, not a discount on one — it resolves inside `resolvePrice`, so the card, the
product page, the cart and the tax base all see the same reduced number. S16 therefore authors a
campaign through this endpoint and reads the storefront in all three states of its window: 120000
before, 108000 during, 120000 after, with the badge appearing and disappearing on its own. The admin
list's `active` flag (that document's S2) is the same fact, derived; this is the one that is true.

| #   | Given / When                                                                     | Then                                                                                        | Class              |
| --- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------ |
| S1  | `key: "  Summer-Sale  "`, PERCENT, 1500 basis points, a badge                    | 201; key trimmed and lower-cased; every default persists (`ALL`, priority 0, not stackable) | happy + round-trip |
| S2  | a FIXED sale in `eur`, scoped to two named entries, priority 5, stackable        | 201 with `percent: null` and `currencyCode: "EUR"`; targets and flags persist               | happy + round-trip |
| S3  | no `key`; a bad `discountKind`; a negative `value`; a bad `scope`; a stray field | 400 `REQUEST_VALIDATION` naming each; nothing written                                       | validation         |
| S4  | keys the schema allows and the service does not — leading dash, spaces, upper    | 422 `VALIDATION_FAILED` naming `key`, four times                                            | validation         |
| S5  | 🔴 `value: 9000`, then `value: 9001`                                             | 201; then 422 naming `value`, whose message states the ceiling as `90`                      | validation         |
| S6  | each of the four target-requiring scopes with `targets: []`; then `ALL`          | 422 naming `targets` four times; then 201                                                   | validation         |
| S7  | FIXED and PRICE_OVERRIDE with no `currencyCode`                                  | 422 naming `currencyCode` both                                                              | validation         |
| S8  | 🔴 FIXED with `currencyCode: "XYZ"`, on the create AND the update                | 422 naming `currencyCode` both times (#859); nothing persisted                              | validation         |
| S9  | end before start; end equal to start; an unparseable date                        | 422 naming `endsAt`, `endsAt` (exclusive, so equal is empty), and `startsAt`                | validation         |
| S10 | `black-friday`, then again, then `"  Black-Friday  "`                            | 201, then 409 twice — keys are normalised before the uniqueness check                       | conflict           |
| S11 | 🔴 the same payload submitted twice concurrently                                 | one 201 and one **409** — **skipped, #842** (today the loser is a 500)                      | conflict           |
| S12 | a Persian name and badge with Eastern Arabic digits                              | 201; both strings persist byte for byte                                                     | happy + round-trip |
| S13 | 500 targets, then 501; then a 61-character badge                                 | 201 and persisted; then 400 naming `targets`, then 400 naming `badgeLabel`                  | validation         |
| S14 | any successful create                                                            | one `campaign.write` audit row naming the actor, the id and the campaign's TERMS            | round-trip         |
| S15 | no cookie; then an admin without `coupons:manage`                                | 401, 403, and no row written by either                                                      | unauth + forbidden |
| S16 | 🔴 a campaign scheduled for tomorrow, then moved to now, then to yesterday       | the storefront price is 120000, 108000, 120000 — and the badge appears and goes by itself   | happy + round-trip |

**Not applicable:** `notfound` (no id in the request), `list`, `ownership` (instance-wide by ruling —
see the list document), `feature-gate`, `locale`, `pii`, `ratelimit` (admin default tier).
