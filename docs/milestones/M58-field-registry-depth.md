# Milestone M58 — Field Registry Depth (task breakdown)

**Status:** ✅ **DELIVERED, 2026-09-07.** All eight tasks shipped, one commit each, on
`fix/history-capture-and-m58`. T58.1 #194 · T58.2 #188 · T58.3 #192 · T58.4 #193 · T58.5 #191 ·
T58.6 #174 · T58.7 #175 · T58.8 (exit criterion 4, no issue).

**Deviations from this breakdown, each with its reason in the code and in the commit:**

- **T58.2 AC 4** — a hidden field's stored value is CLEARED, not retained. The recommendation was
  retention; the pair chosen instead is "a hidden field has no value", from which AC 3's refusal and
  AC 4's clearing are one rule rather than two decisions.
- **T58.2 / T58.3 surfaces** — conditional visibility landed on content and forms, and field-level
  permission on content. The others each already answer presence their own way
  (`ProfileFieldDefinition.involvedRoleIds`, `EntrySpec`'s hide lists) or have no siblings at all
  (a setting is validated one key at a time), and a second presence mechanism in a surface that has
  one is what T58.8 exists to remove.
- **T58.4** — a field set is APPLIED into the definitions that name it and re-applied when it
  changes, rather than resolved on every read: a content field definition is read by thirty-eight
  call sites, most of them synchronous, and a shape only some of them could expand is a second
  definition of the same field.
- **T58.4 AC 8** — a member may carry a CONDITION and deliberately not a PERMISSION; a member
  permission would need a second read gate that walked into items, which T58.3 AC 6 forbids.
- **T58.5** — the closed operation set is exactly D58.1's three (`concat`, `sum`, `coalesce`). **No
  requirement has yet been recorded that it could not express**; that list is what would promote the
  decision to JSONLogic.
- **T58.8** — one of the four capabilities is retired (conditional visibility). The other three are
  kept with the reason beside each: panel permission decides whether a SECTION exists beside a
  feature flag; a panel can vanish with its module and a tab cannot; and an option source is a list
  whose contents are a query, which a pure registry cannot hold (IDEA-58.2, the only one still
  open).

**Three defects found on the way, all of them M35's `group` widening being declared and not
reachable:** the request schema never gained `GROUP`; `readSpecKeyConfig` dropped `subFields`; and
`itemFieldSpecs` handed a member's stored type to the engine without `toRegistryKey`.
**One labelled break, and it is that first defect seen from outside.** Making `GROUP` reachable on
the spec surface widens a RESPONSE enum on nine spec-form endpoints, which
`response-property-enum-value-added` calls breaking however ordinary it is. The merge request
carries `breaking-change`; the reasoning and the exact enum are in `docs/api-versioning.md`. Worth
keeping: an unreachable declaration is invisible to every gate here, so the milestone that widens an
enum and forgets its request schema pays nothing and a later one pays the break.

**Round:** post-M42 programme, round B. Milestone id 459.
**Standing rules:** `docs/milestones/lane-contract.md`.

---

## Recap

**From:** M35 unified the field **types**. One registry, one engine, five surfaces
(`content · form · spec · setting · profile`), and a `validate` that is deliberately **pure** — no
I/O, no surface, no branch on where it is being used.

**To:** the registry learns the four things a field definition needs beyond its type — **when it is
shown**, **who may see and write it**, **what it is composed of**, and **when its value is derived
rather than entered** — plus the retirement mechanism M35 wanted and lacked.

**Effort:** L — 8 tasks, roughly 3 S · 3 M · 2 L.

**Depends on:** M35 (merged, `60f1242c`), M29 (the sale-rules panel registry — see below), M33
(capabilities), M34 (`ProfileFieldDefinition.groupKey`), M22 (`getProfileCompletion`, which T58.6
replaces).

**Needed by:** **M60 T60.10** (attachment metadata as a field-set) depends on T58.4 and cannot start
before it — see the cross-milestone note below. M31/M32 (the panel renders all of this).

---

## The thesis: this is the second half of M35, and the evidence is in the tree

M35's own recap says the system knew what a select field was in **five** places and reduced them to
one. It reduced the **types**. It did not reduce the **definitions**, and the sale-rules panel
registry — which M35 named as _"the closest existing model of definition as data"_ — still privately
carries four capabilities the unified registry never received:

| capability                 | where it already exists                                                                                                      | where it does not                                                                                                                             |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **conditional visibility** | `SaleFieldDependency { field, equals }` and `dependencySatisfied()` (`sale-rules/types.ts:52`, `sale-rules/registry.ts:174`) | `FieldSpec` has no equivalent                                                                                                                 |
| **permission**             | `panelPermitted()` and `DEFAULT_SALE_CAPABILITY = "settings:manage"` (`sale-rules/registry.ts:38`)                           | nothing on a field or a definition                                                                                                            |
| **grouping**               | panels, with an order                                                                                                        | `ProfileFieldDefinition.groupKey` exists **as a bare string** with the comment _"T34.5c makes it a tab"_ — no label, no order, no translation |
| **option sources**         | `SaleOptionsPort`, `optionsFor()`                                                                                            | `config` per definition, per surface                                                                                                          |

So **#188 is not "invent conditional visibility"**. It is _"promote the `dependsOn` that already
works in one registry into the one that serves five surfaces, and then retire the special case."_
That is exactly the shape of work M35 did, one level up, and it is why T58.8 exists: a milestone that
adds the capability without retiring the duplicate has produced a **sixth** place that knows what a
field is.

---

## Entry criteria

- [ ] Worktree provisioned; database and Redis allocated; harness green and naming this lane's
      database.
- [ ] Rebased onto `origin/main`; `prisma generate` + `migrate deploy` re-run.
- [x] **Q58.1 answered — see D58.1 below** (owner, 2026-09-04): a closed declarative calculator,
      not JSONLogic and not CEL. It blocked T58.5 only, and no longer blocks anything.
- [x] Owner approval of this breakdown — **given 2026-09-04**.

---

## Exit criteria (the milestone DoD)

1. Every task's ACs are covered by tests; every new guard verified against broken code, the break
   recorded in `docs/mr/<branch>.md`.
2. The **ten-command gate** green locally, each command unpiped with its own exit code read.
3. 🔴 **`validate` is still pure.** No field type gained I/O, a surface branch, or knowledge of its
   siblings. A structural test asserts it, because every task in this milestone is a temptation to
   break it and the whole registry rests on it.
4. 🔴 **Nothing added here lives in two registries at the end.** T58.8 is an exit criterion as much as
   a task: for each capability promoted, the sale-rules version is either deleted or reduced to a
   thin adapter over the shared one, and the merge request says which and why.
5. Every new model has walked the full registry checklist, including a **row factory** in
   `organization-leakage-matrix.test.ts` where `scopingColumns()` yields it.
6. 🔒 **Visibility is not permission**, and the distinction is asserted, not merely documented — see
   T58.2 AC 6 and T58.3 AC 1.
7. `en` and `fa` catalogues both carry every new message key; every new endpoint declares a
   rate-limit tier; every pinned count moved is reported with its old and new value.

---

## Research consulted before deciding

| finding                                                                                                                                                                                                                                                                                                              | what it changed here                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **CEL exists precisely because `eval()` on user input is unsafe**, and it is designed so a hostile expression cannot be slow or effectful — evaluation in nanoseconds to microseconds, no side effects. ([CEL codelab](https://codelabs.developers.google.com/codelabs/cel-go))                                      | **Q58.1.** A computed field is user-authored code running on our server. It is stated as a security question, not an ergonomics one. |
| **JSONLogic** evaluates rules expressed as JSON and is used in practice for exactly this pair — cross-field validation and computed values with `if/then/else`. ([json-logic](https://github.com/json-logic/datalogic-rs), [json-schema-form](https://github.com/remoteoss/json-schema-form/blob/main/CHANGELOG.md)) | Q58.1's option B. Serialises cleanly into an existing JSON `config`, which matters because a definition is data in this system.      |
| **JSON Schema's `if/then/else`** is the standard way conditional obligation is expressed in a schema, and the registry already serves `valueSchema` and `configSchema` fragments per type. ([JSON Schema tour](https://tour.json-schema.org/content/05-Conditional-Validation/04-if-then-keyword))                   | T58.2's shape: a condition on the **definition**, evaluated by the engine — never inside a type's `validate`.                        |

**And the finding that outranks all three:** this repository already has a working conditional-visibility
mechanism (`dependsOn`), deliberately minimal — one field, one `equals`, with an array comparison —
and it has survived contact with a real panel suite. **Start there, not at CEL.** The research above
is what to reach for _if_ a real requirement outgrows equality, and the milestone should record which
requirement did.

---

## D58.1 — the computed-field mechanism (Q58.1, answered)

**A closed, declarative calculator. No parser, no dependency, no executable string.**

Concretely: the shape `dependsOn` already uses, extended with a small fixed operation set over
references to sibling fields —

```
{ op: "concat",   args: [{ field: "first_name" }, " ", { field: "last_name" }] }
{ op: "sum",      args: [{ field: "lines.*.total" }] }
{ op: "coalesce", args: [{ field: "display_name" }, { field: "legal_name" }] }
```

Operations are a **closed union validated at definition write**, arguments are either a literal or a
field reference, and nesting is bounded. There is no string that is ever parsed as code.

**Why not JSONLogic or CEL, both of which are good:**

- 🔒 **A computed field is author-supplied logic running on our server.** `eval` and `new Function`
  are disqualified outright, and the two libraries are disqualified for a softer reason: each ships
  an **expression language** to an author who asked for a full name and a total. Power that nobody
  requested is attack surface and support load in equal measure.
- **The repository's own precedent is the argument.** `dependsOn` is deliberately one field and one
  `equals`, and it has survived a real panel suite in production shape without anyone needing more.
  M35's whole thesis is that a small declared mechanism used by five surfaces beats five capable
  ones.
- **The escalation is cheap and the reverse is not.** A closed operation set migrates into JSONLogic
  the day a requirement names something it cannot express — the definitions are data and the
  translation is mechanical. Going the other way means taking capability back from authors who have
  already used it.

**So the deliverable of T58.5 includes a written record of every requirement A could not express.**
That list, not an opinion, is what promotes this decision to option B.

## Task dependency order

```
T58.1 deprecate a field type (#194)   ── independent, cheapest, changes the type shape → do FIRST
T58.2 conditional visibility (#188)   ──┬─> T58.5 computed fields (#191)
T58.3 field-level permission (#192)   ──┤
T58.4 field sets (#193)               ──┘   ⚠️ M60 T60.10 blocks on this
T58.6 profile completeness (#174)     ── depends on T58.3 (a field you may not see must not count against you)
T58.7 groups as tabs (#175)           ── independent
T58.8 retire the sale-rules duplicate ── LAST, and it is exit criterion 4
```

**Effort roll-up:** T58.1 S · T58.2 M · T58.3 M · T58.4 L · T58.5 L · T58.6 S · T58.7 S · T58.8 M.

---

## ⚠️ Cross-milestone note — M60 depends on this

`docs/milestones/M60-media-depth-direct-uploads.md` **T60.10** ("attachment metadata from the item
field-set", #211) is written against "M35's field sets". **M35 shipped no field sets.** They are
#193, and they are T58.4 here. M60's own risk list already says to verify this before starting; this
is the verification, and the answer is that **T58.4 must land before M60 T60.10 can begin.** If the
two milestones run in parallel, that is a hard sequencing constraint for the coordinator, not a
preference.

---

### T58.1 — Deprecation on a field type (#194) `effort:S` · deps: none

**Goal / why:** the mechanism M35's own four-enum retirement wanted and lacked. Existing definitions
keep working; new ones are refused. It is first because it is small, because it changes
`FieldTypeDefinition`, and because every later task in this milestone will want to retire something.

**Personas:** 🏗️ Architecture · 🌐 API · 🛠️ DX

**Current state:** `FieldTypeDefinition` (`src/services/fields/types.ts:251`) has `key`, `label`,
`kind`, `strictness`, `onEmpty`, `valueSchema`, `configSchema?`, `controls?`, `needs?`,
`copyBehaviour`, `translatability`, `capabilities?`, `validate`. Nothing expresses retirement, so a
type is either present and usable or absent and breaking.

**Target state:** an optional `deprecated` carrying a **reason and a replacement**, surfaced by the
metadata contract; existing definitions validate exactly as before, new definitions naming a
deprecated type are refused.

**Affected files (likely):** `src/services/fields/types.ts`, `registry.ts`, `metadata.ts`,
`metadata.service.ts`, `surfaces.ts`, the four definition-writing services.

**Sub-tasks:**

- [ ] The field on the type definition, with a required reason — a deprecation with no reason is a
      flag nobody can act on.
- [ ] Refuse at **definition write**, on every surface, through one check.
- [ ] Surface it in the metadata contract so a panel can grey the option and say why.
- [ ] A structural test: a deprecated type still has a `validate` and still round-trips.

**Acceptance Criteria:**

1. **Given** a deprecated type and an **existing** definition using it, **then** reads, writes and
   validation behave exactly as before — asserted against a stored fixture, so "deprecated" can never
   quietly become "broken".
2. **Given** a **new** definition naming a deprecated type, **then** it is refused on every one of the
   five surfaces, with a message naming the replacement.
3. **Given** the metadata contract, **then** a deprecated type is present, marked, and carries its
   reason and replacement.
4. **Given** a deprecation with no replacement, **then** it is accepted and the reason says so —
   sometimes there is no successor and pretending otherwise is worse.
5. **Given** the refusal, **then** it goes through **one** check reached by all five surfaces — a
   structural test asserts no surface implements its own. Sabotage-verified.
6. **Given** `typesForSurface()`, **then** the caller can ask for usable types or all types, and the
   default is the one that cannot silently offer a retired type to an author.

**Definition of Done:**

- [ ] All ACs verified by tests
- [ ] AC 5 sabotage-verified
- [ ] Green gate; no AI trace

**Risks / edge cases:** the failure mode is AC 1 — a deprecation that also stops the type validating
turns a soft retirement into a data outage on every instance that used it.

---

### T58.2 — Conditional visibility, promoted (#188) `effort:M` · deps: T58.1

**Goal / why:** the most common form request, and the mechanism already exists one registry over. The
task is promotion and retirement, not invention.

**Personas:** 🎨 Product · 🏗️ Architecture · 🔒 Security · 🌐 API

**Current state:** `SaleFieldDependency { field: string; equals: SaleValue }` with
`dependencySatisfied(field, values)` (`sale-rules/registry.ts:174`), used only by the sale-rules
panels. `FieldSpec` has nothing.

**Target state:** `FieldSpec` carries an optional condition of the **same minimal shape**; the
**engine** evaluates it because the engine holds every sibling value and a type's `validate` must not
(exit criterion 3); and the metadata contract reports it so a panel can act on it without
re-deriving.

**Sub-tasks:**

- [ ] The condition on `FieldSpec`, validated at definition write (the controlling field must exist,
      and must not be the field itself).
- [ ] Engine evaluation, once per record, before per-field validation.
- [ ] The obligation rule: a hidden field's `required` does not apply.
- [ ] The value rule: what happens to a value already stored in a field that has become hidden.
- [ ] Cycle refusal at definition write.
- [ ] Metadata exposure.

**Acceptance Criteria:**

1. **Given** field B conditional on A equalling X, **then** with A = X, B is shown and validated
   normally.
2. **Given** A ≠ X, **then** B is hidden and **a missing B does not fail validation even when B is
   `required`** — the single most common bug in every implementation of this feature.
3. **Given** A ≠ X and a client that submits B anyway, **then** the contract's answer is one of
   _ignore_ or _refuse_, chosen, documented and tested. **Silently storing it is forbidden**, because
   the value then reappears the day A changes back.
4. **Given** A changes so that B becomes hidden, **then** what happens to B's stored value is stated
   and tested — retained, or cleared. Retention is recommended (an author toggling a checkbox twice
   should not lose their work), and either way it must be a decision.
5. **Given** a condition naming a field that does not exist, or naming itself, or forming a cycle
   across several fields, **then** the **definition** is refused at write time with a message naming
   the cycle. A cycle discovered at validation time is a request that hangs.
6. 🔒 **Given** a hidden field, **then** hiding is **presentation, not access control** — a
   structural note in the code and a test asserting that a hidden field's value is still returned to
   an actor entitled to read it. Anyone who needs the other behaviour needs T58.3, and conflating the
   two is how a "hidden" salary field ends up readable in the API.
7. **Given** the metadata contract, **then** the condition is reported so the panel evaluates the same
   rule the server does, from the same declaration.
8. **Given** a type's `validate`, **then** it has not changed and still receives no sibling values —
   exit criterion 3, asserted.

**Definition of Done:**

- [ ] All ACs verified by tests
- [ ] AC 2 and AC 6 are the two that make this correct rather than plausible; both sabotage-verified
- [ ] The condition shape is the **existing** `{ field, equals }` unless a stated requirement forced
      more — and if it did, the requirement is named in the merge request
- [ ] Green gate; no AI trace

**Test notes:** AC 2 fails on every naive implementation that evaluates `required` before visibility.
Write it first.

**Risks / edge cases:** the pressure to generalise to a full expression language arrives immediately.
`dependsOn` has survived a real panel suite with equality alone; **do not widen it without a
requirement to point at.**

---

### T58.3 — Field-level permission (#192) `effort:M` · deps: T58.1

**Goal / why:** M35 made this cheap — the metadata already knows every field. And it is the answer to
the question T58.2 must refuse to answer: _who may see this_, as opposed to _when is it shown_.

**Personas:** 🔒 Security · 🏗️ Architecture · 🌐 API

**Current state:** permission is per **resource**, through `requirePermission`. The sale-rules
registry has a per-**panel** capability (`DEFAULT_SALE_CAPABILITY`, `panelPermitted()`); nothing is
per field.

**Target state:** a definition may name a capability required to **read** its value and one to
**write** it, defaulting to the resource's own. Enforcement is in the engine and in the serialiser,
in one place each.

**Sub-tasks:**

- [ ] Read and write capability on the definition, validated against the capability registry at write
      time — a permission nothing grants is #691's defect, and it must not be reproducible here.
- [ ] Read enforcement at serialisation.
- [ ] Write enforcement in the engine.
- [ ] The partial-update rule.
- [ ] Metadata reports what **this actor** may do, never the full matrix.

**Acceptance Criteria:**

1. 🔒 **Given** a field with a read capability the actor lacks, **then** the field is **absent** from
   the response — and absent identically to a field that does not exist, so its presence cannot be
   inferred. This is the AC that distinguishes T58.3 from T58.2.
2. 🔒 **Given** a field with a write capability the actor lacks, **then** a write **containing** it is
   refused; a write **omitting** it succeeds and leaves the stored value untouched. **Silently
   dropping a submitted value is forbidden** — that is a lost update the caller believes succeeded.
3. 🔴 **Given** a partial update from an actor who cannot read a field, **then** the unreadable field's
   stored value survives. An actor who fetches, edits and puts back a record must not erase what they
   were never shown — the classic field-permission data-loss bug.
4. **Given** the metadata contract, **then** it reports this actor's rights, and **never** enumerates
   which capability would grant them — that is an information leak about the permission model.
5. 🔒 **Given** a definition naming a capability no grant expands to, **then** the definition write is
   refused. A field nobody can read is indistinguishable from a broken one, and #691 is what that
   costs.
6. **Given** enforcement, **then** it lives in exactly one place per direction — asserted
   structurally, and sabotage-verified by removing each and watching a test name the leak.
7. **Given** an export bundle and a data-subject export, **then** field permission does **not** hide a
   person's own data from them — a decision, stated, and tested. Operator permission and subject
   access are different questions.
8. **Given** the list contract, **then** a field the actor cannot read cannot be sorted or filtered on
   — otherwise its value is recoverable by binary search, which is the same leak with more steps.

**Definition of Done:**

- [ ] All ACs verified by tests
- [ ] AC 3 and AC 8 present — both are the ones that are usually missing
- [ ] 🔒 AC 1, 2, 3, 4, 5 and 8 reviewed together as the security surface of this task
- [ ] Green gate; no AI trace

**Test notes:** AC 8 is the leak nobody writes a test for. A filter on an unreadable field turns
"absent" into "recoverable in 30 requests".

**Risks / edge cases:** this task can silently delete data (AC 3) and silently disclose it (AC 8).
It is `effort:M` only because the registry makes the mechanism cheap; the ACs are why it is not S.

---

### T58.4 — Field sets: define "address" once (#193) `effort:L` · deps: T58.1 · **blocks M60 T60.10**

**Goal / why:** an address, a contact, a photographer credit — each is a shape used by content, forms,
profiles and (M60) attachments. Today each surface re-declares it, so the four drift.

**Personas:** 🏗️ Architecture · 🎨 Product · 🏷️ White-label

**Current state:** no field set exists anywhere in `src/services/fields/`. Each surface holds its own
definitions; `SURFACE_TYPES` (`surfaces.ts:22`) constrains which **types** a surface accepts, not
which **compositions**.

**Target state:** a named, versionable set of field specs, referenceable from any surface that
accepts its member types, expanded by the engine.

**Sub-tasks:**

- [ ] The model and its migration, plus the five registries.
- [ ] Expansion at definition-resolution time, not at validation time.
- [ ] Surface compatibility: a set is usable on a surface only if every member type is.
- [ ] The change rule: what happens to stored data when a set gains, loses or retypes a member.
- [ ] Namespacing of member keys inside the owner's value bag.
- [ ] Metadata exposure of the expansion.

**Acceptance Criteria:**

1. **Given** a set used by two surfaces, **then** both validate identically — asserted by running the
   same value through both and comparing the result, not by reading the code.
2. **Given** a set containing a type a surface does not accept, **then** referencing it **from that
   surface** is refused at definition write, naming the member and the type.
3. 🔴 **Given** a set that gains a member, **then** existing stored values remain valid and the new
   member is absent-but-optional. **Given** a set that loses one, **then** stored values for the
   removed member are retained and unreachable, or deleted — stated, tested, and the same answer
   everywhere.
4. 🔴 **Given** a member whose **type changes**, **then** the change is either refused or migrated;
   a silent reinterpretation of stored bytes is forbidden.
5. **Given** two sets used by one owner, **then** member keys cannot collide — namespaced, and a
   collision is refused at definition write with both sources named.
6. **Given** the metadata contract, **then** a consumer can see both the set and its expansion, so a
   panel can group the fields without re-fetching.
7. 🔒 **Given** a member classified as personal data, **then** the classification travels with the
   member wherever the set is used — export and erasure reach it on every surface, asserted on at
   least two.
8. **Given** T58.2 and T58.3, **then** a member may carry a condition and a capability, and they
   compose with the owner's — with the composition rule (most restrictive wins) stated and tested.

**Definition of Done:**

- [ ] All ACs verified by tests
- [ ] AC 3 and AC 4 are the migration story and must be written before any code
- [ ] 🔒 AC 7 present, with the classification recorded in `personal-data.ts`
- [ ] The merge request states that **M60 T60.10 is now unblocked**, and names it
- [ ] Green gate; no AI trace

**Risks / edge cases:** L because of AC 3 and AC 4. A field set is a schema, and every schema
eventually changes; a milestone that ships the composition without the evolution rule ships a
migration problem to whoever changes the first set.

---

### T58.5 — Computed fields (#191) `effort:L` · deps: T58.2, Q58.1

**Goal / why:** a full name from two parts, a total from lines. It recurs in every CMS, and it is the
task in this milestone that can most easily introduce remote code execution.

**Personas:** 🔒 Security · 🏗️ Architecture · 🎨 Product

**Current state:** nothing computes. `validate` is pure and per-field; an expression over siblings is
by construction outside it.

**Target state:** a definition may declare its value **derived**; the engine computes it after
validating the inputs; the stored value is always the computed one.

**Sub-tasks:**

- [ ] The expression mechanism, per Q58.1.
- [ ] Engine evaluation after input validation and after visibility (T58.2).
- [ ] The write rule for a computed field.
- [ ] Dependency graph, cycle refusal, and bounded depth.
- [ ] Recomputation when an input changes, including through a set (T58.4).
- [ ] Metadata marks the field computed and non-writable.

**Acceptance Criteria:**

1. 🔒 **Given** any authored expression, **then** it cannot perform I/O, cannot reach the process,
   cannot loop unboundedly and cannot exceed a stated time budget. Asserted with hostile expressions,
   including a deeply nested one and one that references itself.
2. 🔒 **Given** a client that submits a value for a computed field, **then** it is **refused, never
   trusted** — and a test submits a plausible-but-wrong total and asserts the stored value is the
   computed one.
3. **Given** an input that changes, **then** the computed value is recomputed on write. Whether
   historical rows are backfilled is stated; recommendation is **no** — a stored computed value is a
   record of what was true then.
4. **Given** a cycle among computed fields, **then** the **definition** is refused at write time,
   naming the cycle.
5. **Given** an input that is hidden (T58.2) or unreadable (T58.3), **then** the behaviour is stated
   and tested. 🔒 **A computed field must not become an oracle for a field the actor may not read** —
   the composition of T58.3 and T58.5, and the most subtle leak in the milestone.
6. **Given** an expression over a missing or null input, **then** the result is defined, not an
   exception, and the definition declares what it is.
7. **Given** a type error in an expression (summing a text field), **then** it is caught at
   **definition write**, not at record write.
8. **Given** the metadata contract, **then** the field is marked computed with its inputs, so a panel
   renders it read-only without guessing.

**Definition of Done:**

- [ ] All ACs verified by tests
- [ ] 🔒 AC 1, 2 and 5 are the security surface and each is sabotage-verified
- [ ] Q58.1's answer recorded here with its reason; if a dependency was added, its licence, size and
      maintenance state are in the merge request
- [ ] Green gate; no AI trace

**Test notes:** AC 5 needs a test that is easy to skip: an actor who cannot read `salary` reading a
computed `salary_band`. If the band is computed from the salary, the actor now knows the salary to
within a band. State the rule and enforce it.

**Risks / edge cases:** this is the highest-risk task in the milestone. `eval`, `new Function`, a
template engine with expression support, or any library that reaches the prototype chain are all
disqualified regardless of convenience.

---

### T58.6 — Profile completeness from the registry (#174) `effort:S` · deps: T58.3

**Goal / why:** `getProfileCompletion` (`src/services/case/me-dashboard.service.ts:88`) is four
hardcoded booleans — `firstName`, `lastName`, `email`, and **whether the user has a case**. The
registry knows every profile field and which are required; the hardcoded version cannot follow a
white-label instance that defines its own.

**Personas:** 🎨 Product · 🏷️ White-label

**Current state:** the four signals above, served by `GET /me/profile-completion`
(`src/routes/account/me-dashboard.routes.ts:120`) and by the `/dashboard` composite (`:138`).

**Target state:** completeness computed from active `ProfileFieldDefinition` rows — required fields,
weighted or unweighted — with the shape of the response unchanged.

**Acceptance Criteria:**

1. **Given** an instance that defines its own profile fields, **then** completeness reflects them
   without a code change.
2. **Given** the response, **then** its shape is unchanged (`{ percent }`), so no consumer breaks; if
   more is added it is **additive**.
3. 🔒 **Given** a field the actor may not read (T58.3), **then** it does not count against them —
   otherwise the percentage is an oracle for a field's existence and emptiness.
4. **Given** a field hidden by a condition (T58.2), **then** it is excluded from the denominator —
   a field the user cannot fill must not make 100% unreachable.
5. **Given** no required fields, **then** the answer is 100 and not a division by zero.
6. **Given** the old "has a case" signal, **then** its removal is a **stated decision** — it is not a
   profile field and it silently caps a complete profile at 75%.

**Definition of Done:**

- [ ] All ACs verified by tests
- [ ] AC 6's decision recorded; if the signal is kept, it is kept as a named, declared component
- [ ] Green gate; no AI trace

**Risks / edge cases:** AC 4 is the one that turns this from a refactor into a fix: with conditional
fields in the registry, a naive denominator makes 100% unreachable for most users.

---

### T58.7 — Field groups as tabs (#175) `effort:S` · deps: none

**Goal / why:** `ProfileFieldDefinition.groupKey` already exists, with a comment that says
_"T34.5c makes it a tab"_. It is a bare nullable string: no label, no order, no translation. A panel
cannot render a tab from it without inventing all three.

**Personas:** 🎨 Product · 🌍 i18n · 🏷️ White-label

**Target state:** a group is addressable, ordered and **translatable**, and the metadata contract
serves the grouping so the panel renders it without a second source.

**Acceptance Criteria:**

1. **Given** groups, **then** each has a stable key, a message key for its label, and an order; the
   metadata contract serves all three.
2. **Given** a field with no group, **then** it renders in a declared default group, not in an
   accidental `null` bucket whose position depends on sort stability.
3. 🌍 **Given** a locale, **then** the group label resolves through the existing i18n path — not a
   second one, and `en` and `fa` both carry every key.
4. **Given** two groups with the same order, **then** the tie is broken by a stable, declared rule —
   an untied sort is not a total order, and this is a list users will notice reordering itself.
5. **Given** the grouping, **then** it composes with T58.2 and T58.3: a group whose every field is
   hidden or unreadable is not offered as an empty tab.

**Definition of Done:**

- [ ] All ACs verified by tests
- [ ] AC 4 present — the repository has paid for untied sorts twice (#696, #697)
- [ ] Green gate; no AI trace

---

### T58.8 — Retire the duplicate (exit criterion 4) `effort:M` · deps: all

**Goal / why:** M58 promotes four capabilities the sale-rules registry already had. A milestone that
adds them and leaves the originals has produced a **sixth** place that knows what a field is, which
is precisely the condition M35 existed to end.

**Personas:** 🏗️ Architecture · 🛠️ DX

**Target state:** for each promoted capability, the sale-rules version is deleted or reduced to a thin
adapter over the shared one, with a **stated reason per capability**.

**Acceptance Criteria:**

1. **Given** `dependencySatisfied`, **then** it is either removed or delegates to the shared evaluator
   — asserted by a test that feeds both the same inputs and compares, before the removal.
2. **Given** `panelPermitted` and `DEFAULT_SALE_CAPABILITY`, **then** the same, or a written reason
   why panel-level permission is a different question from field-level permission.
3. **Given** the sale-rules panel suite, **then** it passes unchanged — the behaviour is what is
   preserved, not the implementation.
4. **Given** a capability that is **deliberately not** retired, **then** the reason is in the code
   beside it, naming the shared mechanism and saying what it cannot express.
5. **Given** the registry count, **then** the merge request states how many places now know what a
   field definition is, and it is fewer than before.

**Definition of Done:**

- [ ] All ACs verified by tests
- [ ] AC 3 verified against the existing `panel-suite.test.ts` with no edits to it
- [ ] Green gate; no AI trace

**Risks / edge cases:** the temptation is to skip this task when the milestone runs long. Exit
criterion 4 exists so that skipping it is visible rather than quiet.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-58.1 — Definition versioning.** T58.4 AC 3 and AC 4 will surface it: sets and definitions
  evolve, and today a change is applied in place with stored data left to cope. A versioned
  definition with a stated migration is the honest answer, and it is a milestone. · effort L
- **IDEA-58.2 — Option sources in the unified registry.** The fourth sale-rules capability
  (`SaleOptionsPort`, `optionsFor`) is deliberately **not** promoted here; it needs I/O and the
  registry is pure. It deserves its own design. · effort M
- **IDEA-58.3 — Conditional visibility beyond equality.** Only when a real requirement names it, per
  T58.2's DoD. Recording the requirement is the deliverable. · effort M
- **IDEA-58.4 — Field-level audit.** Once T58.3 exists, "who changed this field" is answerable and
  `history/registry.ts` is next door. · effort M
- **IDEA-58.5 — Completeness as a notification trigger.** T58.6 makes completeness real data; "your
  profile is 60% complete" is a reminder the notifications engine can already send. · effort S

---

## Risks & open questions

1. ✅ **Q58.1 — answered 2026-09-04: option A, a tiny declarative calculator.** Recorded as **D58.1**
   below. JSONLogic and CEL were both considered and are the documented escalation path, in that
   order, and neither is taken until a written requirement names something A cannot express.
2. 🔴 **T58.4 blocks M60 T60.10.** If both milestones run, the coordinator sequences them. Stated in
   both documents.
3. 🟡 **T58.3 and T58.5 compose into an oracle** (T58.5 AC 5). If T58.5 is deferred, that risk goes
   with it; if both ship, that AC is not optional.
4. 🟡 **Purity is under pressure from three tasks at once.** Visibility, computation and option
   sources all want a type to see its siblings or the database. Exit criterion 3 exists because the
   registry's value is entirely in that constraint, and it will be argued against during the work.
5. **The panel is the consumer and it does not exist yet** (M31/M32). Everything here is served
   through the metadata contract, so the risk is designing for an imagined renderer. Mitigation:
   every metadata addition in this milestone must be justified by a rule the **server** enforces, so
   it is never only a hint.
