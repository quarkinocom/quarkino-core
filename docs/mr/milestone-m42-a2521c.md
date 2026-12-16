## Summary

An entity gains export by registering a **definition**; the engine handles
queueing, streaming, formatting, storage, links, scope, audit and retention.

**From:** one narrow export and no engine — `exportFormSubmissionsCsv` built a
CSV synchronously inside the request, for one entity, with no bound, so a form
that outgrew the request timeout stopped working with no warning and no way
back. **To:** five registered exporters served by six generic routes, streaming
to private storage behind a requester-bound expiring link, honouring M33's
scope, gating the columns that identify a person behind a separate capability,
and purging the generated file after seven days while keeping the record that
it happened.

This is the **export half** of M42. The import half (T42.2\*, T42.3d) is a
second merge request.

## Scope

11 commits, 114 files. Breakdown:
[`docs/milestones/M42-import-export-engine.md`](../milestones/M42-import-export-engine.md).

| Task    | Delivered                                                                  |
| ------- | -------------------------------------------------------------------------- |
| T42.1a  | `TransferJob` (one table, both directions), exporter contract, boot guards |
| T42.1b  | Streaming CSV and XLSX with measured flat memory                           |
| T42.1c  | Private output, requester-bound signed download                            |
| T42.1d  | Scope, permission and personal-column gating                               |
| T42.1e  | Progress, cancellation, failure                                            |
| T42.1f  | Audit at four points, seven-day file sweep                                 |
| T42.1g  | Submissions export migrated; synchronous path deleted                      |
| T42.1h  | Filters from the admin grid and saved views                                |
| T42.3a  | Customer exporter                                                          |
| T42.3b  | Order exporters, header and line variants                                  |
| T42.3c  | Price exporter, the round-trip column contract                             |
| #559    | `updatedAt` as a bindable date range (own commit, droppable)               |
| T30.110 | Endpoint scenario bundle for the six routes                                |

T42.0a stays open by design — the owner authorises the engineering, not the
legal validity (the posture M40 took on T40.0a).

## Key changes

### The registry, and what a definition may not say

`define.ts` / `registry.ts` / `types.ts` with every guard throwing at module
load — the fifth registry in this codebase to use that shape.

**`ExportColumn` has no `personal` field at all.** A column names its SOURCE
(model + column) and `personal-columns.ts` asks
`services/privacy/personal-data.ts`. A definition cannot disagree with the map
because it cannot state an opinion — one list, not two kept in step by a test.

The same move a second time: the organisation half of the narrowing is read
from `TABLE_SCOPE` rather than assumed, and `defineExporter` refuses a model
`scoped-tables.ts` does not classify.

### Streaming, with no new dependency

`src/lib/spreadsheet/` writes CSV and XLSX over `node:zlib`. There is no xlsx
library, no zip library and no `@aws-sdk/lib-storage` in the tree, so this was
always a choice — and T42.2f AC2 (reject a decompression bomb _without
expanding it_) is not satisfiable through a library that hands back inflating
entries. DEFLATE and CRC-32 are borrowed; the container and the guard are ours.

Inline strings rather than a shared-strings table (a forward-only writer); two
passes over scratch disk rather than ZIP data descriptors (flat memory is the
AC, and some readers handle descriptors badly); ISO-8601 dates rather than
serial numbers (so CSV and XLSX carry identical values, and the 1900/1904
four-year shift cannot happen).

### The gate

`permission` decides WHETHER an export may run; `scope.listPermission` decides
HOW FAR it reaches — so the rows are the rows the caller could have LISTED.
Resolving the reach from the export permission instead would let an operator
with `users.list:own` and a broader `users.export` take every row they were
never able to see, and it would look perfectly correct.

Everything refuses rather than narrows: an `:own` grant on an entity with no
operator-owner column, an explicit request for a personal column without the
capability, and a reason supplied where none is required.

