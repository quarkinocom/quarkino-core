---
id: GET /content/{typeKey}/filters
auth: public
feature: "—"
test: test/endpoint/public/content-engagement.test.ts
dependsOn:
  - GET /content/{typeKey}
settings: []
i18n: the protocol locale is accepted and answered; labels are not translated yet
notes: "AC 7 asks for a per-admin-only-filter assertion over a set that is empty today — the honest half is enumerated here, the vacuous half is named rather than faked."
---

# GET /content/{typeKey}/filters — scenarios

- **Auth:** public, tokenless · **Test:** `test/endpoint/public/content-engagement.test.ts`

## What this endpoint is for

A panel or a storefront asks what a list can be filtered by, and builds a control for a filter nobody
wrote a control for. The answer is M35 T35.3's metadata envelope — `{ surface, resource, filters[] }`,
each filter carrying `key`, `label`, `public`, `valueSchema` and `index` — deliberately the same shape
that answers "what are this resource's fields", so a client reads one shape for both.

Three predicates decide what appears: the **surface** (`content_list`, `catalog_list`,
`admin_entries`), the **content type** (a filter names the types it applies to, or `"*"`), and the
**audience** (`public: false` means panel-only). All three live in the registry; the route enumerates
nothing.

## 🔴 The one AC that cannot be falsified from here, said out loud

AC 7 asks that the public document be checked **per admin-only filter by name**, "since a single
spot-check would pass while one leaked". Every filter the registry declares today is `public: true`.
That loop would run over an empty set and pass however broken the endpoint was — the exact shape the
lane contract calls a guard that cannot fail.

This is not speculation. Removing the audience predicate from `filtersFor` outright —

```ts
return audience.admin ? true : filter.public;   →   return true;
```

— leaves the whole file **green**. That result is on the merge request beside the seven sabotages that
did turn something red, because a negative result deliberately obtained is evidence and an omitted
one is a gap.

The mechanism is not unowned. `test/unit/filter-registry.test.ts` faces the same wall and answers it
properly: `S13` builds a registry with a stand-in `internal_note` filter injected and enumerates every
non-public member of it. A route cannot do that, and a second test of the same rule would disagree
with the first the day the rule changes.

What **is** falsifiable from out here is the other two thirds of the same predicate. The surface and
the content-type refusals have a non-empty set of names, and `S4` enumerates all twelve catalogue
filters as absences — from the content list, where they do not belong by surface, and from a
non-product type, where they do not belong by type. Breaking `appliesToContentType` turns it red.
That is the nearest honest thing to what AC 7 asked for, and it is the assertion that would catch the
first admin-only filter leaking too, because `S3` pins the served key set by **members** rather than
by count.

## A refusal, not an empty list

A public caller asking about `admin_entries` is refused. Answering `filters: []` would be a 200 that
confirms the surface exists, which is the same enumeration the refusal exists to close — and the
filters would have been stripped anyway, so the empty list would have looked like a correct
implementation.

The refusal has to be indistinguishable from one for a surface that does not exist at all, or the
error message becomes the oracle. `S5` normalises the echoed name away and compares the two responses
whole. That property must survive the fix for #962.

`?surface=` — an empty string — is "not asked" rather than "invalid", and falls back to
`content_list`. Written down because it is otherwise a truthiness check a reader has to find.

## The default surface is the content list, even for `product`

`GET /content/product/filters` answers `content_list` and its single field-tree filter. A storefront
wanting the shop's twelve must ask for `?surface=catalog_list`. Worth knowing before somebody
concludes the catalogue filters have gone missing.

## What "with no route change" is asserted as

AC 9 says a filter registered as public appears in discovery with no route change. Every assertion
about the served set is equally satisfied by a hard-coded list in the route, so `S6` adds the missing
half: the route file and the controller are read from disk and asserted to mention **none** of the
twelve filter keys. The registry is the only source, and that is now a checkable claim.

