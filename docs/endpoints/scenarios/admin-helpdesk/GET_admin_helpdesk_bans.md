---
id: GET /admin/helpdesk/bans
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/bans-list.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The acting organisation's visitor bans, newest first; expired ones marked and kept until retention; never an address or a digest."
---

# GET /admin/helpdesk/bans — scenarios

- **Auth:** admin; `helpdesk_moderation.block` (`helpdesk:moderate`), in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/helpdesk/bans-list.test.ts`

→ 200 `{ bans, total, page, pageSize }` (#183 D9). Each ban names its visitor (`id`, `widgetId`, `name`, `externalId`, `userId`, and `identified`: true when the visitor's site vouched for it with a signed token, so `name` is the site's word rather than something typed), what it `covers` (`visitor`, `address`, `bucket`), its `reason`, `expiresAt` (null: until lifted) and `active` (false once expired). `state=active|expired` and `visitorId` narrow it; `sort` takes `createdAt` and `expiresAt`. No address is stored, and no digest is answered.

## The lenses

- **Super-admin.** 🔒 Another organisation's bans are not in it, for an overseer of every organisation too (S3).
- **Operator.** An expired ban stays listed, marked, so the next operator sees the history until retention takes it 30 days after its expiry (S1, S2).
- **Customer.** 🔒 The ban holds keyed digests only; the answer carries none (S1).
- **UX, UI.** The visitor's name or site id is what a row shows, and `identified` tells a name the site vouched for from one an anonymous visitor typed; `active` saves the screen comparing times.

| #   | Given / When                                    | Then                                                                                 | Class      |
| --- | ----------------------------------------------- | ------------------------------------------------------------------------------------ | ---------- |
| S1  | 🔒 two bans here, one expired; one elsewhere    | 200; these two, newest first; `active` true and false; no digest                     | round-trip |
| S2  | `state=active`, `state=expired`, `visitorId`    | each narrows to its own                                                              | list       |
| S3  | 🔒 another organisation's operator              | 200 `{ bans: [], total: 0 }`                                                         | ownership  |
| S4  | `state=lifted`                                  | 400                                                                                  | validation |
| S5  | no session                                      | 401 `UNAUTHORIZED`                                                                   | unauth     |
| S6  | `helpdesk:work` alone                           | 403 `FORBIDDEN`                                                                      | forbidden  |
| S7  | a site user's ban beside an anonymous visitor's | `identified` true with the site's `externalId` and name; false for the anonymous one | round-trip |

**Not applicable.** `notfound`: a list. `conflict`: a read. `pii`: S1. `locale`, `feature-gate`: none. `ratelimit`: an operator's read, none of its own.
