---
id: GET /admin/service-clients/
auth: admin
feature: "—"
permission: service_clients.list
test: test/endpoint/admin/service-clients.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "No key is in it, by prefix or otherwise; `availableScopes` is on every page, the empty one included. No step-up: it shows configuration and no credential."
---

# GET /admin/service-clients/ — scenarios

- **Auth:** admin, `service_clients.list` (the capability `service_clients:manage`), and **no**
  step-up
- **Test:** `test/endpoint/admin/service-clients.test.ts`

The callers that are not people (M81 T81.13, D81.11): the outside services that call `/service/…`
with a key of their own. This is the desk's list of them. What a key reaches is
`test/endpoint/service/service-clients.test.ts`; this document and its five neighbours are the
operator's side.

## What the list never holds

A client's row here carries `liveKeys`, a count, and **no key**: not the secret, which the instance
does not hold, and not the prefix either, which is public but belongs to the read of one client. The
response schema is closed (`additionalProperties: false`) at every level, so there is no property a
hash could be serialised into by a later change to the query. The assertion is made over the whole
body, by value and by name: nothing in it contains the secret, the stored hash, or a property named
for either.

## `liveKeys` is about the keys, not about the client

It counts keys that are neither revoked nor expired at the moment of the request. It does **not**
read the client's status: a `DISABLED` client with one unrevoked key is listed with `liveKeys: 1`,
and none of its keys is accepted. The two facts are separate on purpose (disabling revokes nothing,
so enabling brings the keys back), and a panel that wants "is this client reachable" must read
`status` beside the count.

## `availableScopes` rides on every page

It is every scope a client can be given on this instance: the ones its composed modules declare in
the `clientScopes` slot. It is the same on every page and present on an empty list, so the form that
creates the first client has its choices without a second call. It is not paged and not filtered:
its size is the build's, not the table's.

## The lenses

- **Operator.** There is no filter by status and no search by name. With clients counted in tens that
  is a sort by `name` and a glance; recorded here so it is not re-derived, and not built until an
  instance has enough clients to ask. A date range on `createdAt` is accepted, with `dateCalendar`.
- **UI.** Who created a client is not in the response: the row keeps the operator's id and the audit
  entry `service_client.created` names them. Whether the desk should show it, as a resolved actor,
  is with the owner's open questions on the audit list's view of a client.
- **Super-admin.** A service client belongs to the instance, not to an organisation, so there is no
  second tenant to leak to. Organisation-owned clients are an open question of the owner's.
- **Customer, UX.** Dismissed: no customer reaches the route (S7), and the list is one call.

| #   | Given / When                                                                  | Then                                                                                                | Class      |
| --- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------- |
| S1  | two clients, `?pageSize=1`, no step-up                                        | 200; `total: 2`, one row, the first by slug, with `liveKeys: 1`; the body holds no prefix of a key  | happy      |
| S2  | a **different** actor and input: an operator of everything, no query          | 200                                                                                                 | happy      |
| S3  | no client at all                                                              | 200 `serviceClients: []`, `total: 0`, and `availableScopes` still names the two the module declares | list       |
| S4  | one client, `?page=2&pageSize=1`                                              | 200 with no row and `total: 1`                                                                      | list       |
| S5  | two clients; no sort, `?sort=createdAt`, `?sort=-key`                         | by slug; oldest first; slug descending                                                              | list       |
| S6  | `?createdFrom=2026-03-01`, then `?createdTo=2026-03-01`                       | the one client made after; the one made before; `total` is the filtered count                       | list       |
| S7  | an unknown parameter; `pageSize=0`; `pageSize=101`; `sort=secretHash`         | 400 `REQUEST_VALIDATION` naming the field                                                           | validation |
| S8  | no cookie, then a token that is not one                                       | 401 both                                                                                            | unauth     |
| S9  | a customer's session; an operator without `service_clients:manage`; an editor | 403                                                                                                 | forbidden  |
| S10 | the developer's role, then the super-admin's                                  | 200: the two roles that hold the capability                                                         | happy      |
| S11 | 🔒 a client with a key just issued                                            | nothing in the body contains the secret or its hash, and no property is named for either            | pii        |
| S12 | the list after a scope was refused                                            | `availableScopes` is exactly the composed module's two, in order                                    | happy      |

**Not applicable.** `notfound`: no id. `round-trip`, `conflict`: a read. `ownership`: clients are the
instance's; there is no second owner (see the super-admin lens). `feature-gate`: the kernel's, behind
no feature. `locale`: no translatable content; a scope's label is the declaring module's text.
`ratelimit`: the admin surface's general limit and nothing of its own.

## What the work found

- The list is the one read of the six that grows with rows, so it is the one that is measured
  (`docs/endpoints/perf/GET_admin_service_clients.json`): p95 31 ms, p50 19 ms, against 300 clients
  of two keys each, one live and one revoked, on the built artifact. An instance will hold tens of
  clients; 300 is there so the count of live keys has something to count.

## In the reader's language (#221)

Each of `availableScopes` carries its `label` and `description` in the reader's language where the catalogue words it, with `labelKey` and `descriptionKey`; a scope it has no words for keeps its own and null keys (`test/endpoint/admin/service-clients.test.ts`, `test/contract/client-scope-labels.test.ts`).
