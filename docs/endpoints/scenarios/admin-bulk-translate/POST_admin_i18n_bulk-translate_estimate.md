---
id: POST /admin/i18n/bulk-translate/estimate
auth: admin
feature: "—"
test: test/endpoint/admin/bulk-translate.test.ts
dependsOn:
  - POST /admin/entries/
settings:
  - bulk_translate_max_entries
  - i18n_active_locales
i18n: n/a
notes: "Writes nothing and meters nothing — the one place the price is said out loud, and deliberately cheaper to call than the spend it describes."
---

# POST /admin/i18n/bulk-translate/estimate — scenarios

- **Auth:** admin (`content.*.view` ← `content:manage`)
- **Test:** `test/endpoint/admin/bulk-translate.test.ts`

## What this endpoint is for

This instance has **no hard spend ceiling** — the owner's explicit call (T45.0a), with the risk
stated and the controls chosen to be visibility ones instead. Bulk translation is where that policy
meets a single button: one click can buy up to two hundred entries' worth of machine translation.
The estimate is the control. It is not advisory copy, and it is not a cache of one either — it runs
the **job's own arithmetic** so the figure shown is the figure the run would spend.

Two properties follow, and both are asserted here rather than assumed:

- **It must cost nothing to ask.** No run row, no child job, no audit line, no ledger row, no queue
  entry. An estimate that left a trace would make "look before you spend" a thing operators learn
  to avoid.
- **It must be answerable when the spend is not.** The start is in the `metered` tier (30 an hour
  per actor) and refuses outright when every provider's breaker is open; the estimate is in
  `authenticated-write` (the deployment ceiling, 100 a minute) and answers through both. Refusing
  the estimate alongside the start is what pushes an operator into starting blind, which is the
  failure this whole surface exists to prevent.

## 🔴 The quote the operator saw is not carried into the spend

The start takes the **estimate's body, verbatim** — `entryIds`, `targetLocales`, `force` — and
`additionalProperties: false` means a client cannot add anything to it. The price is not in the
body. So the start recomputes the figures server-side and freezes _its own_ recomputation on the run
row; if the provider's price changed between the quote and the click, the operator confirmed one
number and the record says another, with nothing in either response saying so.

AC 1 reads "the stored figures are what the operator was told, not what the price later became".
The second half holds — a price change _after_ the start cannot rewrite the run. The first half
holds only while the price is stable across the confirm step. Filed as **#967**; S9 below asserts
what the code actually does, which is the honest assertion, and the fix is a contract change
(an optional quoted figure the server compares, refusing on mismatch) and so not this bundle's to
make.

## A reachable status the contract did not mention (#969)

A target locale this instance has not enabled is refused by `assertEnabledLocale` with the domain
`ValidationError`, which is **422** by construction. Both POSTs declared 400, 401, 403 and 404 (and
429 on the start) and neither declared 422, so a generated client had no error shape for a refusal it
will really see. The neighbouring `i18n.routes.ts` already declared 422 on two routes, which is what
made it an omission rather than a decision. Declared on both since W7.6 — on both, because the start
recomputes the estimate and reaches the same refusal, and declaring it on one of a pair leaves the
other exactly as undocumented as before.

S7 asserted the behaviour rather than the omission, so the fix needed no new test — only the
assertion that the document now agrees, which sits beside it.

## Figures of zero, not a figure that is missing

With no translation provider configured the response still carries every figure, at zero, plus
`providerConfigured: false`. That is the difference between _free_ and _unpriced_: the schema's
`required` list keeps the numbers present, and the flag is the only thing that says the zero means
"nobody to ask" rather than "this costs nothing".

## An unknown entry id is a 404, and it is the whole request

`estimateBulkTranslation` compares `entries.length` against the requested ids and throws rather
than pricing the ones it found. A partial estimate would be the worst possible answer here: it
would **understate** the spend by exactly the entries it silently dropped, and the operator would
confirm the lower number.

## Scenarios

| #   | Given / When                                                                                                      | Then                                                                                                                                    | Class       |
| --- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| S1  | Two entries with a headline and a body, one target locale, a provider priced at 2,000,000 minor per million units | 200; `units` is the exact source-character count, `estimatedCostMinor` the job's own `costOf`, `translatable: 2`, `skipped: []`         | happy       |
| S2  | One entry, `targetLocales` omitted, two active locales                                                            | 200; `targetLocales` is every active locale except the entry's own, and the figures scale with it                                       | happy       |
| S3  | An estimate over a two-entry selection                                                                            | No `BulkTranslationRun`, no `TranslationJob`, no `AuditLog` row, no `ModelUsage` row, and nothing waiting on the real translation queue | round-trip  |
| S4  | The same estimate called twice                                                                                    | Byte-identical bodies, and the four row counts of S3 are still zero — asking twice is still free                                        | round-trip  |
| S5  | No translation provider configured                                                                                | 200 with `providerConfigured: false` and every figure present at `0` — unpriced, not free                                               | happy       |
| S6  | `{}` as the body                                                                                                  | 400 `REQUEST_VALIDATION` with `details.fields` naming `entryIds`                                                                        | validation  |
| S7  | `entryIds: []`; 201 ids; a target locale this instance has not enabled                                            | 400, 400, then **422** `VALIDATION_FAILED` naming `locale` — declared on both POSTs since #969                                          | validation  |
| S8  | One real entry and one id that does not exist                                                                     | 404 `entry.not_found`; no partial figure is returned                                                                                    | notfound    |
| S9  | `bulk_translate_max_entries: 2`, three entries; then two                                                          | 400 `translation_bulk.too_many` naming the max; the two-entry call answers 200 — the setting refuses the third, not the feature         | validation  |
| S9b | 🔒 `force`, two entries, one with a published version and no `content.*.publish` (#258)                           | that entry in `skipped` with `published_needs_publish`; the other goes on                                                               | `forbidden` |
| S10 | No cookie, then a garbage token                                                                                   | 401 both times, with no `details.fields` — the gate runs in `onRequest`, ahead of the body                                              | unauth      |
| S11 | A signed-in customer                                                                                              | 403 `Administrator access required` — not 401, and not the same answer as a guest                                                       | forbidden   |
| S12 | An admin whose role does not hold `content:manage`                                                                | 403, and no figures in the body                                                                                                         | forbidden   |

**Not applicable.** `conflict` — the estimate writes nothing, so there is nothing to collide with.
`ownership` — the selection is scoped to the caller's organisation by `whereForOrg` and a foreign
entry is a 404 by the S8 path, not a separate owner check. `pii` — the response carries figures
only; no entry text, no actor. `list` — not a collection: `skipped` is bounded by the same
`entryIds` the caller sent. `locale` — no translatable text in the response; `?locale=` is a
protocol parameter the validator injects into every querystring, so it is accepted here and means
nothing. `feature-gate` — the route declares none. `ratelimit` — the estimate sits at the
deployment ceiling rather than a bespoke limit, and its _not_ being refused alongside the start is
the property worth asserting; it is S13 in the start's document.

## Cross-references, not copies

`test/integration/bulk-translate.test.ts` already owns the **economics**: the memory's share priced
apart (AC 3), the per-character arithmetic against a stored approved unit, and the ceiling at the
service boundary. This document adds the HTTP envelope those tests never see — statuses, the
validation details, the gate — and the absence claims above, which the integration file cannot make
because it mocks the queue.
