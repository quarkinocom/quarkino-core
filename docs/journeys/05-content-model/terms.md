# Terms

Terms are the words of a vocabulary: "Watches", and under it "Diving". Operators build them into a
tree up to six levels deep and a thousand wide, order them, move branches, translate them, give them a
picture and perhaps a specification sheet. Visitors meet each one as a page: its name, where it sits,
what is below it and what is filed under it. The vocabulary itself is told in
[taxonomies.md](taxonomies.md).

## Who, and what must be true first

- **Operator** with `taxonomy.create`, `.edit`, `.destroy`; not asked to speak for the instance.
- **Visitor**, with or without a storefront key.
- The taxonomy must exist. A picture must be a file of the instance, not a company's; a spec form must
  be active; a parent must be of the same, hierarchical, taxonomy.

## The map

```mermaid
flowchart TD
  n["New term, last among its siblings"] --> live["Active"]
  live -->|"PATCH name, slug, picture"| live
  live -->|"PATCH parentId"| mv{"fits? six levels, no circle"}
  mv -->|"no"| no["400 too_deep or<br/>move_into_descendant"]
  mv -->|"yes"| moved["whole branch moves,<br/>last under the new parent"]
  live -->|"reorder siblings"| live
  live -->|"isActive false"| off["Inactive: it and everything below<br/>leave the public tree"]
  off -->|"isActive true"| live
  off -->|"a child's own address"| leak["still answers 200"]
  live -->|"DELETE"| gone["it, its branch and their<br/>classifications gone"]
  off -->|"DELETE"| gone
```

## Journeys

### J1. Build the tree

**Where they are.** The vocabulary's page, its tree on the left.

1. "Add" at the root: name, slug, perhaps description, icon **or** picture, sheet, metadata →
   `POST /admin/taxonomies/{id}/terms` → **201** with the term: depth 0, last in order.
2. "Add below": the same with `parentId` → depth 1.
3. They drag the siblings → `PATCH /admin/taxonomies/{id}/terms/reorder` with `parentId` (none for the
   root) and **all** ids of that level → 200 with the whole tree.

**Result.** The public tree shows it on the next request.

**If, and else.**

| What is different                                                     | The answer                                 | What the person sees                   | What they can do next                                                              |
| --------------------------------------------------------------------- | ------------------------------------------ | -------------------------------------- | ---------------------------------------------------------------------------------- |
| The slug is taken anywhere in this vocabulary, even in another branch | 409 `term.slug_exists`                     | on the slug                            | "watches-men" and "watches-women": slugs are unique per vocabulary, not per parent |
| Capitals, underscores or a non-Latin slug                             | 400 on `slug`                              | on it                                  | a name in another script needs a hand-written slug                                 |
| The parent vanished                                                   | 400 `term.parent_unknown`                  | a banner                               | reload the tree                                                                    |
| The vocabulary is flat                                                | 400 `term.taxonomy_flat`                   | a banner                               | make it a tree                                                                     |
| A parent from another vocabulary                                      | 400 `term.parent_other_taxonomy`           | a banner                               | a fault of the screen                                                              |
| A seventh level                                                       | 400 `term.too_deep`, with the limit        | a banner                               | hide "add below" at the sixth                                                      |
| The thousand-and-first                                                | 400 `term.too_many`, with the limit        | a banner                               | a second vocabulary, or a cleaning                                                 |
| Icon and picture together                                             | 400 `term.icon_or_image`                   | a banner                               | one                                                                                |
| A company's picture                                                   | 400 `term.image_asset_unknown`             | on the picker by the screen's own work | upload it to the instance                                                          |
| An inactive sheet                                                     | 400 `term.spec_form_unknown`               | —                                      | reactivate it                                                                      |
| `sortOrder` sent                                                      | 400, unknown field                         | —                                      | order by dragging                                                                  |
| The reorder is partial, repeats, or a colleague added one meanwhile   | 400 `term.reorder_siblings`, nothing moves | it snaps back                          | reload the level                                                                   |
| An unknown parent in a reorder                                        | 400 `term.reorder_siblings`, not 404       | the same                               | reload                                                                             |
| Lost answer to "Add"                                                  | unknown                                    | —                                      | reload; a repeat answers 409 on the slug                                           |

All these 400s come without a field path, so the screen must map the key to the input itself.

**What else changes.** Audit `TermCreate`, `TermReorder`. The tree's and the term pages' caches are
dropped. Composed pages are not refreshed.

**Order and time.** Parallel creations under one parent take turns (a lock on the sibling set) and get
distinct positions. The thousand is counted before the insert, so two at the limit can both pass.

**Can it be taken back.** Delete it (J4).

### J2. Correct a term, move a branch, hide one

