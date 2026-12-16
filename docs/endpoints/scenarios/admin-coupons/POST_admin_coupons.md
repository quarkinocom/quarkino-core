---
id: POST /admin/coupons/
auth: admin
feature: "—"
test: test/endpoint/admin/coupons.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "🔴 The row is written into the ROOT organisation whoever creates it (#826). Rule configs are validated at write time since #828 — every type declares the keys it reads, and an undeclared key is refused before any value is looked at."
perf:
  notBenchable: "`code` is globally unique, so every request after the first is a 409 — a bench would measure the conflict path and the harness's 99%-2xx floor refuses the record"
---

# POST /admin/coupons/ — authoring a code

- **Tier:** 4 · **Auth:** admin (`coupons.create` ← `coupons:manage`)
- **Test:** `test/endpoint/admin/coupons.test.ts`

## What one request actually writes

Two rows, in one transaction. `Coupon.rulebookId` is `NOT NULL`, so a code with no promotion behind it
cannot exist; a caller naming no rulebook gets one of its own, carrying the same rules as
`draftRules`. The transaction is the interesting part — a create that wrote the coupon and not the
rulebook would fail at the database rather than leave a code nothing backs, and S1 asserts both rows
rather than the status code that would look identical either way.

Note what the create does **not** do: it never publishes that rulebook. So a coupon authored here is
decided by `Coupon.rules` — the last fallback in `resolveRules` — and behaves exactly as authored.
It is only once somebody publishes the rulebook that this endpoint's sibling `PATCH` stops working.

## 🔴 The organisation is hardcoded (#826)

`createCoupon` opens with `const organizationId = ROOT_ORGANIZATION_ID;`. It is the only write on this
resource that does not take the acting organisation — `getCouponForAdmin`, `updateCouponForAdmin` and
`deleteCouponForAdmin` all do, and all three narrow by it.

The consequence is not a refused request. It is a 201 whose result the creator cannot read: the
coupon lands in the root organisation, `GET /admin/coupons/{id}` answers 404 on the id just handed
back, the list shows nothing, and the root organisation gains an editable discount code it did not
author. The global `code` is consumed either way, so the intended shop can never mint that code.

S13 is written the way it should behave and skipped against #826.

## The config is validated, key by key, since #828 💰

`validateCouponRules` refuses an unknown rule **type**, then checks the config against the spec the
handler declares, and only then calls `handler.validate?.(config)`. It used to do the first and the
last, and most handlers had no `validate` — so a mistyped configuration did not fail; it removed the
restriction. The readers in `rules/config.ts` return `null` for a wrong-typed value and every gate
reads `null` as _not configured_.

Three of them cost money in the customer's favour, silently, on a coupon the operator believed they
had saved:

| Written                                             | Meant                | Did                                     |
| --------------------------------------------------- | -------------------- | --------------------------------------- |
| `USAGE_LIMIT {"maxTotal": "5"}`                     | five redemptions     | **uncapped** — a string is not a number |
| `SCOPE {"includeProducts": "p1"}`                   | 10 % off one product | **10 % off the whole cart**             |
| `TIERED {"tiers":[{"minCents":100,"percent":500}]}` | —                    | a **500 %** effect                      |

All twenty-two registered types now declare a config, and `CouponRuleHandler.config` is **required**,
so a new rule type cannot be registered without one. The declaration is what is checked; `validate` is
left for the refinements a key-by-key spec cannot express — an inverted window, a `USAGE_LIMIT` naming
neither cap, a `SCOPE` naming neither an include nor an exclude list.

**An undeclared key is refused before any value is read**, which is the half a per-key type check
cannot do: every type check ever written for `maxTotal` passes `{"maxTotall": 5}`, because the key it
checks is absent and absent is legal. S17 carries all three unknown-key rows for exactly that reason.

**Stored rules are untouched** (§6.5). `npm run audit:coupon-rules` lists every stored rule set — the
coupon column, every rulebook draft, every rulebook version — that this validation would refuse, and
changes nothing; that report is the migration. S19 asserts it rather than describing it: a coupon
written straight into the database in the broken shape still applies **uncapped** through a real cart
evaluation, and the identical payload is refused through the API.

## The one race this bundle found already guarded

`createCouponForAdmin` wraps its write in a `try`/`catch` and maps Prisma's unique violation
(`isUniqueViolation` → `ConflictError`). So a concurrent double-submit answers 201 and 409, which S7
asserts — and that green is the positive control for **#842**, where the sibling campaign create,
which has only a pre-check and no catch, answers 500 under the identical race. The guard already
exists; it exists _here_.

