# Panel endpoints: operations the panel's screens will ask for

> Carried over from the previous tracker: issue 1470, opened 2026-12-01. Labels: area::admin-panel, area::api, priority::medium, type::epic.

Gaps found per screen. Order follows the screens; nothing here blocks the first phases.

Estimates are rough, in developer-days, measured at `1c3c2f443` (v2.0.0-rc.5). **[v]** was checked in the code; **[u]** is unverified: check it before starting.

- [x] D1 Admin invoices and credit notes: no admin route [v] (2-3). Done (#20): a tax class has `isActive` and a delete; a newsletter subscriber is read by id. Content type and service client are as they were.
- [x] D2 Notification delivery log and resend [v] (2-3)
- [x] D3 Media metadata (alt, title, folder) and search [v] (1-2)
- [x] D4 Free-text search on more lists; few have `q` [v] (2-4)
- [x] D5 Stock overview across products; stocktake has a service and no endpoint [v] (3-5)
- [ ] D6 Claim reasons, states and flow; a claim opened by an operator [v] (3-4)
- [ ] D7 Small holes: delete or deactivate for tax, content type and service client; newsletter subscribers; GET by id [v, GET by id u] (2-3)
- [x] D8 Memberships across customers [v] (1)
- [x] D9 Queues, failed jobs and retry [v] (2-4)
- [x] D10 Privacy request list [v] (1-2)
- [x] D11 Chat-bot administration [u] (2-4)
- [x] D12 Bulk actions on media, inventory, wallet [u] (2-3)
- [x] D13 Link and unlink a customer's external identity by an operator [u] (1-2)
- [ ] D14 Manage locales and override system messages [u] (2-3)
- [x] D15 Audit export and GET by id [u] (0.5-1)

Also unverified: administration of case types. Audit of form create and update: done (#20).