**Where they are.** A term selected in the tree.

1. Rename it → `PATCH /admin/taxonomies/{id}/terms/{termId}` with `name` → 200.
2. Drag a branch under another → the same with `parentId` → 200: the term and all below it have new
   paths and depths; it stands last among its new siblings, its children keep their order.
3. Change the slug → 200. The old address is dead: no redirect is made.
4. Hide it → `isActive: false` → 200.

**Result.** The tree is right; pages carrying the term are marked stale under the old slug and the new.

**If, and else.**

| What is different                                    | The answer                                                      | What the person sees               | What they can do next                                     |
| ---------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------- | --------------------------------------------------------- |
| Into its own branch                                  | 400 `term.move_into_descendant`                                 | it snaps back                      | —                                                         |
| The branch would not fit below there                 | 400 `term.too_deep`                                             | it snaps back                      | flatten the branch first                                  |
| A new slug that is taken                             | 409 `term.slug_exists`                                          | on the slug                        | another                                                   |
| **Move and a taken slug in one save**                | 409, and the move has already happened                          | "failed", while the tree changed   | send the move alone; the screen must reload after any 409 |
| A picture while an icon is stored                    | 400 `term.icon_or_image`: judged on the merged result           | a banner                           | send `iconSlug: null` with it                             |
| The term belongs to another vocabulary               | 404 `term.not_found`                                            | not found                          | reload                                                    |
| The answer's `children`                              | always empty, whatever it has                                   | a branch that looks emptied        | keep the tree in the screen, or read the vocabulary again |
| Hidden, and it has children with their own addresses | the children's own pages still answer 200                       | a hidden branch one can still walk | hide the children too                                     |
| Two operators move two branches into each other      | each is checked against what it read; nothing prevents a circle | a branch vanishes from the tree    | see "Seen as a product"                                   |

**What else changes.** Audit `TermUpdate` (which fields is not said). Caches and pages as above.

**Order and time.** The move is one transaction; the scalar change is another, after it.

**Can it be taken back.** Move it back; its earlier position must be restored by a reorder.

### J3. Say a term in another language

**Where they are.** The term's translations tab.

1. They type the Persian name and description → `PUT
/admin/taxonomies/{id}/terms/{termId}/translations/{locale}` → **200**, and the answer holds the
   term in its **base** language.
2. The screen keeps what was typed rather than what came back.

**Result.** Visitors asking for that language see it on the next request; slugs stay the same in every
language.

**If, and else.**

| What is different                      | The answer                                  | What the person sees                                                   | What they can do next                                                    |
| -------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| A language the instance does not offer | 422 on `locale`                             | on the language                                                        | enable it first (04-instance)                                            |
| Too long a name                        | 422 `translation.value_too_long` on `value` | on the form, not on the input                                          | shorten it; if a description came with it, it was not saved              |
| A good name and a bad description      | 422, and the name **was** saved             | "failed", half true                                                    | correct and repeat: it is the same state                                 |
| An empty body                          | 200, nothing stored                         | —                                                                      | a translation cannot be cleared here; use the general translation screen |
| Right-to-left name                     | stored as typed                             | the field must turn right-to-left with the language, the slug must not | —                                                                        |

**What else changes.** Audit `TermUpdate`. The vocabulary's caches in all languages. Composed pages
keep the old name until they turn over.

**Order and time.** Repeating is the same state.

**Can it be taken back.** Type it again.

### J4. Delete a term

**Where they are.** The tree; the screen should show how many are below before asking.

1. → `DELETE /admin/taxonomies/{id}/terms/{termId}` → **204**: the term, its whole branch, and their
   classifications. Entries stay. The ancestors stay.

**Result.** The branch is gone from the public tree at once.

**If, and else.**

| What is different                            | The answer                 | What the person sees | What they can do next                                      |
| -------------------------------------------- | -------------------------- | -------------------- | ---------------------------------------------------------- |
| It has a hundred below it, and entries       | 204, no count, no question | nothing              | hide it instead, or move the children out first            |
| Already gone, or of another vocabulary       | 404 `term.not_found`       | not found            | reload                                                     |
| A collection, a sale rule or a menu names it | 204                        | —                    | those now name nothing (08, 09, 07) _unverified_ per owner |
| Entries whose TAXONOMY field holds it        | 204                        | —                    | 422 `term.invalid_terms` on their next save until cleared  |

**What else changes.** Audit `TermDelete` for the term alone, not for its branch. Pages that showed
this term are refreshed; pages that showed only a descendant are not.

**Order and time.** A colleague adding a child at that moment either fails or goes with the branch.

**Can it be taken back.** No.

### J5. A visitor opens a category page

**Where they are.** They chose "Diving" in the menu.

