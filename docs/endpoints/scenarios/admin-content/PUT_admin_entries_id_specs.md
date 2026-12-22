---
id: PUT /admin/entries/{id}/specs
auth: admin
feature: "—"
test: test/endpoint/admin/entry-prices-specs-terms-translations.test.ts
dependsOn:
  - GET /admin/entries/{id}/specs
settings: []
i18n: error messages only
notes: "A total replace, not a merge — an omitted key is a deleted value. Two rejection contracts a dozen lines apart: membership is 400 without details.fields, type is 422 with it. #866: it validated everything except who owns the entry, so the write landed on another tenant's row."
---

# PUT /admin/entries/{id}/specs — scenarios

- **Auth:** admin · **Permission:** `content_types.edit`
- **Depends on:** `GET /admin/entries/{id}/specs`
- **Test:** `test/endpoint/admin/entry-prices-specs-terms-translations.test.ts`
- **Tenancy (#866):** `test/endpoint/admin/entry-subresource-tenancy.test.ts` — the 🔒 rows below

## PUT means PUT, and an omitted key is a deletion

`replaceEntrySpecValues` replaces the entry's whole value set. A request carrying only `ram` does
not leave `cpu` alone — it removes it. That is coherent for a PUT and it is the single most likely
thing for a client to get wrong, so it is a scenario rather than a sentence: write two values, PUT
one, assert the other is **gone** from both the response and the table.

It also means there is no request that changes only the disable lists. Sending `disabledGroupIds`
with no `values` wipes every value the entry had.

## Two contracts for one rejection, twelve lines apart

The membership checks — a value keyed by an id not in the resolved form, a disabled group or key id
that is not in it — raise `400 BAD_REQUEST` with the offending id **in the message** and no
`details.fields`. The type checks immediately below raise `422 VALIDATION_FAILED` **with** the field
map, keyed by the spec key's id and prefixed with its label:

```
{"fields":{"cmtv…":"RAM: Must be at most 64."}}
```

The label prefix is deliberate and worth keeping: the map is keyed by an opaque id, so the message is
the only place a human learns which spec failed. The split itself is the shape recorded on **#833**,
and this instance is noted there — both blocks have the key in hand, which makes the usual reading
("a service raises `BadRequestError` when it has no field to name") hard to sustain.

## Validation walks the form, not the payload

`validateSpecValues` iterates the resolved **keys** and looks each one up in the input, so a key
absent from the body is still checked. That is how `required` works at all — and it is why the disable
lists have to decide **which keys are resolved**, not which values are read.

They used to decide nothing: they were stored, displayed, and never consulted here, so a required key
an entry had switched off made that entry unsavable in any order of requests. Storing the disable
changed nothing about the next attempt (**#869**).

The validated set is now the active keys minus the entry's disabled keys **and the keys of its
disabled groups**. A reader that checked only `disabledKeyIds` would answer "enabled" for every key of
a group somebody turned off, so the predicate takes both — and it is the same predicate the public
sheet and the compare matrix use (`services/spec/effective-keys.ts`), because three surfaces reading
two `String[]` columns agreed by coincidence until one of them did not.

## A request may not both answer a key and turn it off

`{ values: { ram }, disabledKeyIds: [ram] }` is a **400** naming the key, and so is a value for a key
inside a group the same request disables. The stored state can hold one of the two, and choosing by
precedence is a guess about which half the operator meant — a write that silently drops part of what
it was sent is the shape this whole family of defects has.

## Not applicable

- **conflict** — idempotent by construction; re-sending the same body is the same state.
- **feature-gate**, **ratelimit**, **list**, **pii**, **locale** — as for the read.

## Scenarios

| #    | Given / When                                               | Then                                                                                 | Class                  |
| ---- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------- |
| S1   | Two values written for a resolved form                     | 200; both in the response and in `SpecValue`                                         | `happy` · `round-trip` |
| S2   | A second PUT carrying only one of them                     | 200; the omitted value is **gone** from the response and the table                   | `happy` · `round-trip` |
| S3   | A NUMBER value above its `max`                             | 422 `VALIDATION_FAILED`, keyed by the spec key id, label-prefixed; nothing persisted | `validation`           |
| S4   | A SELECT value outside its options                         | 422 naming that key; nothing persisted                                               | `validation`           |
| S5   | A value keyed by an id not in the resolved form            | 400 `BAD_REQUEST` naming the id in the message                                       | `validation`           |
| S6   | A `disabledKeyIds` entry not in the resolved form          | 400 `BAD_REQUEST` naming the id                                                      | `validation`           |
| S7   | Disable lists written and read back through the GET        | 200; both lists persist on `EntrySpec`                                               | `round-trip`           |
| S8   | An entry whose type resolves no spec form                  | 400 `spec.no_spec_form_applies_to_this`                                              | `validation`           |
| S9   | An unknown entry id, and a soft-deleted entry              | 404 both                                                                             | `notfound`             |
| S10  | No cookie, then a garbage token                            | 401 both; nothing written                                                            | `unauth`               |
| S11  | An admin holding `media:manage` only                       | 403; nothing written                                                                 | `forbidden`            |
| S12  | A required key disabled for this entry                     | 200; the disable is stored and the required key holds no value (#869)                | `validation`           |
| S12b | The same required key with nothing disabling it            | 422 — the control, without which S12 passes for a guard that stopped checking at all | `validation`           |
| S12c | A required key inside a DISABLED GROUP                     | 200; a key is disabled by its own id **or** its group's (#869)                       | `validation`           |
| S12d | A value and a disable for the same key in one request      | 400 naming the key; nothing is stored (#869)                                         | `validation`           |
| S13  | An operator holding none of the entry's `visibleToRoleIds` | 404 — #867's axis, which this WRITE only started applying with #866                  | `ownership`            |
| S13b | 🔒 An entry id belonging to another organisation           | 404, and no `SpecValue` or `EntrySpec` row is written (#866)                         | `ownership`            |

## Two people with it open (#95)

The read answers a `version`; a change may send it back. When somebody saved since, the change is
refused with 409 `common.changed_since_read` and their save stands; the form reloads. Without
`version` the last save wins, as before. Two saves of one version at the same moment are one save
and one 409: the write is a claim on the id and the version, so the row lock lets one through.
Test: `test/integration/stale-saves.test.ts`.

The sheet has a version of its own, apart from the entry's: `null` before its first save, and a
first save sent with `version: null` is refused once somebody saved the sheet.
