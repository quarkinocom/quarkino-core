---
id: DELETE /admin/broadcasts/{id}
auth: admin
feature: "—"
permission: broadcasts.edit
test: test/endpoint/admin/broadcasts.test.ts
dependsOn:
  - POST /admin/broadcasts/
settings: []
i18n: n/a
notes: "A draft only. One that was sent is the record of who was written to, and is kept."
---

# DELETE /admin/broadcasts/{id} — scenarios

- **Auth:** admin, `broadcasts.edit` (the capability `broadcasts:manage`), and **no** step-up
- **Depends on:** `POST /admin/broadcasts/`
- **Test:** `test/endpoint/admin/broadcasts.test.ts`

A draft made by mistake, or never sent, is removed (#222). The row goes; nothing points at it,
because no delivery carries a draft's id (a preview is a test send and names no broadcast).

One statement deletes the row only while it is a `DRAFT`, so a delete and a send at the same moment
meet at it: one wins. If the send won, the delete is 409. If the delete won, the send finds no draft.

## The lenses

- **Operator.** `broadcast.deleted` keeps the title, the class and the channel of what was removed.
- **UX.** It cannot be taken back: ask before it. A `CANCELLED` or `FAILED` broadcast cannot be deleted.
- **Super-admin.** Not organisation-scoped: a broadcast addresses the instance's accounts, and its capability is the instance's.
- **Customer.** Dismissed: no customer reaches it (the 403 row).

| #   | Given / When                                                   | Then                                                                  | Class      |
| --- | -------------------------------------------------------------- | --------------------------------------------------------------------- | ---------- |
| S1  | a draft, and another beside it                                 | 204; its row is gone, the other stays; one audit entry with the title | round-trip |
| S2  | asked again; an id nobody has                                  | 404 `broadcast.not_found`; no second audit entry                      | notfound   |
| S3  | one that is `QUEUED`, `SENDING`, `SENT`, `CANCELLED`, `FAILED` | 409 `broadcast.not_a_draft`; no table changed                         | conflict   |
| S4  | no session; a customer; an operator without the capability     | 401; 403; 403; no table changed                                       | unauth     |
| S5  | the capability and no step-up                                  | 204                                                                   | happy      |

**Not applicable.** `validation`: no body, and the id's bound is the read's. `list`: one record. `ownership`, `feature-gate`, `locale`, `pii`: as the list's document says. `ratelimit`: the back office's tier.
