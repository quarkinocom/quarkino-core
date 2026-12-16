---
id: GET /admin/form-fields/
auth: admin
feature: forms
test: test/endpoint/admin/form-fields.test.ts
dependsOn:
  - POST /admin/form-fields/
settings: []
i18n: n/a
notes: "The field picker. Paginated and filterable since #823; `isActive` omitted still returns both, because this is the screen that brings a retired field back."
---

# GET /admin/form-fields/ — the form-builder's field picker

- **Auth:** admin (`forms.list` ← `forms:manage`) · **Feature:** `forms`
- **Test:** `test/endpoint/admin/form-fields.test.ts`

## What it is for

This is the first read the form builder performs: the catalogue an author picks from when
composing a form. It is not a report and nobody browses it — it exists to fill a control.

That framing is what made its shape wrong rather than merely unusual — a control filled from an
unbounded read is a control that stops working on exactly the instances that have been used the
longest.

## The list is a page of the catalogue, and says how many there are

`listFieldDefinitionsPage` takes the baseline ascending list contract (sort, `createdFrom` /
`createdTo`, `page`, `pageSize`) plus two dimensions of its own — `type` and `isActive` — and
`fieldListResponseSchema` carries `total`, `page` and `pageSize` as required properties. One
`where` feeds both the rows and the count, inside a `$transaction`, so a `total` counted from a
different predicate than the rows is not writable here.

Until #823 it was `findMany({ orderBy: { createdAt: "asc" } })` with no `skip`, no `take` and no
filter, and `fieldListResponseSchema` was `{ fields: [...] }`. The sweep built to refuse exactly
that — `test/endpoint/_meta/list-pagination-contract.test.ts` — passed, because the schema was
named in its `EXEMPT` map:

```
fieldListResponseSchema: "one form's fields — reordering needs all of them",
formSchema: "one form's fields",
publicFormSchema: "one form's fields",
```

**The reason belonged to the two entries beneath it.** `formSchema` and `publicFormSchema` do
describe one form's fields and are correctly exempt. `fieldListResponseSchema` was used in one
place only, this endpoint, and `FormFieldDefinition` is declared
`global_("the reusable field vocabulary.")` in `services/authz/scoped-tables.ts` — so the array
was every field every organisation had ever created.

The exemption matcher works on the schema **name**; nothing compared the stated reason against
the schema it was attached to. The file's own doctrine is that an exemption without a reason is
indistinguishable from an oversight. An exemption with the _wrong_ reason is worse: it is
indistinguishable from a decision, and it is why this survived the guard that exists for it.
**#845 is the structural half of the repair** — the map is now two maps, one claiming _this is a
collection that deliberately does not page_ and one claiming _this is not a collection at all_,
and each is checked against the shape of the schema it names. Prose still cannot be checked; the
class can.

The growth was never hypothetical: fields are retired with `isActive`, not deleted —
deliberately, "so a retired field disappears from the picker without breaking historical
submissions" — so the catalogue only ever gets longer.

## A retired field is still returned

The read does not filter on `isActive`. The flag travels and the caller decides. S3 asserts the
flag is legible rather than that the row is absent, because filtering here would make a
deactivated field invisible to the screen that has to reactivate it.

## The lenses

- **operator** — `?type=` narrows the picker to one field type and `?isActive=` to the live half
  of the catalogue (#823). Searching by KEY is still not offered: the contract has no text
  dimension, and adding one to this endpoint alone would give the panel a vocabulary the other
  lists do not have. Recorded here rather than filed, because the two filters are what the
  picker's own screen asks for.
- **super-admin** — one organisation's authors see and pick another's field definitions. This is
  the recorded instance-wide decision, not a leak: the catalogue is a vocabulary, and a vocabulary
  scoped per tenant would let two organisations disagree about what `full_name` means. Dismissed,
  and written down so the next session does not re-derive it.
- **ui** — the response gives the builder everything it needs to draw a field control in one call
  (type, options, bounds, help text), which is why no `?include=` exists. Dismissed.
- **customer** — no user object is in the response at any depth; S7 asserts it over the whole
  serialised body rather than key by key.
- **ux** — dismissed: this read has no failure a person sees, other than being slow.

## Not applicable

`round-trip`, `conflict` — a read with no body. `ownership` — the model
has no owner and no organisation column, so the class is not expressible. `locale` — the labels
are the author's own strings and are not in the translation store on this surface. `ratelimit` —
this endpoint carries no `config.rateLimit`.

| #   | Given / When                                                                                  | Then                                                                                                                       | Class              |
| --- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | An admin with `forms:manage` reads the catalogue on a fresh instance                          | 200 and `fields: []` — the empty set, not a 404                                                                            | happy · list       |
| S2  | Three fields exist: a bounded TEXT, a SELECT with two options, a FILE naming an upload policy | 200; all three come back oldest-first, and `maxLength`, `options` and `config` each survive the read                       | happy · round-trip |
| S3  | A field has `isActive: false`                                                                 | 200; the row is still listed and reports `isActive: false`                                                                 | happy              |
| S4  | No credentials                                                                                | 401 `UNAUTHORIZED`, and `error.details` is absent — the guard answers in `onRequest`, ahead of the validator (#78)         | unauth             |
| S5  | `access_token=not.a.jwt`                                                                      | 401 `UNAUTHORIZED`                                                                                                         | unauth             |
| S6  | An authenticated admin whose role lacks `forms:manage`                                        | 403 `FORBIDDEN`                                                                                                            | forbidden          |
| S7  | Any successful read                                                                           | no `passwordHash`, `twoFactorSecret`, `recoveryCodes` or raw token at any depth of the body                                | pii                |
| S8  | `forms` is confirmed enabled, then disabled and the flag cache busted                         | 200 first, then 404 `NOT_FOUND` — the pre-check is what stops the scenario passing vacuously                               | feature-gate       |
| S9  | 25 fields exist and the caller sends `?limit=5`, then `?pageSize=5`                           | 400 `REQUEST_VALIDATION` for the parameter this list does not have; 200 with five rows and `total: 25` for the one it does | validation · list  |
| S10 | 25 fields exist and the caller walks pages 1, 2 and 3 at `pageSize=10`                        | 10 · 10 · 5 rows, all 25 ids distinct — a page that repeats page one carries the metadata and truncates anyway             | list               |
| S11 | One live field and one retired one; read unfiltered, then `?isActive=false`                   | both rows unfiltered; only the retired one filtered, and `total` counts the FILTERED set                                   | list               |
| S12 | A TEXT and a SELECT exist; `?type=SELECT`, then `?type=TELEPATHY`                             | 200 with the SELECT alone and `total: 1`; 400 `REQUEST_VALIDATION` for a type the enum does not know                       | list · validation  |
| S13 | Two fields exist; `?sort=-createdAt`, then `?sort=created_at`                                 | 200 newest-first; 400 — the alias is the API vocabulary, the column name is not                                            | list · validation  |
