# Milestone M37 — Change History & Annotations (task breakdown)

> **Status (2026-09-28): SHIPPED.** The milestone is closed on the tracker, 20 of 20 issues closed. The status line below is the one this document carried while the milestone was built.
>
> Status: **APPROVED and briefed, 2026-08-28.** Every open question this document ended with is
> answered in `## Decisions taken, 2026-08-28`, and the answers are folded into the tasks they
> affect as numbered acceptance criteria. Read that section before any task.
>
> **D37.2 is a legal decision with citations.** Read it before touching remarks or the export.
>
> Issues #53–#58 are the **product scope** and stay as written. This is the **engineering cut**,
> numbered `T37.<n><letter>`.

## Recap — goal (from → to)

- **From:** three partial answers and no general one. `AuditLog` records admin actions as ids only,
  deliberately carrying no values. `EntryVersion` snapshots content. `OrderEvent`/`OrderTransition`
  track orders. Outside content and orders, a value change is unrecoverable, and a customer changing
  their own address leaves no trace at all.
- **To:** a universal, field-level change history over every domain record; confirmable attributed
  timelines generalised from the order workflow; internal remarks; cross-entity labels; and an
  explicit split between retained domain data and purgeable logs.

**Effort:** L. **Deps:** M33 T33.2 (history and remarks are permission-gated), M35 T35.3 (field
metadata gives the history human field labels). **Needed by:** M39, M40, M42.

## What the Quark precedent actually shows

Four of its modules are this milestone, and each contributes something.

**`histories`** — `model_name`, `model_id`, `batch`, `changed_items` (text), timestamps.

- ✅ **`batch` is the idea worth taking.** One save that changes six fields is one batch, not six
  unrelated rows. Without it a history reads as noise.
- 🔴 **There is no `user_id`.** The history does not record _who_ changed anything. An audit trail
  without an actor answers "what" and never "who", which is the question that actually gets asked.
  T37.1a makes actor non-nullable.
- 🔴 `changed_items` is a serialized **text blob** — the same anti-pattern as the permit string in
  M33. Ours is structured and queryable.

**`timeline_nodes`** — `model_name`, `model_id`, `class`, `type`, `confirmed_at`, `confirmed_by`.

- ✅ **`confirmed_at` / `confirmed_by` are exactly #54's "confirmable, attributed milestones"**, and
  they prove the idea is real rather than aspirational. A node is a thing that happened; confirming
  it is a separate, attributed act.