### Two capabilities, and one that was unreachable

D42.4's second capability could not be held by anybody. `users.personal.export`
is in the catalog, but roles grant the twenty coarse CAPABILITIES and no alias
expanded to a three-segment permission — the decision was written against the
permission layer while the runtime reads the capability layer. Only the
end-to-end test could find it.

`personal_data:export` is the coarse half, expanding to `export` only on the
`<entity>.personal` sub-resources (not MANAGE, for the reason `audit:read` is
not MANAGE), granted to the two top roles by migration and to nobody else.

## Testing & verification

Full suite **571 files / 5404 tests, EXIT=0, no unhandled errors**, measured on
this branch **rebased onto `b9811632`** (main carrying all of M44). The branch
contributes **+12 files and +209 tests**, unchanged by the rebase.

Endpoints **594 → 600** (the six export routes); bundles **92 → 93** (T30.110).
Both regenerated rather than hand-merged.

Every gate command run on its own line, unpiped, with its exit code read:
`typecheck` · `lint` · `format:check` · **`build`** · `gen:inventory:check` ·
`gen:bundles:check`, all 0. `build` is not in the documented gate but IS in CI
shard 1; `format:check` is the reverse, local-only and never checked by CI.

Flat memory is **measured**, in its own process with `--expose-gc`, at two row
counts:

|                      | `peakRowsHeld` | retained heap |
| -------------------- | -------------- | ------------- |
| 5 000 rows           | 500            | 8.83 MB       |
| 200 000 rows         | 500            | 8.99 MB       |
| _sabotaged_, 5 000   | 5 000          | 10.10 MB      |
| _sabotaged_, 200 000 | 200 000        | 80.28 MB      |

The XLSX writer was opened by **LibreOffice Calc and openpyxl** at authoring
time; its output is deterministic, so the byte-level assertion forces that
verification to be redone if it ever changes.

### Guards verified by BREAKING them

1. `PREVIEWED` on an EXPORT — refused by the CHECK constraint through raw `pg`;
   `IMPORT`+`PREVIEWED` accepted, so it discriminates rather than merely
   refusing.
2. Flat memory — the Quark precedent's cached `collection()` reintroduced. This
   also proved the FIRST metric wrong: the post-run heap did not move at all,
   because the array was collectable by then.
3. Formula neutralisation and CSV escaping made identity functions — 20 tests.
4. `:own` widened to `all`; personal columns silently dropped.
5. Saved-view ownership; unknown-filter refusal.
6. The order window moved to `createdAt`; a missing line split derived from the
   order total — five tests.
7. `discard()` returned to `destroy()` — the mid-write abandon test fails by
   name.

## Behaviour / compatibility

**One user-facing change, deliberate (D42.2).**
`GET /admin/forms/:id/submissions/export` still returns a FILE. It now enqueues,
runs, and returns the file if the job finished inside a short wait; a form that
has outgrown the window gets the job to poll — the case that previously held
the connection open until the request timed out and produced nothing.

Its output is byte-identical to a fixture captured from the old implementation
**under two deviations, both forced by other ACs**: a UTF-8 BOM (without it
Excel on Windows mojibakes every non-ASCII name), and formula neutralisation,
which lands on the PHONE column because a phone number starts with `+`. That is
the same fix — Excel already read `+393331199999` as a formula and evaluated it
to a bare number, so the old file was quietly losing the `+`. The test
un-neutralises every cell and requires the result to equal the fixture cell for
cell, then asserts exactly which two cells were guarded.

`services/form/csv-export.ts` is **deleted**, not left alongside.

## Migrations & ops

- `20260901103427_transfer_jobs` — `TransferJob` + 3 enums + a CHECK constraint
  (`PREVIEWED` is IMPORT-only).
- `20260901110500_grant_personal_data_export_capability` — grants
  `personal_data:export` to the developer and super-admin roles.
