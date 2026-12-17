---
id: POST /admin/entries/{id}/duplicate
auth: admin
feature: "—"
test: test/endpoint/admin/entry-derivation.test.ts
dependsOn:
  - GET /admin/entries/{id}
i18n: n/a
notes: "The reference implementation for access on this surface — organisation AND viewer, resolved once, 404 either way; its neighbour POST /admin/entries/{id}/translate resolves neither (#991). 🔴 #996 — copying a subtree 500s whenever two copies want the same url key, and `count` above 1 with a subtree always does."
---

# POST /admin/entries/{id}/duplicate — scenarios

- **Auth:** admin · **Permission:** `content.*.create` · **Feature:** none
- **Depends on:** `GET /admin/entries/{id}`
- **Test:** `test/endpoint/admin/entry-derivation.test.ts`

## Duplication is a derivation, and the interesting question is what it drops

A copy that carried too much is visible and one delete away. A copy that quietly carried too little
looks complete and is discovered by a customer. That asymmetry decides every default here: the eight
copy concerns — `fields`, `blocks`, `terms`, `specs`, `attachments`, `references`, `prices`,
`children` — are all **on**, and an unnamed concern takes its default rather than being quietly off.

So the scenarios are not "did it return 201". They are: which of the eight did this request ask for,
and did exactly those arrive? A test that duplicates with the default scope and checks the title has
measured nothing about the seven concerns it did not name.

Three things are **never** carried, each for a stated reason:

- **the status.** The copy is a `DRAFT` whatever the source was — publishing a copy is a human act.
- **the template flag.** `isTemplate` says _this row is a starting point_, a claim about that row;
  carrying it would make every instantiation another template, and none of them can be published.
- **the slug and the url key.** Both are freshly derived and de-collided, which is why duplicating
  twice answers 201 twice instead of 409.

And two are carried that a reader might not predict: `visibleToRoleIds`, so a restricted entry's
copy is restricted, and `sortOrder`, so the copy lands beside its original rather than at the end.

## The access model, and why this endpoint is the one to copy from

`postEntryDuplicate` builds `orgScope` with `scopedQuery`, passes `organizationId` and a viewer, and
`duplicateEntry` narrows **once**, at the top, with `findEntryInOrganization`. Everything below works
from the row that returned. A source in another organisation and a source restricted to roles the
operator lacks are both **404**, never 403 — the caller must not learn it exists.

The copy is then written with `organizationId: source.organizationId` rather than the actor's, which
is only safe _because_ the narrowing already happened; the service comments say so, and the
transaction deliberately does not re-read the source by id, because a second read would be an
unnarrowed read of a scoped model.

Two endpoints away, `POST /admin/entries/{id}/translate` resolves neither axis. The comparison is the
whole of #991, and it is worth stating here rather than only there: the guard exists, it is correct,
it is eleven lines up the same controller file, and it was not reused.

## The depth bound refuses rather than truncates

`children: true` walks the inheritance subtree, and a tree deeper than `MAX_COPY_DEPTH` (5) is
refused with **400** `entry.duplicate_too_deep` naming the bound. It is checked while descending, so
a pathological tree is refused before it is read into memory, and the refusal happens before the
transaction opens — a too-deep tree costs nothing and leaves nothing behind.

Truncating would have been the other choice and is the worse one: a copy silently missing its
deepest pages is the failure that gets discovered by a customer.

## 🔴 #996 — two copies that want the same url key answer 500

The root copy de-collides its url key against a list loaded once and pushed to as it mints. Each
child rebuilds that list from scratch, through the **module-level** Prisma client rather than the
transaction's, so it cannot see the rows this transaction has just written — and two children cannot
see each other either.

The adjacent line is the tell: the child's **slug** is de-collided through `tx.entry.findMany` and is
correct; its **url key** is not. One word apart, and the slug's correctness is exactly what makes an
audit of this code read as "duplication de-collides names".

Three ordinary requests, each a single call against a clean database, all **500**:

| Request                              | Answer                                                            |
| ------------------------------------ | ----------------------------------------------------------------- |
| a parent and its child share a title | 500, unique constraint on `(content_type_id, locale, url_encode)` |
| two children share a title           | 500                                                               |
| `count: 2`, every title distinct     | 500                                                               |

The third is the one to read twice: **`count` above 1 with any inheritance child never works**,
whatever anything is called, and `children` defaults to on. The transaction rolls back whole, so
nothing is corrupted — the action is simply impossible and the operator is told "Something went
wrong."

The subtree scenarios below therefore use distinct titles on purpose. A fixture calling its nodes
"Parent" and "Child" can never produce this, which is why the D45.2 integration tests are green.

## #992 — the 422 this route declared could not happen (repaired in W7.8)

The route's response map declared `422: errorRef`. The only `ValidationError` in the service is the
`count` guard, and `duplicateEntryBodySchema` carries the same bound under
`additionalProperties: false`, so AJV refuses 0 and 21 first with **400** `REQUEST_VALIDATION`. The
service guard is defence in depth for the two in-process callers (`entries.bulk.ts`,
`entry-translation.service.ts`), which do not pass through the schema; it stays. The route's claim
that a client will see it does not.

