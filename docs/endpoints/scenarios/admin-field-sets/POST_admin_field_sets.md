---
id: POST /admin/field-sets/
auth: admin
feature: "—"
test: test/endpoint/admin/field-sets.test.ts
dependsOn:
  - POST /admin/auth/login
settings: []
i18n: the set's own name and its members' labels are operator text, stored as typed
notes: "A member is stored JSON copied into every owner, so `additionalProperties: false` on it is the load-bearing line."
---

# POST /admin/field-sets/ — scenarios

- **Auth:** admin · **Permission:** `content_types.create` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/field-sets.test.ts`

## Why the permission is the content-type one

A set is a composition of the field vocabulary, and somebody who may define what a field _is_ may
define what an address is. A separate resource would be a permission nobody grants.

## 🔴 `additionalProperties: false` on the member is the whole safety story

A member is stored JSON that is **copied into every definition that names the set** and read back by
every consumer of one. Anything the schema lets through is written into all of them. So the member
schema is closed, and two scenarios exist because of it:

- **S5** — a member may deliberately carry **no permission**. A member lives inside an array nested in
  one key, and withholding it would need a second read gate that walked into items, which the
  field-permission work forbids. Opening the member schema is what reddens S5; nothing in the service
  refuses `readPermission`, because nothing in the service has to.
- **S2** — a member _may_ carry a condition, and its shape is `{ field, equals }` and nothing else. An
  `op` key is refused rather than stored and ignored, which is what keeps an operator out of an
  expression language.

## The validation contract names the POSITION

`details.fields` on a bad member is `members.0.type`, not `members`. That is the point of the
contract — a panel puts the message on the right row — and a scenario asserting `members` would fail
against a correct response. Worth writing down because the natural assertion is the wrong one.

| #   | Given / When                                                                  | Then                                                                              | Class              |
| --- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------ |
| S1  | a key, a name and three members                                               | 201; the row exists with its name; `usedBy` 0; active by default                  | happy · round-trip |
| S2  | a second set whose member carries `{ field, equals }`; then one carrying `op` | 201 and the condition is read back; the `op` form is 400                          | happy · validation |
| S3  | a key that already exists                                                     | 409 `CONFLICT`; still one row                                                     | conflict           |
| S4  | `key: "Address"` · no `name` · a member with no `type` · 51 members           | 400 each, naming `key`, `name`, `members.0.type`; nothing written                 | validation         |
| S5  | a member carrying `readPermission`                                            | 400 — a member has no permission, and the closed schema is where that is enforced | validation         |
| S6  | two members answering to one key                                              | refused, naming the key; nothing written                                          | validation         |
| S7  | an admin without `content:manage`                                             | 403; nothing written                                                              | forbidden          |
| S8  | no cookie · a garbage token · a customer's session                            | 401, 401, **403**; nothing written                                                | unauth             |

**Not applicable.** `notfound` (no identifier in the route), `list`, `feature-gate`, `locale` (the name
and labels are the operator's own text), `ratelimit` (the global tier applies; the tighter per-route
limit is on the PATCH, where the cost is proportional to the instance).

## Audit — what already covered this

`test/integration/field-sets.test.ts` proves the duplicate member key with both positions, the
surface-type refusal naming the member, and that one set validates identically on content and on spec.
Referenced, not rewritten. What these scenarios add is the envelope, `details.fields`, the closed member
schema asserted through the permission case, the condition's exact shape, and the guards apart.
