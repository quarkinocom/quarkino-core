# The open board, decided — 2026-09-02

A pass over every open issue in the project, one at a time: 285 of them, of which 163 were ideas
that had never been given a verdict. Every one now has a disposition. Nothing is left in the state
that made this necessary — a board where a real gap and a passing thought looked identical.

## The result

|                                     | Before | After |
| ----------------------------------- | -----: | ----: |
| Open issues                         |    285 |   228 |
| Ideas with no verdict               |    163 |     0 |
| Issues with no milestone            |    168 |     1 |
| Active milestones with no open work |     14 |     0 |

**57 issues closed** — three because the thing already exists, one because it was fixed this
morning, six folded into a better statement of the same idea, and forty-seven because nothing is
driving them. **121 retargeted** into nineteen new milestones, ordered into three rounds.
**34 of those — every issue in round A — were rewritten with numbered, testable acceptance criteria
and a task-specific Definition of Done**, so the lanes that pick them up start from a fixed bar
rather than a one-line note.

Closing is not a verdict that an idea was wrong. A closed issue stays searchable and reopens in a
second; what it stops doing is competing for attention with work that is actually next. The
reasoning is on every closure, so the next reader inherits the decision instead of re-deriving it.

## Three things this pass found

**Three ideas were already built.** #6 asked for a returns flow; M40 shipped `Claim`, `ClaimState`,
`ClaimTransition`, `ClaimReason` and `ClaimItem`, and the operator queue is live. #318 asked for
return-rate reporting by product and by reason; !112 shipped both as declared reports
(`commerce.returns_by_reason`, `commerce.returns_by_product`). #281 asked for a staff-only note on
an order; M37's `Remark` is internal by construction and T37.3b's scan enforces it. All three were
verified against the schema and the source, not against a status label — the tracker has been wrong
before, and it was wrong here in the other direction too: fourteen milestones were still marked
active with no open work left in them.

**One dependency had already cleared and nobody noticed.** #5 (B2B orders) was parked in the M29 era
because "there is no first-class organization model". M33 built one. The idea stays closed on its
merits — the owner scoped it out — but the recorded reason for parking it had quietly become false,
which is how a stale reason outlives the decision it was made under.

**The absent spend ceiling turns out to have a dependency.** The metered-provider policy deliberately
has **no hard ceiling** — the owner's explicit call, with the risk stated. A policy without a ceiling
depends entirely on the spend being visible, and today it is not: the usage ledger counts units and
nobody has to look. That makes #349 (provider cost reporting) not a nice report but the control the
missing ceiling assumes, and it has been priced and scheduled accordingly.

## How the rounds are ordered

Round A is five lanes that can run **in parallel** the moment M42's import half lands, because they
touch five disjoint parts of the tree: the list-query contract, the order/payments path, the
notification engine, the content models, and the test harness. Round B follows. Round C is real work
with no one waiting on it.

**M30 stays last**, per the owner's instruction: ninety-three endpoint bundles that assert what the
API currently does, run after the changes rather than before them, so they are written once against
a settled surface instead of twice.

## The nineteen milestones

### M49 — List Contract Completeness & API Governance · round A

_The baseline every list endpoint inherits, and the CI gates that keep the contract honest._

| Issue | Priority | Title                                                             |
| ----- | -------- | ----------------------------------------------------------------- |
| #558  | high     | An id-set filter on every list: ids and notIds                    |
| #560  | high     | Filter by creator and owner, as a choice rather than only a scope |
| #21   | medium   | OpenAPI breaking-change gate                                      |
| #25   | medium   | Generated API collection                                          |
| #26   | medium   | Rate-limit policy audit                                           |
| #561  | medium   | Sparse fieldsets                                                  |

### M50 — Money Traceability & Order Effects · round A

_An order's money and side effects become records that can be read back, not flags._

