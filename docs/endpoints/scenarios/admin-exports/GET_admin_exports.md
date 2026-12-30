---
id: GET /admin/exports/
auth: admin
feature: "—"
test: test/endpoint/admin/exports.test.ts
dependsOn:
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "The list of everything this instance can be made to hand out — the widest-read surface here, reachable by the operator with the fewest capabilities."
---

# GET /admin/exports/ — scenarios

- **Auth:** admin · **Permission:** per exporter, resolved in the handler rather than at the route
- **Test:** `test/endpoint/admin/exports.test.ts`

## The route declares no permission, and it cannot

The gate is **per exporter** — `users.export` for the customers, `orders.export` for the orders,
`content_types.export` for the prices — and a route-level guard can only name one. Gating the file on
any of them would mean an operator who may export orders must first be given the right to export
customers, which is the reverse of what the split is for. So the enforcement moved one layer in: the
catalogue lists exactly what this actor may run, and running one they may not is a 403 rather than an
empty result.

That makes this endpoint's answer **caller-shaped**, and the scenario that matters is the one
comparing two callers rather than checking a single response against a fixture.

## What the catalogue has to say, and why saying it is the feature

`mayIncludePersonal` is per exporter and per caller. Without it the panel would let an operator
compose an export naming a person's column and only discover the refusal after they had submitted
it — which teaches operators that the form lies, and is how a column comes to be quietly left out of
a request that "sometimes works".

The `personal` flag on each column is the other half and is about the **column**, not the caller: two
operators see the same columns marked the same way, and differ only in `mayIncludePersonal`. Both are
asserted together in S1, because a version that returned a narrowed column list would satisfy either
one alone.

## 🔴 The leak assertion is over the KEYS, not the body text

A column legitimately called `consentSource` contains the word `source`. A substring check for
`source` — the schema detail this response must not carry — passes today and starts failing on an
unrelated rename, which is the wrong way round for a leak assertion. S2 asserts each column object's
key set is exactly `key`, `label`, `personal`, `type`.

This cost a red run while writing the file, and it is worth recording: a leak assertion written as a
substring search over a serialised body is a test whose pass depends on the vocabulary of the data.

## This route declares no querystring at all

Three cases exist on this codebase and they are easy to confuse. A route **with** a querystring schema
refuses an unknown key, because every such schema carries `additionalProperties: false`; a route with
a schema also has `locale` injected into it by the validation plugin; a route with **no** schema
validates nothing. This is the third, recorded in S6 as-behaves.

It costs nothing here — the catalogue takes no input — but a reader who assumed the first case would
also assume a filter parameter added later would be checked, and it would not be.

## Scenarios

| #   | Given / When                                                                                                   | Then                                                                                                                                                           | Class      |
| --- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | Two operators, one holding `users:manage` and one also holding `personal_data:export`, read the catalogue      | Both see `people.customers` with the same columns and the same `personal` marks; `mayIncludePersonal` is `false` for the first and `true` for the second       | happy      |
| S2  | 🔴 Any operator reads the catalogue                                                                            | No column object carries a key beyond `key`, `label`, `personal`, `type`; the body carries no `objectKey` and no `tokenHash`                                   | pii        |
| S3  | An operator holding `content:manage` only                                                                      | `catalog.prices` is listed and `people.customers` is not — the catalogue is the set this caller may run, not the set that exists                               | ownership  |
| S4  | No session at all                                                                                              | 401, with no part of the catalogue in the body                                                                                                                 | unauth     |
| S5  | A signed-in **customer**                                                                                       | 403 — they are authenticated and are not an administrator                                                                                                      | forbidden  |
| S6  | An unknown query parameter is supplied                                                                         | 200 — the route declares no querystring, so nothing is validated. Recorded, not repaired                                                                       | validation |
| S7  | An operator reads the catalogue                                                                                | `savedViewResource` is `entries` on `content.entries` and null on `catalog.prices`, which has no list with views                                               | happy      |
| L1  | 🔴 The catalogue read with `Accept-Language: fa`, then `en` (in `test/endpoint/admin/transfer-labels.test.ts`) | Each exporter's `label`, `description` and every column's `label` in Persian, then English, each with its `labelKey` or `descriptionKey`; null marks a literal | locale     |
| L2  | 🔴 The same two reads, in the same file                                                                        | Every filter's `label` and `description` in Persian, then English, each with its key; its type and what is required as declared                                | locale     |

**Not applicable.** `notfound` — the route takes no id or slug. `round-trip` — a read. `conflict` —
no write. `feature-gate` — exports are not behind a flag; an exporter's absence from the catalogue is
a permission answer, not a flag one. `list` — a catalogue rather than a paged collection, and short
by construction (one row per registered exporter). `ratelimit` — not rate-limited.

## Perf

`pending`. Benchmarking is serial and belongs to the coordinator.
