# Milestone M57 — Import / Export Follow-ups (task breakdown)

**Status:** breakdown for approval. No feature code written.
**Round:** R6, lane E. Brief: `docs/milestones/R6-E-m57-import-export-followups.md`.
**Standing rules:** `docs/milestones/lane-contract.md`.

---

## Recap

**From:** M42 shipped a transfer engine — one `TransferJob` table with a direction, a
`define/registry/types` registry on each side, five exporters and **one** importer (prices). Adding an
entity is a definition file and a registry line; it is never a route.

**To:** the engine's own backlog, nine issues. The engine does not change shape. What changes is how
many definitions it carries, what formats it speaks, what an operator can save and schedule, and one
acceptance criterion M42 delivered unmet and said so.

**Effort:** L overall — 11 tasks, roughly 2 S · 6 M · 3 L.

**Depends on:** M42 (merged), M33 (permissions), M43 (`ReportSchedule`, the scheduling precedent),
M47 (`Redirect`), M29/M38 (`price-resolver.ts`), M32 (`SavedView`).

**Allocations (coordinator, dispatch):** bundle ids `T30.155`–`T30.159`; migration timestamps
`20260903500000`–`20260903509999`; database `qc_r6e`; Redis `6398`.

---

## Entry criteria

- [x] Worktree provisioned in place, `qc_r6e` / `qc_r6e_test` created, Redis on 6398,
      `test/harness/worker-isolation.test.ts` green and naming `qc_r6e_test`.
- [x] Rebased onto `origin/main` at `1efe2326` — M53's harness MR 1 is under us
      (`resetDatabase()` from `pg_class`, `clearMocks: true`, the wider organisation-scope corpus).
- [x] `prisma generate` + `migrate deploy` re-run after the rebase.
- [ ] Owner approval of this breakdown.

---

## Exit criteria (the milestone DoD)

1. Every task's ACs are covered by tests, and every new guard has been **verified against broken
   code** — the break recorded in `docs/mr/<branch>.md` with what failed and on which assertion.
2. The six-command gate is green locally, each command unpiped with its own exit code read.
3. **No second engine.** Every new importer and exporter is a _definition_. If a task needed a new
   code path, it is because the engine gained a capability all definitions share — and that is said
   explicitly.
4. Every new model has walked the full registry checklist: `personal-data.ts`, `scoped-tables.ts`,
   `retention/policy.ts`, `model-copy.ts` if it points at `entries`, `history/registry.ts` (opt-in), a
   **row factory** in `organization-leakage-matrix.test.ts` if `scopingColumns()` yields it, and
   `test/integration/export-bundle.test.ts` in **both** directions.
5. Every pinned count moved is reported with its old and new value.
6. Every rate-limit tier for a new endpoint is declared, and any `METERED_ENDPOINTS` addition carries
   a one-line reason.
7. `en` and `fa` catalogues both carry every new message key.
8. Nothing user-facing is hardcoded; every refusal is a message key.
9. No AI trace anywhere.

---

## What the Quark precedent actually shows