| Issue | Priority | Title                                                                                    |
| ----- | -------- | ---------------------------------------------------------------------------------------- |
| #285  | high     | An effect ledger instead of effect flags                                                 |
| #552  | high     | Two shipped capability-grant migrations insert blind and fail on a truncated roles table |
| #667  | high     | Record refund attempts, so a failed or indeterminate refund leaves a trace               |
| #229  | medium   | Timeline as the customer-facing order tracker                                            |
| #278  | medium   | Order close and reopen as an accounting boundary                                         |
| #280  | medium   | Handover record                                                                          |
| #284  | medium   | Releasing a coupon redemption                                                            |

### M51 — Notification Preferences & Delivery Truth · round A

_A recipient chooses what reaches them, and every send says what actually happened._

| Issue | Priority | Title                                 |
| ----- | -------- | ------------------------------------- |
| #341  | high     | Per-user channel preferences          |
| #228  | medium   | Remark mentions and notification      |
| #317  | medium   | Claim SLA and ageing alerts           |
| #342  | medium   | Delivery receipts and read tracking   |
| #343  | medium   | Template preview and test send        |
| #344  | medium   | Event groups                          |
| #346  | medium   | Digest notifications                  |
| #349  | medium   | Provider cost reporting               |
| #350  | medium   | Localised sender identity per channel |

### M52 — Curated Collections & Editorial Ordering · round A

_An editor assembles and orders a set of things without a developer._

| Issue | Priority | Title                                     |
| ----- | -------- | ----------------------------------------- |
| #553  | high     | Curated, ordered, cross-model collections |
| #431  | medium   | Nested taxonomy terms                     |
| #458  | medium   | Duplicate as template                     |
| #482  | medium   | Copy a row between pages                  |

### M53 — Test-Suite Economics & Developer Loop · round A

_The suite's real ceiling is the per-test database reset; this milestone attacks the cost of the loop itself._

| Issue | Priority | Title                                                                                    |
| ----- | -------- | ---------------------------------------------------------------------------------------- |
| #30   | high     | Cheaper per-test database reset                                                          |
| #669  | high     | An order-dependent test: enterWith leaks an injected request's actor into the test body  |
| #10   | medium   | Commerce mega HTTP capstone e2e (catalog→cart→checkout→refund + rules-changed invariant) |
| #12   | medium   | Verify golden-fixture parity via prisma migrate reset + seed                             |
| #22   | medium   | Test-impact selection from the dependency graph                                          |
| #668  | medium   | Consolidate the remaining ~47 hand-rolled Redis doubles onto the shared one              |
| #9    | low      | Rewrite the README to be project-specific                                                |
| #126  | low      | Make the generated issue index Prettier-clean by construction                            |

### M54 — Person & Place Data · round B

_A person may hold more than one number, and a place becomes something the system can query._

| Issue | Priority | Title                                                 |
| ----- | -------- | ----------------------------------------------------- |
| #557  | high     | More than one phone number per person                 |
| #172  | medium   | Session location hint from IP                         |
| #554  | medium   | Geography below province: city, district, coordinates |

### M55 — Pricing History, Coupon Rulebooks & Demand Signals · round B

_What a thing cost over time, promotions that can be edited safely, and the demand the catalogue already produces._

| Issue | Priority | Title                                                                              |
| ----- | -------- | ---------------------------------------------------------------------------------- |
| #556  | high     | Price history: what a thing cost, over time                                        |
| #426  | medium   | Trending content                                                                   |
| #429  | medium   | Price-drop and back-in-stock alerts from favourites                                |
| #434  | medium   | Bot and crawler classification                                                     |
| #555  | medium   | Coupon rulebooks                                                                   |
| #666  | medium   | Best sellers can go net of returns now that M40's claims exist — but only by units |
| #250  | low      | `sale_period` / seasonal availability                                              |

### M56 — Operator Safety & Data Hygiene · round B

_The safety devices around destructive and disclosing operations, and the reports that make waste visible._

| Issue | Priority | Title                                   |
| ----- | -------- | --------------------------------------- |
| #231  | high     | Retention dry-run                       |
| #212  | medium   | Orphan asset report                     |
| #213  | medium   | Policy simulation endpoint              |
| #226  | medium   | "Who changed this field" reverse lookup |
| #379  | medium   | Export quota per operator               |
| #227  | low      | Label visibility per operator           |

