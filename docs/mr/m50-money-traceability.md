# M50 — Money Traceability & Order Effects

Round 5, lane B. Worktree `r5-shared-lane-money-traceability-49a453`.
Brief: `docs/milestones/R5-B-m50-money-traceability.md` + `docs/milestones/R5-shared-lane-contract.md`.

Closes #667, #285, #552, #278, #284, #280, #229.

## Status

**Every task done — T50.1, T50.3, T50.4, T50.5a, T50.5b, T50.6, T50.7, T50.8. T50.2 declined, below.**

| task   | issue | title                                       | state    |
| ------ | ----- | ------------------------------------------- | -------- |
| T50.1  | #552  | Capability grants that cannot insert blind  | **done** |
| T50.2  | —     | The write-set snapshot helper               | declined |
| T50.3  | #667  | `OrderRefundAttempt`                        | **done** |
| T50.4  | #285  | `OrderEffectRun`                            | **done** |
| T50.5a | #278  | Close and reopen as an editing boundary     | **done** |
| T50.5b | #278  | The close window setting and the sweep      | **done** |
| T50.6  | #284  | Releasing a coupon redemption               | **done** |
| T50.7  | #280  | Handover record                             | **done** |
| T50.8  | #229  | The tracker as a projection of the timeline | **done** |

## Commits

Twenty on the branch. The feature commits, in order — each passed the gate on its own and carried its
own update to this file:

| commit     | task          | what                                                              |
| ---------- | ------------- | ----------------------------------------------------------------- |
| `5e6d9782` | T50.1 (#552)  | grant capabilities through a `JOIN`, refuse the next blind insert |
| `b6687581` | T50.3 (#667)  | record every refund attempt                                       |
| `c382f7c2` | T50.4 (#285)  | an effect ledger instead of effect flags                          |
| `ccb63f55` | T50.5a (#278) | close and reopen as an editing boundary                           |
| `4665392b` | T50.5a        | derive the two top roles' grants instead of pinning their size    |
| `d52caaf7` | T50.5b (#278) | close finished orders on a clock                                  |
| `5879475f` | T50.5b        | the close window must not arm itself on an existing instance      |
| `f30507c4` | T50.6 (#284)  | hand a redemption back, with no counter to correct                |
| `cb87070c` | T50.7 (#280)  | the handover, and the name kept off the customer's copy           |
| `b4190067` | T50.8 (#229)  | the tracker as a filtered projection of the timeline              |

## Findings the coordinator needs

1. **F50.1 — CLOSED.** The block allocation was wrong for all three lanes; the coordinator fixed it
   on `main` in `06f03ae3`. M50's block was `T30.130`–`T30.134`; it used **130, 131, 132**. The stale
   `126`–`129` reservations were retired by the coordinator and are untouched here.
2. **F50.2 — RESOLVED; this lane writes nothing.** `db-snapshot.ts` was on the M42 branch only, not
   on `main`; the contract cited it as established by mistake. Every assertion that wanted it uses a
   **targeted row assertion** over the specific rows under test — exact here, because
   `order_effect_runs` and `order_refund_attempts` are new tables no trigger writes. **T50.2 is not
   done, deliberately** — see its own section below.
3. **F50.3 — the per-organisation override this setting was justified by does not exist yet.** An
   overlay reader exists and is correct (`resolveSettingValue`), but `notification-settings.ts` is
   its only consumer, and `commerce` is double-locked by `INSTANCE_ONLY_GROUPS` (#153, M34) — a
   written decision, so a product question rather than a wiring bug. Filed as **#674 against M62**.
4. **F50.4 / D50.3 — the four hardcoded storefront stages do not exist as code.** M29 T29.13 made
   them data. What was customer-facing and untrue is `OrderDTO.events`. See the breaking-change
   section below, which is now larger than this finding first said.
5. **#685 — a defect this lane found and did not fix.** `request.localeCode` is `undefined` inside
   every handler that reads it: the locale plugin negotiates on `onSend`. Verified and re-prioritised
   by the coordinator; moved to M51. Only M50's own new handler is fixed here.

**The decisions themselves live in `docs/milestones/M50-money-traceability.md` § Decisions taken**,
D50.1–D50.22, and are not restated here.

## Divergences from an issue's literal text

**Eight** acceptance criteria have wording that cannot hold while their purpose can. The full table,
with the reasoning for each, is in the milestone document's _Acceptance criteria whose wording is
superseded_ section. In brief:

| AC                    | Cannot hold because                                                                  | Decision |
| --------------------- | ------------------------------------------------------------------------------------ | -------- |
| **#552 AC 1**         | The defect is a hard migration-chain failure; nothing later in the chain runs at all | D50.12   |
| **#667 AC 7**         | A retry after FAILED re-derives the identical key and would erase the refusal        | D50.14   |
| **#285 AC 7**         | A FAILED effect's row would roll back with its transaction, contradicting AC 2       | D50.16   |
| **#278 (T50.5a)**     | A close moves no state, so it has no transition to record an effect run against      | D50.17   |
| **#278 close window** | "Default 90 days" and "unset means manual-only" cannot both be literally true        | D50.18   |
| **#280 AC 12**        | Same as #278: a handover is an operator's act, not a workflow transition             | D50.19   |
| **#280 AC 5**         | Free text cannot be evaluated per row for whose name it is                           | D50.20   |
| **#229 AC 6 (guest)** | A guest tracker ENDPOINT would need an email in a URL, which the house rule forbids  | D50.21   |

Three more course corrections that are **not** AC divergences but belong in the review record:

- **The close window is a commerce `Setting`, not a sale-rule panel field** — a correction to my own
  breakdown. A panel value is stored on a CONTENT TYPE and resolves per type; an order carries lines
  from any number of types, so a per-type window cannot express the thing being configured. Built on
  the `legal_document_retention_years` pattern.
- **The close sweep writes its own audit row** with `actorId: null`, on the `grant-sweep` precedent.
  I had written that its closes "are recorded the same way" as manual ones; they were not — the audit
  row is written by the HTTP route, which a sweep never touches.
- **#284 AC 15 needed no new code.** A draft's codes were never redemptions, so there is nothing to
  give back; the release **refuses** a draft and names the desk endpoint rather than delegating to
  it, because `removeDraftCoupon` requires the operator's version and supplying a freshly-read one
  would switch the optimistic-concurrency guard off for this caller alone.
- **No `refund_ref` column.** `PaymentProvider.refund()` returns `Promise<void>`, so no provider can
  report the gateway's id for the refund itself. A column that could only ever be null reads as a
  fact nobody recorded rather than one the system cannot know. IDEA-50.6 widens the port.

## Rate-limit tiers (M49 D49.4)

A tier derives from an endpoint's auth class and method, so the only question is whether an endpoint
**spends money or a provider quota**. **M50's four new endpoints meter NOTHING**, and
`METERED_ENDPOINTS` therefore stays at **19** — uncontested by this lane, and the coordinator has
told M49 so.

Two corrections to earlier notes in this file, both recorded rather than quietly overwritten:

- Close was listed `metered` because "its effect legs reach paid providers". **D50.17 removed the
  effect legs** — a close stamps two columns and calls nothing.
- The coupon release was listed `metered` as deliberate over-caution. **Withdrawn.** D50.8 settled
  that it calls no provider and moves no money: the order's total goes UP and the difference surfaces
  as `owedCents`. Metering it would have spent a contested pinned count on a database write.

`POST /admin/orders/{id}/refund` genuinely does spend provider quota, but it is pre-existing, so its
declaration is M49's and is untouched here.

## Provisioning

Databases `qc_r5b` / `qc_r5b_test` on 5435, Redis `qc-r5b-redis` on **6393**, in this worktree.
`scripts/worktree/new.sh` deliberately **not** used — it creates `../qc-wt<n>` from the main
checkout. `test/harness/worker-isolation.test.ts`: **4 passed, EXIT=0**, log names `qc_r5b_test`.

## ⚠️ This MR must carry the `breaking-change` label

T50.8 (#229, D50.3) removes `events` from **four** customer-facing order responses, plus the order
embedded in a fifth. Larger than the two reported at breakdown time, because the cancel path and the
withdrawal response were found to carry the same shape:

| response                        | change                                       |
| ------------------------------- | -------------------------------------------- |
| `GET /me/orders`                | `events` removed from each order in the page |
| `GET /me/orders/{id}`           | `events` removed                             |
| `POST /me/orders/{id}/cancel`   | `events` removed                             |
| `POST /orders/lookup`           | `events` removed, **`tracker` added**        |
| `POST /me/orders/{id}/withdraw` | `events` removed from the embedded order     |

**The added field is not a detail and belongs in the MR body as a decision (D50.21).** A reviewer
reading the diff sees a field removed and a field added; only the description can say that the second
exists _because_ of the first. A signed-in customer gets the replacement on
`GET /me/orders/{id}/tracker`. A guest has no session to hang a second request on, and the lookup is
a POST precisely so an email never travels in a URL — so removing `events` from the lookup without
putting the tracker in the same response would have taken away a guest's **only** view of their own
order and given nothing back. It is the one path with no fallback.

That is a removed response field — exactly what M49's OpenAPI gate (T49.7) exists to catch. The gate
merges AFTER this lane, so this MR's first pipeline will not see it; **the label goes on anyway**,
because a breaking change belongs in the review record whether or not a robot is watching that day.
And if this MR is still open when M49 merges, its next pipeline re-runs with the gate present.

## Rules this lane adds (contract §2)

- ⚠️ **`test/unit/effect-ledger-structure.test.ts` — LANDED in `c382f7c2`.** It refuses any `.ts`
  under `src/services/order/workflow/**` or `src/services/order/claim/**` that names
  `orderEffectRun`, `recordEffectRun` or `order_effect_runs`, other than the ledger module and the
  executor. **It constrains any lane that adds an order effect** — an M51 notification effect hung
  off an order transition is the plausible case, and the fix is to add nothing: the executor already
  records it. The file list is derived by walking those two directories, so a new effects file is
  covered without anybody adding it to a list.

- ⚠️ **`test/unit/migration-conventions.test.ts` — LANDED in `1b35acd5`, announced to the
  coordinator.** It refuses an `INSERT INTO "role_capabilities"` in any migration that has no
  `JOIN "roles"`, naming the file. It constrains **any lane that registers a capability** — M51
  registers none today, and today is not a guarantee. The one legitimate exception (a migration that
  creates the roles itself, above its own grant) is **derived from the SQL**, so a lane that
  genuinely seeds its own roles is not caught and does not need to be added to a list.

## Pinned counts and registries touched

**Two counts moved and are now DERIVED** — `test/unit/system-roles.test.ts`, on the coordinator's
§3b instruction, both values as it asked:

| assertion                               | old | would have been | now                                         |
| --------------------------------------- | --- | --------------- | ------------------------------------------- |
| `byKey["developer"]` capability count   | 28  | 29              | derived — equals `CAPABILITIES`             |
| `byKey["super_admin"]` capability count | 26  | 27              | derived — `CAPABILITIES` minus the dev tier |

The added capability is `order_reopen:manage`, not developer-tier, so both top roles grew by one.
The previous comment argued a derived number "would agree with itself no matter what was added" — and
it was right about the risk while being wrong about these two, which ARE declared as `CAPABILITIES`
and as that minus the tier. The literal was never asserting who holds what; it was a change detector,
and a change detector is the wrong instrument in a parallel round. What replaces it cannot collide:
the same file's assertion demanding a MIGRATION behind every declared grant, which has fired on this
lane twice. `DEVELOPER_CAPABILITIES` stays a literal, because it is a claim about the world.

**Three counts that ARE still literals, all moved by this lane:**

| list                                            | old | new |
| ----------------------------------------------- | --: | --: |
| `bundle-map.test.ts` under-floor bundles        |  15 |  17 |
| `METERED_ENDPOINTS` (M49's)                     |  19 |  19 |
| `endpoint-bundles.test.ts` skips + reservations |   — |  +7 |

**Bundle ids: M50 used three of five.** `T30.130` (close/reopen), `T30.131` (handover), `T30.132`
(tracker). `T30.50` and `T30.21` were each already at or near the ten-endpoint cap, so both splits
were forced rather than chosen. `133` and `134` are in `SKIPPED_BY_BLOCK_ALLOCATION` and M51's whole
`135`–`139` in `RESERVED_BY_ANOTHER_LANE` — **written together and last**, because a skipped id can
never be taken back and `T30.131` turned out to be needed.

**Registries touched:** `scoped-tables.ts`, `personal-data.ts`, `retention/policy.ts` ·
`export-sections.ts` + `export-records.ts` · `history/registry.ts` · `catalog.ts` /
`capabilities.ts` / `legacy-aliases.ts` / `system-roles.ts` · `audit.service.ts` (three actions) ·
`bundle-map.ts` + `bundle-map.test.ts` + `endpoint-bundles.test.ts` ·
`history-writes.test.ts` · `list-pagination-contract.test.ts` · new i18n files
`{en,fa}/order-close.ts` and `{en,fa}/order-tracker.ts`, each with one import and one array entry.

**One queue WAS added and it touches every file the contract warns about** — and the collision it
threatened does NOT happen: M51 adds no queue at all, riding `notificationReminderQueue` under a new
job name instead. `OrderCloseSweep` is uncontested in all five files (relayed by the coordinator,
2026-09-02). Recorded anyway, because the next lane that registers one meets the same five: — `QueueName
.OrderCloseSweep` in `queue-names.ts`, `orderCloseSweepQueue` + `scheduleOrderCloseSweep` in
`queues.ts`, a worker module, its `startOrderCloseSweepWorker` registration in `worker.ts`, and
**TWO** entries in `test/helpers/queue-mocks.ts` — the queue AND its `schedule*`, which is the pair
`conventions.test.ts` checks and the one lanes forget.

## The seventh fail-closed registry — and T50.3 had already tripped it

`test/integration/export-bundle.test.ts`, and the trigger is worth stating precisely because the
loose version has now misled two lanes. **`holds: "personal"` puts a model under this block in every
export mode**, not only `full`: `full` and `summary` oblige a rendered section or a documented
deferral, and **`none` FORBIDS a section** — a second assertion, in the opposite direction, which is
the one M50 had to satisfy for `OrderReopen`. The enforcing test is an **integration** test, so
neither the ten-file model-gate block nor `test/endpoint/_meta/` reaches it.

Checked against the code rather than taken on relay, for all three of this lane's new models:
`OrderRefundAttempt` (personal, `full`) is in `SECTION_OF` and renders; `OrderReopen` (personal,
`none`) is deliberately absent from it; `OrderEffectRun` (`holds: "none"`) is outside the block
entirely. T50.7's handover columns live on `Order`, which was already classified and already has a
section. Relayed by the
coordinator after M51 hit it; **M50 was already failing it** on `OrderRefundAttempt`. My T50.3 gate
report said the model-level block was green, and it was; the block simply does not cover this.

- **`OrderRefundAttempt` renders**, in the `orders` section. `refundedCents` says how much came back
  and cannot say what happened on the try that failed, which is the fact somebody chasing a refund
  needs. `providerKey`, `providerRef` and `idempotencyKey` are withheld — the instance's own
  arrangements, not facts about the person.
- **`OrderReopen` is reclassified `export: "none"`.** Every reopen already writes an audit entry with
  the same actor, moment and reason, and `AuditLog` IS exported. A section would file the operator's
  act under the customer's ORDERS, where everything else describes what was done TO their purchases.
- **`OrderReopen`'s sibling question, answered the same way:** the handover is on the order itself, so
  it needed no section — only the one line in `export-records.ts` and D50.20's decision about which
  half of it travels.

⚠️ **Being named in `SECTION_OF` is a DECLARATION, not a rendering.** The bundle is hand-written, so
the map entry and the code that fills it are two different things, and the fail-closed test only
checks the first. A map entry with no rendering behind it makes the guard pass while the person gets
nothing. A case in `export-bundle.test.ts` asserts the attempts actually appear, in order, with the
failure reason — and that neither the gateway reference nor the idempotency token is anywhere in the
serialised bundle.

## T50.7 (#280) — the handover, and a defect it uncovered in T50.6

**Three columns on `Order`** (`handedOverAt`, `handedOverTo`, `handedOverByUserId`), migration
`20260902300600_m50_order_handover`, one endpoint `POST /admin/orders/{id}/handover` behind
`orders.process`, and a **new bundle `T30.131`**.

**The response shape is split, and that is the feature.** `handedOverTo` is a person's name and
usually a THIRD PARTY's, so D50.7 keeps it off the customer's copy. `toOrderDTO` — which the
customer's own read uses — cannot emit it at all; `toAdminOrderDTO` adds it, and only
`GET /admin/orders/{id}` and the handover write call that. A separate TYPE rather than two optional
properties, so the customer projection cannot acquire the field through an oversight in a mapper: a
response schema that merely omits the property is one `additionalProperties: true` away from leaking
it.

**Three decisions written up:** D50.17 (finally given the heading it was cited under for two tasks),
**D50.19** — AC 12's effect run is refused for D50.17's reason, a handover is an operator's act and
not a workflow transition — and **D50.20**, the recipient's name is withheld from the customer's own
data export too, because an export is a stronger disclosure than the read D50.7 already closed.

**A defect in T50.6, caught by the endpoint meta block rather than by anything in T50.6's own
suite.** `coupon-release.service.ts` updated `couponCode`, `discountCents` and `totalCents` — three
TRACKED fields — with no `captureChange`, so releasing a redemption moved a settled order's money
and left no history row. `history-writes.test.ts` names the file and line. Fixed on this task's
commit: the whole `before` row is read inside the transaction and the capture runs on `tx`, so a
release that rolls back leaves no record of having happened. A regression test is added to
`coupon-release.test.ts` asserting the three fields and both readings of the total.

⚠️ **Read the commits in order and you will see a money-moving write land without history, and it
is worth knowing that somebody noticed.** `f30507c4` (T50.6) shipped the release with the omission
in it; `cb87070c` (T50.7) carries the fix and the regression test. The gap is one commit and it
never left this branch, but the ordering is real and a reviewer should not have to wonder.

**The lesson for the lane, not just for the file:** the endpoint meta block was run after T50.6 was
already committed, because that task added no endpoint and the per-task gate block I was running is
the MODEL one. **Run `test/endpoint/_meta/` at the end of every task that writes a tracked model,
not only ones that add an endpoint.** Same family as the export-bundle registry: a fail-closed check
that lives where no per-task block reaches.

### Registries and pinned lists touched by T50.7

| file                                     | what changed                                                                  |
| ---------------------------------------- | ----------------------------------------------------------------------------- |
| `personal-data.ts`                       | `handedOverTo` into `Order.personalColumns`; a `note` on the two dispositions |
| `history/registry.ts`                    | three `Order` fields — `handedOverTo` as `changed`, the other two by value    |
| `privacy/export-records.ts`              | `handedOverAt` in the order's shipping block; the name deliberately not       |
| `audit.service.ts`                       | `OrderHandover: "order.handover"`                                             |
| `bundle-map.ts`                          | new bundle **`T30.131`**; `/handover` excluded from `T30.50`                  |
| `test/endpoint/_meta/bundle-map.test.ts` | **pinned list** of under-floor bundles: `T30.131` added, 15 entries → 16      |
| `history-writes.test.ts`                 | `coupon-release.service.ts` into CAPTURING; the desk's EXEMPT text extended   |
| `i18n en/fa order-desk.ts`               | five messages, both catalogues                                                |

**Why `T30.131` at all**, given a one-endpoint bundle is under the floor: `T30.50` was already at the
ten-endpoint cap, so `gen:bundles` failed outright. The choice was a split or a bundle nobody can
finish. Recorded in the pinned list with that reason beside it.

### Acceptance criteria

| AC    | state          | how                                                                                            |
| ----- | -------------- | ---------------------------------------------------------------------------------------------- |
| 1, 2  | met            | three facts stored and read back; the giver comes from the session, never from the body        |
| 3, 10 | met            | the desk's own window, asserted at the BOUNDARY — refused at `max+1` days, accepted at `max-1` |
| 4, 11 | met            | two change records over that order's own rows, both readings kept                              |
| 5     | met            | `personal-data.ts` classification + the export test                                            |
| 6, 8  | met            | presence AND absence on one customer response body, plus the admin read of the same order      |
| 7     | met            | a real claim raised on a handed-over order; `claim.order.handedOverTo` reads back              |
| 9     | met            | the provider egress vocabulary is closed and content-only; no shape reaches an order           |
| 12    | **superseded** | D50.19 — no ledger row; audit + change history instead                                         |

## T50.8 (#229) — the tracker, and the disclosure it replaces

**One new endpoint** `GET /me/orders/{id}/tracker`, a new **allow-list** in
`src/services/timeline/customer-projection.ts`, and **`events` removed from every customer-facing
order response**. Bundle **`T30.132`**.

**What was actually wrong is worse than the issue's title.** #229 says the storefront shows four
hardcoded stages; D50.3/F50.4 had already established there is no four-stage ladder left. What the
customer was being handed is `OrderDTO.events` — every `OrderEvent` row for their order, free-text
`message` and all, including whatever an operator typed for colleagues. Not a fiction: a disclosure.
The test seeds `"Left with the neighbour, customer was rude about it."` and asserts it is nowhere in
any customer response.

**The allow-list is keyed on `(kind, type)`, not on the event type.** The workflow graph is DATA —
an owner adds a state through the panel and its key becomes an event type — so a filter on the bare
type would surface a state nobody reviewed. Under `(kind, type)` a new state arrives as
`workflow.<key>`, matches nothing, and stays invisible.

**Four responses lose `events`, plus one embedded order:** `GET /me/orders`, `GET /me/orders/{id}`,
`POST /me/orders/{id}/cancel`, `POST /orders/lookup`, and the order inside
`orderWithdrawalResponseSchema`. Two layers do the subtraction, both derived rather than
hand-written: `toCustomerOrderDTO` is `Omit<OrderDTO, "events">` and `customerOrderSchema` is
`orderSchema` minus the property. Derived in both places so a field added to the order tomorrow
reaches the customer's view unless somebody removes it deliberately — the direction that fails
loudly.

**Two decisions this task forced.**

**D50.21 — the guest's tracker travels inside the lookup response.** A guest tracker ENDPOINT would
need an email in a URL, and the lookup is a POST precisely so that never happens. Without it,
removing `events` would have left a guest with strictly less than they had, on the one path with no
fallback.

**D50.22 — the tracker is exempted from the pagination contract rather than paginated.** This
deviates from a contract the project has defended hard (#531, #544), so the bound is stated rather
than implied: **a tracker is bounded by one order's own lifetime** — its events, its timeline nodes
and its returns — and therefore cannot grow without limit no matter how long the shop runs. The
**operator's** timeline (`GET /admin/timeline/{targetType}/{targetId}`) serves a record type with no
such bound, and it stays paginated. The exemption is recorded in
`list-pagination-contract.test.ts` with that reasoning beside it, in the same form the six sibling
exemptions use. And the reason not to page it anyway is not tidiness: half a story is what a paged
tracker gives a customer, and which half would depend on a parameter no storefront would think to
send.

**A defect found and NOT fixed here — issue #685.** `request.localeCode` is `undefined` inside every
handler that reads it: the locale plugin negotiates on **`onSend`**, so the memo is empty while a
handler runs. My tracker returned English for `?locale=fa` until the handler was changed to
`await resolveRequestLocale(request)`. Three other sites have the same bug, and the comment at
`claim.controller.ts:42` states the opposite in as many words, which is why it survived —
`Claim.locale` has been stored as null on every claim ever raised, so a guest claimant, who has no
account preference to fall back on, is answered in the wrong language. Left for its own change: it
alters a stored column on the claims surface and touches files two other round-5 lanes are in.

### Registries and pinned lists touched by T50.8

| file                                     | what changed                                                       |
| ---------------------------------------- | ------------------------------------------------------------------ |
| `bundle-map.ts`                          | new bundle **`T30.132`**; `/tracker` excluded from `T30.21`        |
| `test/endpoint/_meta/bundle-map.test.ts` | **pinned list**: `T30.132` added, 16 entries → 17                  |
| `test/unit/endpoint-bundles.test.ts`     | `133`/`134` skipped, M51's `135`–`139` reserved — written together |
| `list-pagination-contract.test.ts`       | `orderTrackerResponseSchema` exempted, with D50.22's reason        |
| `i18n en/fa order-tracker.ts`            | **new domain files**, 15 keys each, plus one import and one entry  |
| `test/integration/order-cancel.test.ts`  | one assertion moved from the response to the ROWS — see below      |

⚠️ **An assertion that would have passed for ever for the wrong reason.** `order-cancel.test.ts`
proved T40.1f AC5 — no legacy `withdrawal_requested` event — by reading
`res.json().order.events.some(...)`. Once `events` left that response the expression would have been
`undefined.some`, which threw and was caught; a slightly different assertion would have passed
silently against a field that no longer exists. It now counts the ROWS, which is the property AC5 is
actually about.

### Acceptance criteria

| AC        | state | how                                                                                                                                                |
| --------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1         | met   | entries come from the order's events, its timeline nodes and its claims — nothing computed                                                         |
| 2, 9      | met   | a never-seen event type AND a never-seen node kind, neither surfacing; plus `note.recorded` invisible beside `fulfilment.packed` in the same table |
| 3         | met   | rendered in `fa`, and every allow-listed `labelKey` asserted present in both catalogues                                                            |
| 4         | met   | a real claim's three milestones, each carrying its claim number                                                                                    |
| 5, 16     | met   | an order with only its creation event renders as one entry                                                                                         |
| 6, 14     | met   | a stranger's 404 compared byte-for-byte against a nonexistent id's                                                                                 |
| 7, 11     | met   | `events` absent from the customer's read AND list; the old surface deleted in this MR                                                              |
| 8, 12, 13 | met   | operator and customer bodies asserted in ONE test, same order, same moment                                                                         |
| 10        | met   | an operator's sentence seeded and asserted absent from the whole serialised tracker                                                                |
| 15        | met   | **D50.21** — the guest gets it inside the lookup, and that decision is tested                                                                      |

### T50.2 — declined, deliberately

The write-set snapshot helper (`test/helpers/db-snapshot.ts`) landed on `main` with M42. The
coordinator's own reading is that the per-row assertions this lane already chose are stronger than a
`sum(xmin)` snapshot for the properties M50 asserts, and adopting it now would mean rewriting green,
targeted assertions into blunter ones. Not done, and said so rather than left looking forgotten.

## Guards verified by breaking them

Every sabotage below: **commit first, break, watch it fail with a message that names the problem,
`git checkout --`, `sha256sum -c`.** Never a `/tmp` copy. The abbreviated ones are recorded in full
in the commits that carry them.

- **T50.1 — two sabotages, three guards fired.** A blind grant migration: `migration-conventions`
  named the directory (**restored with `rm -rf`** — untracked, and `git checkout --` on an untracked
  path restores nothing and exits 0). Stripping the `JOIN` from the repair: three guards fired at
  once. ⚠️ The first attempt at that second break matched an `INSERT` inside a **comment** and
  produced a Postgres **syntax error (42601)** rather than the foreign key — a break that fails for
  the wrong reason is not a pass, so it was fixed and re-run.
- **T50.3 — one sabotage, and it did NOT verify what it looked like it verified.** Moving the attempt
  row's write from `tx` to `prisma` failed all 13 cases — and every failure was `P2028` (transaction
  timeout), because the insert's foreign key needs a lock the enclosing `SELECT … FOR UPDATE` holds.
  **Not one assertion fired.** Recorded as a finding, and the rigorous version deferred to T50.4.
- **T50.4 — two sabotages, both fired on the assertion.** The deferred atomicity break, done properly
  (two cases failed naming the property, the other 12 stayed green — and no `P2028`, because the
  succeeding effect takes no lock on the order). And an effect writing its own ledger row, caught by
  `effect-ledger-structure.test.ts`.
- **T50.5a — three sabotages.** Removing the `closedAt` branch: `expected 'order_desk.edit_terminal'
to be 'order_close.edit_closed'` — **the order was still refused**, so a test asserting only "an
  edit is refused" would have passed against the deleted feature. Granting `order_reopen:manage` to
  `fulfillment`. Widening `orders:manage` to cover `orders.reopen` in `legacy-aliases.ts`, the
  realistic mistake: `expected 200 to be 403`.
- **T50.5b — two sabotages.** Dropping the sweep's `finishedAt >= cutoff` guard (three cases, the
  three that carry the property). And making the window fail OPEN — `getOrderCloseAfterDays`
  returning `0` instead of `null` for an unparseable value, which would close every finished order in
  the shop on the next run.
- **T50.6 — one sabotage, and the more important half is which test it did NOT break.** Removing
  `FOR UPDATE` from the release's locked read failed the race case exactly as #573's shape predicts:
  `expected [ 1000, 1000 ] to deeply equal [ 0, 1000 ]`. ⚠️ **The barrier case stayed GREEN, and it
  is the one whose name claims to test the lock** — the `UPDATE` takes the row lock by itself, so
  what it observes is that the release serialises, not that the decision is taken inside the lock.
  The weaker-sounding case is the one that catches the defect. A §5 entry in the shape _"the break
  did not fail the test that appeared to be testing it"_.

**T50.7 — three sabotages, and the first two are the finding.** Committed first (`81c661f0`),
checksums captured with `sha256sum` and verified with `sha256sum -c` after the restore.

The DoD says "add `handedOverTo` to the customer projection, watch AC 8 fail". There are TWO customer
projections, and neither leaks on its own:

1. **`toOrderDTO` alone** — the field on the DTO the customer's read returns. **7/7 still green.**
   Fastify's serialiser emits only what the response schema declares, so the name never reached the
   wire.
2. **`orderSchema` alone** — the property declared on the schema the customer's read serialises with.
   **7/7 still green.** The DTO does not carry the field, so a declared-but-absent property is simply
   omitted.
3. **Both together** — **2 cases failed, and they are the two that carry AC 8**:
   `expected { …(48) } to not have property "handedOverTo"`, and the list case reporting the whole
   body with `"handedOverTo":"Marco Bianchi"` in it. The other five stayed green, so the break is the
   disclosure and nothing else.

Two independent layers have to change before the name reaches a customer, which is worth knowing and
was not knowable from a single break. It also says which test earns its place: the byte-level
`expect(body).not.toContain(...)` is what catches the list, because the list case never parses a
single order. **Recorded as a §5 entry in the shape "the break did not fail the test — and that was
the right answer".**

**T50.8 — two sabotages, and the second is the one the coordinator asked for.** Committed first
(`b4190067`), `sha256sum` before and `sha256sum -c` after the restore.

1. **The DoD's literal ask** — added `note.recorded`, an operator's internal note, to the allow-list.
   **4 cases failed** across both suites, including the guest lookup's, which reported
   `[ 'created', 'delivered', 'recorded' ]` where two entries were expected. Restored, 17/17.
2. **Turned the allow-list into a DENYLIST** — a small denied set, and anything not in it rendered
   with a synthesised `order_tracker.<type>` label. This is the shape the mechanism exists to refuse,
   and the result is the finding: **15 of 17 passed.** The internal-note case passed, because a
   denylist happens to deny the note it was told about. Only two failed, and both are about an event
   that does not exist:

   ```
   × AC2 — an event kind that has never existed does not surface
     expected [ 'workflow.created', …(3) ] to not include 'workflow.awaiting_authentication_check'
   × the allow-list refuses everything it does not name
   ```

   So the novel-kind test is not one case among several — it is the **only** thing in this milestone
   that can tell an allow-list from a denylist, which is exactly what #229 AC 2 claims about it and
   is now measured rather than asserted. Restored, checksum verified, 17/17.

**A note on what the #667 invariant is FOR, since a shared count is a weak instrument.**
`Σ SUCCEEDED == refundedCents` is a TOTAL, and a total is a poor detector: two implementations that
disagree about which rows exist can still sum to the same number. It is not being used as one.
It is the **specification** — #665 was €160 out of a €100 order, sequentially, with no concurrency
at all, because nothing anywhere said the ledger and the running total must agree. **No sabotage in
this milestone was ever banked on a total agreeing.** What guards the mechanism is the per-row
assertions and the partial unique index, proved load-bearing by dropping it in a throwaway probe.
The distinction is now in the test's own doc comment, where the next reader meets it.

## Gate

Each command unpiped, on its own line, exit code read.

⚠️ **A piped `npm run lint | tail` once reported green while eslint was exiting 1** (an unused
import) — exactly the trap the skill documents. Every gate command since is redirected to a file with
its exit code read on the same line.

```
typecheck 0 · lint 0 · format:check 0 · build 0 · gen:inventory:check 0 · gen:bundles:check 0
```

Re-run in full after the final rebase onto `15df8c9f`, all six still 0. The branch is 22 commits
ahead of `main` with a clean working tree.

Suites run in full during T50.8: `test/endpoint/` **69 files / 771 tests, EXIT=0** ·
`test/unit/` + `test/endpoint/_meta/` **111 files / 1119 tests, EXIT=0**.

**Full suite, twice, each with the exit code read on the same line and the log searched for
`Unhandled` rather than the summary line trusted:**

| run                             | files | tests                  | exit |
| ------------------------------- | ----: | ---------------------- | ---: |
| pre-rebase                      |   606 | 5849 passed            |    0 |
| **post-rebase onto `2137e946`** |   618 | 5996 passed, 1 skipped |    0 |

The one skip is **not this lane's**: `import-prices.test.ts:364`, M42's, linked to #673.

**The rebase was not a docs-only one.** M42's import half had landed — 71 files, ~10,800 insertions,
two migrations. Three conflicts, all in generated artefacts (`INVENTORY.md`, `endpoints.graph.mmd`,
the M30 document), each recurring at three separate replay steps and **regenerated every time, never
hand-merged**. My migrations are timestamped `2026090230xxxx`, after M42's `20260902110000`, so the
apply order is unchanged.

`endpoint-bundles.test.ts` was checked BY HAND rather than trusted to the clean auto-merge, because
M42 and this lane edited the same two reservation structures inside the same window — the one place
"no conflict" means least. Result is correct: M42's `111` claimed and its entry gone, `112`–`114`
permanent, this lane's `133`/`134` beside them, M51's `135`–`139` reserved.