The inverted window is worth stating as a contrast rather than a bug in isolation: it has been
`campaign.window_inverted` on `POST /admin/campaigns` since T29.11 and was a 201 here. Two promotion
mechanisms disagreed about one rule and the coupon side was the permissive one — S16 is now the pair
to the campaign scenario, not a skip pointing at it.

## Three refusal shapes, and only one of them is renderable

A caller can be refused three ways, and the panel can only mark a field on the first:

| Cause                                     | Status | Code                 | `details.fields`? |
| ----------------------------------------- | ------ | -------------------- | ----------------- |
| schema — missing `code`, unknown property | 400    | `REQUEST_VALIDATION` | **yes**           |
| the rule registry — bad type or config    | 400    | `BAD_REQUEST`        | no                |
| the code is taken                         | 409    | `CONFLICT`           | no                |

The middle row names the offending index in its message (`rules[1]: unknown rule type "NOPE"`), which
S4 and S17 both assert, but a message is a sentence rather than a field, so an operator with twelve
rules is told which index in prose and cannot be shown it inline. #828 gave every refusal a key as
well as an index (`rules[0]: unknown key "maxTotall"`), which is as far as prose goes; turning that
into `details.fields` is a shape change to the rule registry's errors and is not in this change.

| #   | Given / When                                                                                    | Then                                                                                               | Class                   |
| --- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------- |
| S1  | `code: "spring10"`, a description, one `PERCENTAGE` rule                                        | 201; the code is upper-cased; the coupon **and** its rulebook are persisted, `draftRules` matching | happy + round-trip      |
| S2  | a differently-shaped code: `MIN_TOTAL` + `FIXED`, `isActive` and description omitted            | 201; the defaults land (`isActive: true`, `description: null`, `timesUsed: 0`) and persist         | happy + round-trip      |
| S3  | no `code`; an empty `code`; an unknown property                                                 | 400 `REQUEST_VALIDATION` naming `code`, `code`, and the stray property                             | validation              |
| S4  | a rule list whose second entry is an unknown type                                               | 400 `BAD_REQUEST` whose message names `rules[1]`; nothing is written                               | validation              |
| S5  | the three configs a handler DOES validate (percent 200, empty allowlist, empty divisions)       | 400 each, and the table is still empty afterwards                                                  | validation + round-trip |
| S6  | 🔴 `DUP`, then `DUP`, then `dup`, then `"  DuP  "`                                              | 201 then 409 three times — codes are stored upper-cased and trimmed, so all three collide          | conflict                |
| S7  | 🔴 the same payload submitted twice concurrently                                                | one 201 and one 409; exactly one row — and this is the **positive control** for #842               | conflict                |
| S8  | a Persian description with an em dash and Eastern Arabic digits                                 | 201; the string returns byte for byte and persists unchanged                                       | happy + round-trip      |
| S9  | a 64-character code and a 500-character description; then 65 and 501                            | 201 and persisted; then 400 naming `code` and `description`                                        | validation              |
| S10 | any successful create                                                                           | one `coupon.create` audit row naming the actor and the new id                                      | round-trip              |
| S11 | no cookie; then an admin without `coupons:manage`                                               | 401, 403, and no row written by either                                                             | unauth + forbidden      |
| S12 | any successful create                                                                           | no credential material anywhere in the body                                                        | pii                     |
| S13 | 🔴 an admin acting as a non-root organisation creates a code                                    | it belongs to THAT organisation and they can read it back — **skipped, #826**                      | ownership + round-trip  |
| S14 | `USAGE_LIMIT` with a string, a typoed key, a negative, a string per-customer                    | 400 each, and nothing is written                                                                   | validation              |
| S15 | `SCOPE` with a string, `TIERED` at 500%, `CURRENCY`/`COUNTRY`/`CUSTOMER_GROUP` with a string    | 400 each, and nothing is written                                                                   | validation              |
| S16 | a `WINDOW` whose end precedes its start                                                         | 400, the same refusal `POST /admin/campaigns` already answers                                      | validation              |
| S17 | 💰 twenty-two configs: wrong type, undeclared key, missing key, inverted window, a 500% tier    | 400 each, every message naming `rules[0]` and the key; the table is empty afterwards               | validation              |
| S18 | the well-formed neighbour of every row in S17                                                   | 201 each — the refusals discriminate, they do not refuse the shape wholesale                       | happy                   |
| S19 | 💰 a `USAGE_LIMIT {"maxTotal": "5"}` written straight into the database, then applied to a cart | it still applies **uncapped**; the same payload through the API is a 400 (§6.5)                    | round-trip + validation |

**Not applicable:** `notfound` (no id in the request), `list`, `feature-gate` (instance-wide,
unflagged), `locale` (the description is authored, not translated), `ratelimit` (admin default tier).
