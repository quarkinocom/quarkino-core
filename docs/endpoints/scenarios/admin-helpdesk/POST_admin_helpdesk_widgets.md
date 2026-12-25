---
id: POST /admin/helpdesk/widgets
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/widget-create.test.ts
dependsOn:
  - GET /admin/helpdesk/widgets
settings: []
i18n: n/a
notes: "Creates a chat widget: a server-minted key, exact https origins, the organisation's active teams, a closed config; audited."
---

# POST /admin/helpdesk/widgets — scenarios

- **Auth:** admin; `helpdesk_settings.create` (`helpdesk:configure`), in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/helpdesk/widget-create.test.ts`

Body `{ name, isActive?, departmentIds?, config?, allowedOrigins?, identityMode?, offlineMode? }` → 201 `{ widget }` (#183 D2, livechat-technical §2.2–2.3, §3.2). The key is `hw_` and 24 base64url characters, minted by the server and never taken from the caller. Audited `helpdesk.widget.created` with the name, the identity mode and the sites.

## The rules it holds

- **Sites.** Each entry is an exact origin: `https:` only, a host of two labels at least, an optional port; no path, query, fragment, user, wildcard, IP literal or trailing dot. Stored as a browser sends `Origin` (lower case, punycode, no default port), duplicates merged, at most 20. A widget with no site admits no page.
- **Teams.** Active teams of the acting organisation only, at most 20.
- **Config.** A closed schema (`appearance`, `texts` per locale, `preChat`, `features`), every string bounded; an unknown key is 400. A select pre-chat field must have choices and only a select may; keys are unique.

## The lenses

- **Super-admin.** 🔒 A team of another organisation is refused like a missing one (S4), so a seller cannot route its chats into another's queue.
- **Operator.** Every refused site, team or field is named in one answer, by index (S3, S4, S5).
- **UX.** A name alone makes a widget; it answers no page until a site is added (S2).
- **Customer, UI.** Dismissed.

| #   | Given / When                                                                                          | Then                                                                              | Class      |
| --- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------- |
| S1  | every field; sites with case, a slash, a duplicate and a port                                         | 201; the key minted; sites normalised; the row and the GET agree; audited         | round-trip |
| S2  | a name alone; another, switched off                                                                   | 201 with defaults; two different keys                                             | happy      |
| S3  | 🔒 an `http:` site, a wildcard, a path, a user beside a good one                                      | 422 `helpdesk.widget_config_invalid` naming `allowedOrigins.1–4`; nothing written | validation |
| S4  | 🔒 another organisation's team, an inactive one, a missing one                                        | 422 naming `departmentIds.0–2`; nothing written                                   | ownership  |
| S5  | a repeated field key, a select without choices, a text with some                                      | 422 naming each                                                                   | validation |
| S6  | no name; an unknown config key, a bad colour, an over-long text, the key or secret supplied; 21 sites | 400 `REQUEST_VALIDATION`; nothing written                                         | validation |
| S7  | no session                                                                                            | 401 `UNAUTHORIZED`, no field details                                              | unauth     |
| S8  | `helpdesk:work` and `helpdesk:oversee`                                                                | 403 `FORBIDDEN`; nothing written                                                  | forbidden  |

**Not applicable.** `conflict`: no caller-chosen unique field; a key collision is retried by the server. `notfound`: no id. `pii`: no person. `list`: one row. `locale`: the texts are stored per locale as given. `feature-gate`: the module is the switch. `ratelimit`: none of its own.
