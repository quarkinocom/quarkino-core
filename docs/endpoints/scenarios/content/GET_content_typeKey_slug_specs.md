---
id: GET /content/{typeKey}/{slug}/specs
auth: public
feature: "—"
test: test/endpoint/public/content-satellites.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}
settings: []
i18n: per-locale
notes: "The sheet's ETag is over the VALUES, not the form — an authoring edit to the structure is invalidated by a different mechanism."
---

# GET /content/{typeKey}/{slug}/specs — scenarios

- **Auth:** public · **Test:** `test/endpoint/public/content-satellites.test.ts`

## What it is for

The technical specification table a storefront renders under a product: the entry's resolved spec
form, minus the groups and keys the author disabled for this particular entry, with values filled and
labels localized. It is the input to the comparison matrix one file over, and the two must agree
about what a "key" is — they share `hydrateSpecStructure` and `localizeSpecValue` for exactly that
reason.

## The thing that can go wrong that a status code does not describe

**The form's assembled structure is cached in Redis for an hour, keyed by the form key, and the
values are not.** That split is what makes AC 1 provable at all: editing a spec VALUE changes the
sheet on the next request, so the ETag moves and a stale `If-None-Match` stops matching. Editing the
form's STRUCTURE goes through the admin write path, which busts `spec:v2:<formKey>` — a different
mechanism, covered by `test/integration/spec-public.test.ts`, and deliberately not re-asserted here.

It also bites the tests. `resetDatabase` flushes the currency, feature-flag, sale-rule, locale and
translation caches; it does not flush this one. A test file that reused one form key across cases
would seed fresh rows with fresh cuids and then read a skeleton naming the previous case's key ids,
and every value would come back `null`. The fixture mints a unique form key per seed.

## A disabled key is ABSENT, not null

`null` says "this entry has no value for a key it has"; absence says "this entry does not have that
key". A group whose keys are all disabled drops out entirely rather than appearing empty. That is a
one-line decision in `getSpecSheetForEntry` and it would not survive as a code comment alone, because
the natural reading of a comparison matrix — where a disabled key IS `null`, in the sibling document
— is the opposite.

## The sheet names keys by their machine key and never by their row id

`{ key, label, type, unit, value }`, and nothing else. That matters more here than on most reads,
because the ids being withheld are the ones that address the admin spec API. 🔴 Note that the
response schema is **not** the guard: it declares `groups` as `items: { type: "object",
additionalProperties: true }`, so Fastify strips nothing inside a group. S7 asserts the key SET of
every group and every row, which is the only assertion that can fail if a mapper starts emitting an
id.

## 🔒 A members-only entry, or another storefront's, is a 404 here (F-054)

The spec sheet reads the entry through the same gate the entry's own page uses
(`findReadableEntry` in `content-read.service.ts`): a published entry whose `data.requires_entitlement` the reader does not hold,
and an entry that belongs to another organisation's storefront, answer **404** in the standard
envelope, byte-identical to an unknown slug. It used to answer 200 for both, so the page was closed
and its satellite stayed open. A member whose entitlements open the page reads this surface
too. Proved in `test/endpoint/public/members-only-entry-surfaces.test.ts` (guest, signed-in non-member, member, other storefront).

## Not applicable

`round-trip` (a read), `conflict`, `list` (not a collection), `feature-gate` (specs are not behind a
flag), `forbidden` and `ownership` (public, and there is no owner-scoped variant), `ratelimit` (the
`public-unauthenticated` tier's 100/minute applies, and the tier's own behaviour is
`test/endpoint/_meta/rate-limit-policy.test.ts`'s subject, not this endpoint's).

| #   | Given / When                                                                               | Then                                                                                                     | Class        |
| --- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | ------------ |
| S1  | two published entries with different values                                                | 200, each renders its own group/key/value table                                                          | happy        |
| S2  | an entry whose type declares no spec form                                                  | 200 with `{ formKey: null, groups: [] }` — an empty sheet, not a 404                                     | happy        |
| S3  | 🔴 the current ETag, then a spec value edited underneath it                                | 304 first; after the edit the ETag moves, the body shows the new value, the old validator stops matching | happy        |
| S4  | a draft entry that HAS values, an unknown slug, an unknown type                            | 404 in the standard envelope, all three                                                                  | notfound     |
| S5  | an unknown query field, and `locale=z`                                                     | 400 `REQUEST_VALIDATION` naming `nope` and `locale`                                                      | validation   |
| S6  | the same slug published in `fa`, then `locale=zz`                                          | the fa sheet for fa; 404 for a locale nothing is published in — never another locale's sheet             | locale       |
| S7  | 🔴 the whole body, by key set                                                              | every group is `{name, keys}` and every row is `{key,label,type,unit,value}` — no ids                    | pii          |
| S8  | a key disabled for this entry                                                              | the key is absent from the sheet, not present as `null`                                                  | happy        |
| S9  | a guest read                                                                               | `public, max-age=60` and `Content-Language: en`                                                          | happy        |
| S10 | 🔒 a members-only entry, as a guest and as a signed-in non-member (F-054)                  | 404, the unknown-slug envelope                                                                           | notfound     |
| S11 | 🔒 the same entry as a member; a public entry on another organisation's storefront (F-054) | 200 for the member; 404 on the foreign storefront                                                        | feature-gate |

## Sabotage

`etagOf` in `content-public.controller.ts` replaced with a constant → S3 red, naming the ETag that
did not move. Restored with `git checkout --` on the explicit path.
