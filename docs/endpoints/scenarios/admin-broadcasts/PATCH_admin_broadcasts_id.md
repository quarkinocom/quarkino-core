---
id: PATCH /admin/broadcasts/{id}
auth: admin
feature: "—"
permission: broadcasts.edit
test: test/endpoint/admin/broadcasts.test.ts
dependsOn:
  - POST /admin/broadcasts/
settings: []
i18n: n/a
notes: "Only a draft is changed, by a write conditional on the status; what is given replaces what was there and the whole is checked again."
---

# PATCH /admin/broadcasts/{id} — scenarios

- **Auth:** admin, `broadcasts.edit` (the capability `broadcasts:manage`), and **no** step-up
- **Depends on:** `POST /admin/broadcasts/`
- **Test:** `test/endpoint/admin/broadcasts.test.ts`

A change to a draft (M81 T81.17).

## The whole is checked again, not the part that was sent

A patch that changes the channel from an email to a chat leaves behind content with a `subject`,
which a chat does not carry. Checking only what the request names would save a draft that cannot
be sent. So the service merges the change onto the row and checks the result as a create is
checked: the refusal names the field of the content it leaves behind.

## Only a draft, and decided by the write

`broadcast.not_a_draft` (409) for a broadcast that was sent, whatever became of it. The write is
`UPDATE … WHERE id = ? AND status = 'DRAFT'`: a send that lands between this request's read and
its write is not overwritten, and the request is answered the same 409.

## The lenses

- **Operator.** The audit entry holds `changed` (the fields the request named) and what the
  broadcast is after it for the fields that decide who is reached.
- **UX.** `scheduledAt: null` clears a schedule. An empty body is refused by the schema.
- **Super-admin.** Not organisation-scoped: a broadcast addresses the instance's accounts, and its capability is the instance's.
- **Customer.** Dismissed: no customer reaches it (the 403 row), and what a customer receives is `test/integration/broadcasts.test.ts`.

| #   | Given / When                                               | Then                                                                           | Class      |
| --- | ---------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------- |
| S1  | a draft; `title`, `class` and `scheduledAt`                | 200; the row holds all three; `broadcast.updated` names the three in `changed` | round-trip |
| S2  | an audience no composed module declares                    | 422 `broadcast.audience_unknown`; no table changed                             | validation |
| S3  | an empty body                                              | 400 `REQUEST_VALIDATION`                                                       | validation |
| S4  | a broadcast that is `SENDING`                              | 409 `broadcast.not_a_draft`; no table changed                                  | conflict   |
| S5  | an id nobody has                                           | 404 `broadcast.not_found`                                                      | notfound   |
| S6  | no session; a customer; an operator without the capability | 401; 403; 403; no table changed                                                | unauth     |
| S7  | the capability and no step-up                              | 200                                                                            | happy      |

**Not applicable.** `list`: one record. `ownership`, `feature-gate`, `locale`, `pii`: as the list's document says. `ratelimit`: the back office's tier.
