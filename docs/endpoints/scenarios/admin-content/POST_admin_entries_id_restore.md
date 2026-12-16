---
id: POST /admin/entries/{id}/restore
auth: admin
feature: "—"
test: test/endpoint/admin/entries.test.ts
dependsOn:
  - DELETE /admin/entries/{id}
settings: []
i18n: error messages only
notes: "#1103 — a deleted entry comes back as a DRAFT, under its own names if they are free and `<name>-2`, `-3`, … if not, and the answer names every name and place it could not take back."
perf:
  notBenchable: "destructive — the first request restores the entry and every one after it measures the 409"
---

# POST /admin/entries/{id}/restore — scenarios

- **Auth:** admin · **Permission:** `content.*.destroy` (whoever may take a page away may put it back)
- **Test:** `test/endpoint/admin/entries.test.ts` (R1–R8); the tree and the translation group in
  `test/endpoint/admin/entry-structure.test.ts`

## Why this exists

#858 made both name indexes partial (`WHERE deleted_at IS NULL`). A deleted entry therefore releases
its `slug` and its `url_encode` the moment it goes, and the next editor can take them. The name
problem did not disappear. It moved here: clearing `deleted_at` on a row whose name now belongs to
a live entry is a unique violation. §6.12 wrote the rule before anything restored, and
`soft-delete-name-release.test.ts` waited for this endpoint as a fail-closed registry.

## What comes back, and how

- **As a DRAFT with its schedule cleared.** A person decides when it is live again. WordPress made
  the same call in 5.6, where an untrashed post returns as a draft (core Trac #23022). A schedule left
  in place would publish it later, at a date chosen before it was deleted.
- **Under its own names if they are free.** Otherwise it takes `<name>-2`, `-3`, and so on, for
  the slug and the url key **independently**. There is no `-copy`, because it is the same piece coming
  back. `renamed` names every column that changed; `{}` means both came back.
- **With no redirect.** A slug change through `PATCH` mints one; this deliberately does not, because
  the old name may belong to a live entry now, and a redirect from it would take that entry's address.
- **Under its nearest live ancestor.** Deleting its parent later lifted only live children, so its
  stored path can name rows that are gone. It hangs from the nearest ancestor still live and shallow
  enough, or becomes a root, and `reparented` says so.
- **Alone, if a sister took its locale.** A group with two sisters in one locale gives the
  language switch two answers, so it comes back in a group of its own (`translationDetached`).

Its reference edges, media attachments and terms are rebuilt from its own data, after the restore
commits, by the same functions every entry write runs. The media mirror re-validates the metadata the
entry carries, so a metadata rule tightened while the entry was deleted answers 422, as it would on an
edit. What the delete
gave to other records stays with them: its children stay where the delete lifted them, and a
collection the delete re-anchored onto a sister keeps the sister.

It writes a `RESTORE` version, a change record, and an `entry.restore` audit row whose metadata
carries `renamed`, `reparented` and `translationDetached`.

## Lenses

- **operator** — "I deleted the wrong thing" now has an answer, found in the trash
  (`GET /admin/entries?deleted=only`).
- **customer** — the page does not reappear by itself; it is a draft until published (R1).
- **super-admin** — another organisation's deleted entry is a 404, the same as a missing id (R7).
- **ui** — the response carries the three things a panel must show after a restore.

| #   | Given / When                                                              | Then                                                                                                                             | Class                |
| --- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| S1  | a published entry, deleted                                                | 200; DRAFT, `publishedAt` and `deletedAt` null, its own slug and url key; readable by the admin; public 404 until published (R1) | happy + round-trip   |
| S2  | 🔴 its slug and `-2` taken, its url key taken                             | 200; `renamed` is `{ slug: → -3, urlEncode: → -2 }`; nobody else's name moved; no redirect minted (R2)                           | conflict             |
| S3  | a publish scheduled before the delete                                     | both schedule columns null after the restore (R3)                                                                                | round-trip           |
| S4  | 🔴 a referrer deleted and restored                                        | its reference edge is back, and deleting its target is refused again (R4)                                                        | round-trip           |
| S5  | the history after a restore that renamed                                  | a `RESTORE` version under the new slug; an `entry.restore` audit row naming the rename (R5)                                      | round-trip           |
| S6  | a live entry; then a second restore of one just restored                  | 409 both times (R6)                                                                                                              | conflict             |
| S7  | 🔒 a missing id; another organisation's deleted entry                     | 404 both times, and theirs stays deleted (R7)                                                                                    | ownership + notfound |
| S8  | no cookie; a garbage token; `content:author`, who may edit but not delete | 401, 401, 403, and the entry stays deleted (R8)                                                                                  | unauth + forbidden   |
| S9  | 🔴 its parent deleted after it, its grandparent live                      | hangs from the grandparent; `reparented: { from: parent, to: grandparent }` (structure)                                          | round-trip           |
| S10 | its parent deleted, no ancestor left                                      | a root at depth 0; `reparented.to` null (structure)                                                                              | round-trip           |
| S11 | 🔴 a sister created in its locale while it was deleted                    | `translationDetached: true`; the sister keeps the group (structure)                                                              | conflict             |

**Not applicable:** `validation` (no body and one path parameter, whose malformed form is S7's 404).
