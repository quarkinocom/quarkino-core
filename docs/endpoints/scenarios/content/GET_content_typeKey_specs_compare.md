---
id: GET /content/{typeKey}/specs/compare
auth: public
feature: "—"
test: test/endpoint/public/content-satellites.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}/specs
settings: []
i18n: per-locale
notes: "The whole matrix is drawn in the FIRST slug's form, so reordering the query changes which rows exist."
---

# GET /content/{typeKey}/specs/compare — scenarios

- **Auth:** public · **Test:** `test/endpoint/public/content-satellites.test.ts`

## The key grammar (#1144)

`typeKey` takes `TYPE_KEY_PATTERN`: lowercase letters, digits, `-` and `_`. It admitted `-` only until
#1144, so a spec-bearing type seeded as `demo_spec_program` could not be compared at all.

## What it is for

The "compare these products" table. Up to five published entries of one type become columns; the rows
are the spec keys, optionally flagged where the columns disagree.

## The first slug decides what the table is

The matrix is built **inside the primary entry's form** — the first slug in the list — and every
other column is looked up against that form's key ids. Two consequences, and the second is the one
nobody expects:

1. an entry that answers to a **different** spec form contributes a column of `null`s. It is present,
   it is empty, and with `diff=true` every row it touches is flagged as differing. That is AC 2's
   "documented sparse matrix", and it is a real shape rather than a degenerate one: a phone and a
   laptop compared inside the phone form is a table of blanks, not an error;
2. **reversing the slug order changes the table.** `?slugs=x,y` and `?slugs=y,x` are not the same
   query with the columns swapped — they are two different forms' worth of rows. S4 asks twice, in
   both orders, because a single request cannot see this and a client that builds its column order
   from a user's click sequence will meet it.

## The bound is a claim about ORDER, not about a status code

AC 2 asks that an over-long id list be "rejected at the documented bound rather than fanning out an
unbounded query". A 400 raised after the type and five entries had been read would satisfy the status
and miss the point entirely.

The ordering is observable without instrumenting anything. `compareEntrySpecs` deduplicates, checks
the count, and only then calls `findContentTypeByKey` — so asking an **unknown** type for six slugs
returns the bound's 400 and not the type's 404. S2 asserts the two messages are identical, which is
the assertion that fails if the check ever moves below the first read.

Two further properties of the bound, both deliberate:

- it counts **distinct** ids. Twelve copies of one slug is one lookup, and refusing it would refuse a
  request that costs nothing (S3);
- five is inclusive, and the number lives in `MAX_COMPARE_ENTRIES`. The route's schema carries it
  only in a `description` string — #929 was about the same schema's unbounded `locale`, closed in W7.22.

## A draft column would publish an unpublished entry

An unknown or unpublished slug is dropped from the column list silently rather than 404-ing the whole
request, so a stale bookmark still compares the entries that do exist. When **none** of them resolve
the answer is 404 — there is no such thing as an empty comparison.

## 🔒 A members-only entry, or another storefront's, is left out (F-054)

Each slug is read through the same gate the entry's own page uses (`findReadableEntry` in `content-read.service.ts`): a published
entry whose `data.requires_entitlement` the reader does not hold, or that belongs to another
organisation's storefront, is dropped from the set exactly as a draft is (S6), so the comparison
never names it. When none is left the answer is 404. It used to build a column for both. A member
whose entitlements open the page keeps the column. Proved in
`test/endpoint/public/members-only-entry-surfaces.test.ts`.

## Not applicable

`round-trip` (a read), `conflict`, `unauth`/`forbidden`/`ownership` (public), `feature-gate`,
`ratelimit` (the public tier's, not this endpoint's). `list` is answered by the bound rather than by
pagination: this is a matrix over an explicit id list, and the bound IS its page size.

| #   | Given / When                                                                                | Then                                                                                       | Class        |
| --- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------ |
| S1  | two published entries, then the same pair with `diff=true`                                  | 200 with a column per entry; `differs` absent without the flag, correct per row with it    | happy        |
| S2  | 🔴 six distinct ids, and six distinct ids on an UNKNOWN type                                | 400 both times, with the same message — the bound runs before the first database read      | validation   |
| S3  | twelve copies of one id                                                                     | 200 with one column — the bound counts the set that would actually fan out                 | happy        |
| S4  | 🔴 two entries on different spec forms, asked in both orders                                | 200; the foreign column is all `null` and flagged differing; the FIRST slug picks the form | happy        |
| S5  | no `slugs`; an unknown query field; an empty `slugs`                                        | 400 naming `slugs`; 400 naming the unknown field; 400 `BAD_REQUEST` from the service       | validation   |
| S6  | one published + one draft + one unknown, then only the last two                             | 200 with the published column alone; 404 when nothing resolves                             | notfound     |
| S7  | `locale=zz`, then `locale=z`, then eleven characters, then `en`                             | 404, then **400 naming `locale`** twice as on every sibling (#929), then 200               | locale       |
| S8  | the current ETag, then the same query with `diff=true`                                      | 304 on revalidation; a different validator for the diff view                               | happy        |
| S9  | 🔴 the whole body, by key set                                                               | `{formKey,diff,entries,groups}`; columns are `{slug,title}`; rows carry no ids             | pii          |
| S10 | 🔒 a members-only slug beside a public one, as a guest and as a non-member (F-054)          | 200 with the public column alone; the members-only slug is absent                          | notfound     |
| S11 | 🔒 only a members-only slug, then public slugs on another organisation's storefront (F-054) | 404 both; a member keeps the members-only column                                           | feature-gate |

## Sabotage

- `MAX_COMPARE_ENTRIES` raised from 5 to 50 → S2 red on both halves.
- `const primary = columns[0]` changed to the last column → S4 red, naming the form that was drawn.

Both anchors asserted unique before patching, both restored with `git checkout --` on the explicit
path.

## 🔴 The locale bound is the shared one now (#929)

This route spelled its querystring out inline and its copy of `locale` carried no bounds, so
`?locale=z` was a **400 naming the field** on six sibling satellites and a **404** here. It now
spreads `publicEntryQuerySchema.properties`.

Scanning the router rather than trusting #929's count of seven found an **eighth** site with the same
unbounded declaration — the draft preview — and two more on the UGC routes mounted under the same
prefix. `test/endpoint/_meta/public-locale-bound.test.ts` resolves every `querystring:` on those
files, inline or named, and fails if one mentions `locale` without taking the shared schema. It
carries its own controls: that the parser found the querystrings at all, and that the shared schema
really does bound — otherwise every route could name a schema that bounds nothing and the rule would
still pass.
\n
