---
id: POST /admin/helpdesk/bans
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/ban-create.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}
settings: []
i18n: n/a
notes: "Bans one of the organisation's widget visitors, and optionally its last address or that address's /64, copied as keyed digests; audited."
---

# POST /admin/helpdesk/bans — scenarios

- **Auth:** admin; `helpdesk_moderation.block` (`helpdesk:moderate`), in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/helpdesk/ban-create.test.ts` (and what the visitor then sees, `test/endpoint/helpdesk/widget-bans.test.ts`)

`{ visitorId, covers?, reason?, expiresAt? }` → 201 `{ ban }` (#183 D9). `covers` is `visitor` (the default), `address` (also the one address the visitor last came from) or `bucket` (also every address of that address's IPv6 /64; an IPv4 address is its own bucket). The ban copies the keyed digest the visitor row keeps (`ipHash`, `bucketHash`): no address is ever stored. From the next request the visitor, and whoever comes from the covered address, is answered as an unknown token (401) or a busy address (429), never told; a banned visitor's open realtime connection ends at its next recheck. `expiresAt` must be ahead; absent, the ban stands until lifted, but only with `covers: visitor`: an `address` or `bucket` ban needs an `expiresAt` at most 30 days ahead (422 on `expiresAt` otherwise), because one address is shared by everybody behind a carrier's NAT, often thousands, and is handed to somebody else later. Audited `helpdesk.visitor.banned` with the ban's id, what it covers, its expiry and whether a reason was written: never the digest or the reason itself.

## The lenses

- **Super-admin.** 🔒 Another organisation's visitor is the 404 of a missing one, and nothing is written (S3). A ban reaches only its own organisation's widgets (widget-bans).
- **Operator.** A shared address (an office, a carrier's NAT) bans everybody behind it: `address` and `bucket` are the operator's choice, `visitor` the default. A visitor started before buckets were digested cannot be banned by bucket (S4).
- **Customer.** 🔒 Nothing about the address leaves the server; the visitor is never told (S1; widget-bans).
- **UX.** A ban from a conversation: the conversation names the visitor, which is the `visitorId` to send.
- **UI.** Dismissed: the answer is the list's row.

| #   | Given / When                                                                                    | Then                                                                                                                      | Class      |
| --- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | 🔒 `covers: bucket`, a reason, an expiry                                                        | 201; the visitor's bucket digest copied, no address in the row; audited without the digest or the reason                  | round-trip |
| S2  | `visitorId` alone; then `covers: address`                                                       | 201 `visitor`, until lifted, no digest; then the full address's digest                                                    | happy      |
| S3  | 🔒 another organisation's visitor; a missing one                                                | 404 `helpdesk.visitor_not_found`; nothing written                                                                         | notfound   |
| S4  | an expiry not ahead; `address`/`bucket` with no digest kept                                     | 422 `helpdesk.ban_invalid`, `details.fields.expiresAt` / `.covers`                                                        | validation |
| S5  | an unknown cover, an unknown field (`ip`), no visitor                                           | 400                                                                                                                       | validation |
| S6  | no session                                                                                      | 401 `UNAUTHORIZED`                                                                                                        | unauth     |
| S7  | `helpdesk:configure` and `helpdesk:work`, without `moderate`                                    | 403 `FORBIDDEN`                                                                                                           | forbidden  |
| S8  | 🔒 `address`/`bucket` with no end, or one past 30 days; then 30 days, and a visitor's with none | 422 `helpdesk.ban_invalid`, `details.fields.expiresAt` (`helpdesk.ban_address_needs_end`), nothing written; then 201 each | validation |

**Not applicable.** `conflict`: two bans of one visitor both stand, and lifting one leaves the other. `list`, `locale`, `feature-gate`: none. `ratelimit`: an operator's write, none of its own. `pii`: S1. `ownership`: S3.
