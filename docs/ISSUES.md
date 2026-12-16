# Issue index

> **Generated** by `node scripts/gitlab/build-index.mjs` from the GitLab tracker on
> the company's project `quarkino/themes/quarkino-core`. Do not hand-edit — the
> tracker is the state and this is its readable mirror.

**1494 issues** across **57 milestones** · 1414 closed · 80 open

Conventions, labels and the lifecycle: `.claude/skills/issue-tracking/SKILL.md`.

## M82 — Starting a Project on the Core

17/32 closed · What a team needs to start a project on the core and keep taking its releases: the project's own API document and a typed client, its own npm dependencies and build version, a CI template for a fork, a throwaway trial end to end, and a Project Handbook tested by a reader who does not know the core. · Breakdown: `docs/milestones/M82-starting-a-project.md` · Not started.

- [ ] **#1446** `epic` M82 — Starting a Project on the Core
- [x] **#1423** `task` T82.1 — Inventory, and ADR D-009
- [x] **#1424** `task` T82.2 — `projects/project.json`, read by every project command
- [x] **#1425** `task` T82.3 — The project's API document, and `spec:diff` that means something in a fork
- [x] **#1426** `task` T82.4 — A typed client from the project's document
- [x] **#1427** `task` T82.5 — A project's own npm dependency
- [x] **#1428** `task` T82.6 — A project's build says which core it carries
- [x] **#1429** `task` T82.7 — The CI template for a fork
- [ ] **#1430** `task` T82.8 — The trial: from a core tag to a deploy, and one update
- [x] **#1431** `task` T82.9 — The Handbook: the entry point and where things live
- [x] **#1432** `task` T82.10 — The Handbook: the contracts, from a project's side
- [x] **#1433** `task` T82.11 — The Handbook: taking a core release
- [x] **#1434** `task` T82.12 — The Handbook: from a laptop to production
- [ ] **#1435** `task` T82.13 — The documentation test: the protocol, the brief, and the first round
- [ ] **#1436** `task` T82.14 — The fixes, troubleshooting and questions, and the second round
- [ ] **#1437** `task` T82.15 — The Persian summary
- [ ] **#1438** `idea` IDEA-82.1 — A scheduled rebase merge request in a fork
- [ ] **#1439** `idea` IDEA-82.2 — What changed between two core releases, for a project
- [ ] **#1440** `idea` IDEA-82.3 — The project's TypeScript client as a package in the project's registry
- [ ] **#1441** `idea` IDEA-82.4 — Choose the extension points a project may treat as stable
- [ ] **#1442** `idea` IDEA-82.5 — A project's own dev dependencies
- [ ] **#1443** `idea` IDEA-82.6 — A human reading of the Handbook
- [ ] **#1444** `idea` IDEA-82.7 — The core team's working files leave the tree a fork inherits
- [ ] **#1445** `idea` IDEA-82.8 — `audience` on an upgrade note
- [ ] **#1454** `idea` IDEA-82.9 — A module declares the permission its report is gated on
- [x] **#1461** `bug` A project cannot declare its URL columns to the authored-URL guard
- [ ] **#1460** `bug` A project's gate runs the core team's own tests
- [x] **#1452** `bug` BUG-MODULES-02 — the project gate's proof is red on main: the reference module, copied into a project, fails three rules its fixture is never held to
- [x] **#1453** `bug` BUG-MODULES-03 — in a fork, a project's key handed to tooManyRequests is read into the core's list, and gen:error-keys:check fails
- [x] **#1456** `bug` BUG-MODULES-04 — a fork's first run, as the guide writes it, stops three times before the first request
- [x] **#1457** `bug` BUG-MODULES-05 — the Extension request template applies three labels that do not exist, so a project's request is filed unlabelled
- [x] **#1458** `bug` BUG-MODULES-06 — a project's table with a unique slug cannot pass the project gate: the answer goes in a core test's list

## M81 — Real-time Delivery and Services for a Second Product

27/27 closed · A real-time layer in the kernel (stream kinds, topics, a bounded log, SSE and WebSocket, resumption, limits), payments as their own module with payable kinds, top-up products bought through a payment method, outside identities and account absorption, service clients, and channel providers as a contribution with a chat kind and broadcasts. · Breakdown: `docs/milestones/M81-real-time-and-services-for-a-second-product.md` · Not started.

- [x] **#1414** `epic` M81 — Real-time Delivery and Services for a Second Product
- [x] **#1386** `task` T81.1 — Inventory, and ADR D-008
- [x] **#1387** `task` T81.2 — The real-time log: stream kinds, topics, publish and read
- [x] **#1388** `task` T81.3 — The hub and the SSE transport
- [x] **#1389** `task` T81.4 — Limits, shutdown, and what an operator sees
- [x] **#1390** `task` T81.5 — The WebSocket transport, tickets, and the inbox on the layer
- [x] **#1391** `task` T81.6 — A streamed answer from the worker, and the guide
- [x] **#1392** `task` T81.7 — Payments become their own module
- [x] **#1393** `task` T81.8 — A payment for any module's record: payable kinds
- [x] **#1394** `task` T81.9 — A top-up product bought through a payment method
- [x] **#1395** `task` T81.10 — What a person bought, and amounts that refuse before they overflow
- [x] **#1396** `task` T81.11 — Outside identities, and an account that starts from one
- [x] **#1397** `task` T81.12 — One account from two
- [x] **#1398** `task` T81.13 — Service clients: a key for an outside service
- [x] **#1399** `task` T81.14 — A customer's own password
- [x] **#1400** `task` T81.15 — Channel providers as a contribution, and a chat kind
- [x] **#1401** `task` T81.16 — The `chat-bots` module: a provider that sends, a webhook that receives, an invoice that is paid
- [x] **#1402** `task` T81.17 — Broadcasts: one message to an audience
- [x] **#1403** `task` T81.18 — A count and a lock a module can call
- [x] **#1404** `task` T81.19 — Five closed lists, opened
- [x] **#1405** `task` T81.20 — Deactivating somebody who outranks you
- [x] **#1415** `task` T81.21 — How long a session lasts, as the instance's settings
- [x] **#1416** `task` T81.22 — Google's identity as one of the outside identities
- [x] **#1407** `idea` IDEA-81.2 — How long a session lasts, as the instance's settings
- [x] **#1412** `idea` IDEA-81.7 — Google's identity as one of the outside identities
- [x] **#1413** `idea` IDEA-81.8 — The `chat-bots` module: a provider that sends, a webhook that receives, an invoice that is paid
- [x] **#1418** `bug` BUG-AUTH-04 — an operator can erase the account of an operator who outranks them: the delete and its bulk row compare no rank

## M80 — Services for App Back Ends

20/20 closed · The wallet as its own module with a contract any module calls, sign-in by a code sent to an email or a phone as settings say, token sessions for non-browser clients, stable error keys, and a guide and reference module for building a project on the core. · Breakdown: `docs/milestones/M80-services-for-app-back-ends.md` · Not started.

- [x] **#1376** `epic` M80 — Services for App Back Ends
- [x] **#1357** `task` T80.1 — Inventory, and ADR D-007
- [x] **#1358** `task` T80.2 — The wallet becomes its own module
- [x] **#1359** `task` T80.3 — The wallet contract for modules
- [x] **#1360** `task` T80.4 — Wallet reads a client can page and total
- [x] **#1361** `task` T80.5 — Top-up products, and the receipt capability
- [x] **#1362** `task` T80.6 — Every error says which one it is
- [x] **#1363** `task` T80.7 — Cursor pagination, as a second convention
- [x] **#1364** `task` T80.8 — Idempotency-Key on a write that must not happen twice
- [x] **#1365** `task` T80.9 — Signing in with a code: email, phone, or both
- [x] **#1366** `task` T80.10 — SMS by template, and the IPPanel provider
- [x] **#1367** `task` T80.11 — Sessions as tokens, for a client that is not a browser
- [x] **#1368** `task` T80.12 — A client too old to be served
- [x] **#1369** `task` T80.13 — The Cafe Bazaar receipt provider
- [x] **#1370** `task` T80.14 — The project author's guide, and a reference module
- [x] **#1371** `task` T80.15 — Versioned document acceptance
- [x] **#1382** `task` T80.16 — An account's required identifier: email, phone, or both
- [x] **#1384** `task` T80.17 — A gateway that reports delivery only when asked is polled
- [x] **#1372** `idea` IDEA-80.1 — Mobile push (FCM) as a channel provider
- [x] **#1374** `idea` IDEA-80.3 — A column-encryption helper for a module's sensitive columns

## M79 — Product Variants

13/13 closed · An operator declares a product type's variant axes and creates, prices, stocks and retires a product's variants; a shopper picks one and buys it, each variant's hold, sale and stock its own. · Breakdown: `docs/milestones/M79-product-variants.md` · Not started.

- [x] **#1349** `epic` M79 — Product Variants
- [x] **#1338** `task` T79.1 — A product type declares its variant axes
- [x] **#1339** `task` T79.2 — A variant's identity: its combination, its code, its retirement
- [x] **#1340** `task` T79.3 — An operator creates, edits, orders and retires a product's variants
- [x] **#1341** `task` T79.4 — Stock is kept per variant, and an operator can set it
- [x] **#1342** `task` T79.5 — The purchase path acts on the variant the line names
- [x] **#1343** `task` T79.6 — The storefront reads a product's options and variants
- [x] **#1344** `task` T79.7 — Variants import and export
- [x] **#1345** `task` T79.8 — The overview, the docs and the scenarios say what is true
- [x] **#1346** `idea` IDEA-79.1 — Variant options as catalogue facets
- [x] **#1347** `idea` IDEA-79.2 — A variant's own images
- [x] **#1348** `idea` IDEA-79.3 — A server-side variant resolver
- [x] **#1350** `idea` IDEA-79.4 — The order desk adds a product sold by variant

## M78 — The First Custom Project on the New Model

3/8 closed · One real custom project runs from the template with zero core edits, receives core patches through Renovate, and the model is measured. · Breakdown: `docs/milestones/M78-first-custom-project.md` · Not started.

- [ ] **#1268** `epic` M78 — The First Custom Project on the New Model
- [x] **#1261** `task` T78.1 — The pilot repository from the template
- [x] **#1262** `task` T78.2 — The pilot's modules and recipes, with zero core edits
- [ ] **#1263** `task` T78.3 — Renovate for the fleet
- [ ] **#1264** `task` T78.4 — The fleet list and the security fan-out
- [x] **#1265** `task` T78.5 — Exit measurements
- [ ] **#1266** `idea` IDEA-78.1 — A fleet dashboard in the admin panel of a "control" instance
- [ ] **#1267** `idea` IDEA-78.2 — Rings (canary projects get a release a day before the rest)

## M77 — Packaging & Distribution for Custom Projects

1/13 closed · The core ships as versioned packages and a builder image, with CI components, a project template and API reports, so a custom project never forks it. · Breakdown: `docs/milestones/M77-packaging.md` · Not started.

- [ ] **#1260** `epic` M77 — Packaging & Distribution for Custom Projects
- [ ] **#1248** `task` T77.1 — ADR D-006: packaging
- [ ] **#1249** `task` T77.2 — Spikes: S1 (out-of-order migrations), S5 (back-relations), S6 (Renovate)
- [ ] **#1250** `task` T77.3 — The workspace, and the physical moves into packages
- [ ] **#1251** `task` T77.4 — `@quarkino/contracts` and `exports` maps that seal internals
- [ ] **#1252** `task` T77.5 — `quarkino build`: composing a project
- [ ] **#1253** `task` T77.6 — Publishing: the GitLab npm registry, and builder and runtime images
- [ ] **#1254** `task` T77.7 — CI components (`quarkino/ci`)
- [ ] **#1255** `task` T77.8 — The project template, and `quarkino new-module --local`
- [ ] **#1256** `task` T77.9 — API reports for the module API, in every MR
- [ ] **#1257** `task` T77.10 — `apps/reference`: the gate runs on the composed app
- [x] **#1258** `idea` IDEA-77.1 — A fleet list (`fleet.yaml`: project → version → environment) and a fan-out job that ope…
- [ ] **#1259** `idea` IDEA-77.2 — Codemods shipped with majors (`quarkino migrate-code <from> <to>`), the Churn rule in t…

## M76 — Domain Seams & Extension Points

34/34 closed · The kernel stops importing modules; typed after-commit events, value filters, the order-line kind strategy and a search slot become stable extension points. · Breakdown: `docs/milestones/M76-domain-seams.md` · Not started.

- [x] **#1247** `epic` M76 — Domain Seams & Extension Points
- [x] **#1310** `task` Count a module's table read through the Prisma client as a module edge (after T76.2)
- [x] **#1237** `task` T76.1 — dependency-cruiser in the gate, with a ratchet (spike S4)
- [x] **#1238** `task` T76.2 — Kernel → module edges inverted
- [x] **#1239** `task` T76.3 — Typed domain events: after-commit, notify-only, beside `notify()`
- [x] **#1240** `task` T76.4 — Value filters at three named points
- [x] **#1241** `task` T76.5 — The order-line kind strategy
- [x] **#1242** `task` T76.6 — The search provider slot, and declared decoration
- [x] **#1243** `task` T76.7 — The extension-point contract: ids, stability, `since`, deprecation, contract tests
- [x] **#1244** `task` T76.8 — The kernel imports no module: the rule made hard
- [x] **#1288** `idea` IDEA-72.4 — Content's and engagement's surfaces leave the kernel, and their capabilities with them
- [x] **#1246** `idea` IDEA-76.2 — Webhook subscriptions to domain events for external systems (signed, retried)
- [x] **#1315** `idea` IDEA-76.4 — currencies and exchange rates are the kernel's (amends D70.1)
- [x] **#1318** `idea` IDEA-76.5 — a translatable record type is contributed by its module, not listed by the kernel
- [x] **#1319** `idea` IDEA-76.6 — an asset's deletion reaches content's caches without the media service naming them
- [x] **#1322** `idea` IDEA-76.7 — a service supplied in person is taxed by its own place-of-supply rule
- [x] **#1332** `bug` BUG-AUTH-03 — a new account's provisioning that throws answers 500 over an account already written
- [x] **#1328** `bug` BUG-I18N-01 — GET /admin/i18n/translatable/entry/{id} answers 500: its answer is not the shape the route declares
- [x] **#1313** `bug` BUG-IMPORT-01 — the price import preview's resolved effect is dropped from the response
- [x] **#1326** `bug` BUG-INVOICE-01 — an invoice carries only the reverse-charge note, citing the services article for goods
- [x] **#1323** `bug` BUG-MEDIA-02 — a field set an attachment group binds can be deleted, and certificate uploads then fail
- [x] **#1314** `bug` BUG-MODULES-01 — without commerce, the claim ageing sweep still runs and consumes alerts nobody receives
- [x] **#1331** `bug` BUG-MONEY-01 — a currency's minor unit can change while wallets, prices and price history hold amounts in it
- [x] **#1321** `bug` BUG-NOTIFY-06 — a consent-gated message carries no unsubscribe link, and the signed link it was meant to carry is refused
- [x] **#1327** `bug` BUG-RECIPES-01 — taking back a recipe’s feature step pins the default as a row, and is refused while the feature’s module is off
- [x] **#1316** `bug` BUG-TAX-03 — an order records only the goods' tax snapshot, so every order is a PHYSICAL supply to the tax report
- [x] **#1317** `bug` BUG-TAX-04 — the tax preview counts its one address as two items of evidence, and reports the two-matching rule met
- [x] **#1325** `bug` BUG-TAX-06 — a partial refund of a mixed-treatment order takes back the order's average tax, not the refunded lines'
- [x] **#1308** `bug` BUG-TESTING-04 — the cache-invalidation scan spends eight minutes of CPU collecting, which the runner's per-file time does not show
- [x] **#1309** `bug` BUG-TESTING-05 — the cache scan reads a method call as a call to every function of that name, so three caches' guard passes any write
- [x] **#1311** `bug` BUG-TESTING-06 — the cache scan sees a write only as prisma.<model> inside a repository, so about 88 writes of cached models are in no rule's population
- [x] **#1312** `bug` BUG-TESTING-07 — functionBlocks reads a function-typed parameter on its own line as a callback, and gives the rest of the function to it
- [x] **#1320** `bug` BUG-TESTING-08 — functionBlocks gives a method shorthand member's body to the block above it, so a read is reported under a neighbour's name
- [x] **#1329** `bug` BUG-TESTING-09 — the storefront search-link case found no result once on CI

## M75 — The 1.0.0 Release Gate

13/15 closed · An API freeze review, the final squash and migration lock, release candidates soaked on stage with a security review, then 1.0.0. · Breakdown: `docs/milestones/M75-release-gate-1.0.md` · Not started.

- [x] **#1236** `epic` M75 — The 1.0.0 Release Gate
- [x] **#1355** `task` Nothing adds a release's migrations to RELEASED.lock
- [x] **#1352** `task` preflight and doctor accept env secrets that share one value
- [x] **#1229** `task` T75.1 — API freeze review, and the SemVer switch
- [x] **#1230** `task` T75.2 — The final squash, and the released-migration lock
- [x] **#1231** `task` T75.3 — Release candidates: rc tags, a stage rehearsal, a security review, the budgets
- [x] **#1232** `task` T75.4 — Cutting 1.0.0
- [x] **#1233** `task` T75.5 — After 1.0: the 1.1 train
- [x] **#1353** `task` The OpenAPI document's info.version is the constant 1.0.0
- [x] **#1211** `idea` IDEA-73.2 — Online migration linting (`squawk` or similar) inside `db:check` for lock-heavy statements
- [ ] **#1234** `idea` IDEA-75.1 — A public changelog page generated from the releases, for customers
- [ ] **#1235** `idea` IDEA-75.2 — A 1.0 security audit by a third party
- [x] **#1245** `idea` IDEA-76.1 — An event replay tool for ops (re-deliver a dead-lettered event after a fix)
- [x] **#1269** `idea` IDEA-P1.1 — `quarkino doctor`
- [x] **#1354** `bug` A cross-site form can write with a signed-in person's cookie when SameSite is none

## M74 — Release Engineering: versions, install, upgrade