**`remarks`** — `model_name`, `model_id`, `user_id`, `parent_id`, **`grand_id`** ("the id of the first
remark in the chain"), `title`, `text`, `lang`, `is_private`, `is_by_admin`, `ip`, plus guest
`name/email/mobile/website`.

- ✅ **`grand_id` is a good trick:** the thread root denormalised onto every row, so fetching a whole
  thread is one indexed query instead of a recursive parent walk.
- ✅ `is_private` — the internal/public split #55 wants.
- 🔴 **The table accreted contact columns.** A 2022 migration added `company_name`, `country`,
  `mobile_country_code`, `tel`, `tel_country_code`. A remark grew a CRM record inside it. Ours stays
  a remark; identity belongs to the author relation.

**`labels`** — `parent_id` (nested), `model_name` (a label is scoped to an owner type), `slug`,
`titles` (text blob for locales), `order`; plus a polymorphic pivot and **`labels_admins`**.

- ✅ **`model_name` on the label itself** — a label declares which owner types it applies to, which is
  what #56 means by "applicable owner types".
- ✅ **`labels_admins`** — which operators may use which labels. Neither #56 nor our plan has this and
  it is a genuinely useful control.
- 🔴 `titles` as a text blob for locales; ours uses the i18n mechanism that already exists.

## Entry criteria

- [x] M33 T33.2 merged — history, remarks and labels are all permission-gated surfaces.
- [x] **Owner decision on the tracked-model set** — answered below (D37.1).
- [x] Owner approves this breakdown.

## Decisions taken, 2026-08-28

Answered before any code, so a session meets no unanswered question. Two of these are legal rather
than technical and are cited rather than asserted.

### D37.1 — Five models are tracked at launch, and the set is a registry

`User`, `Order`, `Entry`, the role grants (`RoleAssignment`, `RoleCapability`) and `Setting`. Nothing
else, until somebody asks for it by name.

This is the document's own suggested minimum and there is no better answer available: the surveyed
designs agree there is **no universal rule** — you track "data that can be deleted or modified"
where an alteration has to be answerable, and which data that is, is a property of the product. What
makes the minimum safe is the direction of the mistake: **adding a model later is one entry; removing
one after it has grown the largest table in the system is a migration over millions of rows.**

The set is a **registry**, in the shape `personal-data.ts` and `TRANSLATABLE` already use — one entry
per tracked model, carrying its reason. Two meta-rules make it answerable rather than hoped for:

- every tracked model declares a retention class (T37.5a), so nothing is tracked without an answer
  to "for how long";
- every tracked model declares its sensitive fields (T37.1c), so nothing is captured before somebody
  decided whether it may be read back.

A model that appears in the registry with neither fails the suite.

### D37.2 — An operator's remark about a customer IS that customer's personal data, and is exported as a summary

This is the legal question the document flagged, and it has an answer.

**It is personal data.** In **Nowak (C-434/16, CJEU, 20 December 2017)** the Court held that a
candidate's exam script _and the examiner's comments on it_ are the candidate's personal data —
subjective opinions written _about_ a person by an assessor are still that person's data. The
commentary on that ruling is blunt about the consequence: **blanket exemptions for "internal notes"
do not exist.** A remark an operator writes about a customer is the same shape as an examiner's
comment.

**But the copy is bounded.** Article 15(4) says the right to obtain a copy "shall not adversely
affect the rights and freedoms of others", and Recital 63 is the basis on which third-party data is
redacted from an access response. Nowak also draws the line that matters here: the right is to the
**data**, not to the **document** — a controller need not hand over the artifact.

So the decision, and it maps onto a value `personal-data.ts` already has:

> `Remark` → **`export: "summary"`**. The remark's **body and date are exported**; the **author's
> identity is not**. The body is data about the requester and is theirs. The operator is a third
> party whose identity is not necessary for the requester to verify that processing was lawful,
> which is what Recital 63 says the right is for.

Recorded on the map with that reason, so nobody re-derives it — and so a future reviewer can see
exactly which half of the decision came from Nowak and which from Article 15(4).

> ⚖️ This is a defensible default, not legal advice. If the instance has counsel, this is the one
> decision in the milestone worth confirming with them; the map records the reason precisely so the
> question can be asked in one sentence.

### D37.3 — `AuditLog` keeps its guarantee; `ChangeRecord` is a separate table

`AuditLog` was built to hold ids and never values, and that is a promise this milestone must not
quietly withdraw. A field-level history holds values by definition, so it gets its **own** table with
its own sensitivity classification — the separate-history-table design, which the surveyed
approaches call the cleaner one precisely because it keeps the live contract clean.

**T37.2a therefore reads both and merges neither.** The timeline is a projection over `AuditLog`,
`ChangeRecord`, `OrderEvent` and `OrderTransition` — a reader, not a migration. Merging them would
mean rewriting the one record whose value is that nobody can edit it.

### D37.4 — The order workflow is adapted, never migrated

Confirmed as the document asks. `OrderEvent` and `OrderTransition` keep their tables, their writers
and their tests; T37.2a teaches the timeline to read them. Rewriting the most business-critical path
to fit a general shape is a large unrequested risk, and the general shape has not yet earned it.

## Exit criteria — the milestone DoD

1. A field-level change history exists over declared models, with an actor on every row and changes
   from one save grouped into one batch.
2. A timeline generalised from the order workflow serves any record, with confirmable attributed nodes.
3. Internal remarks exist and are **structurally** excluded from customer-facing payloads.
4. Labels apply across entity types, filterable in admin search and saved views.
5. A written retention policy states which tables may be purged and which may not, and every purge job
   is registered in one place.
6. Green gate on every commit; no AI trace.

## Task dependency order

```
T37.5a (the policy — written FIRST, because T37.1 adds the biggest table)
   └─→ T37.1a ─→ T37.1b ─→ T37.1c ─→ T37.1d
                    │
                    ├─→ T37.2a ─→ T37.2b
                    ├─→ T37.3a ─→ T37.3b
                    └─→ T37.4a ─→ T37.4b
                                     └─→ T37.5b
```

## Effort roll-up

| Group                           | Sub-tasks | Effort |
| ------------------------------- | --------- | ------ |
| T37.5a retention policy (first) | 1         | S      |
| T37.1 change history            | 4         | L      |
| T37.2 timeline                  | 2         | M      |
| T37.3 remarks                   | 2         | S      |
| T37.4 labels                    | 2         | M      |
| T37.5b purge registry           | 1         | M      |
| **Total**                       | **12**    | **L**  |

---

### T37.5a — The retention policy, written first `effort:S` · deps: none

**Goal / why:** T37.1 is about to add the largest table in the system. Deciding retention _after_ that
lands is how a database fills up. This is deliberately sequenced first.

**Personas:** 🗄️ Data · ⚙️ DevOps · 🔒 Security · 📚 Docs

**Current state:** Retention exists in scattered implicit forms — OTP tokens expire, refresh tokens
rotate, download grants have a TTL, notification deliveries accumulate, `LoginAttempt` rows
accumulate, `gated_download_ttl_hours` exists. There is **no policy** stating which tables may be
purged and no single place a purge job is registered, so the next person adding a cleanup job has
nothing to check themselves against.

**Target state:** `docs/retention.md` classifying every table as **retained domain data** (never
purged — orders, invoices, ledger entries, content) or **purgeable log** (with a default window and
whether it is configurable), plus the legal note where one applies.

**Affected files (likely):** `docs/retention.md` (new), `.claude/skills/architecture/SKILL.md`.

**Sub-tasks:**

- [ ] Classify every Prisma model into retained / purgeable, with a reason for each purgeable one.
- [ ] Record the default window per purgeable class and whether an operator may change it.
- [ ] Note where a legal floor overrides an operator's choice (fiscal records, consent evidence).
- [ ] Encode the classification as a constant a test can assert against.

**Acceptance Criteria (AC):**

1. Given the policy, then **every** Prisma model appears in exactly one class.
2. Given a new model added later without a classification, then a test fails naming it.
3. Given a retained class, then no purge job may target it — asserted by T37.5b's registry guard.
4. Given a purgeable class with a legal floor, then the floor is recorded and an operator cannot
   configure below it.
5. Given the existing implicit retentions (OTP, refresh tokens, download grants, login attempts),
   then each is represented in the policy rather than left undocumented.

**Definition of Done (DoD):**

- [ ] All ACs verified; the classification is a committed constant, not prose
- [ ] Linked from the `architecture` skill
- [ ] Green gate; no AI trace

**Test notes:** the "every model classified" test is what keeps this true as the schema grows — the
same device T33.5a uses for org scoping.

**Risks / edge cases:** classifying a retained table as purgeable is a data-loss bug with a delay
fuse. Default to retained; purgeable is the explicit choice.

---

### T37.1a — The ChangeRecord model `effort:M` · deps: T37.5a

**Goal / why:** The table itself, with the two things the precedent got wrong fixed: an actor on every
row, and structured rather than serialized changes.

**Personas:** 🗄️ Data · 🔒 Security

**Current state:** `AuditLog` holds `actorId`, `action`, `targetType`, `targetId` and a small
`metadata` JSON, and its own comment says it holds ids only, never PII — so it deliberately does not
carry values. `src/services/audit/audit.service.ts` covers **admin actions only**.

**Target state:** `ChangeRecord(batchId, targetType, targetId, actorId, actorKind, occurredAt)` +
`ChangeField(changeRecordId, field, oldValue, newValue)`. `actorId` is **required** — a system actor is
a named sentinel, never null. Batch groups one save.

**Affected files (likely):** `prisma/schema.prisma` + migration, new `src/services/history/`.

**Sub-tasks:**

- [ ] Both models; indexes on `(targetType, targetId, occurredAt)` and on `batchId`.
- [ ] `actorKind`: admin · customer · system · impersonated (carrying both identities, per M34 T34.1d).
- [ ] Value storage that is structured and queryable, not a blob.
- [ ] Partitioning or an index strategy suitable for the largest table in the system.

**Acceptance Criteria (AC):**

1. Given any change record, then it has an actor — a null actor is impossible at the database level.
2. Given a save changing six fields, then one batch with six field rows is written, not six batches.
3. Given a record written during impersonation, then it carries both the customer and the operator.
4. Given the history of one record, then it is retrievable by a single indexed query, asserted by the
   query plan.
5. Given a value that is PII, then the documented handling applies (T37.1c) — the model does not
   silently store everything.
6. Given the table, then its growth characteristics are recorded and it appears in the T37.5a policy.

**Definition of Done (DoD):**

- [ ] All ACs verified; query plan recorded
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC1 is a schema-level assertion, not a service one.

**Risks / edge cases:** this becomes the biggest table. The index strategy is a design decision, not
an afterthought.

---

### T37.1b — Declared tracking and the capture hook `effort:L` · deps: T37.1a

**Goal / why:** Capture changes automatically for **declared** models, so a new endpoint cannot forget
— and so tracking everything (the way to make this table unusable) is not the default.

**Personas:** 🗄️ Data · 👨‍💻 DX · 🔒 Security

**Current state:** No general capture exists. `EntryVersion` snapshots content entries on save.

**Target state:** A registry declaring which models are tracked and which of their fields; a capture
point in the repository/service layer producing one batch per logical save.

**Affected files (likely):** new `src/services/history/registry.ts`, `src/database/prisma.ts`
(extension), the tracked repositories.

**Sub-tasks:**

- [ ] Registry in the house pattern: model → tracked fields, with an explicit exclude list.
- [ ] Capture producing old/new pairs, skipping unchanged fields.
- [ ] Batch correlation across one request.
- [ ] Owner decision recorded: the initial tracked-model set.

**Acceptance Criteria (AC):**

1. Given a tracked model updated, then only the fields that actually changed are recorded.
2. Given an untracked model, then nothing is written — tracking is opt-in.
3. Given one request updating a parent and its children, then they share one batch.
4. Given a field on the exclude list (a hash, a token), then its value is **never** written, asserted
   by a negative test per excluded field.
5. Given a tracked model with no actor in context (a worker), then the system sentinel is used, not null.
6. Given a bulk action over 500 rows, then history is written without the request timing out —
   measured, not assumed.

**Acceptance Criteria (AC) — added 2026-08-28 (D37.1):**

6. Given the tracked-model registry, then it contains exactly `User`, `Order`, `Entry`,
   `RoleAssignment`, `RoleCapability` and `Setting` at launch, each with its reason — the shape
   `personal-data.ts` uses.
7. Given a model in the registry, then it declares a retention class (T37.5a) **and** its sensitive
   fields (T37.1c), or the suite fails naming it. Nothing is captured before somebody decided how
   long it lives and whether it may be read back.

**Definition of Done (DoD):**

- [ ] All ACs verified; the excluded-field negatives present
- [ ] Perf record for a bulk action before/after
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC4 matters most — a history that records a password hash change including the hash is
a new disclosure surface.

**Risks / edge cases:** AC6 is the practical risk. History on a bulk path can double its cost.

---

### T37.1c — Sensitive values and the read surface `effort:M` · deps: T37.1b

**Goal / why:** A history of values is a new place PII lives. `AuditLog` deliberately avoided that;
this milestone deliberately does not, so the handling must be explicit.

**Personas:** 🔒 Security · 🌍 i18n · 🎨 Admin experience

**Current state:** `AuditLog`'s comment states it holds ids only, never PII — the standing decision
this task revisits.

**Target state:** Per-field sensitivity classification: recorded in full, recorded as "changed" with
no values, or not recorded. Plus `GET /admin/<resource>/:id/history`, permission-gated, with **human
field labels from M35 T35.3 metadata** and localised.

**Affected files (likely):** `src/services/history/`, `src/routes/admin/`, `src/services/fields/metadata.ts`.

**Sub-tasks:**

- [ ] Sensitivity classification per tracked field, defaulting to "changed only".
- [ ] The read endpoint, permission-gated per target type.
- [ ] Field labels from the metadata contract, localised.
- [ ] Include in the GDPR export where the subject is the user.

**Acceptance Criteria (AC):**

1. Given a field classified "changed only", then the record shows that it changed and **no values**.
2. Given a field classified "not recorded", then no row exists for it at all.
3. Given the read endpoint, then it requires a permission on the target type — reading an order's
   history is not implied by reading a content entry's.
4. Given `?locale=fa`, then field labels are Farsi via the metadata contract, not a second label source.
5. Given a GDPR export, then the subject's own history is included.
6. Given the default classification, then it is the **conservative** one — a field is "changed only"
   until someone deliberately widens it.

**Definition of Done (DoD):**

- [ ] All ACs verified; AC6 asserted as the default
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC6 is the one that keeps this safe as new fields appear.

**Risks / edge cases:** a permissive default turns every new field into a disclosure. Default closed.

---

### T37.1d — Diff presentation and restore `effort:M` · deps: T37.1c

**Goal / why:** A history is only useful if it can be read and, where safe, acted on.

**Personas:** 🎨 Admin experience · 🗄️ Data

**Current state:** `EntryVersion` already supports rollback for content entries — the precedent.

**Target state:** A readable diff per batch, and a scoped restore for models where it is safe,
reusing the `EntryVersion` rollback semantics rather than inventing a second one.

**Affected files (likely):** `src/services/history/`, `src/services/content/entry-version.service.ts`.

**Sub-tasks:**

- [ ] Diff shaped for display: field label, old, new, by whom, when.
- [ ] Restore a single field or a whole batch, for declared-restorable models only.
- [ ] Restore is itself a tracked change.

**Acceptance Criteria (AC):**

1. Given a batch, then its diff renders each changed field with label, old and new.
2. Given a restore on a restorable model, then the values return and **the restore is recorded as a
   new change**, never as an erasure of history.
3. Given a non-restorable model, then restore is refused with a keyed 409.
4. Given a restore of a field whose value is "changed only", then it is refused — you cannot restore
   what was not recorded.
5. Given `EntryVersion`, then content restore keeps using it; this does not duplicate it.

**Definition of Done (DoD):**

- [ ] All ACs verified
- [ ] Green gate; no AI trace

**Test notes:** AC2 is the audit-integrity rule — history is append-only.

**Risks / edge cases:** restoring a value that a later change depended on can violate an invariant.
Restorable is a per-model decision, not a default.

---

### T37.2a — Generalise the timeline `effort:M` · deps: T37.1a

**Goal / why:** Orders already have exactly this and it works. Lift it so a product piece, a content
entry, a claim or a membership can record "this happened to it".

**Personas:** 🗄️ Data · 📊 Product

**Current state:** `OrderState`, `OrderTransition` and `OrderEvent` driven by the data-driven workflow
engine in `src/services/order/workflow/` with an effect registry — the model to generalise from.
`Case` has `CaseEvent`. Nothing else has anything.

**Target state:** `TimelineNode(targetType, targetId, kind, type, occurredAt, actorId, payload)` with
kinds **declared** per target type, mirroring Quark's `class`/`type` split.

**Affected files (likely):** `prisma/schema.prisma` + migration, new `src/services/timeline/`.

**Sub-tasks:**

- [ ] Model + indexes; a declared-kind registry per target type.
- [ ] Adapters so `OrderEvent` and `CaseEvent` read through the timeline without changing their tables.
- [ ] The read endpoint, permission-gated.

**Acceptance Criteria (AC):**

1. Given an undeclared node kind, then writing it is refused.
2. Given an order, then its existing events appear in the timeline and the order suites pass unmodified.
3. Given a record's timeline, then it is one indexed query ordered by `occurredAt`.
4. Given a node, then it carries its actor.
5. Given the generalisation, then `OrderEvent`/`OrderTransition` are **not** migrated away — the
   workflow engine keeps its own tables and the timeline reads them.

**Definition of Done (DoD):**

- [ ] All ACs verified; order suites unmodified
- [ ] Green gate; no AI trace

**Test notes:** AC5 is the scope guard — generalising must not destabilise the order workflow.

**Risks / edge cases:** rewriting the order workflow to fit a general timeline would be a large,
unrequested risk. Adapt, do not migrate.

---

### T37.2b — Confirmable nodes `effort:M` · deps: T37.2a

**Goal / why:** The `confirmed_at`/`confirmed_by` idea from `timeline_nodes`: some milestones are
claimed and then verified by someone, and both facts matter.

**Personas:** 📊 Product · 🔒 Security · 🔔 Notifications

**Current state:** Nothing has this. Case document review (M22 T22.4) is the closest analogue.

**Target state:** A node kind may be declared confirmable; confirming records who and when, is
permission-gated, and is itself auditable.

**Affected files (likely):** `src/services/timeline/`, `src/routes/admin/`.

**Sub-tasks:**

- [ ] `confirmedAt` / `confirmedById` and a confirm endpoint.
- [ ] Permission per target type; confirmation is not implied by write access.
- [ ] 🔔 Notify the subject when a node concerning them is confirmed, where a subject exists.

**Acceptance Criteria (AC):**

1. Given a confirmable node, when confirmed, then who and when are recorded and it cannot be
   re-confirmed silently.
2. Given a non-confirmable kind, then confirm is refused 409.
3. Given a caller without the confirm permission, then 403.
4. Given confirmation, then it is audited and the subject is notified in their locale where one exists.
5. Given an unconfirmed node, then it is distinguishable in the read shape — absence of confirmation
   is explicit, not inferred.

**Definition of Done (DoD):**

- [ ] All ACs verified; the notification asserted
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC5 keeps a client from rendering unconfirmed as confirmed.

**Risks / edge cases:** confirmation is a claim of responsibility; it must be as auditable as a
permission grant.

---

### T37.3a — Remarks `effort:S` · deps: T37.1a

**Goal / why:** A place for an operator to write something down against a record, instead of it living
in chat and being lost.

**Personas:** 🎨 Admin experience · 🔒 Security

**Current state:** Nothing general. Orders carry a customer-supplied note; cases have their event
stream.

**Target state:** `Remark(targetType, targetId, authorId, body, isPinned, threadRootId, parentId,
createdAt, updatedAt)`. `threadRootId` is Quark's `grand_id` — the denormalised thread root, so a
thread is one indexed query. **No contact columns**: identity comes from the author relation.

**Affected files (likely):** `prisma/schema.prisma` + migration, new `src/services/remarks/`,
`src/routes/admin/`.

**Sub-tasks:**

- [ ] Model with `threadRootId` denormalised on every row.
- [ ] CRUD, permission-gated per target type; edit/delete restricted to the author or a manager. _(Narrowed to the author alone by T30.76 AC4; the reasoning is on `loadOwn`, #1057.)_
- [ ] Pinning.

**Acceptance Criteria (AC):**

1. Given a threaded reply, then `threadRootId` points at the first remark and a whole thread is one
   indexed query.
2. Given a remark, then only its author or a holder of the manage permission may edit or delete it.
3. Given a pinned remark, then it sorts first regardless of age.
4. Given a target the caller cannot read, then its remarks are unreachable — 404, not 403.
5. Given the model, then it carries **no** contact fields — asserted by a schema test, so the
   precedent's accretion cannot repeat.

**Acceptance Criteria (AC) — added 2026-08-28 (D37.2):**

6. Given a customer's data export, then remarks written about them are included as **body and date**,
   and the author's identity is **not** — `personal-data.ts` classifies `Remark` as
   `export: "summary"` with the Nowak / Article 15(4) reason recorded.
7. Given the export, then a remark about a DIFFERENT customer never appears in it — asserted with two
   customers and a remark on each.

**Definition of Done (DoD):**

- [ ] All ACs verified, including the schema assertion
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC5 is a deliberate guard against a known failure mode; write it as a schema test.

**Risks / edge cases:** remarks about a customer are about a person. Retention and GDPR classification
must be decided in T37.5a, not here.

---

### T37.3b — Structural exclusion from customer payloads `effort:S` · deps: T37.3a

**Goal / why:** #55 is explicit that this is "enforced by a test that scans public payloads, not by
reviewer diligence". An internal remark leaking into a customer response is the whole risk.

**Personas:** 🔒 Security · 🧪 QA

**Current state:** N/A — but the `expectNoPii` helper from T30.6 is the working precedent for exactly
this kind of structural scan.

**Target state:** Remarks are unreachable from every customer-facing DTO, proved by a scanning test
in the shape of `expectNoPii`.

**Affected files (likely):** `test/helpers/contract.ts`, `test/endpoint/_meta/conventions.test.ts`.

**Sub-tasks:**

- [ ] Extend the contract helper with a remark-key scan.
- [ ] Apply across every public and `/me` endpoint's response.
- [ ] A fixture proving the scan fails when a remark leaks.

**Acceptance Criteria (AC):**

1. Given any public or `/me` response, then no remark field appears at any nesting depth.
2. Given a deliberately-leaking fixture, then the scan fails and names the path.
3. Given a new customer-facing endpoint, then it is covered without being added to a list.
4. Given an admin response, then remarks appear normally — the exclusion is customer-facing only.

**Definition of Done (DoD):**

- [ ] All ACs verified; the leaking fixture committed
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** reuse `expectNoPii`'s recursive walk rather than writing a second one.

**Risks / edge cases:** a hand-maintained endpoint list rots; AC3 requires the scan be automatic.

---

### T37.4a — Labels `effort:M` · deps: T37.1a

**Goal / why:** Internal operational marks across entity types — distinct from taxonomy, which is the
public content-facing vocabulary a visitor sees.

**Personas:** 🎨 Admin experience · 🗄️ Data

**Current state:** Nothing. `Taxonomy`/`Term`/`EntryTerm` is public and the wrong tool. `SavedView`
saves a filter but cannot mark a row.

**Target state:** `Label(key, name, colour, description, applicableOwnerTypes, sortOrder, parentId)`

- a polymorphic assignment join. Nesting and applicable-owner-types both come from the precedent.

**Affected files (likely):** `prisma/schema.prisma` + migration, new `src/services/labels/`,
`src/routes/admin/labels.routes.ts`.

**Sub-tasks:**

- [ ] Model + polymorphic join with a unique `(labelId, ownerType, ownerId)`.
- [ ] `applicableOwnerTypes` enforced on assignment.
- [ ] Optional nesting, capped.
- [ ] Admin CRUD via `describeCrud`.

**Acceptance Criteria (AC):**

1. Given a label not applicable to an owner type, then assigning it is refused 422.
2. Given a duplicate assignment, then it is idempotent, not an error.
3. Given a label deleted, then its assignments go with it and the operation is audited.
4. Given nesting beyond the cap, then the write is refused.
5. Given labels and taxonomy, then they are separate — a label never appears in a public content
   payload, asserted by the T37.3b scan.

**Definition of Done (DoD):**

- [ ] All ACs verified; AC5 covered by the existing scan
- [ ] Green gate; no AI trace

**Test notes:** AC5 reuses T37.3b's machinery — labels are internal for the same reason remarks are.

**Risks / edge cases:** labels drifting into public taxonomy is the conceptual failure; the scan is
what prevents it.

---

### T37.4b — Labels in search, filters and bulk `effort:M` · deps: T37.4a

**Goal / why:** A mark you cannot filter by is decoration.

**Personas:** 🎨 Admin experience · 🔒 Security

**Current state:** Admin search and saved views exist; bulk actions exist and are registry-driven.

**Target state:** Label as a filter in admin search and saved views; apply/remove as bulk actions.

**Affected files (likely):** `src/services/admin/admin-search/*`, `src/services/admin/admin-bulk/*`,
`src/services/admin/saved-views/*`.

**Sub-tasks:**

- [ ] Label filter in admin search, indexed.
- [ ] Saved views persist a label filter.
- [ ] Bulk apply/remove, scope-aware per M33 T33.3.

**Acceptance Criteria (AC):**

1. Given a label filter, then only labelled rows return and the count reflects it.
2. Given a bulk apply over rows the actor may not see, then it fails atomically per the M33 T33.3
   rule and no row is modified.
3. Given a saved view with a label filter, then it survives a reload.
4. Given the filter, then it uses an index, asserted by the query plan.
5. Given `labelsAdmins`-style restriction (see IDEA-37.5), then it is **out of scope here** and the
   filter shows every label the caller can read.

**Definition of Done (DoD):**

- [ ] All ACs verified; query plan recorded
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC2 reuses the M33 scope helper rather than re-implementing the check.

**Risks / edge cases:** bulk label application is the fastest way to modify many rows; it must be
scope-checked before it acts.

---

### T37.5b — The purge registry `effort:M` · deps: T37.4b, T37.5a

**Goal / why:** One place every purge job is registered, so the policy is enforced rather than
documented.

**Personas:** ⚙️ DevOps · 🗄️ Data · 🔒 Security

**Current state:** Purges are scattered — the M20 security-retention worker, notification-delivery
accumulation, download-grant TTLs — with no registry.

**Target state:** A registry of purge jobs, each naming its table, its window and its policy class;
a boot guard refusing a job that targets a retained table; existing purges migrated into it.

**Affected files (likely):** new `src/services/retention/registry.ts`, `src/lib/queue/queues.ts`,
`src/services/security/retention.worker.ts`.

**Sub-tasks:**

- [ ] Registry in the house pattern, with the T37.5a classification as its source.
- [ ] Boot guard: a job targeting a retained table fails the build.
- [ ] Migrate the existing purges into it.
- [ ] Operator-visible report of what was purged, when and how much.

**Acceptance Criteria (AC):**

1. Given a purge job targeting a retained table, then boot fails naming the job and the table.
2. Given a purge job, then its window comes from the policy, not a literal in the job.
3. Given the existing security-retention worker, then it runs through the registry with unchanged
   behaviour — its tests pass unmodified.
4. Given a purge run, then the counts are recorded and readable by an operator.
5. Given a legal floor, then an operator's configured window cannot go below it.
6. Given a table in the policy with no purge job, then it is reported as unpurged rather than silently
   growing.

**Definition of Done (DoD):**

- [ ] All ACs verified; existing worker tests unmodified
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC1 is the guard that makes the policy real.

**Risks / edge cases:** a purge job is a delete loop over production data. Boot-time refusal is the
right place to catch a mistargeted one.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-37.1 — "Who changed this field" reverse lookup:** given a field and a value, find every
  record where it was set. A support and forensics tool the history table can answer for free · target M43 · effort S.
- **IDEA-37.2 — Label visibility per operator:** Quark's `labels_admins` restricts which labels an
  operator may use. Useful once several teams share an instance · target M37 follow-up · effort S.
- **IDEA-37.3 — Remark mentions and notification:** `@`-mention an operator in a remark and notify
  them. The remark table already threads; this is the natural next step · target M41 · effort M.
- **IDEA-37.4 — Timeline as the customer-facing order tracker:** the timeline generalises what the
  order tracker already shows; one source for both · target M39 · effort M.
- **IDEA-37.5 — History-driven "unsaved changes" detection:** compare a draft against the last batch
  to warn an editor that someone else changed the record · target M46 · effort M.
- **IDEA-37.6 — Retention dry-run:** report what a purge _would_ delete before it runs. The safety
  device a delete-loop over production deserves · target M37 · effort S.
- **IDEA-37.7 — Archive rather than purge:** move purgeable rows to cold storage instead of deleting,
  where a legal floor and a size problem both apply · target M42 · effort L.

## Risks & open questions

1. **T37.1 adds the largest table in the system.** That is why T37.5a is sequenced first and why
   tracking is opt-in per model. The tracked-model set is an owner decision with a direct cost.
2. **This milestone deliberately reverses a standing decision.** `AuditLog` was built to hold ids and
   never values. A field-level history holds values by definition, so T37.1c's sensitivity
   classification is not a nicety — it is the control that keeps the reversal safe.
3. **Do not migrate the order workflow.** T37.2a adapts `OrderEvent`/`OrderTransition`; rewriting them
   to fit a general timeline is a large unrequested risk to the most business-critical path.
4. ~~**Open question:** which models are history-tracked at launch?~~ **Answered — the suggested
   five, as a registry (D37.1).** The direction of the mistake is what decides it: adding a model is
   one entry, removing one after it has grown the largest table in the system is a migration over
   millions of rows.
5. ~~**Open question:** are remarks part of the customer's GDPR export?~~ **Answered — yes, as a
   summary (D37.2).** Nowak (C-434/16) holds that an assessor's comments about a person are that
   person's data; Article 15(4) is why the author's identity stays out. Flagged for counsel to
   confirm, with the reason recorded precisely enough to ask in one sentence.
