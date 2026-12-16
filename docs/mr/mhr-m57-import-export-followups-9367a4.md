# M57 — Import / Export Follow-ups

**Branch:** `mhr/m57-import-export-followups-9367a4` · **Round 6, lane E** · base `1efe2326`.

Nine issues on M42's transfer engine, all twelve tasks done.

Closes #372
Closes #373
Closes #374
Closes #375
Closes #376
Closes #377
Closes #496
Closes #370
Closes #673

## Status

**All twelve tasks done.** T57.10 shipped whole — destinations _and_ the cadence half; the
breakdown's "if it overruns, ship the destinations and defer the schedules" fallback was not needed.

Breakdown approved by the coordinator on 2026-09-02 (owner away until morning; the coordinator said
explicitly not to wait).

### Final gate, every command unpiped with its own exit code

Ten commands, not the six the lane contract documented — `gen:collection:check` and `spec:diff` were
missing from it, and CI is where that was discovered. Both are now in the contract.

```
HEAD c94168da   (1129c5cd + M57 — all four lanes absorbed)
typecheck 0 · lint 0 · format:check 0 · build 0
gen:inventory:check 0 · gen:bundles:check 0 · gen:collection:check 0 · gen:index:check 0
spec:diff --allow-breaking 0        (exits 1 without the flag — the label is load-bearing)
TEST_WORKERS=5 npx vitest run  →  EXIT=0
```

Zero `Unhandled` in the log, checked rather than assumed — a green summary line with a non-zero exit
is the failure mode this gate's own warning is about, and the only symptom is the number.

Branch is already on top of `origin/main` (`1efe2326`); `HEAD..origin/main` is empty, so no rebase
was needed. **M53 MR 2's `resetDatabase()` change has not landed yet** — when it does, this branch
needs a rebase and a full re-run of the gate before merge.

### Coordinator decisions

- **#673 overturn accepted**, with the conditions confirmed rather than renegotiated: the resolved
  figure sits **beside** the stored before/after, in N **labelled** bounded contexts, never one
  number. The coordinator verified the three claims independently (`resolvePrice` is pure;
  `preview.ts:170`/`:183` make the rollback unconditional).
- **Presets are PRIVATE only.** Adding a visibility field later is additive; removing sharing is not.
- **D57.5 stands.** The redirect importer refuses to retarget a `MANUAL` redirect. The owner will be
  asked separately whether bulk retarget is intended use; if so it lands as IDEA-57.1's notice
  category behind an opt-in, never as a softened default.
- **Merge order:** M53 MR 2 first, then the four lanes in finish order. **M53 MR 2 changes
  `resetDatabase()` again** (`DELETE` over a probed dirty set, stricter, ~224ms → ~7ms) — rebase onto
  it and re-run the whole gate.

## Lane setup (done)

- `.env` provisioned in place: `qc_r6e` / `qc_r6e_test` on 5435, Redis `qc-r6e-redis` on **6398**,
  `TEST_WORKERS=5`. `scripts/worktree/new.sh` deliberately not run (harness worktree).
- `test/harness/worker-isolation.test.ts` — **4 passed**, log names `qc_r6e_test`.
- Rebased onto `origin/main` `1efe2326`; `prisma generate` + `migrate deploy` re-run after.
- Allocations: bundles `T30.155`–`T30.159`, migrations `20260903500000`–`20260903509999`.

## Commits

Hashes are read back from `git log` rather than written when the commit is made — the first entry
here said `66a1d2b6` for three commits, because an `--amend` moved the hash after the file had
recorded it.

| commit     | what                                                                                               |
| ---------- | -------------------------------------------------------------------------------------------------- |
| `b5ccd181` | `docs(M57): the import/export follow-up task breakdown`                                            |
| `f16c01b3` | `docs(M57): fold in the two settled questions and the second catalog.ts lane`                      |
| `24764619` | **T57.1** — `feat(import): the customer importer (#372)`                                           |
| `deb208bb` | `test(import): the consent case must exercise a row the importer actually writes`                  |
| `d750af31` | `test(import): assert the damage before the tally in the out-of-scope case`                        |
| `c17bee9a` | `docs(M57): a twelfth task, three decisions, and what the sabotages taught`                        |
| `e4735afc` | **T57.2** — `feat(import): a downloadable template, generated from the importer definition (#373)` |
| `33219b54` | `docs(M57): what T57.2's sabotage showed about its own two cases`                                  |
| `1b92e8a4` | **T57.3** — `feat(export): the content-entry exporter (#372)`                                      |
| `cb84a999` | `docs(M57): T57.3, and the registry that was right about a narrowing it could not see`             |
| `7ad345d4` | **T57.4a** — `feat(import): columns an importer only has once its parameters are known (#372)`     |
| `bd0877ba` | `test(import): assert the stored bag before the tally in the profile-type case`                    |
| `fb11783e` | `test(import): the parameters must survive the job, not just the request`                          |
| `6c254c7d` | `test(import): a parameter that resolves to nothing must open no job`                              |
| `480d271f` | `docs(M57): what T57.4a's five sabotages showed, and the two that passed`                          |
| `35da897e` | `fix(i18n): the params message carried a JSON example the interpolator read as a placeholder`      |
| `7b7036da` | `style(test): escape the BOM the eslint irregular-whitespace rule reads as a stray`                |
| `c930cb8a` | `docs(M57): T57.4a's gate, and why the first suite run was thrown away`                            |
| `a3b62905` | **T57.4** — `feat(import): the content-entry importer (#372)`                                      |
| `79e2fe77` | `test(import): the preview case a foreign key cannot catch for us`                                 |
| `edf42f57` | `docs(M57): the sabotage a foreign key caught, and the case that proved the snapshot`              |
| `4f5173be` | `test(import): prove the entry importer's history claim, and fix the fixture that hid it`          |
| `f17fdfdd` | **T57.5** — `feat(transfer): redirect import and export (#496)`                                    |
| `e93dfec7` | `test(import): the loop case the apply path could not prove`                                       |
| `c51b6255` | `docs(M57): T57.5, and the second time the guard was not what caught it`                           |
| `62bf07bf` | `docs(M57): trim the settled sections so the report still comes back whole`                        |
| `045e94ec` | **T57.6** — `feat(transfer): JSON and JSONL export, JSONL import (#377)`                           |
| `65660ca0` | `docs(M57): the three commits the table was missing, hashes read back from git log`                |
| `bd257597` | **T57.7** — `feat(export): saved column sets, which confer nothing (#376)`                         |
| `7632c7ab` | `docs(M57): T57.7's hash, read back from git log`                                                  |
| `a97f3ac7` | **T57.8** — `feat(export): a shared saved view exports under the requester's scope (#375)`         |
| `bfa94cfa` | `docs(M57): T57.8's hash, read back from git log`                                                  |
| `fb37f2c9` | `test(export): assert each format enum at its own path, not by searching the spec`                 |
| `a3624686` | `fix(export): the column-order assertion T57.7 inverted was left standing`                         |
| `f96c5ee7` | **T57.9** — `feat(import): the preview resolves what a buyer is charged (#673)`                    |

## Decisions taken (D57.x) — full text in the breakdown

D57.1 #673's resolved figure **does** belong in the preview (coordinator's reading overturned; reuses
the existing pure `resolvePrice`, no second engine) · D57.2 the customer importer never writes
newsletter consent · D57.3 an entry import may not invent vocabulary · D57.4 entry export requires a
`typeKey` filter · D57.5 the redirect importer refuses to retarget a `MANUAL` redirect · D57.6 JSONL
in and out, JSON-array out only · D57.7 a column preset is not a permission · D57.8 a saved-view
export runs under the requester's scope · D57.9 one S3 driver behind an interface, no new dependency ·
D57.10 a schedule's authority is re-checked at every run.

## Rules / gates this lane will add (announce on landing)

- **T57.6 fires the OpenAPI breaking-change gate** — `format`/`formats` are **response** enums
  (`src/models/export/export.schemas.ts:66`, `:91`). Needs the `breaking-change` label **and** a
  `docs/api-versioning.md` entry.
- **T57.5 adds `export` to the `links` resource** in `src/services/authz/catalog.ts` — shared file,
  and **M68 is in it too** (`orders.refund_resolve`). Textual merge, so the risk is a **lost line**.
  Append; reflow nothing.