### M57 — Import / Export Follow-ups · round B

_The conveniences M42's engine makes small: templates, formats, more definitions, a schedule._

| Issue | Priority | Title                                                  |
| ----- | -------- | ------------------------------------------------------ |
| #370  | medium   | Scheduled recurring exports to an external destination |
| #372  | medium   | More importers                                         |
| #373  | medium   | Import templates                                       |
| #375  | medium   | Export as a saved-view action                          |
| #376  | medium   | Column-set presets per exporter                        |
| #377  | medium   | JSON and JSONL formats                                 |
| #496  | medium   | Redirect import and export                             |
| #374  | low      | Scaffolding commands                                   |

### M58 — Field Registry Depth · round B

_Conditional visibility, computed values, field-level permission and reusable field sets._

| Issue | Priority | Title                         |
| ----- | -------- | ----------------------------- |
| #188  | high     | Conditional field visibility  |
| #174  | medium   | Profile completeness as data  |
| #191  | medium   | Computed / derived fields     |
| #192  | medium   | Field-level permissions       |
| #193  | medium   | Cross-surface field templates |
| #194  | medium   | Deprecation on a field type   |
| #175  | low      | Field groups as tabs          |

### M59 — Reporting Depth · round C

_Drill-through, annotations, anomaly alerts and the reports the later milestones earned._

| Issue | Priority | Title                                        |
| ----- | -------- | -------------------------------------------- |
| #347  | medium   | Notification analytics                       |
| #399  | medium   | Drill-through to the records behind a number |
| #401  | medium   | Cohort retention                             |
| #403  | medium   | Anomaly alerts                               |
| #407  | medium   | Per-report freshness display                 |
| #480  | medium   | Block usage report                           |
| #523  | medium   | Membership reporting                         |
| #402  | low      | Report annotations                           |
| #406  | low      | Report favourites and landing views          |

### M60 — Media Depth & Direct Uploads · round C

_The deferred presigned-upload path, plus focal points, scanning and per-policy storage._

| Issue | Priority | Title                                                         |
| ----- | -------- | ------------------------------------------------------------- |
| #50   | high     | T36.3 — Presigned direct-to-storage uploads bound to a policy |
| #202  | high     | T36.3a — Presigned grants                                     |
| #203  | high     | T36.3b — The confirm step                                     |
| #204  | high     | T36.3c — Orphan sweep                                         |
| #207  | medium   | Focal point per image                                         |
| #208  | medium   | Virus scanning at the confirm step                            |
| #209  | medium   | Per-policy storage backend                                    |
| #211  | medium   | Attachment metadata from the item field-set                   |
| #210  | low      | `fee_unit`-style measured media                               |

### M61 — Translation & AI Economics · round C

_Translation memory, a glossary and the feedback that says whether an assist action is worth its cost._

| Issue | Priority | Title                                          |
| ----- | -------- | ---------------------------------------------- |
| #451  | medium   | Translation memory                             |
| #452  | medium   | Glossary and do-not-translate terms            |
| #453  | medium   | Human review workflow for machine translations |
| #454  | medium   | Bulk translate from a listing                  |
| #455  | medium   | Image alt text from the image itself           |
| #459  | medium   | Locale-aware slug transliteration              |
| #460  | medium   | Provider fallback                              |
| #457  | low      | Suggestion quality feedback                    |

### M62 — White-label & Locale Readiness · round C

_What a second instance needs before it can be sold: a calendar, a gateway, demo data, an onboarding tour._

| Issue | Priority | Title                                                        |
| ----- | -------- | ------------------------------------------------------------ |
| #2    | high     | Real multi-provider payment gateways beyond Stripe/offline   |
| #405  | high     | Jalali calendar support across the product                   |
| #1    | medium   | Digital file-delivery storefront UX                          |
| #8    | medium   | /me/onboarding + configurable multilingual tour content-type |
| #28   | medium   | `dummy` as a demo-data command for white-label instances     |
| #316  | medium   | Invoice PDF rendering                                        |
| #535  | medium   | Stand up the Quarkino Core stage box, deployed by CI         |