- New worker: `transfer-run`, carrying both the build jobs and the hourly
  expired-file sweep. **The sweep must be running in production** — it is the
  other half of the seven-day TTL, not optional housekeeping.
- New setting: `export_file_retention_days` (default 7, floor 1).
- `MediaStorage` gained `putStream`. Additive; both implementations and four
  test doubles updated.

## Security 🔒

- The download link is **hashed at rest** (a leaked row cannot fetch the file)
  AND **bound to the requester** (a forwarded link does not work for anybody
  else). Either alone is insufficient; that pair is the difference between a
  signed link and a long one.
- Every download refusal is byte-identical **except expiry**, which is
  deliberate: a purged file is a different fact from a link that was never
  valid, and the operator needs the true one.
- No object is written until the file is complete, so a failed or cancelled
  export leaves nothing for a token check to serve.
- Four audit points, plus a SEPARATE entry for a personal-column disclosure
  carrying its stated reason. The audit records ids and counts, never values —
  asserted by exporting recognisable addresses and grepping the whole trail.
- Credential- and secret-bearing models have no exporter (D42.4), refused at
  registration rather than filtered by column.

### Three silent bugs found during the work

1. **Purging cleared `tokenHash`**, which made "expired" indistinguishable from
   "never existed" — the operator told their link is invalid when their file had
   expired. A support ticket that never gets diagnosed.
2. **A customer's lifetime total crossed organisations.** `User` is
   instance-scoped and `Order` is not, so the figure included spend with
   organisations the operator cannot see: one number, larger than it should be,
   with nothing to say so. The general shape is an instance-scoped parent with
   an organisation-scoped child, and it is dangerous because the parent looks
   safe.
3. **`scopedQuery` adds an `organizationId` predicate unconditionally**, naming
   a column `users` does not have.
4. **`discard()` destroyed the writer's stream with writes still queued**,
   throwing `ERR_STREAM_DESTROYED` from the filesystem callback —
   asynchronously, outside any try/catch, as an UNHANDLED exception. In the
   worker that would have crashed the process on **every cancelled export**.
   No assertion could see it: the whole-suite run reported 5,285 tests passing
   AND exit code 1, and the exit code was the only symptom. The regression test
   provokes it deliberately and yields to the event loop, because an unhandled
   exception is the only thing that can fail on it.

### The fail-closed default was RIGHT, three times

`personal-data.ts` gained an optional `personalColumns`, read only by the export
engine. Where a model's erase disposition enumerates nothing (`delete`,
`retain`), the default treats EVERY column as a person's — which over-gated the
newsletter consent columns and then the entire order export. Each time the
result was visibly wrong and immediately noticed. The permissive default would
have shipped a consent column, or a customer address, to somebody without the
capability and nobody would have found out.

## Reviewer guide

**Start here:** `src/services/export/types.ts` (what a definition declares, and
what it deliberately cannot), then `gate.ts` (the three questions, in order),
then `build-file.ts` (the three things that together make memory flat).

Worth a second look: the `personalColumns` additions to `personal-data.ts` — the
reasons matter more than the lists, because a rule without its reason gets
"corrected" by somebody widening it back.

## ⚠️ For the coordinator at merge

**Pinned counts changed** in `test/unit/system-roles.test.ts`: `developer`
**27 → 28**, `super_admin` **25 → 26**, both from the single new capability
`personal_data:export`. Reconcile by execution, not arithmetic.

**Bundle map** — added **T30.110** (6 endpoints, `admin-exports`). Reservations
recorded in `test/unit/endpoint-bundles.test.ts`, to prune at merge:

- `RESERVED_BY_ANOTHER_LANE`: **111–114** (M42's own tail; the import half may
  claim them, which is why they are RESERVED and not SKIPPED) and **120–124**
  (M48, still in flight).
