---
id: GET /admin/form-fields/{id}
auth: admin
feature: forms
test: test/endpoint/admin/form-fields.test.ts
dependsOn:
  - POST /admin/form-fields/
settings: []
i18n: n/a
notes: "The edit screen's read. Its 403 is returned for a missing id too, so an unprivileged caller cannot use the refusal to enumerate ids."
---

# GET /admin/form-fields/{id} — one definition

- **Auth:** admin (`forms.view` ← `forms:manage`) · **Feature:** `forms`
- **Test:** `test/endpoint/admin/form-fields.test.ts`

## What it is for

The edit screen's read. Everything the builder needs to redraw one field control: its type, its
options, its bounds, and — for a `FILE` field — the upload policy it names.

## The refusal that must not carry information

`requirePermission` runs in `onRequest`, before the handler ever looks the row up. An
unprivileged caller therefore gets the same 403 whether the id exists or not, and S6 asserts that
by comparing the two responses rather than by asserting each status separately. Written that way
on purpose: two independent assertions that happen to be 403 today would not notice the day one of
them became a 404, and a 404/403 split here is an id oracle for a caller who is authenticated but
not authorised.

The order is a property of the hook, not of this route, so this scenario is a witness rather than
a guard. It is worth having anyway — it is the assertion that would go red if the guard were ever
demoted to `preHandler`.

## `config` is on the admin read and not on the public one

`toFieldDefinitionDTO` carries `config`; `toPublicFormDTO` does not. The asymmetry is correct — a
visitor has no business knowing which upload policy governs a field — and it was also the second
half of the cause of **#821**: the public upload route resolved its field through the public DTO,
so the policy key was not reachable from the place the decision is made. S2 pins the admin half, so
that a fix for #821 which widened the public DTO instead of passing the key through could not
quietly drop the admin one.

**W6.22 repaired it without widening either side.** `uploadFormFieldFile` reads the policy from the
stored definition; the public descriptor still carries the same eleven keys it always did, and
`POST /admin/form-fields/` S8 asserts that list so a later fix cannot reach for the easy widening.
Which makes this asymmetry a standing rule rather than an accident of what the mapper happened to
omit: the admin read is where a field's configuration is legible, and the public one is where the
form is renderable.

## The lenses

- **operator** — S1 and S2 assert two genuinely different shapes, a bounded text field and a FILE
  field with a policy, because one golden row would not notice a mapper that drops `config`.
- **security** — the id oracle above, plus the two `unauth` shapes.
- **customer** — no user object at any depth; S7 walks the whole body.
- **ui** — one call is enough to draw the control; dismissed.
- **ux** — a 404 here is the field somebody else deleted between the list and the click. It is a
  clean 404 with the standard envelope rather than a 500, which is all this screen needs.

## Not applicable

`round-trip`, `validation`, `conflict` — a read with no body. `ownership` — the model has no owner
and no organisation column. `list` — not a collection. `locale` — author strings. `ratelimit` — no
`config.rateLimit` on the route.

| #   | Given / When                                                                 | Then                                                        | Class        |
| --- | ---------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------ |
| S1  | A TEXT field with `minLength` and `maxLength`                                | 200; the bounds and a null `options` come back on `field`   | happy        |
| S2  | A FILE field naming an upload policy                                         | 200; `config` reads back as `{ uploadPolicyKey }`           | happy        |
| S3  | A well-formed id matching no row                                             | 404 `NOT_FOUND` in the standard envelope, never a 500       | notfound     |
| S4  | No credentials, then a garbage token                                         | 401 `UNAUTHORIZED` for both                                 | unauth       |
| S5  | An admin without `forms:manage`                                              | 403 `FORBIDDEN`                                             | forbidden    |
| S6  | The same unprivileged admin asks for an id that exists and one that does not | the two statuses are equal, and both are 403 — no id oracle | forbidden    |
| S7  | Any successful read                                                          | no credential material at any depth of the body             | pii          |
| S8  | `forms` disabled                                                             | 404 `NOT_FOUND`                                             | feature-gate |
