---
id: POST /admin/content-fields/
auth: admin
feature: "—"
test: test/endpoint/admin/content-fields.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "#832 closed — an impossible range is refused at definition time, `min === max` is accepted, and an option value may be neither empty nor duplicated. #833 closed — every per-type config rejection is now `422 VALIDATION_FAILED` carrying `details.fields` with the path it failed at."
perf:
  notBenchable: "`key` is unique instance-wide, so a load test either measures 409s or measures body generation"
---

# POST /admin/content-fields/ — scenarios

- **Auth:** admin · **Permission:** `content_types.create`
- **Test:** `test/endpoint/admin/content-fields.test.ts`

## The config written here is the validation contract for every value, forever

A field definition is not a row that can be corrected later without cost: the moment a content type
attaches it and an entry answers it, the definition's `type` and `config` are what the value-time
engine will check every stored value against. `PATCH` cannot safely undo the choice — see that
document — so the create is the last cheap moment. That is why the bundle's weight is here.

Validation is split across two layers on purpose, and the split is worth knowing before writing a
test against it:

- **AJV, from the route schema** — `key` pattern, `label` non-empty, `type` in the enum, no unknown
  properties. Rejects with `400 REQUEST_VALIDATION` and `details.fields` naming the property.
- **`config-validation.ts`, from the service** — the per-type shape: `SELECT` needs options,
  `REFERENCE` a `refContentTypeKey`, `GROUP` at least one sub-field and ≤ 2 levels of nesting.
  Rejects with `422 VALIDATION_FAILED` and `details.fields` naming the **path inside the config**
  that failed — `config.options`, `config.refContentTypeKey`, `config.subFields`, and for a member
  three levels down, `config.subFields[0].config.subFields[0].config.subFields`.

