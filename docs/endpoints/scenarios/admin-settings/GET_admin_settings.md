---
id: GET /admin/settings/
auth: admin
feature: "—"
test: test/endpoint/admin/admin-settings.test.ts
dependsOn:
  - POST /admin/settings/
settings: []
i18n: per-locale
notes: "The gated-group exclusion is in the QUERY, so `total` never counts a row the admin may not know exists (#531)."
---

# GET /admin/settings/ — scenarios

- **Tier:** 4 · **Auth:** admin (`settings.list` ← `settings:manage`)
- **Test:** `test/endpoint/admin/admin-settings.test.ts`

## A row is a form field, not a key/value pair

The DTO carries `type` and `config` because the panel has to choose an input for each row, and
`overridable` because it has to be able to say why a company may not answer this one. A response that
returned only `key` and `value` would be a settings API the panel could not render.

`overridable` comes from the override classification (`setting-overrides.ts`), not from anything on
the row, which is why it can be `false` for a row that looks entirely ordinary.

## Why the pagination scenario is about `total`, not about the rows

The exclusion of a developer-gated group happens inside the `where`, and #531 is the reason. The list
used to read every row and drop the gated ones afterwards; `skip`/`take` then sliced the untrimmed
set, so a page could arrive short and `total` counted rows the caller was not allowed to know
existed. S2 and S3 assert the property that mistake violated — the two pages together are the whole
visible set with nothing repeated, and a group filter narrows the count as well as the rows.

The developer-gated half of the same mechanism is `test/integration/developer-settings-gate.test.ts`
S1, and is not repeated here.

## The label is localized; the value never is

`localizeSettingDTO` resolves `label` and a SELECT's option labels through the translation store, and
leaves `value` alone (D3). S5 asserts both halves in one response, because a change that started
translating values would leave the label assertion passing.

| #   | Given / When                                                                                    | Then                                                                                                                                                                                                                                                                       | Class     |
| --- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| S1  | one registered field                                                                            | 200; the row carries key, group, label, type, value, `isPublic`, `overridable`, `overridden`, `instanceValue`, `config`, `sortOrder`                                                                                                                                       | happy     |
| S2  | three fields, `pageSize=2`, both pages                                                          | `total` is 3 on both; the two pages are the whole set with nothing repeated                                                                                                                                                                                                | list      |
| S3  | two branding fields and one general, `group=branding`                                           | `total` is **2** — the filter narrows the count, not only the rows shown                                                                                                                                                                                                   | list      |
| S4  | `group=` a group nobody has registered                                                          | 200 with an empty page and `total` 0 — not a 404                                                                                                                                                                                                                           | list      |
| S5  | 🌍 a Persian label translation, `accept-language: fa`                                           | the label answers in Persian and the **value** is untouched                                                                                                                                                                                                                | locale    |
| S6  | an admin without `settings:manage`, then a customer                                             | 403 both times                                                                                                                                                                                                                                                             | forbidden |
| S7  | no cookie, then a garbage token                                                                 | 401 both times                                                                                                                                                                                                                                                             | unauth    |
| L1  | 🔴 Read with `Accept-Language: fa`, then `en` (in `test/endpoint/admin/setting-labels.test.ts`) | A declared setting's label, its options' labels and the new `groups` headings in Persian, then English, each with its `labelKey`; the instance's own translation, an operator's rewritten label and an operator's own setting or group answer as they are, `labelKey` null | locale    |

**Not applicable:** `validation`, `round-trip`, `conflict` (read-only), `notfound` (no path
parameter), `ownership` (the instance's registry is not owned by a caller), `feature-gate`,
`ratelimit` (the admin tier's default), `pii` (an administration surface deliberately serves what it
stores — see `GET /admin/settings/{key}` S3).
