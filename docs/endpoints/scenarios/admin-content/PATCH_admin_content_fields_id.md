---
id: PATCH /admin/content-fields/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/content-fields.test.ts
dependsOn:
  - POST /admin/content-fields/
  - POST /admin/content-types/{id}/fields
  - PATCH /admin/entries/{id}
settings: []
i18n: error messages only
notes: "#825/#827 closed — a rename over stored values is refused with the count and `force` MOVES them (audited); a type change over stored values is refused with no escape unless it is one of the two declared lossless widenings (#1089); the sub-field guard counts under the OLD key. #833 closed — a per-type config rejection is `422 VALIDATION_FAILED` carrying the path it failed at."
---

# PATCH /admin/content-fields/{id} — scenarios

- **Auth:** admin · **Permission:** `content_types.edit`
- **Depends on:** `POST /admin/content-fields/`, `POST /admin/content-types/{id}/fields`, `PATCH /admin/entries/{id}`
- **Test:** `test/endpoint/admin/content-fields.test.ts`

## The key is the address of every value ever stored under it

An entry's content lives in one JSON column, `entries.data`, and it is addressed **by the field's
`key`** — `data[f.key]` in `content-view.ts`, `field-validation.ts` and `shared-fields.ts` alike, and
`e."data" -> $fieldKey` in the repository's raw SQL. The `id` addresses the definition; the `key`
addresses the content.

So `key` is not a label. Renaming it is a schema migration performed by a text input, and this
endpoint used to perform it with no check on what was already stored. That is the whole subject of
this document.

## What actually happens today, measured

Measured on this branch, not inferred (the transcript is in the test file):

| Step                                                           | Was                                                  | Now                        |
| -------------------------------------------------------------- | ---------------------------------------------------- | -------------------------- |
| `PATCH { key: "title_line" }` on a field with one stored value | **200** — applied silently                           | **409**, naming the count  |
| `entries.data` immediately after                               | still `{"headline":"Hello world"}` — now unaddressed | unchanged, still addressed |
| the next entry save that sends `data`                          | **200**, and the row becomes `{"title_line":null}`   | writes the value it holds  |

The middle row is why this reads as harmless in review: nothing is lost at the moment of the rename,
so a test that stops at the 200 and checks the row still holds its value **passes**. The loss
happens one request later, in a different endpoint, to an operator who only meant to fix a typo in
the body text. The validation engine writes `null` for a declared field the payload does not carry
(`onEmpty: "null"`) and drops keys no definition claims — correct behaviour on its own, and
destructive when the declaration moved out from under the data.

`type` had the same shape with a different ending: `TEXT → NUMBER` over stored prose was accepted, and
the value was then unparseable by the field type that claimed it.

## The two changes get two different answers, because only one has a safe mechanism

**A rename is refused with the count, and `force` migrates.** The values are the same values; only
their address moves, and moving them is one statement. So the escape hatch does the right thing rather
than the destructive thing — unlike the item-field removal below, where `force` means "discard these",
because there a declaration is going away and nothing can be moved anywhere. The migration runs in the
same transaction as the definition write and is audited as `content.field_key_renamed`, carrying
`entriesMoved`, because "a rename was forced" says nothing about how much it touched.

**`EntryVersion` snapshots move too**, which is the arguable half. Rewriting a snapshot normally
falsifies a record; not here, because the VALUES are untouched and only the address moves. A version
exists so an editor can restore content, and a version addressed under a key nothing declares restores
nothing — it would re-orphan the values the rename just rescued, one rollback later.

