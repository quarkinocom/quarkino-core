# The field registry — the vocabulary, the mapping, and every difference

> **M35 T35.1a.** This document exists before any code, and its DoD says the owner reviews it
> **before T35.1b starts**. It is the fixture the parity suite (T35.1e) is built from.

Four systems know what a "select field" is. This document reads all four out of the code — not out
of memory — puts their vocabularies side by side, and records every place they disagree about the
same concept. Each disagreement carries a decision: **port as-is**, or **fix deliberately** and say
so in the MR.

Sources, read 2026-08-27:

| System   | Enum               | Validator                                  |
| -------- | ------------------ | ------------------------------------------ |
| Content  | `ContentFieldType` | `src/services/content/field-validation.ts` |
| Forms    | `FormFieldType`    | `src/services/form/validation.ts`          |
| Specs    | `SpecKeyType`      | `src/services/spec/spec-validation.ts`     |
| Settings | `SettingType`      | `src/services/settings/setting-value.ts`   |

## 1. The vocabularies, and the union

**42 enum values across four enums. 21 distinct names. 19 distinct TYPES** — see §3, where two
pairs turn out to be one concept under two names.

| Registry key  | Content (16) |     Form (11)     | Spec (6) | Setting (9) | Profile (new) |
| ------------- | :----------: | :---------------: | :------: | :---------: | :-----------: |
| `text`        |      ✓       |         ✓         |    ✓     |      ✓      |       ✓       |
| `textarea`    |      ✓       |         ✓         |    ✓     |      ✓      |       ✓       |
| `number`      |      ✓       |         ✓         |    ✓     |      ✓      |       ✓       |
| `boolean`     |      ✓       | ✓ (as `CHECKBOX`) |    ✓     |      ✓      |       ✓       |
| `select`      |      ✓       |   ✓ (+ `RADIO`)   |    ✓     |      ✓      |       ✓       |
| `multiselect` |      ✓       |         ✓         |    ✓     |      —      |       ✓       |
| `date`        |      ✓       |         ✓         |    —     |      —      |       ✓       |
| `email`       |      —       |         ✓         |    —     |      ✓      |       ✓       |
| `phone`       |      —       |         ✓         |    —     |      ✓      |       ✓       |
| `url`         |      ✓       |         —         |    —     |      ✓      |       ✓       |
| `image`       |      ✓       |         —         |    —     |      ✓      |       ✓       |
| `file`        |      —       |         ✓         |    —     |      —      |       ✓       |
| `richtext`    |      ✓       |         —         |    —     |      —      |       —       |
| `video`       |      ✓       |         —         |    —     |      —      |       —       |
| `gallery`     |      ✓       |         —         |    —     |      —      |       —       |
| `album`       |      ✓       |         —         |    —     |      —      |       —       |
| `reference`   |      ✓       |         —         |    —     |      —      |       —       |
| `group`       |      ✓       |         —         |    —     |      —      |       —       |
| `taxonomy`    |      ✓       |         —         |    —     |      —      |       —       |

**Every enum value maps to exactly one key (T35.1a AC1):**

| From                                                                                             | To            |
| ------------------------------------------------------------------------------------------------ | ------------- |
| `ContentFieldType.TEXT` · `FormFieldType.TEXT` · `SpecKeyType.TEXT` · `SettingType.TEXT`         | `text`        |
| the four `TEXTAREA`                                                                              | `textarea`    |
| the four `NUMBER`                                                                                | `number`      |
| the four `SELECT`                                                                                | `select`      |
| `FormFieldType.RADIO`                                                                            | `select`      |
| `ContentFieldType.BOOLEAN` · `SpecKeyType.BOOLEAN` · `SettingType.BOOLEAN`                       | `boolean`     |
| `FormFieldType.CHECKBOX`                                                                         | `boolean`     |
| `ContentFieldType.MULTISELECT` · `FormFieldType.MULTISELECT` · `SpecKeyType.MULTISELECT`         | `multiselect` |
| `ContentFieldType.DATE` · `FormFieldType.DATE`                                                   | `date`        |
| `FormFieldType.EMAIL` · `SettingType.EMAIL`                                                      | `email`       |
| `FormFieldType.PHONE` · `SettingType.PHONE`                                                      | `phone`       |
| `ContentFieldType.URL` · `SettingType.URL`                                                       | `url`         |
| `ContentFieldType.IMAGE` · `SettingType.IMAGE`                                                   | `image`       |
| `FormFieldType.FILE`                                                                             | `file`        |
| `ContentFieldType.RICHTEXT` / `VIDEO` / `GALLERY` / `ALBUM` / `REFERENCE` / `GROUP` / `TAXONOMY` | one key each  |

