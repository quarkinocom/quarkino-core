---
id: PUT /admin/features/
auth: admin
feature: n/a
test: test/endpoint/admin/features.test.ts
dependsOn:
  - PATCH /admin/features/{key}
settings: []
i18n: n/a
notes: "Guarded by `features.config`, the same as the single toggle — it was `features.list`, the READ permission, on the more powerful of the two (#952, fixed W2.14). Both resolve to `features:manage` today, so the fix is latent and the assertion below is unchanged by it."
---

# PUT /admin/features/ — setting many at once

- **Auth:** admin (`features.config` ← `features:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/features.test.ts`

## Already covered elsewhere

M23 T23.3 proves the bulk setter applies in dependency order with per-key partial success.
Referenced.

## The most powerful route named the read permission (#952 — fixed)

| route                         | what it does       | permission named     |
| ----------------------------- | ------------------ | -------------------- |
| `GET /admin/features/`        | read the catalogue | `features.list`      |
| `PATCH /admin/features/{key}` | toggle one         | `features.config`    |
| `PUT /admin/features/`        | set **many**       | `features.config` ✅ |

This route can switch off every non-core module in one request, and disabling a feature 404s its
endpoints, removes its nav items and removes its widgets. It declared `features.list`.

It was never exploitable: both resolve to the single capability `features:manage`, and a role stores
coarse capabilities so nothing finer can be held. S2 asserts that equal protection, and it asserts
the same thing before and after the fix — which is exactly why this could not have been found by a
test and had to be found by reading the declaration against the vocabulary.

`catalog.ts` declares `features` with actions `[...READ, "config"]`, so `config` is a real verb in
the language this file is written in; the read verb on a write route was wrong in that language. The
general form is now a rule: `_meta/route-permission-shape.test.ts` fails any write endpoint whose
declared permission is a read action, unless the endpoint is a declared POST-as-query.

## What S1 asserts beyond the response shape

The bulk setter calls `setFeature` per key rather than writing rows directly, which is what makes
the cache bust and the per-key audit come along for free. A rewrite that batched the writes would
keep the response identical and quietly lose both, so S1 asserts the live gate and the audit's
`targetId` as well as the per-key results.

It also asserts the row **count**: an unknown key in the batch writes nothing, so a per-key failure
is a failure rather than a partially applied row.

## Scenarios

| #   | Class              | Expect                                                        |
| --- | ------------------ | ------------------------------------------------------------- |
| S1  | happy · round-trip | 200 — per-key results, live gate, per-key audit, no stray row |
| S2  | forbidden          | 403 — equal protection today; `features.config` since #952    |
| S3  | validation         | 400 — a non-boolean value, refused by the body schema         |
| S4  | unauth             | 401 — nothing written                                         |

## A refused row says why (F-317)

`test/endpoint/admin/features-switch.test.ts`. A row that failed carries `errorKey` (the registered
key the single switch answers with: `feature.has_active_dependents`, `feature.missing_dependencies`,
`feature.core_cannot_disable`, `feature.unknown`), `details` (`key`, and `dependents` or
`dependencies` as lists) and `error` as the message in the caller's language. Before, the row held
the exception's English default and the reason was lost.