### M63 — Membership & Composition Depth · round C

_Member-only pricing, early access, trials, and blocks that know their audience._

| Issue | Priority | Title                                                    |
| ----- | -------- | -------------------------------------------------------- |
| #474  | medium   | Global blocks                                            |
| #475  | medium   | Scheduled block visibility                               |
| #518  | medium   | Trials and promotional offers                            |
| #521  | medium   | Member-only pricing                                      |
| #522  | medium   | Early-access windows as a first-class scheduling concept |
| #526  | low      | Physical membership benefits                             |

### M64 — Security & Session Assurance · round C

_A read-only impersonation, a reviewable support trail, and a challenge when a sign-in looks wrong._

| Issue | Priority | Title                        |
| ----- | -------- | ---------------------------- |
| #170  | medium   | Impersonation read-only mode |
| #171  | medium   | Support session recording    |
| #173  | medium   | Suspicious sign-in challenge |

### M65 — SEO, Redirects & Short Links Depth · round C

_Pattern redirects, canonicals, outbound-link health and the measurable side of a short link._

| Issue | Priority | Title                                       |
| ----- | -------- | ------------------------------------------- |
| #497  | medium   | Regex or pattern redirects                  |
| #499  | medium   | UTM and campaign attribution on short links |
| #503  | medium   | Broken outbound links                       |
| #505  | medium   | Canonical URL management                    |
| #498  | low      | QR codes for short links                    |
| #504  | low      | Sitemap ping on regeneration                |

### M66 — Engagement & Discovery Depth · round C

_Reading depth, related content and a visitor's own saved searches._

| Issue | Priority | Title                                   |
| ----- | -------- | --------------------------------------- |
| #427  | medium   | Reading time and scroll depth           |
| #430  | medium   | Related content from the relation graph |
| #433  | low      | Saved filter searches for visitors      |

### M67 — Inventory & Fulfilment Depth · round C

_Stocktake, cost of goods, and the shipping rules physical attributes should already drive._

| Issue | Priority | Title                              |
| ----- | -------- | ---------------------------------- |
| #247  | medium   | Cost of goods on the movement      |
| #249  | medium   | Stocktake mode                     |
| #251  | medium   | Fragile/oversize shipping rules    |
| #400  | medium   | Margin reporting                   |
| #252  | low      | Serial-based warranty registration |

## The 57 closures

### Already delivered (3)

| Issue | Title                                          | Why                                                                                                                                                                                          |
| ----- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #6    | Claims / returns (RMA)                         | M40 shipped the whole claim lifecycle: `Claim`, `ClaimState`, `ClaimTransition`, `ClaimReason` and `ClaimItem` are in the schema and the operator queue is live.                             |
| #281  | Private operator notes on an order             | M37's `Remark` is internal by construction — T37.3b's scan enforces that a remark never reaches a customer-facing payload. The private/public split this asked for is the model's invariant. |
| #318  | Return-rate reporting by product and by reason | !112 shipped both halves as declared reports: `commerce.returns_by_reason` and `commerce.returns_by_product` in `src/services/reports/definitions/returns.reports.ts`.                       |

### Fixed (1)

| Issue | Title                                                                                         | Why                                                                                                                                                    |
| ----- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| #670  | Six report_schedule messages use the {{param}} dialect the interpolator no longer substitutes | Fixed on `main` in `206c6975` — six templates in `src/i18n/messages/{en,fa}/report.ts` moved to the single-brace dialect the interpolator substitutes. |

### Folded into another issue (6)

| Issue | Title                                                         | Why                                                                                                                                                                                   |
| ----- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #4    | IP geolocation for digital place-of-supply evidence           | Folded into #172, which carries the same GeoIP dependency and the better-defined surface. The tax engine already accepts `ipCountry` as evidence, so nothing in this repo is blocked. |
| #7    | Pre-orders                                                    | Folded into #277, and closed with it — a pre-order is the quotation lifecycle with a different label.                                                                                 |
| #287  | Customer-facing order timeline: folds in IDEA-37.4            | Folded into #229 — one customer-facing timeline, sourced from M37's.                                                                                                                  |
| #315  | Double-entry accounting                                       | Folded into #570, which is the fuller statement of the same idea.                                                                                                                     |
| #428  | Drill-through from a count to its records: folds in IDEA-43.2 | Folded into #399 — one drill-through mechanism, not one per counter.                                                                                                                  |
| #432  | Editorial collections as ordered lists                        | Folded into #553, which is the general form: an ordered, cross-model, hand-curated set.                                                                                               |