## 2. Every difference, with its decision

Read out of the four validators. Each row is a place two systems answer the same question
differently. **Nothing here is left unclassified (AC3).**

### D1 — Input strictness: three coerce, spec does not

`text`, `number`, `select`, `multiselect`. Content, forms and settings all take `String(raw)` or
`Number(raw)`, so `42` is a valid TEXT and `"42"` is a valid NUMBER. Spec refuses both, deliberately
and with a comment saying so: _"Strict: a numeric-looking string is NOT accepted."_

**Decision: port as-is, as a property of the DEFINITION rather than the surface.** A registry type
declares how it coerces; each migrated definition keeps the behaviour it has today. This is the one
difference that cannot be unified without changing what an existing caller may send — loosening spec
would accept payloads it rejects now, tightening the other three would break live clients — and it
must not become a surface-specific branch inside the engine (T35.1b AC6 forbids exactly that).

### D2 — `minLength` exists in two systems of four

Content and forms check `minLength`; specs and settings have no notion of it.

**Decision: fix — support it everywhere.** Adding a capability no definition currently uses cannot
change any existing verdict: no spec key or setting has a `minLength` to enforce.

### D3 — `min` / `max` on a number exist in two systems of four

Content and specs check `config.min` / `config.max`; forms and settings do not.

**Decision: fix — support it everywhere.** Same reasoning as D2: additive, and no existing definition
carries the config.

### D4 — What "not provided" writes

| System   | Non-required and empty                                       |
| -------- | ------------------------------------------------------------ |
| Content  | writes `null` — except `boolean`, which writes `false`       |
| Forms    | records `null` in the cleaned snapshot                       |
| Specs    | **omits the key entirely** (the code says "not null-filled") |
| Settings | writes `null`                                                |

**Decision: port as-is, declared per type as `onEmpty: "null" | "omit" | "false"`.** This decides
what is STORED, so changing it rewrites the shape of live data. A spec sheet that starts null-filling
gains keys its readers do not expect.

### D5 — `boolean` and `CHECKBOX` are the same concept under two names

| System            | Accepts                           | Rejects                               |
| ----------------- | --------------------------------- | ------------------------------------- |
| Content `BOOLEAN` | `true` `false` `"true"` `"false"` | anything else                         |
| Spec `BOOLEAN`    | `true` `false` **only**           | `"true"`, `1`                         |
| Setting `BOOLEAN` | `true` `false` `"true"` `"false"` | anything else                         |
| Form `CHECKBOX`   | `true` and `"true"` are checked   | **nothing — garbage becomes `false`** |

