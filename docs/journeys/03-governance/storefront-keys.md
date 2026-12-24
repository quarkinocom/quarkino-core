# Storefront keys

A storefront key is how a public site says whose shop it is. It is printed in the page's script and everybody can read
it: it identifies and it proves nothing. An instance with one organisation needs none.

## Who, and what must be true first

- **Operator** with `organizations:manage`, at root or inside the organisation: reading is `organizations.view`, issuing
  and revoking `organizations.edit`. There is no permission of its own.
- **Storefront**: any program that sends `X-Storefront-Key: sf_…` on a public route. The header is read on public routes only,
  not on `/admin`, `/me`, `/auth`, `/webhooks`, `/health`, `/docs`.
- The organisation must be `ACTIVE` for its keys to resolve.

## The map

```mermaid
flowchart LR
  I["POST: issue, label"] --> A["ACTIVE key, shown any number of times"]
  A --> S["Storefront sends X-Storefront-Key"]
  S -->|"active organisation"| OK["Public answers of that organisation"]
  S -->|"unknown, revoked, or the organisation is suspended"| NO["400 storefront.unknown_key on every call"]
  A -->|"DELETE"| R["REVOKED, kept in the list"]
  R --> NO
```

## Journeys

### J1. Give a storefront its key

**Where they are.** The organisation's page, _Storefront keys_.

1. → `GET /admin/organizations/{id}/storefront-keys` (paged; `sort` on `createdAt`, `label`) → each key with its whole text,
   label, status, dates.
2. _New key_, a label ("Website, production") → `POST /admin/organizations/{id}/storefront-keys` → 201 with the key.
3. They paste it into the storefront's configuration and deploy it.

**Result.** Public reads with that header answer for that organisation, and shared caches are told so with
`Vary: X-Storefront-Key`.

**If, and else.**

| What is different         | Answer                       | What they see                           | What next                                |
| ------------------------- | ---------------------------- | --------------------------------------- | ---------------------------------------- |
| No keys yet               | 200, empty                   | "None: the shop of the root answers"    | Issue one                                |
| Not theirs                | 404 `organization.not_found` | —                                       | —                                        |
| Second click, lost answer | 201 again                    | Two keys, both good                     | Revoke one; nothing limits how many      |
| Mistyped in the site      | 400 `storefront.unknown_key` | **Every** public call of the site fails | The message names the header; correct it |
| No header                 | —                            | The instance's default shop             | —                                        |

**What else changes.** Audit `storefront_key.create` on the organisation. **Order and time.** Good at once.
**Can it be taken back.** J2.

### J2. Replace a key without an outage

**Where they are.** The same list: a site is being retired, or a key was pasted into the wrong one.

1. Issue a second (J1); deploy it; check the site.
2. → `DELETE /admin/organizations/{id}/storefront-keys/{keyId}` on the first → 200 `{ storefrontKey }`, `REVOKED`.

**Result.** The first is refused at once: the cached resolution is dropped.

**If, and else.**

| What is different                   | Answer                                          | What they see                              | What next                                                      |
| ----------------------------------- | ----------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------- |
| Of another organisation, or no such | 404 `organization.storefront_key_not_found`     | Reload                                     | —                                                              |
| Revoked already                     | 200                                             | The first moment kept                      | No second audit row                                            |
| A shopper has the old script open   | 400 `storefront.unknown_key` on their next call | A shop that stops in the middle of a visit | Reload the page: the site must treat this key as "new version" |
| Revoked the one in use              | 200                                             | The shop is down                           | Issue a new one and deploy: the old cannot be brought back     |

**What else changes.** Audit `storefront_key.revoke`, only when this call revoked it. **Order and time.** Two revokes at once record one moment.
**Can it be taken back.** No.

## Seen as a product

1. **Fixed (F-310):** `revokeStorefrontKey` says whether this call revoked the key, and the controller writes the audit row only then
   (`src/controllers/admin/storefront-key.controller.ts`): revoking a revoked key writes no second row.
2. No "last seen": nobody can tell which key is safe to revoke (checked: no such field).
3. A label cannot be corrected after issuing (checked: no `PATCH`).
4. The list has no filter by status, and revoked keys never leave it (checked).
5. One refusal for a wrong key and for a suspended shop; a suspended shop deserves its own page. Decide whether to tell the
   shopper (checked: one error).

## Operations told here

| Operation                                                  | Journey | Scenario document                                                                                                |
| ---------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------- |
| `GET /admin/organizations/{id}/storefront-keys`            | J1      | [scenario](../../endpoints/scenarios/admin-organizations/GET_admin_organizations_id_storefront-keys.md)          |
| `POST /admin/organizations/{id}/storefront-keys`           | J1      | [scenario](../../endpoints/scenarios/admin-organizations/POST_admin_organizations_id_storefront-keys.md)         |
| `DELETE /admin/organizations/{id}/storefront-keys/{keyId}` | J2      | [scenario](../../endpoints/scenarios/admin-organizations/DELETE_admin_organizations_id_storefront-keys_keyId.md) |
