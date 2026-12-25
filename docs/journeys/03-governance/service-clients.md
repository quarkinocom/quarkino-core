# Service clients

A service client is a caller that is not a person: a partner's back end, a reporting job. It has a key of its own, reaches only
the scopes it was given, may be pinned to addresses and to a rate, and what it writes carries its name. The kernel and
the first-party modules have no `/service` routes; a project's module adds them, so on many instances this screen is
correct and empty. The whole contract is in [service clients](../../service-clients.md). Experimental.

## Who, and what must be true first

- **Everything here, reading included, is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only` and has no menu item: a client and the addresses it calls from are nobody's who runs one shop.
- **Operator** with `service_clients:manage`: `developer` and `super_admin` by default. Reads ask the permission; **every write asks
  for a fresh second factor**, whatever the instance's policy says.
- **The partner's engineer**, who receives a key once, by whatever safe channel the two have.
- **Scopes** are declared by composed modules as `<unit>:<verb>`. None composed means `availableScopes: []`.
- A client belongs to the **instance**, not to an organisation: a route says for itself whose data it reads.

## The map

```mermaid
stateDiagram-v2
  state "Client ACTIVE" as A
  state "Client DISABLED" as D
  state "Key LIVE" as L
  state "Key EXPIRED" as E
  state "Key REVOKED" as R
  [*] --> A: POST service-clients, no key yet
  A --> D: PATCH status
  D --> A: PATCH status, keys come back
  A --> L: POST keys, shown once
  L --> E: expiresAt passes
  L --> R: DELETE keys
  E --> R: DELETE keys
  note right of L: at most two live at once
  note right of D: 403 client.disabled
