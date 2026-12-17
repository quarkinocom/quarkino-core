---
id: PUT /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}/translations/{locale}
auth: admin
feature: "—"
test: test/endpoint/admin/spec-groups-and-keys.test.ts
dependsOn:
  - POST /admin/spec-forms/{id}/groups/{groupId}/keys
settings:
  - i18n_active_locales
  - i18n_default_locale
i18n: per-locale
notes: "Label, unit and SELECT option labels. Parity failure is a 400, not the 422 the route's own comment claims. AC4's second half needs a Persian ENTRY, not only a Persian key."
---

# PUT …/groups/{groupId}/keys/{keyId}/translations/{locale} — scenarios

- **Auth:** admin · **Permission:** `specs.edit`
- **Depends on:** `POST /admin/spec-forms/{id}/groups/{groupId}/keys`
- **Test:** `test/endpoint/admin/spec-groups-and-keys.test.ts`

## Three fields, and one of them is a map that must line up with the row

`label` and `unit` are plain per-locale strings. `options` is a map from a **stored option value** to
its label in this locale, and the parity rule is that it may only relabel values the key actually has:

```ts
const allowed = new Set(readSpecOptions(key.options));
for (const value of Object.keys(input.options)) {
  if (!allowed.has(value))
    throw new BadRequestError({ messageKey: "spec.option_label_unknown_value" });
}
```

The refusal names the offender, which is what makes it useful:

```
PUT …/translations/fa  {"options":{"green":"سبز"}}   on a key whose options are ["red","blue"]
→ 400 {"error":{"code":"BAD_REQUEST",
       "message":"Option label references a value that is not one of this key's options: green."}}
```

## The option map is one row, so the write replaces rather than merges

`label` and `unit` each get their own `Translation` row. The whole option map gets **one**, under
`field: "options"`, with the map serialized into the row's `value`. That is not a detail: it makes the
write a replace. Sending `{"options":{"blue":"آبی"}}` after `{"red":"قرمز","blue":"آبی"}` leaves the
key with a Persian label for blue and none for red, because the second call overwrote the row rather
than merging into it.

A client that PATCHes one option label at a time therefore loses the others, and the loss is invisible
in the response — which echoes the base key. S2 asserts both halves so the semantics are pinned rather
than inferred.

## The route's own comment says 422; the code says 400

The comment above the translation block in `src/routes/admin/spec-forms.routes.ts` reads _"Option
labels may only relabel existing option values (422 on parity failure)"_. The thrown error is a
`BadRequestError`, so the status is **400**, and `test/integration/spec-i18n.test.ts` already asserts 400. Both statuses are declared on the route, so nothing is caught by the response schema, and the
comment is simply stale.

Recorded rather than repaired: correcting a comment in a shared route file from a QA lane buys a
conflict for no behavioural gain. It is worth writing down because it is the second source of truth
for a status code, and the next person to trust the comment writes a test that fails for a reason that
has nothing to do with their change.

The two 400s on this endpoint are also different envelopes, which S5 and S6 keep apart: a parity
failure is `BAD_REQUEST` with no `details.fields` (a service decision), while a malformed body is
`REQUEST_VALIDATION` with them (a schema decision).

## AC4 needs a Persian **entry**, not only a Persian key

The criterion asks that key and option labels appear in both the spec sheet and the comparison matrix.
They do — but the sheet is reached through the entry, and the entry is resolved per locale with no
fallback:

```ts
const entry = await findEntryBySlug(type.id, slug, locale, { publishedOnly: true });
```

`?locale=fa` therefore **404s** unless a published entry with that slug exists at `locale: "fa"`. A
test that used the criterion's URL against an English-only entry would assert a 404 and call it
coverage. The scenarios here build the Persian entry first, the way
`test/integration/spec-i18n.test.ts` does.

The matrix half of AC4 is that file's too — it owns the localized compare matrix, the batching behind
it, and the rule that diffs run on raw values while only the rendered cell is localized. This document
does not restate them; it asserts that this endpoint's write is what those reads pick up.

## The 200 body is the key as it was before the write

`translateSpecKeyForAdmin` loads the key, writes the translation rows, and returns the key it loaded —
so the response carries the **base** label, in every locale. Same shape as the group and form
translations. S4 asserts it, because a round trip read from the response would conclude the write had
not happened.

## Not applicable

- **conflict** — an upsert per (entity, field, locale).
- **feature-gate**, **ratelimit**, **list**, **pii**, **ownership** — no flag, no limiter, not a
  collection, no user in the payload, no per-actor scoping.

## Scenarios

| #   | Given / When                                                                                               | Then                                                                                                                                                  | Class                   |
| --- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| S1  | A Persian `label` and `unit` on a `NUMBER` key                                                             | 200; two `Translation` rows persist with the exact values                                                                                             | `happy` · `round-trip`  |
| S2  | A Persian option map on a `SELECT` key, then a narrower one                                                | 200 each; **one** row holds the whole map and the second call replaces it; the stored `options` are untouched                                         | `happy` · `round-trip`  |
| S3  | 🔴 The Persian entry's spec sheet afterwards (AC4)                                                         | the label, the unit and the SELECT cell all render Persian; the stored value stays canonical                                                          | `locale` · `round-trip` |
| S4  | The 200 body                                                                                               | echoes the **base** label — the write is not visible in its own response                                                                              | `round-trip`            |
| S5  | An option label for a value the key does not have                                                          | 400 `BAD_REQUEST` naming the value, with no `details.fields`; **no** row stored, not even for the valid entries of the same map                       | `validation`            |
| S6  | `label: ""`; then an undeclared property                                                                   | 400 `REQUEST_VALIDATION` with `details.fields`; nothing stored                                                                                        | `validation`            |
| S7  | A locale the instance does not offer                                                                       | 422 `VALIDATION_FAILED` with `details.fields.locale`; nothing stored                                                                                  | `validation`            |
| S8  | An empty body `{}`                                                                                         | 200 and nothing written                                                                                                                               | `validation`            |
| S9  | 🔴 A key id belonging to **another group** (AC1)                                                           | 404; no row stored against either key                                                                                                                 | `notfound`              |
| S10 | A key, a group and a form that name nothing                                                                | 404 each, in the envelope, not 500                                                                                                                    | `notfound`              |
| S11 | No cookie, then a garbage token                                                                            | 401 both; nothing stored                                                                                                                              | `unauth`                |
| S12 | An admin holding `media:manage` only                                                                       | 403; nothing stored                                                                                                                                   | `forbidden`             |
| S13 | An operator of another organisation (a tenant) who holds the permission, writing a spec form, group or key | 403 `FORBIDDEN`, key `spec.forms_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`             |
