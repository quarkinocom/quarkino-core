---
id: POST /admin/entries/
auth: admin
feature: "—"
test: test/endpoint/admin/entries.test.ts
dependsOn:
  - POST /admin/content-types/
  - POST /admin/content-types/{id}/fields
settings: []
i18n: error messages only
notes: "Field VALUES are validated here against the type's field configuration — 422 VALIDATION_FAILED with details.fields, deliberately a different code from the 400 for a malformed request."
perf:
  notBenchable: "`slug` is unique per (type, locale), so a load test either measures 409s or measures body generation"
---

# POST /admin/entries/ — scenarios

- **Auth:** admin · **Permission:** `content.*.create`
- **Depends on:** `POST /admin/content-types/`, `POST /admin/content-types/{id}/fields`
- **Test:** `test/endpoint/admin/entries.test.ts`

## Two kinds of invalid, two status codes, and the distinction is worth keeping

This endpoint refuses in two different ways and they are not interchangeable:

| What is wrong                                                           | Code                     | Carries `details.fields` |
| ----------------------------------------------------------------------- | ------------------------ | ------------------------ |
| the **request** — a missing `title`, an unknown property                | `400 REQUEST_VALIDATION` | yes                      |
| a **field value** — `score: 99` where the field's config says `max: 10` | `422 VALIDATION_FAILED`  | yes, naming `score`      |

Both name the offending field, which is what T30.31 AC3 asks for, and the 422 is the more interesting
half: the rule it enforces was written by an operator into a content field's `config`, not by a
developer into a schema. `{"score":"Must be at most 10."}` comes out of the field registry's own
validator.

This is worth contrasting with **#833**, filed against the content-field admin endpoints, where
config rejections are a bare `BAD_REQUEST` with no field pointer. The entry path does the thing #833
asks for. Whoever takes #833 should read this endpoint first: the shape already exists in the codebase
and does not need inventing.

A missing **required** value is refused here too, with `"This field is required."` — so an entry
cannot reach a publishable state carrying an empty required field, and there is no second gate at
publish time. Stated in the publish document as well, because a reader looking for publish-time
validation should know why there is none.

## The accepted property that did nothing, and what now keeps the two paths honest

