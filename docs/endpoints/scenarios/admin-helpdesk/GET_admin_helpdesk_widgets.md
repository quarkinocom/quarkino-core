---
id: GET /admin/helpdesk/widgets
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/widgets-list.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The organisation's chat widgets, newest first; revoked ones kept as history; a secret only as `hasJwtSecret`."
---

# GET /admin/helpdesk/widgets — scenarios

- **Auth:** admin; `helpdesk_settings.list` (`helpdesk:configure`), in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/helpdesk/widgets-list.test.ts`

Answers `{ widgets, total, page, pageSize }` (#183 D2, livechat-technical §3.2). Each widget is `{ id, key, name, state, isActive, departmentIds, config, allowedOrigins, identityMode, offlineMode, hasJwtSecret, jwtSecretRotatedAt, revokedAt, createdAt, updatedAt }`; `state` is `revoked` once revoked, else `active` or `inactive`. Sorted by `createdAt` (default, newest first) or `name`; `q` searches the name and the key; `state` narrows.

## The lenses

- **Super-admin.** 🔒 Only the acting organisation's widgets, in the rows and in the total; an overseer is no exception (S3). This is the marketplace's boundary: a seller sees its own chat.
- **Operator.** A revoked widget stays listed so its conversations' source is still named (S1, S2).
- **UI.** `hasJwtSecret` and `jwtSecretRotatedAt` say whether a host application can sign tokens; the secret itself is never answered (S1).
- **Customer, UX.** Dismissed.

| #   | Given / When                                                    | Then                                                          | Class      |
| --- | --------------------------------------------------------------- | ------------------------------------------------------------- | ---------- |
| S1  | an active, an inactive and a revoked widget; one has a secret   | 200, newest first, each `state`; no sealed secret in the body | happy      |
| S2  | none; then `state`, `q`, `sort=name`, a page past the end       | the empty set; each filter; `[]` with the total               | list       |
| S3  | 🔒 another organisation's widget beside one's own; an overseer  | only one's own, `total: 1`                                    | ownership  |
| S4  | an unknown `state`, a column as a sort, `pageSize` over the cap | 400 `REQUEST_VALIDATION`                                      | validation |
| S5  | no session                                                      | 401 `UNAUTHORIZED`                                            | unauth     |
| S6  | `helpdesk:work` alone                                           | 403 `FORBIDDEN`                                               | forbidden  |

**Not applicable.** `round-trip`, `conflict`: a read. `notfound`: no id. `pii`: no person; the secret's absence is asserted in S1. `locale`: the config's texts are answered as stored, every locale. `feature-gate`: the module is the switch. `ratelimit`: none of its own.