| #   | Given / When                                        | Then                                                                                                            | Class      |
| --- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | the default surface, and `?surface=catalog_list`    | two different documents; `resource` echoes the type                                                             | happy 200  |
| S2  | any served descriptor                               | keys exactly `{key,label,public,valueSchema,index}`; an index or a bound                                        | contract   |
| S3  | the public document on both surfaces                | the pinned member set, and every filter `public: true`                                                          | contract   |
| S4  | the twelve catalogue filters, per name              | absent from the content list and from a non-product type                                                        | contract   |
| S5  | `?surface=admin_entries` vs an invented surface     | 400 both, indistinguishable once the echoed name is normalised                                                  | forbidden  |
| S6  | the route and controller sources                    | neither names a filter key — the registry is the only source                                                    | contract   |
| S7  | `?bogus=1` · `?surface=`                            | 400 naming `bogus`; an empty surface is the default, not an error                                               | validation |
| S8  | `?locale=fa`                                        | 200, `Content-Language: fa`, an identical document                                                              | locale     |
| S9  | a content type that does not exist; a malformed key | **200** and the key echoed; a key that cannot name a type is **400**, and the contract declares no `404` (#961) | notfound   |
| S10 | an entry slugged `filters`, written directly        | the discovery document, not the entry — which is why the write now reserves the name (#959)                     | contract   |
| S11 | anonymous, then signed in                           | `public, max-age=60` / `no-store`; no cookie; identical bodies                                                  | pii        |

**Not applicable:** `unauth` and `ownership` — the endpoint is public and owns nothing; a signed-in
caller gets the same document (`S11`), which is itself the assertion. `round-trip` — read-only.
`conflict` — no write. `list` in the pagination sense — the filter set is bounded by the registry, not
by data, so there is nothing to page. `ratelimit` — the route declares none; it is covered by the
`public-unauthenticated` tier like every other tokenless read. `feature-gate` — no flag; the surface
and audience predicates play that role and are `S4`/`S5`.

**Perf:** pending — the coordinator benches per area after merge.

## Recorded, not fixed

- **#961** — the route declares a `404` in its response schema and has no path that can emit one: the
  handler never reads the content type, so an invented key is answered 200 with the key echoed back
  as `resource`. `S9` asserts it as it behaves.
- **#959** — a published entry whose slug is `filters` is shadowed by this route and never answers at
  its canonical address; nothing at write time reserves the name. `S10` asserts it as it behaves, and
  proves the entry is still reachable by its url-key.
- **#962** — the refusal borrows `content.filter_wrong_surface`, whose message names the parameter as
  if it were a filter: _"surface" is not available on the admin_entries list_. `S5` depends on the two
  refusals staying identical, which the fix must preserve.

## 🔴 The 404 it could not emit, and the key it echoed (#961)

The route advertised a `404` and had no code path that could produce one: the handler never reads the
content type. Answering an unresolved key is the DELIBERATE half — a caller cannot use discovery to
enumerate an instance's content types — and W7.21 put that in the route's own description rather than
leaving it a silence a reader has to interpret. The declaration beside it was the defect, because a
client builds a branch against it and can never exercise it.

**An unemittable status cannot be observed by calling the endpoint.** S9 therefore asserts it against
the generated `docs/endpoints/openapi.json`: the operation declares `200` and `400` and nothing else.
That is the artefact the declaration exists for, and putting the `404` back turns the scenario red.

`typeKey` was `minLength: 1`, so any string reached the handler and came back reflected as `resource`
in a cacheable document. It now carries the content type key's own pattern and a length bound — the
same one the write applies — so the echo cannot be arbitrary, and this route stops 200-ing a key its
siblings refuse. Since #1144 that pattern admits `_` as well as `-`: the seeds had always written `_`, and the
copied pattern turned every seeded key into a 400. It is still no capitals, dots, slashes or spaces.

## 🔴 The shadow this route casts, and where it is answered (#959)

Fastify prefers `/:typeKey/filters` over `/:typeKey/:slug`, correctly — otherwise this route would be
unreachable. The other half was missing: nothing at write time stopped an entry being slugged
`filters`, so it published, the panel read it back, and its canonical address answered this document.

The rule lives at the WRITE, in `src/routes/content/reserved-slugs.ts`, and the reserved set is
derived from this router's own route table by an `onRoute` hook — so a static route added here
reserves its own name. It reserves only what actually shadows: `by-url` does, because
`/:typeKey/by-url/:urlEncode` ends in a parameter that swallows every entry sub-path; `specs` does
not, because `/:typeKey/specs/compare` ends in a literal no entry sub-route uses. See
`test/integration/reserved-entry-slugs.test.ts`, which demonstrates each reserved name's damage and
fails if one is reserved without a demonstration.
