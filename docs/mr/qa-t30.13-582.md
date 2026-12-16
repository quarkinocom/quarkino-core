# T30.13 — Media delivery, menus, taxonomies & search

Closes #582.

The remaining public reads: the media proxy and its renditions, the two menu reads, the taxonomy tree
and its term page, and unified search. **56 scenarios across four files**, three defects filed, one
of them a stored XSS.

## What is here

| file                                       | endpoints                                                | tests |
| ------------------------------------------ | -------------------------------------------------------- | ----- |
| `test/endpoint/public/media-proxy.test.ts` | `GET /media/{assetId}`, `GET /media/{assetId}/{variant}` | 12    |
| `test/endpoint/public/menus.test.ts`       | `GET /menus/`, `GET /menus/{slug}`                       | 15    |
| `test/endpoint/public/taxonomies.test.ts`  | `GET /taxonomies/{key}`, `.../terms/{slug}`              | 19    |
| `test/endpoint/public/search.test.ts`      | `GET /search/`                                           | 10    |

Plus seven scenario documents under `docs/endpoints/scenarios/{media,menus,search,taxonomies}/`.
Nothing under `src/` is touched.

## The counts

```
npm run typecheck                        4 tsconfigs, clean
npx vitest run test/endpoint/public       5 files, 71 tests passed
npx vitest run test/endpoint/_meta/      21 files, 146 tests passed
```

`gen:inventory` was run to validate the front-matter and its output reverted. All seven rows come
back `☑ scen · ☑ tests · ☑ green`.

## Acceptance criteria

**AC 1 — the variant route.** Three claims, three tests. An unknown variant name is a 404, and the
assertion is about what did **not** come back: the original is fetched first and the refusal's
payload is compared against those bytes, because a handler that fell back would answer 200 with
plausible content and look reasonable in a browser. Four names are tried — a nonexistent one, one
that looks like a variant plus a digit, the right name in the wrong case, and a plausible synonym.
The long-lived headers are asserted on every success, and `original` is asserted to agree with the
un-variant route **and** to be right in absolute terms — see below for why the second half was
necessary.

**AC 2 — search.** A title match outranks a body match, with the body match written **first** so the
expected answer is the reverse of insertion order. The snippet is asserted to mark the term in both
the title and the body. Four shapes of unusable `q` are refused across two different layers, and the
whitespace case is the one that matters: it passes the schema and is refused by the service, so a
test that only sent an empty string would never reach the guard.

**AC 3 — the term tree.** Children come back in the persisted `sortOrder`, proved with a fixture
written in the opposite order. `?locale=fa` returns translated names **and** an untranslated term
keeps its base name, which is M28's attribute-level rule and the half that would otherwise be assumed.
`Accept-Language` is asserted to reach the same tree, because a route that read only
`request.query.locale` would pass the first half and fail every browser.

**AC 4 — not this bundle's.** It names `GET /seo/sitemap` and `GET /seo/robots`. Neither is in this
bundle's seven sub-tasks; both belong to **T30.102 (#654)**, whose own AC 1 and AC 2 cover the same
ground in more depth. The criterion is a copy-paste artefact in the breakdown, in the issue and in
`docs/milestones/M30-endpoint-qa-performance.md` alike. Recorded on #582 rather than worked around,
and #654 is in this lane, so it lands two bundles from now.

## Three defects filed

| #        | what                                                                                                                         | priority |
| -------- | ---------------------------------------------------------------------------------------------------------------------------- | -------- |
| **#937** | the search `snippet` is HTML by contract and unescaped in fact — an author can plant script in it                            | **high** |
| #938     | `GET /menus?slugs=` has no cap and issues one lookup per slug                                                                | medium   |
| #929     | (from T30.11, corrected here) the `locale` query parameter is injected unbounded into every schema that does not declare one | low      |

### #937 is the one worth reading

