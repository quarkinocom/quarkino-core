---
id: GET /admin/links/checks/{id}/results
auth: admin
feature: "—"
test: test/endpoint/admin/link-check.test.ts
dependsOn:
  - POST /admin/links/checks
settings: []
i18n: the refusal reason is a message KEY on the row (`outbound.address_private`), resolved by the panel
notes: "REFUSED is its own outcome and never a kind of BROKEN. The findings carry no fetched content — the model has no column that could."
---

# GET /admin/links/checks/{id}/results — scenarios

- **Auth:** admin · **Permission:** `links.view` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/link-check.test.ts`

## 🔴 Refused is not broken, and the filter is where that reaches the operator

Four outcomes: `REACHABLE`, `BROKEN`, `REFUSED`, `INTERNAL`. The one that carries the security
content is `REFUSED` — _this server declined to connect_ — and it is a separate value rather than a
kind of `BROKEN` because they are different facts with different remedies. Merging them sends an
operator to fix a link that is fine, and hides that a page on this site points at the internal
network. The second of those is the more interesting finding.

S2 is therefore written as four narrowings plus one absence: asking for the broken links must not hand
back the refusals, asserted by checking the refusal's **reason** does not appear in the serialised
response. Dropping the `outcome` clause from the query reddens it.

`INTERNAL` is the fourth because this instance's own storefront is not somebody else's server: a link
to the configured storefront address is reported as internal and never fetched, so a run does not
report on itself.

## 🔒 Nothing fetched is written down, and the scenario reads it off the WIRE

The model has no column that could hold a fetched body, which is the real guard. The suite written
with the feature asserts that about the **row**: a real page containing a known secret is fetched
through the real boundary, and the stored row is serialised and compared against it.

S8 makes the same assertion one layer out, about the **response**. That is not a duplicate: a mapper
or a schema added later could put an excerpt on the wire without touching the table, and a row-level
assertion would stay green through it. The key set on the wire is pinned exactly for the same reason.

The local server is reached with the boundary's loopback range removed — the same narrowing
`safe-fetch.test.ts` uses, and for the same reason: a test server has to be reachable. The narrowing
is the test seam (`deniedRanges`), never the operator-facing widening, and a registry test in
`safe-fetch.test.ts` asserts that nothing in `src/` may narrow the table at all.

| #   | Given / When                                                                                                               | Then                                                                                                                     | Class              |
| --- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| S1  | a run with one finding of each outcome                                                                                     | 200; four results; `total` 4, `page` 1, `pageSize` 50                                                                    | happy · list       |
| S2  | `?outcome=` each of the four in turn                                                                                       | each narrows to itself; asking for `BROKEN` returns no refusal reason anywhere in the body                               | happy · list       |
| S3  | `?outcome=SUSPICIOUS`, then `?page=0`                                                                                      | 400 `REQUEST_VALIDATION` naming `outcome` / `page`                                                                       | validation         |
| S4  | a completed run that found nothing                                                                                         | 200 with an empty `results` and `total` 0                                                                                | list               |
| S5  | a run id that never existed                                                                                                | 404 — the run is read, scoped, **before** any result is                                                                  | notfound           |
| S6  | an admin without `content:manage`, then no cookie                                                                          | 403, then 401                                                                                                            | forbidden · unauth |
| S7  | four findings with mixed outcomes                                                                                          | ordered by outcome then URL, so two runs can be read side by side                                                        | list               |
| S8  | a real page carrying a known secret, fetched through the real boundary                                                     | 200 `REACHABLE`; the secret is nowhere in the response; the result's key set is exactly the seven declared fields        | pii                |
| S9  | 🔴 four findings, two checked a month before the others; `?sort=-url`, each `checked` bound, `ids`, a bound with `outcome` | each applied and composable with `outcome`; `total` counts the filtered set — they were accepted and ignored until #1127 | list               |

**Not applicable.** `round-trip` (a read), `conflict`, `feature-gate`, `locale` (the reason is a
message key resolved by the panel, not prose), `ratelimit` (a paginated read within one organisation).

## Audit — what already covered this

| Claim                                                                      | Where                                                                       |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `REFUSED` is narrowable and carries its reason                             | `link-check.test.ts` → `serves the findings as their own narrowable list`   |
| another organisation's run is a 404, not an empty list                     | same file, `does not let a result list disclose another organisation's run` |
| the stored ROW holds no fetched content                                    | same file, `🔒 AC 10 — stores the URL and the status`                       |
| a policy refusal is `REFUSED` and a 404 is `BROKEN`, with the counts apart | same file, `🔴 AC 11`                                                       |

Not covered before, and added here: the pagination meta, all four narrowings with the
cross-contamination check, the invalid `outcome` value, the empty set, the unknown run id, the
ordering, and the absence read off the wire.
