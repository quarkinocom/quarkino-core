---
id: GET /admin/i18n/messages/{locale}/{key}
auth: admin
feature: "—"
test: test/endpoint/admin/messages-read.test.ts
dependsOn:
  - GET /admin/i18n/messages
settings: []
i18n: one system message, in the language asked for and in English
notes: "One message as the list shows it (D-012 C)."
---

# GET /admin/i18n/messages/{locale}/{key} — scenarios

- **Auth:** admin · **Capability:** `messages:manage`, and the caller speaks for the instance
- **Test:** `test/endpoint/admin/messages-read.test.ts`

The editor's read: the row the list showed, fresh, before and after a save. An orphaned override is
still answered, so it can be read before it is removed; a key that neither the catalogue nor an
override has is a 404.

| #   | Given / When                                        | Then                                                                              | Class     |
| --- | --------------------------------------------------- | --------------------------------------------------------------------------------- | --------- |
| S1  | a base key; an overridden key; an orphaned override | 200 `base` with its placeholders; `overridden` with `updatedBy` named; `orphaned` | happy     |
| S2  | `nothing.here`; `xx`                                | 404 `message_override.unknown_key`; 422 `message_override.unknown_locale`         | notfound  |
| S3  | no session; without the capability                  | 401; 403 `FORBIDDEN`                                                              | forbidden |

**Not applicable:** `ownership` (instance-wide), `feature-gate`, `pii`, `list`, `conflict`,
`ratelimit`.
