---
id: POST /admin/profile-fields/
auth: admin
feature: "—"
permission: profile_fields.create
test: test/endpoint/admin/profile-field-endpoints.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "🔴 An operator who may edit a customer may NOT add a required question to every registration — `users:manage` is read-only on this resource (AC 5)."
---

# POST /admin/profile-fields/ — scenarios

- **Auth:** admin, `profile_fields.create` · **Test:** `test/endpoint/admin/profile-field-endpoints.test.ts`

## Scenarios

| #   | class                   | actor                   | expectation                                                                                                                                                                                                                                                  |
| --- | ----------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| S1  | happy · round-trip      | `settings:manage`       | 201; read back from the row                                                                                                                                                                                                                                  |
| S2  | conflict                | `settings:manage`       | 409 on a key another definition holds                                                                                                                                                                                                                        |
| S3  | validation              | `settings:manage`       | 400 on a key that could not name an index, **and nothing is written**                                                                                                                                                                                        |
| S4  | 🔴 forbidden            | `users:manage` **only** | 403, **and nothing is written** (AC 5)                                                                                                                                                                                                                       |
| S5  | unauth                  | guest                   | 401, **and nothing is written**                                                                                                                                                                                                                              |
| S6  | validation              | `settings:manage`       | **422** on a presentation key in `config`, every offender named                                                                                                                                                                                              |
| S7  | validation              | `settings:manage`       | **422** on a presentation key nested inside `config.options[i]`                                                                                                                                                                                              |
| S8  | validation · round-trip | `settings:manage`       | `config.checksum` `luhn` or `mod11_descending` is stored; another, or one on a type without the setting, is **422** `profile_field.checksum_invalid` at `config.checksum`, **and nothing is written** (`test/endpoint/admin/profile-field-checksum.test.ts`) |

S6/S7 are **#1015**. A definition's `config` describes what the field asks, not how it looks, and
`width` / `icon` / `cssClass` were accepted here with a `201` and served back through
`GET /admin/field-metadata/profile` to every panel. The document is stripped on the way out as well,
and the two are not alternatives: the strip covers every surface and every row already stored, this
covers the one person who can still do something about it. A `201` followed by the key silently gone
on read-back is the worst of the three answers. Every offender is named in one response — an author
who pasted a style object should not submit three times to learn about three keys.

S3 sends a key carrying a quote and a statement terminator. The key becomes a JSON path **and** an
index name, neither of which takes a bind parameter, so it is checked before anything is written
rather than before it is used.

## 🔴 The AC 5 refusal is attributable, which is rare on this lane

`users:manage` grants `profile_fields` **read-only**; `settings:manage` grants the writes. So this
403 is caused by the permission its title names, not by an actor holding nothing — the only place on
this lane's surface where that is true. Sabotage A widened `users:manage` to full write on the
resource and reddened exactly the four AC 5 scenarios and nothing else.

The actor is `asAdminWithCapability`, never `asAdmin`: `asAdmin` picks the least-privileged **system**
role granting the list, and that role also holds `settings:manage`, so this scenario returned 201 on
the first run and looked exactly like a defect.

## Existing coverage, referenced rather than repeated

`profile-fields.test.ts` (462 lines) and `capability-flags.test.ts` meet AC 1 to AC 5 between them.
None of it is restated here.
