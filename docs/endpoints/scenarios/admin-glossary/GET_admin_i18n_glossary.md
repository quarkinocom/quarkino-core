---
id: GET /admin/i18n/glossary/
auth: admin
feature: "—"
test: test/endpoint/admin/glossary.test.ts
dependsOn:
  - POST /admin/i18n/glossary/
settings: []
i18n: n/a
notes: "A dictionary reads alphabetically or not at all — the sort is `term asc, id asc`, and the page is the organisation's own vocabulary, never the instance's."
---

# GET /admin/i18n/glossary/ — scenarios

- **Auth:** admin (`content.*.view` ← `content:manage`)
- **Test:** `test/endpoint/admin/glossary.test.ts`

## What this endpoint is for

The glossary is the list of terms that must survive machine translation intact — brands, materials,
model designations — plus the terms whose translation is **fixed** per locale. It is the only place a
tenant's brand vocabulary is written down, and this is the read.

Two things make the read more than a table dump.

**It is alphabetical, deliberately.** `orderBy: [{ term: "asc" }, { id: "asc" }]`. A glossary is
consulted the way a dictionary is — "is this term protected?" — and a creation-ordered list answers
that question only by exhaustion. The `id` tiebreak is what keeps paging stable when two rows sort
equal.

**It is the tenant's own list, and nothing tells the caller otherwise.** `listGlossaryTerms` narrows
with `whereForOrg("own_org", …)` on the organisation the request is acting in, which comes from the
membership resolved per request and never from a parameter. The same term can exist in two
organisations with different fixed targets, and each read shows exactly one of them — which is AC 6,
asserted here rather than inferred from the write paths.

## `?locale=` is accepted and means nothing

The querystring schema is `additionalProperties: false`, so `?sort=term` is refused. `?locale=fa` is
**not**, and not because this endpoint understands it: `validation.plugin.ts` injects an optional
`locale` into every querystring schema that does not declare one, so it is a protocol parameter
everywhere. The scenario below asserts both halves, because "unknown keys are refused" and "this one
is accepted" are only consistent if you know which one is the protocol's.

## Scenarios

| #   | Given / When                                                                    | Then                                                                                                               | Class      |
| --- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ---------- |
| S1  | Three terms created out of alphabetical order                                   | 200; `terms` is alphabetical by `term`, with `total`, `page` and `pageSize` present                                | happy      |
| S2  | `?page=2&pageSize=1` over three terms                                           | 200 with the second term alone, `total: 3`, `page: 2`, `pageSize: 1` — the envelope counts all pages, not the page | list       |
| S3  | An organisation with no terms                                                   | 200 with `terms: []` and `total: 0` — an empty glossary is a valid answer, not a 404                               | list       |
| S4  | No query at all                                                                 | 200 with `page: 1`, `pageSize: 20` — the documented defaults, not absent fields                                    | happy      |
| S5  | `?pageSize=101`; `?page=0`; `?sort=term`                                        | 400 `REQUEST_VALIDATION` each — an oversized page is refused, not clamped (#531)                                   | validation |
| S6  | `?locale=fa`                                                                    | 200 — `locale` is injected into every querystring by the validator, so it is never an unknown key                  | validation |
| S7  | The same term filed in this organisation and in another, with different targets | 200 listing exactly one of them, with this organisation's targets; `total: 1` from both sides                      | ownership  |
| S8  | No cookie; a garbage token; a signed-in customer                                | 401, 401, 403 — and no `details.fields` on any of them                                                             | unauth     |
| S9  | An admin whose role does not hold `content:manage`                              | 403                                                                                                                | forbidden  |
| S10 | A term with a fixed Persian target, read back                                   | 200; the term and the target survive the round trip byte for byte, RTL text included                               | happy      |

**Not applicable.** `round-trip` for a write — this endpoint writes nothing; the writes' round trips
are read _through_ it. `conflict`, `notfound` — no id in the path and no uniqueness to violate;
a page beyond the end is an empty list, which is S3's shape. `pii` — a glossary row carries a term,
a locale map and a timestamp; there is no actor on it at all, which is itself worth knowing (see the
POST document). `ratelimit` — no bespoke limit; this sits at the deployment ceiling for authenticated
reads. `feature-gate` — none declared.

## Cross-references, not copies

The **matching** mechanics — longest match first, letter/digit boundaries, a term treated as a
literal and not a pattern — are `test/unit/glossary.test.ts`, and what the glossary does inside a
translation job is `test/integration/glossary.test.ts`. Neither is repeated here.
