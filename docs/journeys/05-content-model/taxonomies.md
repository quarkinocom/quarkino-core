# Taxonomies

A taxonomy is a vocabulary: categories, tags, brands, regions. It holds terms ([terms.md](terms.md)),
in a tree or flat, and says which content types may use it. Visitors see it as a menu of categories
with counts; authors see it as a picker; the shop sees it as filters. This file tells the vocabulary as
a whole, from its making to its end, and the public tree.

## Who, and what must be true first

- **Operator** with `taxonomy.list`, `.view`, `.create`, `.edit`, `.destroy` (`taxonomy:manage`).
  Every write also asks the operator to speak for the instance, since a taxonomy belongs to the whole
  instance: otherwise 403 with the area's `…_are_the_instances` key (F-041).
- **Visitor**: no session. A storefront may send its key (`X-Storefront-Key`), and then counts are that
  shop's.
- The content types it is limited to must exist. Nothing else.

## The map

```mermaid
stateDiagram-v2
  [*] --> Active: create, key for ever
  Active --> Inactive: PATCH isActive false
  Inactive --> Active: PATCH isActive true
  Active --> Gone: DELETE
  Inactive --> Gone: DELETE
  note right of Active
    public tree 200
  end note
  note right of Inactive
    public tree and term pages 404,
    admin still sees and edits,
    authors still assign
  end note
  note right of Gone
    all terms gone; refused
    while a field names the key
    or an entry holds its terms
  end note
```

