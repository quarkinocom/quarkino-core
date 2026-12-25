---
id: GET /admin/users/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/admin-users.test.ts
dependsOn:
  - POST /admin/users/
settings: []
i18n: n/a
notes: "🔴 The PII guard is the RESPONSE SCHEMA, not the mapper — a mapper that leaked a hash left the test green (#815)."
---

# GET /admin/users/{id} — scenarios

**Labels (F-230).** The answer carries `labels` (`key`, `name`, `colour`, `assignedAt`) beside the record: the labels on it that this operator may use, as the label list shows them; none is `[]`.

- **Tier:** 4 · **Auth:** admin (`users.view` ← `users:manage`) · **p95:** 46 ms
- **Test:** `test/endpoint/admin/admin-users.test.ts`

## 🔴 What a "no credential material" test actually tests (#815)

Found while sabotage-verifying this bundle. The plan was ordinary — make the mapper leak a password
hash, watch S2 go red:

```ts
// src/models/user/admin-user.mappers.ts, deliberately broken
return { ...toAdminUserListItem(u), addresses: …, passwordHash: u.passwordHash };
```

**It stayed green.** Fastify serialises the reply through `adminUserResponseSchema`, which does not
declare `passwordHash`, so the field never left the process. Adding the property to the **schema** as
well turned it red at once, naming `body.user.passwordHash`.

So the guard is the response schema, and S2 is a spot check on one of them. That is the right place
for such a guard, and it works. What it means is that the bundle's second acceptance criterion —
nothing at any depth, including the export — rests on **749 hand-written schemas each being correct**,
with no sweep over them. Filed as #815, where the conformance suite is the natural home: it already
visits every operation and already has an allowlist-with-reasons mechanism.

## 404 for an erased account, and the same 404 for one that never existed

Deliberately identical. An erased account that answered differently from an absent one would confirm
that the person had been a customer here, which is the fact the erasure exists to remove.

The nesting is why S2 reads the whole body rather than the top level: `user` is safe on its own and
the addresses hanging off it are a second object nobody re-checks.

| #   | Given / When                                                                                       | Then                                                                                                                               | Class              |
| --- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a customer with one address                                                                        | 200; counts, the address book, and the profile fields                                                                              | happy              |
| S2  | 🔴 the whole body, at every depth                                                                  | no credential key anywhere, and no `$argon2` substring                                                                             | happy              |
| S3  | an id nobody has, then an id that has been erased                                                  | 404 both times — the same answer, so nothing is confirmed                                                                          | notfound           |
| S4  | an admin without `users:manage`, then no session                                                   | 403 then 401                                                                                                                       | unauth + forbidden |
| S5  | 🔴 orders in two currencies, two wallets; a reader without orders; an operator of one organisation | 200 with `summaries`: a row per currency; no orders; the orders of that organisation. `test/endpoint/admin/user-summaries.test.ts` | happy · ownership  |

**Not applicable:** `validation`, `round-trip`, `conflict` (read-only), `ownership`, `list`, `locale`,
`feature-gate`, `ratelimit`.
