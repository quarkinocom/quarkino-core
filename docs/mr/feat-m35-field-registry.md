## Summary

The system knew what a "select field" was in **five separate places** — four enums, four
validators, four option shapes. A phone field could not be used in content; a reference field
could not be used in a form. This branch replaces them with **one registry and one engine**: a
field type is declared once, and content, forms, spec sheets, settings and the new profile-fields
surface all draw from it.

Adding a field type now makes it available everywhere at once, and the per-surface allow-list is
what keeps that safe — no surface gained a type it did not already have, with one deliberate
exception recorded below.

## Scope

Nineteen commits, fourteen sub-tasks: **T35.1a–e**, **T34.5a–c** (profile fields, moved into this
milestone on 2026-08-27), **T35.2a–c**, **T35.3a–c**. Breakdown and the record of every decision:
`docs/milestones/M35-unified-field-registry.md`; the vocabulary inventory and every difference
between the four validators: `docs/field-registry.md`.

Closes #44, #45, #46.

## Key changes

### One registry, four adapters

| Area                       | Before                                | After                                              |
| -------------------------- | ------------------------------------- | -------------------------------------------------- |
| Vocabulary                 | 4 enums, 42 values, 21 names          | 19 registered types, one key each                  |
| Validation                 | 4 validators, each with its own rules | 1 engine; the 4 files are adapters                 |
| `field-validation.ts` etc. | decided what a date/email/option is   | resolve, map to a spec, render messages            |
| Surface safety             | provided physically by 4 enums        | `SURFACE_TYPES` allow-list, enforced at write time |

Where the surfaces genuinely disagreed, the difference lives **on the definition** —
`strictness` (a spec sheet reads strictly, D1) and `onEmpty` (what an unprovided value writes,
D4) — never as a branch inside the engine.

The enums stay as the stored and wire vocabulary. Retiring the columns would turn `type: "TEXT"`
into `type: "text"` on every admin request and response; retiring their **behaviour** is what the
milestone asked for, and that is done.

### Profile fields — the fifth surface

A new `ProfileFieldDefinition` model, with answers in the `users.metadata` JSONB column whose
first-migration comment already promised exactly this. It is the first surface with no legacy enum
and no validator of its own, so it is the proof the registry is genuinely shared: nothing under
`src/services/user/profile-fields/` knows what a date or an option list is, and neither does its
config validator, which reads each type's declared `configSchema`.

Presence and obligation are separate role sets, per surface, with `required` meaning "must be
true" for a boolean. A `unique` field is a **partial unique index**, not a check that races.

### Repeatable field-sets

`GROUP`'s mechanics were lifted into `capabilities/repeatable.ts` so any type may declare them.
An album item is now a declared field-set — it can carry a photographer or a year, and can drop a
field it does not want. **There is no migration: the default item field-set IS the old fixed
shape**, so stored values and the public payload (including key order) are unchanged.

### The metadata contract

One document per resource describes any field on any surface, so a panel generates editors,
filters and columns instead of hardcoding a screen apiece. It carries **no presentation** — no
widths, colours, icons or class names, enforced by `additionalProperties: false` and asserted
recursively, including inside a stored `config`.