- `SKIPPED_BY_BLOCK_ALLOCATION`: 103–104 (M47's unused tail), 105–109 (never
  allocated), 117–119 (M44's unused tail, written by M44).

**The rebase pruned three reservations, as that map is designed to force.**
T30.110 now exists, so its own entry went; T30.115 and T30.116 landed with M44,
so the entries this branch had written for them were lies and the contiguity
assertion failed on exactly that until they were deleted. The map's
self-cleaning property was load-bearing here rather than decorative.

**Rebased onto `b9811632`** (main with all of M44). Seven files conflicted:

| File                                            | How it was resolved                                                                                                                    |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `prisma/schema.prisma`                          | Both blocks kept; only `transferJobs` was genuinely new on `User` — my side re-stated M40 relations that main already had.             |
| `queue-names.ts`, `worker.ts`                   | Pure both-append, five hunks; both sides kept.                                                                                         |
| `bundle-map.ts`                                 | Both blocks kept, mine placed first so ids stay ascending.                                                                             |
| `endpoint-bundles.test.ts`                      | **Main's side taken wholesale**, then two edits: delete the now-false `110` reservation, and correct one pre-existing comment (below). |
| `INVENTORY.md`, `endpoints.graph.*`, `M30-*.md` | Never hand-merged — main's side taken, then regenerated.                                                                               |

The schema resolution is **verified rather than eyeballed**: every migration was
applied from zero onto a throwaway database in name order, and
`prisma migrate diff` against the merged `schema.prisma` reports _no difference_.
That is the check that proves a 300-line hand-resolved conflict dropped nothing.
My two migrations sort ahead of main's `reconcile_schema_drift` and M44's five,
and reference only tables that predate the branch, so the interleaving is safe.

**Two comment corrections a reviewer will see in the diff:**

- `capabilities.ts` and `legacy-aliases.ts` described `personal_data:export` as
  expanding to **three** `<entity>.personal` sub-resources including
  `orders.personal.export`. It expands to two. The code was always right — these
  comments predated the amendment of D42.4 and would have sent a reader looking
  for a permission that does not exist.
- `endpoint-bundles.test.ts` on main says M47 "needed four ids of 100–104", while
  only T30.100–102 exist and it lists both 103 and 104 as unused — the comment
  contradicted its own two entries. Corrected to three. **Pre-existing on main and
  not mine**; flagged rather than smuggled.

**Other shared files:** `scoped-tables.ts`, `personal-data.ts` (+ the new
field), `retention/policy.ts`, `authz/catalog.ts`, `capabilities.ts`,
`legacy-aliases.ts`, `media-storage.ts`, the i18n `transfer` domain file,
`queue-names.ts` / `queues.ts` / `worker.ts` / `constants.ts`, and 34 list
contracts under `src/models/**`.

**Testing note:** `asAdmin(app, [...])` returns the least-privileged SYSTEM role
granting the ask — which for `users:manage` is `super_admin`, which now also
holds `personal_data:export`. Tests of a separable capability build a bespoke
role, or they pass without the capability being why.

**One gap recorded rather than closed:** `retentionReport()` cannot see the
export-file sweep, because M37's registry models "delete rows older than N" and
this deletes OBJECTS while keeping rows. Widening it needs a different verb and
a guard that currently refuses a retained target by design — a second mechanism
wearing the first one's name. Named in `retention.ts`; the second artifact-purge
is the moment to generalise.

## Refs

Closes #352, #353, #354, #355, #356, #357, #358, #359, #366, #367, #368, #559.
Related: #571 (schema drift, fixed on main; #660 filed as a duplicate).

## Checklist

- [x] All ACs met, or reported with the reason — see Behaviour for the two
      documented deviations on T42.1g AC1
- [x] Green gate: typecheck · lint · format · full suite · generated artefacts
- [x] Docs + OpenAPI updated; bundle map and endpoint inventory regenerated
- [x] No AI trace
- [ ] T42.0a remains formally open (owner gate on legal validity)
