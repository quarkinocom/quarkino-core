---
id: GET /admin/reports/{key}/drill-through
auth: admin
feature: "—"
test: test/endpoint/admin/report-drill-through-endpoints.test.ts
dependsOn: ["GET /admin/reports/{key}"]
settings: []
i18n: the refusal's `note` is resolved at the edge
notes: "🔴 The endpoint had no endpoint test: its 646-line suite calls runDrillThrough() directly, 18 scenarios, zero app.inject. 🔴 Breaking the querystring→cell parsing leaves that whole suite green. 🔴 #1061 — the record permission is not separable from the report permission on three of the four reports that declare a drill-through."
perf:
  notBenchable: "opens the records behind a figure the caller holds: `at` must be the `cachedAt` of that exact cached answer, which no static request can carry; its cost is the report's own record query, measured by GET /admin/reports/{key}"
---

# GET /admin/reports/{key}/drill-through — the records behind one cell

- **Tier:** 1 · **Auth:** admin (`<report>.report` + the report's `drillThrough.recordPermission`)
- **Test:** `test/endpoint/admin/report-drill-through-endpoints.test.ts`
- **Also covered by:** `test/integration/report-drill-through.test.ts` — every acceptance criterion of
  M59 T59.2, **against the service**

## 🔴 Why this document exists, which is not the usual reason

The existing suite is 646 lines and 18 scenarios and it contains **zero `app.inject`**. It builds the
app and never makes a request: every scenario calls `runDrillThrough()` directly. So the properties are
proved about the function, and everything between the socket and that function is unasserted — which
on this endpoint is not a thin layer:

- **the querystring becomes the input here.** `cell.<key>=<value>` is split off a prefix in the
  controller, anything not in `DRILL_PARAMS` becomes a filter, and values are deliberately left as
  text because a period key is text and a count is a number and a querystring cannot tell them apart;
- **`actorFrom(request)` is the only place an organisation reaches the service**, and every service
  scenario passes a hand-built actor;
- **the refusal's `note` is assembled at the edge.** `runDrillThrough` returns a `reason` and knows no
  language; the controller translates it and interpolates the moment into a sentence.

Measured, not asserted:

| Sabotage                                                      | this file | `report-drill-through.test.ts`        |
| ------------------------------------------------------------- | --------- | ------------------------------------- |
| `CELL_PREFIX` no longer matches — no request can carry a cell | **4 red** | **18 passed**                         |
| the `note` reduced to the bare reason key                     | **1 red** | **18 passed**                         |
| the record-permission check removed                           | 2 red     | 1 red — _genuinely covered there too_ |

The first row is the one to read. Every drill-through request in production would fail to carry its
cell, and the suite written to prove this endpoint would not move.

## 🔴 #1061 — the actor AC 1 describes cannot be built for three of the four reports

AC 1 wants a 403 for an operator who may run the report and not read its records, "with an actor who
fails only that check". Building that actor from real capabilities is how the defect surfaced: every
capability expanding to `orders.report` also expands to `orders.view`, so for `commerce.best_sellers`
— and for `catalog.block_usage` and `people.membership` — **no operator can ever be refused**.

`commerce.returns_by_reason` is the exception: its record permission is `claims.view`, which
`orders:manage` does not carry. So it is the report this scenario uses, and the one where the
separation is real. Filed as **#1061**.

The existing suite proves the refusal on `{ ...actor, grants: [...] }` — a hand-built actor that the
vocabulary cannot produce. That is why it passes while the separation does not exist.

## 🔴 The pair, asserted as one request with two actors

S4 makes the **identical** request as both actors and asserts the two answers together:

- **403** — "you may not read the records" (no `claims.view`)
- **404** — "that figure is not in the answer" (holds it; the cell is simply absent)

Only the actor differs, so the gate demonstrably opened, and it needs no claim fixture. Asserting a
reconstructed page instead would have meant seeding a claim — a second thing that could explain a
change in the answer, when the variable under test is the record right. The 404's message is matched
against `/figure/i` as well, because "it changed" would otherwise be satisfied by any second refusal.

| #   | Given / When                                                  | Then                                                       | Class              |
| --- | ------------------------------------------------------------- | ---------------------------------------------------------- | ------------------ |
| S1  | 🔴 a cell sent as `cell.<key>=<value>` with a fresh `at`      | 200; `reconstructed: true`; the records name the buyer     | happy + round-trip |
| S2  | 🔴 an `at` from long ago                                      | 200; `reconstructed: false`; a reason; **a real sentence** | refusal            |
| S3  | 🔴 an operator with the report right and not the record right | **403**, carrying a message (#1061)                        | forbidden          |
| S4  | 🔴 the same request, an operator who holds it                 | **403 → 404**, and the 404 is about the figure             | forbidden          |
| S5  | a report declaring no drill-through; an unknown key           | 404; 404                                                   | notfound           |
| S6  | no `at`; no `measure`                                         | 400 ×2                                                     | validation         |
| S7  | no cookie; a garbage token                                    | 401; 401                                                   | unauth             |
| L1  | the records read in `fa`                                      | their columns in Persian, each with its `labelKey`         | locale             |

S2's sentence is asserted three ways, because a `note` that is merely present proves little: it must
be a string, it must be **longer than the reason it came from**, and it must not still contain an
un-interpolated placeholder. "The records cannot be reconstructed" without saying _for when_ is the
half of the message that makes it actionable.

**Not applicable:** `ownership`, `feature-gate`, `ratelimit`, `conflict`, `pii` — the personal-column
gate is separable and real, and is covered against the service.

## Round 2 of #7

An empty value (`cell.<key>=`) is the null bucket: it opens the row whose key is null (F-569, asserted in `test/endpoint/admin/report-drill-through-endpoints.test.ts`).
