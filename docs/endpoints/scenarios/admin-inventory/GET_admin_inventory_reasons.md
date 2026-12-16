---
id: GET /admin/inventory/reasons
auth: admin
feature: "—"
test: test/endpoint/admin/inventory-vocabulary.test.ts
dependsOn:
  - POST /admin/inventory/reasons
settings: []
i18n: n/a
notes: "Active by default, because the list IS the picker. Instance-wide by decision, so one tenant's write-off report is comparable with another's."
---

# GET /admin/inventory/reasons — scenarios

- **Auth:** admin · **Permission:** `inventory.view`
- **Test:** `test/endpoint/admin/inventory-vocabulary.test.ts`

## The default is active-only, because this list is the picker

A retired reason has to stay readable — the movements that cite it must keep explaining themselves — and
it must not be offerable for a new movement. One list serves both, and the default serves the common
case. `includeInactive` is the review, not a second endpoint.

The order is `kind`, then `sortOrder`, then `key`: grouped the way a picker groups them, ordered inside a
group the way the operator arranged them, and tie-broken by something stable so two reasons with the same
sort order do not swap places between requests.

## Instance-wide, and that is a recorded decision

`StockReason` is declared `global_` in `scoped-tables.ts`: a per-tenant vocabulary would make a
cross-organisation write-off report incomparable. So this list is not narrowed by the acting organisation
and is not expected to be — unlike `InventoryItem` next door, which IS scoped and whose admin lookup does
not narrow (#1032).

## Not applicable

`round-trip` (a read), `conflict`, `notfound` (no identifier in the route), `ownership` (instance-wide by
decision), `feature-gate`, `locale` (a reason's `name` is operator-written text in one language, not a
translated string), `pii`, `ratelimit` (tier `authenticated-read`, derived and centrally asserted). Not
paginated: the vocabulary is bounded by what an operator can usefully pick from, and a picker that needs
a second page is a vocabulary that needs pruning.

| #   | Given / When                                                                    | Then                                                                                 | Class              |
| --- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| S1  | the seeded vocabulary                                                           | 200 with reasons carrying `kind`, `key`, `name`, `isSystem`, `isActive`, `sortOrder` | happy              |
| S2  | one deactivated reason                                                          | absent by default, present under `?includeInactive=true`                             | happy · list       |
| S3  | `?kind=written_off`                                                             | 200 with only that kind, and every row confirming it                                 | list               |
| S4  | `?kind=` a kind nobody declared                                                 | 200 and an empty list — a filter that matches nothing is not an error                | list · edge        |
| S5  | reasons with sort orders 2, 0, 1 inside one kind                                | 200 grouped by kind and ordered 0, 1, 2 inside it                                    | list               |
| S6  | `?nope=1` · `?kind=` a 33-character string                                      | 400 `REQUEST_VALIDATION` naming the field — the querystring is closed                | validation         |
| S7  | an admin holding none of the four capabilities, then a customer, then no cookie | 403 `FORBIDDEN`, 403, then 401 `UNAUTHORIZED`                                        | forbidden · unauth |
| S8  | the body read as raw text                                                       | the seven declared fields only — no `createdAt`, no internal counters                | pii                |

## 🔴 S4 is about the distinction the next endpoint enforces

`?kind=invented` is a 200 with nothing in it, while `POST` with the same value is a 422. That looks
inconsistent and is not: a filter narrows what the caller may already see and never widens it, so an
unknown value narrowing to nothing is the correct answer, whereas a WRITE naming an undeclared kind would
put a row in the table that no report could group. S4 and the create's own validation scenario are the
two halves of one rule, and a reader who sees only one of them will think the other is a bug.