17/20 closed · Semantic releases and immutable image tags, a quarkino CLI that installs and upgrades with preflight and history, and upgrade tests on every release (source: #1149). · Breakdown: `docs/milestones/M74-release-engineering.md` · Not started.

- [x] **#1228** `epic` M74 — Release Engineering: versions, install, upgrade
- [x] **#1283** `task` Remove the job schedulers of a module the build no longer contains
- [x] **#1213** `task` T74.1 — ADR D-005: versions, support window and upgrade paths
- [x] **#1214** `task` T74.2 — The release job: semantic-release on GitLab, manual, with an rc channel
- [x] **#1215** `task` T74.3 — Release hygiene checks: the breaking marker and upgrade notes
- [x] **#1216** `task` T74.4 — Image tags, OCI labels, and a cleanup policy that keeps releases
- [x] **#1217** `task` T74.5 — The version surface
- [x] **#1218** `task` T74.6 — The `quarkino` CLI
- [x] **#1219** `task` T74.7 — Preflight: what an install or upgrade must find before it writes
- [x] **#1220** `task` T74.8 — Upgrade orchestration: lock, history, notification, and the schema-behind refusal
- [x] **#1221** `task` T74.9 — The compose bundle for installs
- [x] **#1222** `task` T74.10 — Install, upgrade and rollback tested in CI
- [x] **#1223** `task` T74.11 — Install, upgrade and support documents
- [x] **#1224** `idea` IDEA-74.1 — SBOM (CycloneDX) and image signing (cosign) attached to every release
- [ ] **#1225** `idea` IDEA-74.2 — Opt-in update check against the GitLab releases API, off by default, shown in `/admin/s…
- [ ] **#1226** `idea` IDEA-74.3 — Maintenance mode during upgrade (API answers 503 with `Retry-After` while the lock is h…
- [ ] **#1227** `idea` IDEA-74.4 — Background migrations (batched data migrations that run after the deploy, with a "must…
- [x] **#1295** `spike` SPIKE — Wrap each migration in BEGIN/COMMIT, now that Prisma applies one statement at a time?
- [x] **#1296** `chore` Record the registry cleanup's first run and the retirement of latest (T74.4)
- [x] **#1149** `feature` Versioning, and what an install and an update actually require

## M73 — Data-layer Conventions & Migration Squash

10/10 closed · Module-owned migrations with a naming and header convention, a db:check of seven invariants, and a squash proved identical to the chain. · Breakdown: `docs/milestones/M73-data-layer-and-squash.md` · Not started.

- [x] **#1212** `epic` M73 — Data-layer Conventions & Migration Squash
- [x] **#1202** `task` T73.1 — ADR D-004: data-layer rules and migration policy
- [x] **#1203** `task` T73.2 — The schema as a folder (spike S2), and the model-count guard
- [x] **#1204** `task` T73.3 — `db:check`: the migration invariants as a gate step
- [x] **#1205** `task` T73.4 — The data contract, and composite-key support
- [x] **#1206** `task` T73.5 — The squash tool and its equivalence proof
- [x] **#1207** `task` T73.6 — Squash #1 executed; databases recreated; `ENCRYPTION_KEY` rotated
- [x] **#1208** `task` T73.7 — `docs/migrations.md`: authoring, expand/contract, and the squash runbook
- [x] **#1209** `task` T73.8 — Prisma pinned exactly, and the Prisma 8 watch
- [x] **#1210** `idea` IDEA-73.1 — Postgres schemas per module (`commerce.*`), for ownership visible in SQL and `pg_dump -…

## M72 — Open Registries & Module-aware Guards

18/18 closed · Every closed registry opens to module contributions through one compose-and-freeze protocol, and every guard reads the composed set. · Breakdown: `docs/milestones/M72-open-registries.md` · Not started.

- [x] **#1201** `epic` M72 — Open Registries & Module-aware Guards
- [x] **#1189** `task` T72.1 — The contribution protocol: slots, compose, freeze, and a generated catalogue
- [x] **#1190** `task` T72.2 — Back-office registries open
- [x] **#1191** `task` T72.3 — Domain registries open
- [x] **#1192** `task` T72.4 — Provider registries by manifest, not by side-effect import
- [x] **#1193** `task` T72.5 — Capabilities: kernel plus module-declared, grants as reference data
- [x] **#1194** `task` T72.6 — i18n: locales and catalogues from kernel, modules and configuration
- [x] **#1195** `task` T72.7 — Model-keyed registries keyed by (module, model)
- [x] **#1196** `task` T72.8 — Pinned counts become kernel counts plus membership
- [x] **#1197** `task` T72.9 — Toggles honoured everywhere: the worker, `notify()`, and the service-only gates
- [x] **#1198** `task` T72.10 — The fixture module contributes to every slot
- [x] **#1199** `idea` IDEA-72.1 — `GET /admin/extension-points`, the generated catalogue served to developers of project…
- [x] **#1200** `idea` IDEA-72.2 — Deprecation metadata per slot (`since`, `deprecatedIn`, a runtime warning counter), per…
- [x] **#1287** `idea` IDEA-72.3 — A module places a sidebar item in another unit's group
- [x] **#1289** `bug` BUG-NOTIFY-04 — an SMS addressed to a phone number is sent to nobody, and not recorded
- [x] **#1292** `bug` BUG-PRICES-01 — The price import attaches an override to another product's unit
- [x] **#1293** `bug` BUG-PRICES-02 — An admin price edit can update a unit's override instead of the product's price
- [x] **#1294** `bug` BUG-PRICES-03 — A unit's base-price override cannot be stored, and price-list rows lost their uniqueness

## M71 — Data Lifecycle: reference data, bootstrap, recipes

17/20 closed · The monolithic seed splits into converging reference data, a once-only bootstrap with no default password, declarative recipes with provenance, and test fixtures. · Breakdown: `docs/milestones/M71-data-lifecycle.md` · Not started.

- [x] **#1188** `epic` M71 — Data Lifecycle: reference data, bootstrap, recipes
- [x] **#1172** `task` T71.1 — ADR D-003 and the seed inventory
- [x] **#1173** `task` T71.2 — The reference-data registry, `syncReferenceData`, and its ledger
- [x] **#1174** `task` T71.3 — Kernel reference data ported
- [x] **#1175** `task` T71.4 — Content, commerce and engagement reference data ported
- [x] **#1176** `task` T71.5 — Rows inserted by migrations are reproduced by sync
- [x] **#1177** `task` T71.6 — Bootstrap: the instance's first identity, once
- [x] **#1178** `task` T71.7 — The recipe format: JSON Schema, inputs, step kinds
- [x] **#1179** `task` T71.8 — The recipe engine: plan, apply, remove, and the ledger
- [x] **#1180** `task` T71.9 — The first-party recipes: `corporate-site`, `shop`, `showcase`, `demo-users`
- [x] **#1181** `task` T71.10 — `installInstance()` and `upgradeInstance()` replace `seedInstance()`
- [x] **#1182** `task` T71.11 — Tests re-homed onto reference data and fixtures
- [x] **#1183** `task` T71.12 — Legacy seed removed; `docs/data-lifecycle.md`
- [x] **#1184** `idea` IDEA-71.1 — Forced password change on first login for bootstrap-created accounts
- [ ] **#1185** `idea` IDEA-71.2 — `GET/POST /admin/recipes`: plan and apply from the panel, including an uploaded or AI-g…
- [ ] **#1186** `idea` IDEA-71.3 — Recipe export: turn an instance's content types, menus and settings into a recipe
- [ ] **#1187** `idea` IDEA-71.4 — Recipe diff: plan a newer version of an applied recipe against the instance
- [x] **#1286** `bug` BUG-CATALOG-02 — The public catalogue hard-codes a former client's product facets
- [x] **#1285** `bug` BUG-CONTENT-01 — rich text is stored and served unsanitised
- [x] **#1284** `bug` BUG-MEDIA-01 — the import file policy refuses JSONL on every real install

## M70 — Module Contract & Composition

12/13 closed · A kernel plus content, commerce and engagement modules declared by one contract, composed at install time, with the boot cost counted first (#1148). · Breakdown: `docs/milestones/M70-module-contract.md` · Not started.

- [x] **#1171** `epic` M70 — Module Contract & Composition
- [x] **#1148** `task` T70.0 — Boot cost is counted before composition changes
- [x] **#1160** `task` T70.1 — ADR D-002: the extension model, the module map, and spike S3
- [x] **#1161** `task` T70.2 — `defineModule`, the module registry, and the generated module table
- [x] **#1162** `task` T70.3 — Module selection: `QUARKINO_MODULES`, validated at boot
- [x] **#1163** `task` T70.4 — `buildApp({ modules })`: routes and app lifecycle composed from manifests
- [x] **#1164** `task` T70.5 — `startWorker({ modules })`: workers, queues and schedules from manifests
- [x] **#1165** `task` T70.6 — Features owned by modules; a disabled module's features vanish
- [x] **#1166** `task` T70.7 — Proof move: `newsletter` into `src/modules/engagement/newsletter/`
- [x] **#1167** `task` T70.8 — A fixture module, and the disabled-module contract tests
- [x] **#1168** `task` T70.9 — `docs/modules.md`: the one page
- [x] **#1169** `idea` IDEA-70.1 — `GET /admin/system/modules` for the panel: enabled modules and their features
- [ ] **#1170** `idea` IDEA-70.2 — Share one built app per test worker

## M69 — Clean Slate: client identity out, guard in

13/14 closed · Every client name and trace leaves the core, a neutrality guard keeps it out, and the instance secrets are provisioned and rotatable. · Breakdown: `docs/milestones/M69-clean-slate.md` · Not started.

- [x] **#1159** `epic` M69 — Clean Slate: client identity out, guard in
- [x] **#1150** `task` T69.1 — The client denylist and `neutrality:check`, in ratchet mode
- [x] **#1151** `task` T69.2 — Seed content neutralised, structure kept
- [x] **#1152** `task` T69.3 — Test suite neutralised
- [x] **#1153** `task` T69.4 — Source, schema comments, scripts, tooling and live docs
- [x] **#1154** `task` T69.5 — Secrets: `OTP_PEPPER` provisioned, the shared development secrets rotated
- [x] **#1155** `task` T69.6 — Product overview: two claims corrected to the truth
- [x] **#1156** `task` T69.7 — The sweep to zero tolerance
- [x] **#1157** `idea` IDEA-69.1 — A pre-commit hook running `neutrality:check` on staged files only (sub-second)
- [ ] **#1158** `idea` IDEA-69.2 — Denylist from a CI variable instead of a file, for the day the repository goes public
- [x] **#1275** `bug` BUG-NOTIFY-02 — every instance's email wears one client's logo and palette
- [x] **#1276** `bug` BUG-NOTIFY-03 — every email is declared English and left-to-right, whatever its language
- [x] **#1277** `bug` BUG-SECURITY-01 — rotating the session key silently lifts every IP-address block
- [x] **#1282** `docs` DOCS — the product overview marks about forty shipped capabilities as planned

## M62b — Instance Readiness

6/6 closed · Round C, split from M62. Overrides a tenant actually gets, a second gateway that proves the seam is real, demo data, an onboarding tour and a buyer's library. Breakdown: docs/milestones/M62b-instance-readiness.md

- [x] **#674** `task` T62.1 — The per-organisation override, decided and then made true
- [x] **#2** `task` T62.4 — A second gateway that really charges
- [x] **#28** `task` T62.6 — dummy, a demo instance somebody can open
- [x] **#8** `task` T62.7 — /me/onboarding and the tour as content
- [x] **#1** `task` T62.8 — The buyer's library and re-download
- [x] **#672** `other` OrganizationSetting is an overlay no reader consults, so every operator-tunable value is instance-wide

## M62a — Locale Readiness

2/2 closed · Round C, split from M62. Does the product speak the instance's calendar, in both directions, and can it hand a customer a document that reads correctly in their script? Breakdown: docs/milestones/M62a-locale-readiness.md

- [x] **#316** `idea` IDEA-40.7 — Invoice PDF rendering
- [x] **#405** `idea` IDEA-43.8 — Jalali calendar support across the product

## M68 — Round-5 Correctness Tail

4/4 closed · Round 6. Four defects round 5 found and deliberately did NOT fix, because fixing each inside the milestone that found it would have buried a behaviour change where no reviewer would look. Three of the four are cases where the system believes something it cannot prove: a refund ledger with no gateway reference (#677), a held ERROR claim with no operator path out (#678), and a spend alert summing minor units across currencies (#686) — the control the owner's uncapped spend policy depends on. Brief: docs/milestones/R6-D-m68-correctness-tail.md + docs/milestones/lane-contract.md

- [x] **#677** `task` A refund cannot record the gateway's own reference, so the attempt ledger cannot be reconciled
- [x] **#678** `idea` An indeterminate refund holds its claim forever — an operator needs a way to resolve a stuck attempt
- [x] **#681** `bug` notify() sends push to an email address, so the first event to declare push would deliver to nobody
- [x] **#686** `bug` The metered-spend alert sums minor units across currencies, so the control the missing ceiling relies on fires at the wrong point

## M67 — Inventory & Fulfilment Depth

5/5 closed · Round C of the post-M42 programme. Stocktake, cost of goods, and the shipping rules physical attributes should already drive.

- [x] **#247** `idea` IDEA-38.2 — Cost of goods on the movement
- [x] **#249** `idea` IDEA-38.4 — Stocktake mode
- [x] **#251** `idea` IDEA-38.6 — Fragile/oversize shipping rules
- [x] **#252** `idea` IDEA-38.7 — Serial-based warranty registration
- [x] **#400** `idea` IDEA-43.3 — Margin reporting

## M66 — Engagement & Discovery Depth

3/3 closed · Round C of the post-M42 programme. Reading depth, related content and a visitor's own saved searches.

- [x] **#427** `idea` IDEA-44.2 — Reading time and scroll depth
- [x] **#430** `idea` IDEA-44.5 — Related content from the relation graph
- [x] **#433** `idea` IDEA-44.8 — Saved filter searches for visitors

## M65 — SEO, Redirects & Short Links Depth

6/6 closed · Round C of the post-M42 programme. Pattern redirects, canonicals, outbound-link health and the measurable side of a short link.

- [x] **#497** `idea` IDEA-47.2 — Regex or pattern redirects
- [x] **#498** `idea` IDEA-47.3 — QR codes for short links
- [x] **#499** `idea` IDEA-47.4 — UTM and campaign attribution on short links
- [x] **#503** `idea` IDEA-47.8 — Broken outbound links
- [x] **#504** `idea` IDEA-47.9 — Sitemap ping on regeneration
- [x] **#505** `idea` IDEA-47.10 — Canonical URL management

## M64 — Security & Session Assurance

3/3 closed · Round C of the post-M42 programme. A read-only impersonation, a reviewable support trail, and a challenge when a sign-in looks wrong.

- [x] **#170** `idea` IDEA-34.1 — Impersonation read-only mode
- [x] **#171** `idea` IDEA-34.2 — Support session recording
- [x] **#173** `idea` IDEA-34.4 — Suspicious sign-in challenge

## M63 — Membership & Composition Depth

6/6 closed · Round C of the post-M42 programme. Member-only pricing, early access, trials, and blocks that know their audience.

- [x] **#474** `idea` IDEA-46.2 — Global blocks
- [x] **#475** `idea` IDEA-46.3 — Scheduled block visibility
- [x] **#518** `idea` IDEA-48.2 — Trials and promotional offers
- [x] **#521** `idea` IDEA-48.5 — Member-only pricing
- [x] **#522** `idea` IDEA-48.6 — Early-access windows as a first-class scheduling concept
- [x] **#526** `idea` IDEA-48.10 — Physical membership benefits

## M61 — Translation & AI Economics

8/8 closed · Round C of the post-M42 programme. The ledger measures cost precisely and value not at all. Translation memory, a glossary, provider fallback, suggestion-quality feedback — and a slug generator that currently throws on any non-Latin title. Breakdown: docs/milestones/M61-translation-ai-economics.md

- [x] **#451** `idea` IDEA-45.1 — Translation memory
- [x] **#452** `idea` IDEA-45.2 — Glossary and do-not-translate terms
- [x] **#453** `idea` IDEA-45.3 — Human review workflow for machine translations
- [x] **#454** `idea` IDEA-45.4 — Bulk translate from a listing
- [x] **#455** `idea` IDEA-45.5 — Image alt text from the image itself
- [x] **#457** `idea` IDEA-45.7 — Suggestion quality feedback
- [x] **#459** `idea` IDEA-45.9 — Locale-aware slug transliteration
- [x] **#460** `idea` IDEA-45.10 — Provider fallback

## M60 — Media Depth & Direct Uploads

12/12 closed · Round C of the post-M42 programme. Stop routing file bytes through the application process: a presigned POST grant derived from the upload policy, a confirm step that verifies before an Asset exists, and an orphan sweep. Plus focal points, scanning and per-policy storage. Breakdown: docs/milestones/M60-media-depth-direct-uploads.md

- [x] **#727** `task` T60.1 — A storage interface that can presign and can look ✍️
- [x] **#728** `task` T60.2 — UploadGrant, and the registries a new model owes
- [x] **#202** `task` T60.3 — Grant issuance: POST /media/uploads
- [x] **#203** `task` T60.4 — The confirm step
- [x] **#204** `task` T60.5 — The orphan sweep
- [x] **#208** `task` T60.6 — A scan verdict, and what it gates
- [x] **#50** `task` T60.7 — The mode flag, and the fallback that is not a stub
- [x] **#207** `task` T60.8 — Focal point per image
- [x] **#209** `task` T60.9 — Per-policy storage backend
- [x] **#211** `task` T60.10 — Attachment metadata as a field-set
- [x] **#729** `task` T60.11 — The two runbooks and the documentation
- [x] **#210** `idea` IDEA-36.4 — `fee_unit`-style measured media

## M59 — Reporting Depth

8/8 closed · Round C of the post-M42 programme. Drill-through, annotations, anomaly alerts and the reports the later milestones earned.

- [x] **#726** `task` T59.1 — Pin what a report costs to add
- [x] **#399** `task` T59.2 — Drill-through: open the records behind a number
- [x] **#403** `task` T59.3 — Anomaly alerts on the existing scheduler
- [x] **#402** `task` T59.4 — Annotations against a report period
- [x] **#401** `task` T59.5 — Cohort retention
- [x] **#347** `task` T59.6 — Notification analytics
- [x] **#480** `task` T59.7 — Block usage
- [x] **#523** `task` T59.8 — Membership reporting

## M58 — Field Registry Depth

7/7 closed · Round B of the post-M42 programme, and the second half of M35: conditional visibility, field-level permission, reusable field sets, computed values and a deprecation mechanism. M35 unified field TYPES; the sale-rules panel registry still privately carries four capabilities the unified registry never received, so this milestone is promotion and retirement. Breakdown: docs/milestones/M58-field-registry-depth.md

- [x] **#174** `idea` IDEA-34.5 — Profile completeness as data
- [x] **#175** `idea` IDEA-34.6 — Field groups as tabs
- [x] **#188** `idea` IDEA-35.1 — Conditional field visibility
- [x] **#191** `idea` IDEA-35.4 — Computed / derived fields
- [x] **#192** `idea` IDEA-35.5 — Field-level permissions
- [x] **#193** `idea` IDEA-35.6 — Cross-surface field templates
- [x] **#194** `idea` IDEA-35.7 — Deprecation on a field type

## M57 — Import / Export Follow-ups

9/9 closed · Round 6. M42's engine works; this is its own backlog — nine small pieces on proven machinery, in a subsystem no other lane touches. Its spine is #372 (customer and content-entry importers), which decides whether a second white-label instance can bring its data in at all; the rest improve an operator's afternoon. Includes #673, the one acceptance criterion M42 delivered unmet and split out rather than dropping. Brief: docs/milestones/R6-E-m57-import-export-followups.md + docs/milestones/lane-contract.md

- [x] **#673** `task` Import preview: show the RESOLVED price effect, not only the stored figure (T42.3d AC6)
- [x] **#370** `idea` IDEA-42.1 — Scheduled recurring exports to an external destination
- [x] **#372** `idea` IDEA-42.3 — More importers
- [x] **#373** `idea` IDEA-42.4 — Import templates
- [x] **#374** `idea` IDEA-42.5 — Scaffolding commands
- [x] **#375** `idea` IDEA-42.6 — Export as a saved-view action
- [x] **#376** `idea` IDEA-42.7 — Column-set presets per exporter
- [x] **#377** `idea` IDEA-42.8 — JSON and JSONL formats
- [x] **#496** `idea` IDEA-47.1 — Redirect import and export

## M56 — Operator Safety & Data Hygiene

6/6 closed · Round 6. The safety devices around the two operations that cannot be undone — deleting data and disclosing it. #231 first: there is a scheduled delete loop over production with no way to see what it will take. Owner decision: #379's export quota is a soft ceiling that alerts and does not block, on the metered-provider policy's reasoning. Brief: docs/milestones/R6-C-m56-operator-safety.md + docs/milestones/lane-contract.md

- [x] **#212** `idea` IDEA-36.6 — Orphan asset report
- [x] **#213** `idea` IDEA-36.7 — Policy simulation endpoint
- [x] **#226** `idea` IDEA-37.1 — "Who changed this field" reverse lookup
- [x] **#227** `idea` IDEA-37.2 — Label visibility per operator
- [x] **#231** `idea` IDEA-37.6 — Retention dry-run
- [x] **#379** `idea` IDEA-42.10 — Export quota per operator

## M55 — Pricing History, Coupon Rulebooks & Demand Signals

8/8 closed · Round 6. What the catalogue costs, what may discount it, and what the demand for it is. #556 goes FIRST because price history cannot be backfilled — every week without capture is permanently absent from every chart. Owner decisions taken: a periodic aggregate not a change log, and #429's alerts are transactional not marketing. Brief: docs/milestones/R6-B-m55-pricing-history.md + docs/milestones/lane-contract.md

- [x] **#666** `task` Best sellers can go net of returns now that M40's claims exist — but only by units
- [x] **#250** `idea` IDEA-38.5 — `sale_period` / seasonal availability
- [x] **#426** `idea` IDEA-44.1 — Trending content
- [x] **#429** `idea` IDEA-44.4 — Price-drop and back-in-stock alerts from favourites
- [x] **#434** `idea` IDEA-44.9 — Bot and crawler classification
- [x] **#555** `idea` IDEA-QUARK.3 — Coupon rulebooks
- [x] **#556** `idea` IDEA-QUARK.4 — Price history: what a thing cost, over time
- [x] **#687** `bug` A coupon's rules are not frozen at redemption — editing a live coupon rewrites the reasoning behind every past order

## M54 — Person & Place Data

11/11 closed · Round B of the post-M42 programme. A person may hold more than one number, and a place becomes something the system can query.

- [x] **#557** `task` T54.1 — UserPhone: contact numbers, and the identity column left alone
- [x] **#719** `task` T54.2 — The Division model and every registry that must know
- [x] **#720** `task` T54.3 — The tree rules, reused from Term and not rewritten
- [x] **#721** `task` T54.4 — Administering the tree
- [x] **#722** `task` T54.5 — Address.divisionId, beside the free text
- [x] **#723** `task` T54.6 — A shipping zone that can name a place
- [x] **#724** `task` T54.7 — A coupon that can gate on where it is going
- [x] **#725** `task` T54.8 — Retire Province
- [x] **#554** `task` T54.9 — Seed the tree, and record where it came from
- [x] **#172** `idea` IDEA-34.3 — Session location hint from IP
- [x] **#711** `bug` The only copyleft runtime dependency is GPL-3.0, and the programme distributes instances

## M53 — Test-Suite Economics & Developer Loop

11/11 closed · Round 6, and it MERGES FIRST — it changes the instrument that judges every other lane's code. The suite is currently lying in three known ways: #684 (a table with no FK survives every reset), #682 (a module-scoped queue mock outlives resetDatabase), #680 (the org-scope registry needs exemptions that go stale, and one did — #679). Brief: docs/milestones/R6-A-m53-test-suite-economics.md + docs/milestones/lane-contract.md

- [x] **#668** `task` Consolidate the remaining ~47 hand-rolled Redis doubles onto the shared one
- [x] **#680** `task` The organisation-scope registry cannot see a narrowing it receives, so it needs exemptions that go stale
- [x] **#22** `idea` IDEA-30.2 — Test-impact selection from the dependency graph
- [x] **#30** `idea` IDEA-30.9 — Cheaper per-test database reset
- [x] **#682** `bug` A module-scoped queue mock survives resetDatabase, so every negative queue assertion may be reading the previous test
- [x] **#669** `bug` An order-dependent test: enterWith leaks an injected request's actor into the test body
- [x] **#684** `bug` resetDatabase truncates a hand-written list, so any table without a foreign key survives every test
- [x] **#10** `chore` Commerce mega HTTP capstone e2e (catalog→cart→checkout→refund + rules-changed invariant)
- [x] **#126** `chore` Make the generated issue index Prettier-clean by construction
- [x] **#12** `chore` Verify golden-fixture parity via prisma migrate reset + seed
- [x] **#9** `docs` Rewrite the README to be project-specific

## M52 — Curated Collections & Editorial Ordering

10/10 closed · Round A of the post-M42 programme. An editor assembles and orders a set of things without a developer.

- [x] **#431** `task` T52.1 — verify what is already built, and declare what is not
- [x] **#713** `task` T52.2 — Collection and CollectionItem, and every registry that must know
- [x] **#714** `task` T52.3 — Collection administration, and the capability that gates it
- [x] **#715** `task` T52.4 — Membership: add, remove, and refuse the ambiguous cases
- [x] **#716** `task` T52.5 — Reorder: one request, atomic, and no duplicate position is even representable
- [x] **#717** `task` T52.6 — The public read: omit what the caller may not see, and do not describe it either
- [x] **#718** `task` T52.7 — Locale: the stored anchor, the rendered sister, and the delete that must not orphan
- [x] **#458** `task` T52.8 — Entry templates: never published, never public, and never by remembering
- [x] **#482** `task` T52.9 — Copy a row between pages
- [x] **#553** `idea` IDEA-QUARK.1 — Curated, ordered, cross-model collections

## M51 — Notification Preferences & Delivery Truth

11/11 closed · Round A of the post-M42 programme. A recipient chooses what reaches them, and every send says what actually happened. Brief: docs/milestones/R5-C-m51-notification-preferences.md + docs/milestones/R5-shared-lane-contract.md

- [x] **#228** `idea` IDEA-37.3 — Remark mentions and notification
- [x] **#317** `idea` IDEA-40.8 — Claim SLA and ageing alerts
- [x] **#341** `idea` IDEA-41.1 — Per-user channel preferences
- [x] **#342** `idea` IDEA-41.2 — Delivery receipts and read tracking
- [x] **#343** `idea` IDEA-41.3 — Template preview and test send
- [x] **#344** `idea` IDEA-41.4 — Event groups
- [x] **#346** `idea` IDEA-41.6 — Digest notifications
- [x] **#349** `idea` IDEA-41.9 — Provider cost reporting
- [x] **#350** `idea` IDEA-41.10 — Localised sender identity per channel
- [x] **#685** `bug` request.localeCode is always undefined inside a handler — the locale plugin resolves on onSend
- [x] **#671** `bug` Two membership notifications are declared marketing, so the members who need them most never get them

## M50 — Money Traceability & Order Effects

7/7 closed · Round A of the post-M42 programme. An order's money and side effects become records that can be read back, not flags. Brief: docs/milestones/R5-B-m50-money-traceability.md + docs/milestones/R5-shared-lane-contract.md

- [x] **#229** `idea` IDEA-37.4 — Timeline as the customer-facing order tracker
- [x] **#278** `idea` IDEA-39.2 — Order close and reopen as an accounting boundary
- [x] **#280** `idea` IDEA-39.4 — Handover record
- [x] **#284** `idea` IDEA-39.8 — Releasing a coupon redemption
- [x] **#285** `idea` IDEA-39.9 — An effect ledger instead of effect flags
- [x] **#667** `idea` Record refund attempts, so a failed or indeterminate refund leaves a trace
- [x] **#552** `bug` Two shipped capability-grant migrations insert blind and fail on a truncated roles table

## M49 — List Contract Completeness & API Governance

9/9 closed · Round A of the post-M42 programme. The baseline every list endpoint inherits, and the CI gates that keep the contract honest. Brief: docs/milestones/R5-A-m49-list-contract.md + docs/milestones/R5-shared-lane-contract.md. NOTE: this lane merges LAST of the round — it adds two rules that constrain the other lanes' endpoints.

- [x] **#21** `idea` IDEA-30.1 — OpenAPI breaking-change gate
- [x] **#25** `idea` IDEA-30.5 — Generated API collection
- [x] **#26** `idea` IDEA-30.6 — Rate-limit policy audit
- [x] **#558** `idea` IDEA-QUARK.6 — An id-set filter on every list: ids and notIds
- [x] **#560** `idea` IDEA-QUARK.8 — Filter by creator and owner, as a choice rather than only a scope
- [x] **#683** `bug` An ordinary rate limit answers BAD_REQUEST, so the abuse gate's blocked addresses are distinguishable after all
- [x] **#675** `bug` BUG — the entry search branch bounds updatedAt on created_at
- [x] **#679** `bug` GET /admin/entries returns and counts other organisations' entries
- [x] **#561** `spike` IDEA-QUARK.9 — Sparse fieldsets

## M48 — Memberships & Gated Content

23/23 closed · Membership plans and subscriptions, entitlement checks gating content and media, and renewal, expiry and quota accounting. · Breakdown: `docs/milestones/M48-memberships-gated-content.md` · Not started.

- [x] **#116** `epic` M48 — Memberships & Gated Content
- [x] **#506** `task` T48.0a — Owner gate: is membership real, and how is it billed
- [x] **#113** `task` T48.1 — Membership plans and subscriptions
- [x] **#507** `task` T48.1a — MembershipPlan and the three volume models
- [x] **#508** `task` T48.1b — Subscription lifecycle and the per-category constraint
- [x] **#509** `task` T48.1c — Purchase through the existing order pipeline
- [x] **#510** `task` T48.1d — Operator grant and the CustomerGroup mapping
- [x] **#114** `task` T48.2 — Entitlements gating content, media and privileges
- [x] **#511** `task` T48.2a — The entitlement registry and resolution service
- [x] **#512** `task` T48.2b — Gates on every read path
- [x] **#513** `task` T48.2c — The non-member experience
- [x] **#115** `task` T48.3 — Renewal, expiry and quota accounting
- [x] **#514** `task` T48.3a — The append-only usage ledger and derived balance
- [x] **#515** `task` T48.3b — The scheduled lifecycle sweep
- [x] **#516** `task` T48.3c — Grace, renewal and reminders
- [x] **#574** `task` T48.4a — The mandate: extending the payment provider contract
- [x] **#575** `task` T48.4b — The recurring charge run, idempotent, with dunning
- [x] **#576** `task` T48.4c — The customer's control of their own mandate
- [x] **#517** `idea` IDEA-48.1 — Recurring card billing and dunning: explicitly deferred by #116 unless the owner brings…
- [x] **#519** `idea` IDEA-48.3 — Gift memberships: buy for someone else
- [x] **#520** `idea` IDEA-48.4 — Tiered plans with upgrade and downgrade proration: the category constraint makes "one a…
- [x] **#524** `idea` IDEA-48.8 — Organisation memberships: the precedent carries `organization_id` on its subscription
- [x] **#525** `idea` IDEA-48.9 — Entitlement-aware search ranking: members' content ranked for members rather than merel…

## M47 — Links, Redirects & Abuse Control

21/21 closed · A broken-link collector feeding a redirect manager, short links with click analytics, persistent IP blocking per sensitive action, and a sitemap contributor registry with an HTML sitemap. · Breakdown: `docs/milestones/M47-links-redirects-abuse-control.md` · Not started.

- [x] **#112** `epic` M47 — Links, Redirects & Abuse Control
- [x] **#108** `task` T47.1 — Broken-link collector and redirect manager
- [x] **#483** `task` T47.1a — The not-found collector
- [x] **#484** `task` T47.1b — The redirect record and constrained targets
- [x] **#485** `task` T47.1c — Automatic redirects on slug change
- [x] **#486** `task` T47.1d — Resolution, loops and chain depth
- [x] **#109** `task` T47.2 — Short links with click analytics
- [x] **#487** `task` T47.2a — Short links: model, targets and keys
- [x] **#488** `task` T47.2b — Resolution and privacy-respecting measurement
- [x] **#110** `task` T47.3 — Persistent IP blocking for sensitive actions
- [x] **#489** `task` T47.3a — Per-action policies and the block record
- [x] **#490** `task` T47.3b — Automatic blocking from repeated failures
- [x] **#491** `task` T47.3c — Early, cheap refusal
- [x] **#492** `task` T47.3d — Operator surface, false positives and appeal
- [x] **#111** `task` T47.4 — Sitemap contributor registry and an HTML sitemap
- [x] **#493** `task` T47.4a — The sitemap contributor registry
- [x] **#494** `task` T47.4b — Index splitting, locales and exclusions
- [x] **#495** `task` T47.4c — The HTML sitemap and regeneration
- [x] **#500** `idea` IDEA-47.5 — Geographic or ASN blocking: explicitly deferred by #112
- [x] **#501** `idea` IDEA-47.6 — Reputation feed integration: known-bad address lists from an external feed, which is a…
- [x] **#502** `idea` IDEA-47.7 — Blocking by account and by device, not only by address: NAT makes address blocking blun…

## M46 — Page Composition & Layout

22/22 closed · Rows, columns and nesting in the page composer; reusable layout templates and presets; and a cached one-call page payload with draft preview. · Breakdown: `docs/milestones/M46-page-composition-layout.md` · Not started.

- [x] **#107** `epic` M46 — Page Composition & Layout
- [x] **#461** `task` T46.0a — Owner gate: how much layout control
- [x] **#104** `task` T46.1 — Rows, columns and nesting in the composer
- [x] **#462** `task` T46.1a — Rows and block widths on a documented grid
- [x] **#463** `task` T46.1b — Nesting to a cap
- [x] **#464** `task` T46.1c — Migrate flat compositions
- [x] **#465** `task` T46.1d — Atomic reorder and move
- [x] **#105** `task` T46.2 — Reusable layout templates and page presets
- [x] **#466** `task` T46.2a — Layout templates
- [x] **#467** `task` T46.2b — Capture a page's layout as a template
- [x] **#468** `task` T46.2c — Seeded presets per content type
- [x] **#106** `task` T46.3 — One-call page payload with caching and draft preview
- [x] **#469** `task` T46.3a — The payload carries the composition
- [x] **#470** `task` T46.3b — Cache invalidation across every input
- [x] **#471** `task` T46.3c — Preview of the full composition
- [x] **#472** `task` T46.3d — Contract snapshots and stale-while-revalidate
- [x] **#473** `idea` IDEA-46.1 — Visual drag-and-drop editor: explicitly deferred by #107
- [x] **#476** `idea` IDEA-46.4 — Per-block audience conditions: show a block only to members (M48) or only to a customer…
- [x] **#477** `idea` IDEA-46.5 — Responsive width overrides: a width per breakpoint rather than one width
- [x] **#478** `idea` IDEA-46.6 — Template marketplace or theme packs: explicitly deferred by #107
- [x] **#479** `idea` IDEA-46.7 — Page-level A/B testing: two compositions, split traffic, measure with M44's engagement…
- [x] **#481** `idea` IDEA-46.9 — Layout diff in change history: M37 records field changes; a structural change is better…

## M45 — Content Automation & AI

20/20 closed · Entry duplication that carries everything, machine translation into sister locales with coverage tracking, and assistive generation in the back office. · Breakdown: `docs/milestones/M45-content-automation-ai.md` · Not started.

- [x] **#103** `epic` M45 — Content Automation & AI
- [x] **#436** `task` T45.0a — Owner gate: provider, ceiling and publish policy
- [x] **#100** `task` T45.1 — Entry duplication that carries everything
- [x] **#437** `task` T45.1a — The duplication service and its copy-scope contract
- [x] **#438** `task` T45.1b — Copy behaviour per field type, guarded at boot
- [x] **#439** `task` T45.1c — One copier: refactor the translation path
- [x] **#440** `task` T45.1d — Provenance and the surfaces
- [x] **#101** `task` T45.2 — Machine translation into sister locales with coverage tracking
- [x] **#441** `task` T45.2a — The translation provider seam and the cost ceiling
- [x] **#442** `task` T45.2b — Declared translatability per field type
- [x] **#443** `task` T45.2c — The translation job
- [x] **#444** `task` T45.2d — Marking, source revision and draft-only
- [x] **#445** `task` T45.2e — Staleness detection and coverage
- [x] **#102** `task` T45.3 — Assistive generation in the back office
- [x] **#446** `task` T45.3a — The assist-action registry
- [x] **#447** `task` T45.3b — Explicit input construction and the leak guard
- [x] **#448** `task` T45.3c — Suggestion-only delivery and marking
- [x] **#449** `task` T45.3d — Ceiling, rate limits, kill switch and audit
- [x] **#450** `task` T45.3e — Brand voice as configuration
- [x] **#456** `idea` IDEA-45.6 — Customer-facing AI: explicitly deferred by #103

## M44 — Content Engagement & Statistics

28/28 closed · View statistics with guest-to-account merge, reactions on entries, universal favourites and typed relations, pinning, entry hierarchies, and a composable query-filter registry. · Breakdown: `docs/milestones/M44-content-engagement-statistics.md` · Not started.

- [x] **#99** `epic` M44 — Content Engagement & Statistics
- [x] **#408** `task` T44.0a — Owner gate: which engagement surfaces
- [x] **#93** `task` T44.1 — View statistics with guest-to-account merge
- [x] **#409** `task` T44.1a — The visit record and a privacy-safe deduplication key
- [x] **#410** `task` T44.1b — Background aggregation and the daily series
- [x] **#411** `task` T44.1c — Sister-locale aggregation
- [x] **#412** `task` T44.1d — Guest-to-account merge
- [x] **#94** `task` T44.2 — Reactions on content entries
- [x] **#413** `task` T44.2a — Reactions generalised to any entry
- [x] **#414** `task` T44.2b — Per-type configuration and abuse control
- [x] **#95** `task` T44.3 — Universal favourites and typed relations
- [x] **#415** `task` T44.3a — The typed relation edge
- [x] **#416** `task` T44.3b — Migrate SavedArticle
- [x] **#96** `task` T44.4 — Pinning and editorial ordering
- [x] **#417** `task` T44.4a — Pins with actor, order and expiry
- [x] **#418** `task` T44.4b — Pin ordering in lists and bulk reorder
- [x] **#97** `task` T44.5 — Entry hierarchies with integrity guarantees
- [x] **#419** `task` T44.5a — The parent edge, with cycle and depth guards
- [x] **#420** `task` T44.5b — Materialised path, breadcrumbs and URLs
- [x] **#421** `task` T44.5c — Delete and unpublish integrity, and sister parents
- [x] **#98** `task` T44.6 — A composable query-filter registry for content lists
- [x] **#422** `task` T44.6a — The filter registry contract
- [x] **#423** `task` T44.6b — Migrate the content and catalogue filters
- [x] **#424** `task` T44.6c — Index-support declaration that cannot lie
- [x] **#425** `task` T44.6d — Public and admin filter separation, and discovery
- [x] **#428** `idea` IDEA-44.3 — Drill-through from a count to its records: folds in IDEA-43.2
- [x] **#432** `idea` IDEA-44.7 — Editorial collections as ordered lists: a hand-curated sequence of entries that is neit…
- [x] **#435** `idea` IDEA-44.10 — A general abuse-control module: the precedent generalised `Modules/Tracker` across ever…

## M43 — Reporting & Analytics Engine

24/24 closed · A pluggable report engine with declared filters and cached results, the commerce report set operators actually ask for, chart-ready series, and scheduled delivery. · Breakdown: `docs/milestones/M43-reporting-analytics-engine.md` · Not started.

- [x] **#92** `epic` M43 — Reporting & Analytics Engine
- [x] **#380** `task` T43.0a — Owner gate: calendars, freshness and priorities
- [x] **#89** `task` T43.1 — A pluggable report engine with declared filters and cached results
- [x] **#381** `task` T43.1a — The report registry and contract
- [x] **#382** `task` T43.1b — The generic run endpoints
- [x] **#383** `task` T43.1c — Period-aware caching
- [x] **#384** `task` T43.1d — Heavy reports as jobs
- [x] **#385** `task` T43.1e — Scope by construction
- [x] **#386** `task` T43.1f — Migrate the tax and sales reports
- [x] **#90** `task` T43.2 — The commerce report set
- [x] **#387** `task` T43.2a — Best sellers
- [x] **#388** `task` T43.2b — Unsold and slow-moving stock
- [x] **#389** `task` T43.2c — Customer value
- [x] **#390** `task` T43.2d — Unmet demand
- [x] **#391** `task` T43.2e — Returns and claims
- [x] **#392** `task` T43.2f — Revenue over time
- [x] **#393** `task` T43.2g — The query-cost budget for the set
- [x] **#91** `task` T43.3 — Chart-ready series and scheduled report delivery
- [x] **#394** `task` T43.3a — The series contract
- [x] **#395** `task` T43.3b — Comparison periods
- [x] **#396** `task` T43.3c — Scheduled delivery
- [x] **#397** `task` T43.3d — Export integration
- [x] **#398** `idea` IDEA-43.1 — Operator-built reports: explicitly deferred by #92
- [x] **#404** `idea` IDEA-43.7 — A separate analytics store: deferred by #92 until the primary database stops being viable

## M42 — Import / Export Engine

27/27 closed · A pluggable, asynchronous, permission-gated import/export engine: registered exporters producing downloadable files, importers with per-row validation and failure reporting, and the first concrete set for users, orders, prices and submissions. · Breakdown: `docs/milestones/M42-import-export-engine.md` · Not started.

- [x] **#88** `epic` M42 — Import / Export Engine
- [x] **#351** `task` T42.0a — Owner gate: the disclosure policy
- [x] **#85** `task` T42.1 — The export engine: registered exporters, async jobs, signed downloads
- [x] **#352** `task` T42.1a — The job model and the exporter contract
- [x] **#662** `task` T42.1a follow-up — markTransferRunning's concurrency guard has no test
- [x] **#353** `task` T42.1b — Streaming generation, CSV and XLSX
- [x] **#354** `task` T42.1c — Private output and the signed download
- [x] **#355** `task` T42.1d — Scope, permission and personal-column gating
- [x] **#356** `task` T42.1e — Progress, cancellation and failure
- [x] **#357** `task` T42.1f — Audit and the retention of generated files
- [x] **#358** `task` T42.1g — Migrate the submissions export
- [x] **#359** `task` T42.1h — Filters from the admin grid and saved views
- [x] **#86** `task` T42.2 — The import engine: per-row validation and failure reporting
- [x] **#360** `task` T42.2a — The importer contract and defensive parsing
- [x] **#361** `task` T42.2b — The preview phase
- [x] **#362** `task` T42.2c — The apply phase and the failure policy
- [x] **#363** `task` T42.2d — Per-row failures and the correctable report
- [x] **#364** `task` T42.2e — Change history and the touched-record ledger
- [x] **#365** `task` T42.2f — Hostile-file handling
- [x] **#87** `task` T42.3 — The first exporters and importers
- [x] **#366** `task` T42.3a — The customer exporter
- [x] **#367** `task` T42.3b — The order exporter
- [x] **#368** `task` T42.3c — The price exporter and the round-trip column contract
- [x] **#369** `task` T42.3d — The price importer
- [x] **#371** `idea` IDEA-42.2 — Import rollback: T42.2e's touched-record ledger plus M37's field-level history make a g…
- [x] **#378** `idea` IDEA-42.9 — Import from a URL: for a migration where the source is a large file already hosted some…
- [x] **#559** `idea` IDEA-QUARK.7 — updatedAt as a bindable date range: what changed since

## M41 — Notification Channels & Reminders

29/29 closed · Extend the notification engine beyond email: pluggable channels (SMS, web push), multiple providers per channel with per-event routing, a general in-app inbox, notifications to people without accounts, and scheduled lifecycle reminders. · Breakdown: `docs/milestones/M41-notification-channels-reminders.md` · Not started.

- [x] **#84** `epic` M41 — Notification Channels & Reminders
- [x] **#320** `task` T41.0a — Owner gate: which channels, and which providers
- [x] **#79** `task` T41.1 — Channels as plugins: SMS and web push
- [x] **#321** `task` T41.1a — Generalise the channel kind
- [x] **#322** `task` T41.1b — The channel plugin contract
- [x] **#323** `task` T41.1c — Per-kind render contracts, including non-text channels
- [x] **#324** `task` T41.1d — Templates per event and per kind
- [x] **#325** `task` T41.1e — The SMS provider
- [x] **#326** `task` T41.1f — The web-push provider
- [x] **#327** `task` T41.1g — Cost, rate and batch awareness
- [x] **#80** `task` T41.2 — Multiple providers per channel with per-event routing
- [x] **#328** `task` T41.2a — Route ordering
- [x] **#329** `task` T41.2b — Failure classification and fallback traversal
- [x] **#330** `task` T41.2c — Circuit breaker and channel health
- [x] **#81** `task` T41.3 — A general in-app inbox
- [x] **#331** `task` T41.3a — The inbox as a channel kind
- [x] **#332** `task` T41.3b — Retire the case-specific notification paths
- [x] **#333** `task` T41.3c — The inbox API
- [x] **#82** `task` T41.4 — Notifications to recipients without accounts
- [x] **#334** `task` T41.4a — Anonymous recipients
- [x] **#335** `task` T41.4b — Consent for anything not strictly transactional
- [x] **#336** `task` T41.4c — Linking history when an address registers
- [x] **#83** `task` T41.5 — Scheduled lifecycle reminders
- [x] **#337** `task` T41.5a — Reminder definitions and the scheduler
- [x] **#338** `task` T41.5b — Cancellation when the condition resolves
- [x] **#339** `task` T41.5c — Quiet hours and frequency caps
- [x] **#340** `task` T41.5d — The four reminders
- [x] **#345** `idea` IDEA-41.5 — Realtime inbox push over a socket: the precedent has a `PusherService`. Once the inbox…
- [x] **#348** `idea` IDEA-41.8 — Marketing campaign sender: explicitly deferred by #84. Segmentation, scheduling and A/B…

## M40 — Returns, Claims & Legal Invoicing

34/34 closed · A customer-initiated returns and claims workflow, the invoice as a first-class immutable fiscal document, credit notes for returns and partial refunds, and numbering series with statutory retention. · Breakdown: `docs/milestones/M40-returns-claims-legal-invoicing.md` · Not started.

- [x] **#76** `epic` M40 — Returns, Claims & Legal Invoicing
- [x] **#289** `task` T40.0a — Owner gate: the required document fields
- [x] **#72** `task` T40.1 — Returns and claims workflow
- [x] **#303** `task` T40.1a — Claim and ClaimItem, as workflow data
- [x] **#304** `task` T40.1b — Reason vocabulary and computed eligibility
- [x] **#305** `task` T40.1c — The customer surface, with evidence
- [x] **#306** `task` T40.1d — The operator queue, inspection and per-item decision
- [x] **#307** `task` T40.1e — Effects: restock, credit note, refund
- [x] **#308** `task` T40.1f — Reconciling with the existing withdraw and cancel paths
- [x] **#309** `task` T40.1g — Notifications across the claim lifecycle
- [x] **#73** `task` T40.2 — The invoice as a first-class immutable document
- [x] **#293** `task` T40.2a — The Invoice document model
- [x] **#294** `task` T40.2b — Issue as a workflow effect
- [x] **#295** `task` T40.2c — Database immutability and the content hash
- [x] **#296** `task` T40.2d — Backfill, with an insufficiency report
- [x] **#297** `task` T40.2e — Repoint the endpoint and the tax report
- [x] **#298** `task` T40.2f — Payment terms and the due date
- [x] **#74** `task` T40.3 — Credit notes and partial refunds
- [x] **#299** `task` T40.3a — The credit note as a document
- [x] **#300** `task` T40.3b — Partial-refund tax allocation
- [x] **#301** `task` T40.3c — Issue from every money-returning path, and bound it in the database
- [x] **#302** `task` T40.3d — Reporting: invoices and credit notes net
- [x] **#75** `task` T40.4 — Numbering series and fiscal retention
- [x] **#290** `task` T40.4a — NumberingSeries and atomic allocation
- [x] **#291** `task` T40.4b — Voids and the series audit command
- [x] **#292** `task` T40.4c — Migrate existing numbers and classify retention
- [x] **#310** `idea` IDEA-40.1 — Exchanges as a first-class flow: deferred by #76 and currently modelled as a return plu…
- [x] **#311** `idea` IDEA-40.2 — Carrier return labels: #76 defers label generation to the carrier work
- [x] **#312** `idea` IDEA-40.3 — Counterparty signature timestamps: the precedent stores `seller_signed_at` and `buyer_s…
- [x] **#313** `idea` IDEA-40.4 — Proforma invoices: a document issued before payment for a buyer who needs one to releas…
- [x] **#314** `idea` IDEA-40.5 — A restocking fee: several reasons in the vocabulary would carry one; it is a rule on th…
- [x] **#315** `idea` IDEA-40.6 — Double-entry accounting: Quark's `Modules/Accountant` posts every commercial event into…
- [x] **#318** `idea` IDEA-40.9 — Return-rate reporting by product and by reason: the claim data answers "which pieces co…
- [x] **#319** `idea` IDEA-40.10 — Customer-visible return shipping instructions per reason: each reason's rule already ca…

## M39 — Order Desk & Manual Orders

38/38 closed · Create and edit orders from the back office: manual order building, free-form lines, order-level discounts and price overrides, a reservation desk, and payment links for assisted sales. · Breakdown: `docs/milestones/M39-order-desk-manual-orders.md` · Not started.

- [x] **#71** `epic` M39 — Order Desk & Manual Orders
- [x] **#253** `task` T39.0a — Owner gate: the pricing authority model
- [x] **#66** `task` T39.1 — Create and edit an order from the back office
- [x] **#254** `task` T39.1a — Extract the shared order-composition pipeline
- [x] **#255** `task` T39.1b — Draft order lifecycle
- [x] **#256** `task` T39.1c — Line management and full recomputation
- [x] **#257** `task` T39.1d — Operator lookups: pieces, customers, addresses
- [x] **#258** `task` T39.1e — Customer selection, creation and tax profile
- [x] **#259** `task` T39.1f — Address, shipping, delivery slot and coupons on a draft
- [x] **#260** `task` T39.1g — Finalisation and the parity gate
- [x] **#261** `task` T39.1h — Provenance: operator marker, attribution, backdating, suppression
- [x] **#262** `task` T39.1i — The edit lock and the price lock
- [x] **#263** `task` T39.1j — Editing an order after finalisation
- [x] **#67** `task` T39.2 — Free-form order lines
- [x] **#264** `task` T39.2a — Free-form lines with a mandatory tax class
- [x] **#265** `task` T39.2b — Bounds, reason and reporting for free lines
- [x] **#68** `task` T39.3 — Order-level discounts and price overrides
- [x] **#266** `task` T39.3a — The adjustment and the override, as distinct instruments
- [x] **#267** `task` T39.3b — Allocation, rounding and tax recalculation
- [x] **#268** `task` T39.3c — Bounds, reasons, capability and separated reporting
- [x] **#69** `task` T39.4 — Reservation desk: extend, release, convert
- [x] **#269** `task` T39.4a — The operator hold list
- [x] **#270** `task` T39.4b — Extend and release, with bounds and audit
- [x] **#271** `task` T39.4c — Convert a hold into a draft order, atomically
- [x] **#272** `task` T39.4d — Expiry-approaching notifications
- [x] **#70** `task` T39.5 — Payment links for assisted sales
- [x] **#273** `task` T39.5a — Payment links: mint, land, revoke
- [x] **#274** `task` T39.5b — Amount binding and invalidation
- [x] **#275** `task` T39.5c — Recording a payment received elsewhere
- [x] **#276** `task` T39.5d — Partial payment and deposits
- [x] **#277** `idea` IDEA-39.1 — Quotations and pre-orders as a document type: Quark carries `is_pre_order` with a full…
- [x] **#279** `idea` IDEA-39.3 — Sales attribution and commission: `referrer_user_id` was added to `cart_orders` in 2024
- [x] **#281** `idea` IDEA-39.5 — Private operator notes on an order: `OrderSaver::setComment($text, $is_private)` separa…
- [x] **#282** `idea` IDEA-39.6 — Split payment across several methods: deferred by #71. Quark's `payment_relations` poly…
- [x] **#283** `idea` IDEA-39.7 — Paying in a different currency than the order: Quark carries both `currency_id` and `re…
- [x] **#286** `idea` IDEA-39.10 — Order templates and repeat orders: for a client who buys the same configuration regular…
- [x] **#287** `idea` IDEA-39.11 — Customer-facing order timeline: folds in IDEA-37.4
- [x] **#288** `idea` IDEA-39.12 — Operator impersonation instead of a desk: rather than a parallel build surface, let an…

## M38 — Inventory Depth & Product Variants

22/22 closed · Sellable units beneath a product, serial-tracked unique pieces, an audited stock-movement ledger with reasons, stock thresholds and alerts, composite/bundle availability, and a back-in-stock waitlist. · Breakdown: `docs/milestones/M38-inventory-depth-variants.md` · Not started.

- [x] **#65** `epic` M38 — Inventory Depth & Product Variants
- [x] **#59** `task` T38.1 — Sellable units beneath a product
- [x] **#233** `task` T38.1a — Units of measure
- [x] **#234** `task` T38.1b — The ProductUnit model and the implicit unit
- [x] **#235** `task` T38.1c — Options, price-per-quantity and resolution
- [x] **#236** `task` T38.1d — Carts, reservations and order lines on the unit
- [x] **#60** `task` T38.2 — Serial-tracked unique units
- [x] **#240** `task` T38.2a — InventoryItem
- [x] **#241** `task` T38.2b — Binding items to sales, and serial lookup
- [x] **#61** `task` T38.3 — Stock movement ledger with reasons
- [x] **#237** `task` T38.3a — The movement vocabulary and reasons
- [x] **#238** `task` T38.3b — The append-only ledger and the single write point
- [x] **#239** `task` T38.3c — Derived balance and reconciliation
- [x] **#62** `task` T38.4 — Stock thresholds and low-stock alerts
- [x] **#242** `task` T38.4a — Thresholds and alerts
- [x] **#63** `task` T38.5 — Composite products: bundles and derived availability
- [x] **#243** `task` T38.5a — Composite units and derived availability
- [x] **#244** `task` T38.5b — Composites in cart, checkout and reservation
- [x] **#64** `task` T38.6 — Back-in-stock waitlist
- [x] **#245** `task` T38.6a — Back-in-stock waitlist
- [x] **#246** `idea` IDEA-38.1 — Stock by location: Quark's wares carry `organization_id`; a multi-warehouse instance ne…
- [x] **#248** `idea` IDEA-38.3 — Supplier and purchase orders: `stock_in` movements imply a source

## M37 — Change History & Annotations

20/20 closed · A universal, diff-level change history over every domain record; confirmable entity timelines; internal admin remarks; cross-entity labels; and an explicit split between retained domain data and purgeable logs. · Breakdown: `docs/milestones/M37-change-history-annotations.md` · Not started.

- [x] **#58** `epic` M37 — Change History & Annotations
- [x] **#53** `task` T37.1 — Universal change history with field-level diffs
- [x] **#215** `task` T37.1a — The ChangeRecord model
- [x] **#216** `task` T37.1b — Declared tracking and the capture hook
- [x] **#217** `task` T37.1c — Sensitive values and the read surface
- [x] **#218** `task` T37.1d — Diff presentation and restore
- [x] **#54** `task` T37.2 — Entity timeline: confirmable, attributed milestones on any record
- [x] **#219** `task` T37.2a — Generalise the timeline
- [x] **#220** `task` T37.2b — Confirmable nodes
- [x] **#55** `task` T37.3 — Internal remarks on any record
- [x] **#221** `task` T37.3a — Remarks
- [x] **#222** `task` T37.3b — Structural exclusion from customer payloads
- [x] **#56** `task` T37.4 — Cross-entity labels
- [x] **#223** `task` T37.4a — Labels
- [x] **#224** `task` T37.4b — Labels in search, filters and bulk
- [x] **#57** `task` T37.5 — Retention policy: retained domain data versus purgeable logs
- [x] **#214** `task` T37.5a — The retention policy, written first
- [x] **#225** `task` T37.5b — The purge registry
- [x] **#230** `idea` IDEA-37.5 — History-driven "unsaved changes" detection: compare a draft against the last batch to w…
- [x] **#232** `idea` IDEA-37.7 — Archive rather than purge: move purgeable rows to cold storage instead of deleting, whe…

## M36 — Media Policies & Attachments

13/13 closed · Named, reusable upload policies selectable per context; polymorphic attachments with role groups; presigned direct-to-storage uploads bound to a policy; and managed renditions with batch regeneration and video posters. · Breakdown: `docs/milestones/M36-media-policies-attachments.md` · Not started.

- [x] **#52** `epic` M36 — Media Policies & Attachments
- [x] **#48** `task` T36.1 — Named upload policies selectable per context
- [x] **#195** `task` T36.1a — The UploadPolicy model
- [x] **#196** `task` T36.1b — Policy selection as field configuration
- [x] **#197** `task` T36.1c — One enforcement path
- [x] **#198** `task` T36.1d — Policy admin API
- [x] **#49** `task` T36.2 — Polymorphic attachments with named role groups
- [x] **#199** `task` T36.2a — The Attachment join
- [x] **#200** `task` T36.2b — attach / sync / detach and the content mirror
- [x] **#201** `task` T36.2c — Asset deletion rules
- [x] **#51** `task` T36.4 — Managed renditions: named variants, batch regeneration, video posters
- [x] **#205** `task` T36.4a — Rendition sets declared by policy
- [x] **#206** `task` T36.4b — Batch regeneration

## M35 — Unified Field Registry

21/21 closed · Collapse the four parallel field systems (content, forms, specs, settings) into one typed field-type registry, add repeatable typed field-sets, and serve field metadata as the contract the admin panel renders from. · Breakdown: `docs/milestones/M35-unified-field-registry.md` · Not started.

- [x] **#47** `epic` M35 — Unified Field Registry
- [x] **#41** `task` T34.5 — Per-role dynamic profile fields
- [x] **#165** `task` T34.5a — Profile field definitions
- [x] **#166** `task` T34.5b — Per-role, per-surface visibility and requirement
- [x] **#167** `task` T34.5c — Profile field metadata and localisation
- [x] **#44** `task` T35.1 — One field-type registry behind content, forms, specs and settings
- [x] **#177** `task` T35.1a — The vocabulary inventory and mapping table
- [x] **#178** `task` T35.1b — The registry module
- [x] **#179** `task` T35.1c — Port the types
- [x] **#180** `task` T35.1d — Per-surface allow-lists and write-time enforcement
- [x] **#181** `task` T35.1e — The migration and the parity suite
- [x] **#45** `task` T35.2 — Repeatable typed field-sets for feature sub-structures
- [x] **#182** `task` T35.2a — Extract the repeatable field-set capability
- [x] **#183** `task` T35.2b — Apply it to albums, galleries and spec groups
- [x] **#184** `task` T35.2c — Managing an item field-set
- [x] **#46** `task` T35.3 — Field metadata as the panel's rendering contract
- [x] **#185** `task` T35.3a — The metadata schema
- [x] **#186** `task` T35.3b — Honest capability flags
- [x] **#187** `task` T35.3c — Localisation and the contract snapshot
- [x] **#189** `idea` IDEA-35.2 — Field-type plugin API: let a white-label instance register its own type without forking
- [x] **#190** `idea` IDEA-35.3 — Typed-column storage for searchable fields: Quark's EAV columns index well where JSON d…

## M34 — Account Experience & Support Tooling

23/23 closed · The account and support surface the legacy platform proved: impersonation, session directory and forced sign-out, customer-visible login history, sign-in configured as data, per-role dynamic profile fields, preferences and safe email change. · Breakdown: `docs/milestones/M34-account-experience-support.md` · Not started.

- [x] **#43** `epic` M34 — Account Experience & Support Tooling
- [x] **#37** `task` T34.1 — Admin impersonation with an unmistakable audit trail
- [x] **#155** `task` T34.1a — The impersonation session
- [x] **#156** `task` T34.1b — Start/stop, step-up and the privilege guard
- [x] **#157** `task` T34.1c — The action denylist
- [x] **#158** `task` T34.1d — Audit, notification and automatic termination
- [x] **#38** `task` T34.2 — Session directory and forced sign-out
- [x] **#159** `task` T34.2a — Session directory
- [x] **#160** `task` T34.2b — Forced sign-out
- [x] **#39** `task` T34.3 — Customer-visible login history
- [x] **#161** `task` T34.3a — Customer-visible security activity
- [x] **#40** `task` T34.4 — Sign-in configured as data: identifiers, methods and password policy
- [x] **#162** `task` T34.4a — The sign-in descriptor
- [x] **#163** `task` T34.4b — Identifiers and methods as configuration
- [x] **#164** `task` T34.4c — The password policy object
- [x] **#42** `task` T34.6 — User preferences and lock-out-proof email change
- [x] **#168** `task` T34.6a — User preferences
- [x] **#169** `task` T34.6b — Two-phase email change
- [x] **#150** `idea` IDEA-33.3 — Time-bounded grants: a membership or role assignment with an expiry, for contractors an…
- [x] **#151** `idea` IDEA-33.4 — "Why was I denied?" endpoint: given a permission and an actor, explain which grant was…
- [x] **#153** `idea` IDEA-33.6 — Organisation-level settings overlay: let an organisation override a subset of instance…
- [x] **#154** `idea` IDEA-33.7 — Adopt `level` for impersonation: M34 T34.1 needs "may A impersonate B"; `Role.level` fr…
- [x] **#176** `idea` IDEA-34.7 — Identifier merge: when a user ends up with two accounts (one per identifier), an operat…

## M33 — Roles, Permissions & Organizations

28/28 closed · Replace the fixed admin-role enum with database-backed roles, a generated resource×action permission catalog, record-level ownership, and first-class Organizations with role-in-organization membership. · Breakdown: `docs/milestones/M33-roles-permissions-organizations.md` · Not started.

- [x] **#36** `epic` M33 — Roles, Permissions & Organizations
- [x] **#31** `task` T33.1 — Database-backed roles with an editable capability matrix
- [x] **#129** `task` T33.1a — Role and RoleCapability tables, with the level column
- [x] **#130** `task` T33.1b — Capability resolution service with per-user caching
- [x] **#131** `task` T33.1c — Admin API for roles, grants and assignment
- [x] **#132** `task` T33.1d — Escalation guards and the lock-out floor
- [x] **#133** `task` T33.1e — Retire the AdminRole enum
- [x] **#32** `task` T33.2 — Generated permission catalog: resource × action
- [x] **#134** `task` T33.2a — The action vocabulary and resource-key convention
- [x] **#135** `task` T33.2b — The catalog generator with boot-time guards
- [x] **#136** `task` T33.2c — Migrate the endpoints onto the catalog
- [x] **#137** `task` T33.2d — `GET /admin/permissions` and the panel contract
- [x] **#33** `task` T33.3 — Record-level access: ownership and per-entry visibility
- [x] **#138** `task` T33.3a — Owner columns and the scoped-query helper
- [x] **#139** `task` T33.3b — Per-entry visibility and the derived surfaces
- [x] **#140** `task` T33.3c — The scope meta-test
- [x] **#34** `task` T33.4 — Organizations, memberships and role-in-organization
- [x] **#141** `task` T33.4a — Organization and Membership model
- [x] **#142** `task` T33.4b — Acting-organisation resolution
- [x] **#143** `task` T33.4c — Membership lifecycle and organisation CRUD
- [x] **#144** `task` T33.4d — The token audit
- [x] **#35** `task` T33.5 — Organization-scoped data ownership across content, commerce and media
- [x] **#145** `task` T33.5a — Choose and record the scoped-table list
- [x] **#146** `task` T33.5b — The organisation column and the wide migration
- [x] **#147** `task` T33.5c — Scope the derived surfaces
- [x] **#148** `idea` IDEA-33.1 — Field-level permissions: which fields of an entry a role may edit
- [x] **#149** `idea` IDEA-33.2 — Permission templates: ship named starter roles ("Editor", "Warehouse", "Finance read-on…
- [x] **#152** `idea` IDEA-33.5 — Role change diff in the audit log: record the before/after grant sets rather than just…

## Backlog & Tech-Debt

28/32 closed · Captured ideas, deferred items, out-of-scope drop-ins and cross-cutting tech-debt not yet scheduled into a milestone. · Not started.

- [x] **#547** `task` GDPR data export for a customer's own account (assumed by M34 T34.3a, does not exist)
- [x] **#664** `idea` A test double is an untested claim — assert every double covers what the code calls
- [x] **#5** `idea` IDEA-B2B.1 — Organizational / B2B multi-buyer orders
- [x] **#1270** `idea` IDEA-P1.2 — Recipe authoring by AI
- [ ] **#1271** `idea` IDEA-P1.3 — Standard edition
- [ ] **#1272** `idea` IDEA-P1.4 — Process roles for heavy modules
- [ ] **#1273** `idea` IDEA-P1.5 — RLS as defence in depth on module tables
- [x] **#1274** `idea` IDEA-P1.6 — SBOM and image signing for every release
- [x] **#570** `idea` IDEA-QUARK.10 — Double-entry accounting: documents, postings, and a chart of accounts
- [x] **#549** `bug` 52 colocated test files are typechecked by nothing — 25 real errors hidden
- [x] **#562** `bug` 106 i18n messages use double-brace placeholders the interpolator does not match
- [x] **#665** `bug` A claim refund pays out and is never recorded against the order — €160 can leave a €100 order with no concurrency
- [x] **#1336** `bug` A delivery whose job could not be enqueued is never sent, and is counted as accepted
- [x] **#733** `tech-debt` A fresh checkout fails 15 invoice-render tests: nothing runs scripts/vendor/renderer.mjs
- [x] **#121** `task` De-brand the core: configurable order/product prefixes, neutral notification defaults, generic seed
- [x] **#117** `idea` IDEA-LOYALTY.1 — Loyalty points and rewards
- [x] **#118** `idea` IDEA-OPS.1 — Backup, restore and in-panel help
- [x] **#7** `idea` IDEA-ORD.1 — Pre-orders
- [x] **#6** `idea` IDEA-RMA.1 — Claims / returns (RMA)
- [x] **#3** `idea` IDEA-TAX.1 — Automatic tax-rate feed (Avalara/TaxJar-style provider)
- [x] **#4** `idea` IDEA-TAX.2 — IP geolocation for digital place-of-supply evidence
- [x] **#572** `bug` A retain classification's link is never executed, so it cannot be wrong in a way anything notices
- [x] **#663** `bug` A wall-clock budget in the main suite fails when the runner is busy, not when the code is wrong
- [x] **#1281** `bug` BUG-CATALOG-01 — a product can have only its implicit unit: no path creates a variant
- [x] **#1278** `bug` BUG-INVENTORY-01 — the back-in-stock waitlist never tells anyone
- [x] **#1280** `bug` BUG-INVENTORY-02 — stock thresholds cannot be set, so low-stock alerts and stop-sell never arm
- [x] **#1279** `bug` BUG-MEMBERSHIP-01 — an operator cannot grant or revoke a membership
- [x] **#571** `bug` prisma schema and migrations have drifted — every new migration silently carries three foreign statements
- [x] **#732** `bug` RenditionSpec.height is declared, validated and never read by the image pipeline
- [x] **#573** `bug` Two concurrent refunds both call the provider — money leaves twice, the order records once
- [x] **#125** `chore` Evaluate the four deferred dependency majors
- [ ] **#128** `chore` TypeScript 7 — blocked on typescript-eslint peer support

## M32 — Admin-Panel Feature Milestones

2/2 closed · Feature-by-feature admin panel build, driven by GitLab issues, with a backend feedback loop. · Not started.

- [x] **#406** `idea` IDEA-43.9 — Report favourites and landing views
- [x] **#407** `idea` IDEA-43.10 — Per-report freshness display

## M31 — Typed API Client & Admin-Panel Foundation

1/1 closed · Typed client + React Query hooks from OpenAPI; admin auth/nav/i18n/theming/onboarding foundation. · Not started.

- [x] **#13** `spike` SPIKE — Typed API client generator: orval vs kubb vs openapi-typescript + react-query

## M30 — Endpoint QA & Performance

162/171 closed · Per-endpoint scenario tests + p95 performance budgets on a real harness, from the generated endpoint inventory. · Breakdown: `docs/milestones/M30-endpoint-qa-performance.md` · Not started.

- [x] **#29** `epic` M30 — Endpoint QA & Performance
- [x] **#120** `epic` M30 Phases 1–3 — generate and execute the 57 endpoint bundles
- [x] **#766** `task` Duplicate of #647 (T30.78 — The retention report and the purge dry-run)
- [x] **#14** `task` T30.1 — Parallel test harness: per-worker database + `fileParallelism`
- [x] **#15** `task` T30.2 — Cross-cutting conformance sweep over the whole OpenAPI surface
- [x] **#16** `task` T30.3 — Inventory and dependency graph as fully derived artifacts
- [x] **#17** `task` T30.4 — Model factories + the `dummy` data generator CLI
- [x] **#18** `task` T30.5 — Performance harness gen-2: large profile, manifest, batch runner, production build
- [x] **#19** `task` T30.6 — The endpoint QA kit: actors, round-trip helpers, contract assertions, CRUD template
- [x] **#20** `task` T30.7 — Bundle map, issue generation, worktree tooling and the parallel-session playbook
- [x] **#577** `task` T30.8 — Infrastructure, public config & reference data
- [x] **#578** `task` T30.9 — Catalog: products, collections, brands & facets
- [x] **#579** `task` T30.10 — Public content reads: list, detail, page & URL resolution
- [x] **#580** `task` T30.11 — Public content satellites: specs, comparison, relations & gated albums
- [x] **#581** `task` T30.12 — Cart: lines, gifting, reservation & coupon application
- [x] **#582** `task` T30.13 — Media delivery, menus, taxonomies & search
- [x] **#583** `task` T30.14 — Sign-in: one-time codes, Google, password & the second factor
- [x] **#584** `task` T30.15 — Account security: TOTP, recovery codes & passkeys
- [x] **#585** `task` T30.16 — Account security: sessions, trusted devices, step-up & login history
- [x] **#586** `task` T30.17 — Profile, public profile & the member directory
- [x] **#587** `task` T30.18 — Address book
- [x] **#588** `task` T30.19 — Customer wallet & tax profile
- [x] **#589** `task` T30.20 — Checkout, payment methods & shipping offers
- [x] **#590** `task` T30.21 — Customer orders, invoices, cancellation & lookup
- [x] **#591** `task` T30.22 — Signed machine webhooks
- [x] **#592** `task` T30.23 — Customer cases: lifecycle & tracking
- [x] **#593** `task` T30.24 — Case documents: upload, signed download & removal
- [x] **#594** `task` T30.25 — Member dashboard, feed, notifications & saved articles
- [x] **#595** `task` T30.26 — Public UGC: comments, reviews & attachments
- [x] **#596** `task` T30.27 — My UGC, reactions & abuse reports
- [x] **#597** `task` T30.28 — Public forms & newsletter subscription
- [x] **#598** `task` T30.29 — Admin content fields
- [x] **#599** `task` T30.30 — Admin content types & field attachment
- [x] **#600** `task` T30.31 — Admin entries: CRUD, publishing, scheduling & preview
- [x] **#601** `task` T30.32 — Admin entries: blocks, incoming references & version history
- [x] **#602** `task` T30.33 — Admin entries: prices, specs, terms & translations
- [x] **#603** `task` T30.34 — Admin taxonomies & terms
- [x] **#604** `task` T30.35 — Admin spec forms
- [x] **#605** `task` T30.36 — Admin spec groups & keys
- [x] **#606** `task` T30.37 — Admin media library & editor uploads
- [x] **#607** `task` T30.38 — Admin menus & menu items
- [x] **#608** `task` T30.39 — Admin cases CRM & document review
- [x] **#609** `task` T30.40 — Admin UGC & profile moderation
- [x] **#610** `task` T30.41 — Admin shipping zones & rates
- [x] **#611** `task` T30.42 — Admin shipping carriers & methods
- [x] **#612** `task` T30.43 — Delivery windows & slots
- [x] **#613** `task` T30.44 — Tax classes, zones, rates & the resolver
- [x] **#614** `task` T30.45 — Customer tax profiles, VAT validation & commerce reports
- [x] **#615** `task` T30.46 — Campaigns & coupons
- [x] **#616** `task` T30.47 — Customer groups & price lists
- [x] **#617** `task` T30.48 — Sale-rule panels & currencies
- [x] **#618** `task` T30.49 — Payment methods & transactions
- [x] **#619** `task` T30.50 — Admin orders & the order-workflow engine
- [x] **#620** `task` T30.51 — Admin wallets
- [x] **#621** `task` T30.52 — Admin authentication & self
- [x] **#622** `task` T30.53 — Admin form fields
- [x] **#623** `task` T30.54 — Admin forms & submission export
- [x] **#624** `task` T30.55 — Admin submissions, status & replies
- [x] **#625** `task` T30.56 — Admin users: CRUD & export
- [x] **#626** `task` T30.57 — Admin users: status, roles, email & address book
- [x] **#627** `task` T30.58 — Admin settings
- [x] **#628** `task` T30.59 — Notification channels
- [x] **#629** `task` T30.60 — Notification events, routing & templates
- [x] **#630** `task` T30.61 — Dashboard layout & admin navigation
- [x] **#631** `task` T30.62 — Saved views
- [x] **#632** `task` T30.63 — Feature flags, the i18n workbench & bulk actions
- [x] **#633** `task` T30.64 — Audit log, login attempts, newsletter subscribers & global search
- [x] **#634** `task` T30.65 — Roles, grants & assignment
- [x] **#635** `task` T30.66 — Organizations: the company record
- [x] **#636** `task` T30.67 — Memberships & invitations
- [x] **#637** `task` T30.68 — Permissions: the vocabulary, and who holds it
- [x] **#638** `task` T30.69 — Support sessions: acting as a user
- [x] **#639** `task` T30.70 — A person's own data export
- [x] **#640** `task` T30.71 — What an instance asks its people
- [x] **#641** `task` T30.72 — What a resource's fields are
- [x] **#642** `task` T30.73 — The rules an upload is accepted under
- [x] **#643** `task` T30.74 — A record's change history
- [x] **#644** `task` T30.75 — A record's timeline
- [x] **#645** `task` T30.76 — Internal remarks
- [x] **#646** `task` T30.77 — Cross-entity labels
- [x] **#647** `task` T30.78 — The retention report and the purge dry-run
- [x] **#648** `task` T30.79 — Entry layout: rows, shapes, columns and rearrangement
- [x] **#649** `task` T30.80 — Layout templates: create, capture and apply
- [x] **#650** `task` T30.81 — Preview links: mint, revoke and audit
- [x] **#651** `task` T30.82 — The stock vocabulary
- [x] **#563** `task` T30.83 — Admin entries: duplication and machine translation
- [x] **#564** `task` T30.84 — The assist actions
- [x] **#565** `task` T30.85 — The order desk
- [x] **#566** `task` T30.86 — The order desk's lookups
- [x] **#567** `task` T30.87 — Operator judgement at the order desk
- [x] **#568** `task` T30.88 — Paying an order somebody else built
- [x] **#569** `task` T30.89 — Editing an order that already exists
- [x] **#657** `task` T30.90 — Customer returns — raising, following and withdrawing one
- [x] **#658** `task` T30.91 — The operator return queue — receive, inspect, decide, finalise
- [x] **#659** `task` T30.92 — Customer fiscal documents — invoices and their credit notes
- [x] **#655** `task` T30.95 — Notification route ordering
- [x] **#656** `task` T30.96 — The in-app inbox and push devices
- [x] **#652** `task` T30.100 — The broken-link queue and redirects
- [x] **#653** `task` T30.101 — Short links, and measuring them without tracking
- [x] **#654** `task` T30.102 — The sitemap and robots
- [x] **#767** `task` T30.110 — The export engine: what may be taken, and by whom
- [x] **#768** `task` T30.111 — The import surface: what a file will do, and what it did
- [x] **#769** `task` T30.115 — Public content engagement: reacting to an entry
- [x] **#770** `task` T30.116 — Editorial structure: pinning a piece, and placing it in a tree
- [x] **#771** `task` T30.120 — Membership plans — what is sold, and what it unlocks
- [x] **#772** `task` T30.121 — The customer's own membership — state, renewal and the stored card
- [x] **#773** `task` T30.125 — Scheduled report delivery — a standing disclosure with a clock on it
- [x] **#774** `task` T30.130 — Closing an order, and reopening one
- [x] **#775** `task` T30.131 — Recording who received the goods
- [x] **#776** `task` T30.132 — The customer's order tracker
- [x] **#777** `task` T30.135 — A person's own notification preferences
- [x] **#778** `task` T30.136 — Open and click tracking — two public endpoints that must never answer a question
- [x] **#782** `task` T30.140 — Coupon rulebooks — draft, preview, publish
- [x] **#783** `task` T30.150 — The refund-attempt desk — settling money that left with no answer
- [x] **#779** `task` T30.155 — Saved export column sets: a private record that confers nothing
- [x] **#780** `task` T30.156 — Export delivery destinations: a credential that goes in and never comes out
- [x] **#781** `task` T30.157 — Recurring exports: a standing instruction that discloses unattended
- [x] **#784** `task` T30.165 — The translation memory — reading what was learned and what it saved
- [x] **#785** `task` T30.166 — The glossary — terms that survive translation, and what changing one costs
- [x] **#786** `task` T30.167 — Bulk translation — the estimate before the spend
- [x] **#787** `task` T30.168 — Translation review — the queue, the sheet, and the two verbs
- [x] **#790** `task` T30.170 — The first-run tour, and the progress that must survive re-authoring
- [x] **#791** `task` T30.171 — The buyer's library — a list in front of a capability mint
- [x] **#788** `task` T30.175 — Direct-to-storage uploads — the grant and the confirm
- [x] **#789** `task` T30.176 — The in-process upload endpoint — this instance standing in for a bucket
- [x] **#792** `task` T30.180 — Curated collections — administering a rail, its members and their order
- [x] **#793** `task` T30.181 — Curated collections — the public read that must not describe what it hid
- [x] **#794** `task` T30.185 — Contact numbers — as many as a person has, and the identity column left alone
- [x] **#795** `task` T30.186 — The place tree — the only way a gazetteer ever gains a city
- [x] **#796** `task` T30.190 — Report drill-through & period annotations
- [x] **#797** `task` T30.195 — A field list worth naming
- [x] **#798** `task` T30.200 — Support-visit review
- [x] **#799** `task` T30.201 — The outbound link check
- [x] **#800** `task` T30.202 — A visitor's saved searches
- [x] **#1125** `task` T30.203 — Changing a sign-in identifier, in two phases
- [x] **#1290** `task` T30.204 — Granting a customer a membership, and taking it back
- [x] **#1291** `task` T30.205 — A product's units, and the thresholds that arm the stock alerts
- [x] **#1297** `task` T30.206 — What the instance is running, and what it composed
- [x] **#1335** `task` T30.207 — An account's one-click way out of marketing
- [x] **#1337** `task` T30.208 — The scheduled reminders an operator switches and times
- [x] **#1475** `task` T30.209 — Documents a person accepts, and the record that they did
- [x] **#1476** `task` T30.210 — Wallet top-up products, and the receipt that confirms one
- [x] **#1477** `task` T30.211 — The real-time transports
- [x] **#1478** `task` T30.212 — A payment for any module's record
- [x] **#1479** `task` T30.213 — What a person bought: a wallet's deposits, read back
- [x] **#1480** `task` T30.214 — Outside identities: the hand-off door and a person's own identities
- [x] **#1481** `task` T30.215 — One account from two: an operator's merge
- [x] **#1482** `task` T30.216 — Service clients at the desk: a caller that is not a person, and its keys
- [x] **#1483** `task` T30.217 — Broadcasts at the desk: one message to an audience, and what became of it
- [x] **#1484** `task` T30.218 — A customer's own password: set, replace, remove
- [x] **#1485** `task` T30.219 — Outbound webhooks at the desk: a URL subscribed to domain events, and its secret
- [ ] **#1486** `task` T30.220 — Counting the shelf: a stocktake opened, counted, closed or abandoned
- [ ] **#1487** `task` T30.221 — The bots at the desk: what a messenger posted, and where it posts
- [ ] **#1488** `task` T30.222 — The library's words and folders: alt text, title, caption and a folder
- [ ] **#1489** `task` T30.223 — Invoices and credit notes at the desk
- [ ] **#1490** `task` T30.224 — The delivery log: what the instance sent, to whom, and how it went
- [ ] **#1491** `task` T30.225 — One audit entry, and the audit log as a file
- [ ] **#1492** `task` T30.226 — Every customer's memberships in one list
- [ ] **#1493** `task` T30.227 — The privacy requests list
- [ ] **#1494** `task` T30.228 — Tax rows by id, and a tax zone deleted
- [x] **#23** `idea` IDEA-30.3 — Response snapshot/contract tests
- [x] **#24** `idea` IDEA-30.4 — Continuous perf regression tracking
- [x] **#27** `idea` IDEA-30.7 — Mutation testing on the pure engines
- [x] **#801** `idea` IDEA-30.8 — `dummy` as a demo-data command for white-label instances
- [x] **#78** `bug` BUG-AUTH-01 — body validation runs before authentication on 140 protected operations
- [x] **#77** `bug` BUG-CONTRACT-01 — unknown route bypasses the error envelope
- [x] **#119** `bug` BUG-WALLET-02 — a losing wallet checkout is silently charged to the card
- [x] **#760** `bug` GET /health/ready hangs instead of reporting 503 when Redis is genuinely down
- [x] **#765** `bug` Notification route mutations are audited without the resulting order
- [x] **#761** `bug` The full gate has failed twice with tests that pass in isolation, and neither cause was found
- [x] **#11** `chore` Autocannon performance pass on commerce endpoints

## No milestone

- [ ] **#1469** `epic` 2.0.0 final: what is left
- [x] **#1096** `debt` 305 response properties are still unfiltered one level down, and 150 of them are the same ten decisions
- [x] **#876** `debt` 425 endpoints can answer 400 and do not document it, and the guard layer's 422 is undocumented everywhere
- [x] **#1118** `feature` A campaign's badge — the copy a customer reads — cannot be translated
- [x] **#1054** `task` A capability's read-only grant can become a write grant and no test notices
- [x] **#1142** `improvement` A forced recompute of a year's VAT report is 109 ms p95: decide whether it owes tier 4's good
- [x] **#1419** `improvement` A module outside the core lists the error keys it returns as data
- [x] **#1147** `improvement` A page of twenty full-shape documents costs 71-89 ms, and the open-object serializer is the top of it
- [ ] **#1472** `epic` Later: large items that need a product decision
- [ ] **#1470** `epic` Panel endpoints: operations the panel's screens will ask for
- [ ] **#1465** `epic` Panel foundation: what the back end owes the admin panel before and while it starts
- [ ] **#1467** `epic` Production readiness: security and operations work before 2.0 in production
- [ ] **#1471** `epic` Real-world verification: what has only been tested against fakes
- [ ] **#1447** `task` A slimmer runtime image, and a bill of materials of the image itself
- [x] **#763** `task` A slot's capacity can be cut below its live bookings, and nothing tells the operator
- [x] **#1129** `task` A video carries a poster the client supplies, with the video's privacy
- [x] **#1065** `task` An exemption naming an admin caller should not be expressible without a scoped sibling — needs a structural predicate, not a prose classifier
- [x] **#537** `task` Drop the AdminRole column and enum (the second half of T33.1e)
- [x] **#1455** `task` Extension request — a project's table that points at a kernel table with a foreign key
- [x] **#1134** `task` M30's performance half, re-scoped by who waits: all public reads, the member journey, and the back office where an operator waits on volume
- [x] **#758** `task` Stock-movement exporter and importer, so cost can arrive by import
- [x] **#1128** `task` Stock-movement import for serial-tracked pieces, through the piece's own lifecycle
- [x] **#1053** `task` The by-id surface is unscoped where the list surface is scoped — 15 org-scoped resolvers to triage
- [x] **#762** `task` The perf harness cannot mint an admin session, so 540 endpoints have no measurable budget
- [x] **#1072** `task` Two scope exemptions can delegate their safety to each other, and every instrument in the registry inspects nodes
- [ ] **#1459** `task` Upgrade the runtime to Node.js 26 (LTS) for 2.1
- [x] **#1021** `idea` Add lint and prettier --check to the lane fast check, scoped to the files a bundle touches — a branch green by its own tools keeps publishing a red main
- [x] **#1005** `idea` Guard: a _meta/ test that asserts every scenario document's front matter parses, reporting all offenders in one run
- [x] **#701** `idea` IDEA-60.1 — Video posters, and the media-binary decision that comes first
- [x] **#1303** `idea` IDEA-76.3 — the product kind field offers every kind composed on the instance
- [ ] **#1373** `idea` IDEA-80.2 — Organisation-owned wallets
- [ ] **#1406** `idea` IDEA-81.1 — Wallet amounts as 64-bit integers
- [ ] **#1408** `idea` IDEA-81.3 — A session for a person, issued to a service client that vouches for them
- [ ] **#1409** `idea` IDEA-81.4 — A conversational generation port in the kernel
- [ ] **#1410** `idea` IDEA-81.5 — Frames from the client on a WebSocket topic
- [ ] **#1411** `idea` IDEA-81.6 — An optional dependency between modules
- [x] **#690** `idea` No role can read the customer list without also being able to import into it
- [x] **#1025** `idea` Tenancy is skipped where the accessor lets it be: 32 call sites use findEntryById (no organisation axis) against 4 using findEntryInOrganization
- [x] **#764** `idea` The admin slot list shows capacity and never usage, so an operator cannot see a full day
- [x] **#736** `idea` The payment port needs supportsRefund — and the order desk is the caller that makes it real
- [x] **#965** `bug` `DELETE /admin/roles/{id}?reassignTo=` assigns a role without checking it, so an operator grants themselves any role on the instance
- [x] **#1012** `bug` `GET /admin/entries/filters` always answers an empty list — no filter declares the `admin_entries` surface
- [x] **#984** `bug` `global_` in scoped-tables.ts is an exemption with the noise removed: it hides every read of a model from the scope scanner, forever
- [x] **#993** `bug` `staleOnly` cannot be used without `force`, and the refusal says every language already has a version
- [x] **#997** `bug` `transfer.saved_view_not_yours` is thrown from nowhere, and the two comments that keep it alive are both wrong
- [x] **#1080** `bug` 💳 chargeMandate checks the card is ACTIVE, calls the gateway, then writes — two concurrent renewals charge twice
- [x] **#1083** `bug` 🔒 A checkout whose cart hold list is EMPTY claims nothing and sells a held piece again (#863's repair)
- [x] **#1081** `bug` 🔒 A personal-data export can be collected twice, and built twice, because both checks are check-then-act
- [x] **#1078** `bug` 🔒 The last-admin guard is a COUNT then a write: two concurrent demotions can leave an instance with no administrator
- [x] **#1071** `bug` 27 audit actions are written outside the AuditAction registry — and three of them gate a customer's security feed
- [x] **#1100** `bug` 59 message keys are translated into both locales and no request can produce them
- [x] **#838** `bug` A 2FA challenge token is reusable — one login attempt can mint several sessions
- [ ] **#1473** `bug` A browser on another origin cannot send PUT: CORS does not allow the method
- [x] **#947** `bug` A bulk action records counts and no ids, and the comment justifying that claims a per-record audit that does not exist
- [x] **#873** `bug` A cancelled order is told it has already been dispatched: one refusal message for every reason a cancel is refused
- [x] **#1137** `bug` A cart reserving pieces it already holds is told they are no longer available
- [x] **#945** `bug` A case document's download is attributable to nobody — the token is not bound to the admin who minted it, and the download audit has no actor
- [x] **#888** `bug` A case moved backwards to 'needs more information' stays uneditable, so the customer cannot answer
- [x] **#926** `bug` A case type serves an unpublished form's fields, while /forms/{slug} refuses the same form
- [x] **#894** `bug` A case-document download token is bound to the address, not the caller — another signed-in user on the same network can redeem it
- [x] **#918** `bug` A channel's masked credential can be pointed at an operator-chosen host and replayed there
- [x] **#1451** `bug` A channel's rate cap is a count, not a reservation: concurrent deliveries pass it together
- [x] **#1351** `bug` A click or hit flush that overlaps another returns before its rows are written
- [x] **#1041** `bug` A collection accepts a soft-deleted user as a member, creating personal data about an erased account
- [x] **#884** `bug` A concurrent payment callback drives one order to paid two or three times: settlePaymentTransaction's changed flag is a read-then-write
- [x] **#832** `bug` A content field accepts an impossible range (min above max, minLength above maxLength) and can then never hold a value
- [x] **#746** `bug` A country-restricted coupon is redeemable from anywhere — the COUNTRY gate has never been enforced
- [x] **#1076** `bug` A coupon minted by one organisation is redeemable on every other organisation's storefront
- [x] **#1055** `bug` A cross-cutting declaration also exempts a file from the round-trip rule
- [x] **#1383** `improvement` A customers import names an account by its phone where it has no email
- [x] **#835** `bug` A deactivated or soft-deleted account is signed in by the one-time-code and Google paths
- [x] **#1124** `bug` A deleted short link frees its key, so a printed code can be re-pointed by whoever claims it next
- [x] **#807** `bug` A disabled feature's widget is hidden from the catalogue but still readable directly
- [x] **#1023** `bug` A dismissal made by fixing a broken link is audited as a redirect, so it is invisible to an auditor looking at not-found paths
- [x] **#1061** `bug` A drill-through's record permission is not separable from the report permission for three of the four reports
- [x] **#977** `bug` A duplicate layout-template key answers 400 where the sibling content-type create answers 409, and the route declares no 409 at all
- [x] **#1088** `bug` A field's attach position is taken on trust, and its default collides after a detach
- [x] **#695** `bug` A foreign-key cycle joined by SET NULL is emptiable, and the reset guard refuses it
- [x] **#910** `bug` A form submission may reference any asset in the instance — existence is checked, ownership is not
- [x] **#1020** `bug` A free line with no quantity is a 500, and the same missing default sits in the spend bound
- [ ] **#1380** `feature` A gate for a project built as a fork
- [x] **#898** `bug` A guest can attach any private asset to a comment — the UGC ownership check skips both unowned sides
- [x] **#1051** `bug` A label can be applied to a record that does not exist, or belongs to another organisation
- [x] **#1089** `improvement` A lossless field-type widening should not be refused with the destructive ones
- [x] **#939** `bug` A menu item's href accepts javascript: and data: URLs and serves them on the public menu — the one authored URL on this surface with no scheme check
- [x] **#693** `bug` A model mapped into the export bundle can render nothing, and every guard still passes
- [x] **#856** `bug` A passkey-only account has no recovery path — losing the device locks it out permanently
- [x] **#805** `bug` A password change leaves the account's other sessions alive
- [x] **#1016** `bug` A path parameter in a dependsOn flow sequence still breaks gen:inventory, and nothing in a lane's own check can catch it
- [x] **#1035** `bug` A path parameter over 100 characters escapes the error envelope, and three schemas declare 128
- [x] **#854** `bug` A per-type reservation rule never reaches the cart, so a sale-rules toggle may be silently inert
- [x] **#928** `bug` A personalised public content response is not varied by the credential that personalises it
- [x] **#1013** `debt` A pinned count stated in prose inside an exemption's reason: the assist catalogue is six, the exemption says five
- [x] **#1121** `improvement` A pinned remark by an operator who has left can never be unpinned
- [x] **#879** `bug` A postcode is never validated against its country, and the shipping zone matcher matches postcodes across countries — while the tax resolver explicitly does not
- [x] **#1106** `bug` A public request cannot resolve its organisation from the host, so every public read is root-by-construction
- [x] **#1123** `feature` A public request carries no organisation, so an instance can run only root's storefront
- [x] **#959** `bug` A published entry slugged `filters` is unreachable at its canonical address
- [x] **#1450** `bug` A purge job with no setting deletes at its floor, not its window
- [x] **#705** `bug` A quota idempotency check returns another organisation's balance
- [x] **#968** `bug` A rearrangement's catch-all rewrites the specific refusal above it — layout.version_invalid is unreachable from every route, and a server fault reads as a client error
- [x] **#962** `bug` A refused filter surface is reported with the wrong-filter message, naming the parameter as if it were a filter
- [x] **#827** `bug` A rename in the same PATCH bypasses the item-field destructive guard and its audit entry
- [x] **#863** `bug` A repeated checkout on the same cart creates a second order for the same one-of-one piece
- [x] **#1022** `bug` A return reason that requires evidence counts the asset ids and then discards them — nothing is stored, resolved or owner-checked
- [x] **#1097** `bug` A route gates on one permission and computes its organisation reach from another — five routes
- [x] **#933** `bug` A saved search cannot hold a filter — every field predicate is refused at save and at run
- [x] **#759** `bug` A security signal whose result depends on the query plan: failure_run orders by a non-unique column
- [x] **#902** `bug` A SELECT key's option set can be shrunk under stored values — the sheet renders a retired option and the entry can no longer be saved
- [x] **#1087** `bug` A shipping quote converted at a stored rate does not say which observation it used
- [x] **#1102** `bug` A short key reaches unpublished content through the unpublish door, which the entropy rule does not watch
- [x] **#1039** `bug` A signed-in customer joining a waitlist or registering a warranty is recorded as anonymous
- [x] **#927** `bug` A single-use download link is spent even when the file turns out to be unservable
- [x] **#858** `bug` A soft-deleted entry keeps its slug forever, is absent from every admin surface, and cannot be restored
- [x] **#1103** `feature` A soft-deleted entry still cannot be restored — there is no restore surface and no way to list what was deleted
- [x] **#697** `bug` A sort that decides deletion must be total — the sweep, and password-policy's reuse window
- [x] **#886** `bug` A spec form's translated name and description are stored and rendered nowhere — the form-level translation endpoint has no reader
- [x] **#909** `bug` A stranger can restore a withdrawn marketing consent — the account branch of subscribe re-subscribes unconditionally
- [x] **#1049** `bug` A system-written timeline node is served as a deleted human account: actorKind never reaches the client
- [x] **#1462** `bug` A test that reads what git ls-files lists fails in a sparse checkout
- [x] **#923** `bug` A truncated but genuine image is a 500, and leaves its original in storage with no asset row to find it by
- [x] **#1077** `bug` A wallet hold's status is read BEFORE the lock that is supposed to serialise it
- [x] **#700** `bug` A workflow built through the admin API can mark an order paid without stamping paidAt, and refunded without returning money
- [x] **#1033** `bug` AC6 asks for inventory.config to be separate from settings.manage, and settings:manage is the only capability that reaches it
- [x] **#992** `bug` Adjacent routes disagree with themselves about 422 — translate can return one and does not declare it, duplicate declares one it cannot return
- [x] **#734** `bug` An abandoned redirect payment leaves the order unpayable, and resume cannot serve a redirect provider
- [x] **#816** `bug` An admin can take over a customer account by moving its email: no notice to the owner, no destination in the log
- [x] **#803** `feature` An admin who forgets their password has no way back in
- [x] **#804** `bug` An admin's login email can be changed with a session cookie and no password
- [x] **#1074** `bug` An editor can reach the submissions export and it answers 400 every time — the controller supplies a reason the caller is not allowed to need
- [x] **#1058** `bug` An empty PATCH on a remark is accepted and advances updatedAt
- [x] **#985** `bug` An empty PATCH to a glossary term advances the revision, discarding the tenant's whole translation memory
- [x] **#1112** `bug` An instance-wide record may name one organisation's asset or form — #1093's rule, at the five sites it did not reach
- [x] **#1093** `bug` An instance-wide shipping method may reference an organisation-scoped form or asset
- [x] **#960** `bug` An official reply past the configured thread depth is accepted, approved and never rendered — and the moderator is emailed about it
- [x] **#1052** `bug` An operator can read, close and reopen another organisation's orders by id: the admin order list is narrowed and every by-id handler is not
- [x] **#1030** `bug` An operator cannot withdraw a return: the cancel guard demands a confirm field the admin route's body schema forbids
- [x] **#1006** `bug` An operator in one organisation can read, edit and DELETE another organisation's short links
- [x] **#1120** `improvement` An operator is not told when a shipping rate's currency stops being convertible
- [x] **#1062** `bug` An operator reads another organisation's entry, UGC post and case by id — three of #1053's rows confirmed at runtime
- [x] **#1448** `bug` An operator scoped to one organisation can change an instance-wide content field definition
- [x] **#978** `bug` An organisation admin can give themselves any role on the instance, including the install tier, in one request
- [x] **#706** `bug` An organisation created through the API has no default stock location, so it cannot reserve or sell
- [x] **#971** `bug` An organisation's key is the address clients send and is freely re-assignable, so a released key silently redirects them into another tenant
- [x] **#1018** `bug` An OTP code can be spent twice: verifyOtp reads and checks, consumeOtpToken writes unconditionally, and nothing claims
- [ ] **#1463** `bug` An unknown notification channel's refusal lists the channels that exist
- [x] **#924** `bug` An upload above the outer ceiling answers 413 with a 400's error code and an untranslated parser string, undeclared on the route
- [x] **#862** `bug` Any guest order can be paid, or have a forged receipt claimed against it, by anyone holding its id
- [x] **#810** `bug` Any settings:manage admin can publish a Setting row, including an instance secret, to anonymous callers
- [x] **#1014** `bug` asAdmin(app, [caps]) resolves UPWARD to a system role holding far more — 442 call sites, none exact, and it produces guards that are red for the wrong reason
- [x] **#755** `bug` Asset is written into root, and per-policy dedupe turns that into a cross-tenant leak the moment it is not
- [x] **#824** `bug` BUG — /admin/form-fields returns 422 for an unknown upload policy key but declares only 400/401/403/404/409
- [x] **#822** `bug` BUG — a form field accepts minLength greater than maxLength, making a required field unsatisfiable on the public form
- [x] **#821** `bug` BUG — a form FILE field's upload policy is not enforced on the public upload route
- [x] **#1092** `bug` BUG — a profile avatar may name any IMAGE asset in the instance
- [x] **#915** `bug` BUG — a staff reply's emailedAt records the hand-off to the notifier, not the delivery, and notify cannot fail
- [x] **#846** `bug` BUG — an admin acting in one organisation can read, edit and delete another organisation's form by id
- [x] **#1091** `bug` BUG — an offline payment receipt may name any asset in the instance, and has no upload door of its own
- [x] **#847** `bug` BUG — deleting a form hard-deletes every submission it ever received, with no refusal, soft delete or warning
- [x] **#823** `bug` BUG — GET /admin/form-fields/ is an unbounded list, and its pagination exemption states a reason belonging to a different schema
- [x] **#819** `bug` BUG — PATCH /admin/form-fields/{id} with config:null does not clear the config, and a FILE field with a policy cannot change type
- [x] **#907** `bug` BUG — the submission status audit records the destination but not the origin, so a re-open and a close are indistinguishable in the log
- [x] **#848** `bug` BUG — the submissions export declares forms.view but is gated by submissions.export, and an operator without personal_data:export gets a 400 instead of the impersonal file
- [x] **#849** `bug` BUG — the submissions export resolves columns from the form's CURRENT fields, so removing a field erases every historical answer from the file
- [x] **#530** `bug` BUG-API-01 — request validation accepts what its schemas declare invalid
- [x] **#531** `bug` BUG-API-02 — list endpoints truncate silently: no pagination, no total
- [x] **#1304** `bug` BUG-API-03 — spec:diff reports nothing when an enum is dropped whole, and a narrowing when bounds replace one
- [x] **#1298** `bug` BUG-AUTH-02 — an admin's own password change ends the session that made it
- [x] **#1302** `bug` BUG-CART-01 — the cart response documents two removal reasons and the server sends a third, out_of_season
- [x] **#540** `bug` BUG-CI-01 — gen:inventory:check and gen:bundles:check have no app secrets in CI, so the pipeline cannot go green
- [x] **#826** `bug` BUG-COMMERCE-01 — a coupon created by a non-root organisation is written into the root organisation
- [x] **#828** `bug` BUG-COMMERCE-02 — coupon rule configs are not validated at write time, so a mistyped gate becomes a no-op
- [x] **#829** `bug` BUG-COMMERCE-03 — two concurrent redemptions of a single-use coupon both succeed
- [x] **#830** `bug` BUG-COMMERCE-04 — PATCH /admin/coupons/{id} silently ignores rules once the rulebook is published
- [x] **#831** `bug` BUG-COMMERCE-05 — PATCH /admin/campaigns/{id} treats an explicit null startsAt as absent when validating
- [x] **#842** `bug` BUG-COMMERCE-06 — a lost race on campaigns and coupons answers 500 instead of 409 or 404
- [x] **#859** `bug` BUG-COMMERCE-07 — an unknown campaign currency is refused as a 404, so the form has no field to mark
- [x] **#127** `bug` BUG-NOTIFY-01 — every notification enqueue is rejected by BullMQ
- [x] **#1307** `bug` BUG-NOTIFY-05 — the inbox pages over a non-unique order, so tied notifications repeat or vanish between pages
- [x] **#930** `bug` BUG-ORDERS-01 — PATCH /admin/orders/{id}/status moves the order AS THE SYSTEM, bypassing the workflow's admin and capability checks
- [x] **#889** `bug` BUG-PAYMENTS-01 — Two membership endpoints answer 500 on every success, and the write commits anyway
- [x] **#890** `bug` BUG-PAYMENTS-02 — A revoked card stays attached, and auto-renewal can be turned back on against it
- [x] **#891** `bug` BUG-PAYMENTS-03 — Nothing ever authorises a mandate, so the stored-card surface is unreachable and no membership can renew
- [x] **#892** `bug` BUG-PAYMENTS-04 — Revoking a card twice calls the gateway twice, and a stolen card becomes a customer's choice
- [x] **#534** `bug` BUG-REPORT-01 — reports bucket periods in UTC, so month boundaries are wrong for any non-UTC shop (and the calendar question sits on top)
- [x] **#533** `bug` BUG-SEED-01 — the seed fails on a fresh database: a product's reference collides with its own translation
- [x] **#851** `bug` BUG-SHIPPING-01 — a shipping rate in an unknown or unconvertible currency is accepted, then quoted as the order currency
- [x] **#852** `bug` BUG-SHIPPING-02 — a shipping zone with no match dimensions is accepted and can never match anything
- [x] **#904** `bug` BUG-SHIPPING-03 — an unknown taxClassKey on a shipping method is accepted, then silently taxed under another class
- [x] **#905** `bug` BUG-SHIPPING-04 — a carrier credential field can never be removed once written
- [x] **#906** `bug` BUG-SHIPPING-05 — carrier settings stores and returns plaintext beside a credentials field that does not
- [x] **#911** `bug` BUG-SHIPPING-06 — a shipping method whose form is deleted silently stops asking its required checkout questions
- [x] **#914** `bug` BUG-SHIPPING-07 — the shipping method write endpoints return 409 and 422 but declare neither in the OpenAPI spec
- [x] **#953** `bug` BUG-TAX-01 — GET /admin/tax/resolve reports a rate the engine will not charge, because it cannot express or return the treatment
- [x] **#1301** `bug` BUG-TAX-02 — a SERVICE line is taxed at the delivery basis in an order and at the customer's location in the tax preview
- [x] **#539** `bug` BUG-TESTING-01 — three test files open Redis connections to a hardcoded 127.0.0.1:6379, outside the per-worker isolation
- [x] **#541** `bug` BUG-TESTING-02 — reference.test.ts beforeAll sits against the 10s default hookTimeout and fails under CI load
- [x] **#661** `bug` BUG-UGC-01 — concurrent reactions leave a post's cached like/dislike counts wrong
- [x] **#942** `bug` BUG-WALLET-01 — an admin can credit their own wallet; the self-credit refusal in AC1 does not exist
- [x] **#943** `bug` BUG-WALLET-02 — admin wallet reads display the materialised counter, so a drifted balance is shown rather than surfaced
- [x] **#967** `bug` Bulk translation: the quoted price is not carried into the spend, so a confirm step cannot fail
- [x] **#969** `bug` Bulk translation: the two POSTs answer an undeclared 422 for an unenabled target locale
- [x] **#974** `bug` Bulk translation: the unconfigured-provider refusal shows "{purpose}" to the operator
- [x] **#840** `bug` Cart requiresShipping is computed, tested below the HTTP layer, and stripped before any client sees it
- [x] **#739** `bug` Checksum dedupe returns another policy's asset, so a private upload can yield a public one
- [x] **#1135** `bug` CI has not passed since 2026-09-15 — typecheck and lint run out of heap at 2 GB on the runner, so main builds no image
- [x] **#809** `bug` Claim items are ordered by a tied key, so their order is arbitrary
- [x] **#1019** `bug` claimPaymentTransaction does not claim: check-then-act on status, so two concurrent receipts both report changed
- [x] **#753** `bug` closes-audit --sha compares a short SHA to a full one: false warning, and the wait never matches
- [x] **#808** `bug` Concurrent saves of one admin's dashboard layout collide and 500
- [x] **#877** `bug` config.shared and config.unique cannot be set through the admin field API — accepted, 201, silently dropped
- [x] **#987** `bug` Confirming an offline payment settles money as the SYSTEM, with no audit naming the operator
- [x] **#1449** `bug` Content types, and creating a field definition, by an operator scoped to one organisation
- [x] **#1036** `bug` conventions.test.ts is vacuous on any test file whose describes name no endpoint
- [ ] **#1468** `bug` Creating, changing or deleting a payment method writes no audit row
- [x] **#955** `bug` CSV formula injection: the newsletter and user exports use the unguarded CSV writer, reachable unauthenticated
- [x] **#536** `bug` Dashboard widgets still bucket days in UTC while the reports now use the shop's timezone
- [x] **#865** `bug` Deactivating a content field is gated on content_types.create rather than .edit — latent until the fine permissions are grantable
- [x] **#893** `bug` Deleting a case document leaves the file in storage — the row goes, the identity document does not
- [x] **#885** `bug` Deleting a spec form leaves stale ids in EntrySpec's disable lists — the entry spec read then returns a payload its own write refuses
- [x] **#935** `bug` Deleting an asset leaves the public menu cache serving its URL for an hour — and the delete is not refused, though the orphan report counts the icon as a use
- [x] **#970** `bug` Deleting an organisation cascades 35 tables including its audit log, with no guard, no count and no confirmation
- [x] **#817** `bug` Demotion revokes the password and keeps the role grants, so re-promotion silently restores every capability
- [x] **#844** `bug` Detaching a field leaves its entry values orphaned, and detaching one that is not attached returns 200
- [x] **#839** `bug` Disabling the coupons feature leaves every code still discounting the cart
- [x] **#1377** `feature` Documents: require acceptance when an account is created
- [x] **#996** `bug` Duplicating an entry with children answers 500 whenever two copies want the same url key — and `count` above 1 with a subtree always does
- [x] **#811** `bug` Editing an auto-provisioned secret through the settings form leaves it undecryptable, with no path back
- [x] **#1082** `bug` Eight job and state starts write RUNNING (or the next state) without claiming it first
- [x] **#1379** `bug` Erasing users concurrently fails to start a transaction on a slow database (flaky last-admin-floor test)
- [x] **#981** `bug` Every content.* permission comes from one capability, so the action distinction on content routes cannot be granted apart
- [x] **#1132** `improvement` Every operation needs an operationId — a generated client names 759 functions after their URLs
- [x] **#1064** `bug` Every pipeline in the round is red on two tooling suites that cannot run in CI: gl.mjs acquires a credential at import
- [x] **#814** `bug` Exporting every customer leaves no audit trace, while listing one person's sessions does
- [x] **#1015** `bug` Field metadata serves presentation from a definition's stored config (AC 2), and the guard that forbids it is vacuous
- [x] **#843** `bug` Field reorder accepts a subset, an unknown id, duplicates and another type's field — leaving duplicate or non-contiguous positions
- [x] **#756** `bug` Fifteen writers overwrite a tracked history column and record nothing — #745's shape, repeated
- [x] **#709** `bug` Flaky query-plan test: SET LOCAL enable_seqscan is a no-op outside a transaction (attachments AC3)
- [x] **#546** `bug` Flaky: anti-automation re-challenge test fails intermittently under sharding
- [x] **#1070** `bug` Four error paths name i18n keys that do not exist — answered in English, in every locale
- [x] **#1042** `bug` Four of the nine membership-plan endpoints answer 500 on success, two of them after writing: the response schemas describe the entity where the controllers send an envelope
- [x] **#975** `debt` Four reorder endpoints accept a request that is not a permutation — the correct check already exists, eleven lines, shared by two endpoints
- [x] **#1422** `bug` function-blocks scanner loses its place after a file's first template literal
- [x] **#741** `bug` Gate-coverage guard accepts `resolveEntitlements(` as proof a read path applies the gate
- [x] **#548** `bug` GDPR erasure leaves personal data behind (28 of 37 person-linked models unclassified)
- [x] **#979** `bug` gen:inventory throws on main: an inline dependsOn sequence with a {param} is not valid YAML
- [x] **#973** `bug` GET /admin/reports/{key} answers 400 for an undeclared filter, and does not declare 400
- [x] **#1138** `bug` GET /catalog/facets fails tier 1: 578 ms p95, one GROUP BY per dimension over the product documents
- [x] **#1140** `bug` GET /me/saved-searches/{id}/run fails tier 2: 253 ms p95
- [x] **#857** `bug` GET /me/security/2fa reports enabled:false for an account protected by a passkey
- [x] **#900** `bug` GET /me/ugc/ — the total ignores the date filter the items obey
- [x] **#938** `bug` GET /menus?slugs= has no cap and issues one lookup per slug
- [x] **#1139** `bug` GET /seo/sitemap assembles every URL per request: 594 ms p95, against a budget of one stored read
- [x] **#699** `bug` GitLab silently drops the tail of a Closes list on merge — nine issues shipped and stayed open
- [x] **#1094** `tech-debt` Guard registries assert inside their loops, so one run reports one offender
- [x] **#1068** `bug` Half the named impersonation denials are never driven — the per-action test keeps its own copy of the list
- [x] **#958** `bug` Hiding a review leaves its star average on the cached product page for an hour — the privacy toggle does not bust, the moderation decision does
- [x] **#1333** `feature` IDEA — an operator cannot switch a reminder on: no endpoint reads or writes notification_reminders
- [x] **#1385** `improvement` IDEA — SMS campaigns to an audience, through a gateway's bulk sends
- [ ] **#1375** `idea` IDEA-80.4 — Wallet balance expiry
- [x] **#1330** `bug` BUG-NOTIFY-07 — the reminders' soft opt-in is never applied, and a reminder nobody received is recorded as sent
- [x] **#1324** `bug` BUG-TAX-05 — digital supplies and services are taxed at the seller's establishment whatever the customer's location
- [x] **#1300** `bug` BUG-TESTING-03 — upload-memory AC4 reads memory released during its floor run as a cost, and fails on a shared CI worker
- [x] **#1060** `bug` inventory_cost:manage declares thirteen write actions and is kept read-only only by the resource catalogue
- [x] **#1066** `bug` INVENTORY.md's rt tick is two-valued on a three-valued question — eleven POST-as-query endpoints
- [x] **#995** `bug` issue-status.mjs doing claims a CLOSED or already-reviewed issue, so a stale lane list can duplicate a finished bundle
- [x] **#738** `tech-debt` Label's hierarchy is safe only because it cannot be re-parented — the cycle check is a missing feature, not a guard
- [x] **#1069** `bug` Least-privilege tests on the orders surface prove the gate, not the split — and two grant capabilities that do not exist
- [x] **#544** `tech-debt` List endpoints have almost no filtering: one sort parameter in the whole API, and 4 of 86 list responses are searchable
- [x] **#936** `bug` Menu items are all created at sortOrder 0, and the reorder accepts a subset and a duplicate — the fourth surface with this shape
- [x] **#963** `bug` Money refunded through a claim is invisible in the tax and sales reports
- [x] **#908** `bug` Newsletter subscribe answers 'subscribed' for a registered address and 'pending' for an unknown one — account enumeration
- [x] **#989** `bug` No capability can grant a scoped permission, so every `:own` / `:all_orgs` reading in the authorization model is unreachable
- [x] **#1095** `tech-debt` No guard for a status a route declares and cannot answer — the inverse of W7.6 reach
- [x] **#1028** `bug` No operator can move a return: the claim workflow stores a permission where the runner checks a capability, so every admin transition is 403
- [x] **#1047** `bug` Nobody can confirm an entry timeline node: confirmPermission names content_types.publish, which the catalog does not declare
- [x] **#853** `bug` Nothing asserts email_verified, and it is the only check between a Google token and an existing account
- [x] **#815** `debt` Nothing checks response schemas for credential fields — the PII guarantee is 749 hand-written schemas
- [x] **#802** `bug` Nothing checks the milestone documents against the issue tracker, in either direction
- [x] **#1043** `bug` Nothing serves the public membership-plan list: listPublicPlans has no caller in src/, so AC6's invite-only filtering runs only in tests
- [x] **#917** `bug` Notification channel verify/test echo the provider's raw error back to the caller
- [x] **#913** `bug` One spec form can hold two keys with the same machine key — the flat field-metadata surface then emits two fields with one key
- [x] **#1090** `bug` One unwritable row takes the whole import PREVIEW down — apply catches per row, preview does not
- [x] **#688** `bug` Parent-scoped models are outside BOTH organisation guards, and the brief says one covers them
- [x] **#825** `bug` PATCH /admin/content-fields/{id} applies a key or type change over stored entry data, and the next entry save destroys the value
- [x] **#1086** `bug` PATCH /me/profile claims a sign-in identifier without verifying it — User.phone is written unverified
- [x] **#870** `bug` PATCH /me/profile says whether a phone number is already registered, one endpoint away from a flow that deliberately does not
- [x] **#912** `bug` PATCH a spec group always answers keys: [] — the response asserts the group is empty whatever it holds
- [x] **#1009** `bug` PATCH on a short link answers 200 and discards the new target when targetType is omitted
- [x] **#703** `bug` PaymentTransaction is declared scoped("Order") and has no relation to Order — an unenforceable classification
- [x] **#869** `bug` Per-entry spec disable lists are stored but never consulted on write — a disabled required key makes the entry unsavable
- [x] **#867** `bug` Per-entry visibility is honoured by the entry detail read and by nothing else — eleven sibling endpoints ignore it, including DELETE
- [x] **#833** `bug` Per-type config rejections return BAD_REQUEST with no details.fields, so the panel cannot attach the error to a field
- [x] **#551** `bug` permissionGranted ignores the grant scope suffix, refusing every scoped grant at the route gate
- [x] **#860** `bug` POST /admin/entries silently ignores isTemplate — the create omits the column the update writes
- [x] **#998** `bug` POST /admin/report-schedules/ tells a real report key from an unknown one (403 vs 404) while every read on the surface hides it
- [x] **#834** `bug` POST /auth/google bypasses an enrolled second factor
- [x] **#836** `bug` POST /auth/otp/verify distinguishes 'no code requested' from 'wrong code' in the response body
- [x] **#841** `bug` POST /auth/password raises a proof-of-work challenge the client cannot answer, so three wrong guesses disable the correct password
- [x] **#1145** `improvement` POST /cart/reserve sits on tier 1's line: 47–52 ms p95, and it resolves the basket twice
- [x] **#1038** `bug` POST /media/uploads/local answers an undeclared 406 with code BAD_REQUEST and an untranslated message
- [x] **#1034** `bug` POST /media/uploads/local buffers up to 200 MB before checking the signature
- [x] **#1002** `bug` Provider configuration validates every purpose against the translation registry, so a generation-only or vision-only adapter cannot be configured
- [x] **#696** `bug` pruneVersions can permanently delete the newest entry version — createdAt is not a total order
- [x] **#742** `bug` Public term page counts and paginates over entries the reader may not see
- [x] **#868** `bug` PUT /admin/entries/{id}/prices does not validate priceListId — an unknown id is a 500 and a foreign-currency list is accepted
- [x] **#871** `bug` PUT /admin/entries/{id}/terms does not bust the taxonomy cache for a REMOVED term — the public term page keeps listing the entry
- [x] **#861** `bug` Re-publishing a live entry moves its publishedAt to now, and the date is public
- [x] **#751** `bug` regeneratePolicyRenditions re-uploads every original it regenerates
- [x] **#818** `bug` remove.sh cannot clean up after a worktree whose directory is already gone
- [x] **#954** `bug` Renaming a field set onto an existing key answers 500 instead of the 409 the route declares
- [x] **#737** `bug` Report schedules for an unregistered report cannot be read, disabled or deleted
- [x] **#999** `bug` Report-schedule bodies publish "required … refused otherwise" for dayOfWeek/dayOfMonth, and the code defaults and nulls them
- [x] **#676** `bug` report-schedules: the no-figures assertion searches a random token, and flakes about 1% of runs
- [x] **#545** `tech-debt` Responses expose bare actor ids: a blog post says who wrote it only as a cuid
- [x] **#735** `bug` Retention: 22 of 27 purgeable models have no registered purge job, and the guard only checks the other direction
- [x] **#899** `bug` Reviews: display off withdraws the list and keeps publishing the star average — comments do the opposite
- [x] **#864** `bug` Revoking a session does not end it — the revoked device keeps full access for 15 minutes and can revoke everyone else
- [x] **#950** `bug` robots and the sitemap index advertise the same documents at two different paths
- [x] **#1084** `bug` role-lookups pins its members by line number, so an unrelated comment fails it
- [x] **#986** `bug` role-writes.test.ts checks the cache bust per FILE, so it cannot see the six-becomes-five degradation its own header describes
- [x] **#1037** `bug` ROUND_TRIP_MARKERS cannot express a storage round-trip, and a comment satisfies it
- [x] **#757** `debt` Route the four operator-configured fetch call sites through safeFetch
- [x] **#689** `bug` SavedView's scope says shared, its foreign key says one person's — a ROLE/ALL view dies with its creator
- [x] **#660** `bug` Schema drift: schema.prisma and the migrations on main disagree, and the difference attaches to the next milestone's migration
- [x] **#837** `bug` scripts/worktree/new.sh: backticks in a heredoc comment run as a command during provisioning
- [x] **#1113** `bug` SECURITY — a tenant operator reads every organisation's audit log: the list is exempt as 'the instance's' and narrowed for nobody
- [x] **#983** `bug` SECURITY — an editor in one organisation can mint a working preview link to another organisation's unpublished entry, and revoke theirs
- [x] **#991** `bug` SECURITY — an editor in one organisation can queue a machine translation of another organisation's entry, and read any translation job by id
- [x] **#966** `bug` SECURITY — an editor in one organisation can read, reshape, reorder and delete another organisation's page layout by entry id
- [x] **#1110** `bug` SECURITY — an operator can take payments against another organisation's order: five order sub-routes and the offline-confirm pair skip the tenant narrowing
- [x] **#1114** `bug` SECURITY — an operator in one organisation downloads another organisation's customer identity documents: the case-document routes never check the case's organisation
- [x] **#1117** `bug` SECURITY — an operator reads another organisation's form, drafts included, through field metadata by slug
- [x] **#1111** `bug` SECURITY — an operator reads, edits and deletes another organisation's media by id: the library list is scoped, the by-id handlers are not
- [x] **#976** `bug` SECURITY — capturing a page with its data publishes one tenant's content to every tenant, and falsifies the reason layout templates are exempt from organisation scoping
- [x] **#1075** `bug` SECURITY — every entry created through the admin API lands in the root organisation, so the tenancy narrowing filtered a constant
- [x] **#957** `bug` SECURITY — one tenant's moderator can hide, reject and officially reply to another tenant's UGC by id
- [x] **#1010** `bug` SECURITY — pinning and re-parenting take no access at all: one tenant can pin another's article, and splice their entry into its own tree
- [x] **#850** `bug` SECURITY — the admin order read is unscoped by tenant, behind an exemption whose stated reason is false
- [x] **#1115** `bug` SECURITY — the order desk puts another organisation's product on an order, reserving or selling their piece: product ids from the request are resolved with no organisation
- [x] **#1116** `bug` SECURITY — the permission explainer answers for any organisation the caller names: an operator in one organisation reads another's members and their roles
- [x] **#1144** `bug` Seeded content types carry `_` keys that GET /content/{typeKey} refuses
- [x] **#1059** `bug` Seven commerce bounds cannot be changed: their keys are registered on no sale panel, so the resolver never carries them
- [x] **#880** `bug` Seven M30 bundle issues carry fewer acceptance criteria than the milestone section they were generated from — 24 criteria lost
- [x] **#707** `bug` Seven org-scoped models can only be written into the root organisation, and the read guards pass over it
- [x] **#1101** `bug` Seven translatable entity types are stored and read by nothing — #886, seven more times
- [x] **#550** `bug` Shipping method tax class never resolves its rate — the fee is taxed at the default class
- [x] **#982** `debt` Six error messages render a literal {placeholder} to the operator — and no test can see it
- [x] **#670** `bug` Six report_schedule messages use the {{param}} dialect the interpolator no longer substitutes
- [x] **#702** `bug` slugify mangles accented Latin — 'Café Crème' becomes 'caf-cr-me' on the live catalogue
- [x] **#951** `bug` Sorting support visits by volume ignores every filter and miscounts the total
- [x] **#903** `bug` Spec group and key ordering: create uses count() so it collides after a delete, and both reorders accept a subset and a duplicate
- [x] **#1122** `bug` spec:diff calls a request that now refuses {} and a response field that may now be null 'no breaking changes'
- [x] **#744** `bug` spec:diff calls a required property of a NEW OPTIONAL object a breaking change
- [x] **#1417** `bug` spec:release fails a merge request for breaks main already accepted and has not released
- [x] **#745** `bug` Subscription recovery from grace leaves no trace on the row — renewal clears graceEndsAt and records nothing
- [x] **#730** `tech-debt` Taxonomy tree reads are unbounded — #431 AC 7, the one criterion T52.1 found unmet
- [x] **#994** `bug` Ten of the order desk's routes can return 400 and none of them says so
- [x] **#881** `bug` Term sortOrder is never a permutation of a parent's children — reorder accepts a subset and a duplicate, create and reparent never assign one
- [x] **#692** `bug` The admin claim queue reads every organisation's claims — no narrowing, and no guard examines the model
- [x] **#704** `bug` The admin hold desk reads and mutates every organisation's reservations — reachable today
- [x] **#1032** `bug` The admin serial lookup ignores the acting organisation, so a tenant sees another tenant's piece and what it cost
- [x] **#1107** `bug` The admin settings DTO says whether a company may override a key but not whether the world may read it
- [x] **#1105** `bug` The assist discard route keeps a blanket content.*.edit gate a media operator cannot pass
- [x] **#952** `bug` The bulk feature setter is guarded by features.list while the single toggle uses features.config
- [x] **#1108** `bug` The CAPTCHA provider secret is the one credential in the registry stored in plaintext
- [x] **#946** `bug` The case id in /admin/cases/{id}/documents/{docId}/* is never checked — a document is reviewed and downloaded through any case's URL
- [x] **#919** `bug` The channel delete guard protects the default instead of the last reachable channel, and PATCH walks round it
- [x] **#920** `bug` The channel-list pagination exemption states a reason belonging to the provider registry nested inside it
- [x] **#874** `bug` The computed invoice reads the seller from live settings, so renaming the shop renames the issuer on every un-backfilled invoice
- [x] **#1099** `bug` The content-TYPE config rejection still carries no field (the half #833 did not move)
- [x] **#1027** `bug` The conventions registry fails OPEN: 44 of 217 endpoint test files claim zero endpoints and are silently skipped
- [x] **#964** `bug` The customer tax surface documents orders:manage, enforces users:manage, and its masked read has no caller
- [x] **#1146** `bug` The debounced sitemap regeneration writes relative <loc>s, so every shard after a content write is invalid
- [x] **#1136** `bug` The division seed makes two round trips per row, so a re-seed test times out on CI
- [x] **#806** `bug` The document-reviews badge counts every organisation's pending documents
- [x] **#931** `bug` The event test-send fires through a disabled event or a disabled route and reports plain success
- [x] **#961** `bug` The filter-discovery route declares a 404 it cannot emit, and echoes an unchecked type key
- [x] **#916** `bug` The first-run tour is silently truncated at twenty steps by a list helper's default
- [x] **#990** `bug` The generic export job list takes its organisation reach from `users.list`, a permission unrelated to what it lists
- [x] **#875** `bug` The guest order lookup authenticates on an email plus a consecutive order number, so the pair carries no entropy
- [x] **#1040** `bug` The history-writes guard derives its corpus from a hand-written regex that names six of the eight tracked models, so ClaimItem and Subscription writes are unguarded
- [x] **#1004** `bug` The import upload answers 403 for a withheld importer while the template answers 404 — the oracle the template's own comment warns about
- [x] **#710** `bug` The milestone claim step names an epic issue that has not existed since M48
- [x] **#1133** `improvement` The OpenAPI document names six shared schemas and inlines the rest, so a generated client has no type for a quote
- [x] **#1079** `bug` The order and claim workflow transitions read the state, run the effects, and write unconditionally
- [x] **#1073** `bug` The order desk's five route-level permissions collapse to one capability — no role can hold any of them apart
- [x] **#878** `debt` The order ownership rule is inlined six times across four services, and the shared loader it argues for has two callers
- [x] **#1063** `bug` The organisation-scope exemption map is unverified prose: 3 of 4 caller counts stale, 2 entries name an admin caller, 1 states a control that does not exist
- [x] **#972** `debt` The organisation-scope registry is keyed per function and decides per caller — three critical cross-tenant defects through one hole
- [x] **#1104** `bug` The own-posts list masks SPAM to PENDING regardless of moderation mode — under `auto` that is an announcement
- [x] **#845** `bug` The pagination sweep counts a nested array as a top-level one, which is what makes its exemption map unauditable
- [x] **#812** `bug` The pinned overridable set reads one of two seed files, so the whole security group is unclassified
- [x] **#887** `bug` The public case tracker's timeline has no serialisation net, and a CaseEvent carries an officer's free-text note
- [x] **#712** `bug` The public storefront address is an env var, so it needs a redeploy and cannot differ per organisation
- [x] **#1017** `debt` The publish/edit split these routes are gated on cannot be expressed — no grant yields content._.edit without content._.publish
- [x] **#1109** `bug` The published OpenAPI document contains a $ref to a schema it does not define
- [x] **#1131** `bug` The published OpenAPI document is invalid for the version it declares, and two routes publish parameters that do not exist
- [x] **#1085** `bug` the rank-guard check tests presence, and three pinned functions guard two roles each
- [x] **#1057** `bug` The remark edit comment argues for a manager override the code refuses
- [x] **#1056** `bug` The remark thread read answers with one remark when asked with a reply id
- [x] **#1044** `bug` The retention dry-run over-attributes rows to a cascading child job
- [x] **#1045** `bug` The retention report does not say what it cannot see, while the dry-run beside it does
- [x] **#1046** `bug` The retention report reports an unknown last-run count as zero
- [x] **#1031** `bug` The return queue's route types name raisedAtFrom/raisedAtTo; the querystring accepts raisedFrom/raisedTo and refuses the declared pair
- [x] **#941** `bug` The saved-view query cap is named in bytes and enforced in UTF-16 code units
- [x] **#937** `bug` The search snippet is HTML by contract and unescaped in fact — an author can plant script in it
- [x] **#1011** `bug` The short-link click series has an inclusive 'to' and a lifetime 'total', so adjacent windows double-count and an empty window reports 15 clicks
- [x] **#1007** `bug` The short-link entropy re-check misses the generated key, which is the case its own comment describes
- [x] **#1008** `bug` The short-link search is case-sensitive, so a code typed off a printed box in capitals finds nothing
- [ ] **#1464** `bug` The SMTP channel names the setting it refuses
- [x] **#901** `bug` The spam mask is defeated by the edit refusal — a masked post says PENDING and 409s
- [x] **#929** `bug` The spec-compare route validates locale differently from its six sibling endpoints
- [x] **#883** `bug` The Stripe webhook answers a missing secret and a forged signature identically, so an unarmed deployment is indistinguishable from an attack
- [x] **#1143** `bug` The submissions export answers an undeclared 202, and answers it for a failed export
- [x] **#934** `bug` The template save endpoint accepts patternRef/patternArgs, discards them, and erases a stored pattern on every edit
- [x] **#1098** `bug` The third side of the unknown-reference rule: what a write answers when the SERVER named the thing
- [x] **#988** `bug` The translation-memory savings read is instance-wide, so a tenant operator sees every organisation's savings
- [x] **#1001** `bug` The two media assist actions are unreachable by media operators — a blanket content.*.edit gate sits in front of the per-action check
- [x] **#1127** `bug` Three lists declare a filter contract their service never resolves — sort, date bounds and id sets are accepted and ignored
- [x] **#1048** `bug` Timeline confirm gate has an empty refusal set: orders:manage grants orders.process, so reading a timeline implies confirming it
- [x] **#1050** `bug` Timeline confirm reveals whether a node id exists before checking the caller's rights, while the read endpoint gates first
- [x] **#980** `bug` Two currency-conversion contracts, and the one documenting stale-rate behaviour has no caller
- [x] **#1000** `bug` Two of the six assist actions cannot be accepted — an SEO suggestion never reaches the seo column and a term suggestion never becomes a term
- [x] **#1067** `bug` Two POST-as-query endpoints assert nothing about persistence
- [x] **#1003** `bug` Two simultaneous applies with one preview token both succeed — the nonce is spent after the apply, not claimed before it
- [x] **#1029** `bug` Two simultaneous decisions on one return item both succeed, and the change history then records two exclusive transitions out of PENDING
- [x] **#1024** `bug` Upload-policy AC 1 is unwitnessable: media:manage grants media.create and media.config inseparably, so four write gates are decorative
- [x] **#1026** `bug` upload.too_large reports a rounded megabyte figure: 0 MB for any sub-512KB policy, and a limit LARGER than the real one whenever it rounds up
- [x] **#1126** `spike` An operator-surface profile answer is returned to the person on GET /me/profile — decide whether it should be
- [x] **#1299** `chore` Build the bundle jobs' image once per pipeline, not three times at once
- [ ] **#1420** `chore` Drop the channel type's enum columns, triggers and type one release after M81 (contract of M81 T81.15)
- [x] **#1381** `improvement` Published error keys for a module outside the core
- [ ] **#1356** `task` Re-measure the endpoint budgets on 1.0.0, on a machine nothing else is using
- [x] **#1141** `improvement` Two catalog detail reads miss tier 1's good: brands/{slug} 75 ms, products/{slug} 51 ms
- [x] **#1130** `bug` Two catalogue indexes refuse to save any entry whose price is not an integer, of any content type
- [x] **#1119** `bug` Two stored-side refusals still answer 404 through a shared currency lookup
- [x] **#1378** `bug` Wallet: a checkout hold whose process died stays active with no expiry
- [x] **#1306** `chore` CI installs apt and apk packages from the internet on every run, so an upstream outage fails every pipeline
- [x] **#123** `chore` Refresh dependencies, and take the two low-risk majors
- [x] **#1305** `chore` Report the tests that finish within a margin of their timeout on the runner
- [x] **#1334** `chore` Six endpoints have a test and no scenario document, and no check asks for one
- [ ] **#1421** `chore` Stop writing google_identities one release after M81, then drop it the release after (contract of M81 T81.22)
- [ ] **#1466** `docs` Rewrite the admin-panel guide: foundation, build order, screens and an endpoint index
- [x] **#543** `tech-debt` The test suite has never been typechecked — 270 errors across 74 files
- [x] **#813** `bug` The users CSV export does not neutralise formula-leading cells, and the guard has existed since M42
- [x] **#691** `bug` Three admin resources are gated on permissions no capability grants, so 14 endpoints answer 403 to everyone
- [x] **#895** `bug` Three DELETE routes declare an empty object schema and answer {}, discarding what the service returns
- [x] **#949** `bug` Three endpoints empty a declared JSON field on the wire — a union type array serialises to {}
- [x] **#940** `bug` Three saved-view endpoints skip the resource capability check the gate's own comment promises
- [x] **#731** `bug` Twenty-eight modules outside src/services/settings still read the registry directly, so the overlay stops at the directory boundary
- [x] **#882** `bug` Two concurrent deliveries of one Stripe event settle the order twice, email the customer twice, and answer 500 so Stripe retries
- [x] **#740** `bug` Two concurrent uploads of identical bytes crash on the Asset.storage_key unique constraint
- [x] **#872** `bug` Two different orders are shown the same invoice number: the pre-M40 allocator is still live on the invoice read path
- [x] **#866** `bug` Two entry sub-resource reads answer 200 with an empty payload for an entry that does not exist, where seven others 404
- [x] **#948** `bug` Two locale sisters sharing a slug: one is dropped from the sitemap, and both surfaces emit an hreflang pointing at itself
- [x] **#694** `bug` Two where-fragments merged by spread: a silent key collision waiting for its second key
- [x] **#743** `bug` typecheck is red on main: an @ts-expect-error above a multi-line import suppresses nothing
- [x] **#855** `bug` Wallet history: total ignores the date filter the rows are narrowed by
- [x] **#820** `bug` worktree new.sh: backtick in an unquoted heredoc prints 'connection_limit: command not found' on every provision
- [x] **#529** `spike` SPIKE — a stage environment for quarkino-core
- [x] **#921** `chore` A route comment documents 422 for a parity failure the code answers 400 for
- [x] **#748** `chore` breaking-change is both an owner gate and a CI override, and the board cannot tell which
- [x] **#922** `chore` Forty-three endpoints return their whole response unfiltered, and the serialiser is what protects the rest
- [x] **#925** `chore` notifications:manage grants 'process' — the right to make the instance send — to anyone who may list a channel
- [x] **#956** `chore` One hundred and sixty-seven route permissions, thirty-eight capabilities, and no actor can tell most of them apart
- [x] **#932** `chore` One question, four answers: what a write does when it names something the system does not know
- [x] **#528** `chore` prisma/seed/* has type errors the typecheck gate never sees
- [x] **#542** `chore` Pull CI packages and base images from the local mirrors
- [x] **#750** `chore` reparentTerm's descendant depth shift had no test until M54 borrowed the code
- [x] **#124** `chore` Resolve the deepmerge-ts advisory in the production graph
- [x] **#944** `chore` Sixty endpoint test files claim no endpoints, so the inventory calls them untested and the write-rule never runs
- [x] **#535** `chore` Stand up the Quarkino Core stage box, deployed by CI
- [x] **#532** `chore` Systematic API contract audit — find the rest of the #530/#531 class
- [x] **#896** `chore` The card delete validates a mandate id with the subscription id schema — correct only by coincidence
- [x] **#897** `chore` The conformance sweep cannot tell a documented response from one documented as nothing
- [x] **#538** `chore` The endpoint inventory's Auth column still shows the retired capabilities
- [x] **#749** `chore` The gate does not check dependency licences, and #711 was found by hand
- [x] **#752** `chore` The label taxonomy is a registry with no guard — an unknown --label mints a permanent one
- [x] **#698** `chore` The local gate and CI are two lists of the same commands, and they have drifted
- [x] **#754** `chore` The Node version is declared twice and enforced nowhere — the wrong major surfaces as five unrelated test failures
- [x] **#747** `chore` Three toAddressDTO implementations drift, and only two of them fail typecheck
- [x] **#122** `chore` Upgrade the runtime to Node 24
- [x] **#708** `chore` Wire dateCalendar across the remaining date-ranged list contracts
- [x] **#527** `docs` Shipped-vs-planned pass on QUARKINO-CORE-PRODUCT-OVERVIEW.md
- [ ] **#1474** `feature` What the panel shows from a registry is English only: reports, settings, widgets, features, capabilities
