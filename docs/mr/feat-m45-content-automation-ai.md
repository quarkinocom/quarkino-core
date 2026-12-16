## Summary

M45 turns three things from possible into ordinary. **Duplicating an entry** becomes a first-class
operation that carries everything — and there is now exactly ONE copier, because the translation
path was already half of one. **Translating into missing locales** becomes a background job that
produces reviewable drafts, per field, retryable, with no partial write. And **five declared assist
actions** suggest and never write, behind a provider seam with a usage ledger, a kill switch, rate
limits and two alerts.

The shape of all three is decided by the Quark precedent, read as a warning rather than a model.
`PostReplicationService.fillFeaturesData` delegates to ten hardcoded per-feature methods, so a
feature added without one is silently absent from every duplicate — no error, no failing test, and a
copy that looks finished. `Modules/AiAssistant` is one table of chat threads with no config, no
jobs, **no cost field anywhere**, and one vendor's concept (`thread_id`, "OpenAI thread ID") in a
column name. This branch is the counter-design to both: what a copy does is DECLARED and forgetting
fails at boot; what an invocation costs is recorded before the first call; and the vendor is behind
an interface, never in the schema.

## Scope

Fifteen sub-tasks across thirteen commits, one per unit, each green on its own.

| Group  | Tasks             | What it delivers                                                                                   |
| ------ | ----------------- | -------------------------------------------------------------------------------------------------- |
| T45.0a | decision          | Answered by the owner mid-build; recorded as **D45.4** in the breakdown                            |
| T45.1  | a · b · c · d     | Duplication, declared copy behaviour, one copier, provenance + surfaces                            |
| T45.2  | a · b · c · d · e | Provider seam + ledger, declared translatability, the job, per-field marking, staleness + coverage |
| T45.3  | a · b · c · d · e | The action registry, the leak guard, suggestion-only, the controls, brand voice                    |

Breakdown: [`docs/milestones/M45-content-automation-ai.md`](docs/milestones/M45-content-automation-ai.md).
Rules the milestone leaves behind: [`docs/content-automation.md`](docs/content-automation.md).

## Key changes

### Duplication (T45.1)

- `duplicateEntry` runs the whole copy in **one transaction**, always produces a **DRAFT**, and
  gives the copy its own identity — a fresh slug, a fresh url key, its own translation group, and
  none of the source's shared unique claims.
- **Nothing about what a copy does lives in the copier.** `duplicate/model-copy.ts` declares
  `clone`/`share`/`skip` per model with a reason, delegating to M46's own file for the models M46
  owns; `duplicate/field-copy.ts` dispatches on `FieldTypeDefinition.copyBehaviour`. Two patrols
  keep it honest: one reads the models that point at `entries` out of `schema.prisma` and fails
  NAMING any that has not answered, the other reads the duplication service's source back and fails
  on any field-type name in it.
- **D45.2:** children are carried, each re-pointed at the copy of its own parent, and a subtree
  deeper than the bound is refused NAMING the depth rather than truncated.
- **T45.1c:** the translation path now calls the duplicator. Its own suite passes unmodified, and a
  golden file captured before the change compares the sister field by field. One behaviour genuinely
  improved and is asserted: the old clone pushed every block through `addBlock`, giving each its own
  full-width row, so a two-column source came back as a stack.

### Machine translation (T45.2)

- `AutomationProvider` is `ShippingCarrier`'s shape — an adapter key, secret-boxed credentials read
  back only as FIELD NAMES, free-form settings. **Two adapters per purpose**, because an interface
  nobody has satisfied twice is an interface shaped around its single implementation.
- `ModelUsage` is **one ledger** for translation and assist. Refusals are recorded too: "we declined
  to spend this" is what an operator asking why nothing happened needs.
- `translatability` is declared per field type and boot-guarded; a per-field override may restrict
  and **never widen**. Collection is an allow-list. Rich text sends its TEXT NODES and the tags come
  back byte for byte; a repeatable group recurses.
- The job calls the provider FIRST, for the whole sister, and writes only once every requested field
  has come back — so **a sister is written complete or not at all**, with nothing to roll back. It
  writes through `createTranslation` and `updateEntryForAdmin`, so a translated value is validated
  exactly as a typed one is.
- **D45.3:** the marker is per FIELD. A human edit deletes the marker on the fields it changed; the
  entry-level answer is derived and never stored. **D45.1:** machine output leaves a draft only
  through a human action attributed to a named user, enforced in the SERVICE so the scheduled
  publish sweep meets the same refusal.