The two layers answer with two statuses on purpose, and both carry the same `details.fields`
contract (#833). 400 is the schema half: the request did not match the shape the route declares.
422 is the service half: the shape was fine and a rule AJV **cannot express** was broken — the
per-type requirement depends on `type`, and the route's `configSchema` is
`{ type: ["object","null"], additionalProperties: true }`, which hands the whole object through
unexamined. Before #833 the second kind was a `400 BAD_REQUEST` with no `details.fields` at all, so
the panel — which renders inline errors from `details.fields` — showed an unattached banner: told
something about the form without being told where.

## Two range rules that nothing checks, in either layer

`minLength`/`maxLength` are columns, `min`/`max` are `config` keys on a NUMBER, and **no layer
compares the pair**. AJV checks each is a non-negative integer; `validateFieldConfig` copies `min`
and `max` through verbatim (`if (config?.min !== undefined) out.min = config.min`). Measured:

| Payload                                        | Was     | Now                                         |
| ---------------------------------------------- | ------- | ------------------------------------------- |
| `type: "NUMBER", config: { min: 100, max: 1 }` | **201** | **422**, naming `config.min` + `config.max` |
| `type: "TEXT", minLength: 50, maxLength: 5`    | **201** | **422**, naming `minLength` + `maxLength`   |

Neither was a cosmetic mistake. At value time the number type rejects below `min` and above `max`, and
the text type rejects shorter than `minLength` and longer than `maxLength`, so **the intersection is
empty and no value can ever be saved into the field**. The operator found out when an author could not
save a page, one layer and several days away from the form that accepted it — in an error about the
author's value.

Each bound was valid **alone**, which is all AJV can ask. `min`/`max` live in `config` and were copied
through verbatim; `minLength`/`maxLength` are columns and never reached the config validator at all.
The file header had stated the posture for years — "enforced at WRITE time: by value time the
definition is stored and the author has gone" — and did not enforce it for the one config that can
contradict itself.

**`min === max` is accepted.** A single-value range is a legitimate configuration, and refusing it
would be the guard inventing a rule; so are one bound alone, both absent, and `null` for either. S7b
is the control, and the sabotage that changes `>` to `>=` fails it alone.

**The PATCH checks the merged result, not the payload.** Lowering only `maxLength` under a stored
`minLength` is exactly the request a check on the body alone cannot see — the same posture the
icon-choice check on that endpoint already takes.

**Both bounds are named in `details.fields`, not one.** The scenario was written asking for a
pointer and wave 6 could not give it: a config rejection on this surface was `BAD_REQUEST` without
`details.fields`, and giving this one check a pointer would have made a third envelope for one kind
of refusal. So it took the shape its neighbours had, and **#833** moved them together — a
cross-field bound is semantic, AJV cannot express it either, and it is now 422 with the same
`details.fields` as everything else in this file. Both bounds are named because "the range is
impossible" is not actionable without them: an operator told only `minLength` is wrong has no way
to know whether to raise the floor or lower the ceiling.

## The option list is a vocabulary now, not just a shape

`SELECT`/`MULTISELECT` were checked for `options.length > 0` and each option mapped to
`{ value, label? }`. Nothing required `value` to be a non-empty string, and nothing rejected two
options with the same `value`: `[{ value: "a" }, { value: "a" }]` was stored as given.

Both are refused (#832, the "related, not filed separately" half — same branch, same request). An
option's **value** is what gets written into `entries.data` and what every later read matches on: an
empty one is an address nothing can hold, and two options sharing a value are one option with two
labels, the second unselectable and the stored value unable to say which was meant. Two options
sharing a **label** are untouched — the guard is about the value, and labels are free to repeat.

## Lenses

- **operator** — claimed the create should say what a field type needs before the submit, not after.
  Dismissed as a panel concern; `GET /admin/field-metadata` already serves the catalogue.
- **ui** — claimed the two 400 shapes cannot both be rendered inline. Survived → **#833**, now
  closed: the service half is a 422 carrying `details.fields`, so both render inline (row S8).
- **super-admin** — claimed a field definition is instance-wide with no tenant column, so one
  operator's key claims it for everybody. Survives as the S6 conflict row; that is the design.
- **customer / ux** — dismissed. No user object, no multi-step flow.

| #    | Given / When                                                                                                                                      | Then                                                                                                                                                                                                  | Class              |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1   | a minimal TEXT field                                                                                                                              | 201; the row exists with `isActive: true`, `config: null`, and is readable from `GET /{id}`                                                                                                           | happy + round-trip |
| S2   | a SELECT with two options and a `helpText` — a different shape                                                                                    | 201; `config.options` persisted in order, both option values present                                                                                                                                  | happy + round-trip |
| S3   | a GROUP with two sub-fields                                                                                                                       | 201; each sub-field normalised with `required:false` and `label` defaulted from `key`                                                                                                                 | happy + round-trip |
| S4   | `key: "Bad Key"`; then a missing `label`; then an unknown property                                                                                | 400 `REQUEST_VALIDATION` each time, `details.fields` naming `key`, `label`, then the extra                                                                                                            | validation         |
| S5   | a SELECT with no options; a REFERENCE with no type key; an empty GROUP                                                                            | 422 each time naming `config.options` / `config.refContentTypeKey` / `config.subFields`, and **no row is created** — the rejection is before the write                                                | validation         |
| S6   | a `key` another field already holds                                                                                                               | 409 `CONFLICT`; still exactly one row with that key, and it is the original                                                                                                                           | conflict           |
| S7   | `NUMBER` with `min: 100, max: 1`; `TEXT` with `minLength` above `maxLength`                                                                       | 422 `VALIDATION_FAILED`, `details.fields` naming **both** bounds (#832 · #833)                                                                                                                        | validation         |
| S7b  | `min === max`, one bound alone, both absent, `null` for either                                                                                    | 201 each — a single-value range is a configuration, not a mistake (#832)                                                                                                                              | validation         |
| S7d  | an option value that is empty; then two options sharing a value                                                                                   | 422 each, naming `config.options[i].value`; two options sharing a LABEL is still 201 (#832)                                                                                                           | validation         |
| S8   | a SELECT with `options: []`                                                                                                                       | 422 `VALIDATION_FAILED`, `details.fields` naming `config.options` (**#833**)                                                                                                                          | validation         |
| S9   | `config: { shared: true, unique: true }` on TEXT; `shared` beside a SELECT's options                                                              | 201 each; **both flags are in the stored row** beside the type's own extras (#877)                                                                                                                    | happy + round-trip |
| S10  | `config: { unique: true }` with no `shared`                                                                                                       | 422 naming `config.unique` — uniqueness across translations is incoherent without sharing (#877)                                                                                                      | validation         |
| S11  | `shared` inside `config.subFields[0].config`                                                                                                      | 422 naming the member's path — the claim table is keyed by a field key and nothing below the first level reads it (#877)                                                                              | validation         |
| S9   | no cookie; then a garbage token                                                                                                                   | 401 both times; no row created                                                                                                                                                                        | unauth             |
| S10  | an admin holding `media:manage` instead of `content:manage`                                                                                       | 403; no row created                                                                                                                                                                                   | forbidden          |
| S11  | a GROUP nested three levels deep                                                                                                                  | 422 `content.field_group_too_deep`, naming the nested path that broke the cap; no row created                                                                                                         | validation         |
| S12  | a SELECT marked `facet: true`; then on a MULTISELECT, inside a GROUP, and as `"yes"`                                                              | the first is stored with its flag (`false` stores nothing); each of the others is a 422 naming `config.facet` at its path, and no row is written (#1286)                                              | validation         |
| S12b | a SELECT with `variantOption: true`; `false`; then on a MULTISELECT, inside a GROUP, as `"yes"`, beside `facet`, beside `optionsFrom` (M79 T79.1) | stored and read back; stored as nothing; 422 at `config.variantOption` (and at `config.facet` beside a facet), no row                                                                                 | happy + validation |
| S13  | a SELECT with `config: { optionsFrom }` naming a list a unit contributes; then an unknown list, options beside it, and `facet` beside it          | stored as the name alone; the metadata offers the list's options and an entry write is held to them; each of the three is a 422 naming `config.optionsFrom`, `config.options`, `config.facet` (#1303) | validation         |

**Not applicable:** `notfound` (nothing is addressed by id), `list`, `ownership` (no owner column),
`feature-gate` (unflagged), `locale` (the authored `label` is echoed; translation is a separate
surface), `pii` (no user object), `ratelimit` (admin default only).
