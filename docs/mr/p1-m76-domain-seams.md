# P1 — M76: domain seams and extension points

Branch `p1/m76-domain-seams`, stacked on `p1/m73-m74-data-release` (!292) while that merge request
waits for T73.6's squash, and rebased onto `main` once it is merged. One commit per task.

**Why now, before 1.0.** M76's entry criteria are "1.0.0 released (M75), or the owner decides to
pull this earlier". M75 cannot start: its own entry criteria are the owner's 1.0 scope decision
(OD11), M69–M74 merged, and #535. The owner gave permission on 2026-09-30 to start the next
milestone, and M76 is the only one whose dependency (M72) is merged. The seams are additive, so
their order relative to 1.0 changes no task (the breakdown says so).

## Progress

| Task  | Issue | Commit                  | State        |
| ----- | ----- | ----------------------- | ------------ |
| T76.1 | #1237 | `a6927896` · `7d345ce0` | done         |
| T76.2 | #1238 | by family, below        | done: 0 left |
| T76.4 | #1240 | `66fcf0a2`              | done         |
| T76.6 | #1242 | `347a71ed`              | done         |
| T76.5 | #1241 | eight, below            | done         |
| T76.8 | #1244 | `e25addcd`              | done         |
| —     | #1309 | lane D, below           | done         |
| —     | #1301 | lane D, below           | done         |
| —     | #1305 | lane D, below           | done         |
| —     | #1302 | `f7c5831a`              | done         |

## T76.1 — dependency-cruiser in the gate, with a ratchet (#1237)