**What else it tells.** Making, changing or deleting a vocabulary states `content.taxonomy.changed`
with its id, key and the kind of change, in the same transaction; a refused delete states nothing. A
vocabulary is the instance's, so the event names no organisation
([webhooks](../../webhooks.md#the-events-a-storefront-rebuilds-on)).

## Journeys

### J1. Make a vocabulary

**Where they are.** The taxonomies screen.

1. It opens → `GET /admin/taxonomies/` with `page`, `pageSize`, `sort` (`createdAt`, `key`, with `-`
   for descending), `q` over key and name, `hierarchical` for the trees or the flat ones, date ranges → rows without terms, inactive ones included.
2. "New": name, key, tree or flat, which types → `POST /admin/taxonomies/` → **201**. `hierarchical`
   defaults to true; no types means every type.
3. The screen opens it → `GET /admin/taxonomies/{id}` → the record with its whole term tree, unpaged,
   inactive terms included; empty now.

**Result.** A vocabulary, public at once, with no terms.

**If, and else.**

| What is different                       | The answer                                                              | What the person sees | What they can do next                         |
| --------------------------------------- | ----------------------------------------------------------------------- | -------------------- | --------------------------------------------- |
| Capitals or spaces in the key           | 400 on `key`                                                            | beside it            | lower case, digits, single `-` or `_` between |
| The key is taken                        | 409 `taxonomy.key_exists`                                               | on the key           | open the other, or choose another             |
| A type key that does not exist          | 400 `taxonomy.unknown_content_type_keys` naming them, **no field path** | a banner             | pick from the list                            |
| `?order=asc` or a sort it does not know | 400 naming the parameter and what is allowed                            | —                    | a fault of the screen                         |
| No vocabularies                         | 200, empty                                                              | an empty list        | offer the first                               |
| Double click                            | 409 the second time                                                     | a false failure      | look for the key before complaining           |

**What else changes.** Audit `TaxonomyCreate`; the (empty) cached tree is dropped.

**Order and time.** Before any TAXONOMY field can usefully name it, though nothing checks.

**Can it be taken back.** J4.

### J2. Change a vocabulary: name, types, tree or flat

**Where they are.** Its editor.

1. → `PATCH /admin/taxonomies/{id}` with what changed → 200. `contentTypeKeys` is replaced, not added
   to.
2. Where its term pages live, when not where the instance's `term_path_pattern` puts them →
   `pathPattern: "/brand/{slug}"` (or `/c/{key}/{slug}`) → 200. Search's term results and the
   sitemap place its terms there; `null` hands them back to the instance's pattern. The same field
   is taken on the create (J1). Changing it leaves one redirect rule for the whole pattern, so
   every old address keeps answering; `redirectOldAddresses: false` leaves none (#304,
   [redirects J5b](../07-site/redirects.md)).

**Result.** The new name is on the public tree on the next request.

**If, and else.**

| What is different                                                                             | The answer                                                                                                         | What the person sees        | What they can do next                                                                                    |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------- | -------------------------------------------------------------------------------------------------------- |
| `key` in the body                                                                             | 400, unknown field; nothing else was written either                                                                | beside it                   | keys are for ever: a new vocabulary, and move the terms by hand: a **dead end** for a rename             |
| A type is taken off the list whose entries are classified                                     | 200                                                                                                                | nothing                     | those entries keep their terms; their next assignment is refused with 400 `term.taxonomy_not_applicable` |
| Tree → flat while terms are nested                                                            | 200; they stay nested, and no new child is accepted (400 `term.taxonomy_flat`)                                     | a "flat" tree with branches | move the children to the root first                                                                      |
| A `pathPattern` without `/` first, without `{slug}`, or with another placeholder than `{key}` | 422 on `pathPattern`: `settings.term_path_not_a_pattern`, `…_needs_slug`, `…_unknown_placeholder`; nothing written | beside it                   | the instance setting's rule                                                                              |
| Unknown id                                                                                    | 404 `taxonomy.not_found`                                                                                           | not found                   | reload                                                                                                   |
| Two operators                                                                                 | the later wins field by field                                                                                      | —                           | reload before editing                                                                                    |

**What else changes.** Audit `TaxonomyUpdate` (which fields is not said). The cached tree and term
pages of the vocabulary are dropped in every language, and so are the composed pages that show its
terms (page dependency `taxonomy`, F-365). A `pathPattern` or an `isActive` in the body asks for a sitemap rebuild: a
retired vocabulary's term pages leave the sitemap with it, and come back when it is restored.

**Order and time.** Immediate, plus up to five minutes in browsers and shared caches (`public,
max-age=300`).

**Can it be taken back.** Save the earlier values.

### J3. Hide a vocabulary for a while

**Where they are.** Its editor, "active".

1. Off → `PATCH /admin/taxonomies/{id}` with `isActive: false` → 200. The public tree and all its term
   pages answer 404 at once at the server.
2. On again → everything returns, untouched.

**Result.** Visitors lose it; authors do not.

**If, and else.**

| What is different                 | The answer                                                                                   | What the person sees | What they can do next              |
| --------------------------------- | -------------------------------------------------------------------------------------------- | -------------------- | ---------------------------------- |
| An author still assigns its terms | 200                                                                                          | a normal picker      | expected; the classification waits |
| A breadcrumb through it           | the breadcrumb answers as if absent [src/services/content/content-breadcrumb.service.ts:164] | a shorter trail      | —                                  |
| A page cached before              | refreshed by the update (F-365)                                                              | the term gone        | —                                  |

**What else changes.** Audit `TaxonomyUpdate`.

**Order and time.** See J2.

**Can it be taken back.** Yes.

### J4. Delete a vocabulary

**Where they are.** Its editor, Delete. The screen must ask for the key to be typed: this is the
widest delete of content.

1. → `DELETE /admin/taxonomies/{id}` → **204**, only when no field names its key and no entry holds
   one of its terms. All its terms, at every depth, are gone.

**Result.** The public tree is 404; the key may be used again, for a vocabulary that starts empty.

**If, and else.**

| What is different                                                      | The answer                                                              | What the person sees | What they can do next                                                                   |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------- | -------------------- | --------------------------------------------------------------------------------------- |
| Entries are classified with it, or a TAXONOMY field names it           | 409 `taxonomy.in_use` with the counts of `fields` and `entries` (F-364) | the counts           | take the terms off the entries and change those fields first, or retire it instead (J3) |
| A type's sale rules name its terms (a root category, tax-exempt terms) | 204                                                                     | nothing              | the rule points at nothing; correct it                                                  |
| A second press                                                         | 404 `taxonomy.not_found`                                                | not found            | done                                                                                    |
| A tenant operator does it                                              | 403, the area's `…_are_the_instances` key                               | a refusal            | ask an operator of the root organisation                                                |

**What else changes.** Audit `TaxonomyDelete`. The cached tree and the composed pages that show its
terms are refreshed.

**Order and time.** An author saving at that moment is refused; a listing read a second earlier shows
links that now lead to 404.

**Can it be taken back.** No.

### J5. A visitor opens the category menu

**Where they are.** A shop or magazine page, any language.

1. The site asks → `GET /taxonomies/{key}` → name, whether it is a tree, and the active terms, nested
   and in order, each with name, slug, description, icon or picture address, and `count`.
2. Next time it sends the tag it was given (`If-None-Match`) → **304**, nothing to draw again.

**Result.** A menu with counts.

**If, and else.**

| What is different                           | The answer                                                             | What the person sees            | What they can do next                                                   |
| ------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------- |
| Unknown or inactive                         | one and the same 404 `taxonomy.not_found`                              | no menu                         | —                                                                       |
| No terms, or all inactive                   | 200, empty                                                             | an empty menu                   | hide it                                                                 |
| A term is inactive and its children are not | all absent                                                             | —                               | —                                                                       |
| `count` on a parent                         | entries directly under it, not its children's                          | "Clothes (0)" over full shelves | the site adds them up, knowing an entry under two children counts twice |
| The language has no translation             | the default language's, then the stored name; never blank              | a mixed menu                    | —                                                                       |
| A storefront key nobody issued              | 400 `storefront.unknown_key`                                           | an error                        | the site's configuration is wrong                                       |
| A cache in front of the API                 | answers differ by language and by storefront key, and `Vary` says both | —                               | —                                                                       |
| A restricted entry                          | not counted: the count is what a public reader may open                | —                               | —                                                                       |

**What else changes.** The tree is kept for an hour per language and storefront, and dropped by every
write to the vocabulary or its terms, and by every entry write (publish, unpublish, delete, restore)
of an entry classified in it (F-367), so counts follow at once.

**Order and time.** Up to five minutes behind for browsers.

**Can it be taken back.** A read.

## Seen as a product

1. **Fixed (F-041):** creating, updating and deleting a vocabulary take the caller's reach and refuse one who does not speak for the instance (`assertSpeaksForTheInstance` in `src/services/taxonomy/taxonomy-admin.service.ts`; the same in `term-admin.service.ts`).
2. **Fixed (F-364):** deletion is refused while fields name the key or entries hold its terms: 409
   `taxonomy.in_use` with both counts (`src/services/taxonomy/taxonomy-admin.service.ts`
   `deleteTaxonomyForAdmin`).
3. **Fixed (F-610):** the refusals of `term.invalid_terms` are message keys with the taxonomy key as a parameter (`term.not_found`, `term.of_another_taxonomy`), localised by the error handler in the reader's language [src/services/taxonomy/entry-term.service.ts `assertEntryDataTermsValid`].
4. **Fixed (F-365):** update and delete refresh the composed pages that show the vocabulary's terms
   (page dependency `taxonomy`, `taxonomy-admin.service.ts`).
5. **Deliberate (F-366):** turning a tree flat is allowed over nested terms
   [src/services/taxonomy/taxonomy-admin.service.ts:updateTaxonomyForAdmin]; the decision is recorded in
   [docs/endpoints/scenarios/admin-taxonomies/PATCH_admin_taxonomies_id.md:58]. A screen must say it.
6. A taxonomy's own name is translatable but has no translation route beside the term's; it goes
   through the general translation screen (04-instance).
7. **Fixed (F-367):** an entry's write (publish, unpublish, delete, restore) also drops the cached tree
   and term pages of every vocabulary the entry is classified in
   (`src/services/content/content-page.service.ts`, the entry's page bust).
8. `count` counts direct members only. To decide: offer the subtree count, which is what a menu shows.

## Operations told here

| Operation                       | Journey | Scenario document                                                                    |
| ------------------------------- | ------- | ------------------------------------------------------------------------------------ |
| `GET /admin/taxonomies/`        | J1      | [scenario](../../endpoints/scenarios/admin-taxonomies/GET_admin_taxonomies.md)       |
| `POST /admin/taxonomies/`       | J1      | [scenario](../../endpoints/scenarios/admin-taxonomies/POST_admin_taxonomies.md)      |
| `DELETE /admin/taxonomies/{id}` | J4      | [scenario](../../endpoints/scenarios/admin-taxonomies/DELETE_admin_taxonomies_id.md) |
| `GET /admin/taxonomies/{id}`    | J1      | [scenario](../../endpoints/scenarios/admin-taxonomies/GET_admin_taxonomies_id.md)    |
| `PATCH /admin/taxonomies/{id}`  | J2, J3  | [scenario](../../endpoints/scenarios/admin-taxonomies/PATCH_admin_taxonomies_id.md)  |
| `GET /taxonomies/{key}`         | J5      | [scenario](../../endpoints/scenarios/taxonomies/GET_taxonomies_key.md)               |
