---
id: GET /admin/roles/capabilities
auth: admin
feature: "—"
permission: roles.view
test: test/endpoint/roles/role-endpoints.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The role editor's catalogue: what this instance's enabled units declare, and so what a role here may be given."
---

# GET /admin/roles/capabilities — scenarios

- **Auth:** admin · **Permission:** `roles.view` (from `users:manage`, as all of `/admin/roles` is, #956)
- **Test:** `test/endpoint/roles/role-endpoints.test.ts`

## What it lists depends on what is enabled

A capability is declared by the kernel or by a module (M72 T72.5), so the list a role editor offers
is not a constant: an instance without commerce has no `orders:manage` to grant. Each row names the
unit that declares it (`owner`), the system roles that hold it on every install (`grantedTo`), and
whether it is the install tier's alone (`developerOnly`), which no super-admin is ever listed for
(S2). A module that is off lists none of its own; a role that already holds one keeps it, unlisted.

That a module's capability appears under the module's name, and leaves with the module, is the slot's
contract and is held by `test/contract/capability-slots.test.ts`. What is here is the endpoint.

## A catalogue, not a page

Sorted by key, every capability once, and nothing else in the body: no `meta`, no page (S1). It is
bounded by what the code declares, which an operator cannot add to.

| #   | Given / When                                                                                       | Then                                                                                                                                                                         | Class     |
| --- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| S1  | an operator who manages roles                                                                      | 200; `capabilities` only, sorted by key, no key twice; the kernel's and a module's under their owners                                                                        | happy     |
| S2  | the same list                                                                                      | nothing `developerOnly` is granted to `super_admin`; a listed key is accepted by the grant route                                                                             | happy     |
| S3  | a guest                                                                                            | 401                                                                                                                                                                          | unauth    |
| S4  | an admin holding nothing                                                                           | 403                                                                                                                                                                          | forbidden |
| L1  | 🔴 read with `Accept-Language: fa`, then `en` (in `test/endpoint/roles/capability-labels.test.ts`) | every capability carries `label`, its name in Persian, then English, and its `labelKey`; one from a module outside the core that names none answers its key, `labelKey` null | locale    |

**Not applicable:** `notfound`, `validation` (no parameter, no query, no body), `conflict`,
`feature-gate` (it is how a disabled module's capabilities are seen to be absent), `locale` (keys and
unit ids), `list` (never paginated, by design), `round-trip` (a read), `pii`.
