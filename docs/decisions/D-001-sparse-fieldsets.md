# D-001 — Sparse fieldsets: named views, bounded

- **Status:** accepted
- **Author:** Quarkino Core maintainers
- **Date:** 2026-09-02
- **Issue:** #561 · **Milestone:** M49, T49.11 (spike — no implementation lands under this issue)

## The question

A list endpoint returns the whole mapper output. Should a client be able to ask for less?

Three options were on the table:

1. **No, deliberately.** Lists return one shape; a client that wants less ignores what it does not
   render.
2. **Named views.** A closed vocabulary — `?view=card` — where each view is a projection the server
   declares.
3. **Sparse fieldsets.** JSON:API-style `?fields[entry]=id,title,slug`: the client names the fields.

The answer today is neither yes nor no, and **an un-made decision reads exactly like an oversight**,
which is the reason this document exists at all.

## The decision

**Option 2 — named views, with a closed vocabulary, and not built yet.** A follow-up issue carries the
implementation; this spike ships the decision and nothing else.

## The measurement

"A list pays for detail nobody renders" was an adjective. Measured against the real
`GET /admin/entries` with 25 entries (the default page size) each carrying a realistic rich-text body:

|                                                                                     | Bytes      |
| ----------------------------------------------------------------------------------- | ---------- |
| Today's response, 25 rows × 24 fields                                               | **33,532** |
| A `card` projection — `id`, `title`, `slug`, `status`, `updatedAt`, `contentTypeId` | **3,402**  |
| **Over-fetch**                                                                      | **9.9×**   |

Where the bytes are:

| Field                                      | Bytes   | Share |
| ------------------------------------------ | ------- | ----- |
| `data` (the entry's own field values)      | 16,816  | 50%   |
| `author` (the resolved display name block) | 2,151   | 6%    |
| `seo`                                      | 126     | <1%   |
| `blocks`, `references`, `machineFields`    | 76 each | <1%   |

Latency was 17.8 ms per call for the full list on a local database.

**Two caveats, both making the real figure worse rather than better.** `blocks`, `references` and
`machineFields` were _empty_ in this fixture — on a composed page they are the largest fields on the
row, so 9.9× is a floor. And the fixture used one paragraph of body text; a real landing page carries
more.

### Query cost

Counted from the code path in `listEntriesForAdmin`, which is four to five round trips:

1. `pinningEnabledFor` — conditional, only on a default-ordered single-type list
2. `listEntries` — the rows, and the count
3. `resolveAdminActors` — one batched lookup for every person the page names
4. `machineFieldsWithStalenessForEntries` — one batched lookup for the page's markers

**A `card` view removes exactly two of them** — steps 3 and 4 exist only to fill `author` and
`machineFields`, which a card does not render. It removes no more than that, because the list is
already batched: there is no N+1 here to win.

So the finding is that **the over-fetch is overwhelmingly bytes, not queries** — 9.9× on the wire
against two round trips out of five. That matters for the choice: you do not need arbitrary field
selection to drop two batched lookups and a blob. You need one named view.

## Why not sparse fieldsets

- **They are more granular than the need.** JSON:API's own tracker
  ([json-api#207](https://github.com/json-api/json-api/issues/207)) makes this argument against the
  feature in its own specification. The measurement above agrees: the saving is concentrated in one
  field, `data`, at 50% of the payload. Naming fields one at a time buys nothing that
  `view=card` does not.
- **Google's AIP-157** names view enumerations as the alternative to partial response, and warns that
  a partial-response default degrades declarative clients — every consumer must now know the field
  list, and the server can never tell what any client actually depends on.
- **The Quark precedent shows where the general answer ends up.** 654 resources, 166 slots on one
  model, and `load_with` — a mechanism general enough to express anything, which meant every caller
  expressed something different and nothing could ever be changed. A closed vocabulary is refusable;
  an open one is not.
- **A per-client response shape cannot be tested.** With `fields[]`, the set of possible responses is
  the power set of the fields, and the shape a given client actually receives exists only in that
  client's query string. With `view=card` there are as many response shapes as there are views, and
  each gets a test.

## Why not "no, deliberately"

That was the honest answer if the measurement came back small. It did not: 9.9× on a floor, with half
the payload in a field a card view never shows. Sending 33 KB to render 3 KB, on the endpoint an
operator refreshes most often, is real.

## What happens to `include`-style relation loading

**Nothing. It is not introduced, and this decision does not open the door to it.**

This is the same question one level down, and it is where `load_with` did the most damage in Quark: a
client naming which relations to load makes every relation on every model part of the public contract,
and it turns an ORM's traversal into an API somebody else's page depends on. The result is that no
relation can ever be renamed or lazily loaded again.

A view is a **server-declared projection**, and whether it needs a relation is the server's business.
`card` does not resolve authors because a card does not show one — not because a client said so. If a
future view needs a relation, that is a property of the view, decided here, in this repository, and
covered by a test.

## The vocabulary

Closed, small, and shared across every list that adopts a view:

| View   | What it is for                                 | Contains                                               |
| ------ | ---------------------------------------------- | ------------------------------------------------------ |
| `full` | the default, and what every list returns today | everything the mapper returns                          |
| `card` | a list rendered as rows or tiles               | identity, title, link, state, and when it last changed |
| `ref`  | a picker, a typeahead, a reference field       | identity and label only                                |

`full` is the default and is what an absent `?view` means, so **adding views to a list is additive and
never a breaking change** — which is exactly what the gate in `docs/api-versioning.md` requires, and
the reason the vocabulary can be extended later without a version.

Three, not thirty. A fourth view needs an argument, in this file.

### How a view is declared

Beside the list contract, in the same declaration, so the two cannot drift:

```ts
export const entryListContract = defineListContract({
  // … sorts, filters, ownership as today …
  views: {
    card: ["id", "title", "slug", "status", "updatedAt", "contentTypeId"],
    ref: ["id", "title", "slug"],
  },
});
```

One declaration consumed twice, as everything else in the contract is: the route's querystring schema
gets the enum, and the mapper gets the projection. A view naming a field the DTO does not have must
fail at boot, the way a route declaring an unknown permission already does — a view nobody can receive
is worse than no view, because it looks like it works.

### How OpenAPI advertises it

- `view` is a querystring parameter with an `enum` of the declared views and a `default` of `full`,
  emitted from the same declaration.
- The response is a `oneOf` of the view shapes with a discriminator, so a generated client can switch
  on the view it asked for rather than treating every field as optional.

## 🔒 Security, and #544's property

**No client string reaches `orderBy`, a column name, or a projection.** `view` is a closed enum
validated by the route's own schema before the handler runs, exactly as `sort` is: the client sends a
_name_, and the server maps that name to something it declared. The failure mode #544 exists to
prevent — a client string arriving at a column — is structurally impossible here for the same reason it
is impossible for sorts. This is a large part of why the closed vocabulary is the right shape and
`fields[]` is not: `fields[]` **is** a client string naming columns.

Two further properties to keep:

- **A view narrows and cannot widen.** `card` may not contain a field `full` does not, and no view may
  reach a field the caller's scope would not have returned. Views are a presentation concern applied
  _after_ authorisation, never a second way to ask for data.
- **Every view is covered.** Because the vocabulary is closed, "test every response shape" is finite:
  one conformance case per view per list, generated from the declaration, so a view added without a
  test fails the way an untiered endpoint now does.

## Which of the executable rules this bends

Re-read, and honestly:

| Rule                                                     | Effect                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spec-error-envelope`                                    | Untouched. Errors are unaffected by a view.                                                                                                                                                                                                                                                                                |
| `spec-response-schema`                                   | **Bent.** One operation gains more than one success shape. The rule asks that a success code declare content, and a discriminated `oneOf` does declare it — but the rule was written when "the response" was one thing, and it should be re-read when the follow-up lands rather than assumed to still say what is wanted. |
| `spec-input-bounds`                                      | Untouched, and helped: `view` is bounded by construction, being an enum.                                                                                                                                                                                                                                                   |
| Every sort is tiebroken · one `where` for rows and count | Untouched. A view changes the projection, never the query's shape.                                                                                                                                                                                                                                                         |
| The filter narrows and cannot widen                      | **Extended to views**, as stated above. Same rule, one layer out.                                                                                                                                                                                                                                                          |
| No parameter is unbounded                                | Satisfied.                                                                                                                                                                                                                                                                                                                 |

## What happens next

- A follow-up issue carries the implementation, with a full breakdown: the declaration, the boot
  guard, the OpenAPI emission, the conformance case per view, and the first list to adopt it.
- #561 closes on this document.
- **Nothing ships under #561.** A spike that quietly ships code is not a spike.

## Open questions, named rather than silently resolved

- **Which list adopts a view first.** `GET /admin/entries` is the measured one and the obvious
  candidate; whether the storefront list wants `card` too is a product question, not an API one.
- **Whether `ref` earns its place.** It is in the vocabulary on the strength of reference fields and
  typeaheads existing, not on a measurement. If the follow-up finds no caller, it should be dropped
  rather than shipped for symmetry.
- **Whether `oneOf` with a discriminator is what the admin panel's generated client actually wants.**
  It is the correct OpenAPI, and correct OpenAPI is not always what a given generator handles well.
  Worth ten minutes against the real generator before the follow-up commits to it.
