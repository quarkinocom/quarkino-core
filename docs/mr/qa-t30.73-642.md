# T30.73 — The rules an upload is accepted under (#642)

The seven upload-policy endpoints, taken as endpoints. Rebased onto `a44affa3`. This branch does not
touch `docs/endpoints/INVENTORY.md`.

Closes #642.

## Two defects filed

### 🔴 #1024 — AC 1 asks for an operator who cannot exist

AC 1: "Every route is gated on `media.config` rather than `media.create`: an operator who may add a
photo to the library may not thereby decide what any file is allowed to be."

**No such actor is expressible.** Measured by expanding every capability in the system through
`permissionsForCapabilities`:

| capability     | media.list | media.view | media.config | media.create |
| -------------- | ---------- | ---------- | ------------ | ------------ |
| `media:manage` | yes        | yes        | yes          | yes          |

Nothing else grants any of them. And a role cannot hold a fine permission directly — `resolveGrants`
reads `RoleCapability` rows and there is no `RolePermission` model. So the three gates the routes
declare are one gate: every actor passes all seven routes or none, and whoever may add a photo may
also raise a byte ceiling, widen an allowed-type list or delete a policy.

The mechanism to fix it is already in the codebase and used twice. `MANAGE_NOT_CONFIG` exists in
`legacy-aliases.ts` for exactly this, and `claims:manage` and `inventory_cost:manage` both use it,
each paired with a separate capability holding the `config` half. `media:manage` uses plain `MANAGE`.
The route layer needs no change — it already names `media.config` on the four writes, so it is
correct in advance of the capability that would make it bite.

### 🔴 #1026 — `upload.too_large` reports a rounded megabyte figure

`params: { mb: Math.round(ceiling / (1024 * 1024)) }`, in two places in `policy-enforcement.ts`.

| policy `maxBytes` |            | message rendered                              |
| ----------------- | ---------- | --------------------------------------------- |
| `1_000`           | 1 KB       | "larger than the **0 MB** this policy allows" |
| `500_000`         | 488 KB     | "larger than the **0 MB**"                    |
| `1_572_864`       | **1.5 MB** | "larger than the **2 MB**"                    |
| `5_242_880`       | 5 MB       | "larger than the 5 MB" ✓                      |

The third row is worse than the first. It states a ceiling **above** the real one, so an operator who
believes it re-exports at 1.8 MB and is refused again with the same sentence — the refusal is not
uninformative, it is misdirecting. AC 7 asks that the limit never arrive blank; it never does, it
arrives wrong.

Both paths render the same wrong sentence, because they compose the same function. That is the good
part: the T56.3 parity holds even in the error, and the fix lands in one place.

Skipped against #1026, not weakened.

## 🔴 AC 6's design, and the measurement that justifies it

AC 6 asks for a parity table "with each row's own expected verdict asserted first so a table that
stopped exercising a rule fails rather than agreeing with itself on the wrong answer". That clause
sounds like belt-and-braces. It is the whole test.

Sabotage: disable the type allow-list inside the shared `enforceDescriptor`.

| table                            | result     |
| -------------------------------- | ---------- |
| with each row's expected verdict | **fails**  |
| parity only, verdicts removed    | **passes** |

Both paths still agreed — they share the function — so a parity-only table stays green while the type
allow-list refuses nothing at all. I measured this rather than reasoning about it: I disabled the
verdict assertion with the sabotage still in place and watched the test pass.

**Two paths agreeing is evidence about drift, not about correctness.** It is worth having, and on its
own it is worth nothing.

The bytes in the table are real — a signature plus padding, so the sniff genuinely recognises the
file. A table built from arbitrary bytes would pass equally well if the sniff silently fell back to
the declared type, which is the one substitution the simulation is allowed to make and the real path
is not.

## 🔴 A correction to AC 10's own parenthetical

AC 10 warns that "a negative size compared against a ceiling silently answers yes". On this code it
does not. Measured with the schema's bound removed:

| input            | with the schema guard gone            |
| ---------------- | ------------------------------------- |
| `sizeBytes: -1`  | `accepted: false`, `upload.too_small` |
| `sizeBytes: 1.5` | **`accepted: true`**                  |

`enforceOuterSize` compares against `minBytes` **before** the ceiling, so a negative is caught by the
lower bound — two layers. A **fractional** size is caught by nothing but the schema's
`type: "integer"` — one layer. The dangerous input is the opposite of the one the criterion names,
and AC 5's "whole numbers of bytes at every boundary" rests on a single guard.

Recorded rather than filed: the schema does hold, and nothing reaches the service without passing it.

## 🔴 AC 3 — one reference is not enough to test three

`findPolicyReferences` runs three independent JSON-path queries — content fields, form fields, and a
content type's UGC block. A wrong path does not error; it returns an empty array and that arm refuses
nothing, silently. A scenario creating only a content field passes with the other two arms broken,
and a policy a form still names gets deleted, leaving that form's uploads to fall back to something
looser — the exact failure "a missing policy is a refusal, never a fallback" exists to prevent,
arriving through the delete path.

So the scenario references the policy from all three at once and asserts the message names all three
plus the count. Sabotage confirms both halves catch it independently.

## Sabotage

Each anchor asserted unique, each **typechecked** before the run, each restored with
`git checkout -- <path>`.

