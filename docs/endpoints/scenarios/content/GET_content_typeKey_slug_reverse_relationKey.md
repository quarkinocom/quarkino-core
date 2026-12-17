---
id: GET /content/{typeKey}/{slug}/reverse/{relationKey}
auth: public
feature: "—"
test: test/endpoint/public/content-satellites.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}
settings: []
i18n: per-locale
notes: "The only satellite with no ETag, and the only one whose response schema is the leak guard."
---

# GET /content/{typeKey}/{slug}/reverse/{relationKey} — scenarios

- **Auth:** public · **Test:** `test/endpoint/public/content-satellites.test.ts`

## What it is for

"Articles by this author", "programs using this method". A content type declares named
`reverseRelations` in its config; this resolves one of them for a target entry into a page of the
published entries that point at it.

## Two published-only checks, and they fail differently

The TARGET must be published and the REFERRERS must be published, and those are separate reads with
separate predicates. A draft target answering 200 would publish the existence of an unpublished
entry; a draft referrer appearing in the list would publish its title and slug. S2 and S5 are
separate tests for that reason — one is about the entry you asked about, the other about the entries
you got back.

The relation itself is a third existence question. An undeclared `relationKey` is a 404 with its own
message (`content.relation_not_found`), so a client cannot use this endpoint to enumerate which
relations a type declares by watching for a different status.

## The response schema IS the guard here

Unlike the spec sheet one file over, this endpoint's response schema is complete: `entrySummarySchema`
declares `{id, type, slug, title}` and nothing else, so fast-json-stringify strips whatever a mapper
adds. That is the mechanism, and it means an assertion written as "the body does not contain the
string `passwordHash`" would be vacuous — it would pass whatever the mapper did. S7 asserts the key
SET of every entry, which is the only form of the assertion that can fail.

The rows behind those summaries carry `data`, `status`, `publishedAt` and the reference field itself.

## No ETag, and that is a decision

Four of the seven satellites carry a validator; this one does not. It is a page of a list, and
revalidating it costs the same two queries that answering it does, so a 304 would save the body and
nothing else. S8 records the absence so the next reader does not have to decide whether it is an
oversight.

## 🔒 A members-only entry, or another storefront's, is a 404 here (F-054)

The reverse-relation list reads the entry through the same gate the entry's own page uses
(`findReadableEntry` in `content-read.service.ts`): a published entry whose `data.requires_entitlement` the reader does not hold,
and an entry that belongs to another organisation's storefront, answer **404** in the standard
envelope, byte-identical to an unknown slug. It used to answer 200 for both, so the page was closed
and its satellite stayed open. A member whose entitlements open the page reads this surface
too. Proved in `test/endpoint/public/members-only-entry-surfaces.test.ts` (guest, signed-in non-member, member, other storefront).

## Not applicable

`round-trip` (a read), `conflict`, `unauth`/`forbidden`/`ownership` (public — the relation is a
property of published content, not of a viewer), `feature-gate`, `ratelimit` (the public tier's).

| #   | Given / When                                                                               | Then                                                                                       | Class        |
| --- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | ------------ |
| S1  | a relation with three referrers, and a declared but unused one                             | 200 with all three and a total; 200 with an empty list and `total: 0` for the second       | happy        |
| S2  | a draft referrer, and a referrer pointing at a DIFFERENT target                            | neither appears — the two ways this list could be wrong, asserted apart                    | happy        |
| S3  | `pageSize=2` over three, then a page past the end                                          | the two pages partition the set; the far page is empty and `total` still describes the SET | list         |
| S4  | `page=0`, `pageSize=101`, an unknown query field                                           | 400 `REQUEST_VALIDATION` naming `page`, `pageSize`, and the unknown field                  | validation   |
| S5  | an undeclared relation; an unknown slug; an unknown type; then the target set to DRAFT     | 404 in the standard envelope, all four                                                     | notfound     |
| S6  | `locale=zz`, then `locale=z`                                                               | 404 for the target; 400 naming `locale`                                                    | locale       |
| S7  | 🔴 the whole body, by key set                                                              | `{relationKey,entries,total,page,pageSize}`; every entry is exactly `{id,type,slug,title}` | pii          |
| S8  | a guest read                                                                               | `public, max-age=60`, and deliberately no ETag                                             | happy        |
| S9  | 🔒 a members-only entry, as a guest and as a signed-in non-member (F-054)                  | 404, the unknown-slug envelope                                                             | notfound     |
| S10 | 🔒 the same entry as a member; a public entry on another organisation's storefront (F-054) | 200 for the member; 404 on the foreign storefront                                          | feature-gate |

## Sabotage

`status: "PUBLISHED"` removed from `listPublishedReferrers`' where clause → S2 red, naming the draft
referrer that appeared. Anchor asserted unique; restored with `git checkout --` on the explicit path.
