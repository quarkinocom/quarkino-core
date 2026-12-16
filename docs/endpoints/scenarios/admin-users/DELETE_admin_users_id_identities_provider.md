---
id: DELETE /admin/users/{id}/identities/{provider}
auth: admin
feature: "—"
test: test/endpoint/account/identities.test.ts
dependsOn:
  - GET /admin/users/{id}
settings: []
i18n: n/a
notes: "An operator takes an identity away and can never add one: a link is the word of the module that verified it. The rank is read before the identity is."
perf:
  notBenchable: "the identity is gone after the first request, so every other one takes the 404 path — the harness's 99%-2xx floor refuses the record"
---

# DELETE /admin/users/{id}/identities/{provider} — scenarios

- **Tier:** 4 · **Auth:** admin (`users.edit`)
- **Test:** `test/endpoint/account/identities.test.ts`

The safe direction of the two: it takes a way into the account away. Linking is not here, because an
operator who could link a messenger to a customer's account could sign in as that customer.

| #   | Given / When                                               | Then                                                                 | Class               |
| --- | ---------------------------------------------------------- | -------------------------------------------------------------------- | ------------------- |
| A1  | an account with two identities, one removed                | 200 with the one left; the row is gone, the audit names the operator | happy + round-trip  |
| A2  | 🔴 the only thing the account is reached by                | 409 `identity.last_identifier`, the row stands                       | conflict            |
| A3  | a provider the account has none of; an account nobody has  | 404 `identity.not_linked`, nobody else's row is touched              | notfound            |
| A4  | 🔴 an operator on an account that outranks them            | 403 `role.cannot_act_on_role_at_or_above_your_level`, the row stands | forbidden           |
| A5  | an admin without `users.edit`, no session, a malformed key | 403, 401, 400; the row stands                                        | unauth + validation |

**Not applicable:** `list`, `locale` (the provider's name is resolved as `/me/identities` resolves it),
`feature-gate`, `ratelimit`, `pii` (the subject is in no answer), `ownership` (the account is the path).