| #   | sabotage                                           | predicted   | measured                                          |
| --- | -------------------------------------------------- | ----------- | ------------------------------------------------- |
| A   | the form-field reference arm reads a bad JSON path | DELETE S3   | as predicted; the count also fell 3 → 2           |
| C1  | the type allow-list refuses nothing (shared)       | AC 6 table  | as predicted — and **parity-only passes**         |
| E   | the regenerate dedupe id made unique per call      | regen S2    | as predicted, alone                               |
| F   | the schema's bound on `sizeBytes` removed          | simulate S3 | as predicted — and see the AC 10 correction above |

## Scenarios

`docs/endpoints/scenarios/admin-upload-policies/` — seven documents.
`test/endpoint/admin/upload-policy-endpoints.test.ts` — **24 scenarios, 23 passing, 1 skipped on #1026.**

| endpoint                                      | scenarios                                                         |
| --------------------------------------------- | ----------------------------------------------------------------- |
| `GET /admin/upload-policies/`                 | happy · forbidden · 🔴 the AC 1 gate, across all seven routes     |
| `POST /admin/upload-policies/`                | happy + round-trip · conflict · validation                        |
| `GET /admin/upload-policies/{id}`             | happy · notfound                                                  |
| `PATCH /admin/upload-policies/{id}`           | happy + round-trip · 🔴 key immutability (AC 2)                   |
| `DELETE /admin/upload-policies/{id}`          | happy · system policy · 🔴 all three reference kinds · notfound   |
| `POST /admin/upload-policies/{id}/regenerate` | happy · 🔴 the dedupe id · notfound · forbidden                   |
| `POST /admin/upload-policies/{id}/simulate`   | 🔴 AC 8 · 🔴 AC 9 · AC 10 · notfound · 🔴 skipped · 🔴 AC 6 table |

`regenerate` is the endpoint the issue's "Current state" line calls reached by nothing, and it was.
Its scenarios assert the **job id** rather than the call count: two calls carrying one id is the
intended behaviour, and a count cannot tell that from two calls carrying two ids.

## What was already here

`upload-policies.test.ts` applies `describeCrud` — 401 on read and write, a garbage token, 403, the
collection read, an out-of-range page, a clean 404, create-and-persist, an invalid create naming its
field, update and delete — plus the AC 4 audit pair, the seeded-policy refusal, and the bounds
validation. `upload-policy-simulation.test.ts` owns the simulation's gate, its locale, and "stores
nothing". None of it is repeated. What was missing is the endpoint shape and, with it, the seven
inventory rows.

**Correcting a claim this report made earlier.** It said "no describe title in either neighbour is
`METHOD /path`, so `conventions.test.ts` mapped none of the seven inventory rows". Both halves are
wrong. `upload-policy-simulation.test.ts:22` is `describe("POST /admin/upload-policies/:id/simulate")`,
which is exactly that shape — and `slugFor` strips braces and collapses every non-alphanumeric run to
one separator, so `:id` and `{id}` produce the **same slug**. That file mapped fine.

What leaves an inventory row blank is something else entirely: `scripts/endpoint-inventory/lib.ts`
fills `test` from `record.test` and `scenarios` from `doc.scenarioCount`, both read out of the
**scenario document's front-matter**. No scenario document, no row — whatever the describe titles say.
The seven rows were blank because this area had no documents, which is what this branch adds.

## On actors, and why `asAdmin` is safe on this one surface

Unusually, it is. `asAdmin(app, ["media:manage"])` resolves to `editor`, which also holds content,
forms, menus, specs and taxonomy — but by #1024's measurement none of those grants a media
permission, so the over-resolution cannot widen anything this file asserts. The refusal actor is
`asAdminWithout(app, "media:manage")`, a role that genuinely lacks it, never an admin holding nothing.

## A note on running the generator

`gen:inventory` did not run on `main` at `08016031` — `admin-content/GET_admin_entries_filters.md`
declared `dependsOn: GET /admin/entries`, and the endpoint id has a trailing slash. Reported rather
than repaired here, since the document belongs to T30.116's lane; I patched it locally to verify my
own rows and restored it. **Fixed on main in `a44affa3`**, and this branch is rebased onto that, so
the generator now runs clean with no local patching.

This is a **different class** from #1005: that was unparseable YAML, this parses and names an endpoint
that does not exist. I validated my own seven documents against the inventory's id set before running
the generator, which is the only reason none of mine were in the same state — I made exactly this
mistake four times in #641.

## Checks

Measured on this branch, rebased onto `a44affa3` — not on the base it was written against.

- `npm run typecheck` — exit 0 (all four tsconfigs, including the strict test one).
- `npx vitest run test/endpoint/admin/upload-policy-endpoints.test.ts` — **24: 23 passed, 1 skipped**.
- `npx vitest run test/endpoint/admin` — **3226 passed, 123 skipped**, 0 failed. (The file count is
  not quoted: this run's output was tailed past it, and a number carried over from an earlier run on a
  different base is not a measurement of this one.) The skips are other bundles' scenarios pinned to
  open issues; this file contributes one, the #1026 scenario.
- `npx vitest run test/endpoint/_meta/` — **21 files, 146 passed**.
- `npm run lint` and `npx prettier --check .` — repository-wide, **after** the rebase.
- `npm run gen:inventory` — exit 0 on the rebased tree, no local patching; the seven rows come out
  complete, scenario counts 3 + 3 + 2 + 2 + 4 + 4 + 6 = 24. The generated artefacts are **not**
  committed.

`perf: pending` on all seven.