### Declined — recorded as reference (14)

| Issue | Title                                                                    | Why                                                                                                                                                                                                                                                        |
| ----- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #3    | Automatic tax-rate feed (Avalara/TaxJar-style provider)                  | Rates stay operator-authored, which is correct and auditable for the shops we serve. An external rate SaaS is a dependency and a per-region bill for upkeep we do not currently pay.                                                                       |
| #5    | Organizational / B2B multi-buyer orders                                  | The owner scoped this out during the M29 panel-set mapping and has not revisited it. The sale-rule panel registry keeps it a drop-in if a B2B need ever appears.                                                                                           |
| #117  | Loyalty points and rewards                                               | The owner scoped M48 (memberships) in and this out during the M33-M48 planning pass. Points are a liability once issued, and membership expresses the same retention intent for this brand.                                                                |
| #118  | Backup, restore and in-panel help                                        | Backup belongs to infrastructure, where Postgres and object-storage native tooling is more trustworthy than an application-level equivalent. In-panel help is documentation delivery, and the content engine can already model it when the panel wants it. |
| #288  | Operator impersonation instead of a desk                                 | Recorded as the road not taken. M39 shipped the desk, so the alternative is now moot — and it would have muddied attribution, which was the reason against it.                                                                                             |
| #348  | Marketing campaign sender                                                | Segmentation, scheduling and A/B are a different product from transactional messaging. Keeping them out is what stops the notification engine from growing a marketing tool inside it.                                                                     |
| #398  | Operator-built reports: explicitly deferred by #92                       | Arbitrary dimensions over a declared model is an XL build that should only follow proof of what people actually ask for. The declared report set is that proof, and it has not been asked for yet.                                                         |
| #404  | A separate analytics store                                               | This fires only when the primary database stops being viable. T43.2g already defines that signal; until it fires there is nothing to build.                                                                                                                |
| #456  | Customer-facing AI: explicitly deferred by #103                          | Back office first. The closed-action discipline that makes the assist actions safe has not been tested against a public surface, and a customer-facing assistant is a different product.                                                                   |
| #473  | Visual drag-and-drop editor: explicitly deferred by #107                 | Panel work, and it lives in the client's delivery repo rather than here. M46 already provides the model and the contract such an editor would drive.                                                                                                       |
| #477  | Responsive width overrides: a width per breakpoint rather than one width | The line between structure and styling is exactly what M46 declined to cross. A width per breakpoint puts styling in the composition model.                                                                                                                |
| #478  | Template marketplace or theme packs: explicitly deferred by #107         | Explicitly deferred by #107 and still out of scope: a marketplace is a distribution product, not a backend capability.                                                                                                                                     |
| #500  | Geographic or ASN blocking: explicitly deferred by #112                  | Needs a geo feed we do not have and would not want as a hard dependency in the request path. #112's abuse controls block on behaviour, which is the more honest signal.                                                                                    |
| #501  | Reputation feed integration                                              | An external reputation feed is a dependency and a false-positive source as much as a control. The behavioural limits already shipped are the better-understood instrument.                                                                                 |

### Valid, but nothing is driving it (33)

