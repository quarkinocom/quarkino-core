# T30.72 — What a resource's fields are (#641)

The five field-metadata endpoints, taken as endpoints. Rebased onto `a3c07970`. This branch does not
touch `docs/endpoints/INVENTORY.md`.

Closes #641.

## One defect, filed and skipped: #1015

**A metadata document serves presentation out of a definition's stored `config`, and the guard that
forbids it cannot fail.**

AC 2 says no response carries presentation at any depth, _including inside a definition's stored
`config`_. Reproduced through the front door, no database access:

```
POST /admin/profile-fields
{ "key": "national_id", "type": "text", "label": "National ID",
  "config": { "width": "half", "icon": "star", "cssClass": "danger" } }
→ 201

GET /admin/field-metadata/profile
→ 200, and the document contains "width", "icon" and "cssClass"
```

Measured on every surface:

| surface   | how the key reached storage                                   | on the wire |
| --------- | ------------------------------------------------------------- | ----------- |
| `profile` | **`POST /admin/profile-fields`, 201**                         | **yes**     |
| `content` | written directly; the create endpoint nulls an invalid config | **yes**     |
| `setting` | written directly                                              | **yes**     |
| `form`    | written directly                                              | no          |

`toFieldMetadata` spreads the stored config verbatim, and `config` is the one place in the response
schema where `additionalProperties` is not `false` — everywhere else that setting is what keeps a
surface-specific key off the wire. `form` is clean only because its emitter assembles config
explicitly from the DTO instead of spreading the row; that is a property of one emitter, not a rule,
which is why the other three leak.

**The guard is vacuous.** `FORBIDDEN_PRESENTATION_KEYS` is scanned recursively in
`test/unit/field-metadata.test.ts:182` — correct scan, right list — over documents built with
`config: { options: [...], minLength: 2 }`. Nothing ever puts a presentation key in. It cannot
distinguish "the emitter strips presentation" from "the emitter passes config through and my fixture
was clean", and it is the second. A guard for a stripping rule has to introduce the thing being
stripped.

Not fixed here: choosing between stripping on the way out and refusing on the way in is a contract
decision. The scenario is written, **fails today**, and is skipped against #1015 rather than weakened.
I unskipped it to confirm it fails for the stated reason before skipping it — it does, on `"width"`.

## 🔴 The first fully non-degenerate matrix in this lane, and what `asAdmin` hides

| route            | permission            | capabilities that grant it               |
| ---------------- | --------------------- | ---------------------------------------- |
| `/content/{key}` | `content_types.view`  | `content:manage`                         |
| `/form/{key}`    | `forms.view`          | `forms:manage`                           |
| `/spec/{key}`    | `specs.view`          | `specs:manage`                           |
| `/setting/{key}` | `settings.view`       | `settings:manage`                        |
| `/profile`       | `profile_fields.view` | `users:manage` **and** `settings:manage` |

Five routes, five capabilities, one off-diagonal cell. All twenty-five are asserted.

The matrix reads **404 as "the gate was passed"**: every keyed url in that scenario names a resource
that does not exist, so the status can only be about the gate. That also makes the ordering worth its
own scenario — if the lookup ran before the check, a caller with no right to a surface could still map
an instance's content types, forms, spec forms and settings groups by reading 404 against 403.

Measured, not assumed — `asAdmin` collapses all five capabilities into two roles:

| asked for         | resolves to   | actually holds                                            |
| ----------------- | ------------- | --------------------------------------------------------- |
| `content:manage`  | `editor`      | 6 — content, **forms**, media, menus, **specs**, taxonomy |
| `forms:manage`    | `editor`      | the same 6                                                |
| `specs:manage`    | `editor`      | the same 6                                                |
| `settings:manage` | `super_admin` | 37                                                        |
| `users:manage`    | `super_admin` | 37                                                        |

An `asAdmin` content editor is also a form and a spec administrator and cannot witness three of the
five gates; asking for `users:manage` gets a super-admin. Every actor here is `asAdminWithCapability`.

This explains an overclaim next door. `field-metadata.test.ts` had a test titled "lets a content
editor read content metadata **and refuses the other four**" whose body checks two — `/setting` and
`/profile`. With an `asAdmin` actor the other two answer **404, not 403**, so the two assertions could
not be written and their absence looked like nothing. The title now says what it checks and points
here; its assertions are unchanged.

## 🔴 AC 3 as written is false, and correctly so

AC 3 says an admin holding one surface's rights is refused _the other four_. On `/profile` that is not
true: `users:manage` reaches `profile_fields` read-only so an operator editing a customer can render
the editor, and `settings:manage` reaches it fully because deciding what the instance asks is
configuration. Both are written down with their reasons in `legacy-aliases.ts`, and #640 asserted the
write half of the same split.

A test written literally to AC 3 would redden on a deliberate design decision. The scenario asserts
what the code does — refused every surface its capability does not name — and says so.

## 🔴 A vacuous assertion I nearly shipped, caught by sabotage

The controller promises the document never names the permission that would grant a withheld field. My
first version of that scenario had two independent holes:

1. **The pattern.** A capability reads `content:manage`; a permission reads `content_types.view`. The
   pattern matched only the colon form — and it is the _permission_ the controller promises never to
   name. Both vocabularies are matched now, and the real documents still pass, so it is not
   over-matching.
