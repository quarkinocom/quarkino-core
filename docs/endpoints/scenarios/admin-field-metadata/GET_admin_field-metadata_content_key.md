---
id: GET /admin/field-metadata/content/{key}
auth: admin
feature: "—"
permission: content_types.view
test: test/endpoint/admin/field-metadata-endpoints.test.ts
dependsOn:
  - "POST /admin/content-types/"
  - "POST /admin/content-fields/"
settings: []
i18n: per-locale
notes: "🔴 The home of the three cross-cutting assertions: the 5x5 capability matrix, 403-before-404, and one field signature across all five surfaces."
---

# GET /admin/field-metadata/content/{key} — scenarios

- **Auth:** admin, `content_types.view` · **Test:** `test/endpoint/admin/field-metadata-endpoints.test.ts`

## Scenarios

| #   | class           | actor                | expectation                                                |
| --- | --------------- | -------------------- | ---------------------------------------------------------- |
| S1  | happy           | `content:manage`     | 200; the whole field signature, sixteen keys               |
| S2  | notfound        | `content:manage`     | 404 — no empty document invented for an absent type        |
| S3  | forbidden       | `forms:manage`       | 403                                                        |
| S4  | unauth          | guest                | 401                                                        |
| S5  | 🔴 forbidden    | each of five, minted | the whole 5x5 matrix — asserted once, for all five routes  |
| S6  | 🔴 forbidden    | `forms:manage`       | 403 precedes 404 — a refused caller cannot map what exists |
| S7  | 🔴 happy · list | four minted actors   | one field signature across all five surfaces (AC 1)        |

S5, S6 and S7 are asserted once and live here because each anchors on the content route. The other
four documents carry their own four and refer back.

## 🔴 The matrix, and why this is the first surface in the lane that has one

| route            | permission            | capabilities that grant it               |
| ---------------- | --------------------- | ---------------------------------------- |
| `/content/{key}` | `content_types.view`  | `content:manage`                         |
| `/form/{key}`    | `forms.view`          | `forms:manage`                           |
| `/spec/{key}`    | `specs.view`          | `specs:manage`                           |
| `/setting/{key}` | `settings.view`       | `settings:manage`                        |
| `/profile`       | `profile_fields.view` | `users:manage` **and** `settings:manage` |

Five routes, five capabilities, and exactly one off-diagonal cell. S5 asserts all twenty-five.

It reads 404 as "the gate was passed": every keyed url in that scenario names a resource that does
not exist, so the status can only be about the gate. That is also what makes S6 worth asserting
separately — if the lookup ran before the check, a caller with no right to the surface could still
learn which content types, forms, spec forms and settings groups an instance has, by reading 404
against 403. The gate is an `onRequest` hook, so it wins; S6 pins that rather than trusting it.

S6 carries a positive control: the same two urls DO separate — 200 and 404 — for an actor allowed to
ask. Without it, "both are 403" is satisfied by any two urls that happen to fail.

## 🔴 The actor must be minted, and here is what `asAdmin` actually returns

| asked for         | resolves to   | actually holds                                            |
| ----------------- | ------------- | --------------------------------------------------------- |
| `content:manage`  | `editor`      | 6 — content, **forms**, media, menus, **specs**, taxonomy |
| `forms:manage`    | `editor`      | the same 6                                                |
| `specs:manage`    | `editor`      | the same 6                                                |
| `settings:manage` | `super_admin` | 37                                                        |
| `users:manage`    | `super_admin` | 37                                                        |

`asAdmin` collapses all five capabilities into two roles. An `asAdmin` content editor is also a form
and spec administrator and cannot witness three of the five gates at all; asking for `users:manage`
gets a super-admin. Every actor in this file is `asAdminWithCapability`.

This is why the neighbouring `field-metadata.test.ts` said "refuses the other four" and checked two:
with an `asAdmin` actor the other two answer 404, not 403, and a dropped assertion looks like nothing.
Its title now says what it checks and points here.

## Existing coverage, referenced rather than repeated

`field-metadata.test.ts` owns the contract: a content type created a moment ago serving metadata with
no deploy (AC 4), `readOnly` reporting the acting organisation's view and agreeing with a refusal that
already happens (AC 5), and localisation with `Content-Language` stamped. None of it is restated here.

## 🔴 Presentation in a stored config (#1015)

This surface spreads a definition's stored `config` into the metadata document, so a `width`, `icon`
or `cssClass` written into the row reached the wire — which AC 2 forbids at any depth, _including
inside a definition's stored config_. Repaired in W7.20 by stripping every presentation key in
`toFieldMetadata`, so the rule lives once rather than five times, and asserted against a poisoned
stored row in `test/endpoint/admin/field-metadata-endpoints.test.ts` for all five surfaces — with a
control per surface, because a document that carries no config at all would otherwise report green.
