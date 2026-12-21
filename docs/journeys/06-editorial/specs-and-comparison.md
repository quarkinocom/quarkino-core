# Spec sheets and comparison

A product has specifications: weight, screen size, languages of the course. Which ones is decided by a
spec form, chosen through the product's category or its type. The operator fills them; the visitor
reads them as a sheet and puts up to five products side by side.

## Who, and what must be true first

- **Operator** with `content.*.view` to see, `content.*.edit` to fill.
- **Visitor**, anybody.
- **A spec form applies**: the first of the entry's terms, by order, that carries an active form; else
  the type's own default form. None → nothing can be filled, and the public sheet is empty.
- The switch `specs` gates the administration of forms only (`05-content-model`)
  [src/modules/content/module.ts:112]; with it off, values are still filled in and still public.

## The map

```mermaid
flowchart TD
  cat["Category chosen"] --> form{"Does it carry a form?"}
  form -->|"yes"| fill["Fill in"]
  form -->|"no"| def{"Has the type a default form?"}
  def -->|"yes"| fill
  def -->|"no"| none["400 on saving, empty sheet in public"]
  fill --> off["Switch off a group or a key for this product"]
  fill --> sheet["Public sheet"]
  off --> sheet
  sheet --> cmp["Compare 1 to 5"]
  cat -->|"category changed"| other["Another form: old values are out of sight"]
```

## Journeys

### J1. Fill in the specifications

**Where they are.** The product's editor, tab "Specifications".

1. Open → `GET /admin/entries/{id}/specs` → the form that applies, its groups and keys, the stored
   values, what is switched off.
2. Fill and save → `PUT /admin/entries/{id}/specs` with all values and the two lists of what is off →
   200 with the view.

**Result.** Values replaced as a whole. Live at once on a published product.

**If, and else.**

| What is different                       | The answer                                                     | What the person sees                                       | What they can do                                  |
| --------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------- |
| No form                                 | View empty; saving 400 `spec.no_spec_form_applies_to_this`     | "Choose a category with a form"                            | Choose it and save the entry first                |
| Wrong kind of value, out of the options | 422 `spec.values_invalid`, each with its label                 | Errors at the rows                                         | Correct. Numbers must be numbers: "12" is refused |
| A key not in the form                   | 400 `spec.value_key_not_in_form`                               | The form changed under them                                | Reload                                            |
| A value for a switched-off key          | 400 `spec.value_for_disabled_key`                              |                                                            | Clear it                                          |
| Switching off something unknown         | 400 `spec.disabled_group_unknown`, `spec.disabled_key_unknown` |                                                            | Reload                                            |
| Out of reach                            | 404 `entry.not_found`                                          |                                                            |                                                   |
| Somebody changed the category meanwhile | 400 for keys of the old form                                   | Confusing: their values belong to the form they were shown | Reload                                            |
| Two editors                             | Last save wins                                                 |                                                            |                                                   |

**What else changes.** Audit `EntrySpecUpdate`; the page refreshed. No version. **Order and time.** The
form is decided at reading time. **Can it be taken back.** Only by typing again.

### J2. Read the sheet

1. `GET /content/{typeKey}/{slug}/specs?locale=fa` → `{formKey, name, description, groups}` with
   labels, units and option labels in that locale.

**Where they are.** A product's page; also inside the composed page. **Result.** The sheet.

**If, and else.** No form → 200 with an empty sheet: hide it. Draft or unknown, or not in this locale
(the instance's default language unless sent) → 404. Same as before → 304. Values off are not shown; a group with nothing
left in it is dropped.

**What else changes.** Nothing. **Order and time.** A minute in the browser's cache for guests.
**Can it be taken back.** Not a write.

### J3. Put products side by side

1. Tick up to five, press compare → `GET /content/{typeKey}/specs/compare?slugs=a,b,c&diff=true` → a
   matrix by the first product's form; with `diff`, which rows differ.

**Where they are.** A comparison page whose address holds the slugs, so it can be shared.

**Result.** A table, one column each.

**If, and else.** No slug → 400 `spec.provide_at_least_one_slug_to`. More than five → 400
`spec.compare_too_many`; the tick boxes should stop at five. None of them published → 404
`spec.no_comparable_published_entries_found`. Some unknown → they are left out without a word; the page
must compare what it asked with what it got and say "one is no longer sold". Products of different
forms → only the first's rows, blanks elsewhere. Differences are on the stored value: 1000 against
1000.0 may count (_unverified_).

**What else changes.** Nothing. **Order and time.** Putting another product first changes the rows.
**Can it be taken back.** Not a write.

## Seen as a product

1. **Found:** src/services/spec/spec-read.service.ts (`getEntrySpecSheet`, ends at :333) and
   src/services/spec/spec-compare.service.ts:55 take neither the reader nor the storefront's shop. A
   members-only product's sheet, and another shop's, is open to anybody with the slug. Checked.
2. **Fixed (F-257):** both default the locale to the instance's language, not `en`; the entry beside them still negotiates.
3. Changing a category silently swaps the form. The screen should say "12 values are kept but not
   shown" before the save of the entry.
4. **Found:** with the feature `specs` off, the public sheet, the comparison and the two entry calls
   still answer (no gate on src/routes/content/content.routes.ts or
   src/routes/admin/content-entries.routes.ts). Checked.
5. Missing: versions of a sheet. Rolling an entry back leaves the sheet.
6. To decide: a comparison across two forms by shared keys instead of the first one's rows.

## Operations told here

| Operation                              | Journey | Scenario document                                                                  |
| -------------------------------------- | ------- | ---------------------------------------------------------------------------------- |
| `GET /admin/entries/{id}/specs`        | J1      | [scenario](../../endpoints/scenarios/admin-content/GET_admin_entries_id_specs.md)  |
| `PUT /admin/entries/{id}/specs`        | J1      | [scenario](../../endpoints/scenarios/admin-content/PUT_admin_entries_id_specs.md)  |
| `GET /content/{typeKey}/{slug}/specs`  | J2      | [scenario](../../endpoints/scenarios/content/GET_content_typeKey_slug_specs.md)    |
| `GET /content/{typeKey}/specs/compare` | J3      | [scenario](../../endpoints/scenarios/content/GET_content_typeKey_specs_compare.md) |