2. **The fixture.** The content field carried no `writePermission`, so the branch that reads one never
   executed. Sabotage D leaked `field.writePermission` into the document and came back **green** — not
   because the assertion was wrong, but because nothing made the code run. A literal string reddened
   it, which is how I told the two apart. `contentType()` now sets a write permission by default and
   the realistic sabotage reddens.

That is the same defect I filed as #1015, in my own file, found the same way.

## Sabotage

Each anchor asserted unique, each **typechecked** before the run, each restored with
`git checkout -- <path>`.

| #   | sabotage                                                 | predicted     | measured                                      |
| --- | -------------------------------------------------------- | ------------- | --------------------------------------------- |
| A   | the form route gated on `content_types.view`             | matrix + form | 5 reddened, incl. the matrix and form S3      |
| B   | a surface-specific key added to the form emitter         | AC 1          | **green** — the response schema strips it     |
| C   | B, plus the field schema to `additionalProperties: true` | AC 1          | as predicted — AC 1 and form S1               |
| D   | `field.writePermission` leaked into `help`               | permission    | **green** — see above; fixture, not assertion |
| D′  | a literal permission string leaked into `help`           | permission    | as predicted, alone                           |
| D″  | D again, after the fixture sets a write permission       | permission    | as predicted, alone                           |

B and C are the two-layer shape: the emitter alone cannot leak a key because the schema strips it, and
the schema alone cannot because the emitter emits nothing extra. Only both together reach the wire.
A single-layer sabotage coming back green here is uninformative, not reassuring.

## Scenarios

`docs/endpoints/scenarios/admin-field-metadata/` — five documents.
`test/endpoint/admin/field-metadata-endpoints.test.ts` — **25 scenarios, 24 passing, 1 skipped on #1015.**

| endpoint                                  | scenarios                                                                            |
| ----------------------------------------- | ------------------------------------------------------------------------------------ |
| `GET /admin/field-metadata/content/{key}` | happy · notfound · forbidden · unauth · 🔴 the 5x5 matrix · 🔴 403-before-404 · AC 1 |
| `GET /admin/field-metadata/form/{key}`    | happy · notfound · forbidden · unauth                                                |
| `GET /admin/field-metadata/spec/{key}`    | happy · notfound · forbidden · unauth                                                |
| `GET /admin/field-metadata/setting/{key}` | happy · notfound · forbidden · unauth                                                |
| `GET /admin/field-metadata/profile`       | happy · forbidden · 🔴 two capabilities · unauth · 🔴 pii · 🔴 skipped (#1015)       |

The 403-before-404 scenario carries a positive control: the same two urls DO separate — 200 and 404 —
for an actor allowed to ask. Without it, "both are 403" is satisfied by any two urls that fail.

## What was already here

`field-metadata.test.ts` owns the contract and is not repeated: a content type created a moment ago
serving metadata with no deploy, `readOnly` reporting the acting organisation's view and agreeing with
a refusal that already happens, and localisation with `Content-Language` stamped. What was missing is
the endpoint shape — no describe title was `METHOD /path`, so `conventions.test.ts` mapped none of the
five inventory rows — the status classes, and the two assertions above that nothing covered.

## Checks

Measured on this branch, rebased onto `a3c07970` — not on the base it was written against.

- `npm run typecheck` — exit 0 (all four tsconfigs, including the strict test one).
- `npx vitest run test/endpoint/admin/field-metadata-endpoints.test.ts` — **25: 24 passed, 1 skipped**.
- `npx vitest run test/endpoint/admin` — **111 files, 3090 passed, 116 skipped**, 0 failed. The skips
  are other bundles' scenarios pinned to open issues; this file contributes one, the #1015 scenario.
- `npx vitest run test/endpoint/_meta/` — **21 files, 146 passed**.
- `npm run lint` — exit 0, and `npx prettier --check .` clean **repository-wide**, run _after_ the
  rebase. Before it, this branch inherited ten dirty files from `e6344046` that were none of its own
  (#1021); a format check run before a rebase measures a tree the push does not publish.
- `npx eslint` and `npx prettier --check` — clean on everything this branch touches.
- `npm run gen:inventory` — exit 0, the five rows complete, scenario counts 7 + 4 + 6 + 4 + 4 = 25,
  every row `☑ scen · ☑ tests · ☑ green`. The generated artefacts are **not** committed.

`perf: pending` on all five.

### A note on running the generator at all

`gen:inventory` did not run on `main` while this branch was being written — three `admin-orders`
scenario documents carried an unquoted YAML flow sequence (#1005, filed from #640). I patched them
locally to verify my own rows and restored them; nothing from that is in this branch. The fix landed
in `198b824f`, and on the rebased tree the generator runs clean with no local patching.

While verifying my rows against that failure I also established, and then **retracted**, a claim that
the crashed generator leaves a plausible-but-wrong `INVENTORY.md`. It does not — it validates the
whole corpus before writing anything and fails closed. I had read the file only after the failure and
never before it, so the observation could not separate "the crash wrote this" from "this was already
here". Retraction on #1005 and in the T30.71 report, which this branch also corrects.

It also validates `dependsOn` against real endpoint ids, and four of mine were wrong by a trailing
slash. I fixed them by checking every value I had written against the inventory's id set in one pass
rather than by re-running the generator each time — it reports only the first file that fails, which
is the same fix-and-re-run loop #1005 describes.
