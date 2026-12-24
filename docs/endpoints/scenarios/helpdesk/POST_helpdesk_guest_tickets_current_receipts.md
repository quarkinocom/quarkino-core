---
id: POST /helpdesk/guest/tickets/current/receipts
auth: public
feature: helpdesk_tickets
test: test/endpoint/helpdesk/requester-guest.test.ts
dependsOn:
  - GET /helpdesk/guest/tickets/current/messages
settings: []
i18n: n/a
notes: "Raises the guest's read place."
---

# POST /helpdesk/guest/tickets/current/receipts — scenarios

- **Auth:** public
- **Feature:** `helpdesk_tickets`
- **Test:** `test/endpoint/helpdesk/requester-guest.test.ts`

The signed-in receipt, on the guest's conversation.

| #   | Given / When | Then               | Class  |
| --- | ------------ | ------------------ | ------ |
| S1  | `readSeq` 1  | 200 `{readSeq: 1}` | happy  |
| S2  | no token     | 401                | unauth |

**Not applicable:** the classes the `/me` receipt covers (`round-trip`, clamping) are the same code; `forbidden`, `conflict`, `list`, `locale`, `ratelimit`.
