---
id: GET /admin/users/export
auth: admin
feature: "—"
test: test/endpoint/admin/admin-users.test.ts
dependsOn:
  - GET /admin/users/
settings: []
i18n: n/a
notes: "Formula-leading cells are neutralised on the way out (#813, #955), the export is audited with its row count and the filters it ran with (#814, F-285), and it takes every filter the list takes (F-285)."
---

# GET /admin/users/export — scenarios

- **Tier:** 4 · **Auth:** admin (`users.export` ← `users:manage`) · **Rate limit:** metered, 30 / hour
- **Test:** `test/endpoint/admin/admin-users.test.ts`

This is the one endpoint in the bundle where personal data leaves the building as a file. Both of its
sharp edges were findings, and both are repaired; the scenarios below pin the repaired behaviour.

## The same filters as the list (F-285)

The export is the button of the list, so it cuts the same set: `q`, `role`, `status`, `label` and the
date ranges (`createdFrom`, `createdTo`, `updatedFrom`, `updatedTo`, with `dateCalendar`). It reuses
the list's own query schema and its own contract (`userListContract.resolve`), so the two cannot
disagree about who is in the set. `page`, `pageSize` and `sort` are accepted and ignored: the file is
the whole set, newest first. An unknown parameter is still a 400.

## Formula-leading cells are neutralised (issue AC 3, #813, #955)

The criterion asks that the export escape CSV **separators** and **formula-leading characters**. It
once held for the first only: the export called a quoting-only helper, so `=cmd|'/c calc'!A0` reached
the file as it was typed. Nothing executes on this server; it executes on the **operator's** machine,
when somebody double-clicks the download, and `firstName` is free-form text set by the customer.

The export now builds through `toCsvDocument` in `lib/spreadsheet`, which renders every cell through
the same `neutralise` the streaming writer uses (`formula-guard.ts`), and quotes the result with the
RFC-4180 rule in `utils/csv.ts`. The escape is the reversible apostrophe rather than a one-way prefix.
S3 asserts it; S2 pins the separator half, which is correct, by breaking `csvCell`.

## The largest disclosure in the panel is on the record (#814)

This endpoint returns every account's id, email, name, role, status and join date as a file. It used to
record nothing. It now writes one `bulk_export.taken` audit row **before** the file is sent, naming the
actor, the row count and the filters it was cut by (an unfiltered export reads `{}`, which is the
dangerous one). The row never names an account. `SupportVisitRead` does not cover it, since that
mechanism only accumulates inside a support visit. S6 asserts the row and its count.

## The ceiling is the one thing that IS bounded

The route is declared metered in `rate-limit-tiers.ts` with the reason "streams the user table" — 30
an hour per actor, where an ordinary admin read gets the deployment number. That is the sustained half
of the same argument #814 makes: this is the largest disclosure the panel can perform, so it is
bounded even for somebody entitled to it.

S7 reads `x-ratelimit-limit` rather than spending the allowance, on the `POST /me/push-devices`
precedent: the limiter's state is not reset between tests, so tripping it would leave every later
scenario in the file sharing an exhausted budget. Since the header carries the per-ROUTE number, a 30
also proves the bespoke tier is what applies rather than the raised ceiling the suite sets.

That same ceiling is why there is no bench record: at the harness's default connections, 0% of
responses were 2xx and the `#762` guard refused to write a number about the limiter.

| #   | Given / When                                                 | Then                                                                            | Class              |
| --- | ------------------------------------------------------------ | ------------------------------------------------------------------------------- | ------------------ |
| S1  | one customer and the admin looking                           | 200 `text/csv`, `filename="users.csv"`, a header row and one row each           | happy              |
| S2  | a last name holding a comma and quotes                       | wrapped in quotes with internal quotes doubled — the columns do not shift       | validation         |
| S3  | 🔴 a first name beginning `=`                                | neutralised with a leading apostrophe; no cell starts with the raw formula      | validation         |
| S4  | an account whose row carries a password hash                 | no `$argon2`, and none of the four credential key names, anywhere in the file   | pii                |
| S5  | `?role=CUSTOMER`, with one account erased                    | the customer is present; the erased account and the admin are not               | list               |
| S6  | 🔴 the audit table after a successful export                 | one `bulk_export.taken` row: actor, row count, the filters used (#814)          | round-trip         |
| S9  | 🔴 F-285: the same query on the list and on the export       | the same set of accounts; `sort`, `page` and `pageSize` do not 400              | list               |
| S7  | 🔴 the ceiling the route actually applies                    | `x-ratelimit-limit: 30` — the metered tier, not the deployment default          | ratelimit          |
| S8  | an admin without `users:manage`, a customer, then no session | 403, 403, 401                                                                   | unauth + forbidden |
| S10 | 🔴 the audit row cannot be written                           | 503 `transfer.download_not_recorded`, no address in the answer; 200 once it can | transition         |

**Not applicable:** `conflict`, `notfound` (no path parameter), `ownership`, `locale`,
`feature-gate`.
