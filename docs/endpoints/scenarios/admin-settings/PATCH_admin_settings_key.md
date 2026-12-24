---
id: PATCH /admin/settings/{key}
auth: admin
feature: "—"
test: test/endpoint/admin/admin-settings.test.ts
dependsOn:
  - POST /admin/settings/
settings: []
i18n: n/a
notes: "Publishing a row is refused unless the code names the key and never for a secret (#810); a secret written here is stored as one (#811); the group is not part of an update (F-330); a new type or config is held against the stored value (F-331)."
---

# PATCH /admin/settings/{key} — scenarios

- **Tier:** 4 · **Auth:** admin (`settings.edit` ← `settings:manage`)
- **Test:** `test/endpoint/admin/admin-settings.test.ts`

## The value is validated against the type the row will HAVE

A body may change `type` and `value` together, and `updateSettingForAdmin` validates against
`body.type ?? existing.type`. S2 asserts both directions in one scenario, because a handler that
validated against the _existing_ type would pass the accepting half and fail the refusing one, and a
handler that validated against nothing would pass both.

## Publishing a row is the code's decision, not the column's (issue AC 2, #810)

`isPublic` is a writable property of the body, so the criterion — a setting that is not on the public
allowlist never appears in `GET /settings/` or `GET /config/`, however it was written — needs the code
to be the authority and the column only a hint. It is, in both halves:

- **at the write**: `{ "isPublic": true }` is a 422 naming `isPublic` for a key that holds a secret
  (`settings.this_setting_holds_a_secret`) and for one that is not on the list of keys that may be
  public (`PUBLIC_SETTING_KEYS`, `settings.this_setting_is_not_on_the_public`). A key on the list is
  publishable, as the storefront's own fields are (S4c);
- **at the read**: `listPublicSettings` filters by the same list, so a row that reached
  `isPublic: true` by another door (an older instance, a migration, a direct UPDATE) still does not
  appear in either anonymous surface.

S4 drives both against the sharpest row in the registry, an instance secret the system provisioned for
itself: the PATCH is refused, and with the column forced true behind the API's back neither
`/settings/` nor `/config/` contains the key. S4b is a non-secret key that is merely not on the list;
S4c a key that is.

## A secret written here is stored as one (#811)

`storedSettingValue` encrypts a value written to a key the registry marks as encrypted at rest
(`isEncryptedAtRest`: `content_preview_secret`, `revalidate_webhook_secret`, the operator-typed CAPTCHA
secret), so `ensureDbSecret` reads back exactly what the operator chose and the instance cannot be
wedged by an ordinary edit (S5). The envelope the row already holds, sent back unchanged by a form
saved without touching the field, is kept as it is. An ordinary row stores what it is given (S5b).
Encrypting on the way in was chosen over refusing the write: an operator sometimes has to set the value
to one the storefront already holds, and a refusal moves the same act into a database session with none
of the encryption. `DELETE` still re-provisions.

## The definition of a setting (F-330, F-331, F-332)

`test/endpoint/admin/settings-definition.test.ts`.

- **The group does not change on an update (F-330).** A body naming a group other than the row's is a
  422 naming `group` (`settings.group_cannot_change`; `settings.key_belongs_to_its_group` for a key the
  code declares). The group decides who may write the key and whether a company may override it, so
  moving one is a change of owner and not an edit. The capability of both groups is still asked first.
- **A new `type` or `config` is held against the value already stored (F-331).** With no `value` in the
  body, the stored value is validated against the type and config the write leaves, and a text value
  under `NUMBER`, or one that is no longer an option, is a 422 naming `value`; nothing is written. A new
  type also passes the allowed-types check that creation makes. The stored value of a key encrypted at
  rest is an envelope and is not re-checked.
- **`i18n_active_locales` is validated (F-332).** A JSON list of known language codes, at least one,
  holding the instance's default (read from its row): anything else is a 422 naming `value`
  (`settings.locales_not_a_list`, `_empty`, `_unknown`, `_missing_default`). The reader still falls back
  to English alone on a value it cannot read, but a value it cannot read can no longer be written.

## The log has to tell a tenant's answer from the instance's edit

Acting inside a company, this endpoint writes the **overlay** rather than the instance row, and the
controller records `setting.override` instead of `setting.update`. S6 drives both in one scenario and
asserts the pair in order, because an audit that could not tell them apart would make the whole
overlay invisible to anybody reading the log afterwards.

What a company may _not_ change — the type, the group, `isPublic`, whether the setting exists at all
— is `test/endpoint/admin/setting-overrides.test.ts`'s subject and is not repeated here.

| #   | Given / When                                                                                          | Then                                                                                                                  | Class              |
| --- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a new value and a new label                                                                           | 200; both persisted, and the read-back agrees                                                                         | happy + round-trip |
| S2  | `type: NUMBER` with a text value, then with `7`                                                       | 422 then 200 — validated against the type the row will have                                                           | validation         |
| S3  | a key that is not in the registry                                                                     | 404; nothing is created                                                                                               | notfound           |
| S4  | `isPublic: true` on an auto-provisioned secret, then the anonymous reads                              | 422 naming `isPublic`; with the column forced true the public reads still omit it                                     | round-trip         |
| S5  | a plaintext `value` written over an auto-provisioned secret                                           | 200; stored as an envelope, and `ensureDbSecret` reads back what was typed                                            | round-trip         |
| S6  | the instance edits a key, then a company answers it                                                   | the log reads `setting.update` then `setting.override`, in that order                                                 | round-trip         |
| S7  | an admin without `settings:manage`, then no session                                                   | 403 then 401, and the old value survives both                                                                         | unauth + forbidden |
| L1  | 🔴 A body that sends back the label read in Persian (in `test/endpoint/admin/setting-labels.test.ts`) | 200; the label is not written: it is the code's own word, not an operator's. A new label of the operator's is written | locale             |

**Not applicable:** `conflict` (the key is the path, not the body), `ownership`, `list`, `locale`
(labels are translated through the translation store, not through this body), `feature-gate`,
`ratelimit`, `pii`.

## A declared key keeps its group (F-044)

A key the kernel declares in `setting-specs.ts` stays in the group it was declared in. The group decides
both the capability that guards the key and whether an organisation may override it
(`isOverridable`). While `i18n_active_locales` had no row, an operator with `settings:manage` alone could
create it under `general`. Now the declared group's capability is asked as well as the body's (403 when
either is missing), and any other group is **422** `settings.key_belongs_to_its_group` on `group`, on
create and on re-grouping. A key nobody declared is the instance's own, in any group.

## Two people with it open (#95)

The read answers a `version`; a change may send it back. When somebody saved since, the change is
refused with 409 `common.changed_since_read` and their save stands; the form reloads. Without
`version` the last save wins, as before. Two saves of one version at the same moment are one save
and one 409: the write is a claim on the id and the version, so the row lock lets one through.
Test: `test/integration/stale-saves.test.ts`.

Inside an organisation the version is the one shown: its own answer's, or the instance's where it
has none. A first answer based on the instance's is refused once another operator answered.
