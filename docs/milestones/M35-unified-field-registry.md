# Milestone M35 — Unified Field Registry (task breakdown)

> Status: **COMPLETE AND MERGED** (`60f1242c`, 2026-08-27). All fourteen sub-tasks shipped. This
> line said "NOT merged" for six days after the merge commit landed, and the milestone's sixteen
> issues stayed open behind it until the 2026-09-02 audit — which is how a tracker comes to claim a
> shipped milestone is the only unbuilt one left.
> One registry, one engine, five surfaces. The four validators are adapters; a parity baseline taken
> before the port holds them to what they used to do, except at the changes recorded in
> `docs/field-registry.md`. Profile fields are the fifth surface and were built entirely on the
> registry, which is what proves it shared. One MR at the end — that is the remaining step.
>
> Issues #44–#46 are the **product scope** and stay as written. This document is the **engineering
> cut**, numbered `T35.<n><letter>`.
>
> **The 2026-08-27 review changed four things.** Read `## Review, 2026-08-27` below before picking
> up any sub-task: the milestone gained three sub-tasks it did not know about, one whole group is
> partly built already, and two of its file paths do not exist.

## Recap — goal (from → to)

- **From:** the system knows what a "select field" is in **five** separate places — four enums with
  four vocabularies, four validators, four option shapes, plus the newer sale-rules panel registry.
  A phone field cannot be used in content; a reference field cannot be used in a form.
- **To:** one registry. A field type is declared once and content types, forms, spec sheets, settings
  panels, profile fields and page blocks all draw from it. Adding a field type makes it available
  everywhere at once.

**Effort:** L. **Deps:** M25 (contract), M29 (the sale-rules panel registry is the closest existing
model of "definition as data"). **Needed by:** M34 T34.5, M36 T36.1, M46, M31/M32.

## The four vocabularies, measured

Read from `prisma/schema.prisma` rather than recalled. **21 distinct types across four enums**, with
near-total overlap at the simple end and no sharing at all at the rich end.

| Type                                                              | Content (16) | Form (11) | Spec (6) | Setting (9) |
| ----------------------------------------------------------------- | :----------: | :-------: | :------: | :---------: |
| TEXT                                                              |      ✓       |     ✓     |    ✓     |      ✓      |
| TEXTAREA                                                          |      ✓       |     ✓     |    ✓     |      ✓      |
| NUMBER                                                            |      ✓       |     ✓     |    ✓     |      ✓      |
| SELECT                                                            |      ✓       |     ✓     |    ✓     |      ✓      |
| BOOLEAN                                                           |      ✓       |     —     |    ✓     |      ✓      |
| MULTISELECT                                                       |      ✓       |     ✓     |    ✓     |      —      |
| DATE                                                              |      ✓       |     ✓     |    —     |      —      |
| EMAIL                                                             |      —       |     ✓     |    —     |      ✓      |
| PHONE                                                             |      —       |     ✓     |    —     |      ✓      |
| URL                                                               |      ✓       |     —     |    —     |      ✓      |
| IMAGE                                                             |      ✓       |     —     |    —     |      ✓      |
| RICHTEXT · VIDEO · GALLERY · ALBUM · REFERENCE · GROUP · TAXONOMY |      ✓       |     —     |    —     |      —      |
| CHECKBOX · RADIO · FILE                                           |      —       |     ✓     |    —     |      —      |

Four validators today: `src/services/content/field-validation.ts`, `src/services/form/validation.ts`,
`src/services/spec/spec-validation.ts`, `src/services/settings/setting-value.ts`.

**The two facts that shape the design:** `BOOLEAN` exists in three vocabularies and not in forms
(forms use `CHECKBOX`) — the same concept under two names; and `TEXT/TEXTAREA/NUMBER/SELECT` are the
only four present in all four, so a lowest-common-denominator registry would be almost useless. The
union must be rich and the **per-surface allow-list** is what keeps it safe.

## What the Quark precedent actually shows

`Modules/FormMaker/ComponentTypes/` is the registry, and it is the right shape: an abstract base
(`ComponentTypeAbstract`) with `slug()`, `title()`, `validations()`, self-registration
(`registerWithSlug()`), and an `OptionalTypeInterface` marker for types that carry options —
essentially our existing `define`/`registry` house pattern, arrived at independently. **Copy the
shape.**

**The storage decision is where we diverge, deliberately.** Quark stores an answer in **typed
columns** — `ComponentTypeAbstract` declares `TYPE_STRING = 'value_string'`, `TYPE_TEXT`,
`TYPE_INT = 'value_integer'`, `TYPE_OPTION = 'option_id'`, `TYPE_BOOL`, `TYPE_DATE`, `TYPE_TIME` —
one column per primitive, classic EAV. We store JSON. Both work; ours indexes worse and queries more
simply, theirs indexes well and joins constantly. **The relevant lesson is not which to pick but that
the registry must declare its value shape** — `T35.1b` makes that explicit so a future move to typed
columns for searchable fields is possible without touching every surface.

**What Quark did not solve, and #45 exists for:** its gallery item shape was fixed —
title/description/hyperlink, each toggleable on or off, nothing addable. The recorded verdict is that
this was among its most-requested changes. Our `ContentFieldType.GROUP` already does it properly
(repeatable sub-fields, capped at depth 2); ALBUM and GALLERY simply predate it.

## Review, 2026-08-27 — before starting

The breakdown was written before M33, M34 and the #544/#545 API-contract work shipped. Re-read
against the code, most of it holds: the four enums are still four enums with exactly the counts
claimed (16 + 11 + 6 + 9 = 42, union 21), the four validators are all still at the paths named, and
`GROUP` still carries `config.subFields` behind a `MAX_GROUP_DEPTH = 2`. Four things are not, and
they are the ones that decide what to build.

### 1. The milestone gained three sub-tasks (scope)

The owner moved **T34.5a–c** — profile field definitions, per-role visibility, field metadata and
localisation — out of M34 and into M35 on 2026-08-26, after M34's review found their entry criterion
was this milestone's own T35.1. **IDEA-34.5** (profile completeness computed from the registry) and
**IDEA-34.6** (field groups as tabs) followed them.

So M35 is **fourteen** sub-tasks, not eleven, and profile fields become the fifth surface the
registry serves rather than a milestone away. That is what the surface allow-list in T35.1d already
anticipated — it says five surfaces — but nothing in the task list builds them.

### 2. T35.3 is partly built, by work that did not exist when this was written

The document says "Nothing declares whether a field is searchable or sortable" and "No flags exist,
so none can lie yet". **Both were true and are now false.**

