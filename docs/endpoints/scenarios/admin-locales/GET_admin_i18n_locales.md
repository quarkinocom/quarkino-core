---
id: GET /admin/i18n/locales
auth: admin
feature: "—"
test: test/endpoint/admin/locales-list.test.ts
dependsOn: []
settings:
  - i18n_active_locales
  - i18n_default_locale
i18n: lists the languages themselves; each carries its English and its own name
notes: "Every known language, enabled or not, with its source, direction and catalogue coverage (D-012 D)."
---

# GET /admin/i18n/locales — scenarios

- **Auth:** admin · **Capability:** `locales:manage` (developer tier), and the caller speaks for the
  instance
- **Test:** `test/endpoint/admin/locales-list.test.ts`

## What it is for

The language screen: which languages this build can answer in, which are on, which is the default,
and how complete each is before an operator switches it on. The list is every **known** language:
the kernel's `en` and `fa`, each enabled module's, and the operator's `QUARKINO_LOCALES_DIR`
(`source: "directory"`). A language that is not known cannot be enabled, and is not listed.

## Catalogue coverage is not content coverage

`catalogueCoverage` counts the system's messages (errors, labels, notification strings): the keys
of the `en` baseline over every composed unit, and how many of them the language has. A missing
message answers in English (D-012 B), so for a Persian shop every gap is English on a Persian
screen. That is why S3 asserts `fa` complete here, beside the parity test that holds it complete in
the gate. It is not the content coverage of `GET /admin/i18n/coverage`, which counts a type's records.

## The languages are the instance's

An operator acting inside one organisation is refused even when their role there grants
`locales:manage` (S6), with `locale.instance_only`: the enabled set and the default are every
organisation's. A super-admin without the developer capability is refused (S5).

| #   | Given / When                                                  | Then                                                                                   | Class          |
| --- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------- |
| S1  | nothing stored                                                | 200: `en` and `fa` enabled, `en` default, `fallback: "en"`; `fa` is `rtl`, from kernel | happy          |
| S2  | `["fa","de"]` and `fa` stored, the directory brings `de`      | 200: those read back; `de` has `source: "directory"`; `en` listed, not enabled         | happy          |
| S3  | the directory's German is partial                             | `en` and `fa` translate every key; `de` fewer; the units add up to the total           | happy · locale |
| S4  | no session; a garbage cookie                                  | 401                                                                                    | unauth         |
| S5  | a super-admin without `locales:manage`                        | 403 `FORBIDDEN`                                                                        | forbidden      |
| S6  | a company's operator holding `locales:manage` in that company | 403 `locale.instance_only`                                                             | forbidden      |

**Not applicable:** `validation` (no body, no query), `notfound` (no id), `round-trip` (a read),
`conflict`, `ownership` (instance-wide), `feature-gate` (no feature), `pii` (no person), `list`
(bounded by the languages this build knows; not paginated), `ratelimit` (the admin surface's own).