1. The site asks → `GET /taxonomies/{key}/terms/{slug}` with `page`, `pageSize` (to 100) and perhaps
   `includeSubtree=true` → the term, the trail of its ancestors, its active children, and a page of
   published entries a public reader may open, with `total`.
2. They go to page 2 → the same with `page=2`. With the tag → 304.

**Result.** A category page in one request, all of it in their language.

**If, and else.**

| What is different                                           | The answer                                                                                      | What the person sees       | What they can do next                                       |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------- | ----------------------------------------------------------- |
| Unknown term, inactive term, unknown or inactive vocabulary | one 404 `term.not_found`                                                                        | not found                  | the site cannot tell a dead category from a dead vocabulary |
| The slug was changed yesterday                              | 404                                                                                             | a dead link                | an operator adds a redirect by hand (07-site)               |
| A page past the end                                         | 200, no entries, the true `total`                                                               | an empty page              | offer the last page                                         |
| `pageSize=500`                                              | 400                                                                                             | —                          | —                                                           |
| An ancestor is inactive                                     | 200; the trail shows the hidden ancestor, which leads to 404                                    | a dead link in the trail   | hide the branch, not only its top                           |
| `includeSubtree` with a hidden child                        | that child's entries are left out; those of a **grandchild** that is itself active are included | entries of a hidden branch | see "Seen as a product"                                     |
| An entry under two of the terms                             | listed once                                                                                     | —                          | —                                                           |

**What else changes.** Cached an hour per language, storefront, term, scope and page.

**Order and time.** `public, max-age=300` on top.

**Can it be taken back.** A read.

## Seen as a product

1. **Found:** the move commits before the other changes, outside their transaction
   [src/services/taxonomy/term-admin.service.ts:171 then :175]. A 409 on the slug leaves the term
   moved, the cache undropped, and no audit row, since the controller audits after success
   [src/controllers/taxonomy/admin-taxonomy.controller.ts:118].
2. **Found:** circle, depth and width are judged on rows read before the transaction, without a lock
   [term-admin.service.ts:151 to :170, :110], and the descendants to rewrite are read outside it as
   well [src/repositories/taxonomy/taxonomy.repository.ts:262]: nothing prevents two moves at once from forming a circle or leaving a child with an old path (read from the code, not reproduced: _unverified_).
3. **Found:** the answers to creating, updating and translating a term carry `children: []` whatever it
   holds [src/models/taxonomy/taxonomy.mappers.ts:65], the same untruth that was repaired for spec
   groups.
4. **Found:** the public term page checks the term's own `isActive` and not its ancestors'
   [src/services/taxonomy/taxonomy-read.service.ts:128], puts inactive ancestors in the trail (:164)
   and, with `includeSubtree`, filters each descendant by its own flag only (:150). The tree hides the
   whole branch. Two answers to "is this hidden".
5. **Found:** children of the page are ordered by position with no tie-break (:139), like the tree.
6. **Found:** composed pages are refreshed on rename and on delete of the term itself only: not when a translation changes [term-admin.service.ts:262], not for the descendants a delete takes along [term-admin.service.ts:222].
7. Field paths are missing from every 400 of this family, and a translation's 422 names `value`, not
   `name` or `description` [src/services/i18n/translate.service.ts:75].
8. No count before a delete, and no merge of two terms: the commonest repair of a vocabulary has no
   operation.

## Operations told here

| Operation                                                         | Journey | Scenario document                                                                                                  |
| ----------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------ |
| `POST /admin/taxonomies/{id}/terms`                               | J1      | [scenario](../../endpoints/scenarios/admin-taxonomies/POST_admin_taxonomies_id_terms.md)                           |
| `PATCH /admin/taxonomies/{id}/terms/reorder`                      | J1      | [scenario](../../endpoints/scenarios/admin-taxonomies/PATCH_admin_taxonomies_id_terms_reorder.md)                  |
| `DELETE /admin/taxonomies/{id}/terms/{termId}`                    | J4      | [scenario](../../endpoints/scenarios/admin-taxonomies/DELETE_admin_taxonomies_id_terms_termId.md)                  |
| `PATCH /admin/taxonomies/{id}/terms/{termId}`                     | J2      | [scenario](../../endpoints/scenarios/admin-taxonomies/PATCH_admin_taxonomies_id_terms_termId.md)                   |
| `PUT /admin/taxonomies/{id}/terms/{termId}/translations/{locale}` | J3      | [scenario](../../endpoints/scenarios/admin-taxonomies/PUT_admin_taxonomies_id_terms_termId_translations_locale.md) |
| `GET /taxonomies/{key}/terms/{slug}`                              | J5      | [scenario](../../endpoints/scenarios/taxonomies/GET_taxonomies_key_terms_slug.md)                                  |
