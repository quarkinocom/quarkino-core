# Panel foundation: what the back end owes the admin panel before and while it starts

> Carried over from the previous tracker: issue 1465, opened 2026-12-01. Labels: area::admin-panel, area::api-contract, priority::high, type::epic.

The back-end work the first weeks of the admin panel lean on. None of it blocks a start.

Estimates are rough, in developer-days, measured at `1c3c2f443` (v2.0.0-rc.5). **[v]** was checked in the code; **[u]** is unverified: check it before starting.

- [x] A1 Admin-panel guide, screen manifest and endpoint index (own issue) (3-5)
- [x] A2 Complete `/admin/navigation` and localise its labels: they are literal English in `src/services/admin-nav`, and many screens have no entry [v] (2-4)
- [x] A3 Publish `x-permission` for the admin operations that do not carry it [v] (1-2)
- [x] A4 Decide the 67 `x-stability: experimental` operations; stabilise what the panel needs [v] (0.5 to decide)
- [ ] A5 Named schemas in the OpenAPI document, 24 today [v] (3-6, low confidence). The panel's first eleven are done (#20): User, Order, Entry, ProductUnit, Role, Organisation, Asset, Transaction, Wallet, Currency, Setting. The rest before 1.0.0.
- [x] A6 Decide the panel's domain and cookie setup: it must be same-site with the API (0.5)
