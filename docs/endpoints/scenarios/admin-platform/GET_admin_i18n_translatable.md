---
id: GET /admin/i18n/translatable
auth: admin
feature: n/a
test: test/endpoint/admin/i18n-workbench.test.ts
dependsOn: []
settings: []
i18n: names fields and kinds by key; no text
notes: "Each kind has a capability of its own, so a panel that guesses gets a 403 per kind. This says which it may ask for."
---

# GET /admin/i18n/translatable — the kinds the caller may translate

- **Auth:** any admin; the list holds the kinds their capabilities open · **Feature:** none
- **Test:** `test/endpoint/admin/i18n-workbench.test.ts`

The translation surface guards each kind of record by the capability that owns it. Before this
read a panel learned which ones an operator has by asking for the coverage of each and counting the
403s (#222).

It answers `entityType`, how the kind is translated and its fields. `fields` kinds are read, written
and counted by this surface. `rows` (an entry) has a record per language: its group is read here, it
is written by its own operations, and coverage answers 404 for it. A kind only its own service
translates (a place, an upload policy) is not listed, because this surface answers 404 for it.

`locales` is the languages that are on, in their order, with the default marked (#368): whoever may translate can
read what to translate into without `locales:manage`, which `GET /admin/i18n/locales` asks. Whoever may translate no record and no system message (`messages:manage`) gets an empty list, as `types` is.

The list is not a secret: it is the same registry for every instance with the same modules.

## Scenarios

| #   | Class     | Expect                                                                                                                                         |
| --- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | happy     | 200 — every kind for a super-admin; for `taxonomy:manage` alone, exactly the two whose coverage is not a 403                                   |
| S2  | unauth    | 401 — no cookie                                                                                                                                |
| S2  | forbidden | 403 — a customer                                                                                                                               |
| S5  | happy     | 200 — for `taxonomy:manage` alone: `locales` is the enabled ones in their stored order, one the default; `GET /admin/i18n/locales` stays a 403 |

**Not applicable:** `validation`, `notfound`: no input. `list`: bounded by the composed kinds. `round-trip`, `conflict`: a read. `pii`: no record is in it.
