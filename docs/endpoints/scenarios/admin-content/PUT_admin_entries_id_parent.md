---
id: PUT /admin/entries/{id}/parent
auth: admin
feature: "—"
test: test/endpoint/admin/entry-structure.test.ts
dependsOn:
  - GET /admin/entries/{id}
i18n: n/a
notes: "Moving a node moves its subtree, and the response counts every row. 🔴 #1010 — it will splice another organisation's entry into this tree, after which an ordinary move of your own node drags their rows with it."
---

# PUT /admin/entries/{id}/parent — scenarios

- **Auth:** admin · **Permission:** `content.*.edit` · **Feature:** none (per-type `hierarchy.enabled`)
- **Depends on:** `GET /admin/entries/{id}`
- **Test:** `test/endpoint/admin/entry-structure.test.ts`

## `content.*.edit`, not publish — a parent is part of what the entry IS

The route says so and the reasoning holds: a parent is like a title, not a decision about what the
public sees. (It is also, today, the same set of actors as `publish` — see #1017 and the pin
document; nothing can grant one without the other.)

## The count in the response is the assertion

A move rewrites the named row **and every descendant**, in one `UPDATE ... WHERE path LIKE`
statement, with the depth shifted by the same amount for every row. So `moved` is the only part of
the response that says anything about the rows the caller did not name, and a move that rewrote the
named row and left its children behind would answer 200 with a perfectly correct-looking `path`.

Scenario 2 therefore builds root → mid → leaf, moves `mid`, and asserts both `moved: 2` and the
**leaf's** path and depth. One without the other is half a test: the count could be right with the
rows unwritten, and the rows could be right with the count wrong, and only the pair says the
statement did what it reported.

`test/integration/entry-hierarchy.test.ts` owns the guards themselves — the cycle at two nodes and
at a long chain, self-parenting, wrong type, wrong locale, the depth cap naming itself, the flat
type, breadcrumbs, and the redirects a composed URL owes when a chain moves. This file asserts the
wire contract and the status class of each refusal, once.

## What the guards check, and the one axis they do not

`assertPlaceable` refuses a parent that is the entry itself, one in another **content type**, one in
another **locale**, one that sits at or below the entry (the cycle test, at any chain length, by path
prefix), and one that would take the tree past the type's depth cap — measured from the **deepest
descendant**, because the subtree comes with it.

It does not compare **organisations**. Content types are global in this system, so two tenants using
the same type and the same locale satisfy every check above. That is half of #1010.

## 🔴 #1010 — and the half that does not stop when the request does

`putEntryParent` passes the entry id and the parent id. `loadNode` selects on `id` and `deletedAt`.
There is no organisation and no viewer anywhere on the path.

```
alpha: PUT /admin/entries/{beta's entry}/parent  { parentId: <alpha's entry> }  -> 200 {"moved":1}
```

Beta's row keeps its `organizationId` and acquires a `path` inside alpha's tree. Then alpha does
something entirely ordinary — moves its **own** node under another of its own:

```
alpha: PUT /admin/entries/{alpha's entry}/parent { parentId: <alpha's root> } -> 200 {"moved":2}

beta's row before:  /{alphaMid}/{beta}/             depth 1
beta's row after:   /{alphaRoot}/{alphaMid}/{beta}/ depth 2
```

`moved: 2`, and one of the two belongs to another tenant. The subtree statement is correct and
correctly counted; it simply has no tenant predicate, and after the splice the subtree spans two of
them. Nothing alpha does from then on looks unusual — which is what makes this the sharpest instance
of the bundle's own scenario class, _writes that reach beyond the row they name_.

## Scenarios

| #   | Given / When                                               | Then                                                                                                       | Class          |
| --- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------- |
| 1   | 🔴 A child placed under a parent                           | 200 `{moved: 1, depth: 1, redirects: 0}` with the composed path, and the row agrees                        | `round-trip`   |
| 2   | 🔴 A three-node chain, the middle node moved               | `moved: 2`, **and** the leaf's own path and depth are right afterwards                                     | `round-trip`   |
| 3   | `parentId: null` on a placed entry                         | 200, depth 0, its own root path                                                                            | `happy`        |
| 4   | Re-placing an entry where it already sits                  | 200 `moved: 0` — nothing to do, said honestly                                                              | `conflict`     |
| 5   | A loop, self-parenting, another type, another language     | 400 `BAD_REQUEST` each                                                                                     | `validation`   |
| 6   | A type with no hierarchy                                   | 400, and nothing is written — a flat type cannot acquire a tree by accident                                | `feature-gate` |
| 7   | A body with no `parentId`, then one with an undeclared key | 400 `REQUEST_VALIDATION` naming the field                                                                  | `validation`   |
| 8   | A missing entry, then a missing parent                     | 404 `NOT_FOUND` both                                                                                       | `notfound`     |
| 9   | No cookie, then a garbage token                            | 401 both times                                                                                             | `unauth`       |
| 10  | An admin holding every capability but this one             | 403, and nothing is written                                                                                | `forbidden`    |
| 11  | 🔴 Another organisation's entry spliced into this tree     | **should** 404; today 200, and a later ordinary move drags their row — `skip`, #1010                       | `ownership`    |
| 12  | 🔴 A parent belonging to another organisation              | **should** 404; today 200 — `assertPlaceable` compares type and locale, never organisation — `skip`, #1010 | `ownership`    |
| 13  | The response body                                          | carries no credential material                                                                             | `pii`          |

**Not applicable.** `list` — not a collection. `locale` — a cross-locale parent is refused, which is
scenario 5; there is no locale parameter. `ratelimit` — the ordinary admin write tier.
