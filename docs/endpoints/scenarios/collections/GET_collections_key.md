---
id: GET /collections/{key}
auth: public
feature: "—"
test: test/endpoint/public/collections.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}
settings: []
i18n: per-locale — a member with no sister in the asked-for locale is OMITTED, never rendered in the anchor's language
notes: "Every scenario is one way of asking the same forbidden question: how many things are in this rail that you cannot see."
---

# GET /collections/{key} — scenarios

- **Auth:** public, tokenless, optionally recognised · **Test:** `test/endpoint/public/collections.test.ts`

## What this endpoint refuses to answer

A storefront asks for a curated rail by its handle and gets the members this reader may see. The
interesting part is not the filter — it is everything else in the body that can describe what the
filter removed.

**The total, the rendered order and the empty cases each answer the forbidden question in a different
currency.** A filter that removes the members and leaves a total of three above two rows has refused
nothing. Neither has one that renders the survivors at ordinals 1 and 4, which states the distance. So
the visibility predicate runs **inside** the query, the total is computed over the same `FROM … WHERE`
text as the page, and the order the caller sees is a `ROW_NUMBER()` over the filtered set rather than
the stored `position`.

The composition is the other half. An entry is visible on the terms `entry.repository.ts` already
sets, a term on the pair `taxonomy-read.service.ts` and `search.repository.ts` both apply, a user on
`isPublic AND APPROVED`. Restating any of them here would be a fifth place for the rule to drift.

## What this bundle found, and how

The suite that arrived with M52 T52.6 already covered all eight acceptance criteria. The question
worth asking about a suite you did not write is not "what is missing from the case list" but **"is it
green for the right reasons"**, and the only honest answer is a measurement. Eight predicates in
`collection-read.repository.ts` were removed one at a time.

**Seven of the eight reddened their own scenario. One did not.**

```
AND e."deleted_at" IS NULL        →  AND TRUE        the whole file stayed green
```

That predicate carries a comment saying precisely why it exists:

> _The STORED anchor must be live, as well as the row that renders. Without this the lateral would
> find a live sister for a soft-deleted anchor and the member would stay on the storefront by
> accident._

The comment is right, and it was unfalsifiable. **At the default locale the lateral is
`r."id" = e."id"`**, so it resolves to the anchor itself and the lateral's own `deleted_at` check
already excludes it — the anchor predicate is genuinely redundant on that path. It is load-bearing
**only when a locale is asked for**, where the lateral looks for a sister and finds a live one. No
scenario in the suite passed a locale.

So this is not the two-independent-guards shape the round has met six times. It is a narrower and
more awkward one:

> **A guard can be redundant on the path every scenario takes and load-bearing on the one path none
> of them takes.** Sabotage says "nothing depends on this"; the truth is "nothing you asked depends on
> this". The remedy is the same as for the redundant pair — pin it where it is the only guard — but
> the diagnosis is different, and reading the sabotage as "the guard is dead code" would have been the
> expensive mistake.

`S11` is that scenario, and the same sabotage now reddens it.

## The absence claims and their positive halves

Three of the new scenarios exist because an absence assertion is only as strong as the proof that the
thing could have appeared.

- **`S10`** asserts an untranslated member is omitted in `fa`. On its own that is equally consistent
  with "the rail renders nothing in `fa`", so the same rail is read at the default locale and shows
  both members.
- **`S14`** asserts a guest cannot see an entitlement-gated entry. On its own that is equally
  consistent with a typo in the entitlement key, a broken join, or a fixture that never wrote
  `requires_entitlement` at all. So a member is given a plan conferring `content.read` and sees it.
  Nothing else in this file distinguishes a gate that works from a gate that refuses everybody.
- **`S15`** asserts nothing about a hidden member reaches the document — over the **whole serialised
  body**, with the needles in the titles, slugs, display name and handle rather than the ids. An id
  absent from a list says nothing about a title that arrived inside a resolved summary or an error
  string. The visible member's title is asserted present in the same body, so the needles are known to
  be the kind of string that would show.

## The locale decision, and where it is unlike the rest of the product

A `CollectionItem` stores one entry — the anchor — and the read resolves it to the sister for the
requested locale. **No sister means the member is omitted**, and the two rejected alternatives were
the anchor and the instance default. The deciding argument is that this codebase already answers the
question everywhere else: an untranslated entry read by URL is a 404, not the English original, so a
rail that rendered the anchor would be the single place a reader is shown a language they did not ask
for.

A sister that exists but is not published is the same answer by a different route (`S12`): the lateral
finds it, the publication check fails, and the member is absent rather than falling back.

🔴 **The cost, already stated in the service and worth repeating here:** an editor's rail is shorter in
an untranslated locale and nothing tells them so. The admin badge answers for the anchor's locale
only.

A locale nobody has enabled degrades to the default (`S13`) rather than emptying the rail —
`resolveRequestLocale` validates against the enabled set before the query ever sees it.

