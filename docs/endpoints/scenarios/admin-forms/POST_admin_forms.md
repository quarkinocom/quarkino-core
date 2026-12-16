---
id: POST /admin/forms/
auth: admin
feature: forms
test: test/endpoint/admin/forms.test.ts
dependsOn:
  - POST /admin/form-fields/
settings: []
i18n: n/a
notes: "Composition of a form from the shared field pool. The assignment rules are covered by test/integration/form-admin.test.ts and referenced rather than repeated."
---

# POST /admin/forms/ — creating a form and composing its fields

- **Auth:** admin (`forms.create` ← `forms:manage`) · **Feature:** `forms`
- **Test:** `test/endpoint/admin/forms.test.ts`

## What is here, and what is deliberately not

`test/integration/form-admin.test.ts` already covers the assignment rules: an unknown `fieldId`
(422 naming `fields`, #833), the same `fieldId` twice (the same), the `notifyEmails` normalisation
and a malformed address (400 from the schema's `format: email`), and a duplicate slug (409). Those are referenced rather than rewritten. Two tests of one rule
disagree the day the rule changes, and the rule here is not the interesting part of this endpoint.

What is written here is the scenario classes the bundle contract requires, plus the round-trip that
the existing coverage stops short of: S2 asserts one `FormField` row per assignment with its
`sortOrder`, `required` and `labelOverride`, rather than asserting the response echo.

## A form is composed, not authored

The fields come from the shared instance-wide pool (`FormFieldDefinition`, T30.53's bundle). The
assignment carries only what is per-form: order, whether it is required here, an optional label
override, and the visibility condition. That split is what lets one `email` definition serve every
form and keeps a submission's snapshot comparable across them.

The consequence worth knowing at this endpoint: creating a form never creates a field. A form
referencing a definition that is later retired keeps working, because retirement is `isActive` and
not deletion.

## Organisation

The new row takes the organisation from the **administrator**, not from a default —
`request.adminUser!.organization.id`, passed explicitly. That is #707's fix and it is asserted in
`test/integration/organization-of-a-created-row.test.ts` against a non-root organisation, which is
the one arrangement where the constant and the correct answer differ. Not repeated here.

## Not applicable

`ownership` — no owner column. `list` — not a collection read. `locale` — the title and
acknowledgement copy are author strings; per-locale values live in the translation store and are
written elsewhere. `ratelimit` — no `config.rateLimit` on an authenticated back-office write.

| #   | Given / When                                       | Then                                                                                     | Class              |
| --- | -------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------ |
| S1  | A form with description, status and a honeypot key | 201; every column persists as sent                                                       | happy · round-trip |
| S2  | A form with two assignments, given out of order    | 201; two `FormField` rows, each with its own `sortOrder`, `required` and `labelOverride` | happy · round-trip |
| S3  | `title` omitted                                    | 400 `REQUEST_VALIDATION` naming `title`                                                  | validation         |
| S4  | `slug: "Contact Us"`                               | 400 naming `slug`, and no row is created                                                 | validation         |
| S5  | A slug that already exists                         | 409 `CONFLICT`; one row, and the first form's title unchanged                            | conflict           |
| S6  | No credentials, then a garbage token               | 401 for both, no `error.details` on the anonymous one, and no row created                | unauth             |
| S7  | An admin without `forms:manage`                    | 403 `FORBIDDEN`, and no row created                                                      | forbidden          |
| S8  | `forms` disabled                                   | 404 `NOT_FOUND`, and no row created                                                      | feature-gate       |
| S9  | A Persian title and acknowledgement body           | 201; both survive the round trip byte for byte                                           | happy · round-trip |
