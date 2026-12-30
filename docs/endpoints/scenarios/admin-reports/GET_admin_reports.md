---
id: GET /admin/reports/
auth: admin
feature: "—"
test: test/endpoint/admin/reports.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "The route declares NO permission. The list is filtered per report by the actor's grants, so it is a capability projection rather than a catalogue — and it can never disagree with the run endpoint, which consults the same predicate."
---

# GET /admin/reports/ — scenarios

- **Auth:** admin · **Permission:** none at the route; per report, inside
- **Test:** `test/endpoint/admin/reports.test.ts`

## The route has no guard, and that is the design

`adminReportRoutes` registers `authenticateAdmin` and nothing else. The file says why, and the
reason is worth repeating because "no permission on the route" reads like an omission:

> The gate is PER REPORT — `orders.report` for the sales figures, `users.report` for customer
> value, `inventory.report` for stock — and a route-level guard can only name one.

So the enforcement is one layer in. `listReports` resolves the actor's grants and returns
`reportsForGrants(allReports(), grants)`. The run endpoint calls the same predicate through
`prepareRun`. That shared predicate is the property worth testing: **the list and the run cannot
disagree**, because a divergence is how an operator learns a report exists by being refused it.

## What the list is, and what it is not

It is not "every report". It is "every report you may run", each with its declared filter schema so
a panel can render the form without a second round trip. An actor holding only `inventory:manage`
sees the stock reports and does not see `tax.vat_by_period` — and that absence is the security
property, not a convenience.

The scenario below asserts the projection in both directions on one actor, which is the only way to
tell a working filter from a list that happens to be short.

## Scenarios

| #   | Class  | Scenario                                                                                                  | Expect                                                                                                                                      |
| --- | ------ | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 200    | a super-admin lists the reports                                                                           | every registered report, each with `key`, `label`, `category` and its `filterSchema`                                                        |
| 2   | 200 🔴 | an actor holding only `inventory:manage` lists                                                            | the stock reports are present **and** `tax.vat_by_period` is absent                                                                         |
| 3   | 200 🔴 | the same actor runs a key the list withheld                                                               | 403 — not an empty 200, and not a 404 that hides the report's existence                                                                     |
| 4   | 200 🔴 | every key in one actor's list is runnable by that actor                                                   | no key in the list answers 403 — the list and the run agree                                                                                 |
| 5   | 401    | no cookie                                                                                                 | 401                                                                                                                                         |
| 6   | 200    | the response carries no customer PII                                                                      | no email, name or address anywhere in the catalogue body                                                                                    |
| L1  | 200 🔴 | the catalogue read with `Accept-Language: fa`, then `en` (in `test/endpoint/admin/report-labels.test.ts`) | labels, descriptions, columns, series and the new `categories` headings Persian, then English, each with its `labelKey` or `descriptionKey` |
| L2  | 200 🔴 | the same two reads, in the same file                                                                      | every filter's `label`, `description` and `options` Persian, then English, each with its key; type, `enum` and default as declared          |
| L5  | 200 🔴 | the figures a schedule may watch, read in `fa` and `en`, in the same file                                 | `alertMetrics` the same list of keys; `alertMetricLabels` each with its word and `labelKey`                                                 |

## 🔴 Why 4 is the one that matters

Scenarios 2 and 3 each test one direction and both pass against a list that is simply wrong in the
other. A list that withheld _everything_ satisfies 2, and a run endpoint that refused _everything_
satisfies 3. Only 4 — take the list this actor got, run each key, expect none of them to be
refused — establishes the agreement the design is built on.
