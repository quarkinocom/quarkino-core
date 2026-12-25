---
id: DELETE /admin/helpdesk/bans/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/ban-lift.test.ts
dependsOn:
  - GET /admin/helpdesk/bans
settings: []
i18n: n/a
notes: "Lifts one of the organisation's bans by deleting it, from the next request; audited."
---

# DELETE /admin/helpdesk/bans/{id} — scenarios

- **Auth:** admin; `helpdesk_moderation.block` (`helpdesk:moderate`), in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/helpdesk/ban-lift.test.ts`

No body → 204 (#183 D9). The ban is deleted and refuses nothing from the next request: the visitor and the address it covered are answered as any other. Audited `helpdesk.visitor.unbanned` with the ban's id and what it covered: the audit log is the record of the ban once it is gone.

## The lenses

- **Super-admin.** 🔒 Another organisation's operator neither sees nor lifts it: 404, and it keeps refusing (S2).
- **Operator.** A ban somebody lifted already is 404: reload the list (S3).
- **Customer, UX, UI.** Dismissed: the visitor is never told of the ban, nor of its lift.

| #   | Given / When                       | Then                                                           | Class      |
| --- | ---------------------------------- | -------------------------------------------------------------- | ---------- |
| S1  | 🔒 an address ban, lifted          | 204; gone; audited; the visitor answered 200 again             | round-trip |
| S2  | 🔒 another organisation's operator | 404 `helpdesk.ban_not_found`; the ban stands and still refuses | ownership  |
| S3  | a missing ban; one already lifted  | 404 `helpdesk.ban_not_found`; audited once                     | notfound   |
| S4  | no session                         | 401 `UNAUTHORIZED`                                             | unauth     |
| S5  | `helpdesk:work` alone              | 403 `FORBIDDEN`; the ban stands                                | forbidden  |

**Not applicable.** `validation`: no body (a malformed id is 400 by the params' schema). `conflict`: a lift twice is S3. `list`, `locale`, `feature-gate`, `ratelimit`, `pii`: none.