The scenarios always pinned **400**, so the repair turned none of them red — scenario 11 now also
asserts, against the generated document, that no 422 is declared beside it.

🔴 **The derived guard cannot see this direction, and deliberately is not asked to.** W7.6's reach is
structural: `new ValidationError` in a body it can walk to counts, whether or not a request can get
there. Answering "declared but unreachable" approximately **deletes** declarations, which is the
mistake wave 2 made twice, so the route carries a row in `thrown-status-declarations.test.ts`'s
`EXEMPT` naming the check that refuses first, rather than a new guard inferring it.

The number `20` was also written twice — in the schema and as `MAX_COPY_COUNT` — with only the
schema's copy reachable from HTTP. The schema imports the constant now, so raising one is no longer
a silent no-op.

## 🔒 A duplicate keeps each block's visibility (F-052)

The copied rows carry each block's `requiresEntitlement`, `visibleFrom` and `visibleUntil`; a gated
block was public on the copy before. Proved in `test/integration/entry-duplicate.test.ts`.

## Scenarios

| #   | Given / When                                                                          | Then                                                                                                         | Class        |
| --- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------ |
| 1   | An entry with fields and SEO, no body                                                 | 201, one copy, title suffixed `(copy)`, fresh slug and url key                                               | `happy`      |
| 2   | `count: 3`                                                                            | 201 with three copies, **three distinct slugs** and three distinct url keys                                  | `happy`      |
| 3   | 🔴 The copy read back from the database                                               | `DRAFT`, `isTemplate: false`, `publishedAt` null, its own `translationGroupId`                               | `round-trip` |
| 4   | 🔴 A PUBLISHED source                                                                 | the copy is a DRAFT — the status is never carried                                                            | `round-trip` |
| 5   | 🔴 Provenance                                                                         | `duplicatedFromEntryId` is the source, `duplicatedByUserId` is the actor, `authorId` is the actor            | `round-trip` |
| 6   | 🔴 A restricted source (`visibleToRoleIds`), duplicated by someone who holds the role | the copy carries the same restriction                                                                        | `round-trip` |
| 7   | 🔴 `scope: { fields: false }`                                                         | the copy's `data` is empty and its `seo` is null, while a default-scope copy of the same source carries both | `round-trip` |
| 8   | 🔴 `scope: { children: false }` on a parent with a child                              | `children.rule` is `excluded`, `copied` is 0, and the child has no copy                                      | `round-trip` |
| 9   | Default scope on the same parent                                                      | `children.rule` is `carried`, `copied` is 1                                                                  | `round-trip` |
| 9b  | 🔴 A parent and child that share a title                                              | **should** 201; today 500 on the url key — `skip`, #996                                                      | `conflict`   |
| 9c  | 🔴 `count: 2` on a parent with a child, titles all distinct                           | **should** 201 with two subtrees; today 500 — `skip`, #996                                                   | `conflict`   |
| 10  | Duplicating the same entry twice                                                      | 201 twice, four distinct slugs — de-collision, not a conflict                                                | `conflict`   |
| 11  | `count: 21`, then `count: 0`                                                          | 400 `REQUEST_VALIDATION` naming `count`, and no 422 declared beside it (#992)                                | `validation` |
| 12  | An undeclared body property                                                           | 400 `REQUEST_VALIDATION` naming it                                                                           | `validation` |
| 13  | An id no entry has                                                                    | 404 `NOT_FOUND`                                                                                              | `notfound`   |
| 14  | A soft-deleted entry                                                                  | 404 — a deleted source is not a source                                                                       | `notfound`   |
| 15  | No cookie, then a garbage token                                                       | 401 both times                                                                                               | `unauth`     |
| 16  | An admin holding every capability but `content:manage`                                | 403 `FORBIDDEN`                                                                                              | `forbidden`  |
| 17  | 🔴 An editor acting in A duplicates B's entry                                         | 404, and nothing is written in either organisation                                                           | `ownership`  |
| 18  | 🔴 A source restricted to a role the operator lacks                                   | 404 — the same refusal `GET /admin/entries/{id}` gives                                                       | `ownership`  |
| 19  | The response body                                                                     | carries no `passwordHash`, token or secret anywhere in it                                                    | `pii`        |
| 20  | 🔒 a source with a members-only and a scheduled block (F-052)                         | the copy's blocks carry the same `requiresEntitlement`, `visibleFrom` and `visibleUntil`                     | `round-trip` |

**Not applicable.** `list` — not a collection. `locale` — the copy takes the source's locale and the
endpoint has no locale parameter; translating is the neighbouring route, deliberately.
`feature-gate` — duplication is not behind a flag. `ratelimit` — the admin tier applies and no
bespoke limiter does; it writes rows rather than spending at a vendor, which is what
`METERED_ENDPOINTS` is for and why its neighbour is in there and this is not.

## Children the caller may not open (F-049)

With children in the scope, the copy walks the subtree as the caller. A child restricted to roles they lack, or in another organisation, is not copied, and neither is anything under it; the source and the children they may open are copied as before. Copying it would have put content they cannot read into a draft they own.
