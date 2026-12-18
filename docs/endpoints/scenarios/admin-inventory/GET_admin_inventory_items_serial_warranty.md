---
id: GET /admin/inventory/items/{serial}/warranty
auth: admin
feature: "—"
test: test/endpoint/admin/inventory-vocabulary.test.ts
dependsOn:
  - GET /admin/inventory/items/{serial}
settings: []
i18n: n/a
notes: "🔴 F-215 (#8): the shop could not see its own warranty registrations; there was no read of one."
---

# GET /admin/inventory/items/{serial}/warranty — scenarios

- **Auth:** admin · **Permission:** `inventory.view`
- **Test:** `test/endpoint/admin/inventory-vocabulary.test.ts`

## 🔴 The finding: a registration the shop could not read (#8: F-215)

A customer registers a piece's warranty through the public endpoint, and the shop that sold it had no way to see who, against which order, or for how long. This read answers it: `{ warranty: { id, email, orderId, startsAt, endsAt, months, registeredAt } }`.

The piece is found the way `GET /admin/inventory/items/{serial}` finds it (`lookupSerialForAdmin`, inside the caller's reach), then its registration is read. A piece with no registration is 404 `inventory.warranty_not_found`; a serial outside the caller's reach is the lookup's own 404, the answer a serial nobody holds gets.

## Not applicable

`round-trip` (a read), `conflict`, `list`, `feature-gate`, `locale`, `ratelimit` (tier `authenticated-read`, derived and centrally asserted).

| #   | Given / When                                                             | Then                                                                          | Class              |
| --- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 a piece with a registration                                           | 200; the body equals the stored row (id, email, order, period, months, date)  | happy              |
| S2  | a piece nobody registered                                                | 404 `inventory.warranty_not_found`                                            | notfound           |
| S3  | a serial nobody holds                                                    | 404 `NOT_FOUND` from the lookup                                               | notfound           |
| S4  | a serial of 129 characters                                               | 400 `REQUEST_VALIDATION` naming `serial`                                      | validation         |
| S5  | an operator of one organisation asking for a registered piece of another | 404, byte-identical to an unknown serial; nothing of the registration appears | ownership          |
| S6  | an admin without `inventory.view`, then a customer, then no cookie       | 403 `FORBIDDEN`, 403, then 401 `UNAUTHORIZED`                                 | forbidden · unauth |
