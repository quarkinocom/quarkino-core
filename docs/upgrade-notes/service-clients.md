---
kind: migration
action: none
---

Four migrations (M81 T81.13). None reads or rewrites an existing row, and nothing is asked of an
instance that upgrades.

- `20261012214053_service_clients` creates `service_clients` and `service_client_keys`: the outside
  services that may call this API with a key of their own, and their keys. Both are empty after the
  upgrade.
- `20261012214100_idempotency_records_client_owner` adds `idempotency_records.client_id`, nullable
  with no default, and lets `user_id` be null: a stored answer is a person's or a service client's.
  Its foreign key and the check that exactly one owner is set are added `NOT VALID`.
- `20261012214110_idempotency_records_client_key_index` builds the unique index on
  `(client_id, key)`, `CONCURRENTLY`, alone in its migration.
- `20261012214120_idempotency_records_owner_validated` validates the two constraints, which reads
  the table without blocking a write to it.

**What they are for.** A partner's back end or an integration calls as itself: with a key an
operator issued, reaching only the `/service` routes whose scope it was given, counted against its
own rate and audited under its own name. [`docs/service-clients.md`](../service-clients.md) is the
page.

**Nothing is reachable by it after the upgrade.** There is no client and no key until an operator
makes one, and there is no `/service` route at all on an instance none of whose modules declares
one: the kernel and the first-party modules declare none. The kernel declares one scope,
`kernel:public_read`, which reaches no route: it counts a storefront server's anonymous reads
against its client (P0-6, [`service-clients.md`](../service-clients.md)).

**Who can make one.** `/admin/service-clients` is behind a new capability,
`service_clients:manage`. The `developer` and `super_admin` roles hold it from the first request
after the upgrade (`docs/api-versioning.md`); no other system role does, and a custom role holds it
only once an operator grants it (`PUT /admin/roles/{id}/capabilities`). Every write there also asks
for a fresh step-up.

**What is new for a client of the API.** Six operations, `experimental`, under
`/admin/service-clients`. A security scheme, `serviceKey`. `admin.capabilities[]` may now carry
`service_clients:manage`. `service` is now a reserved word for a short link's key. What happens to a short
link already keyed `service` once a module adds a `/service` route was not tried.

**For a module's author.** A fourth route scope, `service`, and a slot, `clientScopes`
(`docs/building-a-project.md`, step 4). A route that opts in to `Idempotency-Key` may now be a
`service` route.

**Rollback.** The previous release does not read the two new tables or `client_id`. It reads an
idempotency record by a person's id and key, so a record a service client owns is never met by it,
and its retention sweep deletes such a row by age like any other. A `service` route is a module's:
rolling the core back under a module that declares one is refused at boot by that release, which
does not know the scope.