| #   | Given / When                                                                                                                                                                          | Then                                                                  | Class      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ---------- |
| S1  | published / unpublished / published                                                                                                                                                   | exactly the two, in their relative order                              | happy 200  |
| S2  | four separate reasons an entry is not public                                                                                                                                          | only the visible one — the rules are composed, not restated           | happy 200  |
| S3  | an inactive term, and one of a retired vocabulary                                                                                                                                     | both hidden — the taxonomy is checked as well as the term             | happy 200  |
| S4  | the same three-member rail                                                                                                                                                            | `total` is 2 while the stored count is 3                              | list       |
| S5  | any response                                                                                                                                                                          | no `itemCount` beside the page — the admin field answers the question | contract   |
| S6  | hidden members interleaved                                                                                                                                                            | ordinals 1-based and contiguous; the stored `position` never appears  | contract   |
| S7  | page 2 of a six-member rail                                                                                                                                                           | ordinals continue at 3 rather than restarting                         | list       |
| S8  | an all-hidden rail against a genuinely empty one                                                                                                                                      | identical bodies, 200, `total: 0` — never a 403                       | forbidden  |
| S9  | an unknown key                                                                                                                                                                        | 404; an empty collection is 200                                       | notfound   |
| S10 | a member with no sister in the asked-for locale                                                                                                                                       | omitted; its title absent from the document; both shown in `en`       | locale     |
| S11 | a soft-deleted ANCHOR whose sister is live, in `fa`                                                                                                                                   | omitted — the one path where the anchor check is the only guard       | locale     |
| S12 | a sister that exists and is unpublished                                                                                                                                               | omitted, not fallen back to the anchor                                | locale     |
| S13 | `?locale=zz`                                                                                                                                                                          | degrades to the default rather than emptying the rail                 | locale     |
| S14 | a gated entry, to a guest and to an entitled member                                                                                                                                   | absent then present — the gate's positive half                        | ownership  |
| S15 | a draft entry, an inactive term and a pending profile                                                                                                                                 | no title, slug, handle or display name anywhere in the body           | pii        |
| S16 | `pageSize=100000`, `0`, `-1`, `1.5`; `page=0`; a long locale                                                                                                                          | 400 naming the field — refused, never clamped                         | validation |
| S17 | POST / PUT / PATCH / DELETE as a super-admin                                                                                                                                          | 404 — a missing route, not a guarded one                              | unauth     |
| S18 | a guest and a recognised reader                                                                                                                                                       | `public, max-age=60` then `private … no-store`; no cookie set         | contract   |
| S19 | a thousand members, every other hidden, interleaved                                                                                                                                   | five pages, no repeat and no skip, `total` 500                        | list       |
| S20 | pages 1–3 of a two-hundred-member rail                                                                                                                                                | a full page at every boundary, never a short one                      | list       |
| S21 | the admin read of the same fixture                                                                                                                                                    | the hidden members returned and marked, agreeing with the storefront  | contract   |
| S22 | 🔒 entries in early access, behind an entitlement, after a lapsed member's term, of another organisation's members and for a role; a guest, an outsider, three kinds of member (#336) | the items and `total` are what the reader's pages open                | pii        |

`test/endpoint/public/collections-r2.test.ts` holds what an entry member carries beside its title:

| #   | Given / When                                                                   | Then                                                                                                                                              | Class |
| --- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| R1  | a product with a featured image, one with a social image too, one with neither | the featured image, as on its card; else the social image; else null                                                                              | happy |
| R2  | a type with a path pattern                                                     | `path` follows it, as the sitemap does; a declared path wins                                                                                      | happy |
| R3  | 🔴 three products and an article on a rail, then one product                   | each product's `price`, `priceFrom`, `pricesVary` and `availability` equal its card's; the article has no such key; the same number of statements | happy |

**Not applicable:** `round-trip` — read-only. `conflict` — no write. `feature-gate` — no flag; the
entitlement gate plays that role and is `S14`. `ratelimit` — the route declares none and is covered by
the `public-unauthenticated` tier like every other tokenless read; see the fixture note below.

**Perf:** pending — the coordinator benches per area after merge.

## The fixture hazard this file now guards against

The limiter's store is **in memory** under `NODE_ENV=test` — `rateLimit.plugin.ts:82` only reaches for
Redis outside it — so its counters are untouched by `resetDatabase` and live as long as the app, which
`beforeAll` builds once per file. `S19` alone makes five requests and `S20` makes three, all tokenless
and all counting against one IP-keyed ceiling of a hundred.

Every test now gets its own `remoteAddress`. The reason it is a helper rather than a comment is the
direction the failure travels: a scenario added later spends the last of the budget and the 429 lands
on a scenario nobody touched, which reads as flake and is answered by re-running.

## Recorded, not fixed

- **#928 — closed in W7.22, here as well.** The guest copy was `public, max-age=60` with nothing in
  `Vary` naming the cookie that decides which body it is, so a signed-in member could be matched
  against a stored guest entry and shown the rail without what they are entitled to. The issue names
  `content.routes.ts`; **this note is what recorded that the same router-level rule lived here too**,
  and the repair went to both. `S18` asserts `Cookie, Authorization` on the GUEST copy — the stored
  one, and the only assertion that can tell a working fix from one applied to the branch that is
  never stored — and asserts `Accept-Language` survived, because `Vary` accumulates from three
  unrelated `onSend` hooks and setting it discards the others.
- **#944** — `conventions.test.ts` reads a file's endpoints from its `describe` titles, and this file
  named none, so the inventory called the endpoint untested while four hundred lines of adversarial
  coverage sat here. This bundle's block is titled `GET /collections/{key} — …`, which claims it. The
  other sixty files are that issue's sweep, not this bundle's.