`snippet` is documented in the OpenAPI schema as "A highlighted excerpt (`<mark>…</mark>`)", so the
only way a client can render the highlight is to insert the string as HTML. It is built by
`ts_headline` over the stored document with no escaping. Reproduced end to end through the product's
own write path — `POST /admin/entries`, publish, search — not constructed with `prisma`:

```json
{ "snippet": "Written by an author <mark>ruby</mark> a b <img src=x onerror=alert(document.domain" }
```

**The partial filtering is what makes it dangerous rather than obvious.** The same position filled
with `<script>alert(1)</script>` comes back as `one two three  alert(1)  <mark>sapphire</mark>`:
Postgres's parser treats `<script>` as a single tag token and drops it, while
`<img src=x onerror=…>` contains spaces, is not one token, and survives verbatim. Anyone who probes
this by pasting a script tag concludes the endpoint is safe. Both halves are asserted in S10.

Filed high because this codebase already holds the rule and applies it twice —
`src/services/ugc/ugc-render.ts` puts every submitted body through a `sanitize-html` allow-list, and
the notification templates do the same. The search snippet is the third place that emits stored text
as markup and the only one that never got it.

Nothing is skipped. Every criterion in scope is verified by a named test; the two findings that
contradict current behaviour are asserted **as the code behaves**, with the inverting line named in a
comment and in the scenario document.

## Three things the sabotage runs found

**An agreement assertion cannot fail when both sides are wrong together.** AC 1's third clause is
"the un-variant route agrees on content type", and the first version of that scenario asserted exactly
that — equality between the two routes' `Content-Type`. Replacing the resolved type with a constant
left it **green**: the two routes agreed on being wrong, which is precisely what a single shared code
path makes likely. The scenario now carries an absolute assertion beside the agreement one (a PNG is
`image/png`, a PDF is `application/pdf`) and that version does fail.

**The M28 locale fallback is implemented twice, and either half alone holds.** `resolveField` ends in
`?? base`; `mergeRecord` then restores the base again when the resolution came back empty. Removing
either leaves the scenario green; removing both turns it red. This is the second bundle in a row to
meet that shape — T30.11's single-use download grant behaves the same way, in a completely unrelated
subsystem. A serial test can only falsify the conjunction, and a green sabotage against redundant
guards is not the same thing as a scenario that asserts nothing.

**Which layer keeps a field out depends on the depth.** `publicMenuItemSchema` types the first level
of a menu and declares `children` as an untyped object array, so Fastify strips nothing below the
root; `toPublicNode` is the only thing keeping `id`, `isActive` and `sortOrder` out of a nested node.
The leak assertion therefore walks the whole tree and checks the key set at every depth, and the
fixture is required to reach depth 2 before it means anything.

## Notes for the reviewer

- **Every test gets its own client address.** Public reads are 100/minute keyed by IP in an in-memory
  store that lives as long as the app, and four files of this size would otherwise start reporting
  429s as endpoint behaviour.
- **The taxonomy fixtures maintain `path` and `depth`.** Both are materialized and the reads use
  them — `ancestorsOf` parses the breadcrumb out of `path`, `descendantsOf` matches its prefix. A
  fixture that set only `parentId` still nests correctly in the tree read and then produces an empty
  breadcrumb and an empty subtree, with nothing in the failure naming the cause. It cost a cycle here
  and the reason is written into the fixture.
- **Menu slugs and taxonomy keys are minted fresh per test.** Both endpoints cache in Redis by key
  and `resetDatabase` does not flush those, so a reused key answers the next test from the previous
  one's rows.
- `perf` is omitted from all seven front-matter blocks: benchmarking is serial and belongs to the
  coordinator.

## Coverage referenced rather than repeated

`media-admin.test.ts` (the upload pipeline), `menu-cache.test.ts` and `taxonomy-cache.test.ts` (an
admin write busts the cache and moves the ETag), `taxonomy-public.test.ts` (#742 — a restricted entry
reaches none of the public term surfaces), and `search-endpoint.test.ts` (drafts, `noindex`,
non-searchable types, inactive taxonomies, injection safety). Each is named from the scenario document
that would otherwise have duplicated it.
