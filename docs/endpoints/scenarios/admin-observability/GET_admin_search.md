---
id: GET /admin/search/
auth: admin
feature: per-provider
test: test/endpoint/admin/global-search.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "AC 1 says 'not even as a title'. The existing suite asserts the PROVIDER is absent; this asserts the needle is absent from the whole serialised body, which is a different and stricter claim."
---

# GET /admin/search/ — capability-scoped global search

- **Auth:** admin (no route permission; each provider carries its own) · **Feature:** per provider
- **Test:** `test/endpoint/admin/global-search.test.ts`

## Already covered elsewhere

`test/integration/admin-search.test.ts` (M21 T21.3) proves the 400 on an empty `q`, that a super
admin finds a draft entry, a user and an order with admin deep-links, that an EDITOR's users and
orders providers never run, that `?types=` restricts to one provider and stays capability-checked,
that a throwing provider drops its group while the response stays 200, that soft-deleted users are
excluded, and that `?limit` caps hits per provider.

## The route has no permission of its own

`authenticateAdmin` and nothing else. Every restriction is inside
`providersForCapabilities([...capabilities])`, which is the right design — a route-level permission
would have to be the union or the intersection of thirteen providers' — and it does mean the
scoping is the only thing between an admin and every record in the instance.

## AC 1's last clause is a stricter claim than "the provider did not run"

> …never sees a user in the results, **not even as a title**.

The M21 scenario asserts the users provider is absent from the group list. That is the right check
for one shape of leak and blind to another: a title leaked into a different group, or an error
string naming the record, would satisfy it.

S2 asserts over the **whole serialised response**. The needle is in the customer's email, first name
and last name, so any of the three escaping into any part of the body fails it — including the id.

S1 is the positive half and is not decoration: without it, S2 is equally consistent with _the search
is scoped_ and _the search finds nothing for anybody_.

S3 tries the obvious way round — naming the provider explicitly with `?types=users`. It narrows the
set; it does not widen the permission.

Measured: adding `users:manage` to the capability list inside the service reddens S2 and S3 and
nothing else.

## Scenarios

| #   | Class      | Expect                                                                                 |
| --- | ---------- | -------------------------------------------------------------------------------------- |
| S1  | happy      | 200 — a holder of `users:manage` finds the customer                                    |
| S2  | pii 🔴     | 200 — an admin without it sees nothing of them, anywhere in the body                   |
| S3  | forbidden  | 200 — `?types=users` is not a way round the capability                                 |
| S6  | list       | 200 — `?contentType=product` finds products alone, and nothing that is no entry (#222) |
| S4  | validation | 400 — an empty or whitespace-only query                                                |
| S5  | unauth     | 401 — no cookie                                                                        |