- Coverage reports **three** states. Staleness is per field, from a digest of the source value —
  a revision is entry-wide, so one edited sentence would re-send and re-pay for the whole entry.
  A human-authored sister is never called stale and never re-sent.

### The assist actions (T45.3)

- Five declared actions with reviewed prompts held in code. **No free-form prompt endpoint**, and
  the test walks every route file to keep it that way — an endpoint added "temporarily" is exactly
  the one that would arrive without a schema.
- The input is an **allow-list**: the loop is over the declaration and never over the entry. The
  never-send list is DERIVED per column from `personal-data.ts` and **fails closed at boot** — on a
  column the erasure reaches a person through, and on a model nobody has classified.
- Nothing is written; accepting is a separate ordinary validated write, marked machine-assisted.
- Brand voice is configuration composed AROUND the action's prompt, bounded and stripped, and tested
  against a hostile value.

## Testing & verification

`npm run typecheck` · `npm run lint` · `npm run format:check` · `gen:inventory:check` ·
`gen:bundles:check` — all clean.

`TEST_WORKERS=5 npx vitest run` → **495 files, 4279 tests, exit 0**, run again after the rebase onto
`origin/main` (`680dbf1`). Baseline at branch point: 4111 tests. **+168.**

New suites: `entry-copy-behaviour`, `field-copy-behaviour`, `translatability`, `assist-registry`
(unit); `entry-duplicate`, `entry-duplicate-surfaces`, `translation-one-copier`,
`automation-provider-seam`, `automation-alerts`, `translate-job`, `machine-origin`,
`entry-coverage`, `assist-actions` (integration).

**Every guard was verified against the broken code, not just seen green.** Running the copy outside
its transaction leaves a partial entry the rollback test catches; taking the source's status breaks
the draft rule; removing a model from the registry makes the patrol NAME it; removing the boot
guards stops them throwing; disabling the feature check lets a faked `fetch` through; returning
credential VALUES fails the payload scan; writing a sister with a failed field fails three tests;
falling back to the revision comparison re-sends the whole entry; making the assist input loop over
the entry leaks the planted secret; removing the injection filter lets "ignore all previous
instructions" into the composed prompt.

No test calls a real vendor. The translation adapter is faked at the HTTP boundary (`globalThis
.fetch`) so its own request-building and status classification are under test; the job and assist
suites register a controllable adapter, because what is under test there is behaviour when a vendor
misbehaves in a specific way.

## Behavior / compatibility

- **The translation path is refactored, not changed.** Its suite passes unmodified and a golden file
  captured before the refactor compares the sister field by field. The single deliberate difference
  — a sister now carries the source's rows and columns instead of a stack of full-width rows — is
  asserted rather than left as a surprise.
- `EntryDTO` gains `duplicatedFromEntryId`, `duplicatedBy` and `machineFields`. Additive.
- `FieldTypeDefinition` gains two REQUIRED properties (`copyBehaviour`, `translatability`). Every
  shipped type declares them; two M35 test fixtures were updated to declare them, with no change to
  what they assert.
- `publishEntryForAdmin` and the scheduled-publish sweep now refuse a publication of machine-written
  content with nobody behind it. An entry no machine wrote is unaffected, asserted.
- `content_automation` defaults **OFF**, so an instance that does not configure a provider sees no
  change at all.

## Migrations & ops

Four, all additive, all referencing only tables that existed on `origin/main` at branch point:

| Migration                                                               | What                                         |
| ----------------------------------------------------------------------- | -------------------------------------------- |
| `20260831100000_entry_duplication_provenance`                           | Two nullable columns + an index on `entries` |
| `20260831110000_automation_providers_and_usage`                         | `automation_providers`, `model_usage`        |
| `20260831120000_translation_jobs`                                       | `translation_jobs`                           |
| `20260831130000_entry_field_origins` + `20260831140000_..._source_hash` | `entry_field_origins`                        |

New queue `content-translation` and its worker (concurrency 2). New settings group `automation` —
every figure is a provisional default the owner replaces, and each is chosen to be noticeable rather
than permissive, so an instance that configures nothing still gets an alert and a limit.

**Provenance is recorded VALUES, not foreign keys.** The origin is frequently deleted — an operator
duplicates a piece precisely so they can throw the first one away — and a key would leave the copy
blocking that delete or losing its provenance to a `SetNull`.

### Registries touched, and the pinned counts to reconcile

