---
id: PATCH /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}
auth: admin
feature: "—"
test: test/endpoint/admin/spec-groups-and-keys.test.ts
dependsOn:
  - POST /admin/spec-forms/{id}/groups/{groupId}/keys
settings: []
i18n: n/a
notes: "key and type are immutable because the schema omits them, and the option set may no longer shrink under stored values either — refused with the count, no force (#902). The bundle's AC2 holds."
---

# PATCH /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId} — scenarios

- **Auth:** admin · **Permission:** `specs.edit`
- **Depends on:** `POST /admin/spec-forms/{id}/groups/{groupId}/keys`
- **Test:** `test/endpoint/admin/spec-groups-and-keys.test.ts`

## Immutability here is the schema's, and it works

`updateKeyBodySchema` lists `label`, `unit`, `options`, `config` and `isActive` and sets
`additionalProperties: false`. `key` and `type` are simply absent, so sending either is a
`400 REQUEST_VALIDATION` naming the field before any handler runs. The comment above the schema says
why — stored values reference the key's id and type — and S6 asserts both, because an immutability
that lives only in a comment is one refactor away from not existing.

The service then re-derives the type from the row rather than the request:

```ts
const existing = await loadKeyInGroup(groupId, keyId);
const write = buildKeyWrite(existing.type, input, false); // ← the stored type, not the sent one
```

That is the correct shape, and it is what makes S7 sharp: `options` on a `TEXT` key is judged against
`TEXT` no matter what the caller believes, and is blanked.

## AC2 asks whether a change is validated against stored values. Now it is.

The criterion reads _"changing a key's type or option set after entries hold values is validated
against those values or refused per contract, never silently invalidating stored data"_. It splits:

- **type** — cannot be changed at all, so the criterion holds by construction;
- **option set** — could be shrunk to nothing in particular, and stored values were never consulted.

```
Colour: SELECT ["red","blue"] · an entry holds "blue"
PATCH …/keys/{keyId}  {"options":["red"]}                       → 200
spec_values                                                      → still [{"value":"blue"}]
GET /content/{type}/{slug}/specs                                 → still renders "blue"
GET /admin/entries/{e}/specs                                     → returns "blue"
PUT /admin/entries/{e}/specs  ← that exact body                  → 422 "Colour: Select a valid option."
```

The entry was not broken so much as **frozen**: its spec tab loaded, showed a value the form no longer
offered, and refused to save until somebody noticed the option that went missing. That was **#902**,
and `buildKeyWrite` never looked at `SpecValue` at all — there was no check to have failed.

🔴 **The public half is the one that hides.** `localizeSpecValue` falls back to the RAW value when the
label map has no entry for it. That is correct for an option nobody has translated yet, and it is
indistinguishable from one that was removed — so the retired option kept rendering on the storefront,
spelled exactly as stored, looking like a working vocabulary entry. A reader could not tell, and
neither could a screenshot.

## Refused, and deliberately without a `force`

The write is now a **409** naming every option it would orphan and the total number of stored values
holding them, taken before anything is written.

There is no `force`, and that is the same answer a **type** change gets in #825 for the same reason:
there is nothing to migrate to. Removing an option and clearing the values that held it is data loss
spelled differently, and on a required key it leaves the entry invalid in a new way. An operator
retiring an option clears it from the entries that hold it and then removes it — two visible acts —
and the count tells them the size of the first.

The neighbouring field-set surface does offer a `force`, and the difference is worth stating: there a
declaration is **going away** and the values go with it, so the choice is discard-or-not. Here the
declaration stays and only a member of its vocabulary leaves, so the values are not orphaned by a
removal — they are made **illegal**, which no flag can consent to on the entry's behalf.

**Only the removed set is consulted**, so adding an option, reordering them and re-labelling cost one
set difference and no queries. A guard that made every vocabulary edit expensive would be argued away
the first time somebody noticed.

**Both storage shapes, one predicate.** A `SELECT` stores the bare string and a `MULTISELECT` stores
an array of them, in one `jsonb` column. A count that handled only the scalar would answer `0` for
every multi-valued key and read as a clean bill of health — S8c is the scenario that separates them.

## The rest of the type filter, and the response's blind spot

