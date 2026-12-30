---
id: PUT /admin/dashboard/layout
auth: admin
feature: "—"
test: test/endpoint/admin/dashboard-and-navigation.test.ts
dependsOn:
  - GET /admin/dashboard/widgets
settings: []
i18n: n/a
notes: "🔴 Refuses a layout it could not resolve later — except when the widget's FEATURE is off (#807). #932: an unknown widget key is a 422 naming `widgets`, not a 400."
perf:
  notBenchable: "FIXED in wave 3 W3.15 (#808) — the collision is gone and the endpoint is benchable again; this note stays only until a run against a seeded dataset produces the record, because a record is a measurement and cannot be inferred from a passing test"
---

# PUT /admin/dashboard/layout — scenarios

- **Auth:** admin, any · **Test:** `test/endpoint/admin/dashboard-and-navigation.test.ts`
- **Named references (#932):** `test/endpoint/admin/named-reference-refusals.test.ts` — the 422-with-its-field row, beside the 404 control on `GET /admin/dashboard/widgets/{key}`

## Why the save validates at all (issue AC 3)

A layout is read back on every dashboard load, by a client that cannot explain a tile that will not
render. So the moment to refuse a widget key is when it is **saved**, while the operator is looking
at the thing they just did — not on the next load, as a card that silently fails.

`validateItem` refuses four ways: an unknown key (**422 naming `widgets`** since #932 — it is a word
in the body, so the panel can mark the card), one whose capability the caller lacks (403), a size the
widget does not declare (400), and a duplicate key in the same body (400).

The 422 and the 403 are deliberately different answers to different questions — _"I do not know that
word"_ and _"you may not use that one"_ — and the same message key,
`dashboard.unknown_widget`, stays a **404** on `GET /admin/dashboard/widgets/{key}`, where the path
addresses the widget itself. `docs/api-contract-standards.md` §1 is the rule; both sides are pinned
in `test/endpoint/admin/named-reference-refusals.test.ts`.

The refusal must also leave the previous arrangement **intact**. A rejected save that had already
replaced the layout would cost the operator their dashboard for a typo, which is why the scenario
asserts the old arrangement is still there afterwards rather than only asserting the status.

## The read is forgiving where the write is strict

`getLayout` filters out a saved widget that has left the registry, or whose capability the admin has
since lost — it never 500s and never leaks. That asymmetry is deliberate and worth stating: a
capability can be revoked after a layout was saved, and the operator should lose the tile, not the
dashboard.

## 🔴 Except for the feature (#807)

`validateItem` checks existence, capability and size, and never looks at `def.feature`. So a widget
whose feature is disabled still saves, and then loads through the single-widget read, which does not
check the feature either. Same gap, two layers, one issue.

Asserted as it behaves — S12 saves a disabled feature's widget and expects the 200 — so the fix
inverts a named line rather than silently starting to pass.

## 🔴 It cannot be benchmarked, and why that is a finding (#808)

At the standard ten connections the harness refused to write a record:

```
Error: only 33.7% of responses were 2xx (floor 99%) — this run measured the error path,
not PUT /admin/dashboard/layout.
```

`replaceLayoutForAdmin` deletes the admin's rows and re-inserts them inside a transaction. The
transaction makes each save atomic; it does not serialise two of them against each other, so under
READ COMMITTED both delete, and the second insert violates the unique key on
`(adminId, widgetKey)`.

At `--connections 1` the same run is clean: **p95 8 ms, p50 5 ms**. So the endpoint is correct in
isolation and fails only under concurrency against one admin — and the realistic trigger is not load
but a **double-click on Save**.

The consequence for this document is that the endpoint has **no performance floor**, and a future
regression here would be invisible. That is the reason it is filed rather than shrugged at, and the
reason the `notBenchable` note names an issue instead of a design decision.

The single-connection number is deliberately **not** recorded as a bench: every other record in this
programme was taken at ten connections, and a number taken differently, filed among them without
that context, is worse than no number.

## Fixed in wave 3, W3.15 — and what is still owed

`replaceLayoutForAdmin` takes a `pg_advisory_xact_lock` keyed on the admin
(`dashboard:<adminId>`) before the delete, so the two saves serialise instead of both deleting.
`SELECT … FOR UPDATE` was rejected because an admin saving for the FIRST time has no rows to lock,
which is exactly the case a row lock looks like it covers and does not.

Three scenarios in `test/endpoint/admin/dashboard-and-navigation.test.ts` cover it: ten concurrent
saves all answering 2xx with the stored layout equal to one of the submitted ones **in full** (a
half-landed save is still a 200 with rows, and is an arrangement nobody asked for); the lock being
keyed per admin, asserted by whether another admin's save WAITS rather than by whether it is
correct — a single global lock gives identical correct answers; and the arrangements staying
separate.

🔴 **The bench record is still owed, and the `notBenchable` note therefore stays.** A record is a
MEASUREMENT: `npm run perf:bench` boots the app against a seeded dataset, and inferring
`successRate: 1` from a green test would be filing a number nobody took. The endpoint is benchable
again; the run has not happened.

## Not applicable

`notfound` (the target is the caller's own layout), `list`, `locale`, `feature-gate` as a _working_
gate — see above, `ratelimit`.

| #   | Given / When                                                                      | Then                                                                                                                  | Class              |
| --- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S9  | one widget with a title                                                           | 200; the next dashboard read returns it, title included                                                               | happy + round-trip |
| S10 | 🔴 an unknown key, then one the caller may not have                               | 422 naming `widgets` (#932), then 403 — and the previous arrangement is untouched                                     | validation         |
| S11 | a size the widget does not declare, then a duplicated key                         | 400 both times                                                                                                        | validation         |
| S12 | 🔴 a widget whose feature is switched off                                         | **200** — it saves, and will load (**#807**)                                                                          | feature-gate       |
| S13 | no cookie, then a garbage token                                                   | 401 both times                                                                                                        | unauth             |
| L1  | 🔴 a setting outside its list (in `test/endpoint/admin/dashboard-labels.test.ts`) | 400 `dashboard.widget_config_invalid`, the widget, the setting and the choices by their labels; the keys in `details` | locale             |

## An empty save, and the tiles a feature hides (F-315, F-316)

`test/endpoint/admin/dashboard-layout-save.test.ts`

- **Saving `[]` keeps an empty dashboard.** The save writes one marker row (`widgetKey` `__empty__`,
  never a registry key) so the read can tell "saved empty" from "nothing saved yet", which still
  shows the role's default. The next non-empty save removes the marker.
- **A save only removes what the operator could see.** A stored tile whose widget's feature is off
  is not in the request and its row is left alone, so switching the feature back on restores the
  tile where it was. Every other row not in the request is deleted, as before.