| What exists now                                                                                                                          | Where                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `defineListContract` — declares `sortable` aliases, date ranges and a default sort, validated at module load, used by **27** model files | `src/utils/list-query.ts` (#544)                              |
| A meta-rule that a declared sort is actually **forwarded by the handler**                                                                | `test/endpoint/_meta/list-filter-contract.test.ts`            |
| A meta-rule that a list carries its page metadata or names itself exempt                                                                 | `test/endpoint/_meta/list-pagination-contract.test.ts` (#531) |
| `defineAdminSearchProvider` — declares searchable resources, each gated by a real capability                                             | `src/services/admin-search/define.ts`                         |

This does not shrink the milestone so much as **redirect** it. T35.3b's stated job — wire
`filterable` / `sortable` / `searchable` to the real query layer and fail the suite when a flag
lies — is already done for lists, by a rule that is already green. What is left is the part that
matters more: the field metadata must **read those contracts** rather than declare a parallel truth
about the same fields. A second source of truth for "can this be sorted" is precisely the failure
this whole milestone exists to end, and it would be an ironic one to introduce.

T35.3b drops from **M to S** on that basis, and its ACs should be rewritten to assert agreement with
the existing contract rather than to build a new one.

### 3. Two file paths do not exist

- **`src/services/content/album-field.ts`** (T35.2a, T35.2b) — there is no such file. The album item
  shape lives in `src/services/content/field-validation.ts`, alongside `MAX_ALBUM_ITEMS = 200` and
  the `{ assetId, title?, caption?, alt? }` parser. `album-field.test.ts` is real; the module it
  names is not. The extraction in T35.2a is therefore **out of one file that also holds every other
  content type's validation**, which is harder than the task implies and worth its stated effort.
- **`src/services/admin/admin-search/registry.ts`** (T35.3b) — it is
  `src/services/admin-search/registry.ts`, with no `admin/` segment.

### 4. Newer house precedents, one of which changes T35.1e

The document names `features/registry.ts`, `dashboard/widgets/define.ts` and `commerce/sale-rules/`
as the shape to follow. All three still stand, and M34 added two more built in exactly that shape:
the **preference registry** (`src/services/account/preferences/`) and **`personal-data.ts`**
(`src/services/privacy/`).

The second one is worth copying for a specific reason. Its test derives its corpus from
`schema.prisma` at test time and **refuses a model that is not classified** — the map cannot claim
completeness the schema disagrees with. T35.1e's AC5 asks for exactly that property in prose ("a
definition whose type has no mapping fails loudly"), and the mechanism now exists to make it
mechanical: derive the parity fixture from the four ENUMS rather than hand-listing it, so a value
added to an enum and left unmapped fails a test rather than defaulting at migration time.

That also answers the milestone's own first risk. A parity suite whose corpus is hand-written can be
complete on the day it is written; one generated from the enums cannot rot.

### 5. Smaller corrections

- **Entry criteria** — "M29 merged" is satisfied, as are M33 and M34. Nothing blocks a start except
  approval.
- **`SpecKeyType` has six values**, and the table is right, but the doc calls the spec system's
  hierarchy `SpecForm → SpecGroup → SpecKey → SpecValue` in one place and `SpecForm → SpecGroup →
SpecKey` in another. The four-level version is the schema's.
- **`docs/field-registry.md` does not exist yet** — correct, it is T35.1a's deliverable. Noted only
  because T35.1a's DoD requires the owner to review it before T35.1b starts, which is a second
  approval gate inside the milestone, not just at its front.

### Decisions taken, 2026-08-27

All three settled by the owner at the end of this review.

**T34.5a–c land after the registry and before the metadata.** T35.1a–e first, then profile fields as
the FIFTH surface, then T35.2 and T35.3. The reasoning is that a registry's claim to be shared is
only worth what a genuinely new consumer proves: profile fields are the one surface with no legacy
enum and no existing validator, so building them entirely on the registry is the test that it works
rather than merely compiles. It also unblocks the thing M34 had to defer, early rather than last.

**The metadata READS the existing contracts; it does not restate them.** `sortable`, `filterable`
and `searchable` are derived from `defineListContract` (#544) and the admin-search registry, never
declared a second time. A flag cannot lie when there is nothing for it to disagree with. T35.3b
becomes an **agreement** task rather than a wiring one and drops from M to S; its ACs are rewritten
below. The alternative — flags in the metadata kept in step with the contract by a test — is a second
source of truth policed by a third thing, which is the shape this milestone exists to remove.

**One branch, one MR at the end.** As M34 and #547 ran. The parity suite only means anything with
the whole port in front of it, and a half-ported registry on `main` is a fifth field system rather
than a step towards one. Pushed per sub-task as it goes, so nothing lives only on this machine.

## Entry criteria

- [x] M29 merged — the sale-rules panel registry exists as the reference shape.
- [ ] Agreement that this is a **refactor with a migration over live data**, not a greenfield
      addition. All four systems have real definitions and real stored values.
- [ ] Owner approves this breakdown.

## Exit criteria — the milestone DoD

1. One registry defines every field type; the four enums are references into it or removed.
2. A new field type is added in one place and is immediately usable by content, forms, specs,
   settings and profile fields — proved by exercising it in each.
3. Repeatable typed field-sets exist; album items and spec groups use them.
4. Field metadata is served in **one** documented shape and the panel renders every editor from it.
5. Every existing content type, form, spec form and setting keeps working with **unchanged stored
   values**.
6. Green gate on every commit; no AI trace.

## Task dependency order

```
T35.1a (the mapping table — reviewed before any code)
   └─→ T35.1b ─→ T35.1c ─→ T35.1d ─→ T35.1e
                    │
                    ├─→ T34.5a ─→ T34.5b ─→ T34.5c   (profile fields: the fifth surface)
                    ├─→ T35.2a ─→ T35.2b ─→ T35.2c
                    └─→ T35.3a ─→ T35.3b ─→ T35.3c
```

Profile fields sit where they do on purpose (owner, 2026-08-27): they are the only surface with no
legacy enum and no existing validator, so building them entirely on the registry is what proves it
is shared rather than merely compiled. `T34.5c` also needs `T35.3a`'s metadata shape, so it lands
after that group starts — the two are read together at the end.

## Effort roll-up

| Group                                 | Sub-tasks | Effort |
| ------------------------------------- | --------- | ------ |
| T35.1 the registry                    | 5         | L      |
| T34.5 profile fields (moved from M34) | 3         | M      |
| T35.2 repeatable field-sets           | 3         | M      |
| T35.3 metadata contract               | 3         | M      |
| **Total**                             | **14**    | **L**  |

T35.3b is an **S** since the 2026-08-27 review, not the **M** its own section still claims in the
effort tag: most of what it described is already built by #544, and what is left is proving
agreement.

---

### T35.1a — The vocabulary inventory and mapping table `effort:S` · deps: none ✅ BUILT

**Goal / why:** Produce the exhaustive union and the per-value mapping **before any code changes**,
and have it reviewed. The epic's own risk note says the parity suite is the safety net; this table is
what the parity suite is built from.

**Personas:** 🗄️ Data · 🌐 API · 📚 Docs

**Current state:** Four enums in `prisma/schema.prisma` (16 + 11 + 6 + 9 values) with four validators.
No document relates them.

**Target state:** `docs/field-registry.md` carrying the union, the mapping from each existing enum
value to its registry key, and — crucially — the **behavioural differences** between systems for the
same concept, each marked as "port as-is" or "this is a bug, fix deliberately".

**Affected files (likely):** `docs/field-registry.md` (new).

**Sub-tasks:**

- [x] All four vocabularies enumerated from the enums: 42 values, 21 names, **19 types**.
- [x] The union and the mapping — every enum value maps to exactly one key.
- [x] The four validators diffed: **twelve differences (D1–D12)**, each classified.
- [x] `BOOLEAN` vs `CHECKBOX` answered: they unify. So do `SELECT` and `RADIO`, which the form
      validator already treats as one — it shares a single `case` arm for them.
- [x] Five allow-lists, including the new **profile** surface. Each of the existing four reproduces
      today's enum exactly, so no surface gains a type it does not already have.

**Acceptance Criteria (AC):**

1. Given the table, then every one of the 42 enum values maps to exactly one registry key.
2. Given a concept present in several systems, then the differences in validation are listed
   explicitly — e.g. whether an empty string is a valid TEXT, how SELECT options are shaped, whether
   NUMBER accepts a string.
3. Given each difference, then it carries a decision, and no difference is left unclassified.
4. Given the allow-lists, then each of the five surfaces declares which registry keys it accepts,
   and the union of all allow-lists covers every key.
5. Given `BOOLEAN` and `CHECKBOX`, then the document states whether they unify and why.

**Definition of Done (DoD):**

- [x] The document exists — `docs/field-registry.md` — and is **awaiting the owner's review before
      T35.1b starts**
- [x] Every difference classified: additive (D2, D3), mechanical (D6, D7), preserved (D1, D4, D10),
      out of scope (D11, D12), or a deliberate fix (D5, D8, D9)
- [x] No AI trace

**Three of the twelve are behaviour changes on live surfaces** and need a deliberate yes before
T35.1c: the form `CHECKBOX` that silently records garbage as "no", the form `DATE` that accepts
`"3/4/2020"` and stores it as typed, and multiselect deduplication.

**Test notes:** no code, so no tests — but the mapping becomes the fixture T35.1e asserts against,
and §5 says how: derive the corpus from the enums, the way `personal-data.test.ts` derives its own
from `schema.prisma`, so a value added and left unmapped fails rather than defaults.

**Risks / edge cases:** a validation difference that is really a bug in one of the four systems.
Fixing it during the port is a behaviour change and must be a recorded decision, never a silent
improvement.

---

### T35.1b — The registry module `effort:M` · deps: T35.1a ✅ BUILT

**Goal / why:** The registry itself, following the house pattern the feature, widget and sale-rules
registries already use — and the same shape Quark's `ComponentTypeAbstract` arrived at.

**Personas:** 👨‍💻 DX · 🌐 API · 🗄️ Data

**Current state:** Four validators, no registry. `src/services/features/registry.ts`,
`src/services/dashboard/widgets/define.ts` and `src/services/commerce/sale-rules/` are the house
precedents.

**Target state:** `src/services/fields/{define,registry,types}.ts`. Each entry declares: key, value
schema, config schema, **declared value shape** (string / number / boolean / date / reference /
list / structured — so a future typed-column store is possible), validation, default, normalisation,
metadata, and the surfaces that may use it. Boot-time guards match the existing convention.

**Affected files (likely):** new `src/services/fields/`.

**Sub-tasks:**

- [x] `src/services/fields/` — `types.ts`, `define.ts`, `registry.ts`, `surfaces.ts`, `validate.ts`,
      `index.ts`, in the shape `defineDashboardWidget` and `definePreference` already use.
- [x] Boot guards: a duplicate key **naming both contributors**, an allow-list naming an
      unregistered type, and a type with no `validate()` or no `valueSchema` — the two that would
      otherwise fail silently, since a type with no validation accepts everything and a type with no
      schema can be validated but not described.
- [x] `kind` — the declared value shape (`string` … `structured`), so a future move to typed columns
      for searchable fields stays possible without touching a surface.
- [x] `validateFieldValue(spec, raw, context)` — **no surface parameter and no branch on one**,
      asserted over the source with comments stripped, because a branch added later would pass every
      behavioural test one surface at a time.
- [x] The five allow-lists (T35.1d's data, guarded from here): each of the existing four is exactly
      today's enum, and `surfaceAccepts("form", "reference")` is false.

**The registry is empty until T35.1c.** The mechanism and the nineteen types are separate tasks on
purpose, and nothing on `main` sees it empty — M35 ships as one branch.

**Acceptance Criteria (AC):**

1. Given a duplicate registry key, then boot fails naming both contributors.
2. Given an allow-list naming an unknown type, then boot fails naming it.
3. Given a type declared without a value schema or validation, then boot fails.
4. Given the registry, then each type exposes a stable metadata description (kind, config schema,
   capabilities) sufficient for T35.3.
5. Given the module, then its shape matches the existing registries — asserted by a structural test
   in the same style as the widget registry's.
6. Given the entry point, then it validates a value against a definition with no surface-specific
   branch inside it.

**Definition of Done (DoD):**

- [x] All ACs verified; boot guards proved by deliberately-broken fixtures, and each guard proved by
      a sabotage probe that removed it
- [x] Green gate; no AI trace

**Test notes:** follow the widget registry's own tests for the guard style — same fixture convention.
Done in `test/unit/field-registry.test.ts`.

**Risks / edge cases:** the temptation is a lowest-common-denominator registry that loses REFERENCE,
ALBUM and TAXONOMY. The allow-list exists precisely so the union can be rich.

---

### T35.1c — Port the types `effort:L` · deps: T35.1b ✅ BUILT

**Goal / why:** Move all 21 types into the registry with their real validation, using the T35.1a
mapping. This is the bulk of the milestone.

**Personas:** 🗄️ Data · 🧪 QA

**Current state:** Validation lives in four files with four styles.

**Target state:** Every type ported: value schema, config schema, validation, normalisation,
metadata. The four validators become thin adapters or disappear.

**Affected files (likely):** `src/services/fields/types/*`, the four existing validators.

**Sub-tasks:**

- [x] `src/services/fields/types/` — nineteen types in six co-located modules (`simple`, `choice`,
      `contact`, `media`, `relation`, `structured`), contributed by explicit import.
- [x] The form-only types, minus the two that were never types: `CHECKBOX` is a `boolean` and
      `RADIO` is a `select`, both now controls an author stored.
- [x] The content-only rich types, with their resolver-backed existence checks intact — the engine
      still performs no I/O, which is what keeps it unit-testable.
- [x] Every recorded decision applied, each with a test that names it: D5 (a ticked HTML checkbox
      posts `"on"` and was being recorded as `false`), D9 (RFC 3339, so `3/4/2020` is refused rather
      than stored as typed) and D8 (a repeated option is refused, not silently removed).
- [x] D1 and D4 preserved as properties of the DEFINITION — `strictness` and `onEmpty` on the spec,
      resolved once by the engine, so the difference between spec sheets and everything else is a
      declared value rather than a branch on the surface.
- [x] 32 message keys in en and fa: the four validators carried English sentences inline, and a key
      is what lets the same refusal arrive in the reader's own language.

**One fidelity improvement over the engine it replaces.** A nested group's failures keep their full
path (`[0].mid[0].deep`) instead of stopping at the group that contained them, so a repeatable group
is still fixable in one pass.

**Acceptance Criteria (AC):**

1. Given every type, then it validates per the T35.1a table, including the recorded decisions.
2. Given a rich content type (REFERENCE, ALBUM, TAXONOMY), then it retains its full behaviour —
   nothing is lost to the union.
3. Given a recorded behaviour change, then a test asserts the **new** behaviour and the change is
   named in the MR.
4. Given the ported types, then no validation logic remains duplicated across the four old files.
5. Given a type's normalisation, then it is applied on write and is idempotent.

**Definition of Done (DoD):**

- [x] All ACs verified; every recorded decision has a test, and each was proved by a sabotage probe
      that restored the old behaviour and watched the test fail
- [x] Green gate; no AI trace

**Test notes:** unit-test each type against a corpus of valid, invalid and boundary values. This is
where the parity fixture from T35.1e will point.

**Risks / edge cases:** REFERENCE and TAXONOMY reconcile to join tables (`EntryReference`,
`EntryTerm`) rather than living purely in JSON — their port must keep the reconciliation.

---

### T35.1d — Per-surface allow-lists and write-time enforcement `effort:M` · deps: T35.1c ✅ BUILT

**Goal / why:** Share the vocabulary without letting a public form accept a REFERENCE field. The
allow-list is what makes a rich union safe.

**Personas:** 🔒 Security · 🌐 API

**Current state:** The separation is implicit — each surface has its own enum, so it physically
cannot use another's types.

**Target state:** Each surface declares its accepted keys; a definition using a disallowed type is
refused **at write time**, not at render time.

**Affected files (likely):** `src/services/fields/surfaces.ts`, every admin service that creates or
edits a definition.

**Sub-tasks:**

- [x] The five allow-lists (landed with T35.1b so the registry could guard them at boot).
- [x] `assertSurfaceAllows` called at definition-write time in all four admin services — content
      fields, form fields, spec keys and settings. In `createSettingForAdmin` it runs **after** the
      capability check: a 422 naming the type would otherwise answer a caller who may not touch that
      group at all, which is the ordering BUG-AUTH-01 settled.
- [x] A keyed 422 naming **both** halves. Either alone leaves somebody guessing — the type without
      the surface reads as "this type is broken", the surface without the type as "this screen is
      broken" — and the field path is passed in, so a nested body points at the right key.
- [x] `legacy.ts` maps all 42 enum values onto registry keys, and a test derives that corpus from
      `schema.prisma`: a value added to an enum and left unmapped fails here rather than at
      migration time. T35.1e reads the same map, so the guard and the migration cannot disagree.

**Today this is the SECOND gate, and that is why it is written now.** The request schemas still pin
`type` to their own enum, so an HTTP caller sending `REFERENCE` to a form is refused by AJV before
reaching it. When T35.1e retires the enums those schemas widen to registry keys, and on that day the
allow-list becomes the only thing between a public form and an album field. A guard added at the same
moment as the hole it covers is a guard nobody has ever seen work.

**Acceptance Criteria (AC):**

1. Given a form definition using REFERENCE, then it is refused with a keyed 422 at write time.
2. Given a content definition using any content-allowed type, then it is accepted.
3. Given an allow-list widened, then previously-refused definitions become writable with no other change.
4. Given an existing definition whose type is later removed from its surface's allow-list, then the
   documented behaviour applies (existing rows keep working, new ones refused) and is tested.
5. Given the refusal, then it names both the type and the surface, so the message is actionable.

**Definition of Done (DoD):**

- [x] All ACs verified, per surface — including AC4, which is a property rather than a branch: the
      engine never imports the allow-list, so narrowing a surface cannot reach a stored value
- [x] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC4 is the one that will actually happen in production — an operator narrows a
surface and existing data must not break.

**Risks / edge cases:** enforcing only at render time is the failure — the definition is already
stored by then.

---

### T35.1e — The migration and the parity suite `effort:L` · deps: T35.1d ✅ BUILT

**Goal / why:** Land the change over live data and prove nothing moved. The epic is explicit that the
parity suite is the whole safety net and must exist **before** the port is trusted.

**Personas:** 🗄️ Data · 🧪 QA

**Current state:** Live definitions and stored values in all four systems.

**Target state:** Every existing definition resolves to a registry key; **stored values are byte-
identical**; the pre-existing suite passes unmodified.

**Affected files (likely):** `prisma/schema.prisma` + migration, `prisma/seed/*`,
`test/integration/field-registry-parity.test.ts` (new).

**Sub-tasks:**

- [ ] Parity harness: for every seeded definition, run old and new validators over a corpus and
      require the same verdict.
- [ ] Migration mapping definitions onto registry keys, leaving values untouched.
- [ ] Enum retirement (references or removal) once nothing reads them.
- [ ] Retire the duplicated validators, keeping only genuinely needed adapters.

**Acceptance Criteria (AC):**

1. Given every field definition in the seed, then the new registry's accept/reject verdict matches
   the old validator on a corpus covering each type's valid, invalid and boundary values — except
   where T35.1a recorded a deliberate change, which is asserted separately.
2. Given the migration, then every stored value is **unchanged**, verified by a checksum over the
   value columns before and after.
3. Given the migration, then the **pre-existing test suite passes unmodified**.
4. Given the migration run twice, then it is idempotent.
5. Given a definition whose type has no mapping, then the migration **fails loudly** rather than
   defaulting.
6. Given a new field type added to the registry after this task, then it is usable by all five
   surfaces with no further code change — proved by exercising it in each.

**Definition of Done (DoD):**

- [ ] All ACs verified; the parity suite committed and green
- [ ] Migration proved on a copy of the dev database
- [ ] Green gate; no AI trace

**Test notes:** build the parity harness **first**, run it against the unchanged code to establish the
baseline, then port. A parity suite written after the port only proves the port agrees with itself.

**Risks / edge cases:** AC5 is the one that saves you — a migration that silently defaults an
unmapped type corrupts a definition without an error.

**Done, 2026-08-27.** Two commits: the harness and the recorded baseline first, then the port.

_What "the migration" turned out to be._ Not a data migration. The four enums stay as the stored and
wire vocabulary, and `toRegistryKey` translates at each surface's edge — the same map the T35.1d
guard reads, so the guard and the translation can never disagree. Retiring the enum COLUMNS would
change `type: "TEXT"` to `type: "text"` on every admin request and response, which is an API break
the milestone never asked for; retiring their BEHAVIOUR is what it asked for, and that is done. Each
of the four validators is now an adapter: it resolves what the engine needs, maps its stored
definition to a registry spec, and renders message keys back into the sentence map its callers have
always received. No rule is implemented twice any more.

| AC  | How it was met                                                                                              |
| --- | ----------------------------------------------------------------------------------------------------------- |
| 1   | 685 comparisons, `test/unit/field-parity.test.ts`; the 41 decided changes are listed with their new answers |
| 2   | Trivially: no value is rewritten, because no column changes. D14 is where that was nearly not true          |
| 3   | The pre-existing suite passes; two of its assertions pinned behaviour the owner decided to change (D8, D13) |
| 4   | Not applicable — nothing to run twice                                                                       |
| 5   | Mechanical: the corpus comes from the enums, so an unmapped value fails three tests. Proved by sabotage     |
| 6   | Deferred to T34.5a — profile fields are the new surface, and adding one there is what proves AC6            |

_Two behaviour changes the inventory had missed_, both found by the harness and both recorded in
`docs/field-registry.md`: **D13**, `required` on a boolean now means "must be true" (the four
surfaces gave three answers; only the form's survives D5's own reasoning, and it is the stricter);
and **D14**, a setting's `IMAGE` is the registry's `file` type rather than its `image` type, which
changes no behaviour at all and keeps the stored value a bare id.

_One defect fixed in passing._ `src/i18n/messages/fa/field.ts` carried `\\u200c` where every other
Persian catalog carries a real zero-width non-joiner — the Persian field messages would have
rendered a literal `\u200c` to a reader. Introduced by T35.1c on this branch, never shipped.

---

### T35.2a — Extract the repeatable field-set capability `effort:M` · deps: T35.1c ✅ BUILT

**Goal / why:** `GROUP` already solves repeatable structured items properly. Lift that out so any
type can declare it, instead of ALBUM and GALLERY keeping their fixed shapes.

**Personas:** 🌐 API · 📊 Product · 🗄️ Data

**Current state:** `ContentFieldType.GROUP` provides a repeatable list of sub-fields via
`config.subFields`, capped at depth 2 — it works. `ALBUM` and `GALLERY` do **not** use it: album items
are fixed as `{ assetId, title?, caption?, alt? }`, enforced by `src/services/content/album-field.ts`
and its tests.

**Target state:** A "repeatable typed field-set" capability any type may declare, with its own
validation and nesting cap, reusing GROUP's proven mechanics.

**Affected files (likely):** `src/services/fields/capabilities/repeatable.ts`,
`src/services/content/field-validation.ts`.

**Sub-tasks:**

- [ ] Extract the capability from GROUP with its validation and depth cap.
- [ ] **Stable item keys independent of position** — reordering must not re-identify items.
- [ ] Nesting cap enforced at definition-write time.

**Acceptance Criteria (AC):**

1. Given GROUP after the extraction, then its behaviour is unchanged — its existing tests pass
   unmodified.
2. Given an item field-set, then each item carries a stable key that survives reordering.
3. Given nesting beyond the documented cap, then the definition is refused at write time.
4. Given a required item field omitted, then the save fails with a keyed, localised error naming
   **the item index and the field**.
5. Given the capability, then any registry type may declare it without type-specific code.

**Definition of Done (DoD):**

- [ ] All ACs verified; GROUP's tests unmodified
- [ ] Green gate; no AI trace

**Test notes:** AC1 is the regression net. If GROUP's tests need editing, the extraction changed
behaviour.

**Risks / edge cases:** using array position as item identity breaks the moment someone reorders —
hence the stable key.

**Done, 2026-08-27.** `src/services/fields/capabilities/repeatable.ts` holds every mechanic GROUP
used to own; `group` is now a four-line delegate keeping only its name, its schema and the three
message keys its surface already used. **A test asserts the capability's CODE never names a group, an
album or a gallery** — a name there would mean it is still GROUP wearing a different hat.

| AC  | How it was met                                                                                                             |
| --- | -------------------------------------------------------------------------------------------------------------------------- |
| 1   | GROUP's tests pass **unmodified**, including the depth-3 refusal and the path-scoped child errors                          |
| 2   | `keyed` field-sets carry `_key`; a test reorders two items and asserts identity survives                                   |
| 3   | `itemDepthExceeded` is the write-time check, and `config-validation.ts` now reads `MAX_ITEM_DEPTH` rather than its own `2` |
| 4   | The failing path names both — `[1].q` — and the message is the key `field.required`, not a sentence                        |
| 5   | A `testimonials` type defined inside the test, never registered, delegates in one line and works                           |

**The key is the CALLER's, and this is the decision worth keeping.** A validator that minted an id
would answer differently for the same input, and determinism is the property that makes the whole
engine unit-testable — so the capability insists on a key, refuses a repeat, and preserves it, while
generation stays with whoever is editing. A test pins it: validating the same input twice produces
byte-identical output.

**`group` does not declare `keyed`.** Its stored items carry no `_key` today and adding one would
rewrite live content to answer a question nobody has asked of a group. Which types opt in is
**T35.2b**'s decision, taken per type against real stored data.
---

### T35.2b — Apply it to albums, galleries and spec groups `effort:M` · deps: T35.2a ✅ BUILT

**Goal / why:** The actual product change: an album item can carry a photographer or a year, and can
drop a field it does not want. This is the recurring request Quark never answered.

**Personas:** 📊 Product · 🗄️ Data · 🌐 API

**Current state:** Album item shape fixed in code; spec sheets have their own fixed hierarchy
(`SpecForm → SpecGroup → SpecKey → SpecValue`) with `SpecKeyType` as the only shape control.

**Target state:** ALBUM, GALLERY and spec groups describe their item shape as a field-set from the
registry. **Defaults preserve today's behaviour exactly** — an album's default item field-set is
title/caption/alt, so an operator who never touches it sees no change.

**Affected files (likely):** `src/services/content/album-field.ts`,
`src/services/content/album-download.service.ts`, `src/services/content/content-read.service.ts`,
`src/services/spec/*`, a data migration.

**Sub-tasks:**

- [ ] Seed each existing album/gallery definition with today's fixed shape.
- [ ] Apply to spec groups so a spec row can carry more than one typed value.
- [ ] Keep the album gating and download flow reading stable keys.
- [ ] Public read shape derives from the definition.

**Acceptance Criteria (AC):**

1. Given an existing album, then after migration its item field-set is title/caption/alt, its stored
   values are unchanged, and **its public payload is byte-identical**.
2. Given an operator adding a `photographer` text field, then new and existing items accept it, it
   validates per its type, and it appears in the public payload **with no code change**.
3. Given album gating (public / members / lead), then it behaves exactly as today with a customised
   item field-set.
4. Given the download flow, then it still resolves the asset — the keys it reads are stable or every
   reader was updated in the same change.
5. Given a spec group, then it may carry more than a single typed value per row.

**Definition of Done (DoD):**

- [ ] All ACs verified; the byte-identical payload assertion present
- [ ] Green gate; no AI trace

**Test notes:** AC1's byte-identical check is the strongest available regression proof — snapshot the
public payload before and compare after.

**Risks / edge cases:** the album gating and download services read specific item keys today. Either
keep them stable or update every reader in the same commit.

**Done, 2026-08-27.** The recurring request Quark never answered: an album item can carry a
photographer or a year, and can drop a field it does not want.

| AC  | How it was met                                                                                                                               |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **No migration** — the default item field-set IS the old fixed shape, so nothing is rewritten and the payload's keys stay in their old ORDER |
| 2   | A declared `photographer`/`shot_on` validates by its own registry type and reaches the payload with no code change                           |
| 3   | Gating is read from `config.access` and is untouched; the album tests pass unmodified                                                        |
| 4   | `assetId` stays the item's BASE rather than becoming a sub-field, so `album-download.service.ts` reads what it always read                   |
| 5   | `SpecKeyType` gains `GROUP`; a spec row carries a list of typed items in the `value` JSONB column it already had                             |

**The default is the migration.** Sub-task 1 asked to seed every album with today's fixed shape;
`DEFAULT_ALBUM_ITEM_FIELDS` does the same job by declaring it, and touches no rows. A migration that
rewrote every album's config to say what the code already said would be risk taken for nothing —
the same reasoning that kept T35.1e out of the database.

**`assetId` is the item's base, not one of its fields.** A sub-field would have nested the id a level
deeper and rewritten every stored album; `ItemBase` exists for exactly this, and its doc comment says
so. **The parity harness caught the first attempt**: the base was handed an object-coerced view, so a
gallery item written as a bare id string was refused. That is what the harness is for, and it found
it before any test of this task did.

**One deliberate WIDENING, and it is the milestone's only one.** `SURFACE_TYPES.spec` gains `group`,
because AC5 asks for a spec row that carries more than one typed value — previously a key per variant,
with the relationship between them living in the operator's head. A registry test pins spec at seven
rather than six and says why.

**Two message paths moved, and it is an improvement.** A too-long album title used to report at
`docs[0]`; it now reports at `docs[0].title` with the `text` type's own message, because an album item
IS a field-set now. Both assertions were updated with the reason inline.

_The parity baseline grew an exemption, not a row._ `spec/GROUP` never existed for the four
validators, so there is no "before" to record — writing one would be filling the baseline forwards,
the exact thing it exists to prevent. `ADDED_AFTER_BASELINE` names it with its reason, and a test
refuses an exemption whose enum value has since disappeared.

---

### T35.2c — Managing an item field-set `effort:M` · deps: T35.2b ✅ BUILT

**Goal / why:** The admin surface, with the destructive path made loud.

**Personas:** 🎨 Admin experience · 🗄️ Data · 🌍 i18n

**Current state:** N/A.

**Target state:** Add, remove, reorder, mark required and localise the label of an item field, with a
guard against removing a field that has stored values.

**Affected files (likely):** `src/services/content/content-field-admin.service.ts`,
`src/routes/admin/content-fields.routes.ts`.

**Sub-tasks:**

- [ ] CRUD on the item field-set.
- [ ] Refuse removal of a field with stored values unless a documented force flag is passed.
- [ ] Localised labels through the message catalog.

**Acceptance Criteria (AC):**

1. Given removal of an item field that has stored values, then it is refused with a keyed 409
   **naming the affected item count**, unless the documented force flag is used.
2. Given the force flag, then the removal proceeds and the action is audited.
3. Given reordering, then stored item values are unaffected (the stable keys from T35.2a).
4. Given a localised label, then the metadata endpoint returns it in the caller's locale.
5. Given a field marked required after items exist without it, then the documented behaviour applies
   and is tested.

**Definition of Done (DoD):**

- [ ] All ACs verified, including the force path
- [ ] Green gate; no AI trace

**Test notes:** AC5 is the one people forget — tightening a constraint over existing data.

**Risks / edge cases:** removing a field with data is destructive and irreversible. Refuse by default,
audit the force path.

**Done, 2026-08-28.**

| AC  | How it was met                                                                                                |
| --- | ------------------------------------------------------------------------------------------------------------- |
| 1   | A 409 naming the field AND the affected item count — "some data would be lost" is a warning nobody can act on |
| 2   | The forced removal proceeds and writes `content.item_field_removed` against the operator                      |
| 3   | Reorder changes nothing stored: items are addressed by KEY, so declaration order is a display decision        |
| 4   | `itemLabels` through M28, resolved by the SHARED localiser rather than a second one                           |
| 5   | Marking a field required over existing items is **allowed**, documented, and asserted to rewrite nothing      |

**A test found real audit noise.** The first version recorded `content.item_field_removed` for ANY
removal, including one where nothing was stored — and claimed `forced: true` when nothing had been
forced. An audit entry that fires for the harmless case teaches its reader to skim the log, so only
the removals that actually discard something are recorded now.

**AC5's documented behaviour: tightening is allowed.** A `required` is a rule about what may be
SAVED, not a claim about what is already stored. Refusing the change would mean an instance can never
tighten a rule once it has data — and it is the same reading profile fields took in T34.5b, so the
two surfaces agree. The test asserts the stored entry is untouched; the next save is where the new
rule applies.

**AC4 widened the shared localiser rather than forking one.** A field-set's labels are
`{ key, label, type }[]` where an option list is `{ value, label }[]`, so they are named separately in
`LocalisableFieldNames` — but they resolve through the same `resolveOptionLabels`, because "relabel
without touching what is stored" is one idea however the array is shaped. `contentField` joins the
M28 registry, which makes the CONTENT surface locale-aware too — one of the four **T35.3c** still
had to reach.

---

### T35.3a — The metadata schema `effort:M` · deps: T35.1c ✅ BUILT

**Goal / why:** Define, once and in the OpenAPI contract, the shape that describes any field — so the
panel generates editors, filters and list columns instead of hardcoding a screen per resource.

**Personas:** 🌐 API (this is a contract, and breaking it breaks the panel) · 🎨 Admin experience

**Current state (corrected 2026-08-27):** definitions are readable per surface, each in its own
shape. Sortability IS declared, per list rather than per field, by `defineListContract` (#544);
searchability is declared per resource by the admin-search registry. What no single shape describes
is a FIELD. Good precedents exist and should be followed rather than
replaced: `src/services/commerce/sale-rules/panels.ts`,
`src/services/dashboard/widgets/config-schema.ts`, the admin-search registry, `GET /admin/features`.

**Target state:** One metadata document per resource: fields with type key, config, validation
summary, default, localised label and help, and capability flags — `searchable`, `filterable`,
`sortable`, `unique`, `required`, `localised`, `readOnly`.

**Affected files (likely):** new `src/services/fields/metadata.ts`, `src/models/**/*.schemas.ts`.

**Sub-tasks:**

- [ ] Define the schema in the OpenAPI contract.
- [ ] Emit for content types, forms, spec forms, settings panels and profile fields from the one registry.
- [ ] Per-resource fetch rather than one global document.

**Acceptance Criteria (AC):**

1. Given any resource with field definitions, then its metadata uses the single documented shape with
   **no surface-specific variation** — asserted against the shared schema.
2. Given the metadata, then it contains no presentation: no widths, colours, icons or modal sizes.
3. Given an instance with many content types, then metadata is fetchable per resource.
4. Given a `readOnly` or developer-only field, then it is flagged **and** the write endpoint refuses
   it regardless of what the client sends.
5. Given a new content type created at runtime, then its metadata is available immediately with no deploy.

**Definition of Done (DoD):**

- [ ] All ACs verified; OpenAPI regenerated
- [ ] Green gate; no AI trace

**Test notes:** AC2 is a standing guard against the backend re-acquiring the UI. Assert the absence of
presentation keys explicitly.

**Risks / edge cases:** letting one presentation hint in ("just the icon") starts the slide back to a
backend that owns the panel.

**Done, 2026-08-27.** Built BEFORE T34.5c rather than after: T34.5c's own dependency line reads
`deps: T34.5b, M35 T35.3`, and its risk note says forking the shape there "is exactly how a fifth
field system starts". T35.3a's sub-tasks already name profile fields as one of the five it emits, so
T34.5c is its consumer, not its peer. The owner confirmed the reorder.

`src/services/fields/metadata.ts` holds the shape and ONE builder; `metadata.service.ts` holds five
emitters that do exactly two things each — fetch the definitions their surface already stores, and
hand each to the builder. None of them decides what a field IS.

| AC  | How it was met                                                                                                                   |
| --- | -------------------------------------------------------------------------------------------------------------------------------- |
| 1   | One key signature across all 63 (surface, type) pairs, and across three surfaces through the wire                                |
| 2   | `additionalProperties: false` in the contract, plus a recursive scan for presentation keys **inside `config` too**               |
| 3   | Five routes under `/admin/field-metadata`, one per surface, each addressed by the resource's own key                             |
| 4   | `readOnly` is **derived** from `isOverridable` (#153) and the acting organisation; a test asserts the write refuses the same key |
| 5   | Nothing is registered or generated — a content type created through the API a moment ago has metadata immediately                |

**Five routes, not one `/{surface}/{resource}`.** A single route would have to pick its permission
out of a path parameter, inside the handler, where the boot guard that checks every declared
permission exists cannot see it — the kind of gate that is wrong once and nobody notices. Each
surface's metadata is gated by that surface's own READ permission, statically. The SHAPE is identical
across all five; only the address and the gate differ, which is what "per resource" means.

**Three deliberate absences**, each recorded in the module's own doc comment. **No presentation** —
that is AC2 and it is enforced by the schema rather than promised. **No `default`**: not one
definition model in this codebase carries a default column, and a key that is always null teaches a
panel nothing while having to be kept null forever. **No localised copy**: `label` and `help` are
emitted as stored, because localisation and its fallback rule are T35.3c's, and answering them here
would settle that question in the wrong task.

**`capabilities` is the type's ceiling, not the resource's promise** — which is what `FieldCapabilities`
already said of itself in T35.1b. Making it agree with `defineListContract` (#544) and the
admin-search registry is **T35.3b**, the agreement task.

_The #531 pagination meta-rule caught the response_ — it holds an array — _and was answered rather
than silenced_: a resource's own fields are a description of one thing, not a page of things, and
page 2 of a form's fields is a form nobody can submit.

---

### T35.3b — Honest capability flags `effort:S` · deps: T35.3a ✅ BUILT

**Goal / why:** Metadata that promises a filter the query layer does not have is **worse than no
metadata**, because the panel renders a filter that silently returns everything.

**Personas:** 🌐 API · 🧪 QA · 🗄️ Data

**Current state (corrected 2026-08-27):** flags DO exist, and the wiring this task was written to
build is largely built. `defineListContract` (#544) declares each list's sortable aliases and date
ranges, validated at module load and used by 27 model files;
`test/endpoint/_meta/list-filter-contract.test.ts` already fails when a handler does not forward what
its contract declares; `defineAdminSearchProvider` declares which resources are searchable, each
gated by a real capability.

**Target state:** the field metadata **derives** `sortable` / `filterable` / `searchable` from those
declarations rather than restating them (owner, 2026-08-27). A flag cannot lie when there is nothing
for it to disagree with, so the test to write is one of AGREEMENT — every field the metadata reports
as sortable is an alias its resource's list contract actually declares, and every alias the contract
declares is reported.

**Affected files (likely):** `src/services/fields/metadata.ts`,
`src/services/admin/admin-search/registry.ts`, the list endpoints.

**Sub-tasks:**

- [ ] Derive the flags from `defineListContract` and the admin-search registry — one declaration, read twice.
- [ ] A test that, for **every** flagged field, exercises the corresponding capability, generated from the metadata.
- [ ] Ensure `sortable` fields are indexed — the one part #544 does not already check.

**Acceptance Criteria (AC):**

1. Given a field the metadata reports as `sortable`, then it is an alias its resource's list contract
   declares — and a metadata flag with no matching alias **fails the suite**.
2. Given an alias a list contract declares, then the metadata reports it — the agreement holds in
   both directions, or the metadata is a subset pretending to be a description.
3. Given a field flagged `sortable`, then the column behind it is indexed, asserted by the query
   plan. This is the one property #544 does not already check.
4. Given a field flagged `searchable`, then an admin-search provider matches on it.
5. Given a field flagged `unique`, then a duplicate is refused by a database constraint.
6. Given the agreement test, then it is generated from the registry and the contracts rather than
   hand-listed, so a new flagged field is covered automatically.

**Definition of Done (DoD):**

- [ ] All ACs verified; the generated flag test present
- [ ] Green gate; no AI trace

**Test notes:** AC5 is what keeps this honest over time — a hand-written list rots.

**Risks / edge cases:** an unindexed `sortable` field does not fail, it just gets slow. Assert the
plan. The other risk is the one the owner's decision removes: metadata that declares its own flags
and a test that keeps them in step is two sources of truth policed by a third thing.

**Done, 2026-08-28.** A flag is never declared: it is the TYPE's ceiling intersected with what a real
declaration already says. `ResourceQueryLayer` is what each emitter passes, and four of the five pass
an **empty** one — which is the honest answer, not an omission. A content type's list sorts entry
columns (title, slug, createdAt) and its search matches the entry's search vector; neither reaches
inside `data`. Reporting `sortable` on a content field would draw a control that does nothing, which
is the exact failure this task exists to prevent.

`localisable` is deliberately NOT intersected — whether a value may differ per locale is a property
of the value, and no query layer has an opinion about it.

| AC  | How it was met                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------------- |
| 1   | A `text` profile field reports all three as false, because nothing offers a sort or filter over `metadata`     |
| 2   | Both directions: the flagged set is compared against the rows declaring it, recomputed from the database       |
| 3   | Asserted by the INDEX, not the plan — see below                                                                |
| 4   | Every flagged field is exercised by a real `/admin/search` call, and an unflagged one is asserted NOT to match |
| 5   | Every `unique` field is checked for its partial index AND made to fail a duplicate insert                      |
| 6   | Generated from the metadata document, so a field flagged next year is exercised the day it appears             |

**AC3 deviates, deliberately.** The AC asks for the query plan; a plan over a table with three rows
sequential-scans whatever the indexes say, so it would prove nothing. The property the AC wants —
"the column behind it is indexed" — is what is asserted, via `pg_indexes`. No profile field is
sortable today, so that loop is empty; **an empty loop is not a test**, so the same machinery is
proved against a column that IS indexed, and the day a sortable field appears the check is already
known to work.

---

### T35.3c — Localisation and the contract snapshot `effort:S` · deps: T35.3b ✅ BUILT

**Goal / why:** Labels arrive localised, and a silent contract break becomes impossible.

**Personas:** 🌍 i18n · 🌐 API · 🧪 QA

**Current state:** The message catalog exists with en/fa parity enforced.

**Target state:** Labels, help text and validation messages localised through the catalog; a
checked-in snapshot per seeded resource.

**Affected files (likely):** `src/i18n/messages/*`, `test/integration/field-metadata-contract.test.ts`.

**Sub-tasks:**

- [ ] Localise labels, help and validation messages.
- [ ] Snapshot the metadata for each seeded resource.
- [ ] Document the list/filter/sort contract the metadata implies.

**Acceptance Criteria (AC):**

1. Given a caller with `?locale=fa`, then labels, help and validation messages are Farsi and
   `Content-Language` is set.
2. Given a missing translation, then the documented fallback applies — never a key, never a 500.
3. Given the snapshot test, when a field is removed or its type changes, then it **fails naming the
   field**.
4. Given the documented list/filter/sort contract, then a generated grid works from it without
   per-resource code.
5. Given en/fa, then catalog parity is enforced by the existing parity test, not a second one.

**Definition of Done (DoD):**

- [ ] All ACs verified; snapshots committed
- [ ] The list/filter/sort contract documented
- [ ] Green gate; no AI trace

**Test notes:** reuse the existing message-catalog parity machinery rather than adding a parallel one.

**Risks / edge cases:** an over-broad snapshot fails on every harmless change and gets deleted. Snapshot
the contract-relevant fields, not the whole payload.

**Done, 2026-08-28. M35 is complete.**

| AC  | How it was met                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------------- |
| 1   | All five surfaces localise label, help and option/item labels; `Content-Language` comes from the locale plugin |
| 2   | `resolveField`'s chain — requested locale → default locale → as authored — never a key, never a 500            |
| 3   | `test/fixtures/field-type-contract.json`, committed, compared per type and named both ways                     |
| 4   | `docs/field-registry.md` §7 — the document, what a grid may build from each flag, and what never appears       |
| 5   | Nothing added: the existing en/fa parity test covers every new domain because it reads the catalogs            |

**Localisation is registration, not plumbing.** `formField` and `contentField` joined `TRANSLATABLE`
and `ENTITY_SOURCES` alongside the `setting`, `specKey` and `profileField` entries that already
existed, and every emitter calls the SAME `localiseMetadataInput`. The admin translate surface,
coverage reporting and the batched loader cover all five for free — the property M28 was built for,
and it held.

**The snapshot is of the CONTRACT, not the payload**, which is the risk the task records. It pins
each type's `kind`, `strictness`, `onEmpty`, `valueSchema`, controls, resolvers, capability ceiling
and the surfaces that accept it. `label` is deliberately absent: it is copy, it is translatable, and a
reworded label is not a contract break — an over-broad snapshot fails on every harmless change and
gets deleted a week later. Proved by sabotage: adding `date` to the spec surface fails naming the
type and showing the surface list that grew.

**A second test-isolation hole, of the same class as T34.5a's.** Entity translations are cached in
Redis and **an empty bundle counts as cached**, so a test reading before another wrote made the write
invisible. `resetDatabase` already flushed the currency, feature-flag, sale-rule and locale caches
"so a run is order-independent"; translations were missing from that list and now are not.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-35.1 — Conditional field visibility:** show field B when field A equals X. Deferred by the
  epic; trivial once the registry exists and it is the most common form request · target M35 follow-up · effort M.
- **IDEA-35.2 — Field-type plugin API:** let a white-label instance register its own type without
  forking. The epic defers it deliberately — internal registry first · target M36+ · effort L.
- **IDEA-35.3 — Typed-column storage for searchable fields:** Quark's EAV columns index well where
  JSON does not. T35.1b's declared value shape makes this possible later; measure first · target M43 · effort L.
- **IDEA-35.4 — Computed / derived fields:** a field whose value is an expression over others
  (full name, total). Recurs in every CMS · target M35 follow-up · effort M.
- **IDEA-35.5 — Field-level permissions:** the same idea as IDEA-33.1, and this is the milestone that
  makes it cheap — metadata already knows every field · target M35 follow-up · effort M.
- **IDEA-35.6 — Cross-surface field templates:** define "address" or "contact" once as a field-set and
  reuse it in content, forms and profiles · target M36 · effort M.
- **IDEA-35.7 — Deprecation on a field type:** mark a type deprecated so existing definitions keep
  working while new ones are refused — the mechanism the four-enum retirement wanted and lacked · target M35 · effort S.

## Risks & open questions

1. **This is a refactor across live data.** The parity suite (T35.1e) must be built and baselined
   **before** the port, not after. A parity suite written afterwards only proves the port agrees with
   itself.
2. **The lowest-common-denominator trap.** A registry that loses REFERENCE, ALBUM and TAXONOMY would
   be a regression dressed as unification. The per-surface allow-list is the mechanism that lets the
   union stay rich — T35.1d is not optional.
3. **Validation differences that are really bugs.** Fixing one during the port changes behaviour.
   T35.1a classifies every difference so each is a decision with a test, never a silent improvement.
4. **Open question:** do `BOOLEAN` (content/spec/setting) and `CHECKBOX` (form) unify into one type
   with a config flag, or stay distinct? T35.1a must answer it; it is the clearest case of one concept
   under two names.
5. **Open question:** should the spec system keep its own `SpecForm → SpecGroup → SpecKey` hierarchy
   at all once field-sets exist, or collapse into the registry? T35.2b touches it either way; the
   larger collapse may be a follow-up milestone.
6. **Sequencing:** M34 T34.5 depends on T35.1. If the owner wants M34 first, T34.5 must be pulled out
   of it rather than built on a fifth field system.
