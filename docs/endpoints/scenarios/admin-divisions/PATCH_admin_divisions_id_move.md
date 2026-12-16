---
id: PATCH /admin/divisions/{id}/move
auth: admin
feature: "—"
test: test/endpoint/admin/divisions.test.ts
dependsOn:
  - POST /admin/divisions/
settings: []
i18n: n/a
notes: "Rewrites every descendant's path and depth in one transaction. The three refusals share a status and are told apart by message."
---

# PATCH /admin/divisions/{id}/move — scenarios

- **Auth:** admin · **Permission:** `divisions.edit` (expanded from `settings:manage`)
- **Test:** `test/endpoint/admin/divisions.test.ts`

## Moving a node moves the subtree, or nothing

Every descendant's `path` and `depth` are rebuilt in the same transaction as the node's own. A partial
move leaves rows whose path describes a tree that no longer exists — and nothing downstream would report
it, because a subtree read is a prefix scan that believes the paths it finds.

🔴 **The root case is where an off-by-one hides.** A root's path is `/` and its child's is `/{rootId}/`,
so a rewrite that included the node's own id would look correct on the moved node and wrong on the
child. S3 reads both.

## `parentId` is required, including `null`

"Move it to the root" is a thing an operator says out loud. An absent `parentId` would otherwise mean
two different things, so the body requires it and `null` is the explicit way to say root.

## The three refusals share one status

A cycle, an illegal level pairing and an over-deep result all answer one request shape with one 400. A
test asserting only the status would stay green with two of the three guards deleted — so every
assertion here reads the message. That is the inherited suite's scenario and it is referenced rather
than duplicated.

| #   | Given / When                                                                                | Then                                                                                                                       | Class              |
| --- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | an empty body                                                                               | 400 naming `parentId` — a move is never implicit                                                                           | validation         |
| S2  | an unknown node; then an unknown parent                                                     | 404 for the node; the parent's refusal names the parent, before anything is written                                        | notfound           |
| S3  | a province with a city under it, moved to the root                                          | 200; the province is depth 0 with path `/`, and the city is depth 1 with path `/{province}/`                               | round-trip         |
| S4  | a node with a three-level subtree, moved                                                    | every descendant's path and depth rebuilt in one transaction                                                               | round-trip         |
| S5  | a move into the node's own subtree; an illegal level pairing; a result past the depth bound | 400 each, told apart by their **messages** — a status-only assertion would stay green with two of the three guards deleted | validation         |
| S6  | an admin without `settings:manage`, then no cookie                                          | 403, then 401                                                                                                              | forbidden · unauth |

Rows S4–S6 are proved by the blocks this file already carried from M54 T54.4 and are referenced rather
than rewritten.

**Not applicable.** `conflict`, `list`, `feature-gate`, `locale`, `pii`, `ratelimit`, `ownership`.
