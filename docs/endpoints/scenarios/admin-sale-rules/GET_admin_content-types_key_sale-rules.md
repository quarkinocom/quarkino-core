---
id: GET /admin/content-types/{key}/sale-rules
auth: admin
feature: "—"
test: test/endpoint/admin/currencies-and-sale-rules.test.ts
dependsOn: []
settings: []
i18n: the form is localized for the admin's panel locale
notes: "No route-level permission. Each PANEL declares its own capability and the response contains only the panels this admin may see — a write into any other is a 403."
---

# GET /admin/content-types/{key}/sale-rules — scenarios

- **Auth:** admin · **Permission:** per panel, inside
- **Test:** `test/endpoint/admin/currencies-and-sale-rules.test.ts`

## Why the route declares no permission

The file says it, and the reasoning is the same one the report endpoints give:

> A single route-level capability would either lock a fulfillment admin out of the shipping rules or
> hand a support admin the tax rates — the registry already knows the right answer per panel.

`test/integration/admin-sale-rules.test.ts` covers that filtering thoroughly — the descriptor and
where each value came from, the panel locale, dependency-gated fields, a panel hidden from a reader
without its capability, and a write into an unseen panel answering 403 rather than a field message.
None of it is repeated here.

## Scenarios

| #   | Class | Scenario                           | Expect                              |
| --- | ----- | ---------------------------------- | ----------------------------------- |
| 1   | 200   | read the form                      | the panels and their current values |
| 2   | 404   | a content type that does not exist | 404                                 |
| 3   | 401   | no cookie                          | 401                                 |