**Decision: they unify into `boolean`** (this answers the breakdown's fourth open question). What
differs is not the concept but two declared properties already needed for D1 and D4: how strictly it
coerces, and what an absent value writes. `CHECKBOX` is a **control**, not a type — see §3.

**FIX APPROVED, owner 2026-08-27, and the research changed what the fix is.**

The bug is worse than "garbage becomes false". [MDN's checkbox
reference](https://developer.mozilla.org/en-US/docs/Web/HTML/Element/input/checkbox) is explicit:
a checkbox with no `value` attribute submits the string **`"on"`** when checked, and submits
**nothing at all** when unchecked. The current form validator asks
`raw === true || raw === "true"`. So a plain HTML form — no JavaScript, no JSON — posts `agree=on`
for a **ticked** box and this records `false`. The consent checkbox on a public form is the exact
shape of field this breaks.

So the fix is two-sided, and both sides come from the standard:

- **Widen what counts as a value.** `true` / `"true"` / `"on"` / `1` / `"1"` are true;
  `false` / `"false"` / `"off"` / `0` / `"0"` are false. `"on"` and `"off"` are the HTML wire
  encoding; the numeric pair is what form-encoded clients and older stacks send.
- **Refuse what is not one of them**, instead of answering "no" on the sender's behalf. Absent is
  still false — ["treat missing parameters as
  false"](https://www.xjavascript.com/blog/how-to-submit-unchecked-checkbox-also/) is the standard
  reading, and it is the only one available: an unchecked box and an absent field are
  indistinguishable on the wire.

A payload that used to be silently accepted as "no" is now either read correctly or refused, and
both outcomes are better than the current one. It gets its own test asserting the new behaviour
(T35.1c AC3).

### D6 — `RADIO` and `SELECT` are already the same type

The form validator does not merely treat them alike, it shares one `case` arm:
`case "SELECT": case "RADIO":`. There is no behavioural difference to port.

**Decision: fix — unify into `select`.** `RADIO` becomes a control on the definition (§3). Nothing
about validation changes, so no stored value and no verdict moves.

### D7 — Option shape: specs use `string[]`, everyone else `{ value, label? }[]`

`ResolvedSpecKey.options` is `string[]`. Content, form and setting options are
`FieldOption { value, label? }`.

**Decision: fix — unify on `{ value, label? }[]`.** Migrating `["a","b"]` to
`[{value:"a"},{value:"b"}]` preserves every accept/reject verdict exactly, and the label is what a
localised panel needs. The migration is mechanical and the parity suite proves the verdicts unchanged
(T35.1e AC1).

### D8 — `multiselect` deduplicates in one system of three

Specs return `[...new Set(raw)]`. Content and forms store duplicates as sent.

**Decision: fix — REFUSE a duplicate. Not deduplicate.** Owner approved the fix 2026-08-27 and the
research reversed which fix it is.

This document's first draft proposed deduplicating everywhere, on the grounds that a duplicate is a
payload bug rather than a fact. The standard disagrees about what to do next.
[JSON Schema's `uniqueItems`](https://www.learnjsonschema.com/2020-12/validation/uniqueitems/) is a
validation constraint: an array with a repeated element **fails**, and no implementation silently
rewrites it. That is the same principle the other two fixes rest on — do not reinterpret what a
client sent — and deduplicating would have left this as the only silent reinterpretation of the
three.

It is also unreachable by any real control: a `<select multiple>` cannot yield the same option twice
and neither can a checkbox group. A duplicate means a hand-built request, and a refusal naming the
repeated value is more useful to whoever built it than a quiet correction.

Spec's `[...new Set(raw)]` therefore goes, and the surfaces that store duplicates today start
refusing them. No existing stored value is rewritten — the migration touches definitions, never
values.

### D9 — `date`: content demands ISO, forms accept anything `Date.parse` likes

Content tests `ISO_DATE_RE` **and** `Date.parse`. Forms test `Date.parse` alone, so
`"March 3, 2020"` and `"3/4/2020"` are accepted and stored verbatim — including the second one,
which means a different day in two countries.

**Decision: fix — one RFC 3339 rule.** Owner approved 2026-08-27.

The industry answer is not in dispute: [use RFC 3339 for web
APIs](https://criteria.sh/blog/rest-api-date-format-best-practices), the strict profile of ISO 8601
that [limits the format rather than offering
variations](https://toolshref.com/iso-8601-vs-rfc-3339-json-api-dates/). The reason is exactly the
failure here — an ambiguous format parses differently downstream, and `3/4/2020` is the third of
April or the fourth of March depending on who reads it.

The content validator's `ISO_DATE_RE` is already that rule: a full date, optionally a time, with the
`T` separator or the space RFC 3339 §5.6 permits. **It becomes the single rule**, and forms adopt
it. `<input type="date">` submits `YYYY-MM-DD`, so a browser form was always compliant; what stops
working is a hand-built request sending a locale-formatted string.

Stored submissions are immutable snapshots and are not rewritten, so this changes only what future
submissions may send.

### D10 — Existence checks live in different layers

Content resolves `reference`, `image`, `video`, `gallery` and `album` ids through injected callbacks
(`resolveReferenceTypes`, `resolveAssetKinds`) and fails inside the engine. Settings accept any
non-empty string for `IMAGE` and check existence "at the service layer". Forms do the same for
`FILE`.

**Decision: port as-is, declared.** A type declares which resolvers it needs; a surface that cannot
supply one may not allow that type. The engine stays DB-free, which is what makes all four testable
today.

### D11 — Unknown keys: content refuses, the others ignore

Content writes an `"Unknown field."` error for any key not declared. Forms ignore extras; specs
ignore ids not in the form.

**Decision: out of scope — this is a surface rule, not a type rule.** Recorded so nobody moves it
into the registry by accident. A closed object is a property of the write path, and the registry
validates values, not envelopes.

### D12 — `email` and `phone` already have a third and fourth definition

`src/services/auth/identifiers.ts` (M34 T34.4b) normalises an email by trim + lowercase against
`^[^\s@]+@[^\s@]+\.[^\s@]+$` — the same rule the form and setting validators use. Its **phone rule is
different**: it strips everything except digits and `+` and requires six digits, where the field
validators strip only `[\s()-]` and require the E.164-ish `^\+?[1-9]\d{6,14}$`. So `0912 345 6789`
is a valid identifier and an invalid field.

**Decision: leave them separate, and say why.** A sign-in identifier is not a field: it is a lookup
key with a uniqueness constraint defined in terms of its own normalisation, and changing that rule
changes which accounts are reachable. The registry must not silently redefine it. **What this
document does is stop a third rule appearing**: when T34.5 adds a phone profile field it uses the
registry's `phone`, and the fact that an account's phone follows a different rule is a recorded
difference rather than a surprise.

### D13 — `required` on a boolean means three different things

**Found by the parity harness on 2026-08-27, not by this inventory.** The reading of the four
validators above missed it, and 685 generated comparisons did not.

| Surface         | Required, value absent | Required, value explicitly `false` |
| --------------- | ---------------------- | ---------------------------------- |
| Form (CHECKBOX) | refused                | **refused**                        |
| Content         | refused                | accepted                           |
| Spec            | refused (key omitted)  | accepted                           |
| Setting         | no such concept        | no such concept                    |

Only one of these is coherent. D5 records that an absent value and an unticked box are **the same
wire** — a browser sends nothing for an unticked checkbox — so "must be present" is a question that
cannot be asked of a boolean at all. Content and specs therefore refuse a value and accept the same
value spelled differently.

**Decision: `required` on a boolean means the value must be `true`.** That is the form's reading, it
is the consent gate every product needs ("I accept the terms"), and it is the **stricter** of the
two, so nothing that was refused before is accepted now. The refusal reuses `field.required` rather
than inventing a key: an unticked box IS the field not provided, said in the only way a checkbox can
say it. No seeded content field or spec key is a required boolean, so the change has no live data
behind it.

### D14 — `IMAGE` is one word for two types

`validateSettingValue` accepts **any** non-empty string for `SettingType.IMAGE` — its own comment
says existence and kind "are verified by the service" — and `settings.service.ts` then calls
`findAssetById` and refuses a non-IMAGE asset. Content's `IMAGE` resolves the same question inside
the engine, through the pre-resolved map (D10), and stores `{ assetId, alt }` where a setting stores
a bare id in a **scalar column**.

The first instinct was to make settings resolve the asset like everyone else. The parity harness
priced it: it changes `validateSettingValue`'s signature, forces a pre-existing test to be edited,
and — worse — changes the STORED SHAPE from a string to an object, in a column that cannot hold one.

**Decision: a setting's image is the `file` type, not the `image` type.** They are spelled the same
and are not the same thing. `file` is already defined as "the id of an asset already uploaded;
existence is verified by the service, which has the database" — which is a setting's image exactly.
So `toRegistryKey` takes an optional surface, `SURFACE_TYPE_KEYS.setting.IMAGE` is `file`, and
`SURFACE_TYPES.setting` lists `file`. **No behaviour changes at all**, the stored value stays a bare
id, and the check stays where it works.

The general lesson is worth keeping: when two surfaces disagree about a type's STORED SHAPE, they
have two types, not one type with a flag. The registry's job is to say which — not to average them.

## 3. Two names that are controls, not types

D5 and D6 both reduce to the same thing: the vocabulary contains presentation. `CHECKBOX` is a
`boolean` drawn as a box; `RADIO` is a `select` drawn as buttons.

Deleting them loses something real — a form author who wants radio buttons has no way to say so — and
T35.3a's AC2 forbids the metadata contract from carrying presentation at all. The way through:

**`control` is a property of the DEFINITION, not of the type and not of the metadata contract.** It
is a choice an author stored, the same as a label or a placeholder — the backend serves it back
because somebody typed it, not because the backend has an opinion about how a page should look. The
registry declares which controls a type permits (`boolean` → `checkbox` | `switch`; `select` →
`select` | `radio`), and the panel is free to ignore it.

The migration sets `control: "radio"` on every existing `RADIO` field and `control: "checkbox"` on
every `CHECKBOX`, so nothing an operator sees changes.

## 4. Per-surface allow-lists (T35.1a AC4)

A rich union is only safe because each surface declares what it accepts. **The union of the five
lists covers every key.**

| Surface     | Accepts                                                                                                                                                          |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **content** | every key — `text` `textarea` `richtext` `number` `boolean` `date` `select` `multiselect` `image` `video` `gallery` `album` `url` `reference` `group` `taxonomy` |
| **form**    | `text` `textarea` `email` `phone` `number` `select` `multiselect` `boolean` `date` `file`                                                                        |
| **spec**    | `text` `textarea` `boolean` `number` `select` `multiselect`                                                                                                      |
| **setting** | `text` `textarea` `number` `boolean` `url` `email` `phone` `image` `select`                                                                                      |
| **profile** | `text` `textarea` `number` `boolean` `date` `select` `multiselect` `email` `phone` `url` `image` `file`                                                          |

Each of the first four is exactly today's enum, with `RADIO` folded into `select` and `CHECKBOX` into
`boolean`. **Nothing gains a type it does not have today** — the allow-lists reproduce the isolation
the four enums provided physically.

The **profile** list is new (T34.5, moved here 2026-08-27) and is a proposal: the simple types, the
contact types, and media by reference. It deliberately excludes `reference`, `taxonomy`, `group`,
`album`, `gallery`, `video` and `richtext` — a profile field that pointed at a content entry or
carried arbitrary HTML is a different feature, and the allow-list can be widened later without
touching a type (T35.1d AC3).

## 5. The parity suite, as built

Built first and baselined against the unchanged validators, per T35.1e's own test note. The corpus is
**derived from the enums**, not hand-written — the pattern `test/unit/personal-data.test.ts`
established in M34, where the map's completeness answers to `schema.prisma` rather than to whoever
last edited it. Add a value to any of the four enums and leave it unmapped, and three tests fail
before a migration ever sees it: T35.1e's AC5 made mechanical rather than hoped for.

| Piece                                      | What it is                                                                                         |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `test/helpers/field-parity.ts`             | The corpus. 12 universal boundary probes plus per-type ones, crossed with the four enums → **685** |
| `test/helpers/field-parity-legacy.ts`      | The four surface entry points behind one signature                                                 |
| `test/fixtures/field-parity-baseline.json` | **The record**, captured from the four validators while each still held its own logic              |
| `test/unit/field-parity.test.ts`           | The suite: coverage, the engine against the record, and the entry points against it                |

The universal probes are asked of every type, not only of the ones they obviously suit — an empty
string, a blank string, an empty array, `undefined`, `null`, `0`, `false`, `"42"`, `"true"`, an
object, and the required forms of two of them. Most of the differences this document records live at
exactly those edges, and D4 was found because somebody asked a text setting what it does with `[]`.

**Two readers, one table of decided changes** — the shape M34's `personal-data.ts` uses for the
export and the erasure. The engine must reproduce the record exactly except at the 41 listed ids,
where it must produce the **recorded new answer** rather than merely something different; the four
entry points must produce either the old answer or the decided one, which is true on both sides of
the port and is what lets one suite guard the migration itself. A listed change that no longer
differs fails the suite, so an exemption cannot outlive its reason.

## 6. The three behaviour changes, decided

The owner approved fixing all three on 2026-08-27, **to the standard rather than to whatever the
four validators happened to do**. Researching them changed two of the three fixes:

| #      | The bug today                                                                   | The fix, and where it comes from                                                                                                                                                            |
| ------ | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D5** | A ticked HTML checkbox posts `"on"`, and the form validator records **`false`** | Accept the wire encodings (`on`/`off`, `1`/`0`) and **refuse** an unrecognised value instead of answering "no" for the sender. Absent stays false — it is indistinguishable from unchecked. |
| **D8** | Specs silently deduplicate; content and forms store the duplicate               | **Refuse** it. JSON Schema's `uniqueItems` is a constraint, not a rewrite — and deduplicating would have been the last silent reinterpretation of the three.                                |
| **D9** | Forms accept `"3/4/2020"` and store it as typed                                 | One **RFC 3339** rule, which is the rule content already applies. A browser's `<input type="date">` was always compliant.                                                                   |

The parity harness then found a fourth: **D13** — `required` on a boolean means "must be true",
because the four surfaces gave that question three different answers and only one of them survives
D5's own reasoning. It is a refusal, it is stricter than what shipped, and no seeded definition is a
required boolean. **D14** is not a fifth: it is a mapping decision that changes no behaviour.

Two of the first three refuse payloads a public endpoint accepts today. That is the point: each currently
_succeeds_ while recording something the sender did not mean — a "yes" as "no", a date as the wrong
day, a set with a repeat in it. A refusal is the smaller harm, and each gets its own test asserting
the new behaviour (T35.1c AC3) and a line in the MR.

Everything else is either additive (D2, D3), mechanical with the verdict preserved (D6, D7),
explicitly preserved (D1, D4, D10), or out of scope (D11, D12).

## 7. The metadata contract, and what a grid may build from it

Added by T35.3a–c. A panel generates its editors, filters and list columns from one document per
resource — `GET /admin/field-metadata/{surface}/{resource}` — instead of hardcoding a screen apiece.

### The document

| Key                            | What it is                                                               |
| ------------------------------ | ------------------------------------------------------------------------ |
| `key`                          | The address of the value. Never translated, never renamed in place       |
| `type`                         | A registry key — `text`, `date`, `select`. Never a legacy enum value     |
| `kind`                         | The primitive it is STORED as, so a client parses before it renders      |
| `label` `help`                 | Copy, in the reader's language                                           |
| `control`                      | The AUTHOR's presentation choice (`radio`, `checkbox`) — not the panel's |
| `required` `unique` `readOnly` | Facts about this definition, on this surface, for this caller            |
| `config`                       | The type's own configuration, as the definition stored it                |
| `valueSchema`                  | A JSON Schema fragment for the stored value — the validation summary     |
| `capabilities`                 | `sortable` · `filterable` · `searchable` · `localisable`                 |

### What a grid may build, and what it may not

**A flag is a promise that something exists.** `sortable`, `filterable` and `searchable` are the
type's ceiling INTERSECTED with a real declaration — a `defineListContract` alias (#544) or an
admin-search provider that matches on the field. So:

- **`sortable: true`** → `?sort=<key>` and `?sort=-<key>` are accepted by that resource's list, and
  the column behind it is indexed.
- **`filterable: true`** → the resource's list accepts a filter parameter for that key.
- **`searchable: true`** → `GET /admin/search` matches on it.
- **`unique: true`** → a duplicate is refused by a **database constraint**, not by a check that races.
- **`readOnly: true`** → the caller may read it and the write path will refuse it.

**Today four of the five surfaces report all three as false**, and that is the honest answer rather
than an omission. A content type's list sorts entry COLUMNS — title, slug, `createdAt` — and its
search matches the entry's search vector; neither reaches inside `data`. A form's submissions are
listed by status and date, not by answer. Only a profile field declared `searchable` has a query
layer behind it. When a field-level sort is built, it is declared where the QUERY is and the
metadata reads it — never the other way round.

### The rule that keeps it honest

Metadata that promises a filter the query layer does not have is **worse than no metadata**: the
panel renders the control, the control returns everything, and nobody can tell whether the filter
ran. So no flag is declared in the metadata layer, and
`test/endpoint/admin/capability-flags.test.ts` exercises every flagged field against the thing that
must be true for it — generated from the document, so a field flagged next year is covered the day
it appears.

### What never appears

No presentation: no widths, colours, icons, modal sizes or class names, at any depth, including
inside a stored `config`. The backend owning the panel's appearance is how a CMS acquires a UI
nobody can change, and one hint ("just the icon") is the whole slide. The response schema is
`additionalProperties: false`, so this is enforced rather than promised.

### Sources

- [MDN — `<input type="checkbox">`](https://developer.mozilla.org/en-US/docs/Web/HTML/Element/input/checkbox)
- [Submitting unchecked checkboxes, and treating missing as false](https://www.xjavascript.com/blog/how-to-submit-unchecked-checkbox-also/)
- [JSON Schema — `uniqueItems`](https://www.learnjsonschema.com/2020-12/validation/uniqueitems/)
- [REST API date format best practices](https://criteria.sh/blog/rest-api-date-format-best-practices)
- [ISO 8601 vs RFC 3339 for JSON APIs](https://toolshref.com/iso-8601-vs-rfc-3339-json-api-dates/)

## 8. Options a field does not store (#1303)

A `select` or `multiselect` keeps its options in its definition, which is right for a list an operator
writes and wrong for one the composition decides. The kinds of thing a shop sells are whatever its
enabled modules contribute; three of them copied into the `product_kind` field were out of date the
day a module added a fourth, and the editor then refused a kind the order path would have taken.

Such a field names a **source** in `config.optionsFrom` and stores no `options`. A source is declared
with `defineFieldOptionSource` and contributed through `contributes.fieldOptionSources` by the unit
that owns the list (`src/services/fields/option-sources.ts`). Commerce offers
`commerce.order.lineKind`.

- **One list, two readers.** `optionValues` (the validation of a write) and `toFieldMetadata` (what a
  panel renders) both read the source, so the editor cannot offer what the write refuses. The metadata
  keeps `optionsFrom` beside the expanded `options`: a panel tells a list it may not edit from one it
  may.
- **A module that is off.** Its source is not composed: the field offers nothing from it, a stored
  value stays, and a write of that value is refused. This is the rule a module's field type follows
  (M72 T72.3), for the same reason: the value is the module's, kept for when it is back.
- **What a sourced field is not.** It is not a catalogue filter (`facet` is refused beside
  `optionsFrom`): the facet counts and labels a field's stored options. Its labels are the source's
  own and are not translated through the definition; a source that needs translated labels answers
  with them.
- **Whose name.** A source's id is `<unit>.<subject>.<noun>` and the unit must be the one
  contributing it, checked at boot, as a strategy slot's is.

The decision was between this and a recipe step that adds an option to a stored list. The step is
simpler and leaves the option behind when its module is switched off, and makes the field depend on
the order recipes ran in. Reading the list where it is decided has neither problem, and it is how
the form libraries that meet this settle it: Django's `ChoiceField` takes a callable for `choices`,
evaluated each time the form is built, and WTForms documents assigning a `SelectField`'s choices per
request for the same case.

- [Django — `ChoiceField.choices`](https://docs.djangoproject.com/en/5.0/ref/forms/fields/#choicefield)
- [WTForms — select fields with dynamic choice values](https://wtforms.readthedocs.io/en/3.1.x/fields/#wtforms.fields.SelectField)
