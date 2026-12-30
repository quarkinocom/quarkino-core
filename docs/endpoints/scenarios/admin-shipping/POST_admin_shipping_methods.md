---
id: POST /admin/shipping/methods
auth: admin
feature: "—"
test: test/endpoint/admin/shipping-carriers-and-methods.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "Every reference column is validated on write: `rules` against a registry, `taxClassKey` since #904, and `formId`/`mediaAssetId` since #911. The 409 and 422 it really returns are declared since W7.6 (#914); the rate and zone writes beside it already were."
---

# POST /admin/shipping/methods — declaring a way to deliver

- **Tier:** 4 · **Auth:** admin (`shipping.create` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/shipping-carriers-and-methods.test.ts`

## Behaviour is data, so the defaults are contract

T29.21 deliberately stopped branching on `deliveryType` and moved the behaviour into five booleans.
`deliveryType` survives for display and back-compatibility only. That makes the defaults load-bearing:
a method created with two fields gets `requiresAddress: true`, `producesShipment: true`,
`chargesRate: true`, `requiresPickupLocation: false`, `requiresSlot: false` — a plain home delivery —
and every one of those is read on the storefront. S2 asserts all five plus `rules: []` and
`enabled: true`, because a default that drifted would change every future method silently.

## Four reference columns, all four checked

`assertRulesValid` runs `validateShippingRules` before the write and refuses **422** naming
the rule by its place, counted from one, and its label (`details.fields` has the index). That is the standard this endpoint sets for
itself. S4 asserts it in both shapes: an unknown type, and an entry that is not a `{ type, config }`
object at all.

The handler used to accept three other references without looking at any of them. All four are checked
now:

| column         | points at                  | checked on write    |
| -------------- | -------------------------- | ------------------- |
| `rules[].type` | the shipping rule registry | **yes**, 422        |
| `taxClassKey`  | a registered tax class     | **yes**, 422 (#904) |
| `formId`       | an M9 `Form`               | **yes**, 422 (#911) |
| `mediaAssetId` | a media asset              | **yes**, 422 (#911) |

None of them has a database relation, so nothing catches them later either — which is why the door is
where the check belongs. They were separate scenarios because the consequences differ in kind, and
that is why the money one was taken first: a wrong tax class charged, invoiced and reported VAT under
a class the operator did not choose — measured at 22% where 10% was configured. `formId` is the one
that silently drops a **required** checkout answer, and since #911 a dangling one refuses the checkout
rather than skipping the question. S7 and S8 assert the two references, S8b is their control, and both
bad references are named in ONE answer: an operator fixing one should not have to submit again to be
told about the other.

🔴 **The refusal is at the WRITE door only.** `componentsFor` still falls back rather than throwing,
deliberately: making the resolver strict would turn a misconfiguration into a failed checkout for
every customer of that shop, which is worse than the wrong rate it replaces. The gap was always
upstream. See `docs/api-versioning.md` for the break this took and why.

## Two of its real answers were undocumented (#914)

The route declared `201, 400, 401, 403` while returning **409** on a duplicate key and **422** on
invalid rules, both proved below. The carrier create beside it declared both, which is what made this
a slip rather than a decision: two writes on one surface disagreeing about the same two statuses.
Declared since W7.6, on the `PATCH` as well.

🔴 **S9 used to assert the gap** — "declares neither 409 nor 422" — with a note saying to delete it
once fixed. It is rewritten instead: a scenario that asserts a defect goes green by the fix not
existing, and the half worth keeping is the pair. It now asserts that both statuses are declared AND
that each uses the shared `ErrorResponse` envelope, because a locally re-declared error shape
silently drops every `details` key it does not name — and `details.fields.rules`, naming the offending
rule index, is the whole reason the 422 is worth having.

| #   | Given / When                                                                    | Then                                                                                       | Class              |
| --- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------ |
| S1  | a fully specified method: courier, description, flags, `maxOffers`, `sortOrder` | 201; every field persists, including the negative `sortOrder`                              | happy + round-trip |
| S2  | `{ key, title }` and nothing else                                               | 201; the five behaviour flags take their documented defaults, `rules: []`, `enabled: true` | happy + round-trip |
| S3  | no `key`; `key: "Bad Key"`; a 121-char `title`; `maxOffers: 0`; then `51`       | 400 `REQUEST_VALIDATION` each, naming the offending field                                  | validation         |
| S4  | `rules: [{ type: "no_such_rule" }]`; then `rules: [{ nope: 1 }]`                | 422 `VALIDATION_FAILED` both, `details.fields.rules` naming index 0                        | validation         |
| S5  | the same `key` twice                                                            | 409 `CONFLICT`; exactly one row afterwards                                                 | conflict           |
| S6  | 🔴 `taxClassKey: "no-such-class"`, on a shop that HAS classes                   | 422 `VALIDATION_FAILED` naming `taxClassKey`; no row written — **#904**                    | validation         |
| S6b | a known `taxClassKey`                                                           | 201; stored unchanged — the control against a check that refuses every key                 | validation         |
| S6c | `taxClassKey: null`                                                             | 201; the documented fallback to the order's default is untouched                           | validation         |
| S6d | 🔴 the create's own answer, and an update that never mentions the key           | `taxClassResolved` on both — computed from the ROW, so an untouched bad key still reports  | round-trip         |
| S7  | 🔴 `formId: "no-such-form"`                                                     | should refuse — **skipped, #911** (today 201, and checkout stops asking)                   | validation         |
| S8  | 🔴 `mediaAssetId: "no-such-asset"`                                              | should refuse — **skipped, #911** (today 201)                                              | validation         |
| S9  | the published spec for this operation and for the `PATCH`                       | both declare 409 and 422, each in the shared envelope — the document half of S4 and S5     | validation         |
| S10 | any successful create                                                           | one audit row: `shipping.create`, `targetType: "shipping"`, `metadata.resource: "method"`  | round-trip         |
| S11 | no cookie; an admin without `shipping:manage`; a customer                       | 401, 403, 403 — and no row written by any of them                                          | unauth + forbidden |

**Not applicable:** `notfound` (no id in the request), `list`, `ownership` (instance-wide by ruling),
`feature-gate`, `locale`, `pii`, `ratelimit`.
