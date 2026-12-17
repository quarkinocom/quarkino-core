---
id: POST /admin/entries/{id}/blocks
auth: admin
feature: "—"
test: test/endpoint/admin/entry-blocks-and-versions.test.ts
dependsOn:
  - POST /admin/content-types/
  - POST /admin/entries/
settings: []
i18n: error messages only
notes: "Only a BLOCK-kind content type may be placed. A REFERENCE inside a block's data becomes a real edge on the PARENT entry, which is what makes the delete guard see it."
perf:
  notBenchable: "each request appends a block, so every request measures a longer composition than the last"
---

# POST /admin/entries/{id}/blocks — scenarios

- **Auth:** admin · **Permission:** `content.*.create`
- **Depends on:** `POST /admin/content-types/`, `POST /admin/entries/`
- **Test:** `test/endpoint/admin/entry-blocks-and-versions.test.ts`

## `kind` is the gate, and it is checked here rather than assumed

A block is an instance of a content type whose `kind` is `BLOCK`. Placing a `COLLECTION` type into a
page is refused with a 400. That matters because `kind` is immutable after creation
(`updateContentTypeBodySchema` accepts neither `key` nor `kind`), so the check here is the only place
the distinction can be enforced — a type cannot become a block later, and a block cannot stop being
one.

## A block's references are the parent's references

The interesting consequence of adding a block is not the block row. It is that a REFERENCE **inside
the block's data** becomes an edge on the **parent entry**, through `syncEntryReferences`, which walks
the entry's own fields and every block in its composition and replaces the edge set whole.

That single design decision is what makes three separate things true at once:

- `GET /admin/entries/{id}/references/incoming` on the target lists the host entry;
- `DELETE /admin/entries/{target}` is refused with a 409 while the block exists;
- the edge survives an unrelated edit to the host, because the replacement reads both sources every
  time.

S3 asserts all three from one fixture, because they are one mechanism and testing them apart would
suggest they could disagree.

## Values inside a block are validated like values anywhere

Block `data` goes through the same field engine as an entry's, so a value breaking a configured rule
is a `422 VALIDATION_FAILED` with `details.fields` — scoped to the offending key inside the block.
`test/integration/content-block-admin.test.ts` covers the GROUP-scoped error shape at integration
level and it is not restated here.

## Lenses

- **ui** — claimed the editor needs the whole composition back after an append, not the new block.
  Served: the response is the entry.
- **operator** — claimed placing the wrong kind of type should say so before the page renders. It
  does, at 400. S4.
- **customer** — claimed a block must not make a page unreadable. That is the deleted-target case, and
  it holds: the reference renders `null` rather than 500ing. Asserted from the delete side.
- **super-admin / ux** — dismissed.

| #   | Given / When                                                | Then                                                                                                               | Class              |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------ |
| S1  | a BLOCK type appended to an entry                           | 200; the composition contains it at `sortOrder: 0`                                                                 | happy + round-trip |
| S2  | a second block — a different subject                        | 200; appended after the first, at `sortOrder: 1`                                                                   | happy + round-trip |
| S3  | 🔴 a block whose REFERENCE points at another entry          | the target's incoming list names this entry, its `DELETE` is a 409, and both survive an unrelated edit to the host | round-trip         |
| S4  | a `blockTypeId` whose kind is not `BLOCK`                   | 400; no block is added                                                                                             | validation         |
| S5  | a `blockTypeId` that does not exist                         | 400 or 404 in the standard envelope, never a 500; no block added                                                   | validation         |
| S6  | block data breaking a configured field rule                 | 422 `VALIDATION_FAILED` with `details.fields`; no block added                                                      | validation         |
| S7  | a missing `blockTypeId`; then an unknown property           | 400 `REQUEST_VALIDATION` with `details.fields`                                                                     | validation         |
| S8  | an entry id that does not exist                             | 404 `NOT_FOUND`                                                                                                    | notfound           |
| S9  | no cookie; then a garbage token                             | 401 both times; no block added                                                                                     | unauth             |
| S10 | an admin holding `media:manage` instead of `content:manage` | 403; no block added                                                                                                | forbidden          |

**Not applicable:** `conflict` (no unique key on the composition), `list`, `ownership` (org-scoped,
covered by `entry-scope.test.ts`), `feature-gate` (unflagged), `locale`, `pii`, `ratelimit`
(admin default only).

## Files are checked in the entry's organisation (F-051)

A file (media asset) a block names must belong to the organisation of the entry, not the root. An entry of organisation B can use B's own asset, and cannot use one that belongs only to the root organisation (422, no block written).