| Issue | Title                                                                  | Why                                                                                                                                                                                                       |
| ----- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #23   | Response snapshot/contract tests                                       | The M30 bundles already freeze each endpoint's declared response shape — that is what a bundle asserts. A second snapshot layer would restate it.                                                         |
| #24   | Continuous perf regression tracking                                    | There is no perf baseline to regress against until M30's perf pass produces one. Revisit at M30 close-out, not before.                                                                                    |
| #27   | Mutation testing on the pure engines                                   | A real quality instrument, but it is a large recurring cost against engines whose tests are already the strictest in the codebase. Revisit if a defect ever survives them.                                |
| #176  | Identifier merge                                                       | Painful to retrofit and cheap to design for — but there is no second-account problem to solve today, and an operator-driven merge across every owned row is an L-effort blast radius.                     |
| #189  | Field-type plugin API                                                  | The epic defers it deliberately: the internal registry has to prove its shape before a third party may extend it. Reopen when a white-label instance actually needs a type we will not add.               |
| #190  | Typed-column storage for searchable fields                             | Measure first. T35.1b's declared value shape keeps this possible later, and moving to typed columns before a query is demonstrably slow would be paying a migration for a guess.                          |
| #230  | History-driven "unsaved changes" detection                             | A panel concern before it is a backend one, and M37's history already carries everything an editor-conflict warning would read.                                                                           |
| #232  | Archive rather than purge                                              | Cold storage is an L-effort second home for data whose retention floor is already enforced. Revisit when a size problem and a legal floor genuinely collide.                                              |
| #246  | Stock by location                                                      | Quantity per location is a different axis from organisation scoping and an L-effort model change. There is one warehouse; reopen when there are two.                                                      |
| #248  | Supplier and purchase orders: `stock_in` movements imply a source      | `stock_in` implies a source, but nothing today asks who it was. L-effort, and it would be the beginning of a procurement module.                                                                          |
| #277  | Quotations and pre-orders as a document type                           | A draft order is 80% of the machinery, but a quotation lifecycle is still an L-effort parallel document type nobody has asked for. Folds in #7 (pre-orders).                                              |
| #279  | Sales attribution and commission                                       | T39.1h captures `referrerUserId`; the commission calculation has no payee and no rate to apply. Reopen with a referral programme, not before.                                                             |
| #282  | Split payment across several methods                                   | Deferred by #71 and constrained by `PaymentTransaction.relatedType/relatedId` binding to exactly one thing. An L-effort change to the payment ledger's shape, with no order today that needs two methods. |
| #283  | Paying in a different currency than the order                          | Relevant to an international assisted sale we do not currently make. The transaction ledger can carry a second currency when one is needed.                                                               |
| #286  | Order templates and repeat orders                                      | An order template is a convenience for a client who buys the same configuration regularly. The current shops sell one-of-one pieces.                                                                      |
| #310  | Exchanges as a first-class flow                                        | Deferred by #76 and correctly modelled today as a return plus a new order. An exchange as its own flow is worth it when the manual pairing becomes the common case.                                       |
| #311  | Carrier return labels: #76 defers label generation to the carrier work | #76 defers label generation to carrier integration, which does not exist. The claim records the intent, which is the half that matters.                                                                   |
| #312  | Counterparty signature timestamps                                      | T40.0a's legal review did not require counterparty signature timestamps, which was the condition on this. Kept as a record of the question having been asked.                                             |
| #313  | Proforma invoices                                                      | A second document series with no fiscal weight, for a buyer profile the current shops do not have.                                                                                                        |
| #314  | A restocking fee                                                       | A rule on the reason and a line on the credit note — small, but no reason in the shipped vocabulary currently carries a fee, so there is nothing to charge.                                               |
| #319  | Customer-visible return shipping instructions per reason               | Each reason's rule already carries whether shipping is refunded; the instructions are content, and the content engine can hold them when an operator wants to write them.                                 |
| #345  | Realtime inbox push over a socket                                      | Live delivery is an infrastructure addition (a socket tier) to remove a poll that is currently cheap. Revisit when the poll shows up in a perf pass.                                                      |
| #371  | Import rollback                                                        | T42.2e's ledger plus M37's history make a genuine undo possible in principle; building it is L-effort and every import so far has been correctable by re-import.                                          |
| #378  | Import from a URL                                                      | Fetching a caller-named URL server-side is an SSRF surface, and the browser upload works. Reopen only with a hard requirement and an allow-list.                                                          |
| #476  | Per-block audience conditions                                          | Powerful, and it breaks the shared page-cache payload deliberately — an L-effort caching problem attached to an M-effort feature. Revisit if member-only blocks are actually asked for.                   |
| #479  | Page-level A/B testing                                                 | An L-effort second composition per page plus a traffic split, measurable only once M44's engagement data has a season of history behind it.                                                               |
| #481  | Layout diff in change history                                          | A structural before/after tree is a better reading of a layout change, but M37's field-level history already records that the change happened. Presentation, and a panel concern.                         |
| #502  | Blocking by account and by device, not only by address                 | NAT makes address blocking blunt, and a device signal is more precise and more invasive in the same step. That trade needs a privacy decision before it needs code.                                       |
| #519  | Gift memberships: buy for someone else                                 | The order pipeline handles the purchase; the recipient flow is the work, and no one has asked to buy a membership for somebody else.                                                                      |
| #520  | Tiered plans with upgrade and downgrade proration                      | There is one plan per category today. Proration between tiers is an L-effort money question that only exists once a second tier does.                                                                     |
| #524  | Organisation memberships                                               | M33's organisations make a company-held membership natural and L-effort. Reopen when an organisation wants to pay for its people.                                                                         |
| #525  | Entitlement-aware search ranking                                       | Ranking members' content for members needs T48.2a's batch resolution inside the search path — a hot-path change for a preference nobody has expressed.                                                    |
| #570  | Double-entry accounting: documents, postings, and a chart of accounts  | XL, and it is what a finance team eventually asks for rather than what one has asked for. The invoice document model is the right foundation and stays available. Folds in #315.                          |

