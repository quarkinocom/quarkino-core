---
id: GET /admin/links/redirects
auth: admin
feature: "—"
test: test/endpoint/admin/redirects.test.ts
dependsOn:
  - POST /admin/links/redirects
settings: []
i18n: n/a
notes: "Three filters that answer three different operator questions, and `sortOrder` exposed so a pattern set can be read the way the resolver reads it."
---

# GET /admin/links/redirects — scenarios

- **Auth:** admin · **Permission:** `links.list` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/redirects.test.ts`

## The filters are three different questions

`provenance` separates what an operator wrote from what a slug change generated — which matters because
an automatic redirect is editable here like any other and a panel wants to show the difference.
`matchKind` separates exact rules from pattern rules, which are evaluated differently and bounded
differently. `enabled` is the state a rule is parked in rather than deleted from.

`sortOrder` being sortable is the one that is not obvious. A pattern set is an ORDERED scan, so a list
that showed it in insertion order would be showing something the resolver does not do — and an ordered
rule set whose order nobody can see is one where "whichever was inserted first" is the answer.

`hitCount` is the column that answers "is this rule still earning its keep": a redirect nobody has
followed in a year can be retired, and nothing else in the row says so.

## The search is lower-cased against a lower-cased column

`sourcePath: { contains: query.search.toLowerCase() }`, and `normalisePath` lower-cases every stored
source — so a term typed in the case the operator saw in their logs finds the row. The sibling
not-found list does the same. (#1008 is the third list in this area that does not.)

## Not applicable

`round-trip` (a read), `conflict`, `notfound` (no identifier in the route — an unmatched filter is an
empty page), `ownership` (instance-wide, on the `Redirect` declaration's reasoning: a path belongs to the
site's address space, which no organisation owns a slice of), `feature-gate`, `locale`, `ratelimit`
(tier `authenticated-read`, derived and centrally asserted).

| #   | Given / When                                                                  | Then                                                                               | Class              |
| --- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------ |
| S1  | three redirects created in turn                                               | 200; newest first; `total` 3, `page` 1, `pageSize` 20                              | happy · list       |
| S2  | an instance with no redirects                                                 | 200 `{ redirects: [], total: 0, page: 1, pageSize: 20 }` — not a 404               | list               |
| S3  | three redirects, `?page=1&pageSize=2` then `?page=2&pageSize=2`               | 2 then 1, no row on both pages; `total` stays 3                                    | list               |
| S4  | one manual and one automatic, `?provenance=AUTOMATIC`                         | 200 with the generated one only                                                    | list               |
| S5  | one exact and one pattern rule, `?matchKind=pattern`                          | 200 with the pattern rule only                                                     | list               |
| S6  | `?sort=sortOrder` over rules ordered 30, 10, 20                               | 200 in 10, 20, 30 — the order the resolver reads them in                           | list               |
| S7  | `?enabled=false` with one disabled rule                                       | 200 with the disabled one; `total` 1                                               | list               |
| S8  | `?search=` a fragment of a source, in capitals                                | 200 with the row — the term is lower-cased to match the stored path                | list               |
| S9  | `?page=0` · `?pageSize=101` · `?sort=bogus` · `?provenance=OTHER` · `?nope=1` | 400 `REQUEST_VALIDATION` naming each field                                         | validation         |
| S10 | a manual and an automatic redirect                                            | the manual one names its creator; the automatic one has `actor` null, not a name   | happy · pii        |
| S11 | the body read as raw text                                                     | the declared fields only; no `passwordHash`, no `twoFactorSecret`, no full address | pii                |
| S12 | an admin lacking `content:manage`, then a customer, then no cookie            | 403 `FORBIDDEN`, 403, then 401 `UNAUTHORIZED` with no `details.fields`             | forbidden · unauth |

## 🔴 S10 is about a lie the easy implementation tells

An automatic redirect was created by nobody — a slug change wrote it — so `createdById` is null and
`actor` must be null too. The tempting fallback is to name whoever saved the entry, and it would look
right on the screen. It is a small lie in an audited surface, and it is the kind that is discovered by
somebody being asked why they made a redirect they did not make. S10 asserts the null rather than
asserting that hydration works.
