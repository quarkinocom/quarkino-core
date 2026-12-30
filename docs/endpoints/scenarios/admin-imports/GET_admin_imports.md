---
id: GET /admin/imports/
auth: admin
feature: "—"
test: test/endpoint/admin/imports.test.ts
dependsOn:
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "Narrower than the export catalogue by decision — an entity gains an importer by somebody deciding it should have one, not by having an exporter."
---

# GET /admin/imports/ — scenarios

- **Auth:** admin · **Permission:** per importer, and a **write** permission rather than the
  exporter's read one
- **Test:** `test/endpoint/admin/imports.test.ts`

## The mirror of the export catalogue, and deliberately not its reflection

Being allowed to take a file of prices **out** is not being allowed to put one **back**. So an
importer declares a write permission — `links.edit` for redirects, not `links.export` — and this list
is narrower than the export catalogue rather than the same one filtered differently.

S1 asserts that as a property rather than as prose: every importer key pairs with an exporter key,
and exporter keys exist that no importer pairs with. Five exporters have produced four importers, and
the gap is the decision.

## 🔴 The catalogue's leak guard is a PAIR, and a single-layer sabotage cannot reach it

The registry maps a definition to a catalogue item by hand, omitting `match.find`, `apply` and
`validateRow` — which are functions, and would serialise as source text naming internals. Measured:

| Sabotage                                                      | Reddens |
| ------------------------------------------------------------- | ------- |
| the registry spreads the definition's functions into the item | nothing |
| `importerSchema` admits `find` and `apply`                    | nothing |
| both together                                                 | S3      |

`additionalProperties: false` on the response schema is the enforcement; the registry's mapping is
the statement of intent. This is the **third** surface in this lane with that shape — the export
status read and the saved-preset row are the others — and the general rule is worth stating: a
sabotage that leaves a wire assertion green has not shown the assertion is blind. It may have shown
that the other layer is holding, which is what defence in depth is for. The cost is that a refactor
removing either layer sees nothing fail, and the second removal leaks.

What the catalogue **must** publish is `matchColumns`: the cells that identify an existing record are
the one thing an operator has to know before uploading, and a panel cannot derive them.

## This route declares no querystring

The third of the three cases on this codebase, recorded as-behaves in S5. A route with a querystring
schema refuses an unknown key and has `locale` injected into it; a route with none validates nothing.
The ledger next door is the first case and refuses `?nonsense=1`.

## Scenarios

| #   | Given / When                                                                                        | Then                                                                                                                                                                                                                          | Class      |
| --- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | The registered importers and exporters, compared                                                    | Every importer pairs with an exporter, and exporters exist with no importer — the write set is a fraction of the read set                                                                                                     | happy      |
| S2  | An operator holding `content:manage`, and one holding `audit:read`                                  | The first sees the redirect importer; the second sees an empty list — a read capability imports nothing                                                                                                                       | forbidden  |
| S3  | 🔴 Any successful read                                                                              | `matchColumns` is the importer's own, and the body names none of `find`, `apply`, `validateRow`, `exporterKey`                                                                                                                | pii        |
| S4  | No session; a signed-in customer                                                                    | 401; 403                                                                                                                                                                                                                      | unauth     |
| S5  | An unknown query parameter                                                                          | 200 — the route declares no querystring, so nothing is validated. Recorded, not repaired                                                                                                                                      | validation |
| S6  | 🔴 Every importer, and a file without each of its columns in turn (#368)                            | `required` is true exactly where the parser refuses that file; without `matchColumns` it is always refused, and with `matchAnyOf` one of them is enough                                                                       | happy      |
| L1  | 🔴 The catalogue read with `Accept-Language: fa` (in `test/endpoint/admin/transfer-labels.test.ts`) | Each importer's own `label` and `description` in Persian with its keys; each column carries the `labelKey` of the exporter column it inherits, and each of `columnParams` the `label` and `labelKey` of the exporter's filter | locale     |

**Not applicable.** `notfound` — the route takes no id; an importer the caller may not run is absent
rather than refused, which is S2. `round-trip` — a read. `conflict` — no write. `feature-gate` — not
behind a flag. `list` — a
catalogue, one row per registered importer, not paged. `ratelimit` — not metered; the upload next
door is.

## Perf

`pending`. Benchmarking is serial and belongs to the coordinator.