The precedent has `MakeExporterCommand` / `MakeImporterCommand` (#374's whole content) and no
preview phase at all: `array()` writes each row as it reads it, so an operator discovers what a file
does by running it against production. M42 already fixed the second. The first is worth having
**only now** — a scaffold for one importer is a template nobody reads; a scaffold for six is the
thing that stops the seventh being written by copy-paste from whichever one was open.

The precedent also proves the failure #370 must not repeat: its scheduled deliveries carried the
_creator's_ authority forever, with no re-check. M43's `ReportSchedule` already answers that here —
`disabledAt` / `disabledReason` exist because "a schedule that simply went quiet" was the failure
worth designing against. #370 inherits that shape rather than inventing one.

## What the wider practice says

**JSONL (#377) is a correctness format, not a formatting preference.** The JSON Lines
specification is three rules — each line is one valid JSON value, lines end `\n`, UTF-8 with no BOM —
and it names exactly the use we want: it composes with stream processing, and a file can be
generated and concatenated a line at a time ([jsonlines.org](https://jsonlines.org/)). The argument
_for_ it over CSV is not ergonomics: a spreadsheet has no type system, so a 15-digit order id comes
back as `1.00E+15` and a postcode of `007` comes back as `7` — both are ordinary, widely reported
outcomes of round-tripping identifiers through a CSV-aware tool
([Power BI community](https://community.powerbi.com/t5/Desktop/CSV-exports-showing-a-field-in-scientific-notation/td-p/1758089),
[n8n community](https://community.n8n.io/t/turn-off-scientific-notation-in-csv-export/26035)). JSON
carries the distinction between the _string_ `"007"` and the _number_ `7`, so the type the exporter
declared survives the file. **That is the argument for the task existing**, and it goes in the MR.

**The counter-argument, stated rather than skipped:** JSON is bigger on the wire than CSV and no
operator opens it in Excel. So JSONL is offered _beside_ CSV/XLSX and is never the default — the
default stays the format the person who wants a spreadsheet needs.

**Scheduled export to an external destination (#370).** The published guidance for the
multi-tenant version of this problem — AWS's own design note for a multi-tenant SFTP service — puts
per-tenant transfer credentials in a **secret store keyed by the tenant**, never in configuration
([AWS APN blog](https://aws.amazon.com/blogs/apn/designing-a-multi-tenant-sftp-server-with-aws-transfer-family/)).
That is the owner's standing rule arriving from outside: credentials through the secret-box, never an
env var. S3's own guidance adds two things this milestone should take: **enforce TLS in transit
from the bucket policy side rather than trusting the client**, and prefer KMS-managed server-side
encryption for anything sensitive
([AWS S3 security best practices](https://docs.aws.amazon.com/AmazonS3/latest/userguide/security-best-practices.html),
[AWS encryption best practices](https://docs.aws.amazon.com/prescriptive-guidance/latest/encryption-best-practices/s3.html)).
We cannot enforce a customer's bucket policy, so the honest version is: we **require** `https` for a
custom endpoint and refuse `http`, and we record what we could not enforce.

**Where the practice disagrees with this repo, and what we keep.** The common SaaS answer to
"deliver a file somewhere" is an integration platform with a driver per destination — dozens of
transports. That is the right answer for a product whose business is transfer, and the wrong one
here: every transport is a disclosure surface, and this milestone's whole framing is that it makes
the round's wall-clock rather than its risk. So **one transport, S3-compatible, behind an interface
that admits a second** — using `@aws-sdk/client-s3`, already a dependency, and adding none. SFTP is
declared as the driver the interface exists for and is not shipped. Same shape as the
metered-provider policy: an interface, one provider, a kill switch.

---

## Decisions taken in this breakdown (for the owner to confirm or overturn)

| id         | decision                                                                                                                                                                                                                                                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **D57.1**  | **#673: the resolved figure DOES belong in the preview.** The coordinator's reading is overturned — see T57.9. It is shown as _N labelled representative contexts_, never one number, and it reuses `resolvePrice` (already pure). No second pricing engine.                                                                                                 |
| **D57.2**  | **The customer importer never writes newsletter consent.** `consentStatus` and `consentSource` are read-only. A spreadsheet that can flip consent is a consent-laundering tool.                                                                                                                                                                              |
| **D57.3**  | **An entry import may not invent vocabulary.** It may create and update entries of an **existing** content type and assign **existing** terms. It may not create a content type, a field, a term, a spec, a price or a block.                                                                                                                                |
| **D57.4**  | **A content-entry export requires a `typeKey` filter.** Without it the dynamic column set is the union of every type's fields — a file nobody can use, and a header that changes when an unrelated type gains a field.                                                                                                                                       |
| **D57.5**  | **The redirect importer refuses to retarget a `MANUAL` redirect.** `AUTOMATIC` ones (minted by a slug change) may be overwritten freely. An unmodified round trip is still a skip, so AC1 holds.                                                                                                                                                             |
| **D57.6**  | **JSONL is exportable and importable; JSON-array is exportable only.** Parsing a JSON array needs the whole document in memory, which is the one property `build-file.ts` exists to guarantee against.                                                                                                                                                       |
| **D57.7**  | **A column preset is not a permission.** Applying a preset naming personal columns goes through the identical gate — including the `reason` requirement — as naming them by hand.                                                                                                                                                                            |
| **D57.8**  | **An export from a saved view runs under the REQUESTER's scope**, never the view owner's, even for a `SHARED` view.                                                                                                                                                                                                                                          |
| **D57.9**  | **#370 ships one transport (S3-compatible) behind a driver interface.** No new dependency. SFTP is declared, not built.                                                                                                                                                                                                                                      |
| **D57.10** | **A schedule's authority is re-checked at every run**, against the creator's current grants, for both the base and the personal-column permission — the `ReportSchedule` precedent, not a new one.                                                                                                                                                           |
| **D57.11** | **The import side has no dynamic columns today**, and T57.1 did not add them: `ResolvedImporter.columns` derives from `exporter.columns` only, so a customer export's `profile:*` columns arrive as `extraColumns` and are reported rather than silently dropped. Two definitions need the capability, so it is **T57.4a** — added once, retrofitting T57.1. |
| **D57.12** | **A customer's email address is READ-ONLY.** Beyond the rename problem `prices.import.ts` names, changing an address is an account-security act with a verification flow behind it (`pendingEmail`, `pendingEmailTokenHash`). A bulk upload must not be a way past that flow, nor a way to point a password reset at an address nobody confirmed.            |
| **D57.13** | **A blank cell means "not supplied", never "clear this".** A spreadsheet cannot express the difference, and guessing the second deletes a customer's phone number on the strength of a column the operator never looked at. It is also what keeps an unmodified re-import a skip.                                                                            |

---

## 🔴 Cross-lane and cross-cutting notices (announce at the moment each lands)

1. **#377 fires the OpenAPI breaking-change gate.** `format` and `formats` are **response** enums
   (`src/models/export/export.schemas.ts:66`, `:91`), and the gate fails an MR that _adds_ a value to
   a response enum. The MR needs the `breaking-change` label and an entry in `docs/api-versioning.md`
   — **not** a note in the MR body, which stops being read the moment it merges.
2. **`METERED_ENDPOINTS` carries a pinned count of 19**
   (`test/endpoint/_meta/rate-limit-policy.test.ts:132`). Every lane may move it. This lane moves it
   only if T57.10 ships a "run now" endpoint; if it does, both values are reported.
3. **T57.9 reads through `context.tx`** — exactly the case M53's widened organisation-scope corpus
   now scans. Expect the registry to have an opinion, and satisfy it rather than exempting it.
4. **M55 owns price history and this lane owns #673.** Both resolve prices. This breakdown reuses
   `resolvePrice` / `buildPriceContext` verbatim and writes no resolver — the coordinator was asked to
   confirm before either lane writes a second one.
5. **M56 owns "the export gate".** This lane touches `src/services/export/gate.ts` in T57.7 and T57.8
   (preset and saved-view column resolution). Announce on first edit.
6. **T57.5 adds `export` to the `links` resource** in `src/services/authz/catalog.ts` — a shared
   registry file, and **M68 is in it too** (adding `orders.refund_resolve`). Verified today:
   `catalog.ts:81` is `{ key: "links", group: "content", actions: [...CRUD] }`, no `export`. The merge
   is textual, so the risk is a **lost line**, not a conflict marker. Append inside the entry;
   reflow and re-sort nothing around it.
7. **M53 MR 2 changes `resetDatabase()` a second time** — `DELETE` over a probed dirty set, stricter
   and ~30× faster. It merges before this lane. Rebase onto it and re-run the whole gate; a reddening
   from it is a finding, not a regression.

---

## Task dependency order

```
T57.1  customer importer            (#372a)  ──┐
T57.2  import templates             (#373)   ──┤  the spine, first, per the brief
T57.3  content-entry exporter       (#372b)  ──┤
T57.4  content-entry importer       (#372b)  ──┘  deps T57.3
T57.5  redirect import + export     (#496)
T57.6  JSON / JSONL formats         (#377)
T57.7  column-set presets           (#376)
T57.8  export from a saved view     (#375)   deps T57.7
T57.9  resolved price effect        (#673)
T57.10 scheduled external export    (#370)   deps T57.7
T57.11 scaffolding commands         (#374)   deps T57.1, T57.3, T57.5
```

**Cut order if the milestone runs short:** T57.11, then T57.10, then T57.8. **T57.1–T57.4 are never
cut** — they are the reason the milestone exists.

## Effort roll-up

| task   | issue | effort |
| ------ | ----- | ------ |
| T57.1  | #372  | M      |
| T57.2  | #373  | S      |
| T57.3  | #372  | M      |
| T57.4  | #372  | L      |
| T57.5  | #496  | M      |
| T57.6  | #377  | M      |
| T57.7  | #376  | M      |
| T57.8  | #375  | S      |
| T57.9  | #673  | M      |
| T57.10 | #370  | L      |
| T57.11 | #374  | S      |

---

### T57.1 — The customer importer `effort:M` · deps: none · #372

**Goal / why:** A white-label instance cannot be sold until it can bring its people in. This is half
the milestone's only customer-facing issue, and it is the cheaper half because
`people.customers` already exists as an exporter — the importer inherits its columns whole.

**Personas:** 🔒 Security · 🗄️ Data · 🌍 i18n · 📊 Product · 🧪 QA

**Current state:** `src/services/import/registry.ts` registers exactly one importer, `pricesImport`.
Its doc comment says the shortness is a decision: "an entity gains an importer by someone deciding it
should have one". `customersExport` (`src/services/export/definitions/customers.export.ts`) declares
eight impersonal columns, four personal ones, and a dynamic set from
`profile_field_definitions`. Three of the impersonal ones are `computed` (`orderCount`,
`orderTotalMinor`, `orderTotalCurrency`).

**Target state:** `people.customers` is importable. An unmodified customer export re-imports as zero
changes.

**Affected files (likely):** `src/services/import/definitions/customers.import.ts` (new),
`src/services/import/registry.ts`, `src/i18n/messages/{en,fa}/transfer.ts`,
`test/integration/import-customers.test.ts` (new).

**Sub-tasks:**

- [ ] `customersImport` pairing with `people.customers`.
- [ ] `readOnly`: the three computed columns (`define.ts` refuses otherwise), `createdAt`,
      `consentStatus`, `consentSource` (D57.2).
- [ ] `match` on `email`, returning all three `MatchResult` cases.
- [ ] `validateRow`: email shape, `status` against the `UserStatus` enum, `locale` against the
      instance's catalogued locales, and each dynamic `profile:*` column against its definition.
- [ ] `apply`: update / create / **skip** when every writable value already matches.
- [ ] Register, and add the message keys to both catalogues.

**Acceptance Criteria:**

1. Given a customer export taken with the personal columns, when it is re-imported unmodified, then
   the preview reports **`update: 0`, `create: 0`, `skip: N`** and the apply writes no
   `TransferTouchedRecord` rows — asserted over the ledger, not over a global count.
2. Given a row whose `email` names no account, when it is applied, then a `User` is created with
   `role: CUSTOMER`, and the row is reported as `create` with the new id in the touched-record ledger.
3. Given a row naming an account that exists, when a writable value differs, then it is an `update`
   and **only** the differing columns are written — asserted by reading the row back and comparing
   every column, so a full-row overwrite of untouched fields fails here.
4. 🔒 Given a file whose `consentStatus` column says `SUBSCRIBED` for an account whose stored consent
   is `UNSUBSCRIBED`, when it is applied, then the stored consent is **unchanged** and the row is a
   `skip` if nothing else differs (D57.2). The column is present in the file and is never written.
5. 🔒 Given a file carrying `orderCount` or `orderTotalMinor`, when the importer is _defined_, then
   `defineImporter` has already refused any definition that leaves a `computed` column writable — the
   guard is at module load, so this is asserted by a definition that omits the entry throwing at
   import time.
6. Given a row whose `status` is not a `UserStatus` value, then the row is an error naming the
   column and echoing the operator's own value, and the rest of the file still previews.
7. Given a row whose `locale` is not a catalogued locale, then it is a row error rather than a stored
   value nothing renders.
8. Given any `profile:` column, then it is reported in `extraColumns` and **not** written — the
   import side has no dynamic columns (D57.11), and this is asserted rather than left implicit so the
   gap is visible in the suite. **T57.4a** makes them writable and rewrites this AC.
9. Given a blank cell in any writable column, then the stored value is **unchanged** (D57.13) and the
   row is a skip if nothing else differs — never cleared to null.
10. 🔒 Given an operator holding `users.list` but not `users.edit`, then the importer is absent from
    `GET /admin/imports/` and `POST /admin/imports/people.customers` is 403 — the write permission,
    never the exporter's read one.
11. Given a created customer, then it has **no password credential** and cannot authenticate until a
    reset; the import sends **no notification** (recorded decision — a migration that emails ten
    thousand people on the operator's first attempt is the failure mode).
12. Given a file of 500 rows in one apply, then the `User` table's `users_enrol_in_root_organization`
    trigger has produced exactly one membership row per created user and none per updated one —
    asserted over the specific rows, because a global count cannot see a trigger's writes.

**Definition of Done:**

- [ ] All ACs covered by tests in `test/integration/import-customers.test.ts`.
- [ ] Round-trip proven end to end: export → import → zero changes, through the real endpoints.
- [ ] 🔒 Sabotage: make `consentStatus` writable, watch AC4 fail **on the stored consent value**, and
      restore with `git checkout --` from a clean tree. Recorded in the running report.
- [ ] `en` and `fa` both carry every new key; parity test green.
- [ ] `npx vitest run test/endpoint/_meta/` green (it writes a TRACKED model — `User` is history
      tracked; check `history/registry.ts` and `history-writes.test.ts`).
- [ ] No AI trace; style matches `prices.import.ts`.

**Test notes:** integration, against the real database. The skip case is the one most easily faked —
assert it over `TransferTouchedRecord`, which is empty for a skip by construction.

**Risks / edge cases:** `User` is `global_()` in `scoped-tables.ts`, so `out_of_scope` cannot arise
from an organisation mismatch — the `MatchResult` third case still has to be **reachable** or the
definition should say why it never is. Determine which, and write it down rather than returning a
case the code cannot produce.

---

### T57.2 — Import templates `effort:S` · deps: T57.1 · #373

**Goal / why:** The cheapest multiplier in the milestone. A downloadable file with the right headers
and one filled-in example row turns "here is a spreadsheet, good luck" into a starting point — and
because it is generated from the definition, every future importer gets one for free.

**Personas:** 📊 Product · 🎨 Admin experience · 🌐 API · 🔒 Security

**Current state:** `GET /admin/imports/` returns each importer's columns, labels, types and match
columns (`importerCatalog`). The panel could build a template from that; nothing does, and an
operator has no file to start from.

**Target state:** `GET /admin/imports/{key}/template?format=csv|xlsx` returns a file: the header row
in the importer's own column order and labels, plus **one** example row.

**Affected files (likely):** `src/services/import/template.ts` (new),
`src/controllers/import/import.controller.ts`, `src/routes/admin/imports.routes.ts`,
`src/models/import/import.schemas.ts`, `scripts/endpoint-inventory/*` (regenerate),
`test/endpoint/admin/imports.test.ts`.

**Sub-tasks:**

- [ ] `templateRowFor(column)` — an example value per `ExportColumnType`.
- [ ] Build through `createSpreadsheetWriter`, so the template is written by the same code that
      writes an export and cannot drift from it.
- [ ] Route, response `content` per format (never an operation-level `produces` — #532).
- [ ] Regenerate inventory + bundle map; declare the rate-limit tier.

**Acceptance Criteria:**

1. Given any registered importer, when the template is fetched, then its header row is
   **exactly** `definition.columns.map(c => c.label)`, in order — asserted by comparing against the
   definition rather than against a literal, for every registered importer in a loop.
2. Given the template, when it is uploaded back to that importer's own create endpoint, then it
   **parses** with no `extraColumns` and no `missingOptional` — the template cannot be a file its own
   importer rejects the shape of.
3. Given a `money` column, then the example cell is an **integer** in minor units, never a formatted
   decimal — the round-trip contract stated in the file the operator will copy.
4. Given a `date` column, then the example is an ISO-8601 date, matching what the exporter writes.
5. Given a **read-only** column, then it is present in the template (the file an operator corrects is
   an export, and an export carries it) and its example value is one the importer will ignore.
6. Given an importer registered only in a test (`addTestImporters`), when its template is fetched,
   then it is served correctly with **no code change** — this is the AC that proves it is generated
   rather than authored, and it is the one that matters.
7. 🔒 Given an operator without the importer's write permission, then the template is **404**, not
   403 and not 200 — an importer they may not run should not be enumerable by probing this route. It
   matches `GET /admin/imports/`'s own visibility rule.
8. Given a guest, then 401.
9. Given `format=jsonl` before T57.6 lands, then 400 with `transfer.unknown_format`; after T57.6, a
   JSONL template.
10. The endpoint declares a rate-limit tier and is **not** metered — it reads a code registry, not a
    table.
11. The generated filename is `<fileStem>-template.<ext>` and is served as an attachment.

**Definition of Done:**

- [ ] All ACs covered; AC6 written with a test-only importer.
- [ ] Inventory and bundle map regenerated and committed **with** the change.
- [ ] 🔒 Sabotage: change the header to the column **keys** instead of labels, watch AC1 fail naming
      the first divergent column, restore.
- [ ] `npm run gen:inventory:check` and `gen:bundles:check` green.

**Test notes:** AC2 is the load-bearing one and is a round trip, not an assertion about strings.

**Risks / edge cases:** a dynamic-column importer (none today, but T57.4 may add one) has a column set
that depends on filters — the template route has no filters. Decide: either the template covers the
static columns only and says so, or the route takes the same filter query the export does. Resolve
inside this task, do not defer it into T57.4.

---

### T57.3 — The content-entry exporter `effort:M` · deps: none · #372

**Goal / why:** An entry importer derives its columns from an entry exporter, and there is no entry
exporter. This is the prerequisite, and it has value on its own: "give me every product as a
spreadsheet" is the second thing a migration asks for.

**Personas:** 🔒 Security · 🗄️ Data · 🌍 i18n · 📊 Product

**Current state:** Five exporters; none reads `Entry`. `pricesExport` reads `EntryPrice` and scopes
through `Entry` (`scoped-tables.ts:98 EntryPrice: scoped("Entry")`). `Entry` carries
`data Json` — `{fieldKey: value}` validated against the content type's declared fields — plus
`title`, `slug`, `locale`, `status`, `urlEncode`, `publishedAt`, `sortOrder`, `parentId`.

**Target state:** a `content.entries` exporter, filtered by `typeKey` (**required**, D57.4), whose
dynamic columns are that content type's declared fields.

**Affected files (likely):** `src/services/export/definitions/entries.export.ts` (new),
`src/services/export/registry.ts`, `test/integration/export-entries.test.ts` (new).

**Sub-tasks:**

- [ ] Static columns: `typeKey`, `slug`, `locale`, `title`, `status`, `publishedAt`, `sortOrder`,
      `parentSlug`, `urlEncode`.
- [ ] `dynamicColumns`: the content type's fields, each sourcing `Entry.data`.
- [ ] `terms:<taxonomyKey>` columns — assigned term slugs, semicolon-joined, one query per page.
- [ ] Keyset paging on `id`; `count` sharing the same `where`.
- [ ] Register.

**Acceptance Criteria:**

1. Given no `typeKey` filter, then the request is **refused** with a message key naming the filter —
   never served as the union of every type's fields (D57.4).
2. Given a `typeKey` the instance does not have, then refused, not an empty file.
3. Given a type with five declared fields, then the file carries exactly five dynamic columns, after
   the static ones, in the type's own field order — asserted against the definitions, in a loop.
4. Given a field added to the type between two exports, then the second file carries it and the
   leading columns are unmoved (`dynamicColumns` are appended, always).
5. 🔒 Given an operator whose `content_types.list` grant is `:own`, then the export narrows to
   entries they authored — `Entry.authorId` is the one real `owner` case in the codebase, so this
   exporter declares `owner` rather than `ownerNote`.
6. 🔒 Given an operator in organisation A, then no entry of organisation B appears — asserted by
   count **and** by row identity, and driven through the route.
7. Given a term-bearing entry, then its `terms:<taxonomy>` cell lists the assigned term **slugs**
   separated by `; `, in a stable order, and an entry with none has an empty cell.
8. Given a page of 500 entries, then term and parent resolution costs a **fixed** number of queries
   per page, not one per row — asserted by counting queries, on the `customers.export.ts` precedent.
9. Given `peakRowsHeld` from `buildExportFile`, then it equals the batch size for a 10-row export and
   for a 5,000-row one.
10. 🔒 The definition declares **no** `personalColumnPermission`, and `defineExporter` refuses one on
    an exporter with no personal columns — so if a content type declares a field that
    `personal-data.ts` classifies as a person's, the boot guard is what demands the permission. Assert
    the current answer explicitly rather than assuming entries are impersonal.
11. Given a `date` field, then the cell is ISO-8601; given a `number` field, an unformatted number;
    given a rich-text field, the stored text and not rendered HTML.

**Definition of Done:**

- [ ] All ACs covered.
- [ ] 🔒 Sabotage: drop the organisation predicate from the `where`, watch AC6 fail **naming a row
      from the other organisation**, restore. A count-only assertion would not distinguish it from a
      pagination bug — assert identity.
- [ ] Model-gate block (10 files) green; no new model, so nothing to register.

**Risks / edge cases:** `Entry.searchVector` is `Unsupported` and must never be selected. A field key
colliding with a static column key (`title`) — prefix the dynamic ones (`field:<key>`), and assert
the collision is impossible rather than unlikely.

---

### T57.4 — The content-entry importer `effort:L` · deps: T57.3, T57.4a · #372

**Goal / why:** The milestone's spine. This is what lets a second instance be sold: a migration
arrives as a spreadsheet of content, and it has to land without a developer.

**Personas:** 🔒 Security · 🗄️ Data · 🌍 i18n · 📊 Product · 🧪 QA

**Current state:** nothing imports entries. Entries reach every registry in the project — blocks,
terms, specs, prices, translations, references, layouts.

**Target state:** `content.entries` is importable, and **what it may not do is declared and
refused** (D57.3).

**Affected files (likely):** `src/services/import/definitions/entries.import.ts` (new),
`src/services/import/registry.ts`, `src/i18n/messages/{en,fa}/transfer.ts`,
`test/integration/import-entries.test.ts` (new).

**Sub-tasks:**

- [ ] Declare the refusal surface as a **list with reasons**, in the definition's doc comment and as
      message keys — one per thing an entry import may not create.
- [ ] `readOnly`: `typeKey`, `slug`, `locale`, `urlEncode` (the identity tuple and the stable public
      key), `parentSlug` if hierarchy moves are out of scope.
- [ ] `match` on `(typeKey, locale, slug)`, three cases, with `out_of_scope` for another
      organisation's entry — the case `prices.import.ts` proves matters.
- [ ] `validateRow`: every dynamic field against the content type's own validator (reuse it, never
      re-implement), terms against existing slugs, status against `EntryStatus`.
- [ ] `apply`: create / update / skip, writing `data` by merging declared keys only.

**Acceptance Criteria:**

1. Given an unmodified entry export, when re-imported, then `skip: N` and the ledger is empty.
2. 🔒 Given a row whose `typeKey` names a content type the instance does not have, then the row is an
   **error** — the importer never creates a content type (D57.3), and the message says so.
3. 🔒 Given a header naming a field the content type does not declare, then it lands in
   `extraColumns` and is **not** written into `Entry.data` — an import must not extend a type's
   schema through a column name.
4. 🔒 Given a `terms:` cell naming a slug no term has, then the row is an error naming the missing
   slug; **no term is created**.
5. 🔒 Given a row that would set a spec, a price or a block, then there is no such column at all —
   asserted by the absence: the paired exporter does not emit one, so the importer cannot accept one.
   The test asserts the column set, so adding one later fails here deliberately.
6. Given a row for an entry that exists in another organisation, then `out_of_scope`: refused and
   reported, **never** created as a second entry — the precedent's documented bug, asserted by the
   absence of a new row against the other organisation's slug.
7. Given a create, then `translationGroupId` is a fresh singleton group and `urlEncode` is derived by
   `src/lib/url-key.ts` — never carried in from the file, because a file that could set it could
   collide two entries' public keys.
8. Given a row whose only change is `status: PUBLISHED`, then it is an `update`, `publishedAt` is set
   if it was null, and the entry's `ChangeRecord` history carries the change under the job's
   `historyBatchId` — `Entry` is history-tracked, so this is asserted, not assumed.
9. Given a validation failure on row 400 of 1000 in `all_or_nothing` mode, then **nothing** is
   written — asserted over the specific entries the file names.
10. Given `best_effort`, then the good rows land, the bad ones appear in the failure report with the
    operator's own values echoed back, and the report re-uploads cleanly after correction.
11. 🔒 Given an operator holding `content_types.list` but not `content_types.edit`, then 403.
12. Given a file of 2,000 rows, then `apply` costs a bounded number of queries per row and the run
    does not hold the file in memory beyond the parse — the same property the export half guarantees.
13. Given a row whose `data` would fail the content type's own field validation, then the row is an
    error carrying the **same** message key the entry editor would produce — one validator, not two.

**Definition of Done:**

- [ ] All ACs covered.
- [ ] 🔒 Sabotage 1: make `typeKey` writable, watch AC2's neighbour fail. Sabotage 2: accept an
      undeclared field key into `data`, watch AC3 fail **naming the key that leaked in**.
- [ ] `test/endpoint/_meta/` green — this writes a tracked model, and
      `history-writes.test.ts` is the check that finds a missing `captureChange`.
- [ ] Both catalogues carry every refusal key.

**Test notes:** AC5 is the allow-list-versus-denylist case from the lane contract: the specification
is the test that a column **which has never existed** is refused. Write it, and sabotage in the
denylist direction.

**Risks / edge cases:** entries are the most connected model in the schema. The risk is scope creep
into blocks and translations. The mitigation is D57.3 as an asserted column set rather than a
promise in a comment.

---

### T57.4a — Dynamic import columns `effort:M` · deps: T57.3 · engine

**Goal / why:** Discovered while building T57.1, and it is a real gap rather than an oversight. An
importer's columns are derived from `exporter.columns` — the STATIC list — so an exporter's
`dynamicColumns` never reach the import side at all. The customer export's `profile:*` columns and
the entry export's per-content-type fields are both invisible to their importers.

**This is a capability two definitions share, not a code path for one**, which is what makes it an
engine change rather than a second engine. Without it, an instance can import a customer's name but
not the questions it asks them, and can import an entry's title but none of its actual content.

**Personas:** 🗄️ Data · 🌐 API · 🧪 QA · 🔒 Security

**Current state:** `defineImporter` resolves `columns` once at module load from
`getExporter(def.exporterKey).columns`. `parseImportFile(bytes, format, importer)` reads
`importer.columns` and `importer.writableColumns`. Nothing is filter-aware, and an import job has no
filters at all. `availableColumns()` on the export side already does the equivalent, validating the
late columns with the same `assertExportColumns` the boot guard runs.

**Target state:** an importer resolves its column set **per job**, from the exporter's dynamic
columns, and `parse-file.ts` is handed that set rather than reading it off the definition.

**Sub-tasks:**

- [ ] `resolveImportColumns(importer, params)` — the static set plus the exporter's dynamic one,
      validated by the same guard `defineImporter` runs at boot.
- [ ] `parseImportFile` takes the resolved columns; the definition stays the fallback.
- [ ] A `params` channel on the import job for the one thing entries need (`typeKey`), and nothing
      more — see AC5.
- [ ] Retrofit `customers.import.ts` so `profile:` columns are written into `User.metadata`.
- [ ] Retrofit `template.ts` (T57.2) so a dynamic importer's template carries them.

**Acceptance Criteria:**

1. Given the customer importer and an instance with two profile fields, then its resolved columns
   carry both, with the same keys, labels and types the export writes.
2. Given a file carrying `profile:vat_number`, when applied, then the value lands in `User.metadata`
   under `vat_number` and **nowhere else** — asserted by reading the JSON back.
3. Given a `profile:` header for a field the instance does not define, then it is still an
   `extraColumn` and still ignored — a late column set is not a looser one.
4. 🔒 Given a dynamic column produced without a `source`, then the resolve **throws**, exactly as the
   export side's `assertExportColumns` does. A dynamic column is a column whose existence is late,
   never whose rules are looser — and this is the seam where a personal column could otherwise arrive
   outside the gate.
5. 🔒 Given an import job carrying `params`, then the only key any definition may read is one it
   declares — an undeclared key is refused at job creation, so `params` cannot become an unvalidated
   request body reaching a definition.
6. Given an importer with no dynamic columns, then `resolveImportColumns` returns exactly
   `definition.columns` and the parse behaves identically — asserted for the price importer, whose
   whole test file must be unaffected.
7. Given a dynamic column the definition marks required, then a file omitting it is refused with the
   column named, on the same rule a static writable column follows.
8. The template endpoint (T57.2) serves a dynamic importer's full column set, and T57.2's AC2 — the
   template re-uploads cleanly — still holds for it.

**Definition of Done:**

- [ ] All ACs covered.
- [ ] 🔒 Sabotage: return the dynamic columns without running the validation, watch AC4 fail naming
      the sourceless column, restore.
- [ ] `test/integration/import-prices.test.ts` unchanged and green — the proof AC6 is real.
- [ ] Announced: this changes `parseImportFile`'s signature, which is engine surface.

**Risks / edge cases:** the `params` channel is the risk. Keep it to declared keys per definition and
refuse the rest, or it becomes a second, unvalidated filter input on the one endpoint that writes
production data from a file.

---

### T57.5 — Redirect import and export `effort:M` · deps: none · #496

**Goal / why:** A site migration arrives as thousands of redirects, and the engine already handles
exactly that shape. Two things it must not do: build a loop, and silently retarget a redirect a human
chose.

**Personas:** 🔒 Security · 🌐 API · 📊 Product

**Current state:** `Redirect` is `global_()` in `scoped-tables.ts:337`, unique on `sourcePath`,
carrying `target`, `targetKind`, `statusCode`, `enabled`, `provenance` (`MANUAL` / `AUTOMATIC`),
`note`, `hitCount`, `createdById`. Routes are `/admin/links/redirects`, gated on `links.*`. The
`links` resource in `catalog.ts:81` declares `[...CRUD]` and **no `export`**. Open-redirect
validation lives in `src/services/seo/redirect-target.ts`.

**Target state:** `seo.redirects` exports and imports.

**Affected files (likely):** `src/services/export/definitions/redirects.export.ts` (new),
`src/services/import/definitions/redirects.import.ts` (new), both registries,
`src/services/authz/catalog.ts` (add `export` to `links`), i18n, tests.

**Sub-tasks:**

- [ ] Exporter: `sourcePath`, `target`, `statusCode`, `enabled`, `provenance`, `note`, plus
      `targetKind` and `hitCount` as **computed** (so `defineImporter` forces them read-only).
- [ ] Importer matching on `sourcePath`; per-row loop and overwrite validation.
- [ ] `catalog.ts`: `links` gains `export`. Announce — shared registry.

**Acceptance Criteria:**

1. Given an unmodified redirect export, when re-imported, then `skip: N`, ledger empty.
2. 🔒 Given a row whose `target` fails `redirect-target.ts`'s validation — protocol-relative,
   backslash, userinfo, tab/newline, percent-encoded, a non-navigable scheme, an off-allow-list host —
   then the row is an **error** carrying the same refusal the save route gives. The **whole**
   open-redirect corpus is driven through the importer, not a sample of it: a validator the import
   path does not call does nothing.
3. 🔒 Given a row whose `sourcePath` equals its own `target`, then it is a row error
   (`transfer.import.redirect.self_loop`).
4. 🔒 Given a file where `/a → /b`, `/b → /c`, `/c → /a`, then the row that **closes** the cycle is a
   row error naming the chain — decided **per row, inside the preview's rolled-back transaction**,
   against the post-import state, not by a pre-pass over the file. A cycle formed jointly by a file
   row and an **existing** redirect is caught by the same rule.
5. 🔒 Given a chain longer than the resolver's hop limit, then the row that exceeds it is refused —
   a chain that resolves to a 404 after eight hops is a loop with extra steps.
6. 🔒 (D57.5) Given a row whose `sourcePath` matches an existing redirect with `provenance: MANUAL`
   and a **different** `target`, then the row is an error naming the existing target, and the
   redirect is unchanged. Given the same with `provenance: AUTOMATIC`, then it is an `update`.
7. Given AC6, then an unmodified round trip is still entirely skips — the refusal cannot break AC1.
8. Given a row whose `statusCode` is not 301 or 302, then a row error.
9. Given a row with `enabled: false`, then the redirect is stored disabled and the resolver serves the
   404 — asserted through the public path, not over the column.
10. Given an import that changes a redirect, then `redirect-cache.ts` is invalidated — a bulk import
    that leaves a stale cache is an import that appears not to have worked.
11. `hitCount` is never written by an import (computed → read-only, enforced at module load).
12. 🔒 An operator with `links.list` but not `links.edit` is 403 on the import; one without
    `links.export` does not see the exporter in the catalogue.

**Definition of Done:**

- [ ] All ACs covered, AC2 driven by the existing open-redirect corpus (reuse the fixture; do not
      write a second one).
- [ ] 🔒 Sabotage: remove the cycle check, watch AC4 fail **on the chain**, restore. Then sabotage
      AC6 by treating `MANUAL` as overwritable and watch it fail naming the existing target — two
      rules that both reject a bad row must be told apart by **which** rule refused.
- [ ] `catalog.ts` change announced to the coordinator on commit.
- [ ] Permission provable: a test **builds** an operator holding `links.export` and runs the export.

**Test notes:** AC4's "existing redirect + file row" case is the one a file-level pre-pass cannot see,
and it is why the validation is per-row inside the transaction.

**Risks / edge cases:** `Redirect` has no `organizationId`. A redirect is instance-wide — say so in
the definition rather than letting a reader assume an organisation narrowing that is not there.

---

### T57.6 — JSON and JSONL formats `effort:M` · deps: none · #377

**Goal / why:** A migration through a spreadsheet loses data: an id becomes `1.00E+15`, a postcode
`007` becomes `7`, a date is guessed into another century. JSON carries the type the exporter
declared. This is a correctness feature (see _What the wider practice says_).

**Personas:** 🌐 API · 🗄️ Data · 🔒 Security · 🧪 QA

**Current state:** `EXPORT_FORMATS = ["csv","xlsx"]`; `SPREADSHEET_ENCODINGS` maps two formats;
`createSpreadsheetWriter` branches to `CsvWriter` / `XlsxWriter`. Prisma `TransferFormat` has `CSV`
and `XLSX`. `parse-file.ts` reads CSV and XLSX.

**Target state:** `jsonl` and `json` export; `jsonl` import (D57.6).

**Affected files (likely):** `src/lib/spreadsheet/jsonl-writer.ts`, `json-writer.ts`,
`jsonl-reader.ts` (new), `index.ts`, `src/services/export/types.ts`,
`src/services/import/parse-file.ts`, `src/models/{export,import}/*.schemas.ts`,
`prisma/schema.prisma` + migration `20260903500000_m57_transfer_json_formats`,
`docs/api-versioning.md`.

**Sub-tasks:**

- [ ] `JsonlWriter` satisfying `SpreadsheetWriter` — awaited writes, so backpressure survives.
- [ ] `JsonWriter` — a streamed array (`[`, rows, `]`), never a buffered `JSON.stringify`.
- [ ] Typed cells: the writer receives `ExportColumn` types so `text` stays a string and `money`
      stays an integer.
- [ ] `JsonlReader` for the import half.
- [ ] Prisma enum + migration; response-enum additions; **`breaking-change` label** and the
      `docs/api-versioning.md` entry.

**Acceptance Criteria:**

1. Given the same export in `csv` and `jsonl`, then every cell carries the **same value**; they differ
   only in encoding — the `index.ts` AC2 property, extended to the new writers.
2. Given a `text` column whose value is `007`, then the JSONL line carries the **string** `"007"`,
   and the CSV carries `007` — and a round trip through JSONL returns `007` while a round trip
   through a spreadsheet-aware reader need not. **This is the AC the task exists for.**
3. Given a `money` column, then the JSONL value is a JSON **number** of integer minor units, and the
   row carries its currency column beside it.
4. Given an `integer` column of `999999777555335`, then the JSONL line carries the exact integer.
5. Given a `date` column, then an ISO-8601 **string**, never a JSON number.
6. Given a `boolean` column, then `true`/`false`, not `"TRUE"`.
7. Given a null/absent cell, then `null` — and re-importing `null` clears the value rather than
   storing the four characters `null`.
8. Given the JSONL file, then every line is a valid JSON **object** keyed by column **key** (not
   label), the file ends with `\n`, has no BOM, and is UTF-8 — the three rules the specification
   states.
9. Given a 5,000-row JSONL export, then `peakRowsHeld` equals the batch size — the new writers do not
   buffer.
10. Given a JSON-array export of 5,000 rows, then the same holds: the array is streamed, and the
    process's peak heap does not scale with the row count.
11. Given a JSONL upload, then `parse-file.ts` maps it by key, applies the same coercion, and reports
    `extraColumns` / `missingOptional` exactly as a CSV would.
12. 🔒 Given a JSONL upload with a 50 MB single line, then it is refused by a line-length bound
    **before** parsing — the same posture `csv-reader.ts` already takes, and the reason it has limits.
13. 🔒 Given a JSONL upload whose line is `[1,2,3]` or `"a string"` or `null`, then it is refused: a
    row is an object.
14. 🔒 Given a JSONL upload containing a `__proto__` or `constructor` key, then it is not assigned
    onto anything — asserted, not assumed.
15. Given `format=json` on the import endpoint, then a 400 naming the format (D57.6), with the
    reason.
16. Given the OpenAPI document, then `format`/`formats` response enums carry the new values, the MR
    carries the `breaking-change` label, and `docs/api-versioning.md` has a **verified** entry.
17. The default format is unchanged. An existing client that omits `format` gets exactly what it got
    before.

**Definition of Done:**

- [ ] All ACs covered; AC2 and AC4 written as explicit round trips.
- [ ] 🔒 Sabotage: coerce `text` cells with `Number()` in the JSONL writer, watch AC2 fail showing
      `7` where `"007"` was expected, restore.
- [ ] Migration SQL read before committing. Enum additions to a Postgres enum are additive; confirm
      the generated SQL says so.
- [ ] `docs/api-versioning.md` entry verified against the generated schema, not copied from here.
- [ ] Announced to the coordinator as a **breaking-change-gated** MR.

**Risks / edge cases:** `xlsx-writer.ts`'s `safeSheetName` has no analogue here; do not invent one.
The formula-guard (`neutralise`) is a **CSV/XLSX** concern — a JSON string is never interpreted as a
formula, so neutralising it would corrupt the value. Assert that JSONL carries the raw value and CSV
carries the neutralised one, and say why.

---

### T57.7 — Column-set presets per exporter `effort:M` · deps: none · #376

**Goal / why:** An operator who needs the same three columns every week should not re-pick them from
forty. Small, and it is the thing T57.10 stores as "what this schedule delivers".

**Personas:** 🔒 Security · 🗄️ Data · 🎨 Admin experience · 🌐 API

**Current state:** `POST /admin/exports/` takes `columns?: string[]`; omitting it means "what this
caller may take". Nothing is saved. `SavedView` is the nearest precedent: owner-scoped,
`@@unique([ownerId, resource, name])`, `scope: PRIVATE|…`, and `global_()` in `scoped-tables.ts:424`.

**Target state:** a new `ExportColumnPreset` model and CRUD endpoints; `POST /admin/exports/` accepts
`presetId`.

**Affected files (likely):** `prisma/schema.prisma` + migration
`20260903501000_m57_export_column_presets`, `src/repositories/transfer/…`,
`src/services/export/presets.ts`, routes/controllers/schemas, `personal-data.ts`,
`scoped-tables.ts`, `retention/policy.ts`, `organization-leakage-matrix.test.ts`,
`test/integration/export-bundle.test.ts`, `scripts/endpoint-inventory/bundle-map.ts` (bundle
`T30.155`).

**Sub-tasks:**

- [ ] Model: `ownerId`, `exporterKey`, `name`, `columnKeys Json`, `@@unique([ownerId, exporterKey, name])`.
- [ ] The **full registry checklist**, including the export-bundle's two directions.
- [ ] `presetId` on the create-export body; resolve to `columns` **before** the gate runs.
- [ ] New bundle `T30.155`.

**Acceptance Criteria:**

1. Given a preset naming three columns, when an export cites it, then the file carries exactly those
   three, in the **exporter's** order (not the preset's) — one file order, always.
2. 🔒 (D57.7) Given a preset naming a personal column, when an operator without
   `<entity>.personal.export` cites it, then the request is **refused** — identical to naming the
   column by hand. Never silently narrowed to the impersonal subset.
3. 🔒 Given the same preset cited by an operator who **does** hold the permission but supplies no
   `reason`, then refused: a preset is not a way to skip the reason a disclosure requires.
4. 🔒 Given a preset owned by another operator, then it is not readable, not citable, and its
   existence is not disclosed — 404, not 403.
5. Given a preset naming a column the exporter has since dropped, then citing it is refused naming
   the stale column — a preset is a claim about the exporter, and a silently-narrowed one hands back
   a file missing what was asked for.
6. Given `presetId` **and** `columns` in one request, then refused: two answers to one question.
7. Given a preset for exporter A cited on an export of exporter B, then refused.
8. Given a preset with an empty column list, then the write is refused at creation — an empty file is
   not a smaller export.
9. Given the recorded `TransferJob`, then `columnKeys` holds the **resolved** list, not the preset id
   — the same reasoning `filters` already carries for saved views.
10. 🔒 `ExportColumnPreset` is registered in `personal-data.ts`, `scoped-tables.ts`,
    `retention/policy.ts`; if `scopingColumns()` yields it, a row **factory** exists in
    `organization-leakage-matrix.test.ts`; and its export-bundle obligation is met **in the
    direction its classification requires** — the entry AND the rendering AND a case asserting the
    rows appear.
11. Endpoints declare rate-limit tiers; none is metered.
12. A deleted owner takes their presets (cascade), and a deleted preset does not affect a job that
    already resolved it.

**Definition of Done:**

- [ ] All ACs covered.
- [ ] 🔒 Sabotage: resolve the preset **after** the personal-column gate instead of before, watch AC2
      fail, restore. This is the ordering bug the whole task is shaped to avoid.
- [ ] Model-gate block (10 files) green, run **per model**.
- [ ] Migration SQL read before committing; timestamp inside `20260903500000`–`20260903509999`.
- [ ] Inventory + bundle map regenerated.

**Risks / edge cases:** `SavedView`'s `scope: PRIVATE|SHARED` is tempting to copy. Decide
deliberately whether a preset can be shared; if it can, AC4 becomes "not readable unless shared", and
AC2 becomes **more** important, not less.

---

### T57.8 — Export as a saved-view action `effort:S` · deps: T57.7 · #375

**Goal / why:** "Export this view" from the grid. M42 anticipated it — `TransferJob.filters`'
comment already says the resolved filters are recorded "after a saved view is dereferenced, not
before".

**Personas:** 🔒 Security · 🎨 Admin experience · 🌐 API

**Current state:** `SavedView` holds `query Json` per `resource`; nothing connects it to an export.
Note: `SavedView` is `global_()` — instance-wide, keyed by owner. The brief's caution about
`OrganizationSetting`'s absent overlay (#674) applies: **saved views are not per-organisation**, and
this task states that rather than assuming either way.

**Target state:** `POST /admin/exports/` accepts `savedViewId`; its query becomes the export's
filters.

**Affected files (likely):** `src/services/export/export.service.ts`,
`src/models/export/export.schemas.ts`, `src/services/admin/admin-resources.ts` (read-only),
`test/integration/export-saved-view.test.ts` (new).

**Acceptance Criteria:**

1. Given a saved view whose query is a valid filter set for the exporter, then the export runs with
   those filters and `TransferJob.filters` records the **resolved** values, not the view id.
2. Given the view is edited after the export ran, then the job's recorded filters are unchanged.
3. 🔒 (D57.8) Given a `SHARED` view owned by another operator, then the export runs under the
   **requester's** scope: rows the requester could not have listed do not appear, asserted by row
   identity.
4. 🔒 Given a `PRIVATE` view owned by another operator, then 404.
5. Given a view whose `resource` does not match the exporter's entity, then refused naming both.
6. Given a view whose query contains a filter the exporter does not declare, then refused naming the
   filter — the exporter's `filterSchema` is the authority, and a saved view is not a way past it.
7. Given `savedViewId` **and** `filters` in one request, then refused.
8. Given `savedViewId` and `presetId` together, then both apply — they answer different questions
   (which rows, which columns).
9. The endpoint is already metered; the count does not move.

**Definition of Done:**

- [ ] All ACs covered; AC3 asserted by identity, and the premise asserted first (the view really is
      another owner's, and really is `SHARED`) so the test cannot pass vacuously.
- [ ] 🔒 Sabotage: resolve the scope from the view's owner instead of the requester, watch AC3 fail
      naming a leaked row, restore.

**Risks / edge cases:** `SavedView.query` is free JSON written by an older feature. Coerce it through
the exporter's `filterSchema` with the same `coerceSchemaValue` the request path uses — do not trust
it because it is stored.

---

### T57.9 — Import preview: the resolved price effect `effort:M` · deps: none · #673

**Goal / why:** M42's own honest debt. Its AC asked the preview to show what a buyer would be charged;
what shipped shows what the stored `EntryPrice` row will become.

**🔴 D57.1 — the coordinator's reading is overturned, deliberately.** The framing offered was: _an
import preview is about what will be written, not what a buyer will be charged._ That is right about
the **engine** and wrong about the **operator**. An operator repricing a catalogue is answering "what
will the shop charge on Monday", and "the stored figure will become 50.00" is not that answer when a
campaign will keep charging 42.00. The risk the AC named — an operator actively misled by an
approximation — is real, and the answer is not to withhold the figure. It is to **stop approximating**:
resolve with the real resolver, in named contexts, bounded, and label every one.

**Why M42 could not do it, stated so the next reader does not conclude it was declined on
principle:** `PreviewRow` describes **one row's action**, and a resolved effect is one row × N buyer
contexts. There was no shape to put the answer in. **That is a shape problem, not a pricing problem**
— which is exactly why the fix is one optional hook and a bounded, labelled context list, and not a
pricing engine.

**The reason this is now cheap, and was not in M42:** `resolvePrice`
(`src/services/catalog/price-resolver.ts:158`) is **pure**. It takes the authored rows the caller
already loaded plus a `PriceContext`, and returns a `ResolvedPrice`. There is no second engine to
build — there is a function to call, inside the transaction the preview already rolls back, where the
post-import rows are already visible. **No new resolver is written. M55 and this lane use the same
one.**

**Personas:** 🔒 Security · 📊 Product · 🎨 Admin experience · 🧪 QA

**Current state:** `previewImport` runs each row's real `apply` inside an unconditional rollback and
records `action` per row. `PreviewSummary` has counts, bounded samples, `extraColumns`,
`missingOptional`, `totalRows`. `test/integration/import-prices.test.ts:364` is an
`it.skip`ped placeholder — a _marker_, not a written specification. This task writes the real test.

**Target state:** an **opt-in, definition-owned** preview effect. The engine gains one hook; the
prices importer implements it. Nothing else changes.

**Affected files (likely):** `src/services/import/types.ts` (a `previewEffect?` hook),
`src/services/import/preview.ts`, `src/services/import/definitions/prices.import.ts`,
`src/models/import/import.schemas.ts`, `src/i18n/messages/{en,fa}/transfer.ts`,
`test/integration/import-prices.test.ts`.

**Sub-tasks:**

- [ ] `ImporterDefinition.previewEffect?(sampledRows, context) => Promise<PreviewEffect>` — optional,
      so every other importer is unaffected.
- [ ] Called **inside** the rolled-back transaction, **after** every row's `apply`.
- [ ] `PreviewEffect` = a list of labelled contexts and, per sampled row, before/after resolved
      amounts with the `PriceSource` and any campaign key.
- [ ] Bound the contexts and the rows.

**Acceptance Criteria:**

1. 🔴 Given a product whose stored price will become 50.00 but whose resolved price stays 42.00
   because a live campaign overrides it, when the file is previewed, then the response carries a
   resolved effect showing **42.00**, its `source`, and the campaign that produced it — beside, not
   instead of, the stored before/after. **This is the AC M42 could not meet.**
2. Given the same, then the stored figures are still present and unchanged in shape — no existing
   field moves, and no existing client breaks.
3. Given the resolution, then it runs against the **post-import** state: the resolved figure reflects
   the new `EntryPrice` row, not the current one. Asserted by a case where the two differ.
4. 🔒 Given the preview, then **nothing is written** — the effect resolution reads only. Asserted with
   a `sum(xmin)` + `count(*)` snapshot (`test/helpers/db-snapshot.ts`, now on `main`), and by naming
   the specific rows the resolution touches.
5. Given contexts, then each is **labelled** — the default currency, each active price list, each
   customer group with a live campaign — and the operator can tell which figure belongs to whom. A
   single unlabelled number is refused by the test.
6. Given more contexts than the bound, then the effect reports the bound and says how many were
   omitted — a truncation that does not say it truncated is worse than none.
7. Given a file of 10,000 rows, then the effect is computed for the **sampled** rows only
   (`PREVIEW_SAMPLE_SIZE`), and the query count is bounded by contexts × sample, not by row count —
   asserted by counting queries.
8. Given an importer with no `previewEffect`, then `PreviewSummary` is byte-identical to today's —
   asserted **on the serialised bytes**, not by comparing shapes, for the customers importer. A shape
   comparison passes an implementation that adds an always-`undefined` key; the bytes do not. **And
   the corpus is asserted before the verdict**: the test pins WHICH importers it compared and fails
   if that set shrinks, because a byte comparison over zero importers is byte-identical too. (M56's
   retention guard, same shape — a guard that measures nothing must say so rather than pass.)
9. Given `pricing_enabled: false` for the type, then the effect reports "not for sale" rather than
   zero — `resolvePrice` returns `null` and a caller must never read that as 0.
10. Given a converted (approximate) price, then it is marked approximate in the effect — a
    conversion is a display courtesy, not an offer (D29.3), and an import preview must not present it
    as one.
11. 🔒 Given the resolution reads `EntryPrice` and `Entry` through `context.tx`, then the
    organisation-scope registry's stricter rule is satisfied: the read is narrowed, and the narrowing
    is one the registry can see. If it must be exempted, the exemption carries a reason.
12. The skipped test at `import-prices.test.ts:364` is **replaced** by the real one, not un-skipped
    around a placeholder.

**Definition of Done:**

- [ ] All ACs covered; AC1 is the specification and is written first, watched fail, then made pass.
- [ ] 🔒 Sabotage 1: resolve **before** the apply, watch AC3 fail showing the pre-import figure.
      Sabotage 2: return the stored figure as the resolved one, watch AC1 fail showing 50.00 where
      42.00 was expected. Two sabotages because two different wrong answers both look plausible.
- [ ] `organization-scope-reads.test.ts` green, and the corpus **includes** the new file — asserted,
      not assumed (a rule that never opens a file reports nothing about it).
- [ ] Coordinator informed that no second resolver was written.

**Risks / edge cases:** the temptation is a cross-product of every context. The bound is the design,
not a limitation — say so in the code.

---

### T57.10 — Scheduled recurring exports to an external destination `effort:L` · deps: T57.7 · #370

**Goal / why:** The largest disclosure surface in the system: files leaving the building, on a
schedule, unattended. It is last for that reason, and it is built from `ReportSchedule`'s shape rather
than a new one.

**Personas:** 🔒 Security (throughout) · 🗄️ Data · 🌐 API · 📊 Product

**Current state:** `ReportSchedule` / `ReportScheduleRecipient` / `ReportScheduleRun` deliver a report
to **in-system recipients**, re-checking the creator's authority and recording `disabledAt` /
`disabledReason` when it lapses. Nothing delivers anywhere outside. `encryptSecret` /
`decryptSecret` (`src/lib/crypto/secret-box.ts`) and `ensureDbSecret` are the credential mechanism.
`@aws-sdk/client-s3` is already a dependency; `src/lib/storage/s3-storage.ts` already speaks it.

**Target state:** `ExportDestination` (credentials sealed) + `ExportSchedule` + `ExportScheduleRun`,
one S3-compatible driver behind an interface (D57.9).

**Affected files (likely):** `prisma/schema.prisma` + migration
`20260903502000_m57_export_destinations_and_schedules`,
`src/services/export/destinations/{types,s3,registry}.ts`,
`src/services/export/schedule.service.ts`, `src/lib/queue/workers/export-schedule.worker.ts`,
`src/lib/queue/queue-names.ts`, `src/lib/queue/worker.ts`, `test/helpers/queue-mocks.ts`
(**two** entries — the queue AND its `schedule*`), routes/controllers/schemas, `catalog.ts` (a new
`export_destinations` resource), all four privacy/retention registries, bundles `T30.156`–`T30.157`.

**Sub-tasks:**

- [ ] `ExportDestination`: `kind`, `label`, `endpoint`, `bucket`, `pathPrefix`,
      `credentialsSealed String` (secret-box), `createdById`.
- [ ] `ExportSchedule`: exporter key, filters, `presetId`, format, cadence + `sendAtMinute` +
      `dayOfWeek`/`dayOfMonth`, `signature`, `nextRunAt`, `isEnabled`, `disabledAt`,
      `disabledReason`, `includesPersonal`, `reason`, `createdById`, `destinationId`.
- [ ] `ExportScheduleRun`: `dueAt`, status, `transferJobId`, bytes, reason.
- [ ] Driver interface + S3 driver + a test driver.
- [ ] Sweep worker on the `ReportSchedule` pattern; kill switch.

**Acceptance Criteria:**

1. 🔒 Credentials are **never** readable back: the API returns a fingerprint, never the secret;
   `credentialsSealed` is ciphertext at rest; no env var carries a destination credential — asserted
   by a test that greps the config schema for the absence.
2. 🔒 (D57.10) Given the creator loses the exporter's base permission, when the schedule next fires,
   then it does **not** run: it is disabled with `disabledReason`, and an admin notification is sent.
   A schedule that simply goes quiet is the failure this column exists to prevent.
3. 🔒 Given the creator loses `<entity>.personal.export` while the schedule includes personal
   columns, then the same — it is **not** silently narrowed to the impersonal subset, because an
   operator who believes the nightly file carries addresses and it does not will act on incomplete
   data. This is D42.4's split surviving the convenience.
4. 🔒 Given a schedule that includes personal columns, then `reason` is required at creation, is
   recorded on every generated `TransferJob`, and appears in the audit entry for every run.
5. 🔒 Given an `http://` endpoint on a destination, then the write is refused: TLS in transit is
   required and cannot be waived. Given an endpoint that resolves to a private/link-local address,
   then refused — a scheduled export is an SSRF primitive with a cron behind it.
6. 🔒 Given an operator without `export_destinations.edit`, then they cannot create, edit or delete a
   destination, and cannot point an existing schedule at a different one. Changing a destination's
   bucket, endpoint or path prefix writes an audit entry naming both values.
7. Given two identical schedules, then the second is refused naming the first — the
   `@@unique([organizationId, signature])` mechanism, so a duplicate is not two identical nightly
   files that look like a bug in the sender.
8. Given a run, then it produces a real `TransferJob` through the **same** service a manual export
   uses, gated by the **same** `gate.ts` — there is no second export path.
9. Given a destination that is unreachable, then the run is `FAILED` with an operator-readable
   reason, the schedule is **not** disabled (a network failure is not a permission failure), and it is
   retried on the next firing. After a configured number of consecutive failures, an admin
   notification.
10. Given a run, then the generated file's retention is unchanged: the local copy is purged on the
    usual schedule whether or not the upload succeeded.
11. Given the kill switch off, then no schedule fires and the reason is visible — not silent.
12. `dueAt` is unique per schedule, so a sweep that runs twice delivers once — enforced by the unique
    index and by **catching the violation**, not by a prior read. Tested by the staged-transaction
    recipe: an open transaction holds the row uncommitted, the guard's own insert blocks on the
    index, the holder commits, the blocked insert fails `P2002` and the catch is what makes it a
    duplicate.
13. Times are minutes past midnight **in the reporting timezone**, matching `ReportSchedule` — a
    schedule that fires in UTC delivers a window bounded in one zone at a time chosen in another.
14. `queue-mocks.ts` carries **two** entries for the new queue; `conventions.test.ts` green.
15. If a "run now" endpoint ships, it is in `METERED_ENDPOINTS` with a reason and the pinned count
    moves from 19 to 20 — **reported with both values**. If it does not ship, the count is unmoved and
    that is stated.
16. All four registries carry the three new models, with the export-bundle obligation met in the
    direction each classification requires.

**Definition of Done:**

- [ ] All ACs covered; AC2, AC3, AC5 and AC12 each sabotaged and the failure recorded.
- [ ] 🔒 Sabotage for AC3: narrow instead of disabling, and confirm the test fails on the **absence of
      the personal columns in the delivered file**, not merely on a flag.
- [ ] SFTP is **declared** in the driver interface's doc comment as the second driver and is not
      implemented; no new dependency is added.
- [ ] Migration SQL read; timestamps inside the allocated block.
- [ ] Coordinator told which registries and which pinned counts moved.

**Test notes:** the driver interface gets a test driver that records what it was handed. Never reach a
real bucket from a test.

**Risks / edge cases:** this is the task most likely to overrun. If it does, ship
`ExportDestination` + the driver interface + the manual "deliver this finished job to a destination"
path, and defer the **cadence** half with the deferral stated plainly in the MR. Half of this, honest,
is worth more than all of it, rushed, on this surface.

---

### T57.11 — Scaffolding commands `effort:S` · deps: T57.1, T57.3, T57.5 · #374

**Goal / why:** Worth having now that there are six exporters and four importers, and not before. The
purpose is not typing speed — it is that the seventh definition is written from a template carrying
the guards' reasoning, rather than copy-pasted from whichever file was open.

**Personas:** 🎨 Admin experience (developer) · 🧪 QA

**Current state:** none. A new definition is written by copying `prices.import.ts`.

**Target state:** `npm run make:exporter -- <key>` and `npm run make:importer -- <key>`.

**Affected files (likely):** `scripts/make-definition.mjs` (new), `package.json`,
`test/unit/make-definition.test.ts` (new).

**Acceptance Criteria:**

1. Given a key, then a definition file is written at the conventional path with the conventional
   name, and the file **passes `defineExporter` / `defineImporter`'s boot guards** as generated —
   asserted by importing the generated file in a test, not by eyeballing it.
2. Given an importer scaffold, then it names its `exporterKey`, declares a `match` rule with at least
   one column, and marks every `computed` column of that exporter read-only — the three things
   `define.ts` refuses a definition for.
3. Given an existing file at the target path, then the command **refuses** rather than overwriting.
4. Given a key that is not dotted snake_case, then it refuses naming the pattern.
5. The command does **not** edit `registry.ts`; it prints the one line to add. Editing a registry from
   a script is how two lanes conflict in a file neither read.
6. The generated file passes `lint`, `format:check` and `typecheck` unchanged — asserted by running
   them over the generated output in the test.

**Definition of Done:**

- [ ] All ACs covered; AC1 and AC6 are the ones that make this worth having.
- [ ] The template carries the _reasons_, not only the shape — a scaffold that omits why a column is
      read-only teaches the next author nothing.

**Risks / edge cases:** a scaffold that drifts from the real definitions is worse than none. AC1
prevents it structurally.

---

## Candidate ideas (pending owner approval — NOT in scope)

- **IDEA-57.1: A non-fatal `notices` channel, in BOTH directions.** The engine has _error_ and
  _silence_ and nothing between, so anything worth telling an operator that is not a refusal has
  nowhere to go. Three separate cases want it:
  - **Import.** T57.5 has to express "this changes something a human chose" — a redirect whose
    target an import is about to move. Today that is either a refusal or nothing.
  - **Export.** The entry export omits five field types by design (D57.14). The RULE is published —
    `entriesExport.description` names all five and `GET /admin/exports/` serves it, so an operator
    reads it before running one — but the per-run FACT is not: _"3 of this type's 11 fields were
    dropped: Photos, Hero image, Sections"_. A published rule is not a blind spot; an unpublished
    fact is an upgrade worth having.
  - **Preview.** The same category would carry "this row matched on a column you did not intend".

  **The import side already has the shape** — `ParsedFile` carries `extraColumns` and
  `missingOptional`, which are exactly non-fatal notices with a narrower name. **The export side has
  no home for it at all**: `TransferJob` has `filters`, `columnKeys` and `errorDetail`, and this is
  none of them. So the work is one channel designed for both directions from the start, not a sixth
  JSON column added for the one exporter that happened to motivate it. · effort M · would have made
  D57.5 unnecessary · deliberately NOT taken into M57 (coordinator, 2026-09-02): the safety property
  already holds, so this is an upgrade rather than a gap, and a cross-direction channel deserves to
  be designed rather than retrofitted under a twelfth task.

- **IDEA-57.2: Import an export's _failure report_ directly.** The report is the operator's file plus
  one column; accepting it back with that column ignored closes the correct-and-re-upload loop
  entirely. · effort S.
- **IDEA-57.3: A dry-run destination.** For #370: deliver to a local object key and show the operator
  exactly the bytes that would have left the building, before the first real upload. · effort S ·
  🔒 the cheapest possible guard against the largest disclosure surface.
- **IDEA-57.4: `Entry.data` field-level import diffing.** T57.4 reports an entry as "update"; which
  _field_ changed lives only in `ChangeRecord`. Surfacing it in the preview would make a
  thousand-row content migration reviewable. · effort M.
- **IDEA-57.5: A `personal-columns` reason vocabulary.** `reason` is free text on every disclosure.
  A short catalogued list plus free text would make "why was this taken" answerable in aggregate. ·
  effort S · Art. 5(2) accountability.
- **IDEA-57.6: A customers-READ capability.** `users.list`, `users.export` and `users.edit` are all
  reachable only through `users:manage`, so no role can read the customer list without also being
  able to import into it. The customer importer's WRITE permission makes a separation that is real
  in `catalog.ts` and **not expressible in any role that exists** — found by T57.4a, when the test
  asserting it would not compile. · effort S · the same class as the do-milestone rule "prove an
  operator can actually HOLD it". **Filed as #690** at the coordinator's request — the evidence
  (a test that would not compile) is the kind nobody reconstructs six months later.

### D57.16 — `parentSlug` is read-only on the entry importer

Moving an entry in the tree is a structural act with its own cycle rules
(`entry-hierarchy.service.ts`), and **a spreadsheet could form a cycle across two rows that are each
individually fine** — row-at-a-time validation cannot see that, so a per-row importer is the wrong
shape to allow it. Decided in the worktree with the coordinator's agreement (2026-09-03).

### D57.17 — the entry importer shares the RULE and varies the CONNECTION

Every entry write path goes through the global `prisma` client, and the import preview applies rows
inside a transaction that is unconditionally rolled back, so calling `createEntryForAdmin`,
`syncEntryTerms` or `syncEntryReferences` from `apply` would write outside the rollback.
`replaceEdgesForEntry` opens its own `prisma.$transaction([...])`, which makes it a second
connection rather than merely an early write.

Coordinator's call (2026-09-03), from three options: **not** a second reconciliation inside the
importer, and **not** a repo-wide transaction-aware refactor of the entry write path. Instead the
pure deciders — `collectDesiredTermIds`, `referenceEdgesFrom` — are exported and shared, and
`replaceEdgesForEntry` takes an optional client. **`$transaction` does not exist on an interactive
transaction client**, so the array form collapses into sequential awaits on the supplied client;
the caller's transaction already provides the atomicity it was buying. Making the whole entry write
path transaction-aware remains the right general fix and deserves its own milestone.

## Risks & open questions

1. **T57.10 is the schedule risk.** If anything overruns, it is this. The deferral plan is written
   into its DoD rather than improvised.
2. **T57.4 is the scope risk.** Entries touch everything; D57.3 is the fence and AC5 is the test that
   the fence is real.
3. **#377's breaking-change gate** needs the `breaking-change` label and a durable record. Named
   here so it is not discovered at the pipeline.
4. **Settled (coordinator, 2026-09-02): presets are PRIVATE only.** The asymmetry decides it —
   adding a visibility field later is additive, and taking sharing away once presets are shared is
   breaking and unkind. T57.7 ships the smaller surface and AC4 stands as written.
5. **Settled (coordinator, 2026-09-02): D57.5 stands for this milestone.** Same asymmetry, sharper:
   relaxing a refusal later is additive, and a bulk retarget of hand-made redirects is not
   recoverable from the import that did it. `provenance: MANUAL` means a person deliberately made
   that row, and the importer's job is not to have an opinion about whether they still want it.
   Naming the existing target in the refusal is what lets the operator decide.

   The owner will be asked separately whether **bulk retarget is intended use**. If it is, the answer
   is IDEA-57.1's non-fatal notice category behind an explicit opt-in — never a softened default.