## What was left alone, and why

| Issues                                                    | Disposition                                                                                                                        |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **M42** — #86, #87, #88, #351, #360–#365, #369, #662 (12) | Owned by the live import lane. They close on its merge request; nothing in this pass touched them.                                 |
| **M30** — #29, #120, #11, #563–#569, #577–#659 (93)       | Stay exactly as they are, and stay **last**. Writing endpoint contract tests before the endpoints settle means writing them twice. |
| **M31** — #13 (typed API client spike)                    | Unchanged. It belongs to the panel foundation, which is a different repository's problem.                                          |
| **Backlog** — #128 (TypeScript 7)                         | Blocked upstream on typescript-eslint peer support. Nothing to decide until that moves.                                            |

## The acceptance bar, and where it now lives

Round A's 34 issues were rewritten in the project's own shape: current state, target state, numbered
Given/When/Then criteria covering the happy path, the failure paths, the edge cases and the security
posture, then a task-specific Definition of Done. Where the work touches a registry, the criteria
name it. A few examples of what that surfaced while writing them:

- **#553 (collections)** — the precedent's polymorphic `(model_name, model_id)` membership has no
  foreign key, so nothing stops a row pointing at a deleted record. The criteria require typed
  nullable columns with a check constraint instead, and a test that proves the dangling row is
  impossible rather than merely unlikely.
- **#229 (customer order timeline)** — the projection must be an **allow-list** of event kinds. A
  denylist means the next internal event added by some future milestone is customer-visible by
  default. There is a test that registers an unknown event kind and asserts it does not surface.
- **#431 (nested terms)** — the cycle check has to hold at depth three, not just for the
  self-parent case. That is the defect every tree implementation ships with.
- **#22 (test-impact selection)** — CI keeps running the full suite, as a hard boundary rather than
  a phase-two decision. A test a merge request never runs is worse than a slow one.
- **#30 (cheaper database reset)** — four triggers write rows no application code touches
  (`users_enrol_in_root_organization`, the two search-vector triggers, the root-organisation delete
  guard). A reset strategy that tracks "what the ORM wrote" misses all four, so each gets its own
  sabotage.

Rounds B and C keep their existing bodies. They get their criteria when their milestone is broken
down, which is where that work belongs — writing acceptance criteria eighteen months ahead of the
code is how criteria end up describing a system that no longer exists.

## Reopening something

Every closure carries its reason as a comment. If a client asks for B2B ordering, or a second
warehouse appears, or a finance team wants double-entry books, the issue is there with its analysis
intact — reopen it rather than writing it again. That is the point of closing them rather than
deleting them.
