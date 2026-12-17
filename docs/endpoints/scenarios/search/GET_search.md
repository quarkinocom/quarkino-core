---
id: GET /search/
auth: public
feature: "—"
test: test/endpoint/public/search.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "`snippet` is HTML by contract, so the author's text arrives escaped and only `<mark>` is markup (F-058, #937) — and an empty query is a refusal, never a match-everything scan."
---

# GET /search/ — scenarios

- **Auth:** public, tokenless · **Test:** `test/endpoint/public/search.test.ts`

## The two things a search endpoint gets wrong

It shows what it should not, and it scans what it should not. AC 2 names both.

The **disclosure** half — drafts, `noindex`, non-searchable types, inactive taxonomies, and the M48
entitlement scope — already has a subject-matter file in `test/integration/search-endpoint.test.ts`,
and two tests of one rule disagree the day the rule changes. It is referenced, not repeated. What is
here is the endpoint's own contract.

## 🔒 The snippet is HTML by contract, so the author's text arrives escaped (F-058, #937)

The OpenAPI schema describes `snippet` as "A highlighted excerpt (`<mark>…</mark>`)". A client can
only render the highlight by inserting the string as HTML. It is built by `ts_headline` over the
stored document — title, the string values of `data`, the SEO description — and the stored text is
raw, so it used to arrive live:

```json
{ "snippet": "Another a b c <img src=x onerror=alert(1)> <mark>sapphire</mark>" }
```

**The partial filtering made it dangerous rather than obvious.** The same position filled with
`<script>alert(1)</script>` came back as `one two three  alert(1)  <mark>sapphire</mark>`:
Postgres's text-search parser classifies `<script>` as a single `tag` token and drops it, while
`<img src=x onerror=…>` contains spaces, is not one token, and was re-emitted verbatim. Anyone who
probed this by pasting a `<script>` tag concluded the endpoint was safe.

Now the excerpt is escaped first (`markedExcerpt`), and the match markers the repository put around
each hit become `<mark>` / `</mark>` only afterwards, never the other way round. The author's
`<img …>` arrives as `&lt;img src=x onerror=alert(1)&gt;`; the only markup in a snippet is the
search's own `<mark>`. S10 asserts both payloads and that, once `<mark>` is removed, no `<` or `>`
is left.

## An unusable query is refused in two different layers, and the distinction matters

| `q`         | refused by                              | code                                     |
| ----------- | --------------------------------------- | ---------------------------------------- |
| absent      | AJV                                     | `REQUEST_VALIDATION`, `details.fields.q` |
| `""`        | AJV (`minLength: 1`)                    | `REQUEST_VALIDATION`                     |
| `"   "`     | the service (`buildSearchQuery` → null) | `BAD_REQUEST`                            |
| `"!!! ---"` | the service                             | `BAD_REQUEST`                            |

A test that only sent an empty string would leave the whitespace path — the one that would actually
become a full-table scan if the guard went — unasserted, because it never reaches the guard being
tested. All four are in S4, alongside the shape they are being refused **into**: a query with no
matches is a 200 with an empty set, so "refused" cannot be read as "found nothing".

## The ranking claim has to be falsifiable

AC 2 asks that a title match outrank a body match for the same word. S1 writes the **body** match
first, so the expected answer is the reverse of insertion order and a handler that returned rows in
any incidental order cannot pass. The score itself is asserted as ordered, not just the titles —
`ORDER BY rank DESC` reversed turns it red.

## `types` narrows entries and leaves terms alone

Documented asymmetry: the filter names content-type keys, and a taxonomy term is not one. A filter
that silently dropped terms would make the vocabulary unreachable from a filtered search, which is
the kind of thing nobody notices until a category stops appearing in the picker.

## Not applicable

`round-trip` (a read), `conflict`, `unauth`/`forbidden`/`ownership` (tokenless — and deliberately so:
`search()` is called without a `userId`, so every caller gets a guest's entitlements, which is the
safe direction and means a member cannot find their own gated content here), `feature-gate`,
`ratelimit` (the `public-unauthenticated` tier's).

| #   | Given / When                                                               | Then                                                                                                                     | Class      |
| --- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------- |
| S1  | 🔴 a body match written FIRST, then a title match                          | the title match ranks first, and its score is strictly higher                                                            | happy      |
| S2  | the same pair                                                              | both snippets mark the term; the body match's excerpt is drawn from the body                                             | happy      |
| S3  | an entry and a taxonomy term matching one word                             | both kinds come back; a term's `type` is its taxonomy key                                                                | happy      |
| S4  | 🔴 no `q`, empty `q`, whitespace `q`, punctuation `q`; then a no-match `q` | 400 ×4 across two layers, then 200 with `total: 0` — refused is not "found nothing"                                      | validation |
| S5  | three matches at `pageSize=2`                                              | the two pages partition the set and the total describes the set, not the page                                            | list       |
| S6  | `pageSize=51`, `page=0`, an unknown field, `locale=e`                      | 400 `REQUEST_VALIDATION` naming each                                                                                     | validation |
| S7  | `types=` one of two searchable types, with a term also matching            | the other type's entry is gone; the term is still there                                                                  | happy      |
| S8  | the current ETag, then a different page                                    | 304; `public, max-age=60`; no `Set-Cookie`; a different page is a different validator                                    | happy      |
| S9  | 🔴 every result, by key set                                                | exactly seven fields, and the entry's row id appears nowhere                                                             | pii        |
| S10 | 🔒 stored `<img … onerror>` and stored `<script>` (F-058)                  | both snippets still `<mark>` the match; the img tag arrives as `&lt;img …&gt;` and nothing but `<mark>` is markup (#937) | pii        |

## Sabotage

Anchors asserted unique, restored with `git checkout --` on the explicit path:

- `ORDER BY rank DESC` → `ASC` → S1 red;
- the empty-query throw disabled → S4 red.
