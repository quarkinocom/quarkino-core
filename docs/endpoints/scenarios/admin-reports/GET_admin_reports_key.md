---
id: GET /admin/reports/{key}
auth: admin
feature: "—"
test: test/endpoint/admin/reports.test.ts
dependsOn:
  - GET /admin/reports/
settings:
  - reports_timezone
i18n: error messages only
notes: "Two endpoints in one URL. `format=json` returns a PAGINATED envelope whose `meta` is the grand total over the whole window; `format=csv` is an M42 export that is never paginated. Comparing the two without knowing that produces a disagreement that is not a defect. Refunds are dated from `OrderRefundAttempt` since #963, and `meta.undatedRefundedMinor` reports what no attempt can place."
---

# GET /admin/reports/{key} — scenarios

- **Auth:** admin · **Permission:** the report's own, e.g. `orders.report` for `tax.vat_by_period`
- **Depends on:** `GET /admin/reports/`
- **Test:** `test/endpoint/admin/reports.test.ts`

## Existing coverage, and what is left

`test/integration/reports.test.ts` already covers the arithmetic (net/tax/gross from snapshots,
components split, reverse-charge and export buckets, per-currency grouping, the empty period, and
the EDITOR refusal, now a 404 — see below). `test/integration/report-export.test.ts` holds the exported row byte-identical
against the writer M43 T43.3d retired. Neither is re-tested here.

What is **not** covered, and is what this document adds:

1. The JSON and CSV branches are never compared to each other. The existing test is named
   "exports a CSV whose numbers match the JSON" and asserts the CSV row against a **string literal
   derived from the fixture** — so if the JSON branch started reporting different numbers, that
   test would stay green. The comparison in its title is not the comparison it makes.
2. Both branches are exercised on a single-row report, which is the one size at which the
   pagination asymmetry below cannot show up.

## 🔴 The pagination asymmetry, which is a correctness trap and not a bug

`pageRows` slices **after** the maths:

> `meta` stays the grand total over the WHOLE window while `total` is the number of rows. A client
> reconciling the figures should use `format=csv`, which is never paginated, or read every page.

So on a report with more than one page of groups:

- `rows` is twenty rows;
- `meta` is the total over **all** of them;
- the CSV carries **all** rows and no `meta` at all.

"The CSV's rows sum to the JSON branch's totals" is therefore true against `meta`, and false against
`rows` on page one. A reconciliation written the obvious way is wrong for exactly the reports big
enough to be worth reconciling. Scenario 4 pins it at a size where the difference exists.

## 🔴 The CSV is a file — and the line the comment credits is not what keeps it one

`runCsvExport` overrides the reply serializer, and says why:

```ts
// The 200 schema serialises the JSON envelope; a file must pass through
// untouched, so the serializer is overridden for this reply.
reply.serializer((payload: unknown) => payload as string);
```

The route does declare `response: { 200: runReportResponseSchema }` alongside `produces` both JSON
and CSV, so the worry is real. The attribution is not. **Deleting that line changes nothing**: the
CSV comes back byte-identical, with its header, and scenario 5 stays green. Fastify picks its
serializer by the response's content-type, and `.header("content-type", "text/csv")` two lines below
is what takes the reply out of the JSON schema's reach. The override is belt-and-braces.

Sabotaging the header instead does redden scenario 5 — but on the content-type assertion, before the
body is ever examined, so that experiment proves the header check works and says nothing about the
body. There is no sabotage available that mangles the body while leaving the header right, because
the header IS the mechanism.

So scenario 5's body assertion is a **regression guard over a structural property, not a proof**. It
is worth having: the day someone sends this reply as JSON with a CSV string inside it, the guard
speaks. It is not evidence that anything today is holding the line, and describing it as such is the
error this document nearly shipped.

## Refunds from a claim reach the report — #963 fixed

The refund column used to be gated on `refundAt`, derived from an `OrderEvent` of type `refunded` —
written by the order workflow's refund transition and by nothing else. A refund issued through a
**claim** (a return, or the statutory withdrawal) calls `refundOrderPayment` directly and writes no
such event, so it moved the money, incremented `Order.refundedCents`, and never reached the report.
The error is one-directional and silent: it can only ever **overstate the tax owed** on a VAT return,
and the report reconciles with itself the whole time.

The source is now `OrderRefundAttempt`. Both refund paths write it, inside the same locked
transaction that increments `refundedCents` — so the money and its date cannot disagree — and it is
one row per refund, which retires the aggregator's "one date for several refunds" limitation as well.
Writing an `OrderEvent` from the claim path was the other option and was declined: it would have
created a second writer of one fact, outside the lock that keeps it true. See
`docs/milestones/wave5-money.md` §9.7.

Scenario 9 is the fixture that distinguishes the two sources — an attempt row and **no** `refunded`
event, which is what a claim leaves behind — and scenario 9b is the money no attempt can date. The
claim itself is driven end to end in `test/integration/claim-refund-reporting.test.ts`, through
`raiseClaim` → `finalised` with a registered gateway; this door asserts the figure an accountant
actually reads.

**`meta.undatedRefundedMinor`** is new and is the answer to "what happened to the refund you cannot
place". An order refunded before the attempts table existed has money on it and no row to date it;
it is reported rather than dropped into a period it does not belong to, and rather than dropped
entirely, which is what the old shape did.

## Scenarios

