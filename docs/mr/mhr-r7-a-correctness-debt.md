# R7-A — the round-6 correctness debt

**Ten issues, one merge request, one commit each.** Not ten chores: one finding in ten places —
**this project's instruments report success in a way that is indistinguishable from the success you
wanted.** A guard that ran and measured an empty corpus. A gate whose list was short. A permission
that exists and that nothing can grant. A sort that is right most of the time.

So no guard here is offered as proven because it passes. Each was made to fail on something real.

**Read [#707](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/707) first. It is the
largest thing this branch found and it is not one of the ten.** Seven org-scoped models can only
ever be written into the root organisation — nine create sites assign `organizationId:
ROOT_ORGANIZATION_ID` from a constant, none of them commented — so their read guards pass correctly
and vacuously, filtering a column production can only give one value. It is this merge request's
thesis arriving from the other direction: everything else here is an instrument that measures
nothing, and that is an instrument measuring correctly a quantity the application never varies. The
difference is invisible from inside the test. It is filed, not fixed, and it wants a decision.

- Branch `mhr/r7-a-correctness-debt-91a489`
- Base / merge-base: `56a0f9f3`
- Breakdown: `docs/milestones/R7-A-round6-correctness-debt-tasks.md`

---

## Running log

### Setup

Worktree `<worktree>`, own databases `qc_r7a` / `qc_r7a_test`,
own Redis container `qc-r7a-redis` on `:6386`, `TEST_WORKERS=5`. Isolation self-test
(`test/harness/worker-isolation.test.ts`) **4 passed**, log names `qc_r7a_test`.

Rebased onto `c76baacc` before the first commit. `git diff --stat` on the incoming range: **four
files, all `docs/milestones/`**, nothing under `src/`, `prisma/` or `package.json` — so no
`prisma generate`, no `npm ci`, no regeneration owed. (Read from the diff's file list, not from
memory.)

### Commits

| #   | issue | commit     | one line                                                         |
| --- | ----- | ---------- | ---------------------------------------------------------------- |
| —   | —     | `9213d38e` | the approved breakdown, with four corrections to the brief       |
| 1   | #688  | `10c22613` | guard the 53 parent-scoped models neither organisation rule saw  |
| 2   | #692  | `6d22559d` | bound every admin claim query to one organisation                |
| 3   | #704  | `444880b0` | bound the hold desk to one organisation's shelf                  |
| 4   | #691  | `69332ecc` | make the fourteen sealed endpoints reachable                     |
| —   | —     | `4804d6b6` | the lane's position, written down for a pause                    |
| 5   | #693  | `09ee6a81` | ask each of the 69 models whether its rows reach the bundle      |
| —   | —     | `922eb460` | T7A.4's three sabotages and the sixty-nine-row audit             |
| 6   | #697  | `4c09fb25` | decide the password window by a total order, not by the plan     |
| —   | —     | `e8487edf` | T7A.5's sabotages, including the one that did not fail           |
| 7   | #694  | `ed4155bc` | compose two `where` fragments under AND, never by spread         |
| 7b  | #694  | `e346e432` | the ninth site, and the alias hop that was missing from the rule |
| —   | —     | `e3352980` | T7A.6's sabotages and the thirty-five-row audit                  |
| 8   | #700  | `dc536af3` | refuse a state whose meaning nothing brings about                |
| —   | —     | `4e3ce64e` | T7A.7's sabotages, and the correction the seed forced            |
| 9   | #698  | `c91d6573` | define the gate once, and fail when the copies drift             |
| 10  | #699  | `5c0449e6` | audit whether a merge request's `Closes` list actually ran       |
| —   | —     | `d649a2f0` | the last two issues, and a prediction made before its outcome    |

Each row's hash is written by the NEXT commit, because a commit cannot carry its own. The hashes
were read from `git log` after the last history rewrite, not carried forward — a rebase rewrites
every hash from its point onward, and a table that survived one unchanged would be a column of wrong
references that each look right. They moved twice: once for the rebase onto `56a0f9f3`, and once for
the reword described below.

### Guards verified by breaking them

**T7A.1 · `organization-scope-parent-reads.test.ts`** — full record in
`docs/mr/evidence/T7A.1-sabotage.md`. Committed first (`6716338b`), restored with `git checkout --`,
each restore verified by `sha256sum -c`, and the break read before anything was put back.

- **Sabotage 1** — removed `attemptOrgWhere` from `listAttemptsNeedingDecision`, a read that is
  correct today. Predicted one failure by name; got exactly that, 3 runs of 3, through the assertion
  under test.
- **Sabotage 2** — prediction WRONG, recorded rather than tidied: flipping the corpus filter
  substitutes a different corpus rather than emptying one, so 8 failed instead of the predicted 5-ish
  and for the wrong reason. A vague plan would have logged this as a pass.
- **Sabotage 2b** — corpus forced empty. **The offender rule PASSED** while five corpus assertions
  failed: the green that means "not measured", reproduced on demand.
- The two failing sets are **disjoint**, which is what proves the halves cover separately.

**T7A.2 · `claim-organization-scope.test.ts`** — full record in
`docs/mr/evidence/T7A.2-sabotage.md`. Four breaks, one per surface, each predicted by
name before it ran and each restored with `git checkout --` against a `sha256sum` taken
first.

- **A** — the queue stops narrowing. 3 failures, exactly the predicted three.
- **B** — the read-one goes back to `findUnique`. 3 failures: _rows returned_.
- **C** — the read-one **refuses correctly, as a 403**. Nothing leaks and the same three
  tests still fail, on the STATUS. B and C together are what make the file able to
  distinguish _refused_ from _refused without confirming the row exists_ — a 403 here is
  an enumeration oracle over other shops' returns.
- **D** — the transition stops narrowing. 2 failures, and only 2.
- **#688's guard named the exact function in all four**, which is the previous commit
  earning its keep on the next one rather than on itself.

### The ordering, and what it bought

The brief put #692 before #691 because opening a gate over an unnarrowed read creates the
leak. That is what happened, in the visible order:

| `organization-scope-parent-reads.test.ts` on `Claim` | before T7A.2            | after            |
| ---------------------------------------------------- | ----------------------- | ---------------- |
| `claim.service.ts → listClaimQueue`                  | offender, exempt `#692` | narrowed, form 3 |
| `claim.service.ts → requireClaim`                    | offender, exempt `#692` | narrowed, form 3 |
| `claim-transition.service.ts → transitionClaim`      | offender, exempt `#692` | narrowed, form 3 |

The three exemptions are **deleted**, not updated — the guard's redundancy ratchet fails
the suite on a key that covers nothing unnarrowed, so an exemption cannot outlive its fix.
Turning a guard green by fixing the code it named is stronger evidence than any sabotage,
and it cost nothing extra.

**T7A.2b · `reservation-organization-scope.test.ts`** — full record in
`docs/mr/evidence/T7A.2b-sabotage.md`. Over the wire this time, because unlike #692 the
routes are reachable: one operator, a member of both organisations, holding the same role
in each, so every difference in the answers is the acting organisation and nothing else.

- **E · F · G** — the three surfaces, one at a time. 3, 3 and 2 failures, exactly as
  predicted, and #688's guard named the function each time.
- **H — the plausible WRONG fix, and the only break the guard could not see.** Narrowing
  through the DECLARED parent (`cart`) instead of the piece. A careful reader would write
  it; `scoped-tables.ts` says `cart`; the guard accepts it as form 3 and **stayed green,
  12 of 12**. `cartId` is null on a draft-held hold and nulled on an orphaned one, so the
  desk shows nothing and every refusal is still a refusal — a leak fixed by hiding rows
  from their owner.
- **H found a hole in the test, not just in the code.** The convert case PASSED under H,
  because it asserted only that a stranger was refused — and "refused" and "found nothing"
  are the same 404. The other four had a positive control and it did not. The control was
  added (Beta converts its own hold, and the row moves); H re-run gives **5 failed, guard
  still green**. The sabotage did not confirm the test; it found where the test was weaker
  than it looked.

A structural guard asks whether a bound exists. Only a two-organisation test with controls
on both sides asks whether it is the right one. Neither replaces the other, and #704 needed
both to be correct.

### The guard found #704 and could not see all of #704

The sharpest thing in this branch, and it is not a fix.

`organization-scope-parent-reads` named two of the hold desk's four functions. The third,
`order-desk.service.ts → convertHoldToDraft`, **passed** — and it is the one that writes
across the boundary. Its `where: { id: orderId }` put a foreign key in **value** position,
and the form-2 predicate matched the token anywhere in a `where` region rather than in key
position. So the issue was filed naming three routes and two functions, and the fourth was
invisible for the same reason the whole class had been.

Tightening the predicate to key position (`[{,]\s*token\s*[:,}]`) named four reads:

| newly named                                      | disposition                                                                                                                                             |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `order-desk.service.ts → convertHoldToDraft`     | **fixed here** — it is #704's `convert` route                                                                                                           |
| `refund-claim.ts → claimOrderRefund`             | deliberate: `refundIdempotencyKey` embeds the order id, and the read runs inside that order's `FOR UPDATE`                                              |
| `quota.service.ts → consumeQuota`, `creditQuota` | **[#705](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/705)** — the key is caller-minted and carries nothing about the subscription |

**This is the third correction to this predicate and the third found by disbelieving a
pass.** None of the three was reachable by sabotage: breaking correct code cannot make a
predicate that wrongly passes fail. The only thing that finds them is asking why a
particular block was green — which is the same question this whole merge request is about,
turned on the instrument built to ask it.

**T7A.3 · `permission-reachability` + `permission-gate-reachability`** — full record in
`docs/mr/evidence/T7A.3-sabotage.md`.

- **I** — un-grant `membership_plans`, which is #691's own defect restored on one resource.
  5 failures, naming the permission, the route file and line for each sealed endpoint, and
  `catalog.ts:217` for each declared one. The gate test failed by being unable to CONSTRUCT
  an actor who could pass — a test that cannot build its own subject says so rather than
  reporting a 403 as a pass.
- **J** — a migration that is present, valid and grants nobody anything. **Exactly 1
  failure**, and that isolation is the finding: every other test on this branch passes on a
  database that never runs the migration, which is every database already deployed.
- **K — break the INSTRUMENT, not the code. It passed, and that was the point.** Narrowing
  the route scan to the single-line form drops the 18 call sites that wrap, of 214 in all, and
  the corpus
  rule stayed green: it asked whether every file _mentioning_ `requirePermission` yielded at
  least one permission, and `organizations.routes.ts`'s four unwrapped calls kept it from
  looking silent while **seven of its eleven gates went unmeasured**. Rewritten to count per
  CALL; K re-run names all seven files with their call/read counts.

**The technique, because this is the fourth time on this branch.** Three misses in #688's
predicate were found by disbelieving a pass, and none was reachable by sabotage — breaking
correct code cannot make a predicate that wrongly passes fail. K is the general form of the
answer: **sabotage the guard's own predicate, not only the code it guards, and ask whether
the corpus rule notices.** Breaking code tests the verdict; breaking the predicate tests the
_reach_, and reach is the half that fails silently.

### #691 — the gate that was shut against everybody

Twenty-two permissions across three resources (`claims`, `membership_plans`, `subscriptions`)
were declared in the catalogue and expanded to by **no capability**. Fourteen admin endpoints
answered **403 to every actor including a super-admin**, from the day each shipped — and every
test around them passed, because "an unauthorised actor is refused" is what an admin route gets
asserted about and a gate shut against the world satisfies it perfectly.

The counts are derived, not quoted from the issue: **22** unreachable permissions before, **0**
after; **14** gated endpoints, which is what the issue said and what an independent count of the
two route files gives.

| what                   | where                                                                                                                                                                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `claims:manage`        | new. Everything on `claims` **except `config`**, plus read-only `orders` — the `order_desk:manage` precedent: the desk must see what it is deciding about and must not rewrite it                                                          |
| `claims.config`        | to `settings:manage`. The reason vocabulary and the return process are shop configuration, which is what the catalogue's own comment beside `claims` already said                                                                          |
| `membership_plans`     | to `settings:manage`, beside `currencies` and `tax` — the price list is what the shop sells                                                                                                                                                |
| `subscriptions:manage` | new, and **unrouted today**. Registered rather than left out: a resource reachable by nothing is the state #691 is, and the alternative is that the first route ships behind a dead gate                                                   |
| the migration          | JOIN-guarded, `super_admin` + `developer`, on the `order_reopen` / `order_refund_resolve` precedent. **Not `fulfillment`** — dispatching a parcel and deciding to refund one are different jobs, which is why `claims` is its own resource |

**Correction 6 — the plan said "without changing the alias layer", and that was not available.**
`claims.config` is an **action** on the `claims` resource, not a sub-resource like `orders.reopen`,
so `settings:manage` had no key to name it by. The choice was a narrower alias field or
restructuring the catalogue so the return process becomes a sub-resource. I added
`configResources`, which mirrors the `readOnlyResources` that already exists for exactly the
other half of this split — reversible, one field, and the alias invariant test was taught about it
in the same commit so a fourth declaration site cannot be added without being wired in.

**Found by opening the gate: `GET /admin/claims` could not be paginated.** Its handler resolves a
page and its response schema _requires_ `page` and `pageSize` back, and its querystring accepted
neither — `?pageSize=50` was a 400 `Unknown field`. `queryProperties` carries the sort and the date
ranges and never the page; every other paginated schema adds the two itself, `planListQuerySchema`
two files away included. Nobody had noticed because the route had been 403 to everybody since M40,
so no test ever asked it for a second page. Fixed here rather than filed: shipping a
newly-reachable endpoint that 400s on its own documented pagination is shipping a known break.

**`spec:diff` against `db3ed791` — 3 breaking, quoted in full:**

```
BREAKING (3):
  POST /admin/auth/login — 200 response `admin.capabilities[]` may now be `claims:manage`, `subscriptions:manage`
  GET /admin/auth/me    — 200 response `admin.capabilities[]` may now be `claims:manage`, `subscriptions:manage`
  PATCH /admin/auth/me  — 200 response `admin.capabilities[]` may now be `claims:manage`, `subscriptions:manage`
```

Three endpoints this lane never touches. **The grant decides how bad, and here the grant is real:**
every holder of `super_admin` or `developer` sees two new values from the first request after
deploy. Disclosed rather than softened — the merge request carries `breaking-change`.

### #693 — thirty section names standing in for sixty-nine models

`export-bundle.test.ts` asserted that every section named in `SECTION_OF` exists in a built
bundle. The map holds **69 models and 30 sections**, so the assertion iterated thirty
deduplicated strings and thirty-nine models rode along on a sibling's section being present.
`orders` alone answers for twelve. A bundle rendering `Order` and silently dropping `Claim`,
`Shipment`, `SlotBooking` and `LegalDocument` passed it every time, for as long as `Order`
kept working — and **Sabotage L is exactly that**: two of the twelve deleted, one failing
assertion naming both, and all sixteen of the old file's tests still green.

A section is a container. What a person is owed is the rows, and the only honest way to ask
whether a row arrives is to write one and go looking for it. `export-bundle-furnishing.ts`
holds one factory per model — **all 69, `OWED` empty** — each writing a row that carries a
witness unique to that run and to that model, and saying in prose how the witness is
recognised. The rule is that the witness appears in **that model's own section**.

**Fifty-one of the sixty-nine passed on the first honest run, and the eighteen that did not
were all my fault rather than the bundle's.** Every one of those witnesses had named a value
this export withholds deliberately — a cart's token, a refund's provider references, a push
endpoint, a visit's dedupe key, an idempotency key, the stored name of an uploaded document.
The corrections are written into the registry beside each witness, which turns the file into a
readable statement of what the bundle refuses to emit and why. `AuditLog` is the sharpest of
them: the customer security feed is **allow-listed to ten actions**, so a factory writing an
arbitrary one would have reported a deliberate policy as a missing row.

So the answer to AC 7 is that **all sixty-nine render**, and nothing proved that before. The
audit table is in `docs/mr/evidence/T7A.4-sabotage.md`, one row per model, the "renders"
column being the state of the assertion rather than a reading of the builder.

Two models carry nothing exportable of their own and say so. `ShipmentItem` is rendered as a
bare quantity, and its first witness was the ORDER LINE's title — which the same section
renders anyway, so it would have passed with shipment items dropped entirely. The
same-section collision rule caught that **before** the verdict ran; it ships 136 of the line's
137 now, and a partial shipment is a real thing besides.

**Sabotage N is §4i's rule in its sharpest form yet.** Not a missing row: a **misfiled** one.
`EntryVisit`'s rows were rendered into `savedArticles` with `contentRead` left as an empty
array, so the section still exists and every row is still in the document. The guard names it.
Then the predicate was loosened by one word — `bundle.sections[section]` became
`bundle.sections` — and **the same broken bundle went green**, because `UserRelation` is
witnessed by the same entry id in its own section and a document-wide search finds it there.
A row delivered to the wrong section is a defect, and the loosened predicate calls it success.

### #697 — a green that a stronger fixture turned red

Two queries took the newest `reuseWindow` password hashes ordered by `createdAt` alone: one
decides whether a new password repeats a recent one, one decides which rows the prune keeps.
A change writes a row and prunes in the same instant, so tied timestamps are the ordinary
case. **The halves are not equally serious.** The prune evicts a row it meant to keep —
recoverable, and afterwards visible as a history one short. The check writes nothing and
deletes nothing, so a wrong answer lets a password back inside the window and leaves **no
artefact at all**: nothing in the database distinguishes a check that answered correctly from
one that did not. That is why AC 2 asserts on a refusal through `PATCH /admin/auth/me` rather
than on a row count.

**The behavioural cases passed on the broken code until the fixture changed, and that is the
most useful thing in this task.** Written the ordinary way — rows inserted in order, ids
ascending with them — Sabotage O left them green: with ids ascending in insert order the
backward index scan and the id tiebreak AGREE, so the broken query and the correct one return
the same rows. The fixture now assigns ids that ascend **against** the insert order, which is
what two racing writers produce (the id is minted in the process, the insert order is the
database's) and the only arrangement in which the two sorts disagree at all. The honest
statement of what the suite is worth: **the behavioural cases are evidence, the static rule is
proof.** A tie leaves Postgres free to return the wrong order; it does not compel it to.

Beside that, `password-policy.test.ts` already tested this feature in fourteen cases and **not
one of them moves under either revert** — it builds its history through `acceptPassword`,
which hashes with argon2 between rows, so every row lands on its own millisecond and the order
is total by accident.

The sweep derives its corpus rather than taking the issue's four-row table: **18 files pairing
`deleteMany` with `take:`, and 15 bounded selections inside them**, each classified with a
reason, an unclassified one failing closed. Two things fell out of classifying all fifteen:

- **A fifth site.** `evictIfOverCap` selects VICTIMS by `dismissedAt`, `hitCount` and
  `lastSeenAt` — all three tie readily, since one scan files a hundred paths with one
  `hitCount` and no dismissal — so which of two equally-ranked 404 paths was destroyed was the
  plan's choice. Fixed here.
- **`list-query.ts` had already solved this class**, appending `def.tiebreaker ?? "id"` to
  every order it builds. Six of the fifteen sites need no rule because of it, and the four
  broken ones are exactly the queries that never went through a contract. The guard asserts
  that line still exists rather than trusting it.

### #694 — a merge wearing a conjunction's name

`{ ...(p.filter ?? {}), ...toUsersWhere(p) }` is not an AND. A key written on both sides
survives once, and which side wins depends on the order of two lines in a repository that
knows nothing about the feature on the other side. #560 settled this inside `list-query.ts`;
this is the other half, at the call sites.

**The rule is derived twice over.** The corpus is every place a fragment a list contract can
produce is spread into a predicate. The verdict comes from what a contract can actually EMIT
— read out of `list-query.ts` and the contracts on every run: the tiebreaker, `AND` for an
ownership clause, and every declared `dateRanges` column. And `...whereForOrg(scope, id)` is
resolved rather than treated as opaque, because a rule that flagged every organisation-scoped
repository in the codebase is a rule nobody reads.

Eight sites were red; all eight are composed under `AND` here, so the exemption map ships
**empty**. Three were LIVE rather than latent, and all three are operator surfaces where a
filter vanished without a word: `ip-block.service.ts` and `reservation-admin.service.ts` (both
contracts declare `expiresAt`, both services write it), and `short-link.service.ts`, where
`key` is the contract's tiebreaker AND the column a search matches on.

**The ninth site is the interesting one, and the credit belongs to the question.** The
breakdown did not assert the derived corpus would name `listClaimQueue` — the clobber T7A.2
found by hand. It asked, and demanded the answer in writing. **The answer was no.** The scan
knew a `where` destructured from a contract and a `Prisma.<Model>WhereInput` parameter;
`listClaimQueue` reads `const contractWhere = filter.where ?? {}` and spreads the ALIAS. One
hop, and the rule walked past the site it was written for — established with a probe rather
than by reading the regex and believing it. The scan follows that hop now and names the site
immediately, and the site is a conjunction rather than a spread with an `AND:` on top.

**Two instruments, two questions, and neither subsumes the other** — stated because Sabotage R
made it visible: restoring the spread at #694's own site reddens both behavioural cases and
leaves the static guard GREEN. The guard asks whether a key a CONTRACT emits could collide;
`toUsersWhere` writes `deletedAt`, `role`, `status`, `OR`, and no contract emits any of them,
so the site is disjoint today. The cases fail because they hand the repository a filter that
names `deletedAt` on purpose — which a caller may do, since `filter` is typed
`Prisma.UserWhereInput` and not "whatever a contract produced". The static rule is an
under-approximation, deliberately, and the merge request says so rather than implying
coverage it does not have.

The audit — one row per call site, all 35, every row with a disposition — is in
`docs/mr/evidence/T7A.6-sabotage.md`, generated by the guard's own scan.

### #700 — a flag is a claim, and the issue's own wording refuses the shop's workflow

`paid: true` and `category: "REFUNDED"` are not descriptions of a state. They are claims the
rest of the application acts on: an invoice is issued off the first, a refund reads the
second, a customer is told both. A workflow could declare either with no transition that does
the thing, and every read afterwards is confidently wrong with nothing anywhere to say so.

**Correction 7, and the DoD's first line is what found it.** #700 asks for _"a state declaring
`paid: true` with no inbound transition carrying `effect.mark_paid`"_. Taken literally that
**refuses the workflow this shop ships with**: five states carry `paid: true` — paid, handed
to courier, shipped, out for delivery, delivered — and only the first is entered by the
transition that settles the money. The rest inherit it, correctly, because an order does not
stop being paid when it is packed. Sabotage W restores the literal reading and reports **four
unbacked claims in the seed**.

So the rule is on the BOUNDARY: an edge that takes an order from not-paid to paid must be the
edge that marks it paid; inside the region there is nothing to prove. That was not a judgement
call made comfortable — it is the only reading that satisfies _"the seeded default passes the
refusal unchanged, asserted, not assumed"_, and asserting it against the seed is what made the
difference visible before the rule shipped rather than after. The boundary form also catches
what the literal form cannot see at all: a paid state orders are created **directly into** has
no inbound edge to inspect, and an order created there was never marked paid by anything.

The check runs inside `assertGraphCoherent`, so all four write paths inherit it and the graph
is judged **as it would be after the write** — removing the last backing effect is refused on
the same footing as adding a lying state, which is the likelier accident by far. 422 rather
than the 409 beside it: the graph problems are about a shape two writes could race into, this
is about a description that is false as written.

**AC2, the other half.** `invalidEffectKeys` returned one list mixing keys that name nothing
with keys whose handler is real but of the wrong kind. Those are different mistakes with
different fixes — a typo, versus a line in the wrong list — and an owner told "unknown effect"
about `pre.refund_payment` has been sent to look for the wrong problem. Four kinds means
twelve wrong-list pairs; all twelve are covered by generated cases, each asserting the message
does **not** say `unknown_effect`, with a thirteenth asserting an actually-unknown key still
does. Otherwise the split could be satisfied by renaming one message.

### A change to the playbook every future lane reads

`.claude/commands/do-milestone.md` gains nine lines, and it is called out here rather than
left in a file list because it is not a fix to `src/`. The paragraph on organisation scoping
told the next lane that `organization-scope-reads.test.ts` protects parent-scoped models. It
does not — that rule derives its corpus from `scopingColumns()`, which yields only models with
their own column. **A missing guard is a gap; a guard a document says covers you is a gap plus
a reason not to look**, and two live cross-organisation leaks (#692, #704) were sitting behind
that sentence. It now names `organization-scope-parent-reads.test.ts` and carries the
correction with its date and issue number, so a reader who remembers the old claim can see it
was withdrawn rather than quietly edited.

### Findings filed, not fixed

| issue                                                                         | what                                                                                                                                                                                                                   | severity     |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| [#703](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/703) | `PaymentTransaction: scoped("Order")` names a parent it has no relation to — polymorphic, no `order` relation, no `orderId`. The only one of 53 with an underivable link and the only one with no explanatory comment. | medium       |
| [#704](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/704) | `GET /admin/reservations` + extend/release/convert read and mutate **every** organisation's holds, projecting customer email across the boundary. No dead gate in front of it — `order_desk:manage` is held today.     | **critical** |

| [#705](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/705) | A quota idempotency check returns another organisation's balance. The key is caller-minted and globally unique, so presenting one another organisation has used answers with **their** allowance and remaining quota. **No call site under `src/`** — reachability stated separately, which is why it is `priority::low` and not beside #704. | low |
| [#706](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/706) | An organisation created through `POST /admin/organizations` gets **no default stock location**, so `reserveProduct → recordMovement → defaultLocationFor` throws and it cannot reserve or sell. Only the migration and a seed re-run ever write one. Found by this branch's own fixture failing before a single assertion. | high |
| [#707](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/707) | **Seven org-scoped models can only be written into the root organisation.** Nine create sites assign `organizationId: ROOT_ORGANIZATION_ID` from a constant, with no comment on any of them — `Order`, `Cart`, `Asset`, `Case`, `UgcPost`, `Form`, `FormSubmission`. Their READ guards pass, correctly and vacuously: they filter a column production can only give one value. The read fixtures set it directly, which no application path can. | high |

#703, #704 and #705 are referenced from the guard's exemption maps as ratchets, so none of those
entries can outlive its fix. #706 and #707 are not reads and have no exemption to hang on; #706 is
named in the fixture that had to work around it.

**#707 is the largest thing this branch found and it is not in the nine.** It is also the branch's
own thesis arriving from the other direction: every other issue here is an instrument that measures
nothing, and this is an instrument measuring correctly a quantity the application never varies. The
difference is invisible from inside the test.
Per the coordinator (owner's ruling, 2026-09-04) **#704 is now in scope**: its own commit, immediately
after T7A.2, ten `Closes` refs in total.

### Registries and pinned counts touched

- **No pinned count moved.** T7A.1 adds none: every number in the new rule is derived, and its corpus
  assertions pin what was **visited** (named models, named files) rather than how many problems were
  found — the trap on the other side of the corpus rule.
- **A structural rule was added**, which constrains every branch in flight: a read of a parent-scoped
  model must now narrow. Announced to the coordinator when it landed (lane contract §1).

### Decisions taken or corrected

- **D7A.2-bis** — the "land unassigned" half of D7A.2 withdrawn by its author; both new capabilities
  are granted for real. Recorded as a correction, per the coordinator's instruction, because
  _"register it unassigned" reads as the cautious option and was the one that would have shipped the
  bug again._
- **Correction 4** — a capability is a **stored row**, so two of #691's three grants need a
  JOIN-guarded migration after all. Reported back to the coordinator rather than absorbed.
- **Correction 5 — #692 was not leaking, and saying so is the point.** #688's guard
  described `GET /admin/claims` as _"reading every organisation's claims the whole time"_.
  The query was; the endpoint was not. Every route in `admin/claims.routes.ts` is gated on
  `claims.list` / `claims.process`, `claims` appears in **no** capability alias, and
  `resolveGrants` drops any row whose capability is not in the known vocabulary — so the
  routes answer 403 to everyone, a super-admin included. Verified, not assumed: the
  ungrantable half is #691, filed separately and by someone else. **Two defects were
  holding each other shut, and the one about to be opened on purpose was the gate.** The
  guard's comment is corrected in this commit; overstating a finding costs the next reader
  the ability to believe the ones that are not overstated.
- **A latent clobber, fixed in passing.** `listClaimQueue` assigned `AND:` on top of a
  spread of the contract's `where`, so a contract that sets `where.AND` (an ownership
  filter) would have lost it for exactly the caller who also asked for the age filter.
  Claim's contract declares no ownership today, so it was unreachable; it stops being
  unreachable the day somebody adds one, without editing this file. Both are now carried
  into one array.

## #698 · the gate was defined in eleven places, and the issue said two

The documented gate said six commands; CI ran eight. `gen:collection:check`, `gen:index:check` and
`spec:diff` had reached `.gitlab-ci.yml` and no document anybody read, so every lane's local gate
reported the same green as one that had run them. The first thing it cost was a merge-time failure
on a lane that had done nothing wrong.

`scripts/gate/definition.ts` lists the ten once, each carrying **where** it runs and **why** it runs
there — and keeping that is the decision worth defending. A definition that ran everything
everywhere would read as the simplification and be slower in CI and wrong locally: `format:check`
is local only, `npm test` is sharded in CI and whole locally, `spec:diff` needs a merge base to mean
anything, and the static and generator steps answer questions about the whole tree so they run on
the first shard only. The generator chain's order is recorded rather than implied, because a
downstream generator reads what an upstream one wrote and **succeeds on stale input**.

`npm run gate` ends with `The gate failed at: <ids>`. A gate whose failure has to be excavated from
a log is one people learn to run less often.

### The count in the issue was itself an unchecked claim

The issue said the gate lived in two places. Grepping for them found **eleven**, and not one was
complete:

| where                                        | said                                                                       |
| -------------------------------------------- | -------------------------------------------------------------------------- |
| `.gitlab-ci.yml` header                      | 5                                                                          |
| `README.md` "The gate"                       | opened _"Six commands. Run all six"_, then listed **eight**                |
| `docs/milestones/lane-contract.md` §6        | 7 under a heading that said ten, plus a second block of 6 one screen below |
| `.claude/commands/do-milestone.md`           | 7                                                                          |
| `parallel-milestones` skill                  | 6                                                                          |
| `parallel-sessions` skill                    | 5                                                                          |
| `merge-request` skill                        | 5                                                                          |
| `issue-tracking` skill                       | 5                                                                          |
| `personas` skill                             | 4                                                                          |
| `code-standards` skill                       | claimed CI runs `format:check`, which it does not                          |
| `project-mcp` `01-overview` / `04-decisions` | 5 each                                                                     |

Every one short, and short in the same direction. **The harm is not the duplication — it is that a
short list reads as authoritative and says "you may push."** All of them now point at
`npm run gate`.

That the issue's own "two" was wrong is the finding under the finding, and it is the lane's theme
turned on the lane: a number nobody had re-derived, standing in for a query nobody had run.

### The guard, in three directions

`test/unit/gate-definition.test.ts` fails when a command is added to `.gitlab-ci.yml` and not to the
definition (how the two strays got in), when a command leaves the definition while its npm script is
still there (how a step gets quietly dropped), and when any document in the instruction set starts
listing the commands again.

Scope for the third is deliberately the **instruction set** — what a lane reads to learn what to
run. `docs/milestones/M*` and `docs/mr/` are records of what a past gate was and are excluded, or
the rule would be one nobody could satisfy.

**Sabotages, and the one that failed.** Full record in `docs/mr/evidence/T7A.8-sabotage.md`.
`npm run audit:bounds` added to CI failed naming `audit:bounds`; `gen:index:check` deleted from the
definition failed naming that. Then a twelfth copy planted in the merge-request template **passed** —
the scan parsed ` ``` ` fences and the template lives inside one, so the nested opener closed the
outer block before the commands and the scanner read an empty region. It was green because it had
stopped reading, which is this merge request's subject appearing inside the guard written against
it. Rewritten as a sliding window over raw lines; the planted copy is now part of the test, in its
nested-fence position.

A second correction came out of a sabotage rather than a review: the corpus check carried
`expect(gateRelevantScripts().length).toBe(GATE.length)`, a cruder second statement of the drift
verdict. It fails in the right direction and is still wrong — a red there would be ambiguous between
_the scanner broke_ and _somebody dropped a step_, and the first reading makes every other assertion
in the file worthless. Visible only while the file was failing.

---

## #699 · a post-merge check, and what it found about the defect it was built for

GitLab executes a prefix of a `Closes` list and abandons the tail. The check we had cannot see it,
and **its cleanest run is the proof**: it passed on `!121` minutes before that merge closed four of
eight. It asks a parse-time question; the loss is at execution.

So `scripts/gitlab/closes-audit.mjs` separates them. `check` is kept, not replaced. `snapshot`
freezes the parsed set before the merge because afterwards it cannot be recovered; `verify` reads it
back and distinguishes **never parsed** (our reference, our fix) from **parsed and not executed**
(nothing about the text will fix it).

### The instrument, which two obvious candidates get wrong

`verify` reads the issue's **state event**, not its state. `GET issues/:iid/closed_by` returns
`[121]` for both an issue `!121` closed and one it dropped that a person closed three minutes later
— it reports the _declaration_, which is the thing under suspicion. The issue's own `closed_by`
user is the same person in both cases. Only `source_merge_request_id` / `source_commit` on the state
event say what actually ran.

### Verified against every merge of the round, from the tracker's current state

| MR     | declared | executed | left open              |
| ------ | -------- | -------- | ---------------------- |
| `!118` | 6        | 4        | #226, #227             |
| `!119` | 9        | 6        | #496, #370, #673       |
| `!120` | 4        | 4        | —                      |
| `!121` | 8        | 4        | #426, #666, #250, #687 |
| `!122` | 3        | 3        | —                      |
| `!123` | 5        | 4        | #9                     |

### Two things the first draft had wrong, both found by running it

**There are two execution vectors, not one.** GitLab also closes from any commit message pushed to
the default branch. Counting only the merge-request path reported `!120` as 2 of 4 when it had
executed all four, and `!119` as 2 of 9 when six had run.

**Counted apart, the number that is actually bounded appears.** The _description's_ reach has never
exceeded **four** on this instance — 4, 2, 2, 4, 3, 4 across the six. `!119` looked like six only
because four of its issues carried their own per-commit `Closes`. The runbook's "the prefix length
varies: 4, 4, 6" was two vectors summed.

That is why one commit per issue, each carrying its own reference, is now a merge-request obligation
rather than a style preference: it is the only vector observed executing a list longer than four.

**So the numbers already written down need re-reading rather than repeating.** "`!118` 4 of 6,
`!121` 4 of 8, `!119` 6 of 9" stand as counts of issues left open — those are right. But they were
taken with an instrument that could not see the commit vector, so the _attribution_ underneath them
is wrong, and anyone who reads them later as measurements of the description's reach will conclude
it varies between four and six. It does not: it has never exceeded four, and `!119`'s extra two came
from somewhere else. A correct count carrying a wrong attribution is the version of this lane's
theme that survives being written down, because the number checks out.

### The prediction for THIS merge request, recorded before it merges

Ten refs is past every observation of either vector. All ten also have their own commit, so:

- **Prediction: all ten close.** At most four attributed to the description
  (`source_merge_request_id`); the remaining six to their commits (`source_commit`).
- **The falsifier:** if only four close, the cap is on the push event rather than on the text — which
  would be new, and would mean per-commit `Closes` is _not_ the mitigation just written into the
  merge-request skill.

A post-merge audit is expected either way, and the result belongs on #699 with the measured number.
Predicting it here is the point: a prediction written after the outcome is not one.

### The eleventh reference, which nobody declared and GitLab had already parsed

This merge request was opened, its gate note posted, and then `closes-audit.mjs check 124` was run
against it — the tool it ships, on itself. It reported **eleven** declared references.

The eleventh was **#706**, which this branch files and deliberately does **not** fix. It came from
one commit's closing paragraph:

> Also filed, not fixed: **[hash]706**. An organisation created through
> `POST /admin/organizations` gets no default stock location…

_(The reference in that quotation is written as `[hash]` in words, and it has to be. This document
**is** the description GitLab parses. The first draft of this section quoted the wording plainly and
thereby declared the issue twice — in the paragraph explaining the trap. The second attempt used the
HTML entity `&` + `#35;`, which is worse: GitLab reads the raw text, so it would have declared issue
35 instead. Three tries to write a sentence about a reference without making one.)_

**GitLab's closing grammar has no negation.** It matches a keyword, an optional colon, whitespace
and a reference — so it read the keyword and the reference straight through, and "not" is not a
token it knows. "does not close",
"won't fix" and "left unfixed:" all close the issue that follows them.

The coordinator, running `snapshot` against `35ee49c7` from another machine before the reword, has
it as a measurement rather than a prediction:

```
!124 @ 35ee49c7 — 11 declared, 11 parsed
```

**Already parsed, all eleven.** And the provenance field settles the mechanism without argument:
every genuine reference carries `["description", "commit …"]`, and #706 carries `["commit 6955dbf3"]`
alone — the one reference present in a commit and absent from the description.

So an issue that is filed-and-open would have been closed by the merge request about instruments
that report success wrongly. It is the branch's own thesis, executed on the branch.

**Why the audit's second half is what caught it.** The rule reads _"diff against a declared list, and
audit every reference in the body for a closing keyword — one catches the drop, the other the
addition, and a count passes both."_ The addition is this. And the count is the trap: ten were
expected and eleven found, but had the tail-drop also taken one of the ten, the total would have been
**ten** and read as perfect. A total is not a check.

The reword is in `444880b0`, and the first attempt at it **failed the same way** — quoting the bad
wording reproduced it verbatim, so the scanner still found #706 twice. The paragraph now names the
issue in words, with the quotation spelled out rather than written as a reference.

**One more defect, found by the same run.** `check` reported `parsed by GitLab: none` seconds after
`glab mr create`, because `closes_issues` is empty until GitLab computes it — the same JSON as
"parsed nothing". Read literally it said this merge request would close nothing. It now polls, and
on timeout says which of the two readings it cannot distinguish instead of picking one. That it
failed towards alarm rather than silence is luck, not design.

### Acceptance criteria not met, or met differently

Three, and each is here rather than in a footnote because a criterion quietly reinterpreted is the
same defect as a guard quietly passing.

- **#700's literal wording is not what shipped.** It asks for _"a state declaring a meaning that
  nothing in the graph brings about"_ to be refused. Taken literally, that refuses the shop's own
  seeded workflow — Sabotage W finds four unbacked claims in it — so the rule shipped is the
  **boundary** form: a transition that crosses into the meaning without carrying the key. Correction
  7 above has the derivation. The weaker rule is a deliberate choice and the stronger one is
  available if the seed is fixed first.
- **Two M30 bundle ids remain owed.** Per the coordinator's Q1, `T30.91` and `T30.120` are left to
  their owners; #691's reachability test claims no bundle id. **The M30 programme inherits a note,
  not a surprise.**
- **#703's model is exempted, not reclassified.** `PaymentTransaction: scoped("Order")` names a
  parent it has no relation to. This lane does not reclassify a model it does not own, so the
  exemption map carries the entry with **#703 written into it** — the guard cannot go green quietly
  once somebody fixes the classification, because the exemption is a ratchet and not a silence.

Recorded for the reader who checks: the failure was **preferred** to a reclassification, and the
exemption exists so the branch could be gated, not so the finding could be closed.

---

## Lane position

**All ten issues committed** on `mhr/r7-a-correctness-debt-91a489`, rebased onto `56a0f9f3`:
**#688 · #692 · #704 · #691 · #693 · #697 · #694 · #700 · #698 · #699.** One commit per issue, each
carrying its own `Closes`.

A pause was taken at `f5269e22` on the owner's call; the T7A.4 draft went to a scratchpad outside the
compiled tree rather than into a commit or a red working tree, so resuming cost nothing held in a
session's context.

### The gate, by its own new definition

Run as `TEST_WORKERS=5 npm run gate` on the rebased tree — the first run this branch has made
through `scripts/gate/definition.ts` rather than by hand. Per-step exit codes are quoted below
rather than summarised, which is the reporting half of #698 and the half the definition does not fix.

**The ten exit codes are posted as the first note on this merge request**, from the run whose tree
is this branch's head. They are not written here, and the reason is the same one this branch is
about: a document cannot contain the result of a run over itself. Quoting them in the body would
mean either editing the body after the run — so the gated tree and the pushed tree differ — or
writing down a result before seeing it. The note is dated, names the sha, and lists each step
individually.

The first run of it failed at `lint`, naming one dead helper in `closes-audit.mjs` left behind when
`declaredRefs` changed shape. Worth recording rather than quietly fixing: the runner did **not** stop
there — only the generator chain stops its group — so `build`, `format:check` and the rest still ran
and the whole picture arrived at once, which is what the list is for.

### At merge time

- **Ten `Closes` refs**, and the prediction for them is in the #699 section above — recorded before
  the merge, because a prediction written afterwards is not one.
- **`breaking-change` label required.** `spec:diff` reports 3 breaking changes on `/admin/auth/*`.
- **Run the post-merge audit.** `snapshot` after the MR is opened and before the merge (it takes the
  iid, so it cannot run earlier), then `verify`. The commands are in the `merge-request` skill.
- **Six structural rules land at once** — the parent-scope rule, catalogue reachability, per-model
  export, survivor sort, `where` composition, and the CI/gate drift rule. Other branches in flight
  inherit all six on the day this merges.
- **Do not merge.** The owner merges.

---

## Refs

Closes #688
Closes #692
Closes #704
Closes #691
Closes #693
Closes #697
Closes #694
Closes #700
Closes #698
Closes #699

Listed in commit order, which is the order the branch built them and the order the mandate set.
**Every one of the ten also carries its own `Closes` in its own commit** — a second execution vector,
and per #699 the only one observed executing a list longer than four. See _The prediction for THIS
merge request_ above: this list is past every observation of either path, and what happens to it is
itself the last data point #699 needs.

Related and **not** closed by this merge request — filed by it, and each one wants a decision:
#701, #702, #703, #705, #706, and above all
[#707](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/707).

## Checklist

- [x] All ACs met or explicitly recorded as not met
- [x] Green gate — ten commands, each exit code quoted individually in the first note
- [x] Every guard made to fail on something real before it was offered as passing
- [x] Docs, playbook and skills updated where this branch changed what a lane must do
- [x] No AI trace
- [ ] **`breaking-change` label** — required; `spec:diff` reports 3 breaking changes on `/admin/auth/*`
- [ ] **Post-merge `Closes` audit** — `snapshot` before, `verify` after (#699)