`isTemplate` was declared on the request schema — at length, with the reasoning for its list default —
defaulted by the service as `body.isTemplate ?? false`, and carried in the repository's
`EntryCreateData`. `createEntry` then built its `prisma.entry.create` data literal key by key, and
this key was not among them. The row took the column default, the `201` said `isTemplate: false` to a
caller who had sent `true`, and nothing reads a response back to notice (**#860**).

It is the failure mode of writing a literal key by key rather than spreading. The technique is a
deliberate one here — it means the row can only ever hold what the contract declares — and its cost
is that a new column is one forgettable line away from being silently ignored. So the repair is not
the key: it is `test/endpoint/_meta/entry-scalar-writes.test.ts`, which derives both sides from the
code and fails when a property BOTH request schemas accept is persisted by only one of the two write
paths. One more assertion about `isTemplate` would not have caught this one and will not catch the
next.

Two columns the update writes are classified there rather than added to the create —
`scheduledPublishAt` and `scheduledUnpublishAt` — and the classification is machine-checked in the
only way that matters: it holds **only while the create request schema does not declare them**.

## A template cannot be born published, and that is the schema's doing

`status` is not a property of the create request at all, and the schema is strict, so
`{ isTemplate: true, status: "PUBLISHED" }` is a `400 REQUEST_VALIDATION` — the state
`entries_template_never_published` refuses is unreachable from this endpoint by construction rather
than by a guard. The reachable order is the other one, and S10b asserts it: create the template, then
try to publish it, and `publishEntry`'s refusal still stands. The rules were written when a template
could only arrive by `PATCH`; they do not depend on how it arrived.

🔴 The same re-check found something the issue did not name: a **file** can publish a template.
`publishEntry` calls itself the one place `status: "PUBLISHED"` is written and the entries importer is
a second place that knows nothing about templates. The database constraint holds — the row is
reported as a failed row, not written — but only in the importer's best-effort mode; the preview and
the all-or-nothing mode throw instead of reporting. That is **#1090**, with the measurement in it.

## The slug, the url-key, and which one is stable

`slug` is what the public route resolves by and an operator may change it later; renaming it on a
published entry creates a redirect row so the old URL keeps working (M47).

`urlEncode` is generated from the **title** at create time and **frozen** — never regenerated on a
title edit, so links persist. It is de-duplicated against the type's existing url-keys, including
soft-deleted ones (`listUrlEncodesForType` applies no `deletedAt` filter), which is what keeps a
deleted entry from colliding with a new one.

One latent sharp edge, recorded rather than filed because it is not reachable today: the create's
catch maps **any** P2002 to `entry.slug_exists`, and there are two unique constraints on this table.
A `urlEncode` collision would report a slug conflict. `buildUrlKey` de-duplicates first, so it cannot
currently happen — it is one edit away from being a misleading error.

## Lenses

- **operator** — claimed a create should say what fields the type wants. Dismissed:
  `GET /admin/field-metadata/content/{key}` is that surface.
- **ui** — claimed the panel renders inline errors from `details.fields`, so the 422 must carry it.
  It does; S3 asserts the field name, not just the status.
- **customer** — claimed a draft must not be publicly readable on creation. Entries are created
  `DRAFT`; asserted in the publish document's S1.
- **super-admin / ux** — dismissed.

| #    | Given / When                                                                       | Then                                                                                                                | Class              |
| ---- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1   | a minimal entry of a routable type                                                 | 201 with `status: DRAFT`; the row exists with the given slug and data                                               | happy + round-trip |
| S2   | an entry carrying a value the type's field accepts — a different shape             | 201; `data` persisted with the value, and `urlEncode` derived from the title                                        | happy + round-trip |
| S3   | 🔴 a value outside the field's configured range                                    | **422 `VALIDATION_FAILED`** with `details.fields` naming the field; no row created                                  | validation         |
| S4   | 🔴 a missing required value                                                        | 422 naming the field, `"This field is required."`; no row created                                                   | validation         |
| S5   | a missing `title`; an unknown property                                             | **400 `REQUEST_VALIDATION`** with `details.fields` — a different code from S3/S4                                    | validation         |
| S6   | a `slug` another entry of the same type and locale already holds                   | 409 `CONFLICT`; still exactly one entry with that slug                                                              | conflict           |
| S6b  | 🔴 `slug: "filters"`, `slug: "Filters!"`, and a rename onto it                     | **422** naming `slug`, the reserved names listed in the message; nothing written, the rename refused (#959)         | validation         |
| S6c  | `slug: "filters-for-authors"`                                                      | 201 — the collision is a whole segment, not a prefix                                                                | validation         |
| S7   | a `contentTypeId` that does not exist                                              | 404 or 400 in the standard envelope, never a 500; no row created                                                    | notfound           |
| S8   | no cookie; then a garbage token                                                    | 401 both times; no row created                                                                                      | unauth             |
| S9   | an admin holding `media:manage` instead of `content:manage`                        | 403; no row created                                                                                                 | forbidden          |
| S10  | 🔴 `{ isTemplate: true }`                                                          | 201 saying `isTemplate: true`, and the row carries it                                                               | round-trip         |
| S10b | 🔴 `{ isTemplate: true, status: "PUBLISHED" }`, then publishing a created template | 400 `REQUEST_VALIDATION` (`status` is not a create property); the publish is refused and the template stays a draft | validation         |

**Not applicable:** `list`, `ownership` (org-scoped, covered by `entry-scope.test.ts`),
`feature-gate` (unflagged), `locale` (an entry names its own locale; the sisterhood is
`POST /admin/entries/{id}/translations`, a different bundle), `pii` (no user object beyond an author
id), `ratelimit` (admin default only).

## 🔴 The slugs the public router has taken (#959)

`/content/{typeKey}/filters` is a static segment and `/content/{typeKey}/{slug}` is a parameterised
one, and Fastify prefers the static — correctly, or the discovery route would be unreachable. Nothing
here reserved the name, so an entry slugged `filters` published, read back in the panel, and answered
a filter document at its canonical address. **A successful publish and a successful read of two
different documents**, with nothing anywhere saying they were not the same.

The reserved set is derived from the content router's route table, so a static route added later
reserves its own name, and it reserves only what actually shadows — `specs` is deliberately still
available. The check runs after the slug pipeline rather than on the raw input, because the pipeline
decides the stored value: `Filters` and `filters!` arrive at the same address.

The refusal is a **422 naming `slug`**, and `entry.slug_needs_alnum` moved to the same envelope with
it. `slug` is a request-body field the caller named — `docs/api-contract-standards.md` §1 — and one
endpoint answering a bad `slug` two ways is the defect W7.15 closed on four other surfaces.

## `translationOf` is read through the caller's reach (F-050)

The source of a translation is looked up as the caller looks up any entry. An id in another organisation, or an entry restricted to roles the caller lacks, answers 404 `entry.translation_source_not_found` (the answer a missing id gets) and creates nothing, so the id can neither be joined nor confirmed to exist.