| Registry                                             | Change                                                                                       |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `prisma/schema.prisma`                               | Four models appended in one M45 BEGIN/END block; two columns + two relation lines on `Entry` |
| `privacy/personal-data.ts`                           | 4 new models; **`Entry` now also finds a person through `duplicatedByUserId`**               |
| `authz/scoped-tables.ts` · `retention/policy.ts`     | 4 new models each                                                                            |
| `features` · notification events · dashboard widgets | `content_automation`; 5 events; `system.model_spend`                                         |
| `i18n/messages/{en,fa}/automation.ts`                | A whole new domain file per locale, plus one import + one array entry                        |
| `scripts/endpoint-inventory/bundle-map.ts`           | T30.83 and T30.84 **appended** as phase 3, never inserted                                    |
| `test/helpers/db.ts` · `queue-mocks.ts`              | 4 tables; 1 queue                                                                            |

🔴 **Pinned counts — reconcile by COUNTING, not by taking this branch's numbers:**

- Endpoints **501 → 508**; bundles **75 → 77**. Generated, never typed, and isolated in their own
  final commit (`chore(endpoints): …`) so it can be dropped and the generators rerun on the merged
  tree. Three lanes each started from 501, and identical replacement text on both sides of a merge
  does not conflict.
- Notification events **62 → 67**.
- `test/endpoint/_meta/bundle-map.test.ts`'s under-floor list gains T30.83 and T30.84.

## Security 🔒

This milestone sends content to an external vendor, so the boundary is the work.

- **Egress is an allow-list, never a redaction pass.** An allow-list that forgets a field sends less
  than intended; a redaction pass that forgets one sends a secret. Asserted on the outgoing PAYLOAD,
  per action and per field type, against fixtures carrying planted secrets.
- **The never-send list is derived from the erasure map** and fails closed at boot: if a column is
  person data for erasure, it is person data for egress, and a model nobody has classified is
  refused rather than assumed harmless.
- **Both access axes on every read that feeds a vendor or a copy.** A source in another organisation
  or restricted to roles the operator lacks is a 404, on the T33.3b convention. Closing this also
  closed a real defect in T45.1d: an operator who had only ever COPIED an entry was invisible to the
  erasure, because it followed `authorId` alone.
- **Credentials are secret-boxed and never returned** — the admin read serves the field NAMES that
  are set. A vendor's own error message never reaches a log, a response or the ledger; only a
  classified `errorClass` does, because "invalid api key sk-…" is a credential in the logs.
- **The audit records field NAMES, never values.** The audit log has a wider readership than the
  people who may run an action.
- **Machine output cannot publish itself.** Not a default and not a setting — a setting that exists
  is eventually on. Asserted by ATTEMPTING it, through the service and through the worker sweep, and
  a duplicate carries the markers so a copy cannot launder them away.
- **Brand voice** is an operator-editable string that reaches a model. Bounded, stripped, composed
  with the action's task last and labelled as the one that wins, and tested with a hostile value.
  That is a mitigation; the control is that no caller can supply prompt text at all.

## Open items for the owner

1. **The domestic provider.** D45.4 leaves it open by design; its details land as an
   `AutomationProvider` row with no code change. Until then `content_automation` stays off.
2. **The provisional figures** in the `automation` settings group — the spend threshold, the rate
   anomaly window and the two rate limits — are placeholders to replace once a vendor's pricing is
   known.
3. **No hard spend ceiling**, by the owner's decision with the runaway-loop risk stated in writing
   (D45.4). Recorded in three places so a later reader does not add one thinking it was an
   oversight.

## Reviewer guide

Start with **`docs/content-automation.md`** — every rule with the reason beside it.

Then the three files the design turns on:

1. `src/services/content/duplicate/model-copy.ts` — declared per model, patrolled from the schema.
2. `src/services/assist/input.ts` — the egress boundary, and the boot guard derived from the
   erasure map.
3. `src/services/automation/invoke.ts` — the one path to a vendor, so the kill switch, the rate
   limits and the ledger exist once.

Worth a second look: `translate-job.service.ts`'s `translateOneSister` (the all-or-nothing rule) and
`machine-origin.service.ts`'s `isStale` (why the digest and not the revision).

## Refs

Closes #103, #436, #437, #438, #439, #440, #441, #442, #443, #444, #445, #446, #447, #448, #449, #450
Closes #100, #101, #102

Decisions: D45.1 · D45.2 · D45.3 · **D45.4** (new — T45.0a's answer, written into the breakdown).
Ideas raised and left out of scope: IDEA-45.1 … IDEA-45.10 (#451–#460), unchanged.

## Checklist

- [x] All ACs met or reported with the reason — see the breakdown and the report
- [x] Green gate: typecheck · lint · format · generated artefacts · 4279 tests, exit 0
- [x] Docs + OpenAPI updated (`docs/content-automation.md`, route schemas, swagger tag)
- [x] Every guard verified against the broken code
- [x] No AI trace