**Research first** (the breakdown's "What the wider practice says", extended at this task):
dependency-cruiser separates `type-only` imports and can exclude them from a cycle rule
(`viaOnly.dependencyTypesNot`); its own `--baseline` is a list of known violations, not a count;
ESLint's `import/no-cycle` is the slow route at this size, and a per-file ESLint wrapper around
dependency-cruiser is slow for the same reason. What ESLint has and a gate step lacks is the red
line in the editor: not taken for now.

**Measured** (the M73–M74 tree): 1 711 source files; the graph in 3.1 s (AC5: under 20).

| What                             | Count                                           |
| -------------------------------- | ----------------------------------------------- |
| Runtime cycles (value imports)   | 10, over 45 files, the largest 10               |
| The same, counting `import type` | 10, over 182 files, the largest 144 (AC3's why) |
| Kernel → module imports          | 205, value and type                             |
| Module → module-internal imports | 88 (no module has a public entry yet)           |

- The largest runtime cycle is the composition: `modules/index.ts`, the kernel's and commerce's
  manifests, six workers and `features/scheduled-runs.ts`, closed by the dynamic
  `import("../../modules/index.js")` there.
- The second is the report's settings → commerce edge: `settings/commerce-settings.ts` →
  `commerce/sale-rules/resolve.ts` → `features/feature-flags.service.ts` → `notifications/notify.ts`
  → `repositories/user/user.repository.ts` → `privacy/erasure.service.ts` → back.

**Decisions** (the breakdown's D76.1 and D76.2):

- **Ownership** is D70.1's table as folder names (`scripts/deps/owners.ts`), plus what the manifests
  import: a file only one module's manifest imports is that module's contribution wherever it
  lives (`coupons.bulk.ts` in `services/admin-bulk/`), and a file in a folder that holds every
  unit's files takes the one owner of its importers. Inferring from imports alone misfiles
  `services/content` (the kernel imports it); a path list alone misfiles the contributions.
- **The ratchet is by member** (`scripts/deps/ratchet.json`): a new member fails by name, a member
  the tree lost fails until `--tighten` writes it down, `--tighten` refuses to write anything up,
  and against the merge base's ratchet an entry added by hand fails (AC4). The page is
  `docs/module-boundaries.md` (AC1), generated: `docs/modules.md` is held under 250 lines.
- `deps:check` is a static gate step on every pipeline; it fetches the merge base itself when the
  clone is shallow, and says so when it cannot.

**Verified** — the targeted suite (`test/unit test/contract test/endpoint/_meta`: 340 files, 3 633
tests) green; `deps:check` green in 3.1 s; the new tests are `deps-cruise` (dependency-cruiser on a
fixture of four files), `deps-measure` and `deps-ratchet` (24 tests).

**Sabotage** (on the committed tree, each restored with `git checkout --` and `sha256sum -c`):

| Broken                                                                     | What went red                                                                                            |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `services/audit/audit.service.ts` imports `commerce/sale-rules/resolve.ts` | `deps:check`: "a kernel → module import is new", naming the edge, and the file newly in a runtime cycle  |
| The same, with the edge written into `ratchet.json` by hand                | `deps:check --base HEAD`: "a kernel → module import was added to the ratchet", and the page stale        |
| `measure.ts` counts `import type` edges as runtime edges                   | `deps:check`: the largest cycle grew from 10 to 144 files; two tests in `deps-cruise` and `deps-measure` |

**Found at T76.2** (`7d345ce0`): two of the 205 kernel → module imports were the measurement's own.
The mixed-folder step gives a file the one owner of its importers, and the kernel's files have no
owner until the last step, so the vote saw only the modules: `repositories/admin/saved-view.repository.ts`,
shared by the kernel's export filters and commerce's coupon rulebook, was filed under commerce. An
importer outside the mixed folders now counts as the kernel's (202 after the fix, nothing else
moved), and a test pins the case.

## T76.2 — kernel → module edges inverted (#1238), first family

The file the breakdown names, `services/settings/commerce-settings.ts`, held two owners' readers.
The legal identity and the fiscal retention period read the `legal` group, which `settingOwner`
gives to the kernel; the rest reads commerce's sale rules and the `commerce` group. So:

- `e295a0ea` splits the kernel's half into `services/settings/legal-settings.ts`. The erasure path
  stops reaching the sale-rule resolver, which takes four files out of the runtime cycles (45 → 41).
  The retention comment loses the client's market (reworded as `setting-specs.ts` already words it).
- `dafff8d5` moves the rest to `services/commerce/commerce-settings.ts`, a pure move (99% similar,
  `git log --follow` continuous, AC3): 205 → 204.

The overlay guard's rule "every module that declares settings keys resolves" was scoped to the
settings folder, so the move would have taken the file out of the rule with the rule still green.
It now reaches any `*-settings.ts` file too. Sabotaged on the committed tree: the moved reader stops
resolving → red under the new scope, and green under the old one.

The other 202 imports are six families, most of them designs rather than moves (D76.3 in the
breakdown, with the counts). The largest, the registries' first-party lists (62), has its design
written as D76.4: the answer where nothing is composed becomes the entry point's to install, and a
registry's order is declared where a response shows it.

## T76.2 — the registries' first-party lists (D76.4), the back office's six

| Commit     | What                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------- |
| `875a320e` | each unit's light half (`unit.ts`) and `first-party-units.ts`, a second composition root |
| `1de14bdd` | `deps:check` holds every file that reaches a composition root (`rootReach`, 16)          |
| `f5bbb7a3` | `composedMap(slot, build)`: no list, refuses where nothing is composed; D76.4 measured   |
| `12d32931` | admin search: no list; each provider declares its group's `order` (202 → 194)            |
| `c89aaba3` | dashboard widgets: no list; by declared category (194 → 188)                             |
| `cb1866cb` | bulk actions: no list; composition order within a resource (188 → 181)                   |
| `d39c0ba4` | reports: no list; by declared category (181 → 173)                                       |
| `ea8fca85` | exporters and importers: no lists; an importer is defined with its exporter (173 → 161)  |

**Measured before any list went.** The decision said the test setup would install the first-party
composition. It cannot: a setup file's imports run before a test file's `vi.mock` calls, and in a
setup `beforeAll` every file evaluates the whole service layer (the fast unit files: 39 s → 99 s;
the full suite's summed test time 4 319 s → 5 600 s). With the six slots refusing and nothing
installed, 19 of 1 273 files failed; those compose (`composeFirstParty()`), and the rest pay nothing.
The addendum to D76.4 in the breakdown has the numbers and the sources.

**Order, which a response shows**, decided per registry by what the entries already declare:

| Registry     | Order now                                        | Change a reader sees                                         |
| ------------ | ------------------------------------------------ | ------------------------------------------------------------ |
| admin search | each provider's new `order` (the core's by tens) | none: pinned to the order before                             |
| widgets      | `WIDGET_CATEGORIES`, then composition            | `i18n.coverage` with content, `commerce.*` with sales        |
| bulk actions | composition, per resource                        | on users, commerce's `set_customer_group` after the kernel's |
| reports      | `REPORT_CATEGORIES`, then composition            | the list grouped commerce, catalog, people, tax, operations  |
| exporters    | composition                                      | the catalogue's order                                        |
| importers    | composition                                      | the catalogue's order                                        |

A saved dashboard layout, a report schedule and an export preset name their entry by key and are
unchanged. The contract test pins every order key by key.

**The module-load read D76.4 named** was `defineImporter`'s lookup of its exporter among every
exporter the core has. The exporter is now a required argument; `make:importer` writes it.

**Sabotage** (committed tree, restored with `git checkout --` and `sha256sum -c`): a manifest
diverging from its light half; the light units reordered; release:hygiene reading the manifest
first; the light root not exempt; a registry importing the light root (it flags every file that
imports the registry); the refusal made an empty answer; each registry's sort removed or an order
moved; the kernel's user actions reordered; an importer given no exporter; the generator dropping
the argument. Each went red where it should.

**Left of the family** at this point: the five lists `notify()`, `t()` and the feature gate read.
The next section takes four of them.

## T76.2 — D76.4's pervasive half: the units a process knows

The back office's six lists went first because nothing but the back office reads them. The other
five are read by `notify()`, `t()`, the feature gate, the reminder sweep and the data registries,
and each also answers a second question: every entry the core defines, whether it runs here or
not. A kernel list answered that. So the first commit gives a composition a second composition,
of every unit the process knows, and the lists go one at a time behind it.

| Commit     | What                                                                                                  |
| ---------- | ----------------------------------------------------------------------------------------------------- |
| `e679c731` | `ModuleSelection.known`, `Composition.known`, `composeSelection()`: every entry point knows its units |
| `812063ad` | reminder scanners: no list; "is it defined" reads the known units (161 → 160)                         |
| `798abdc7` | a preference's two event checks move to where it is composed with its events                          |
| `76ee7ed9` | fix: `quarkino upgrade` composed after migrating and told ops outside its composition                 |
| `2f5d6ec8` | notification events: no list; `definedValues()` reads the known units (160 → 150)                     |
| `f7459f6c` | message catalogue: no list; refused by name where nothing is composed (150 → 147)                     |
| `0ef65aaf` | fix: `quarkino recipe` and eight scripts compose what the instance runs (`instanceComposition()`)     |
| `e08c13e5` | features: carried by the composition; the separate per-request install goes (147 → 144)               |
| `e29216e1` | a sale panel's feature is refused where it is composed (a sabotage the suite missed)                  |
| `ed0121b9` | CI: the two capability cases that build whole apps get 60 s (18.4 s on the runner, 7792)              |
| `b259e2c3` | fix: `db:check` and the squash's reference side compose what they read                                |
| `c338acc2` | the data registries: no list; they read the models the known units declare (144 → 141)                |
| `6248a975` | fix: `gen:data-contract` composes what it reads (the full gate found it)                              |

**Known units.** A selection carries `known`: the kernel and every module it was chosen from, an
outside module passed to it included. `composeSelection(selection, dir)` composes the enabled units
and, when they are not all of them, the known ones too, as `composition.known`. Both at boot:
about 3 ms each, and an entry refused among the known units stops the process as an enabled one
does. With every module enabled nothing is composed twice.

**Measured, each list on its own, with the refusal in place and the full suite run** (in the features run one worker spun at full CPU for eight minutes and was stopped; the two files
it left with every test skipped, `demo-instance` and the conformance suite, finish in seconds alone
and with the fix, so which one spun, and why, is not known):

| List     | Files failing | Of which                                                                            |
| -------- | ------------: | ----------------------------------------------------------------------------------- |
| events   |   22 of 1 275 | 20 notify with no app; 1 read at collection; 1 compared with the old list           |
| messages |   26 of 1 275 | field validation, invoice render, error contract, two bare-Fastify error handlers   |
| features |   53 of 1 276 | cart, coupons, translation, recipes, the demo seed: services called with no app     |
| models   |   81 of 1 277 | history capture, erasure, claims, memberships, the data guards; after the fix below |

Each failing file composes the first-party units (`composeFirstParty()`), as the back office's
did. None paid a setup file's cost.

**What the measurement found outside the tests.** `quarkino upgrade` resolved its modules after
migrating and sent ops their notice outside its composition; it worked because the event registry
fell back to its list. It now composes first (a module list naming nothing real is refused before a
migration runs) and notifies inside the composition. And "where nothing is composed, answer from the
list" had been what every script relied on: `quarkino recipe`, `dummy`/`demo`, the backfills, the
audits, `inventory:reconcile`, `privacy:discharge-erasures` and `perf:seed` built no composition.
They now install `instanceComposition()` (the modules `QUARKINO_MODULES` names and the locales
directory, as `buildApp` composes them) before anything else. The demo seed's test found it.

**Decisions a reader would otherwise re-derive**

- A message where nothing is composed is refused by name, not resolved to its key. A key on a
  screen hides the caller that ran outside its composition; `test/unit/uncomposed-registries.test.ts`
  pins the refusal for the messages, the events and the scanners.
- The two load-time reads D76.4 named (a preference's events, a sale panel's feature) are checks
  of one contribution against another. They now run where both are composed, in the slot's
  validation, at boot. The registries keep the checks that need nothing else.
- `firstPartyMessages` and `FIRST_PARTY_CATALOGUES` were read only by tests; they move to the test
  helper, built from `firstPartyComposition()`.
- Features are the composition's: `Composition.features`, known with the known units. The app and
  the worker no longer install features apart from the composition, and a scoped composition
  (`runInComposition`) now scopes features with it.

**Sabotage** (committed tree, restored with `git checkout --`, `sha256sum -c`): `every` reading the
enabled composition; `composeSelection` dropping the known units, or the locales directory from
them; a selection knowing only what it runs; a scanner "defined" only where it runs; the protected
event check removed from the preference slot; the upgrade's notice outside its composition; every
event read from the enabled composition; the catalogue answering with the key where nothing is
composed; `quarkino recipe` outside its composition; the known features only the running ones; a
sale panel's feature unchecked where composed. The last stayed green at first: the only test of the
refusal called the builder directly, so `e29216e1` adds one at composition. Each now goes red.

**The models, the fifth list** (`c338acc2`, 144 → 141). Six data registries built constants at
module load from `data/models/first-party.ts`, which imported the three modules' model
declarations: the table scope, the export sections, personal data, retention's policy and its purge
jobs, and history's tracked models.

- **They read the known units.** `knownModels()` (`src/data/models/known.ts`) is the models slot of
  the units the composition knows, enabled or not; `fromKnownModels(build)` builds a registry once
  per set of them, the first time a read meets it. The kernel's own models stay in each registry's
  file (`KERNEL_TABLE_SCOPE`, `KERNEL_RETENTION_POLICY`, `KERNEL_PURGE_JOBS`, …), and the kernel's
  purge jobs are still checked against its policy at import. Where nothing is composed, a read is
  refused by name.
- **The checks between registries run where the models are composed.** The models slot's `check`
  builds all six from the units' declarations, so a model two units classify (a module claiming
  the kernel's included), a tracked type outside the history vocabulary, or a purge job on a
  retained table stops the boot, as it stopped the import before.
- **A module from outside the core is governed as the one that declares it.** Before, a unit whose
  model was not in `first-party.ts` was refused (`assertModelsGoverned`): the list was the only
  place a module's table could be classified. With no list, a declaration is its classification in
  every registry. What the old refusal protected is kept by a sharper one: a declaration whose
  model the schema does not have (`Prisma.ModelName`) is refused where it is composed, so a module
  cannot boot classifying rows whose migration never ran. `first-party.ts` moves to
  `test/helpers/first-party-models.ts`, which only tests read and the registry-pins scan now covers.

**The first measurement: 811 files, 750 at load.** Four definition factories read the registries
as each definition loaded, before any composition can exist: `defineExporter` (its scope, and
whether a column is a person's), `defineReport` (the same, for its columns and its drill-through),
`defineImporter` (a tracked model the engine cannot read back by id) and the assist input's
boundary. The rules are unchanged; each now runs in its slot's `check`, which receives the known
units (`assertExporterGoverned`, `assertReportGoverned`, `assertImporterGoverned`, and the assist
boundary in the action contract). The factories keep every rule that needs nothing else.

**Why the known units and not the running ones.** Commerce's customer export reads engagement's
`NewsletterSubscriber` (`prisma.newsletterSubscriber`, two sourced columns), and commerce does not
depend on engagement. Checked against the running units, content + commerce would be refused; its
table is there with engagement off, so the known units classify it. A process that does not know
engagement at all refuses the export, and a test pins both. A module reading another's table
through the client is an edge `deps:check` cannot count, since it is not an import: #1310.

**What the wider practice says.** Django fills its app registry by importing each installed app's
models, and a standalone script that reads it before `django.setup()` gets `AppRegistryNotReady`
([Django applications](https://docs.djangoproject.com/en/5.2/ref/applications/)): the analogue of
`instanceComposition()` and `NothingComposedError`. In Medusa a module's data models are its own and
become tables once the module is registered and migrated
([Medusa modules](https://docs.medusajs.com/learn/fundamentals/modules)); its documentation does not
say what governs a removed module's rows. Here a module that is switched off keeps its tables, and
its rows are still a person's data, still swept and still exported, so the registries read every
unit the process knows (T72.7's AC2, now composed as an entry point composes).

**The second measurement: 81 files.** 71 call a service with no app (history capture, erasure,
claims, memberships, the data guards) and compose the first-party units. Two were real defects:
`db:check`, a gate step on every pipeline, classifies references through `modelOwner()` and never
composed, and the squash's reference side bootstraps in a process of its own and never composed
(`b259e2c3`). Four test a command that composes for itself and failed only in their setup's
bootstrap; those run the setup in a scoped composition (`inFirstParty`) and leave the process
uncomposed, because composing it hides the command's own omission: measured on the upgrade, its
notice outside its composition is 3 of 7 red as committed and 7 of 7 green with the file composed
(lane contract: "A test that composes the process cannot see the command that forgot to
compose"). The rest were a line-keyed exemption that moved two lines, a rename that put `()` inside
a regex, the registry-pins scan's expected list, and three contract tests that composed a subset
without the units it knows, as no entry point does.

**The full gate on `f247423e`** failed on two steps, each mine. `gen:data-contract:check`: the
generator asks who owns each annotated model and never composed, a third entry point of the same
kind, which the suite could not see because no test runs that script in a process of its own
(`6248a975`). And the tests, where 16 956 passed and one failed: `docs/modules.md` had grown past
the 250 lines its test holds (`a15be527`). **A measurement by the suite sees only the entry points
the suite runs.** So every script `package.json` names and every CLI command was then read for a
registry read outside a composition: `check-locales` composes its own units, `check-renderer`
reads none, `data:sync` composes inside the sync, and no other was found.

**Sabotage** (committed tree, restored with `git checkout --`, `sha256sum -c`), each red: the
schema check removed (2 files); `gen:data-contract` uncomposed (refused by name); each of the four moved checks removed from its slot; the exporter
check reading the running units; `knownModels()` reading the running units (AC2, 2 tests); the
squash's reference side uncomposed (3 of 3); `db:check` uncomposed (refused by name, the gate's
step).

## #1308 — the cache-invalidation scan: eight minutes of CPU, and a guard blind to its own bug

Found while measuring D76.4: a test worker at full CPU for eight minutes. It was
`test/endpoint/_meta/cache-invalidation-sites.test.ts` (#935, #958), collecting. Its reach walk
compiled a RegExp per name, per function block, on every pass of a fixpoint over 7 410 blocks:
483 s of the file's 486. The runner's per-file line shows only the 0.6 s of tests.

| Commit     | What                                                                                 |
| ---------- | ------------------------------------------------------------------------------------ |
| `e306a358` | the walk reads an index of each block's called names once; 486 s → 3 s               |
| `03c666c6` | the upgrade's local `notify` is `tellOps`: it was the bridge                         |
| `680f46dd` | lane contract: a call graph keyed on names is bridged by a helper with a famous name |
| `1ed22218` | a bust reached by more than 400 functions fails the scan, naming every set's size    |

**The same sets.** "A block calls a name in the set" is exactly "its called names meet the set",
so the closure is unchanged. Checked before switching, on this tree and on `b0db134d`: all 14
busts' sets identical to the old walk's.

**What the sets showed.** Six busts were each reached by about 2 950 functions, 40% of `src/`. Four
of them through one name: `quarkino upgrade`'s helper `notify` (T74.8, `e2205ac5`), which the
name-keyed graph could not tell from the real `notify()`, so it joined every notifying function to
the upgrade's record-keeping. From that commit, #935's own regression (`deleteMedia` without its
`bustMenu`) passed the guard; sabotaged, it now fails, and with the old name back it passes again.
Renamed, the menu's bust is reached by 34 functions, the spec form's by 35, the sale rules' by 33
and the entitlements' by 157. Three (page dependencies, catalogue facets, taxonomy) are still
bridged, by method names (`find`, `get`, `has`) a name-keyed graph cannot tell from the built-ins';
the new size pin names them, so a fourth fails the gate.

## T76.4 — value filters at three named points (#1240)

A module adjusts a value where its owner decides it, without editing the owner. Two slots:
`filterPoints` (a point, declared by the unit whose id it carries) and `valueFilters` (a handler,
with an explicit `order`). The design choices are D76.5 in the breakdown.

| Point                         | Where it runs                                                                            | A refusal / an adjustment                                                       |
| ----------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `commerce.price.adjust`       | The last step of `resolvePrice`: after price lists and campaigns, before tax and coupons | The amounts only; the storefront, cart, order line, tax and invoice agree       |
| `commerce.cartLine.validate`  | `addLineToCart`, after commerce's own checks                                             | 422, the handler's message key, localised                                       |
| `content.entry.beforePublish` | `publishEntry`, the one place an entry becomes published                                 | The editor: 422 in the module's words. The schedule: skipped, the operator told |

**Tests** (`test/contract/value-filter-slots.test.ts`, 17, from a probe module outside `src/`):
define-time shape; the composition refusing a handler whose point is not composed, a point under
another unit's id, and two handlers at one order (AC1); the order holding whatever order the modules
are listed in (AC1); a wrong type throwing, naming the handler (AC2); a refusal that cannot be taken
away; a frozen value and context; the no-op with nothing composed (AC5); and each point end to end.
The price reaches the storefront, the order line, its net and tax, and the invoice line at the
adjusted amount (AC3); a second cart line is refused in English and Persian (AC4); a publication is
refused at both doors, and all three are unchanged without the module. The sample module fills both
slots with its own point (`extension-slots.test.ts`): it composes with the kernel alone, so it cannot
carry a handler on commerce's.

**Sabotage** (on `66fcf0a2`, each restored with `git checkout --` and `sha256sum -c`):

| Broken                                           | What went red                                             |
| ------------------------------------------------ | --------------------------------------------------------- |
| The chain skips `accepts`                        | the wrong-type case (AC2), and the refusal that is erased |
| The handlers are not sorted by `order`           | the order case (AC1)                                      |
| The composition lets two handlers share an order | the refusal of two at one order (AC1)                     |
| `resolvePrice` skips the point                   | the price case (AC3)                                      |
| `publishEntry` skips the refusal                 | both publish doors                                        |
| The value and the context are not frozen         | the frozen case                                           |

**Found on the way:**

- The scope guards flagged the first draft's separate read of the entry; the read moved into
  `publishEntry`, whose exemption already covers "the row it is about to publish, by primary key",
  and the exemption's reason now says so.
- A module's `public/` folder was outside the layer rule; it joins `recipes/` and `messages/`.
- **Measured, not claimed:** with no handler composed, a price pays one map lookup, about 12 ns
  against the resolver's 280 ns on this machine (AC5). The perf harness was not re-run.

## T76.6 — the search provider slot, and declared decoration (#1242)

Two more rungs, built the way the value filters were: the kernel knows ports and calls, and the
module declares its own (D76.6).

- **Strategy slots**: `strategySlots` (a port, with the implementation its owner ships) and
  `strategies` (another implementation, held to the port at boot).
- **Declared decoration**: `decoratables` (a call its owner lets a module wrap) and `decorators`
  (ordered, the lowest outermost). `assertDecoratorCallsInner` is a decorator's contract test.
- **Search** is the first user of both: `content.search.provider` (content ships `postgres`, the
  engine it always was) and `content.search.run`. The `search_provider` setting (content's,
  instance-only) chooses; while the chosen engine's module is off, `postgres` answers and a warning
  is logged once.
- `docs/extension-points.md` gains **the override ladder**, generated from the manifests: which rung
  is open where. `docs/modules.md` points to it (the DoD) without growing past its 250 lines.

**Tests** (`test/contract/strategy-slots.test.ts`, 13): the define-time shape; the composition
refusing an implementation of an undeclared port, one built by hand that does not implement it, a
port under another unit's id, a port whose owner ships no default, a decorator of an undeclared call,
and two at one order; the contract test failing a decorator that never calls what it wraps (AC3); the
wrap order holding whatever order the modules are listed in (AC4); and, through the running app, the
built-in engine answering as before (AC1), the setting reaching a module's engine with the reader's
entitlements, and the fallback with its warning where that module is off (AC2). The existing search
suites pass unchanged. The sample module declares its own port and call and fills all four slots.

**Sabotage** (on `347a71ed`, each restored with `git checkout --` and `sha256sum -c`):

| Broken                                                        | What went red                         |
| ------------------------------------------------------------- | ------------------------------------- |
| The composition does not hold an implementation to its port   | the hand-built implementation case    |
| Search ignores the setting                                    | both AC2 cases                        |
| The fallback does not warn (`logger.debug` for `logger.warn`) | the fallback case (AC2)               |
| The decorators wrap in the order they are listed              | the wrap order case (AC4)             |
| The contract test does not check the call                     | the contract case (AC3)               |
| The composition lets two decorators share an order            | the refusal of two at one order       |
| The composition does not require the owner's default          | the refusal of a port with no default |

One sabotage first proved nothing: its edit left a syntax error, so no test ran, and "exit 1" looked
like red. It was redone with a valid edit before it counted.

**Stated limits:**

- An outside engine is trusted with visibility: it is handed the reader's entitlement keys and the
  storefront, and the core does not read its hits back. `docs/extension-points.md` does not say so
  yet; T76.7's contract is where it belongs.
- The setting costs one primary-key read per search.
- Every install and upgrade now writes `search_provider = postgres` (the reference-data pin
  regenerated, that one row added).

## T76.5 — the order-line kind strategy (#1241)

Quark's grievance 8, closed: a new kind of thing to sell is a strategy a module contributes, not an
edit to a closed union across cart, checkout, tax, shipping and fulfilment (D76.7).

| Commit     | What                                                                                 |
| ---------- | ------------------------------------------------------------------------------------ |
| `cda899f9` | `commerce.order.lineKind`, the three built-ins, and money and tax reading `supply`   |
| `c02ff081` | every remaining call site asks the kind; `isDigital` is gone                         |
| `16894999` | `fulfil`, `revoke` and `grants`, run by the effects that already exist               |
| `c53bd9c8` | a kind whose module is off: kept, dropped from carts, 503 where needed (AC3)         |
| `95f0f16e` | the desk's free line and the edit line take any kind composed here; unknown is a 422 |
| `2d0cf785` | the AC4 guard                                                                        |
| `b720b036` | the fixture booking, sold through the public API (AC2), no file under `src/` changed |
| `a05a093b` | the two request `kind` fields bounded again (1–64), and a longer kind key refused    |

**The inventory (ST1).** Before: 22 lines of `src/` named `PHYSICAL`, `DIGITAL` or `SERVICE` in
quotes, and six of them compared a line's kind with a name (`requiresShipping`,
`requiresReservation`, `isDigital`, the membership rule, the shipment's lines, and the place of
supply, which is the tax layer's). After: no comparison of a line's kind; 14 quoted lines and 8 uses
of the built-in kind objects remain, each pinned with its reason by
`test/unit/line-kind-literals.test.ts`: the registry itself, the tax layer's `SupplyKind` (closed on
purpose), a `DeliveryType`, and the desk's tax-class probe.

**What a kind is.** `requiresShipping`, `holdsStock`, `needsAccount`, `deliversDownloads`, `supply`
(the place-of-supply rule, from the tax layer's closed vocabulary), and three optional hooks. The
breakdown's `placeOfSupply(ctx)` became `supply`: the rules are the law's, and a kind names the one it
falls under rather than computing an address and skipping the evidence the resolver records.

**Behaviour.** The built-ins answer as the three literals did: the golden masters and every existing
commerce, tax, shipping and download test pass unchanged, except one unit case that pinned the old
fallback and now pins the new rule (AC3 asks for it). Changes, all for a kind no enabled module
answers to: the catalogue keeps its name rather than reading it as `PHYSICAL`; a cart drops the line
as `removed`; adding one, composing an order with one, or a move whose effects ask its kind answers
**503** `order.line_kind_unavailable`; an order line reports **`kindAvailable`** (AC3 words it
`kind: unavailable`; the field registry's T72.3 precedent keeps the name and adds the flag, which
also tells an operator which module to turn back on). An operator's free line or edit line naming a
kind nobody answers to is a **422** naming `kind`. `spec:diff`: 25 new 503 declarations and
`order.lines[].kindAvailable`, all additive, and the two request `kind` fields' enum replaced by 1–64
characters, reported as the widening it is once #1304 was fixed (`2b2e0eb8`, below).

**Tests.** `src/services/catalog/product-kind.test.ts` (18); `test/contract/line-kinds.test.ts` (12:
the hooks, the two-organisation grant both ways, and AC3 at the service level);
`test/contract/booking-kind.test.ts` (3, through the running app with and without the module);
`test/unit/line-kind-literals.test.ts` (4); three free-line cases in `order-desk-judgement.test.ts`;
and the commerce regression set, 258 files / 3 017 tests, green at `c53bd9c8`.

**Sabotage** (each on a committed tree, restored with `git checkout --` and `sha256sum -c`):

| Broken                                                     | What went red                            |
| ---------------------------------------------------------- | ---------------------------------------- |
| `grants` looks the plan up in any organisation             | all three AC5 cases                      |
| `post.grant_downloads` does not run the kinds' `fulfil`    | both fulfil cases                        |
| `effect.revoke_downloads` does not run the kinds' `revoke` | both revoke cases                        |
| a cart reads an unknown kind as `PHYSICAL`                 | the cart case                            |
| the catalogue reads an unknown kind as `PHYSICAL` again    | three cases, unit and contract           |
| `kindAvailable` is always true                             | the order-read case                      |
| the named kind accepts anything                            | the unit case and the free-line 422 case |
| a shipment filters its lines by `kind === "PHYSICAL"`      | the guard: an unexplained line           |
| a pinned supply literal is replaced                        | the guard: a stale pin                   |
| the booking says it ships                                  | all three booking cases                  |
| the hook runner skips a kind that has `fulfil`             | the booked case                          |

**Found on the way, filed:** #1301 (a `SERVICE` line is taxed at the delivery basis in an order and
at the customer's location in the tax preview; kept as it is here), #1302 (the cart's removal reason
`out_of_season` is not in its response enum), #1303 (IDEA-76.3: the product kind field offers only
the recipe's three), #1304 (`spec:diff` and enums, fixed here: below).

**Stated limits:**

- A module's kind cannot yet be chosen in the panel: the `product_kind` field's options are the shop
  recipe's three (#1303).
- A kind's `fulfil` runs after the paid move commits and must be idempotent; a failure is logged and
  the payment stands, as the download grants always did.
- A cart line whose kind's module is off is pruned from the cart, as an unpublished piece is; it is
  not kept for the module's return.
- A move whose effects ask a line's kind waits for its module, a payment included (503, so a
  gateway retries). An operator turns the module back on to settle it.

## #1304 — `spec:diff` and an enum that appears or goes whole (found by the gate)

The full gate after T76.5 failed on one test: the conformance ratchet saw two request inputs go from
bounded to unbounded, the `kind` fields `95f0f16e` had opened. They were left unbounded on purpose,
because `spec:diff` read `maxLength` "unset → set" in isolation and called bounds that replaced the
enum a narrowing, while saying nothing about the enum dropped. Leaving a tool's false positive
standing by weakening the contract was the wrong trade; the tool is fixed instead.

| Commit     | What                                                                                         |
| ---------- | -------------------------------------------------------------------------------------------- |
| `2b2e0eb8` | `became-enum` / `became-not-enum` on both sides; a bound judged against the enum it replaces |
| `a05a093b` | the bounds back on both fields, and `defineLineKind` refuses a key no request could name     |

**The rules.** A request node that becomes an enum is oasdiff's `request-property-became-enum`,
breaking ([oasdiff](https://www.oasdiff.com/checks/request-property-became-enum)); oasdiff names no
rule for the reverse, so `became-not-enum` follows the `became-nullable` grammar, breaking on a
response (it may now carry anything, the limit of an added value) and informational on a request. A
field removed with its enum is only the removal rules'. A request bound that sets or tightens on a
node an enum limited narrows nothing when every listed value fits it; lengths and numeric bounds
are measured, anything else is still a narrowing.

**Verification.** `test/unit/spec-diff.test.ts` 86 → 96 cases; four sabotages (the fit check off;
the dropped-enum rule off; both node-present checks off; the `became-enum` one alone) each turned the
matching cases red. On this branch: the two routes now print `request-property-became-not-enum`
and both bounds as informational, and nothing else in the diff against `main` changed class. The
bound's own two sabotages (the key check loosened, one schema's `maxLength` removed) turned the unit
case and the free-line 400 case red.

## T76.2 — the slot contracts: a module declares its domain's slots (D76.8)

D76.3's slot-contracts family. The kernel's `SLOT_SPECS` and `Contributions` described ten slots
that are content's and commerce's, so the kernel imported the entry type and validator of each: 30
kernel → module imports whose only job was to describe a module's extension point.

| Commit     | What                                                                                |
| ---------- | ----------------------------------------------------------------------------------- |
| `a6b9fc83` | `contributes.slots` and `declareSlot`; content and commerce declare ten (141 → 111) |
| `ade4f657` | test: a slot declared twice, or as the kernel's, by a unit that is known and off    |

**How it is built.** A unit declares a slot with `declareSlot` in its own `slots.ts`: the key, the
validation, the cross-slot check, and its catalogue row. The same file adds the entry's type to
`Contributions` by module augmentation, so the kernel's half, `KernelContributions`, names none of
them. The declared slots are composed after every kernel slot, where their unit is composed, and
hold nothing where it is known and off. `slotCatalogue()` lists the kernel's rows, then each
declared slot with its unit; `docs/extension-points.md` and `/admin/system/extension-points` read it
and gain a "Declared by" column. The sale panel's feature check and the assistant's governance check
moved with their slots, unchanged.

**What changed for a module author.** `defineModule` no longer refuses a key the kernel does not list,
since it cannot know a module's slots. That refusal moved to composition, where the known units are:
a contribution to a slot no known unit declares stops the boot, naming the unit and the slot, and
saying that a module filling another's slot depends on it. `defineModule` still refuses a
contribution that is not a list.

**What the wider practice says.** Fastify types a plugin's decorators by declaration merging from
the plugin's own file ([Fastify TypeScript](https://fastify.dev/docs/latest/Reference/TypeScript/)).
Backstage's extension points are created and exported by the plugin that owns them, and modules that
depend on that plugin register into them
([Backstage extension points](https://backstage.io/docs/backend-system/architecture/extension-points)).
The argument against: augmentation is global at compile time, so the type cannot tell a module that
is off. The runtime refusal and the empty slot do that job; the type only helps an author spell an
entry.

**Sabotage** (committed tree, restored with `git checkout --`, `sha256sum -c`), each red:

- the unknown-key refusal removed;
- a declared slot composed where its unit is off;
- the refusal of a kernel slot's name removed;
- the one-owner check over known units removed. It was green until `ade4f657`, which is the test it
  lacked;
- the catalogue without its declared rows (3 tests);
- the assistant's governance check dropped from content's slot;
- `defineModule`'s not-a-list refusal removed.

## Working in parallel lanes (from 2026-09-30)

On the owner's instruction the rest of M76 runs in parallel lanes: each lane is one scoped task in
its own worktree, on its own branch, under standing rules written once
(`docs/milestones/lane-rules.md`). Only this branch merges, runs the full gate and pushes. The lanes
below are merged with `--no-ff`, one at a time; where two lanes both lowered the ratchet, the
generated files are re-measured with `deps:check -- --tighten`, never merged by hand.

| Merge      | Lane                                        | Kernel → module |
| ---------- | ------------------------------------------- | --------------: |
| `3afb40ff` | D: #1301, #1305, #1309 (and #1302 decided)  |       unchanged |
| `1b373762` | E: the kernel calling commerce, first round |       111 → 106 |
| `857696b0` | C: the one-offs, first round                |        106 → 95 |
| `ee1107c1` | B: content's internals, first three commits |         95 → 88 |

## T76.2 — the kernel calling commerce, first round (lane E, #1238)

Five of its fourteen imports were a kernel file holding something that was never the kernel's
call. A customer-group bulk action had been split out of the users' list by a filter, and is now
commerce's own file. A spend shape and its one-line rendering had been filed beside the converter
they do not use, and are now `src/lib/money/spend.ts`. Two strings naming an owner type the
kernel's own attachment registry declares now sit beside that declaration. The importer engine
carries a price source it never reads, and now types it as the pricing's own word. Behaviour is
identical with commerce on and off, and three of the moved paths got their first tests. The other
nine are D76.10: currency, which the owner has since made the kernel's (#1315), and commerce's
jobs on the kernel's queue.

## T76.2 — the one-offs, first round (lane C, #1238)

Of the 27 imports, 11 were not designs. The inbox repository and the back-office search's
controller were misfiled and moved. The member dashboard's controller and the saved-search one
served only a module's routes and moved into it. The layout presets are content's reference data,
since `LayoutTemplate` is content's model; every instance the environment can select still gets
them. Two type-code branches became behaviour on the contribution: a reminder scanner that sends by
itself declares `sweep`, and a nav item's badge brings its own count, so the kernel's `NAV_BADGES`
list, its resolver table and its list of every module's nav items are gone, and the registry reads
the composition alone. A sabotage stayed green once (a core item's badge removed): the pin it
lacked is `5723a0d2`. The other sixteen are D76.10.

## T76.2 — content's internals, first round (lane B, #1238)

Three moves needed no new mechanism. The album download's controller and routes joined the route
group content already mounts. An entry's attachment mirror joined `syncEntryReferences` in
content. The link rule behind redirects, short links, menu items and the `url` field type moved to
the kernel (`lib/navigable-link.ts`) with plain refusals, which `seo/redirect-target.ts` translates
into its `redirect.*` keys at the boundary (exception translation, _Effective Java_ item 73), so
every answer is byte-identical and the check still exists once. Twenty-three imports go only with
route groups the kernel mounts without a feature gate (#1288, taken into M76), and four need a
kernel point (#1318, #1319); D76.10.

## #1309, #1301, #1305 (lane D) and #1302

- **#1309:** the cache-invalidation scan's call graph is keyed on functions, not names
  (`test/endpoint/_meta/call-graph.ts`): a free call follows its module's declarations and imports,
  and a method call is no edge. The three busts `.find(`, `.get(` and `.has(` had bridged to about
  2 950 reachers each are reached by 70 to 105, and `BRIDGED_BY_METHOD_NAMES` is gone.
  `deleteTermForAdmin` without its taxonomy bust, green before, is a Rule B row now. One half of the
  fix could not be proven on the tree (method calls let back in stayed green), so fixtures hold it.
- **#1301:** an order taxes a `SERVICE` line under its own supply's context, as the preview does.
  Before, the service rode in the goods' group and could lend its rate to the courier's fee: 22%
  instead of 10% under `highest_rate`, and €0.01 in the new golden case. Which rule a service
  follows stays D29.5's; a service supplied in person is IDEA-76.7 (#1322).
- **#1305:** every run ends with the cases that used 60% or more of their own timeout, and CI keeps
  the list per shard (`timeout-margin-report.json`).
- **#1302:** the cart documents `out_of_season`, which it has sent since M55 (`f7c5831a`,
  `feat(api)!`, its row in `docs/api-versioning.md`, the `breaking-change` label). The reasons are
  one list the schema reads and the service is typed from; removing one from it fails the
  typecheck (sabotaged).
- Filed on the way: #1311, #1312, #1313, #1314, #1316, #1317, #1320, #1321.

**The full gate on `faabc80c`** (D76.8) was 16 of 17: `test` had 16 971 passed and one failed, the
CLI's import walk at 16.3 s against 15 s with the machine at a load average of 58 (lanes were
running); alone it takes 2.2 s. It gets its own budget (`382ba5bb`).

**The full gate on `9f0d2889`** (the four lanes merged, #1302, the docs): 16 of 17. `test`: 17 006
passed, none failed. `spec:diff` fails by design on the eight cart operations of #1302, which the
`breaking-change` label and its `docs/api-versioning.md` row accept in CI. #1305's report, on its
first full run: three cases at or above 60% of their timeout (72%, 61%, 61%), all three cases that
build whole apps, and all three the ones `62c5b941` on the base branch already budgets; they arrive
with !292's merge.

## Second round of lanes (88 → 37)

| Merge      | Lane                                                        | Kernel → module |
| ---------- | ----------------------------------------------------------- | --------------: |
| `d9b5f272` | E: jobs by name, #1313, #1314, currency to the kernel (3/4) |         88 → 79 |
| `560bf0bc` | C: six points, #1321                                        |         79 → 66 |
| `3fa9d741` | B: #1288, #1318, #1319                                      |         66 → 37 |

What is left: the 33 imports of the recipe family (D76.9, lane R) and four that D76.3 planned as
reactions to T76.3's events (the wallet at sign-up and in the user admin, the visit merge at
sign-in), which a lane is now reading for a way that needs no event.

**E, round 2.** A module's job on another unit's queue brings its own handler (`jobs`, in the heavy
half beside `workers`), and that queue's worker runs it by name; a name nobody handles is logged and
dropped. The claim ageing sweep became commerce's own schedule, so with commerce off it no longer
consumes alerts nobody receives (#1314, proven by the integration test that measured it). The
price import preview's effect is declared in the response (#1313, tested over HTTP). Currency and
exchange rates moved to the kernel on the owner's decision (#1315): the two models (a new
`prisma/schema/kernel/money.prisma`, `currencies.code` a `@contract` column), the service,
repository, converter, base currency and rate refresh, with no table, key or grant changed; with
commerce off the kernel now keeps its currency, lists it in `/config` and converts metered spend.
`/admin/currencies` waits for a read-only in-use check read from the known units, so a disabled
commerce's stored amounts still block a minor-unit change. One commit is red on its own
(`a9a57f73`, a light-half comparison it forgot, fixed in `baf847ba`); history was not rewritten.

**C, round 2.** Two kernel points (`kernel.http.notFound`, a decoratable content wraps with its
redirects and 404 collector; `organizationDeleteSteps`, read from the known units, so a disabled
content still keeps a deleted organisation's short-link keys claimed); the first-run tour moved into
content; `sharedSchemas`, each unit's JSON schemas read from the known units in `$id` order, with the
committed OpenAPI byte-identical (only the live document's key order moved, to the committed file's
order); and two kernel strategies with fail-closed defaults (`kernel.notifications.consent`,
`kernel.references.forms`; a stored form reference with engagement off answers 503, §1). **#1321**
is fixed: the unsubscribe endpoint accepts the signed token (forged, expired and other-subscriber
tokens refused, and tested), both marketing templates render the link and an event definition
refuses a marketing copy that does not, and `notify()` skips, with its reason, a consent-gated send
that cannot carry its opt-out. Existing instances get the templates through `quarkino upgrade`.

**B, phase 2.** Content's surfaces left the kernel with their capabilities: machine translation of
entries (bulk translate, review, the worker, the memory and the glossary, and their four tables,
which ended the `TranslationJob → Entry` exception with no migration), the field-set surface, and
the content, spec and form field metadata (#1288). The kernel's own inputs to the page cache,
`asset` and `setting`, sit beside its index and bust synchronously; menus file the assets they
rendered, so an asset's deletion reaches them without reading content's tables (#1319). The
sitemap's rebuild on a storefront-address change is content's decorator on the kernel's
`kernel.settings.invalidate`, a reaction on rung 4 until T76.3. Translatable types are the kernel
slot `translatables`, which every unit fills with its own; a disabled module's type answers 404
(#1318). OpenAPI byte-identical. The merge re-counted the routes per unit from both lanes (content
189, engagement 71, kernel 283) and the kernel's list of module message keys on record is now empty.

Filed on the way: #1323, #1328, #1329, #1330. Found by the gate's timeout report and measured: the
CLI's usage table loads `install` cold in 13.9 s with two lanes running, the same before and after
the merges (`cb8cc395`).

## Third round of lanes (37 → 0)

| Merge      | Lane                                                           | Kernel → module |
| ---------- | -------------------------------------------------------------- | --------------: |
| `c3425c83` | F: the wallet at sign-up and the visit merge at sign-in, #1332 |         37 → 33 |
| `a17722a2` | E: `/admin/currencies` to the kernel (#1315), #1331            |              33 |
| `cb372a93` | R: the recipe kinds, contributed by the unit that owns them    |          33 → 0 |

The kernel imports no module. T76.8 can now make the rule hard instead of a count.

The session that ran these lanes was lost on 2026-10-01 with four lanes paused. F was complete. E's
fix, R's content step and everything after it were finished serially from the lanes' checkpoints.
Before this round was pushed the gate on `98299f86` had failed on two things the second round's
merges left: the shared queue mock lacked `scheduleClaimSlaSweep` (`1d034018`), and the album
lead-form case called the service with nothing composed, so no form resolved (`d2e39ff5`).

**F.** A new account's wallets and a sign-in's visit merge are two kernel decoratables,
`kernel.account.provision` and `kernel.auth.signIn`, which commerce and content wrap; the doors
that create an account or issue a session name neither module. A module's reaction that throws no
longer answers 500 over an account that was already created (#1332). The lane's other items, the
kernel naming module capabilities and #1328, were not started.

**E, round 3.** `/admin/currencies` is the kernel's and runs with commerce off. What stored data
depends on a currency is a slot, `currencyUses`, asked of every known unit before a currency is
switched off or rescaled (#1315). A currency's minor unit decides what a stored integer means, and
only orders held it: thirteen commerce tables and three of the kernel's now contribute a check
(#1331, sabotaged three ways). The scope rules' corpus filter knew `prisma.` and `tx.` and skipped
a file that reads through `db.`, so the ten new reads sat outside both rules while the row for the
function they replaced went stale; the filter is widened and each read declared. One bound is
stated in `operator-reach.test.ts` and not closed: its walk follows calls by name and does not
cross a slot, so the currency routes reach those reads and no finding says so.

**R (D76.9).** A recipe's step kinds, their record specs and their shared definitions are
contributed through three kernel slots by the unit that owns what they write, and `recipes` is a
composed slot after them. `fieldDefinition`'s form pool became engagement's `formField`. The plans,
applies and removals of the four first-party recipes over four module selections were captured
before and after and are identical once `formField` is normalised. Ratchet on the lane's base, per
commit, measured: 111 (mechanism) → 106 (engagement) → 90 (commerce) → 78 (content).

- A shipped recipe is validated where the units are composed (S1), so one naming a kind nobody
  ships stops the boot and not the first read. A step that is not `optional` is of a kind its
  recipe's unit reaches or of a module the recipe requires.
- S1 as first written refused to boot a process that does not know engagement, because content's
  `showcase` requires it and is written in its kinds. Three test compositions found it. A recipe
  requiring a module the process does not know is left out of the check (`4bfad31c`).
- 🔒 The `user` kind's role grant is held by the engine and handed through the step's context. It
  is refused unless the kind is a demonstration one, the account was created by that step, and the
  role is a system role under the recipe ceiling. Reviewed at the merge.
- Not done as planned: `first-party.ts` still reads the module list directly, since a command
  parses its arguments before it composes. #1327 is filed: a feature step's removal writes a row
  pinning the default, and is refused while the feature's module is off.
- Sabotage: §7.4's twelve on the mechanism, then four on S1. "Validated against the enabled units
  only" stays green by construction, since the known units are always composed beside the enabled
  ones; the case that claimed to hold it was replaced (`5cb5015f`).
- The cache-invalidation rule's bridged-by-name allowance, which the lane emptied, did not survive
  the merge: #1309's call graph had already replaced the name-keyed walk it described.

## T76.8 — the kernel imports no module: the rule made hard (#1244)

`e25addcd`. The kernel → module list left the ratchet. `deps:check` fails on the first such import
whatever `scripts/deps/ratchet.json` says, the file has no list to write one into, a list written
there by hand is refused by name, and `--tighten` writes none down. `docs/module-boundaries.md`
states the rule where the list was.

The breakdown's second half, `no-module-internals` from warn to error, was already true: T76.1
built the check as a ratchet by member, so a module → module-internal import outside the 87 it
names has failed the gate since then. Nothing changed there.

Sabotaged on the commit, both restored with `git checkout --`:

| Break                                                             | Went red                                                                |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `settings.service.ts` imports commerce's `sale-rules/resolve.ts`  | `deps:check`: "the kernel imports a module", and `--tighten` refuses it |
| `ugc/display-gate.ts` imports `order/download-library.service.ts` | `deps:check`: "a module → module-internal import is new"                |

A first attempt at the second named a file that does not exist and passed: an import that resolves
to nothing is no edge, here as in the cache rule's call graph.

## T76.3 — typed domain events, through an outbox (#1239)

`b5170503`, after the squash (the task adds a migration, and none was written before the baseline).
D76.11 holds the design and its sources: an outbox row on the emitter's transaction, a polling
dispatcher every five seconds that claims with `FOR UPDATE SKIP LOCKED`, one BullMQ job per handler
keyed `<outbox id>/<handler key>`, five tries with backoff, and one notice to ops when a delivery is
dead.

| AC                                           | Held by                                                                                                                                                                                 |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 rolled back: nothing; committed: once each | `domain-events.test.ts`: a throwing transaction leaves no row and no job; a committed one is claimed once; a row whose transaction is still open is not claimed                         |
| 2 a failing handler                          | its job carries the attempts and the backoff and is its own; the others ran; `onDomainEventJobFailed` is silent before the last try and tells ops after it, without the payload         |
| 3 the same delivery twice                    | the job is run through the worker's processor twice: two runs, one effect; a row claimed again adds no second job                                                                       |
| 4 a payload its schema refuses               | throws inside the transaction, and a valid event stated before it goes with it                                                                                                          |
| 5 a module that is off                       | its event is not written and nothing throws; a delivery enqueued while it ran is not handed to its handler                                                                              |
| 6 🔒 ids and the minimum                     | the definition refuses a credential or a person's field by name, nested or not; every composed event is held to the personal columns of `personal-data.ts`, with a population assertion |
| 7 pruned by the retention sweep              | policy `purgeable`, 14 days from `dispatched_at`; a row never dispatched survives the sweep at any age                                                                                  |
| the five emitters                            | `domain-event-emitters.test.ts`: each fact and its event together, and neither when the transaction fails                                                                               |
| the two slots are filled and observed        | `extension-slots.test.ts`, by the sample module                                                                                                                                         |

Two things changed that the breakdown did not name. `publishEntry` answered "was it live already"
from a read outside its transaction; the event says it, so it is now the transaction's own read,
and `writeEntryTracked` is declared in `claim-sites.test.ts` as last-write-wins, which it was. And
D76.10's last line is amended: the wallet at sign-up and the visit merge at sign-in stay
decorations, for the reasons `kernel/public/accounts.ts` gave before the events existed.

Measured on the worktree's development database, in a transaction rolled back, with 200 000
dispatched rows and 1 000 waiting: the insert `emit` adds to a transaction ran in 0.08 ms, and the
dispatcher's claim of 100 rows in 0.7 ms, by the `(dispatched_at, occurred_at)` index with 125
buffers read. The perf harness has no scenario for it yet; the first handler that does real work is
when one is worth writing.

Sabotaged on the commit, each restored with `git checkout --`:

| Break                                              | Went red                                                    |
| -------------------------------------------------- | ----------------------------------------------------------- |
| `emit` writes through the request client, not `tx` | AC1 twice (rolled back; not seen before the commit) and AC4 |
| the definition lets a person's field through       | AC6: the named field, and the nested one                    |
| an event of a module that is off is written        | AC5: "emits none of its events"                             |
| `createOrder` states nothing                       | the emitters' `commerce.order.placed`                       |

## The gate on T76.3, and a test that passed by the order it ran in

The gate on `3bc0c702` failed 81 cases in nine files, two causes, both the events' (`5443eb30`).
Five order tests place an order with no app built, and an order's creation now reads the composed
units; they compose the first-party ones, as every such file does. And a recipe that publishes an
entry or places an order leaves the events it stated in the outbox when it is removed:
`FACTS_STATED`, beside `LEFT_BEHIND`, passed by the recipes that state one. My own full run before
the commit had been started before the five emitters were written, so it could not have seen
either.

A third thing was not the events' (`6be57330`). `system-info` and `system-extension-points` never
reset their database, and until the squash a migration inserted the root organisation, so a
migrated database had it. The baseline carries no rows. Since `9f0b0ce0` both files passed only
when another file had run before them on the same worker, and failed on
`memberships_organization_id_fkey` when run alone: three green gates on an order. The template
the workers are cloned from now gets the root organisation once, after its migrations.

## T76.7 — the extension-point contract (#1243)

`99bad786`. D76.12 and D-002's new section hold the design and its sources.

| AC                                                                                       | Held by                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 every point has all fields; the generator lists what lacks a test                      | `extension-point-catalogue.test.ts`: 63 points of five kinds, each with an id of its owner's, a stability, a `since` and a contract test; three probes missing theirs three ways are each named                                                                              |
| 2 a deprecated point: one warning per boot, a counter, the replacement receives the call | a deprecated point of each of the five kinds, with a module written before the rename: its filter, decorator, implementation, handler and slot entry are the replacement's; counted by point; `worker-start.test.ts` hears it once; `system-info.test.ts` S8 reads the count |
| 3 a stable point removed without a major fails release hygiene                           | `hygiene.test.ts`: removed, changed in kind, made experimental, each without a marker; passes with one; an experimental point removed asks for a `module` note                                                                                                               |
| 4 which points become stable                                                             | D-002: none yet, and the eleven slots proposed first, by rule; D-005 §1 lists the catalogue's stable points in the surface                                                                                                                                                   |

Writing the generator's rule found what it is for. The `decoratables` slot named
`strategy-slots.test.ts`, which tested decoration and never said the slot's name; seventeen points
(every event, filter point, strategy slot and decoratable) named no test at all. Three had a test
that used the constant and never the id (`content.search.run`, `kernel.settings.invalidate`,
`commerce.order.lineKind`): each now pins its id, which is the part a module depends on.

Sabotaged on the commit, each restored with `git checkout --`:

| Break                                                 | Went red                                                          |
| ----------------------------------------------------- | ----------------------------------------------------------------- |
| an entry naming a deprecated point is held as written | AC2: the filter, the three other kinds, and the stricter port     |
| a deprecated slot keeps its entries                   | AC2: the slot fed, and the new slot's rules                       |
| a contract test need not name its point               | AC1: "one its test never names"                                   |
| `kernel.settings.invalidate` loses its `contractTest` | AC1 three times, and `gen:extension-points:check` names the point |
| hygiene lets a stable point go                        | AC3: removed; and removed, changed and demoted                    |
| the boot says nothing                                 | `worker-start.test.ts`: the warning                               |
| the owner's own entries are counted                   | AC2: the count, and "nothing once every unit has moved"           |

## Exit criteria

1. `deps:check` is a gate step, the kernel → module count is zero and a hard rule (T76.8), and the
   cycle ratchet has not grown since T76.1.
2. `test/contract/booking-kind.test.ts`: a fixture module adds the `BOOKING` line kind with no file
   under `src/services/{commerce,order,catalog,cart,checkout}` (T76.5).
3. Every point has a contract test, and `docs/extension-points.md` shows id, kind, stability and
   `since` (T76.7).
4. The gate: see the last run below. `spec:diff` is red by design on the eight `out_of_season`
   rows (#1302), with their rows in `docs/api-versioning.md` and the merge request's label.

**The last gate**, `TEST_WORKERS=5 npm run gate` on `a539540e`: 16 of 17. `test`: 1 293 files,
17 195 passed, none failed. `spec:diff` fails by design on the eight `out_of_season` rows; the 62
other changes it lists are additions. `release:hygiene` against `main` with the merge request's
label: nothing to report.