**A type change over stored values is refused, with no escape — except two declared widenings
(#1089).** There is no value the system can write that means "this prose, as a number". `force` would
have to invent one or leave the same delayed loss, chosen on purpose, so there is no `force` for a
type change. An operator who needs a refused conversion can deactivate the field and declare another:
two visible acts instead of one invisible one.

The exception is a table, `LOSSLESS_WIDENINGS` in `field-widening.ts`, and it has two rows:

| from     | to            | what happens to the stored values                                    |
| -------- | ------------- | -------------------------------------------------------------------- |
| `TEXT`   | `TEXTAREA`    | nothing — both are the same string type with a different editor      |
| `SELECT` | `MULTISELECT` | each stored option key becomes a list of one (`"bags"` → `["bags"]`) |

A widening rewrites the values of every entry and every saved version holding the field, in the same
transaction as the definition, and is audited as `content.field_widened` with `entriesMigrated` and
`versionsMigrated`. The converted values are read back and must pass the new type's validator. Every
other pair keeps the refusal (409 `content.field_type_has_values`), and the table is not symmetric:
`TEXTAREA → TEXT`, `TEXT → RICHTEXT`, `NUMBER → TEXT` and `IMAGE → GALLERY` are refused. A widening
combined with a rename in one request is refused too (409 `content.field_widen_with_rename`), because
two migrations over the same values would need an order nobody chose. With **no** values stored, any
type change is an ordinary edit. A short table is the design: a row that is wrong corrupts silently,
so a pair joins it only with its reasoning and a scenario.

**A rename with nothing stored is an ordinary edit** — no count, no force, no audit row. An audit
entry that fires for the harmless case teaches a reader to skim the log. S8c asserts the absence.

## The destructive-change guard has a bypass, and it is one expression wide

M35 T35.2c added a real guard for the neighbouring case: removing a **sub-field** that holds values is
refused with a 409 naming how many items it would discard, and the `force` path leaves an audit entry.
It works. Removing `a` from a GROUP with one answered item returns:

```
409 CONFLICT  Removing “a” would throw away what 1 item(s) hold in it. Confirm the removal to go on.
```

Send the _same_ removal with a rename in the same request and it returns **200**, with **no audit
row**, and the item values still sitting under the old key:

```
PATCH { key: "questions", config: { subFields: [ q ] } }   →  200
```

The guard asks how many entries hold the item field, and it asks under
`body.key ?? existing.key` — the **new** key. No entry holds anything under a key that was invented
in this request, so the count is zero, the refusal is skipped and the audit with it. The guard is
reading the address the data will have rather than the one it has.

The count is taken under `existing.key` now. It is a one-expression fix, and it was a contract change
— a request that succeeded returns 409 — which is why it waited for a wave that could write the
versioning row.

This is the shape `lane-contract.md` collects: a guard that is genuinely correct, genuinely tested,
and steps aside for a caller who changes two things at once. The M35 suite covers the removal and the
rename separately, and neither test is wrong.

🔴 **And repairing #825 made the #827 scenario pass for the wrong reason.** Both refusals are `409
CONFLICT`, so once the rename guard landed, S8's request was refused either way — and a sabotage
restoring the #827 bug changed nothing observable. Only the MESSAGE separates them, so S8 asserts that
it names the item field and its count, and carries a second case where the item-field guard has
nothing to say and the rename guard answers instead. **When two guards produce the same status, the
status is not a measurement.**

## One capability, five permissions

The routes declare `content_types.list`, `.create`, `.view`, `.edit` and `.destroy`, and all five
expand from the single `content:manage` capability (`legacy-aliases.ts`). `permissionsForCapabilities`
expands from the coarse set only, so a role granting a fine permission row resolves to nothing —
an admin who may read the field catalogue but not write it is **not expressible today**. The
`forbidden` rows below therefore ask for the refusal that exists, not the one the permission names
imply.

## Which layer actually refuses the unprivileged caller

S14 asserts the row is byte-identical after a 403. Breaking `editContentFieldDef` so that it writes to
the row before doing anything else left the test **green** — because the 403 comes from the route's
`onRequest: can_edit` hook and the handler is never entered. The service is not the guard here; the
route's hook is, and removing it from this one route is what turns S14 red.

Worth writing down because it decides what a future refactor may move. A change that keeps the
service honest but drops the `onRequest` line has no service-level test that can notice.

## Lenses

- **operator** — claimed the refusal should name what will break. Survives: it names nothing, because
  there is no refusal. Became S6/S7.
- **ui** — claimed the panel cannot render an inline error for a bad `config`, because config
  rejections carried no `details.fields`. Survived, filed as **#833**, now closed: the service half
  answers `422 VALIDATION_FAILED` with `details.fields` naming the path inside the config that
  failed, so the panel renders it inline like any other field error (row S5).
- **ux** — claimed a rename is a two-call flow (rename the field, then fix the entries) with no
  second call available. Survives as prose; no scenario, because there is no endpoint to test.
- **customer / super-admin** — dismissed. No user object in the response, no tenant scope on this
  model, no feature flag.

| #    | Given / When                                                                                                  | Then                                                                                                                                     | Class              |
| ---- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1   | `{ label: "New label" }` on a TEXT field                                                                      | 200; the row's `label` changed and `key`, `type`, `config` did not                                                                       | happy + round-trip |
| S2   | `{ requiredByDefault: true, helpText: "…" }` — a second, different payload                                    | 200; both columns persisted, `updatedAt` moved                                                                                           | happy + round-trip |
| S3   | `{ type: "SELECT", config: { options: [{value:"a"}] } }` on a TEXT field with no data                         | 200; config normalised to the options list and read back from `GET /{id}`                                                                | happy + round-trip |
| S4   | `{ type: "SELECT" }` with no options                                                                          | 422 naming `config.options`; the row is unchanged — a rejected edit writes nothing                                                       | validation         |
| S5   | `{ config: { options: [] } }` on a SELECT                                                                     | 422 `VALIDATION_FAILED` with `details.fields` naming `config.options` (**#833**)                                                         | validation         |
| S6   | `{ key: "title_line" }` on a field holding one entry value                                                    | 409 naming the count; the definition and the stored value are both unchanged (#825)                                                      | conflict           |
| S7   | `{ type: "NUMBER" }` on a TEXT field holding prose                                                            | 409, and `force` does not open it — there is no safe conversion (#825, #1089)                                                            | conflict           |
| S7w1 | every row of the widening table (`TEXT → TEXTAREA`, `SELECT → MULTISELECT`) over a real stored value          | 200; the value is converted, read back and re-validated by the new type, and `content.field_widened` is audited (#1089)                  | round-trip         |
| S7w2 | `TEXT → NUMBER`, and `TEXTAREA → TEXT`, over stored values                                                    | 409 both; definition and stored value unchanged — a pair outside the table, and the reverse of one inside it, keep the refusal (#1089)   | conflict           |
| S7w3 | `{ type: "TEXTAREA", key: "remark" }` over stored values                                                      | 409 `content.field_widen_with_rename`; nothing written (#1089)                                                                           | conflict           |
| S8   | 🔴 `{ key: "questions", config: { subFields: [q] } }` dropping an answered `a`                                | 409 **naming the item field and count** — the status alone cannot tell the two guards apart                                              | conflict           |
| S8b  | `{ key: "title_line", force: true }` over one stored value                                                    | 200; the value MOVES, and the audit row carries `entriesMoved: 1` (#825)                                                                 | round-trip         |
| S8c  | the same rename with nothing stored                                                                           | 200 with no force and **no audit row** — the guard costs nothing when it costs nothing                                                   | round-trip         |
| S8d  | a forced rename with an `EntryVersion` snapshot under the old key                                             | the snapshot moves too, so a rollback restores addressed values (#825)                                                                   | round-trip         |
| S8e  | 🔴 the request body's own properties, enumerated                                                              | only `key`, `type` and `config` can move an address, and all three are guarded (AC7)                                                     | validation         |
| S8f  | a title-only entry save, no `data`                                                                            | `entries.data` is untouched — the delay this guard relies on is still a delay (AC6)                                                      | round-trip         |
| S9   | removing an answered sub-field **without** a rename (the control for S8)                                      | 409 naming `"a"` and `1 item(s)`; the stored config still has both sub-fields                                                            | conflict           |
| S7c  | `{ maxLength: 5 }` on a field stored with `minLength: 50`                                                     | 422 naming **both** `minLength` and `maxLength`; the row is unchanged — the check is on the MERGED result, not the payload (#832 · #833) | validation         |
| S10  | `{ key: … }` colliding with another field's key                                                               | 409 `CONFLICT`; both rows unchanged                                                                                                      | conflict           |
| S11  | an id that does not exist                                                                                     | 404 `NOT_FOUND`, standard envelope, never 500                                                                                            | notfound           |
| S12  | `{ bogus: 1 }`; then `{ key: "Bad Key" }`                                                                     | 400 `REQUEST_VALIDATION` both times, `details.fields` naming `bogus` then `key`                                                          | validation         |
| S13  | no cookie; then a garbage token                                                                               | 401 both times; the row is unchanged after                                                                                               | unauth             |
| S14  | an admin holding `media:manage` instead of `content:manage`                                                   | 403 `FORBIDDEN`, and the row is byte-identical afterwards                                                                                | forbidden          |
| S15  | `{ config: { shared: true } }`, then `{ config: { shared: false } }`                                          | 200 each; the flag is in the stored row both times — sharing can be turned on and off again (#877)                                       | happy + round-trip |
| S16  | a SELECT with stored options and stored values, patched to `config: { optionsFrom }`; then to an unknown list | 200; the config is the name alone and no stored value moves; the unknown list is a 422 naming `config.optionsFrom` (#1303)               | validation         |

**Not applicable:** `list` (single resource), `ownership` (instance-wide catalogue, no owner column),
`feature-gate` (unflagged), `pii` (no user object in the response), `locale` (the response carries the
authored `label`; translations are served by `GET /admin/field-metadata/…`, not here), `ratelimit`
(admin default only).
