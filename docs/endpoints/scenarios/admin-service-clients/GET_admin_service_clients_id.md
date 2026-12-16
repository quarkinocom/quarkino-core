---
id: GET /admin/service-clients/{id}
auth: admin
feature: "—"
permission: service_clients.view
test: test/endpoint/admin/service-clients.test.ts
dependsOn:
  - POST /admin/service-clients/
settings: []
i18n: n/a
notes: "The client and every key it has had, newest first, each by its PREFIX and its state. No secret, no hash: the instance cannot show a key twice."
---

# GET /admin/service-clients/{id} — scenarios

- **Auth:** admin, `service_clients.view` (the capability `service_clients:manage`), and **no**
  step-up
- **Depends on:** `POST /admin/service-clients/`
- **Test:** `test/endpoint/admin/service-clients.test.ts`

One client as the desk sees it (M81 T81.13): what it may do, and the history of its keys.

## A key is named by its prefix, and the prefix proves nothing

Each key is `id`, `prefix`, `label`, `state`, three dates and `createdAt`. The prefix is the ten
characters between `qsk_` and the secret: it is what a log line and an audit entry name the key by,
so an operator can match a line to a row. It is not the key. The secret was in one response, the one
that issued it, and the row holds its hash, which no schema here has a property for.

## `state` is computed at the moment of the read

`REVOKED` when the row has a revocation date, else `EXPIRED` when its expiry has passed, else `LIVE`.
It is not stored, so a key expires in the list without anything having run. `LIVE` says the key is
accepted **while its client is `ACTIVE`**: the state of a key does not read the client's status, and
a disabled client still lists live keys (they come back when it is enabled).

Revoked and expired keys stay in the list for good. A prefix is never issued twice, and the history
is how an operator answers "did this client ever hold the key in this log line".

## `lastUsedAt` is coarse on purpose

Written at most once a minute per key. It answers "is this key in use", which is what an operator
asks before revoking one, and not "when exactly".

## The lenses

- **Operator.** The read asks for no step-up while every write does: it shows configuration and
  prefixes, and no credential. Whether the reads should ask too is one of the owner's open questions.
- **UI.** `availableScopes` is on the list and not here, so a form that edits a client's scopes takes
  its choices from the list. Recorded; not changed.
- **Super-admin.** Not organisation-scoped.
- **Customer, UX.** Dismissed: no customer reaches it (S6), and it is one call.

| #   | Given / When                                                       | Then                                                                               | Class      |
| --- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------- | ---------- |
| S1  | a client and a key just issued, no step-up                         | 200; the body contains the key's prefix                                            | happy      |
| S2  | a **different** client: one expired key and two issued since       | 200; the three states are `EXPIRED`, `LIVE`, `LIVE`                                | happy      |
| S3  | 🔒 S1's body                                                       | nothing in it contains the secret or its hash, and no property is named for either | pii        |
| S4  | an id nobody has                                                   | 404 `service_client.not_found`                                                     | notfound   |
| S5  | an id of 65 characters                                             | 400 `REQUEST_VALIDATION` naming `id`                                               | validation |
| S6  | no cookie, then a token that is not one                            | 401 both                                                                           | unauth     |
| S7  | a customer's session; an operator without `service_clients:manage` | 403                                                                                | forbidden  |
| S8  | the capability and a stale step-up                                 | 200: a read asks for none                                                          | happy      |

**Not applicable.** `round-trip`, `conflict`: a read. `ownership`: clients are the instance's.
`feature-gate`: the kernel's. `locale`: no translatable content. `list`: one record; its keys are
bounded by how often an operator rotates one, not by traffic. `ratelimit`: the admin surface's
general limit.

**Not covered.** The order of the keys (newest first) is the query's `orderBy` and no test asserts
it: S2 sorts the states before comparing them.