Capability flags are the type's ceiling **intersected** with a real declaration
(`defineListContract` #544, or an admin-search provider). Metadata that promises a filter the
query layer does not have is worse than no metadata: the panel renders the control, the control
returns everything, and nobody can tell whether the filter ran.

### The parity harness

`test/unit/field-parity.test.ts` runs **685 comparisons** derived from the four enums against a
baseline captured from the four validators **before** any of them delegated. A suite written after
the port only proves the port agrees with itself.

It earned its keep twice: it caught two behaviour differences the inventory had missed (D13, D14)
and, later, a real regression where a gallery item written as a bare id string was refused.

## Testing & verification

- `npm run typecheck` (4 projects) · `npm run lint` (`--max-warnings=0`) · `npm run format:check`
- `npm run gen:inventory:check` · `npm run gen:bundles:check`
- Full suite: **429 files / 3579 tests**, up from 418 / 3476 at the branch point
- Endpoints 444 → **456**; bundles 63 → **65** (both new bundles appended as phase 3, so no
  existing bundle id moves)
- Every claim probed by sabotage: break the code, watch the guarding test fail, restore. Recorded
  per sub-task in the milestone doc.

## Behavior / compatibility

**Four deliberate behaviour changes**, each approved and each recorded in `docs/field-registry.md`
with its source. Three refuse a payload a public endpoint accepts today — which is the point: each
currently _succeeds_ while recording something the sender did not mean.

| #       | Before                                                                       | Now                                                                                          |
| ------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **D5**  | A ticked HTML checkbox posts `"on"`; the form validator recorded **`false`** | The wire encodings are values; anything unrecognised is refused, not answered for the sender |
| **D8**  | Spec sheets silently deduplicated a repeat; content and forms stored it      | Refused. JSON Schema's `uniqueItems` is a constraint, not a rewrite                          |
| **D9**  | Forms accepted `"3/4/2020"` via `Date.parse`                                 | One RFC 3339 rule — the one content already applied                                          |
| **D13** | `required` on a boolean meant three different things across four surfaces    | "Must be true" everywhere — the form's reading, and the stricter one                         |

Also: one definition of "not provided" across all surfaces (an empty array reaching
`Number("")` and being stored as **zero** is gone), and a setting's `IMAGE` resolves to the
registry's `file` type rather than content's `image`, which keeps its stored value a bare id.

**One deliberate widening:** the spec surface gains `group`, so a spec row can carry more than one
typed value — previously a key per variant, with the relationship between them living in the
operator's head.

Everything else is preserved: all four adapters keep their signatures and their English messages,
and the pre-existing suites pass unmodified except where they pinned one of the changes above.

## Migrations & ops

Three, all additive, none rewriting a row:

- `20260827120000_profile_field_definitions` — the new table, plus a GIN index on `users.metadata`
- `20260827140000_profile_field_visibility` — three array columns, defaulting to empty ("everyone",
  "everywhere"), so existing definitions are unchanged
- `20260827160000_spec_key_group` — `ALTER TYPE spec_key_type ADD VALUE 'GROUP'`

No one-off scripts, no config or env-var changes. Declaring a profile field `unique` creates a
partial index at that moment — a deliberate, admin-triggered DDL, documented in
`unique-index.ts`.

## Security 🔒

- **A profile field key reaches a statement as text**, naming both a JSON path and an index, and
  neither takes a bind parameter. `assertIndexableKey` is the injection boundary and re-checks on
  every call rather than trusting the stored row; hostile keys are probed in the tests.
- **`profile_fields` is its own permission resource** — readable under `users:manage`, managed
  under `settings:manage`, on the `orders`/`order_workflow` precedent. An operator who may edit a
  customer may not add a required question to every registration.
- **The allow-list is the safety of a shared vocabulary.** A public form cannot declare a
  `reference` or an `album`; a profile field cannot carry arbitrary HTML.
- **`readOnly` is derived, never declared** — from `isOverridable` (#153) and the acting
  organisation, with a test asserting the write path refuses exactly the keys it flags.
- Erasure/export classification updated for the new model (`personal-data.ts`), and
  `TABLE_SCOPE` classifies it as instance-wide with the reason.

## Reviewer guide

Start here, in this order:

1. **`docs/field-registry.md`** — the four vocabularies side by side, every difference D1–D14 with
   its decision, and §7's metadata contract. Reading this first makes the rest obvious.
2. **`src/services/fields/`** — `types.ts` (what a field type IS), `validate.ts` (the one entry
   point, with no surface parameter), `surfaces.ts` (the allow-list).
3. **`test/unit/field-parity.test.ts`** — the safety net, and the 41 recorded changes with the new
   answer each must now give.

Then the four adapters (`content/field-validation.ts`, `form/validation.ts`,
`spec/spec-validation.ts`, `settings/setting-value.ts`) to confirm none of them decides anything.

## Refs

Closes #44, #45, #46. Milestone: `docs/milestones/M35-unified-field-registry.md`.
Reads the list contract from #544 and the override rule from #153 rather than restating either.

## Checklist

- [x] All ACs met / DoD passed — per-sub-task tables in the milestone doc, including the two ACs
      that were met differently and say why
- [x] Green gate: typecheck · lint · format · full suite · generated artefacts
- [x] Docs updated: `docs/field-registry.md`, both milestone docs, OpenAPI via the route schemas
- [x] Two test-isolation holes found and fixed in the harness itself (leaked indexes, cached
      translations) — a run is order-independent again
