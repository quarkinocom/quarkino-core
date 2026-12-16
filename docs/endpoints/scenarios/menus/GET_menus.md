---
id: GET /menus/
auth: public
feature: "—"
test: test/endpoint/public/menus.test.ts
dependsOn:
  - GET /menus/{slug}
settings: []
i18n: n/a
notes: "One call per page render, capped at 10 distinct slugs and refused before any lookup, with an ETag to revalidate against (#938)."
---

# GET /menus/ — scenarios

- **Auth:** public · **Test:** `test/endpoint/public/menus.test.ts`

## What it is for

A storefront needs its header and its footer before it can render anything. This is the one call that
fetches both, keyed by slug, with misses omitted rather than fatal — a stale slug in a frontend build
must not take the whole navigation down.

## 🔴 The list had no bound — fixed in W6.26 (#938)

```ts
const unique = [...new Set(slugs.map((s) => s.trim()).filter(Boolean))];
await Promise.all(unique.map(async (slug) => { … }));
```

One cache read per slug and, on a miss, one to two queries — all issued at once, with no cap in the
schema (`slugs` had no `maxLength`) and none in the service. 1,200 distinct slugs were accepted and
every one resolved; the practical ceiling was Node's ~16 KB header limit, and the route sits in the
`public-unauthenticated` tier at 100 requests a minute per address. Amplification rather than a
usable denial of service, which is why it was `medium`.

**Ten distinct slugs, refused before the first lookup.** The sibling
`GET /content/{typeKey}/specs/compare` was copied for the ORDER as much as for the number: an
over-long list costs nothing because the count is checked before any read. Ten admits every real use
— a header, a footer, a mobile drawer and a couple of column menus is four or five, and the seed
ships four.

**Counted after DE-DUPLICATION**, so twenty copies of `header` is one menu and not twenty against the
cap. The bound is on the WORK, which is what the request actually costs.

**And a character bound in the schema**, `maxLength` = 10 × (120 + 1), derived from the `maxLength` a
menu slug is created under. The two are not substitutes and the issue is right that neither alone is
enough: one bounds the BYTES the parser handles before any code of ours runs, the other bounds the
work the handler does. A megabyte of commas passes a count check having already been parsed; ten
one-character slugs pass a length check having done ten lookups.

🔴 **They overlap, and the cheaper one wins — which broke the first version of the test.** S4 used to
send 1,200 slugs; that is eleven thousand characters, so it is now refused by `maxLength` with
`REQUEST_VALIDATION` and never reaches the count check at all. A scenario claiming to measure the cap
would have been measuring the schema. S4 sends ELEVEN short slugs, and S4c keeps the long list for
the guard it actually exercises.

**"Before any lookup" is asserted where it can be measured.** A status code cannot tell a cap that
runs first from one that runs after the fan-out — both answer 400.
`test/integration/menu-slug-cap.test.ts` doubles the cache and the repository and counts the calls,
with a control at exactly the cap so that a service refusing everything could not pass it.

## The two smaller shapes, answered rather than left

- `GET /menus/` with no `slugs` resolves `"".split(",")` → `[""]`, which filters to nothing, and
  answers `{}`. The bare collection URL is **not** "every menu" — and the route description says so
  now, because the URL reads as if it should be.
- **The collection carries an ETag**, like its single-menu sibling. It is the call a storefront makes
  on every page render and it was the one of the pair that could not be revalidated, which made the
  cheap request the expensive one. S7 asserts the header, a real 304 against it, and that a different
  set of menus produces a different validator — a header that never changes is not a validator.

## Misses are omitted, not nulled

A slug that does not exist, and one whose menu is inactive, are both simply absent from the keyed
object. `null` would say "this menu exists and is empty", which is a different fact and one the
frontend would render differently.

## Not applicable

`round-trip` (a read), `conflict`, `unauth`/`forbidden`/`ownership` (public), `notfound` (there is no
404 on this route by design — that is what S1 and S6 assert), `feature-gate`, `locale`, `ratelimit`
(the public tier's).

| #   | Given / When                                           | Then                                                                                       | Class      |
| --- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------ | ---------- |
| S1  | two real slugs and one that does not exist             | 200 with a keyed object of two; the miss is omitted, not a 404 and not a `null`            | happy      |
| S2  | the same slug repeated, with blanks between            | 200 with one key — the list is deduplicated and trimmed before anything is looked up       | happy      |
| S3  | two slugs that resolve to nothing, then the bare URL   | `{}` both times — the empty set, and the bare URL is not "all menus"                       | list       |
| S4  | 🔴 eleven distinct slugs, then ten                     | 400 naming the maximum, then 200 — the boundary from both sides (#938)                     | validation |
| S4b | 🔴 twenty copies of one slug                           | 200 and one key — the cap counts distinct slugs, because the work is what is bounded       | validation |
| S4c | 🔴 1,200 slugs, and five thousand commas               | 400 `REQUEST_VALIDATION` on `slugs` — the character bound, which fires before the count    | validation |
| S5  | an unknown query field                                 | 400 `REQUEST_VALIDATION` naming it — unlike the single-menu route, this one has a contract | validation |
| S6  | one active and one INACTIVE slug                       | only the active key, and the inactive menu's labels appear nowhere in the body             | happy      |
| S7  | 🔴 a successful read's headers, then a conditional one | `public, max-age=300`, no `Set-Cookie`, an ETag — and 304 with an empty body on the second | pii        |

## Sabotage

Shares its assembly with `GET /menus/{slug}`, whose document records the two patches
(`buildItemTree(items, false)` and an `id` added to `toPublicNode`). Five of its own, since W6.26:
raising the cap reddens S4 and the integration control; moving the check to AFTER the fan-out reddens
only the integration test, which is exactly the property no status code can see; removing `maxLength`
reddens S4c alone; dropping the ETag reddens S7 alone; and counting non-distinct slugs reddens S4b
and its integration twin.