- **T57.7/T57.8 touch `src/services/export/gate.ts`** — M56 also owns "the export gate".

## Pinned counts

| file                                                     | count                    | old | new                                                                        |
| -------------------------------------------------------- | ------------------------ | --- | -------------------------------------------------------------------------- |
| `test/endpoint/_meta/rate-limit-policy.test.ts:132`      | `METERED_ENDPOINTS` size | 19  | **unmoved** — the preset routes read and write one small private row       |
| `scripts/endpoint-inventory/bundle-map.ts`               | bundles                  | 102 | **103** — `T30.155`                                                        |
| `docs/endpoints/*`                                       | endpoints                | 641 | **657** — five preset routes, five destination routes, six schedule routes |
| `scripts/endpoint-inventory/bundle-map.ts`               | bundles                  | 102 | **105** — `T30.155`, `T30.156`, `T30.157`                                  |
| `src/services/notifications/events/registry.test.ts:141` | notification events      | 103 | **105** — `export_schedule.disabled`, `export_schedule.failing`            |

## T57.1 — the customer importer (#372) · DONE

`people.customers`, matched on email, five writable columns. D57.2: it never writes newsletter
consent — consent is the subscriber's act, and a spreadsheet is not one.

## T57.2 — import templates (#373) · DONE

`GET /admin/imports/{key}/template`. The header is the importer's own labels in file order; the
example row is one cell per **declared type**, nothing per key — written by `createSpreadsheetWriter`,
the same writer every export uses, because a template assembled by string concatenation would be a
second opinion about quoting and encoding in the one file an operator is guaranteed to open in a
spreadsheet. **AC6 is the case that makes it worth having:** a template for an importer registered
only inside the test is served correctly with no code written for it. **404, never 403**, for an
importer the caller may not run — asserted as a _comparison_ against an unknown key.

**The bundle question, checked rather than assumed.** `T30.111` claims `areas: ["admin-imports"]`
with no `include` and its own comment says why — one bundle for the whole import route file. So the
template endpoint belongs to it, and an `extraAcs` entry was appended rather than an id taken.

**`history-writes.test.ts` fired one task late**, after T57.1's own gate had passed: it scans
`git ls-files src`, so a new file is invisible until committed. The exemption's claim is
**asserted** rather than argued — and the assertion earned its place immediately, because the first
version queried `targetType: "User"` and found nothing, which looks exactly like the engine failing.
The enum value is `"user"`.

## T57.3 — the content-entry exporter (#372) · DONE

`content.entries`. Static columns lead; the type's own declared fields are appended as dynamic ones.

**A `typeKey` filter is required (D57.4)** — an entry's columns are its type's, so the union of every
type would be a header that changes when an unrelated type gains a field. **The refusal landed
earlier than planned and better:** the engine resolves the dynamic column set while _creating_ the
job, so a request with no type is a **400 with no job row** rather than a job that goes FAILED half
a minute later.

**D57.14 — five field types are ABSENT, not flattened.** `GROUP`, `GALLERY`, `ALBUM`, `IMAGE`,
`VIDEO`. A JSON cell that round-trips byte-for-byte and cannot be edited is a column pretending to
be one, and an asset id means nothing in another instance — which is the case this export exists
for. `TAXONOMY`, `REFERENCE` and `MULTISELECT` **are** carried, as slugs and joined values. The rule
is published in the exporter's `description`, which `GET /admin/exports/` serves; the per-run list
of what _this_ file dropped is IDEA-57.1 and deliberately not in this milestone.

**The one exporter that can honour an `:own` grant** — `Entry.authorId` genuinely names the operator
who wrote the piece.

**The organisation-scope registry caught it, and was right to.** `relationsFor` took a pre-built
`scopeWhere` parameter. It _was_ narrowed, but two hops from its builder — M53's Rule B. Fixed by
passing `ExportScope` and spreading `scope.where` **at the read site**, not by an exemption.

**Sabotages:** dropping `...scopeWhere` → `expected [ 'ours', 'theirs' ] to deeply equal [ 'ours' ]`;
removing `GALLERY` from the refusal list → `Photos must be absent`.

**Assertions that assert something.** The organisation case asserts **row identity**, not a count: a
dropped predicate and a pagination bug both change the count and only identity separates them. The
refusals assert against the **message catalogue** rather than a copied sentence, and the two
refusals are asserted to be **different** from each other.

## T57.4a — dynamic import columns (engine) · DONE

An importer derived its columns from `exporter.columns` — the **static** list — while an exporter
whose columns depend on data declares `dynamicColumns` separately, read only by `export/gate.ts`.
Three exporters carried columns their importers could not see.

**The symptom was not an error.** `parse-file.ts` files an unrecognised header under `extraColumns`
and carries on, so exporting customers and importing the same bytes straight back reported **success
and silently dropped every profile answer**. That round trip is the first test in
`import-dynamic-columns.test.ts`.

`resolveImportColumns` returns another `ResolvedImporter`, so no consumer learns a column can be
late; an importer whose exporter declares none is returned **by identity**, asserted with `toBe`.
`importColumnsFrom` and `applyFilterSchema` were each extracted so one function runs at boot and per
request — an importer's parameters are validated by the **exporter's own** filter schema.

**D57.15 — the parameter channel.** `columnParams` is a subset of the exporter's filter keys, checked
at boot. One JSON envelope (`params`) on both routes, because the valid keys are per importer.
🔒 **Undeclared keys are refused, never trimmed** — these reach a definition's database code on the
one endpoint that writes production data from an uploaded file. Resolved params are **recorded on the
job**, so preview and apply share one column set.

**The customers retrofit found a bigger hole than the one it was fixing.** Writing `profile:` cells
straight into `User.metadata` would have made this the **third** write path into that bag and the
only one obeying none of the profile surface's rules. It now calls **`validateProfileValues`** and
stores the **coerced** bag it returns — _validating with one rule and writing another value is the
failure that looks most like success._ And the export side would have confirmed it: `profileCell`
stringifies whatever it finds, so `"next tuesday"` in a date field comes back through the next export
looking ordinary. **The round-trip test — the obvious check anyone would write — passes on it.**

**#690 filed:** no capability grants customers read-only; `users.list` / `users.export` /
`users.edit` are reachable only through `users:manage`, so the separation the importer's write
permission makes in `catalog.ts` is not expressible in any role that exists. Two tests that pretended
otherwise were fixed — and they were found because **`npm run typecheck` was failing on the committed
tree while my gate runs reported zero**: it is a four-link `&&` chain and all four errors were in
link four.

**Five sabotages; two passed, and both were gaps rather than luck.** Nothing drove the full HTTP path
(upload → preview → apply), so `TransferJob.filters` carrying the resolved parameters between the two
was unguarded; and the only "no job row" case exercised a _missing_ parameter, never one that is
well-typed and **resolves to nothing**. Both tests were written, watched fail, committed separately
(`fb11783e`, `6c254c7d`).

**Gate at `7b7036da`:** `TYPECHECK=0 LINT=0 FORMAT=0 BUILD=0 INVENTORY=0 BUNDLES=0`, suite **649
files / 6397 passed / 1 skipped / `EXIT=0`**. The first attempt was thrown away: I started a second
`vitest` against the **same database** mid-run and it truncated tables underneath. **The database
belongs to the run, not just to the worktree.**

## T57.4 — the content-entry importer (#372) · DONE

The milestone's spine. `content.entries`, matched on `(typeKey, locale, slug)`, the type's own fields
writable, the identity tuple plus `urlEncode` and `parentSlug` read-only.

**D57.16 — `parentSlug` is read-only.** Moving an entry has cycle rules of its own, and **a
spreadsheet could form a cycle across two rows that are each individually fine** — row-at-a-time
validation is the wrong shape to see that. `urlEncode` is read-only because it is unique within a
`(type, locale)`, so a file that could set it could collide two entries' public URLs.

### The blocker, and the shape the constraint allowed (coordinator: option 3)

**Every entry write path goes through the global `prisma` client**, and the preview applies rows
inside a transaction that is **unconditionally rolled back** — so calling any of them would create
entries and leave real join rows behind. `replaceEdgesForEntry` made it unavoidable: it opened its
own `prisma.$transaction([...])`, a second connection.