| #   | Class      | Scenario                                                                                                                                               | Expect                                                                                                                                        |
| --- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 200        | JSON over a window with orders                                                                                                                         | rows grouped by period × jurisdiction × bucket, `meta` carrying the window's totals                                                           |
| 2   | 200        | CSV over the same window                                                                                                                               | `text/csv`, `attachment` disposition, header = the columns' **labels**                                                                        |
| 3   | 200 🔴     | the CSV's figures against the JSON response's own                                                                                                      | equal — read from the response, never from a fixture literal                                                                                  |
| 4   | 200 🔴     | 25 groups: CSV rows vs JSON page 1                                                                                                                     | CSV has 25 data rows, JSON has 20; the CSV's sums equal `meta`, not the page's                                                                |
| 5   | 200 ⚙️     | the CSV body is a file                                                                                                                                 | `text/csv`, `attachment`, and a body that does not parse as JSON — a regression guard, see above                                              |
| 6   | 200 🔴     | a closed period after a raw fixture write                                                                                                              | the cached answer (`cached: true`, 0 rows); `refresh=hard` then shows the order — the hazard every test author here meets                     |
| 7   | 404 🔴     | an actor without the report's permission                                                                                                               | **404, byte-identical to 8** — the catalogue filters by grants, so a 403 would recover the withheld set one key at a time (#998)              |
| 8   | 404        | an unregistered key                                                                                                                                    | 404                                                                                                                                           |
| 9   | 200 🔴     | a refund with an attempt row and no `refunded` event                                                                                                   | `meta.refundedMinor` and the rows both carry it — **#963**                                                                                    |
| 9b  | 200 🔴     | `refundedCents` with no attempt row at all                                                                                                             | 0 in every period, and the amount in `meta.undatedRefundedMinor` — **#963**                                                                   |
| 10  | 400 🔴     | a filter the report does not declare                                                                                                                   | 400 naming the filter — and the route declares no 400                                                                                         |
| 11  | 401        | no cookie                                                                                                                                              | 401                                                                                                                                           |
| 12  | 200        | AC2: a tax rate is edited after the sale                                                                                                               | the historical figure does not move                                                                                                           |
| 13  | 202 🔴     | AC4: `format=csv` on a window the report declares heavy                                                                                                | 202 with the export job, `application/json` — never built inline                                                                              |
| 14  | 500/409 🔴 | `format=csv` whose job settled without a file                                                                                                          | FAILED → 500 naming the job; CANCELLED → 409. Neither is a 202 (#1143)                                                                        |
| 15  | 429 🔴     | the thirtieth and the thirty-first `format=csv` of the hour, then the JSON read                                                                        | 200, then **429** `RATE_LIMITED` with `Retry-After`, then 200 for the JSON: only the file is counted (**F-080**)                              |
| 16  | 202 🔴     | a heavy report whose answer expired after its run landed                                                                                               | 202 with the same handle, `queued`, and a new job behind it, not the old `ready` (**F-255**, `test/integration/report-jobs.test.ts`)          |
| 17  | 422 🔴     | `from` after `to`                                                                                                                                      | 422 `VALIDATION_FAILED` on `from`, `report.window_reversed`, both days in `fieldParams`; the same day on both ends is a one-day window (#134) |
| 18  | 503 🔴     | `format=csv` with personal columns, and the audit row of the collection cannot be written (in `test/integration/submissions-export-migration.test.ts`) | 503 `transfer.download_not_recorded` and no file; 200 once it can                                                                             |
| L1  | 200 🔴     | a run cached by a hard read in `fa`, read soft in `en` and in `fa` (in `test/endpoint/admin/report-labels.test.ts`)                                    | both reads are cache hits, each in its reader's language: the report's label, its columns and its series, with their keys                     |
| L3  | 400 🔴     | a wrong value and a filter the report does not have, read in `fa` and `en` (in the same file)                                                          | the sentence names the filter, the report and the choices by their labels; what is not declared, as it was sent; the keys in `details`        |

## The CSV is counted as the file it is — F-080

`POST /admin/reports/{key}/export` is in the metered tier (30 an hour, per operator) and this URL's
`format=csv` produced the same file with no budget of its own. The tier is chosen per route, and this
route's JSON read must stay a read, so the CSV branch keeps its own count at the metered tier's
numbers, under `reports:csv:<operator>`. Scenario 15 spends 29 through the same counter, then asks
for the 30th and 31st through the URL, which is what proves the URL counts. The reason a CSV here
writes in the operator's name stays as `RUN_ENDPOINT_REASON` records it: the other half of F-080 is
deliberate.

## 🔴 On scenario 7 — the refusal moved from 403 to 404 (wave 4, #998)

`listReports` publishes only the definitions the caller's grants cover, so the set of keys they may
NOT run is withheld there. A 403 here handed that set back one guess at a time, which is the oracle
the hiding existed to prevent — and the same surface's schedule reads had already chosen the 404,
with the sentence _"its existence is not theirs to learn"_.

The refusal carries `params: { key }` so the two bodies are byte-identical: the message interpolates
the key, and a shared status with two different messages is the same oracle wearing a different hat.
The route still declares 403, because the personal-column and scope refusals on this surface are
genuinely about rights rather than about which keys exist.

The rule and its exemptions live in `test/endpoint/_meta/catalogue-refusals.test.ts`.

## On scenario 10

`report.schemas.ts` says an unknown filter "is a 400 naming it, never a silently ignored word", and
the service does exactly that. The route's `response` map declared 200, 202, 401, 403 and 404 and no
400 — the behaviour right, the published contract silent, which is the same shape as #914 on the
shipping surface. Filed as **#973** and declared since W7.6.

🔴 **It cost more here than on most routes.** This querystring is deliberately
`additionalProperties: true`, because that is how a report's own filters ride in — so the 400 is not
an edge case reached by a malformed request, it is the normal answer to a normal mistake, and its
body is the only thing that names the filter that was wrong. A client treating it as an unknown
failure shows "something went wrong" over a message that names the field.