```

## Journeys

### J1. Admit a partner's program

**Where they are.** _System → Service clients_. They know what the partner needs to call.

1. → `GET /admin/service-clients/` (paged; `sort` on `key`, `name`, `createdAt`) → `serviceClients` (with `liveKeys`) and
   `availableScopes` with their names and descriptions in the operator's language (and their keys, `labelKey` and
   `descriptionKey`, #221): the form's checkboxes.
2. _New client_: slug, name, what it is for, scopes, address ranges, requests a minute → step-up dialog →
   `POST /admin/service-clients/` → 201 with `keys: []`.
3. They review what they made. Then _Issue key_, a label, perhaps an end date → `POST /admin/service-clients/{id}/keys` → 201 with
   the whole key, `Cache-Control: no-store`. The dialog shows it once, with _Copy_, and will not close by a stray click.
4. They hand it over. The first use appears as `lastUsedAt`.

**Result.** The partner calls `/service/…` with `Authorization: Bearer qsk_…`.

**If, and else.**

| What is different                               | Answer                               | What they see                                     | What next                                                           |
| ----------------------------------------------- | ------------------------------------ | ------------------------------------------------- | ------------------------------------------------------------------- |
| No module declares a scope                      | 200, `availableScopes: []`           | "This instance has nothing a service may call"    | A module must add a route. A client may be made and reaches nothing |
| A scope that is not in the list                 | 422 `service_client.scope_unknown`   | The scope named                                   | Reload the list                                                     |
| `10.0.0.1/99`                                   | 422 `service_client.address_invalid` | The range named                                   | Write a CIDR range                                                  |
| The slug is taken, also by a disabled client    | 409 `service_client.key_taken`       | The slug marked                                   | Another. A slug is never freed                                      |
| No recent second factor                         | 403 step-up required                 | The factor dialog, after the form was found valid | Confirm; the same press goes through                                |
| An operator with no second factor set up        | 403 step-up required                 | They must enrol first (01-access)                 | Enrol, return                                                       |
| An end date in the past                         | 422 `service_client.expiry_in_past`  | The date marked                                   | —                                                                   |
| Two live keys already                           | 409 `service_client.key_limit`       | "Two at most"                                     | Revoke one                                                          |
| The dialog was closed before copying            | —                                    | The key is lost; only its prefix remains          | Revoke it, issue another                                            |
| The answer to _Issue_ was lost on the way       | —                                    | A `LIVE` key in the list that nobody has          | Revoke it by its prefix. A blind retry uses up the second place     |
| Two operators issue at once with one place left | One 201, one 409                     | —                                                 | The limit is counted under a lock on the client                     |

**What else changes.** Audits `ServiceClientCreated` and `ServiceClientKeyIssued` (the prefix, never the secret). The secret's SHA-256 is
stored and nothing else.

**Order and time.** Client first, key second, on purpose: a client can be reviewed by a second person before anything can
authenticate.

**Can it be taken back.** Disable, or revoke. Never deleted.

### J2. Change what it may do

**Where they are.** The client's page → `GET /admin/service-clients/{id}` → the client and **every** key it has had.

1. Edit name, description, scopes, ranges, rate → step-up → `PATCH /admin/service-clients/{id}` → 200 and the list of changed fields.

**Result.** In force from the partner's next request: there is no cache of the client between.

**If, and else.**

| What is different                                                               | Answer                                                                       | What they see                       | What next        |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------- | ---------------- |
| Gone                                                                            | 404 `service_client.not_found`                                               | Cannot happen by the API            | —                |
| It holds a scope whose module was switched off, and the whole list is sent back | 200                                                                          | The scope stays on the client's row | —                |
| A scope **added** that no module declares                                       | 422 `service_client.scope_unknown`                                           | The scope named                     | Reload the list  |
| Two operators                                                                   | 200, 200                                                                     | Last writer wins per field          | Reload           |
| Narrowed while the partner is calling                                           | The partner gets 403 `client.scope_required` or `client.address_not_allowed` | Their alarms                        | Tell them before |

**What else changes.** Audit `ServiceClientUpdated`. **Order and time.** Immediate.
**Can it be taken back.** By another edit.

### J3. Rotate a key

**Where they are.** The client's page, a key a year old, or one with an end date next week.

1. Issue the second (J1's operation). Two are live.
2. The partner deploys it. The operator watches the first one's `lastUsedAt`, which moves at most once a minute, stand still.
3. → step-up → `DELETE /admin/service-clients/{id}/keys/{keyId}` → 200, `REVOKED`.

**Result.** One live key, no minute without one.

**If, and else.**

| What is different                | Answer                                    | What they see             | What next                                |
| -------------------------------- | ----------------------------------------- | ------------------------- | ---------------------------------------- |
| Key of another client            | 404 `service_client.key_not_found`        | —                         | —                                        |
| Revoked already, or second click | 200, unchanged                            | The first moment          | No second audit row                      |
| Revoked the wrong one            | The partner gets 401 `client.key_invalid` | Their calls stop          | Issue again; a revoked key never returns |
| A key expires unnoticed          | 401 to the partner                        | Nothing: nobody is warned | See below                                |

**What else changes.** Audit `ServiceClientKeyRevoked` once. **Order and time.** Refused from the next request.
**Can it be taken back.** No.

### J4. Cut it off

**Where they are.** A key was found in a public repository, or the partner's contract ended.

1. `PATCH /admin/service-clients/{id}` `{ status: "DISABLED" }` (J2's operation) stops all its keys at once.
2. For a leaked key: revoke that one and issue another, as J3 without the waiting.
3. They read the [audit log](audit-log.md) for the client's id as actor: what it wrote.

**Result.** 403 `client.disabled` to a caller that proves the key.

**If, and else.** A disabled client's keys come back with `ACTIVE`. Requests already past the gate finish. Two operators at once: the
last status wins.

**What else changes.** Audit. Nobody outside is told. **Order and time.** Next request. **Can it be taken back.** Yes.

### J5. From the partner's side

The operator's screen has to explain these in a telephone call, so they are told here. 401 `client.key_invalid` covers no key, malformed,
unknown, revoked and expired: one answer, in the same time, so that nobody can probe. 403 `client.disabled` and
`client.address_not_allowed` are said only to a caller that proved the secret. 403 `client.scope_required` names the scope. Over the
rate: 429 with `Retry-After`; the default is 300 a minute for a client, not for an address. The exact reason of a refusal is in the
server's log and in no answer.

## Seen as a product

1. **Fixed (F-309):** `updateServiceClient` checks only the scopes being added against the declared ones (`assertScopesAddable`, `src/services/clients/service-clients.ts`):
   a scope already on the client stays and is no reason to refuse, as [service clients](../../service-clients.md) says.
2. No warning before a key expires (checked: no notification). It fails at the partner, at night.
3. The refusal reason lives in the log only. The operator on the telephone cannot see "wrong secret" or "address" from the panel (checked).
4. Audit rows of a client's writes have the client's id as actor, and the audit list has no name for it `_unverified_`.
5. A client is instance-wide; nothing on the screen says whose data a scope reads (checked).
6. Address rules judge the address the server sees; behind a proxy that depends on deployment. Say so beside the field
   (`_unverified_` per deployment).

## Operations told here

| Operation                                         | Journey | Scenario document                                                                                         |
| ------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------- |
| `GET /admin/service-clients/`                     | J1      | [scenario](../../endpoints/scenarios/admin-service-clients/GET_admin_service_clients.md)                  |
| `POST /admin/service-clients/`                    | J1      | [scenario](../../endpoints/scenarios/admin-service-clients/POST_admin_service_clients.md)                 |
| `POST /admin/service-clients/{id}/keys`           | J1      | [scenario](../../endpoints/scenarios/admin-service-clients/POST_admin_service_clients_id_keys.md)         |
| `GET /admin/service-clients/{id}`                 | J2      | [scenario](../../endpoints/scenarios/admin-service-clients/GET_admin_service_clients_id.md)               |
| `PATCH /admin/service-clients/{id}`               | J2, J4  | [scenario](../../endpoints/scenarios/admin-service-clients/PATCH_admin_service_clients_id.md)             |
| `DELETE /admin/service-clients/{id}/keys/{keyId}` | J3      | [scenario](../../endpoints/scenarios/admin-service-clients/DELETE_admin_service_clients_id_keys_keyId.md) |