Rebuilding the reconciliation inside the importer was refused (a second answer to "which terms does
this entry have"); making the whole entry write path transaction-aware is the correct general fix and
far too wide for one lane. **Option 3 — share the rule, vary the connection — was approved.**
`collectDesiredTermIds` and a new `referenceEdgesFrom` are exported; `replaceEdgesForEntry` takes an
optional client. It could not simply substitute one: **`$transaction` does not exist on an
interactive transaction client** (`authz/guards.ts:117` lists the six omitted methods), so the array
form collapses into sequential awaits when a client is supplied — the caller's transaction already
provides the atomicity it was buying.

`contentValidationContext` was extracted while passing: two identical copies, and this importer would
have been the third place deciding what an asset id may resolve to.

### The test worth reading, and the sabotage that proved the instrument

**A preview that changes nothing, asserted with `count(*)` AND `sum(xmin)` per table.** A count
cannot distinguish a row written and rolled back from one never written, and is blind to an UPDATE.
The preview is asserted to have **decided** something first (`create: 1, update: 1`), or "nothing
changed" would be true of a run that did nothing.

Two sabotages went red — **and a FOREIGN KEY caught both, not my guard.** The three-table case has a
create row, so a leaked write points at an entry the other connection cannot see and the database
refuses it before the snapshot is consulted; the snapshot could have been asserting nothing. So a
second case was written — **a preview with only an UPDATE row**, where no foreign key has an
opinion — and under the same break it fails on `terms: "0:0"` becoming `"1:28572756"`, a single
leaked assignment seen by nothing but the snapshot (`79e2fe77`). A third sabotage **stayed green**
because an `updateMany` against an entry with no term rows matched nothing: "the code did not leak"
and "the sabotage did not write" were indistinguishable. Rewritten until it wrote.

**`organization-scope-reads.test.ts` caught this file too** — two `Entry` reads by an id `findEntry`
had already proved in scope, two hops from the builder. M53's Rule B, second instance in this
milestone; fixed at the read site, not by an exemption.

## T57.5 — redirect import and export (#496) · DONE

`seo.redirects`, both directions. A site migration arrives as thousands of redirects and the engine
already handles that shape.

**The whole open-redirect corpus is driven through the IMPORTER — all 37 cases, not a sample.**
`OPEN_REDIRECT_EVASIONS` is the same fixture `redirect.service.ts` and the short-link surface are
held to, and `validateRedirectTarget` is CALLED rather than restated: a validator the import path
does not call does nothing, and a second copy of an open-redirect rule is an open redirect with a
delay. The validator's own message key travels, so an operator is told which rule they broke. The
corpus cuts both ways here — `VALID_INTERNAL_TARGETS` is driven through too, because a validator
that refused everything would pass all 37 refusals and be useless.

**The loop check runs inside the ENGINE's transaction, per row.** A file saying `/a → /b`, `/b →
/c`, `/c → /a` closes a ring no single row creates, and the row that CLOSES it is the one refused —
`/a` and `/b` are stored. A pre-pass over the file could only say "this file contains a cycle" and
refuse all three, and it could not see a cycle formed jointly by one file row and one redirect that
already exists, which is asserted separately. `assertNoRedirectLoop` is the same walk
`createRedirect` runs, exported and handed the engine's client — **D57.17's shape, second
application in this milestone.**

**Two columns are `computed` so the importer cannot write them, enforced at module load.**
`targetKind` is derived by the validator — a file that could declare an external target "internal"
would walk straight past the allow-list, and the test supplies `external` for an internal path and
asserts the derived value won. `hitCount` is the resolver's running total; an import that reset it
would erase the evidence an operator uses to decide which redirects still matter. `provenance` is
read-only by decision rather than derivation: a file that could set it could relabel a MANUAL
redirect AUTOMATIC and overwrite it on the next upload — D57.5's refusal with one extra step.

**D57.5, and the asymmetry is the decision.** A row matching a MANUAL redirect with a DIFFERENT
target is an error naming **the existing target** — what the operator would have overwritten, not
what they supplied. An AUTOMATIC one updates. Refusing both would make the importer useless for the
case it exists for; accepting both would let a spreadsheet overwrite an operator's judgement with no
trace. AC7 pins that the refusal cannot break the round trip: an unmodified MANUAL row still skips.

`enabled: false` is asserted **through the public path** — `resolveRedirect` returns null — rather
than over the column, because the column being false is only interesting if the resolver honours it.

### The registry that only sees committed files

`history-writes.test.ts` scans **`git ls-files src`**, so a new source file is invisible to it until
it is committed. The gate run that reported `test/endpoint/_meta/` 130/130 after T57.4 had silently
skipped the one file it was added for; the registry fired the moment `entries.import.ts` was in the
index. **A fail-closed check that cannot see uncommitted work is one a lane will pass on exactly the
file it just wrote** — worth knowing before trusting a green run on a task that added a file.

The exemption it wanted was asserted rather than declared, and the assertion earned its place twice.
The first version changed only `Entry.data`, which is **deliberately untracked** (`EntryVersion`
already snapshots the whole entry) — so it recorded nothing and looked exactly like the engine
failing. The second mis-aligned its own CSV on a comma in a title, putting `PUBLISHED` into the
`publishedAt` column. **A fixture that corrupts its own input produces failures about the code under
test**; the builder now quotes.

### T57.5's sabotages — the second time the guard was not what caught it

| break                                                    | result                                                                           |
| -------------------------------------------------------- | -------------------------------------------------------------------------------- |
| the loop walk uses the global client, not the engine's   | **stayed green 58/58** — see below; now `create: 3, error: 0`                    |
| D57.5's manual-overwrite refusal disabled                | `expected '/campaigns/autumn' to be '/campaigns/spring'`                         |
| `targetKind` believes the file                           | `expected 'external' to be 'internal'`                                           |
| a naive starts-with-a-slash check ahead of the validator | **9 of the 37 corpus cases fail** — the protocol-relative and backslash families |

**The transaction client made no difference to the apply path, and the prediction was wrong for a
reason worth keeping.** In `best_effort` **each row commits before the next**, so a loop walk on the
global client sees `/a → /b` and `/b → /c` anyway and refuses the closing row — for the wrong
reason, with the right outcome. The client only matters where nothing commits: the **preview**,
which runs all three rows inside one transaction that is always rolled back.

So the case was written: preview the three-row file, expect `create: 2, error: 1`. Under the same
break it reports `create: 3, error: 0` — **a preview that promises three clean rows for a file whose
apply refuses one**, which is the worst thing a preview can do. Committed separately (`e93dfec7`).

That is the same shape as T57.4's foreign key, from the other direction: there the guard was
bypassed by something stricter, here by something that happened to agree. **Both times a green
sabotage and a red sabotage were equally uninformative about the thing being tested.**

## T57.6 — JSON and JSONL formats (#377) · DONE

`jsonl` and `json` out, `jsonl` in (D57.6). Four formats now: `EXPORT_FORMATS` is the single list and
everything else derives from it — `assertExportFormat` checks membership rather than restating the
set, and the catalogue's `formats` field is the array itself.

**Why the format is a correctness feature and not a convenience.** A spreadsheet has one cell type
and a reader guesses: `007` becomes `7`, a 15-digit id becomes `1.00E+15`, `1-2` becomes a date. JSON
carries the type the exporter DECLARED — `text` stays a string, `money` stays an integer of minor
units beside its currency column, `date` stays an ISO-8601 string, blank stays `null`.

**The one interface change, and why it was not avoidable.** A CSV row is positional; a JSON object is
keyed AND typed per column. So `createSpreadsheetWriter` now takes the column list, read by the two
JSON writers alone. The alternative — a second `row()` overload, or a format branch in the export
service — would put the branch back in the service `index.ts` exists to keep free of it.

**`JsonWriter` streams.** `[`, then rows, then `]`, never a buffered `JSON.stringify(rows)` — which
is the Quark precedent's cached `collection()` in a new costume, and would pass every correctness
assertion in this milestone while putting the memory ceiling back one layer down.

### Three things the wiring found that the format itself did not

- **`template.ts` was opening a writer with no columns.** The route enum gained `jsonl`, so a JSONL
  template would have been a single line reading `{}` — a file that downloads, parses and teaches
  nothing. Fixed by passing `importer.columns`. `failure-report.ts` needs no columns and cannot
  receive a JSON format: its signature is `"csv" | "xlsx"`. The doc comment on
  `createSpreadsheetWriter` claimed all three passed columns; it now says what is true.
- **Two message keys did not exist.** `transfer.import.file.too_many_rows` and `…cell_too_large` were
  invented by the new reader. They are the CSV reader's LIMITS, so they are now the CSV reader's
  KEYS — one condition, one sentence, one translation to keep true. `message-catalog.test.ts` does
  not scan `new JsonlReadError(...)`, so this was found by reading the catalogue rather than by a
  gate; worth knowing that the catalogue check covers `resolveMessage` call sites and not every
  class that carries a key.
- **`transfer.import.file.unsupported_format` still said "not a CSV or an XLSX spreadsheet"** while
  the gate had begun accepting `.jsonl`. Corrected in both catalogues.

### The row numbering, which was wrong in a way no test would have caught

A CSV's header is line 1 and its first record is line 2. A JSONL file has **no header line**, so its
first record IS line 1. The reader emits a synthetic header so `mapHeader`, the duplicate refusal,
`extraColumns` and `missingOptional` all run unchanged — and the first version numbered that
synthetic row 1 and shifted every reported line by one. `parse-file.ts` takes the header
positionally (`grid[0]`) and never reads its number, so the synthetic row is numbered **0** and every
body row keeps the file's own line. There was nothing to trade against; the off-by-one was free to
fix and would have sent an operator to the wrong line in their editor for as long as it lived.

### Sabotages

| #   | break                                                        | what failed                                                                           | what it proved                                                                                                             |
| --- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 1   | `jsonValue`'s `text` branch coerces with `Number()`          | 5 cases, `expected 7 to be '007'`                                                     | the DoD's named sabotage; the round-trip case failed THROUGH the reader, not only at the writer                            |
| 2   | `JsonWriter` accumulates rows and joins them in `closing()`  | `retained heap grew 4.41x for 40x the rows (14.2 MB -> 62.7 MB)`                      | AC10's assertion is live, and it is the ONLY thing that would catch a buffered array — every correctness case still passed |
| 3   | `jsonlCell` coerces numeric strings on the way IN            | `expected { kind: 'number', value: 7 } to deeply equal { kind: 'text', text: '007' }` | the reader half is guarded separately from the writer half                                                                 |
| 4   | `readJsonl` takes the first line's keys instead of the union | `expected [ 'a' ] to deeply equal [ 'a', 'b' ]`                                       | a file whose first row omits an optional column does not lose it for every later row                                       |

**Sabotage 2 is the one worth reading.** `peakRowsHeld` did NOT move under it — that number is
measured by `build-file.ts`, not by the writer — and every value assertion still passed. Only the
retained-heap ratio moved. A buffered JSON array is invisible to correctness testing by
construction, which is why the measurement exists.

**⚠️ `git checkout --` cannot restore a NEW file.** `json-writer.ts` and `jsonl-reader.ts` are
untracked, so the standard restore is a no-op that exits 1 and leaves the sabotage in place. Each
was reversed by replacing the exact string back and re-running to green. The safer order for a new
file is: **commit it first, then sabotage, then `git checkout --`.** Worth adding to the rule, which
currently only warns against restoring from `/tmp`.

### 🔴 The breaking change

Two **response** enums gained values: `formats` on `GET /admin/exports/` and `job.format` on
`POST /admin/exports/`, `GET /admin/exports/jobs`, `GET /admin/exports/jobs/{id}`. The request enum
on `POST /admin/exports/` gained the same values and is additive.

**A merge that drops the response half would be invisible, so it is guarded.** The coordinator's
`git merge-tree` sweep found that `export.schemas.ts` conflicts with M56 (which adds the
export-quota schema in the same file, a different region — resolution is take both). If my
four-value RESPONSE enum were lost in that resolution the change would silently become
non-breaking **while the MR kept its `breaking-change` label** — wrong in the direction that looks
safe. Two things now stop that:

- `docs/api-versioning.md` lists all three enums' values in a table, so the fact lives outside the
  file at risk.
- The contract test asserts each enum **at its own path in the generated document**, per surface.
  It did not always: the first version searched the whole spec for `"csv","xlsx","jsonl","json"`,
  which **also appears in the additive REQUEST enum** — so dropping the response half alone left it
  green. Verified by doing exactly that: `expected [ 'csv', 'xlsx' ] to deeply equal
[ 'csv', 'xlsx', 'jsonl', 'json' ]`, naming the surface. The same shape as the round's other
  near-misses — an assertion that is true for a reason other than the one it is written for.

**The MR must carry the `breaking-change` label.** `docs/api-versioning.md` has a new
**"Breaks that were taken, with the label"** section recording the surfaces, why it could not be made
additive (a second field beside `format` would leave two sources for one fact, and a client reading
the old one would be told `CSV` about a JSONL file), and what a caller has to do. The entry was
written against the generated schema, not copied from the breakdown.

### Coverage

`src/lib/spreadsheet/json.test.ts` (37) — the writers and the reader on one value each.
`test/integration/transfer-json-formats.test.ts` (16) — the round trip through the real engine, the
upload gate, the contract, and that a client which asked for nothing is unaffected.
`test/performance/export-memory-budget.test.ts` — four new measurements; both new writers hold
exactly the batch size (500) at 5,000 and at 200,000 rows, ratios 1.01x and 1.00x.

ACs 1–14, 16 and 17 are covered. **AC15 is met at the contract rather than in the body**: a
`format=json` template request is a 400 from the querystring schema naming the `format` field, and
the REASON is in the operation's own description rather than in the error message — Fastify validates
before the handler, so a keyed message would require advertising `json` as valid in order to refuse
it. Asserted as a 400 carrying `details.fields.format`.

`import-template.test.ts`'s "refuses a format this build does not write" case asserted 400 for
`format=jsonl` and said in its own comment that widening the enum should change it rather than let it
silently start serving something. It now asserts 200 and checks the object's keys, and `format=json`
is the 400 beside it.

## T57.7 — column-set presets (#376) · DONE

`ExportColumnPreset` — `ownerId`, `exporterKey`, `name`, `columnKeys Json`,
`@@unique([ownerId, exporterKey, name])` — plus five CRUD routes and `presetId` on
`POST /admin/exports/`.

**D57.7 in one line of code, and it is the whole task.** `resolvePresetColumns` runs **before**
`resolveExportColumns` and returns a plain `string[]` with no memory of where it came from. So a
preset meets the identical gate a hand-typed list meets: the personal-column capability, the reason
requirement, and the refusal of a column the exporter no longer has. Resolving it after the gate
would make a preset a **stored bypass** — saved once by somebody holding
`users.personal.export`, cited forever after they lose it.

**Private, with no SHARED scope — a deliberate departure from `SavedView`.** Sharing a VIEW is
sharing a way to look at rows, and the rows are scoped independently. Sharing a PRESET is sharing a
way to extract, and its whole content is a list of columns whose interesting members are the
personal ones. Adding the scope later is additive; removing it would not be.

**Every read is keyed by owner in the `where`, not after it** — the repository has no `findById`,
and that absence is the design. So AC4's **404 rather than 403** falls out instead of being a rule
somebody has to remember, and `updateMany`/`deleteMany` are used over `update`/`delete` because a
unique `where` cannot carry the owner.

### AC1 changed existing behaviour, deliberately

`resolveExportColumns` honoured the CALLER's column order. AC1 says the file carries the exporter's
order, "one file order, always" — so the change is in the gate and applies to a hand-typed
`columns` list too, not only to presets. Two exports of the same three columns, one cited and one
typed, must not produce different headers. `types.ts` already called `definition.columns` "file
order"; this makes that true for a partial selection. **Not a contract break** — no schema describes
file column order, so the OpenAPI gate is silent — but it is observable in the CSV header and is
called out here rather than left to be discovered.

### Two judgement calls worth a reviewer's eye

**An unknown column key is refused at creation only when the exporter declares no `dynamicColumns`.**
Three exporters grow columns that do not exist until the filters are known, and nothing at save time
can tell a valid one of those from a typo. So the refusal applies where it is knowable — which is
most exporters — and the rest are checked at citation, which is where AC5 puts the check anyway.
Both halves are asserted, including the asymmetry itself, because an asymmetry looks like a hole.

**A personal column may be SAVED by anybody.** Saving is not taking. Refusing the save would also
make a preset's contents depend on who typed it, which is not a property anybody could reason about
later — and the capability is asked at every citation regardless.

### Sabotages

| #   | break                                                        | what failed                                                                                                | what it proved                                                                                                   |
| --- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 5   | resolve the preset AFTER the gate — the DoD's named sabotage | 6 cases; the sharpest is `expected 202 to be 403`                                                          | the bypass is real: the refusal degrades to "state a reason", and an operator who supplies one **gets the file** |
| 6   | `columns = requested.map(...)` — honour the caller's order   | `expected [ 'Orders', 'Status', 'Registered at' ] to deeply equal [ 'Registered at', 'Status', 'Orders' ]` | AC1 is pinned by a preset whose keys are deliberately reversed                                                   |
| 7   | drop `ownerId` from the repository's `where`                 | `expected 200 to be 404`                                                                                   | the 404 comes from the query, not from a check the caller could forget                                           |

**Sabotage 5 was run twice, and the second run is the one that matters.** The first time, the status
comparison caught it — `400` where `403` was expected — which is the guard working but is a claim
about a decision rather than about its effect. So a case was added asserting the **bytes**: no job
row, and the customer's address absent from every stored object. Under the same break that case
reports `expected 202 to be 403`, which is the export being **accepted**. The status shape and the
consequence are separate assertions and only the second says what actually goes wrong.

### Registry work, and one shared-file entry that needed care

`ExportColumnPreset` is in `scoped-tables.ts` (`global_`), `personal-data.ts`
(`holds: "personal"`, `export: "full"`, `erase: "delete"`), `retention/policy.ts` (`retained`),
`export-sections.ts` (`adminWorkspace`) **and its rendering in `export-bundle.ts`** — the direction
its classification requires, with a case asserting the rows appear. `scopingColumns()` does not
yield it (it is global), so the leakage matrix correctly has nothing to prove; both organisation
tests were run and are green.

**`personal-data.ts` refused a `reason` on a positive answer**, and was right to: that field is for
a model that WITHHOLDS something. The prose became a comment.

**`test/unit/endpoint-bundles.test.ts` needed `RESERVED_BY_ANOTHER_LANE` refilled.** Claiming
`T30.155` opens a gap at 140–154, which is M55's, M56's and M68's blocks. Each lane reserves the
others' **whole** blocks rather than the number it predicts they will use — a prediction is a second
thing that can be wrong, and wrong in the direction that breaks somebody else's build. The
coordinator prunes these at merge, which the self-cleaning assertion forces. **My own tail
(156–159) is deliberately not written yet**: a `SKIPPED` entry is permanent, and writing one before
the count is real is how two bundles end up with the same number.

**`list-pagination-contract.test.ts` gained two exemptions**, both with reasons: `exportPresetSchema`
on `transferJobSchema`'s precedent (the array is a property of one record) and
`exportPresetListResponseSchema` on `mandateListResponseSchema`'s (what one person saved for
themselves, with the owner in the query rather than in a filter).

### The inconsistency I did not fix

An export citing somebody else's **saved view** answers **403** (`transfer.saved_view_not_yours`);
citing somebody else's **preset** answers **404**. Both are "you hold an id you should not". The AC
decides this surface and harmonising the other is not this task's to make, so it is written into
`presets.ts` where the next reader meets it, and filed as an idea rather than quietly changed.

## T57.8 — export from a saved view (#375) · DONE

`savedViewId` already existed (M42 T42.1h). What T57.8 changes is **who may cite one** and **which
view may drive which export**.

### D57.8 reverses M42's answer, and the argument was already in M42's own comment

T42.1h refused any view the requester did not own — "sharing a view is sharing a way to LOOK at
rows; it is not sharing a way to extract them". The sentence immediately before it decides the
other way: **scope is applied independently, so a shared view cannot widen what anybody sees.** The
rows come from `resolveExportScope`, which resolves the REQUESTER's list permission and knows
nothing about who saved the view.

So: any view the requester can **see** may drive an export, and the visibility question is answered
by **`visibleToAdmin`, extracted from `listVisibleViewsPage` and called rather than restated**. A
second implementation of "may this person see this view" is how a view that is invisible on the grid
becomes exportable through the API — and the disagreement is found by whoever notices a file they
should not have.

**AC4 falls out rather than being a rule to remember.** The visibility travels into the `where`, so
a PRIVATE view belonging to somebody else is a **404** indistinguishable from an id that never
existed. `export-filters.test.ts`'s "refuses a saved view belonging to another operator" asserted
**403** under M42; it now asserts 404 **as a comparison against a nonexistent id**, with the
supersession written into the case.

`transfer.saved_view_not_yours` is now thrown from nowhere. Kept rather than deleted: it is still
the right message for the `SavedView` MUTATION path, which does answer 403 to a non-owner.

### AC5 needed a new declaration, and its absence is meaningful

`ExporterDefinition.savedViewResource` names the admin grid an exporter is the file version of,
checked at **boot** against `ADMIN_RESOURCES`. Declared on `submissions` → `submissions`,
`customers` → `users`, `entries` → `entries`, both order exporters → `orders`. **Absent on
`catalog.prices` and `seo.redirects`**, which have no grid — so citing any view on them is refused
rather than "made to work" by inventing a screen.

`transfer.saved_view_wrong_resource` now names both sides, which meant the _unreadable query_ case
could no longer share it — a refusal rendering unfilled `{view}` placeholders is worse than none —
so that case got `transfer.saved_view_query_invalid`.

### `requesterRoleIds` is on the INPUT, not on `ExportActor` — the compiler said so

The first attempt put `roleIds` on `ExportActor`. `tsc` then named **six** construction sites: the
runner, the report schedule, the import controller, the report controller. Only one of them can cite
a view — a view is dereferenced at request time, so by the time a job RUNS there is nothing left to
resolve — and the other five would have carried an empty array meaning nothing, which is how a
field comes to be filled in wrongly by whoever adds the seventh. Moved to `RequestExportInput`,
where two call sites set it and each says why.

### 🔴 The sabotage the DoD named PASSED, and finding out why changed the test

The DoD asked for: resolve the scope from the view's owner instead of the requester, watch AC3 fail.
It was written, and **all 10 cases stayed green**.

The reason is a real property of the engine and I did not know it before: **the request-time scope
decides the REFUSAL, and the run-time scope decides the ROWS.** `runExport` resolves the scope again
from whatever actor it is handed. So corrupting the request-time scope changes no file at all — the
sabotage was wrong about where the damage would land, not about whether it could happen.

Where it would actually land is **`TransferJob.requestedById`**: in production the runner builds its
actor from that column, so a leak through the view's owner arrives as a job requested by somebody
who did not request it, and the file widens a batch later with nothing in the response to show for
it. Two things followed:

- The AC3 case now asserts **the recorded row** (`requestedById` is the requester, and is not the
  owner) beside the file's row identity, and says in a comment why the file assertion alone cannot
  guard this class — the test hands `runExport` its own actor, so the file can only show what the
  test asked for.
- A case was added for the request-time scope's actual job: a requester who could have listed
  **nothing** is refused even when citing a shared view, and no job row is written.

Re-sabotaged as `requestedById: view.ownerId`, and it now fails on that assertion.

| #   | break                                     | what failed                        | what it proved                                                                              |
| --- | ----------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------- |
| 8   | request-time scope from the view's owner  | **nothing — 10/10 green**          | the request-time scope decides refusals, not rows; the whole class lives in `requestedById` |
| 8b  | `requestedById: view.ownerId`             | `expected '…002b…' to be '…002d…'` | the runner would have built its actor from the wrong person                                 |
| 9   | drop `visibleToAdmin` from the by-id read | 3 cases, `expected 202 to be 404`  | a private view belonging to somebody else really is refused by the QUERY                    |
| 10  | skip the resource check                   | 2 cases, `expected 202 to be 400`  | a view of the users grid would otherwise drive a content export                             |

**AC8 is asserted rather than assumed:** a view and a preset together both apply, because they
answer different questions — which rows, which columns. Refusing the pair would have been the easy
reading and the wrong one.

## A regression from T57.7, caught by the full suite and fixed · DONE

T57.7 AC1 changed `resolveExportColumns` to return **one file order always** — the exporter's,
filtered by the requested set, never the caller's typing order. `gate.test.ts` still carried M42's
assertion that an explicit request comes back "in the order asked", and it was left standing.

It is a genuine failure and it was on `HEAD`, not in the working tree: `1 failed | 6574 passed`.
The assertion is now inverted with the reason beside it, and the behaviour change — invisible to the
OpenAPI gate, because no schema moved — is recorded in `docs/api-versioning.md` so a caller reading
the export file by column POSITION is told rather than surprised.

**What it says about the gate:** the change and the assertion that pinned the old behaviour were in
the same commit's blast radius, and a targeted run of the tests I had touched could not see it. Only
the full suite could, which is why it is in the six-command gate and not a shortcut.

## T57.9 — the preview's resolved price effect (#673) · DONE

M42's own recorded debt, and the coordinator's reading was overturned deliberately (D57.1): an
operator repricing a catalogue is asking what the shop will charge on Monday, and "the stored figure
becomes 50.00" is not that answer when a campaign will keep charging 42.00. The answer was not to
withhold the figure — it was to stop approximating.

**No second resolver was written, and that is the load-bearing sentence.** Everything in
`pricePreviewEffect` prepares inputs for `resolvePrice` (`price-resolver.ts:158`) — the same pure
function the storefront card, the cart line and the order desk resolve through — and then reads its
answer. No arithmetic, no precedence rule, no campaign logic. M55 and this lane share one resolver.

**What M42 was actually missing was a SHAPE, not a resolver.** `PreviewRow` describes one row's
action; a resolved effect is one row × N buyer contexts. So the engine gains one **optional** hook
and a bounded, labelled context list:

- `ImporterDefinition.previewEffect?(subjects, context)` — optional, so the other three importers are
  untouched.
- Called **once, inside the rolled-back transaction, after every row's `apply`** — which is what
  makes the figure describe the state the operator is approving.
- `omittedRows` is filled by the **engine**, not the hook: the engine chose the sample, so only the
  engine can count what it did not hand over. The hook's return type is `Omit<PreviewEffect,
"omittedRows">`, so this is a type rule rather than a convention.
- `PreviewSummary.effect` is spread **conditionally** (`...(effect ? { effect } : {})`), never
  `effect: outcome.effect` — an always-present key whose value is `undefined` survives a shape
  comparison and changes the stored JSON for every importer that has no hook.

**"Not for sale" is a case, never a zero.** `resolvePrice` returns `null` for `pricing_enabled:
false` and for nothing authored; `PreviewEffectPrice` is `{ forSale: false } | { forSale: true, … }`,
so a caller cannot read it as 0.

**Two reads, two clients, and the difference is the whole of AC3.** The AFTER figure reads
`context.tx` (post-import, inside the rollback); the BEFORE figure reads the committed state through
`prisma`, because the transaction cannot show the pre-import state — the transaction is what changed
it.

**The bound is the design, and it says what it dropped.** Default context plus each active price
list, capped at 4, over `PREVIEW_SAMPLE_SIZE` changing rows; `omittedContexts` and `omittedRows`
travel with the answer. **No per-customer-group context**, and this is a proof rather than a
shortcut: a group reaches the amount only through the price LIST it points at, and `CampaignScope` is
`ALL | CONTENT_TYPE | TERM | ENTRY | PRICE_LIST` with no group case — so a group with no list of its
own resolves the figure the default context already shows, and listing it would add a labelled
duplicate.

**AC11 — the narrowing is one the registry can SEE.** The entry read spreads `...context.scope.where`
at the read site (M53's Rule B), so no exemption was added to `organization-scope-reads.test.ts`.
`EntryPrice` is `scoped("Entry")` and `PriceList` is `global_`, so neither is in `scopingColumns()`.

**AC12** — `import-prices.test.ts`'s `it.skip` is **replaced**, not un-skipped: its body was
`expect(true).toBe(false)`, so un-skipping it would have proved nothing about pricing.

### The fixture bug that would have made every assertion true for the wrong reason

AC1 first failed with `{ forSale: false }`. The cause was not the code: the file's existing
`currency()` helper marks no currency the instance **default**, so `buildPriceContext` fell back to
ISO 4217's `XXX` ("no currency"), nothing matched, and `resolvePrice` correctly answered "not for
sale". A test suite that had accepted that would have asserted AC9's answer everywhere and called it
AC1. A local `money(code, { isDefault })` helper now sets it and busts the currency cache, with the
reason written next to it.

### Sabotages

`prices.import.ts` is a **tracked** file whose T57.9 changes were **uncommitted** when the first
sabotage ran, so `git checkout --` restored it to `HEAD` and deleted the work. It was re-applied in
full and re-verified; nothing shipped from a partial state. **The rule this pays for: commit the
work, then sabotage it** — the earlier form of this note only covered new _untracked_ files, and the
same command destroys uncommitted edits to a tracked one just as quietly.

| #   | break                                               | what failed                                                        | what it proved                                                      |
| --- | --------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------- |
| 11  | drop `...context.scope.where` from the entry read   | `prices.import.ts → pricePreviewEffect [Entry]`, `[1] to equal []` | the registry sees the new read; the narrowing is not decoration     |
| 12  | AFTER read through `prisma` instead of `context.tx` | AC3, `expected 4500, received 3780` + AC1                          | resolving before the applies shows the operator TODAY's figure      |
| 13  | return the STORED amount as the resolved one        | AC1 `4200 → 5000`, `campaignKey` gone; AC3, AC9 and AC10 too       | the campaign silently ignored, and AC9's "not for sale" became 5000 |

## T57.11 — the definition scaffolds (#374) · DONE

`npm run make:exporter -- <key> --model <Model>` and `npm run make:importer -- <key>`. Worth having
now that there are seven exporters and four importers, and the purpose is not typing speed: the
eighth definition would be written by copying whichever file happened to be open, which is how a
guard's REASON gets left behind while its shape travels.

**It refuses at generation time everything the boot guards refuse at process start.** A permission
the catalogue does not declare, a model `scoped-tables.ts` does not classify, a key that is not
dotted snake_case — each named with the file to edit, while the author is still holding the question
rather than months later with a process that will not start.

**It does not edit `registry.ts`** (AC5). It prints the two lines. A registry edited by a script is
where two parallel lanes conflict in a file neither of them read — this round has three such files.

**The importer scaffold derives what a copy-paste loses.** It reads the paired exporter from the real
registry and pre-fills `readOnly` with every `computed` column plus the match column, and `model`
from that exporter's scope. `defineImporter` refuses a definition that leaves a computed column
writable, and working that list out by hand is exactly the step a copy skips.

**Two deviations from the breakdown, both deliberate:**

- `scripts/make-definition.ts`, not `.mjs`. Every other script in `scripts/` is TypeScript run through
  `tsx` and covered by `tsconfig.scripts.json`; an `.mjs` file would be the only one no project
  typechecks — and AC6 is about the gate seeing the output, so the tool being outside it would be odd.
- The generated file is passed through **prettier's own API** with the repo's config before being
  written. AC6 asks that it pass `format:check` unchanged, and a template that merely happens to be
  formatted stops being so the first time a value inside it grows a character.

**The test runs the real command, imports what it wrote, and lets the guards decide** — it does not
inspect the template as a string. Then it runs `prettier --check`, `eslint` and `tsc` over the
output through their own CLIs, so the answer is the one the gate would give rather than a
re-implementation of their rules. Output goes to `test/tmp/`, now git-ignored: vitest runs files in
parallel workers and several guards scan the whole source tree, so a probe definition appearing under
`src/` mid-run would be read by whichever scanner happened to be looking — a flake nobody could
reproduce.

### T57.11's sabotages

| #   | break                                          | what failed                                                 | what it proved                                                      |
| --- | ---------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------- |
| 14  | template emits `additionalProperties: true`    | AC1, `Exporter "shop.widgets" must declare … : false`       | the boot guards really decide — the test does not read the template |
| 15  | template reads a field the model does not have | AC6, `error TS2339: Property 'missingField' does not exist` | `tsc` is genuinely run over the output, in 2.5 s                    |
| 16  | drop the "already exists" refusal              | AC3, `expected 0 to be 1`                                   | the second run really is refused rather than silently clobbering    |

Sabotage 15 found a defect in the TEST rather than the code: `execFileSync` with piped stdio throws
an error whose message is only the command line, so a broken template failed saying "tsc exited
non-zero" and nothing about what it objected to. The three tools now run through one helper that puts
their output in the failure — the whole value of that case is the next author reading the reason.

It also surfaced a coupling worth naming: AC6 reads what the earlier cases wrote, so run alone it
would have checked nothing. Three tools reporting no problems about no files is the shape of a green
that means "never looked", so the file list is now asserted before the tools run.

## T57.10 — scheduled external exports (#370) · PART 1 of 2: destinations

The largest disclosure surface in the system: files leaving the building, on a schedule, unattended.
Built in two commits so the half that carries the credential can be reviewed on its own.

**The credential goes in and never comes out, at three layers at once.** It is sealed with
`secret-box` on arrival; the repository's ordinary reads do not `select` the ciphertext, so there is
no field to leak; and the response schema is `additionalProperties: false` without it, so a widened
select still cannot reach a body. The test asserts it over the **serialised bytes** of every
response, because a field-name assertion would not notice a row spread into a DTO.

**The fingerprint is over the ACCESS KEY ID, not the secret.** It answers "is this the key I think it
is" from the half of the pair that is already an identifier. A digest of the secret would be a small
oracle — cheap to confirm a guess against — and there is no reason to build one.

**A scheduled export is an SSRF primitive with a cron behind it.** `https` is mandatory and there is
**no flag that waives it**; a host inside the private network is refused as a literal (including the
IPv4-mapped IPv6 form and `169.254.169.254`) and through DNS. The doc comment states plainly what the
check cannot do: resolution happens at WRITE time, so DNS rebinding is not closed by it and no check
at this layer could be — the literal check is the load-bearing, deterministic half.

**Deviation, stated: `--no new queue`.** AC14 asks for two `queue-mocks.ts` entries for a new queue.
There is no new queue. The firing rides the existing `notification-reminder` `scan` tick under a new
job name, which is the same decision M43 took for report schedules and for the reason its own file
gives: a second scheduler means two repeatable jobs, two backlog bounds and two places to look when
something did not arrive. So AC14 is met by not applying — `conventions.test.ts` stays green because
there is nothing to register — and `queue-names.ts` and `worker.ts`, which the breakdown flags as
conflicting for every lane that touches them, are untouched.

**SFTP is declared and not implemented**, in the driver interface's own doc comment and as the shape
`ExportDestinationKind` will widen into. It needs a dependency this project does not have, and
adding one under the task whose largest risk is already the schedule is how a schedule slips.

### T57.10 part 1's sabotages — one of them passed, and that was the finding

| #   | break                                             | what failed                                           | what it proved                                                     |
| --- | ------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------ |
| 17  | widen `selectSafe` to include `credentialsSealed` | **nothing — 22/22 green**                             | the RESPONSE SCHEMA is the load-bearing guard here, not the select |
| 17b | the same, plus `credentialsSealed` in the schema  | `response 0 leaked the sealed blob`, `v1:x0bQ…` in it | the byte assertion does catch a real leak                          |
| 17c | widen the select, against the NEW repository case | `expected [...] to not include 'credentialsSealed'`   | each layer is now checkable on its own                             |
| 18  | accept `http://`                                  | `expected 201 to be 400`                              | the TLS refusal is the code's, not the schema's                    |
| 19  | drop the `169.254/16` rule                        | `expected 201 to be 400` on the metadata address      | the private-address matrix is applied, not decorative              |

**Sabotage 17 is the one worth reading.** Widening the repository's `select` to include the
ciphertext leaked nothing: Fastify's response serialiser drops a property the schema does not
declare, so the blob never reached a body and every assertion stayed green. The defence held — but at
a different layer from the one I broke, which means my "the test would catch a widened select" claim
was false and the byte assertion was passing for the wrong reason.

Two layers are only defence in depth if each can be checked ALONE. A case was added that reads the
repository **directly**, where no serialiser stands in the way, and it fails under exactly that
break while the schema still holds. The same class as this round's earlier finding: an assertion can
be true for a reason other than the one it was written for.

### T57.10 part 2's sabotages — four, and two of them changed a test

| #   | break                                                              | what failed                                                        | what it proved                                                |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------- |
| 20  | delete the base-permission re-check at firing time (AC2)           | `isEnabled: expected true to be false`                             | the schedule is DISABLED, not merely stopped                  |
| 21  | narrow to the impersonal subset instead of disabling (AC3)         | `expected '\ufeffStatus\r\nACTIVE' to contain 'fifth@people.test'` | the failure is the **column missing from the delivered file** |
| 22  | accept `http://` on a destination endpoint (AC5)                   | `expected 201 to be 400`                                           | the TLS refusal is the code's, not the request schema's       |
| 23  | claim by read-then-insert instead of catching the violation (AC12) | uncaught `P2002` out of the racing insert                          | the CATCH is the idempotency, not the prior read              |

**Sabotage 20 changed the test before it proved anything.** With the check gone the case failed on
`expected 'FAILED' to be 'SKIPPED'` — which reports the wrong thing. Removing that re-check leaks
nothing: `requestExport` gates the export again one layer in, so the firing merely fails. What is
actually lost is the loudness — the schedule stays enabled and fails silently every night for ever,
which is precisely what `disabledAt`/`disabledReason` exist to prevent. The assertions now lead with
those two columns and the notification, so the break names the property AC2 is about.

**Sabotage 21 exposed an assertion pointing the wrong way.** AC3's file-level check was written
`expect(body).not.toContain(the email)` — and a narrowed delivery, which is the exact thing the rule
forbids, SATISFIES that. Inverted: anything that _was_ delivered has to be the whole file, asserted
before the "nothing was delivered" check. Under the narrowing implementation the delivered body is
`Status\r\nACTIVE` and the case says so. Third instance this milestone of an assertion that was true
for a reason other than the one it was written for.

**Sabotage 23 is the staged-transaction recipe.** A holder inserts the claim and does not commit;
the racer's prior read finds nothing, its insert blocks on the unique index, the holder commits, and
the insert then throws `P2002` — uncaught, out of the sweep. The catch is the mechanism; a read
before it is decoration.

## Registries touched (cumulative)

| file                                                    | what                                                                                                                                                                                 |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/services/import/registry.ts`                       | `customersImport`, `entriesImport`, `redirectsImport` appended (1 importer → 4); catalogue publishes `columnParams`                                                                  |
| `src/services/export/registry.ts`                       | `entriesExport`, `redirectsExport` appended (5 exporters → 7)                                                                                                                        |
| `src/services/authz/catalog.ts`                         | **`links` gains `export`** — one line changed, appended inside the existing array, no reflow. M68 appends `orders.refund_resolve` ~40 lines below; **re-grep both after any rebase** |
| `src/services/seo/redirect.service.ts`                  | `assertNoLoop` → exported `assertNoRedirectLoop`, optional client                                                                                                                    |
| `test/endpoint/_meta/history-writes.test.ts`            | second `EXEMPT` entry (`entries.import.ts`), pointing at the test that checks its claim                                                                                              |
| `src/services/export/filters.ts`                        | `applyFilterSchema` extracted — one schema validator, both directions                                                                                                                |
| `src/i18n/messages/{en,fa}/transfer.ts`                 | 8 keys, both catalogues                                                                                                                                                              |
| `test/endpoint/_meta/history-writes.test.ts`            | one `EXEMPT` entry, pointing at the test that checks its claim                                                                                                                       |
| `scripts/endpoint-inventory/bundle-map.ts`              | one `extraAcs` entry on `T30.111`; **no new bundle id taken**                                                                                                                        |
| `src/services/export/types.ts`                          | `EXPORT_FORMATS` 2 → **4** (`csv`, `xlsx`, `jsonl`, `json`) — the single list everything else derives from                                                                           |
| `prisma/schema.prisma`                                  | `enum TransferFormat` gains `JSONL`, `JSON`; migration `20260903500000_m57_transfer_json_formats` (`ALTER TYPE … ADD VALUE IF NOT EXISTS`, additive, applied and read before commit) |
| `src/services/media/policy-defaults.ts`                 | `IMPORT_FILE_MIME` +3; `allowedExtensions` `["csv","xlsx"]` → `["csv","xlsx","jsonl"]`                                                                                               |
| `src/lib/spreadsheet/index.ts`                          | `SPREADSHEET_ENCODINGS` +2; `createSpreadsheetWriter` takes `columns`                                                                                                                |
| `docs/api-versioning.md`                                | new section recording the response-enum break — **the MR needs the `breaking-change` label**                                                                                         |
| `src/services/import/types.ts`                          | `ImporterDefinition.previewEffect?` — OPTIONAL, so the other three importers are unchanged; `PreviewEffect*` types                                                                   |
| `src/services/import/preview.ts`                        | `PreviewSummary.effect?` — spread conditionally, so an importer with no hook serialises exactly as before                                                                            |
| `scripts/endpoint-inventory/bundle-map.ts`              | **`T30.157`** appended (phase 3, 11 extraAcs) — **105 bundles / 657 endpoints** (was 104 / 651)                                                                                      |
| `src/lib/queue/workers/notification-reminder.worker.ts` | `export-schedule` job name + `ExportScheduleJobData` + the sweep on the existing `scan` tick. **No new queue** — see the deviation above                                             |
| `src/services/features/platform.features.ts`            | `scheduled_exports`, `defaultEnabled: false` — AC11's kill switch                                                                                                                    |
| `src/services/notifications/events/ops.events.ts`       | `export_schedule.disabled`, `export_schedule.failing`                                                                                                                                |
| `src/services/reports/schedule-cadence.ts`              | `ScheduleCadence` widened off `ReportScheduleCadence` so ONE firing calculation serves both features — no second cadence implementation                                              |
| `test/endpoint/_meta/organization-scope-reads.test.ts`  | 3 exemptions (`findExportScheduleById`, `findExportScheduleBySignature`, `listDueExportSchedules`), each with its reason                                                             |
| `test/endpoint/_meta/list-pagination-contract.test.ts`  | 3 exemptions (`exportScheduleSchema`, `…ListResponseSchema`, `…RunListResponseSchema`)                                                                                               |
| `src/config/rate-limit-tiers.ts`                        | **untouched** — `METERED_ENDPOINTS` pinned count stays **19**                                                                                                                        |
| `docs/endpoints/*`, `docs/milestones/M30-*.md`          | regenerated                                                                                                                                                                          |

Still no new model. The one migration is an additive Postgres enum widening — no table is rewritten
and no row is touched, so it is safe to apply ahead of the deploy. The template endpoint's tier is
`authenticated-read`, assigned automatically, and it is **not metered** — it reads a code registry,
not a table.

### T57.10 part 2 — the schedules, the firing path and the sweep

`prisma/schema.prisma` already carried the three models from part 1, so this half is behaviour:
`export-schedule.repository.ts`, `schedule.service.ts`, the controller, six routes, and the sweep
wired into a clock that already exists.

**The deviation, stated: there is no new queue.** The breakdown names
`src/lib/queue/workers/export-schedule.worker.ts`, `queue-names.ts`, `worker.ts` and **two**
`queue-mocks.ts` entries (AC14). None of them were touched. The export sweep rides the
`notification-reminder` queue's existing `scan` tick as its **sixth** feature, under a new job name
`export-schedule`, because that file's own note says the tick is the shared clock and five other
features already ride it. What this buys is not tidiness: `queue-names.ts` and `worker.ts` are
flagged as conflicting for **every** parallel lane, and a new queue would have put five hunks of
this milestone into the two files most likely to collide at merge. AC14's obligation — two entries
in `queue-mocks.ts` — is therefore **structurally met**: there is no new queue to declare, and
`conventions.test.ts` is green.

**AC15: no `run now` endpoint ships.** `METERED_ENDPOINTS` is unmoved at **19 → 19**. Nothing on
this surface triggers a file on demand; a firing is claimed by the sweep and built by the worker.

**AC6, and the hole it closed.** `createSchedule` connected the destination by id. An id is not a
capability: an operator in one organisation could have named another's bucket and the schedule would
have delivered there nightly. The destination is now resolved through `getExportDestination` — the
same permission-and-organisation gate the destination surface uses — so a bucket the creator cannot
see is a 404 at creation rather than a disclosure at two in the morning.

**AC3 is asserted over the FILE.** The tempting implementation of "the creator lost the personal
columns" narrows the export to the impersonal subset and delivers it, and every row-level assertion
about the schedule would still pass while a nightly file quietly lost its email column. The case
asserts `delivered` is empty, so a narrowing implementation fails on the absence of the columns from
what was actually handed to the driver.

`test/integration/export-schedules.test.ts` — **30 cases**, covering AC2, AC3, AC4, AC6, AC7, AC8,
AC9, AC10, AC11, AC12, AC13 and the endpoint surface. `test/integration/export-destinations.test.ts`
gained AC1's environment clause (24 cases). The driver is REPLACED by a recorder through the
registry seam, never flagged, so no case can reach a bucket.

## 🔴 Merge-time obligations — all but one now PERFORMED, not pending

This branch has absorbed all four lanes that merged ahead of it, in four merges. Everything below
that was written as an instruction has been **carried out on this branch**; the merger meets a
resolved tree, not a list.

| merge      | brought in | `main` at  | conflicts | resolution                                                    |
| ---------- | ---------- | ---------- | --------- | ------------------------------------------------------------- |
| `672b42fd` | M68        | `634fd35b` | 5         | `bundle-map.ts` shared-token; four generated regenerated      |
| `b6602d2b` | M53        | `41c5005d` | 1         | `package.json`, three lines at one anchor, all three kept     |
| `6ecc9d3d` | M56        | `215358f8` | 57        | 51 generated; `export.schemas.ts` shared-`/**`; count literal |
| `c94168da` | M55        | `1129c5cd` | 8         | `bundle-map.ts` again; both reservation maps; count literal   |

**The `breaking-change` label is the one obligation that remains**, and it is already on the merge
request. `spec:diff` exits **1** without it and **0** with it, so it is load-bearing rather than
decorative — both were run.

**The notification-event count is 108, by EXECUTION on the tree carrying all four lanes.** The
arithmetic predicts 108 too. Agreeing is not the source: three separate branches — M55's, M57's and
`main`'s — asserted **106** at some point about three different trees, and the comment in
`registry.test.ts` names all three so that three matching numbers cannot read as three witnesses.

**Two shared-token resolutions ran for real** and both held the shape measured in the rehearsal
while the line ranges moved every time. `export.schemas.ts`: git keeps the shared `/**` **above**
`<<<<<<<`, so the second side needs a fresh opener or its comment body lands in open code.
`bundle-map.ts`: git keeps the shared `],` `},` `];` **below** `>>>>>>>`, so the first side must be
closed or the second block nests inside its `extraAcs`.

**The reservation map is empty of round-6 entries**, and half of that was invisible to the guard.
`T30.140` and `T30.150` existing made two entries lies and the self-cleaning assertion caught both.
`141`–`144`, `145`–`149` and `151`–`154` expired the _other_ way — their lanes landed without
claiming them — which nothing asserts, because the check only fires when a reserved id **exists**.
`145`–`149` had to be dropped **twice**: M55 branched before M56 landed, so its map re-introduced a
reservation for a lane that had already merged.

**`npm ci` before trusting anything.** M55 adds `isbot@5.2.2`. Without it `gen:inventory` dies on
`ERR_MODULE_NOT_FOUND` — and `gen:collection` then **succeeds anyway**, writing a collection against
the stale `openapi.json` the failed step did not update. The broken run and the healthy run both
print `wrote 673 requests`. Run the chain with `&&`.

**`Closes` — nine declared, four will fire.** GitLab closes at most **four** references per merge
(#699, measured across all five of the round's merge requests). The nine are **deliberately not
trimmed to four**: they are the truthful record of what this merge request closes, and bending the
record to flatter a defective tool would make the MR say something false about its own scope. Expect
`#370 #372 #373 #374` to close automatically and **#375 #376 #377 #496 #673 to need closing by
hand**, with a note naming #699.

## What is left

**On rebase:** `npm run prisma:generate` before trusting the suite — `src/generated` is git-ignored,
so a checkout that has not regenerated answers confidently with a client built for another schema
(a peer lane lost 401 tests to exactly that tonight). Then re-grep **both** `links.export` and M68's
`orders.refund_resolve` in `catalog.ts`: a lost line there fails as a 403 in another milestone, not
as a red build.
