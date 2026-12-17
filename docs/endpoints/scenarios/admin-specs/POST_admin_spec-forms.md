---
id: POST /admin/spec-forms/
auth: admin
feature: "—"
test: test/endpoint/admin/spec-forms.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "The key is immutable after create and is what a content type's `config.specFormKey` and a term's `specFormId` point at — so the format and uniqueness rules are enforced here or nowhere."
---

# POST /admin/spec-forms/ — scenarios

- **Auth:** admin · **Permission:** `specs.create`
- **Test:** `test/endpoint/admin/spec-forms.test.ts`

## The key is the join, and it cannot be corrected later

`updateFormBodySchema` carries a comment saying so — _"key is immutable after creation (type-config +
term attach reference it)"_ — and enforces it by listing three properties and closing the object. A
content type attaches a form by writing `config.specFormKey`, and a taxonomy term attaches one by
`specFormId`; a key rename would strand the first silently.

So the format rule and the uniqueness rule get their own scenarios rather than riding on a happy
path, because create is the only place either can be applied.

## A form is created empty, and that is a usable state

No group, no key, `isActive: true`. Resolving it for an entry yields a form with no groups rather
than an error, and `PUT /admin/entries/{id}/specs` on such an entry accepts an empty value set. The
scenario records it because "a template with nothing in it" is the state every form passes through
and the one a fixture is least likely to produce.

## The bundle's AC4 has no endpoint, and is satisfied by the shape of the join

The criterion asks that _attaching the same form to a type twice is idempotent or rejected per
contract rather than creating a duplicate attachment_. There is no attach endpoint in this bundle —
or anywhere. A content type attaches a form by writing `config.specFormKey`, a **scalar** on the
type's config, and a taxonomy term by `specFormId`, a scalar column. A duplicate attachment is not
a state either can hold.

So AC4 is satisfied by construction rather than by a guard, and the honest scenario asserts that:
writing the same key twice leaves one value, through the endpoint that actually does the attaching.
`test/integration/admin-spec-forms.test.ts` owns the active-only half of that rule and is referenced
rather than repeated.

## Not applicable

- **ownership** — a template is instance-wide (T33.5a).
- **feature-gate**, **ratelimit**, **locale**, **pii**, **list** — no flag, no limiter, no
  translatable input on create, no user, not a collection read.

## Scenarios

| #   | Given / When                                                                                               | Then                                                                                                                                                  | Class                     |
| --- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| S1  | A form with a description                                                                                  | 201; the row persists with `isActive: true`                                                                                                           | `happy` · `round-trip`    |
| S2  | A second form with `isActive: false`                                                                       | 201; stored deactivated                                                                                                                               | `happy` · `round-trip`    |
| S3  | The same key twice                                                                                         | 409; **one** row exists                                                                                                                               | `conflict`                |
| S4  | A key with a space or an uppercase letter                                                                  | 400 `REQUEST_VALIDATION` naming `key`                                                                                                                 | `validation`              |
| S5  | A body with no `name`, then one with no `key`                                                              | 400 each with `details.fields`                                                                                                                        | `validation`              |
| S6  | The freshly created form read back                                                                         | 200 with an empty `groups` array — an empty template is a state, not an error                                                                         | `happy`                   |
| S7  | No cookie, then a garbage token                                                                            | 401 both; nothing created                                                                                                                             | `unauth`                  |
| S8  | An admin holding `media:manage` only                                                                       | 403; nothing created                                                                                                                                  | `forbidden`               |
| S9  | An audit row after a create                                                                                | one `spec_form.create` event naming the row                                                                                                           | `round-trip`              |
| S10 | The same form attached to one content type twice                                                           | 200 both times; `config.specFormKey` holds one value — a duplicate attachment is not a representable state (AC4)                                      | `conflict` · `round-trip` |
| S11 | An operator of another organisation (a tenant) who holds the permission, writing a spec form, group or key | 403 `FORBIDDEN`, key `spec.forms_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`               |
