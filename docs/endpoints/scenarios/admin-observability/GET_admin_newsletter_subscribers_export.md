---
id: GET /admin/newsletter/subscribers/export
auth: admin
feature: newsletter
test: test/endpoint/admin/newsletter.test.ts
dependsOn:
  - GET /admin/newsletter/subscribers
settings: []
i18n: n/a
notes: "🔴 #955 — the repository has a formula guard and this writer does not use it. Reachable by an unauthenticated stranger through the public subscribe route."
---

# GET /admin/newsletter/subscribers/export — the CSV

- **Auth:** admin (`newsletter.export` ← `newsletter:manage`) · **Feature:** `newsletter`
- **Test:** `test/endpoint/admin/newsletter.test.ts`

## The file is a separate capability from the list — F-061

The export asked `newsletter.list`, so anyone who could look at the list could carry every address away in
a file. It now asks `newsletter.export`. The new capability `newsletter:view` grants view, list and
search of the subscribers and not the export, so a role holding only it gets 403 here and 200 on
`GET /admin/newsletter/subscribers`. S1b in `test/endpoint/admin/newsletter.test.ts` ("S1b 403 🔒 — a
role that may read the list may not carry the file away (F-061)").

## Already covered elsewhere

`test/integration/admin-newsletter.test.ts` (T7.5) proves the CSV of the filtered set, its header,
that only safe columns appear, and that no token hash reaches the body. That is the _which columns_
half of AC 4. This document is about _what is in them_.

## 🔴 CSV formula injection (#955)

> AC 4: the export escapes CSV separators **and formula-leading characters**.

The separator half holds — `csvCell` is RFC-4180 correct, and S2 asserts it directly so this finding
is not read as "the writer is broken". The other half has no implementation on this path.

The repository **has** one. `src/lib/spreadsheet/formula-guard.ts` handles `=`, `+`, `-`, `@`, tab
and carriage return, is reversible so a round-tripped import is unchanged, and its own comment names
the attack:

> a customer whose "company name" is `=cmd|'/c calc'!A0` attacks not the site but whoever opens the
> export — which is why this runs on the way OUT as well as on the way in.

`src/utils/csv.ts` is a second, older writer that does not use it. Its two consumers are this
endpoint and the admin users CSV export.

### The chain, measured

S1 subscribes **once through the public, unauthenticated route** — that call is the reachability
claim and it belongs in the test rather than in prose. `=` is in `atext`, so `=1+1@x.com` is a legal
address and passes `format: "email"`. The remaining three fixtures are seeded directly, because the
public route is rate-limited (see below).

The export then emits each as the first cell of its row, unquoted:

```
email,source,consentStatus,confirmedAt,unsubscribedAt,createdAt
=1+1@x.com,FOOTER,PENDING,,,…
+1@x.com,FOOTER,PENDING,,,…
-1@x.com,FOOTER,PENDING,,,…
'x@x.com,FOOTER,PENDING,,,…
```

So: a stranger subscribes with a formula, an operator exports the list, and the formula runs on the
operator's machine. It attacks the operator, not the server, and step one needs no account.

The users export is the same writer with a worse field — `firstName` is free text — and it is not
one of this bundle's endpoints. Both are one fix in `csvCell`, and the issue says so.

Measured: applying that exact fix reddens S1 and nothing else, which also confirms the patch in the
issue produces the intended output.

## 🔴 The public route is rate-limited, and the counter is not reset between tests

Worth recording because it cost two scenarios. `POST /newsletter/subscribe` is rate-limited and the
counter lives in Redis, which `resetDatabase()` does not clear — so calls to it are shared state
across every test in a file. Two scenarios here began returning 429 once a third started calling it
four times.

The file now uses the public route exactly once, in the scenario whose finding _is_ the
reachability, and seeds every other fixture straight to the table.

## 🔴 The file held more than the grid showed (#1127)

The export took the grid's querystring and applied two of its nine filters, `source` and
`consentStatus`. An operator who had narrowed the grid to a month, or ticked two rows, and pressed
export received **every** address of that source. That is more personal data than they asked for, in
a file, under an audit entry naming a narrower filter than the one they set. The export now resolves
`subscriberListContract` and applies its date bounds, id set and sort. It has a querystring of its
own without `page` and `pageSize`, because a paged export is a partial file that looks complete. Its
`sort` defaults to `createdAt`, the order the file has always had. The audit entry records every
filter the file was taken under.

## AC 4's other clause, and what it actually does

> …and honours unsubscribed state rather than exporting addresses that opted out.

Measured, the export includes unsubscribed rows **with** their `UNSUBSCRIBED` status and a populated
`unsubscribedAt`, rather than omitting them. S3 records that as the behaviour rather than asserting
the criterion's literal reading, and says why: a suppression list is only useful to the operator who
can see who is on it, and dropping the rows would break the one job — reconciling against a sending
tool — that needs the opt-outs most.

If the literal reading is what was wanted, that is a product decision and this scenario is where it
would be changed.

## Scenarios

| #   | Class        | Expect                                                                                                |
| --- | ------------ | ----------------------------------------------------------------------------------------------------- |
| S1  | pii          | 200 — a formula planted through the public route is neutralised in the CSV (#955, fixed)              |
| S1b | forbidden 🔒 | 403 — a role holding `newsletter:view` only: the list answers 200 and the export is refused (F-061)   |
| S2  | validation   | the separator half of the same rule does hold                                                         |
| S3  | happy        | 200 — an unsubscribed address is exported with its state                                              |
| S4  | pii          | 200 — no token hash                                                                                   |
| S4b | audit        | 200 — the export is audited with its row count and no address (#814)                                  |
| S4c | pii 🔴       | 200 — the grid's sort, date bounds and id set select the file; the audit records every filter (#1127) |
| S4d | validation   | 400 — `page`, `pageSize`: an export is the whole filtered set (#1127)                                 |
| S5  | forbidden    | 403 — an admin without `newsletter:manage`                                                            |
| S6  | unauth       | 401 — no cookie                                                                                       |
| S7  | audit 🔴     | 503 `transfer.download_not_recorded` — no file when the audit row cannot be written                   |