`unit` survives only on `NUMBER` and is nulled everywhere else; a label-only PATCH on a `NUMBER` key
leaves its unit alone, because `buildKeyWrite` only writes `unit` when the caller sent one. Both
halves are asserted — the second is the one a careless implementation gets wrong, silently wiping a
unit on every unrelated edit.

Unlike its group sibling (#912), this endpoint's 200 body is the row it actually wrote, so the
response can be trusted here. The round trips still read the database, because a response is a claim
about a write and the row is the write.

## Not applicable

- **conflict** — `key` cannot be changed, so no rename can collide.
- **ownership**, **feature-gate**, **ratelimit**, **list**, **locale** — no per-actor scoping, no flag,
  no limiter, no collection; the translated label has its own endpoint.

## Scenarios

| #   | Given / When                                                                                               | Then                                                                                                                                                  | Class                       |
| --- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| S1  | `{label}` on a `NUMBER` key with a unit                                                                    | 200; the label changes and `unit` is **untouched**                                                                                                    | `happy` · `round-trip`      |
| S2  | `{unit: null}`, then `{unit: "kg"}` on a `NUMBER` key                                                      | 200 each; the row follows both ways                                                                                                                   | `happy` · `round-trip`      |
| S3  | `{isActive: false}`                                                                                        | 200; the public sheet loses the cell and the stored `SpecValue` survives                                                                              | `round-trip`                |
| S4  | `{options: ["red","blue","green"]}` on a `SELECT` — a widening                                             | 200; all three persist and the entry's stored `"blue"` still saves                                                                                    | `happy` · `round-trip`      |
| S5  | `{options: []}` on a `SELECT`                                                                              | 400 `BAD_REQUEST`, no `details.fields`; the options are unchanged                                                                                     | `validation`                |
| S6  | `{key: "other"}`; then `{type: "TEXT"}`                                                                    | 400 `REQUEST_VALIDATION` each naming the field; the row unchanged                                                                                     | `validation`                |
| S7  | `{options: ["a"]}` and `{unit: "GB"}` on a `TEXT` key                                                      | 200 and both are blanked — judged against the stored type                                                                                             | `validation` · `round-trip` |
| S8  | 🔴 `{options:["red"]}` on a `SELECT` whose entry holds `"blue"` (AC2)                                      | 409 naming `"blue"`; the read/write round trip still 200s and the public sheet renders only live options                                              | `conflict` · `round-trip`   |
| S8b | retiring an **unchosen** option, then adding one, then reordering                                          | 200 each — only the removed set is consulted, so an ordinary vocabulary edit stays cheap (AC4)                                                        | `happy` · `round-trip`      |
| S8c | 🔴 a `MULTISELECT` whose stored ARRAY holds the option                                                     | 409 — one predicate covers the scalar and the array; a scalar-only count reads as a clean bill of health                                              | `conflict`                  |
| S8d | two entries holding two different retired options                                                          | the refusal names **both** options and the total `2`; naming one would mean meeting the same 409 twice                                                | `conflict`                  |
| S8e | `key` and `type` in the update body, and the schema itself                                                 | 400 `REQUEST_VALIDATION`, and the schema is pinned — accepting them is the obvious wrong repair (AC5)                                                 | `validation`                |
| S9  | 🔴 A key id belonging to **another group** (AC1)                                                           | 404; the other group's key still carries its original label                                                                                           | `notfound`                  |
| S10 | A key id that names nothing; a group of another form; a form that names nothing                            | 404 each, in the envelope, not 500                                                                                                                    | `notfound`                  |
| S11 | An empty body `{}`                                                                                         | 400, and nothing changes (#1058)                                                                                                                      | `validation`                |
| S12 | No cookie, then a garbage token                                                                            | 401 both; the row unchanged                                                                                                                           | `unauth`                    |
| S13 | An admin holding `media:manage` only                                                                       | 403; the row unchanged                                                                                                                                | `forbidden`                 |
| S14 | The 200 body                                                                                               | carries no `passwordHash`, `twoFactorSecret`, token or e-mail                                                                                         | `pii`                       |
| S15 | An operator of another organisation (a tenant) who holds the permission, writing a spec form, group or key | 403 `FORBIDDEN`, key `spec.forms_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`                 |
