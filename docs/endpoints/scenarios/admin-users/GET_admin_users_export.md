---
id: GET /admin/users/export
auth: admin
feature: "—"
test: test/endpoint/admin/admin-users.test.ts
dependsOn:
  - GET /admin/users/
settings: []
i18n: n/a
notes: "🔴 Formula-leading cells reach the file unneutralised (#813), and the largest disclosure the panel can perform leaves no audit trace (#814)."
---

# GET /admin/users/export — scenarios

- **Tier:** 4 · **Auth:** admin (`users.export` ← `users:manage`) · **Rate limit:** metered, 30 / hour
- **Test:** `test/endpoint/admin/admin-users.test.ts`

This is the one endpoint in the bundle where personal data leaves the building as a file, and two of
its three sharp scenarios are findings.

## 🔴 Half of the escaping criterion is missing (issue AC 3, #813)

The criterion asks that the export escape CSV **separators** and **formula-leading characters**. The
first holds; the second was never implemented.

`exportUsersCsv` builds its rows by hand and calls `toCsv` from `utils/csv.ts`, which is RFC-4180
quoting and nothing else. Measured, both halves in one line:

```
id,email,firstName,lastName,…
cmtv…,user@…,=cmd|'/c calc'!A0,"Smith,Jones",CUSTOMER,…
```

`Smith,Jones` **is** quoted. `=cmd|'/c calc'!A0` **is not** escaped. `firstName` is
`maxLength: 100` with no pattern, set by the customer themselves — so the input is free-form and
attacker-controlled.

Nothing executes on this server. It executes on the **operator's** machine, when somebody
double-clicks the download. That framing is not new here: `src/lib/spreadsheet/formula-guard.ts` has
said exactly that since M42, and `csv-writer.ts` applies `neutralise` to every text cell, so every
export defined through `services/export/definitions/` is already safe. This endpoint and the
newsletter subscriber export are the two that bypass the writer.

S3 is written to the behaviour that exists and sabotage-verified in the **fix** direction: routing
`exportUsersCsv` through `neutralise` turns it red. S2 pins the separator half, which is correct, by
breaking `csvCell`.

## 🔴 The largest disclosure in the panel, with no record that it happened (#814)

Every write in `admin-user.controller.ts` is audited — seven distinct actions. So is one **read**:
listing somebody's sessions, and the test beside it states the principle in a sentence, that knowing
where somebody is signed in should leave a trace.

This endpoint returns every account's id, email, name, role, status and join date as a file, and
records nothing. Measured: the audit table holds zero rows after a successful export. Not covered by
`SupportVisitRead` either — that mechanism only accumulates inside a support visit, and an ordinary
admin calling this is in none.

S6 pins the absence, not the fix, so that adding the row turns the test red rather than leaving a
stale expectation nobody re-reads.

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

| #   | Given / When                                                 | Then                                                                          | Class              |
| --- | ------------------------------------------------------------ | ----------------------------------------------------------------------------- | ------------------ |
| S1  | one customer and the admin looking                           | 200 `text/csv`, `filename="users.csv"`, a header row and one row each         | happy              |
| S2  | a last name holding a comma and quotes                       | wrapped in quotes with internal quotes doubled — the columns do not shift     | validation         |
| S3  | 🔴 a first name beginning `=`                                | reaches the file **unneutralised** (#813)                                     | validation         |
| S4  | an account whose row carries a password hash                 | no `$argon2`, and none of the four credential key names, anywhere in the file | pii                |
| S5  | `?role=CUSTOMER`, with one account erased                    | the customer is present; the erased account and the admin are not             | list               |
| S6  | 🔴 the audit table after a successful export                 | **empty** (#814)                                                              | round-trip         |
| S7  | 🔴 the ceiling the route actually applies                    | `x-ratelimit-limit: 30` — the metered tier, not the deployment default        | ratelimit          |
| S8  | an admin without `users:manage`, a customer, then no session | 403, 403, 401                                                                 | unauth + forbidden |

**Not applicable:** `conflict`, `notfound` (no path parameter), `ownership`, `locale`,
`feature-gate`.
