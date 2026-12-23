---
id: PUT /admin/i18n/locales
auth: admin
feature: "—"
test: test/endpoint/admin/locales-update.test.ts
dependsOn:
  - GET /admin/i18n/locales
settings:
  - i18n_active_locales
  - i18n_default_locale
  - default_locale
i18n: changes what every request can be answered in
notes: "Both settings in one transaction, held to each other; the brand default moves with the default (D-012 D)."
perf:
  notBenchable: "a write that changes the instance's languages; repeated, it measures the no-change path"
---

# PUT /admin/i18n/locales — scenarios

- **Auth:** admin · **Capability:** `locales:manage` (developer tier), and the caller speaks for the
  instance
- **Test:** `test/endpoint/admin/locales-update.test.ts`

## Why one write for two settings

The enabled set and the default are two settings, and each can still be written through
`PATCH /admin/settings/{key}`. One at a time they depend on the order: the active set's rule reads
the stored default, so going from `en` to Persian-only needs the default changed first, and the
default's own select offered every known language, enabled or not. This write takes the pair, checks
it with `localePairProblem`, and writes both rows in one transaction (`writeSettingValues`), each
change captured in the history, so the instance never holds half of it.

The settings PATCH now asks the same rule for `i18n_default_locale` (S9): a default that is not
enabled is refused at both doors with `locale.default_not_enabled`.

## What else it changes

- **The brand default** (`default_locale`, group `branding`, which the storefront reads from
  `/config`) is set to the new default at the instance's level, in the same transaction, when the
  default changes. An organisation's own brand value is left as it is.
- **The caches:** the locale cache is busted, so the next request negotiates with the new set (S1
  reads `Content-Language` from `/config/` at once), and each changed key is invalidated.
- **The log:** one `setting.update` audit row per setting changed, as the PATCH writes, with
  `via: "locales"`. A write that changes nothing writes no row and no history (S3).

## What it never does

Disabling a language deletes nothing. Its content stays and is no longer picked by negotiation; a
person whose stored language it was falls through to the default, and the stored value is kept;
enabling it again brings everything back. `en` may be disabled: it stays the language every missing
message falls back to (`fallback`).

| #   | Given / When                                               | Then                                                                                              | Class                   |
| --- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------- |
| S1  | `{enabled:["fa"], default:"fa"}`                           | 200; both rows and the brand default stored; a re-read agrees; `/config/` answers in `fa` at once | happy · round-trip      |
| S2  | `["fa","en","fa"]`, default `en`                           | 200; stored `["fa","en"]`: order kept, duplicate dropped                                          | happy · round-trip      |
| S3  | a change, then the same body again                         | three `setting.update` rows and three history records; the repeat adds none                       | round-trip · conflict   |
| S4  | default `fa` with only `en` enabled                        | 422 `locale.default_not_enabled` on `default`; no row written                                     | validation              |
| S5  | `xx` in the set                                            | 422 `settings.locales_unknown` on `enabled`                                                       | validation              |
| S6  | an empty set; no default; an extra field                   | 400 `REQUEST_VALIDATION` naming the field                                                         | validation              |
| S7  | no session, any body                                       | 401 with no `details.fields`                                                                      | unauth                  |
| S8  | a super-admin without the capability; a company's operator | 403 `FORBIDDEN`; 403 `locale.instance_only`; nothing written                                      | forbidden               |
| S9  | the settings PATCH of the default to a disabled language   | 422 `locale.default_not_enabled`; once enabled, the same PATCH is 200                             | validation · round-trip |

**Not applicable:** `notfound` (no id), `ownership` (instance-wide), `feature-gate`, `pii`, `list`,
`ratelimit` (the admin surface's own).
