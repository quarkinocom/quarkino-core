# Export destinations

A destination is a bucket outside the instance, with the credential to write to it. A [scheduled export](export-schedules.md) needs one, because nobody is at the screen to collect the file at two in the morning. Only S3-compatible storage is supported.

## Who, and what must be true first

- An operator with the `export_destinations.*` permissions (list, view, create, edit, destroy), which the old capability `settings:manage` carries. Menu: `/data/export-destinations` [src/services/admin-nav/nav-items.ts].
- A bucket that answers on **https** at a public address, and a key pair allowed to write there.
- No feature switch: destinations can be prepared before `scheduled_exports` is on.

## The map

```mermaid
flowchart TD
  N["Name, address, bucket, key pair"] --> V{"Address is https, resolvable, public?"}
  V -->|"no"| R["400, nothing saved"]
  V -->|"yes"| S["Saved: secrets sealed, fingerprint shown"]
  S --> U["Schedules deliver here"]
  S --> K["Change the key pair, both halves"]
  S --> D{"Any schedule uses it?"}
  D -->|"yes"| B["400 in use"]
  D -->|"no"| X["Deleted"]
```

## Journeys

### J1. Set up where the files go

**Where they are.** "Export destinations", a form.

1. `GET /admin/export-destinations/` → those of the organization (all organizations with the cross-organization grant).
2. `POST /admin/export-destinations/` with `label`, `endpoint`, `bucket`, `accessKeyId`, `secretAccessKey`, and perhaps `region` (default `auto`) and `pathPrefix` → `201`. The answer carries `credentialsFingerprint` (a digest of the key id) and never a secret.
3. `GET /admin/export-destinations/{id}` → the same view.

**Result.** It can be chosen in a schedule. Nothing has been sent to the bucket yet: there is no "test" button, so a wrong key is found at the first firing.

**If, and else.**

| What is different                        | Answer                                           | What the person sees                                                    | What they can do next               |
| ---------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------- | ----------------------------------- |
| None yet                                 | `200`, empty                                     | Empty list                                                              | The form                            |
| No permission                            | `403`                                            |                                                                         |                                     |
| Not an address                           | `400 transfer.destination.endpoint_invalid`      | Their text is quoted                                                    | Correct it                          |
| `http://`                                | `400 transfer.destination.endpoint_not_tls`      | Cannot be switched off                                                  | Use https                           |
| A private or local address               | `400 transfer.destination.endpoint_private`      | Includes a bucket on the instance's own network: **dead end** by design | A public address                    |
| The name does not resolve now            | `400 transfer.destination.endpoint_unresolvable` | A DNS hiccup looks the same                                             | Try again                           |
| A label already used in the organization | `409 transfer.destination.duplicate_label`       |                                                                         | Another label                       |
| A field left empty                       | `400 REQUEST_VALIDATION`                         | Field errors                                                            | Fill it                             |
| Wrong key, wrong bucket                  | `201`                                            | Looks fine                                                              | Learned at the first run (`FAILED`) |
| Second click                             | `409` on the second                              | The first was saved                                                     | Reload                              |
| Network lost after the click             | Perhaps saved                                    | The secret was typed in vain if not                                     | Reload the list before retyping     |
| Session expired                          | `401`                                            | The form with its secrets is gone                                       | Sign in, start again                |
| Another organization's id                | `404 transfer.destination.not_found`             |                                                                         |                                     |

**What else changes.** An audit entry. **Order and time.** The address is resolved and checked when it is saved. Whether the delivery connects to the address that was checked is not guaranteed: see Seen as a product, 2. **Can it be taken back.** Delete it (J3).

### J2. Change the address, or the key

**Where they are.** The storage provider rotated the key.

1. `PATCH /admin/export-destinations/{id}` with `accessKeyId` **and** `secretAccessKey` → `200`; the fingerprint changes, which is how they see the new key took.

| What is different            | Answer                                     | What happens                                                                           |
| ---------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------- |
| One half of the pair         | `400 transfer.destination.credential_half` | Nothing is saved                                                                       |
| A new endpoint               | checked as in J1                           |                                                                                        |
| Empty body                   | `400 REQUEST_VALIDATION`                   |                                                                                        |
| The label of another         | `409 transfer.destination.duplicate_label` |                                                                                        |
| A run is being delivered now | that run keeps what it read                | The next one uses the new values                                                       |
| Schedules point here         | nothing is asked                           | Every schedule now delivers to the new place, though each was approved for the old one |
| Two people edit              | last one wins                              | The audit shows both                                                                   |

**What else changes.** Audit with before and after for the visible fields. **Can it be taken back.** Type the old values again; an old secret cannot be read back.

### J3. Remove one

1. `DELETE /admin/export-destinations/{id}` → `204`.

| What is different                                                                | Answer                                                                                                                                                            | What they can do next                                                                                                                          |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Any schedule uses it, even a disabled one                                        | `400 transfer.destination.in_use`; `details`: `total`, the `schedules` they may open (`id`, `name`, `exporterKey`, `installed`), and how many are `hidden` (#349) | Delete the schedules. They cannot be pointed elsewhere: a schedule is not editable. A hidden one is deleted by somebody who may run its export |
| Those schedules belong to a module that is off, or to exporters they may not run | same `400`                                                                                                                                                        | They cannot see or delete them: **dead end** (see [export schedules](export-schedules.md))                                                     |
| Already gone                                                                     | `404 transfer.destination.not_found`                                                                                                                              |                                                                                                                                                |

**What else changes.** Audit. Files already in the bucket stay there. **Can it be taken back.** No; make it again with the secret.

## Seen as a product

1. No connection test; a wrong key shows itself after the first night. Checked: no such operation in the manifest.
2. The address is checked by name when saved; a name that later resolves to a private address is not checked again at delivery. Checked by reading [src/services/export/destination.service.ts, destinations/].
3. The refusal for "in use" tells people to "point them somewhere else", which no operation can do: `PATCH /admin/export-schedules/{id}` takes only `isEnabled` (src/models/export/export.schemas.ts:568). Checked.
4. Editing a destination silently redirects every standing disclosure that uses it, although a schedule's own content was made uneditable for exactly that reason. An open question.

## Operations told here

| Operation                                | Journey | Scenario                                                                                               |
| ---------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------ |
| `GET /admin/export-destinations/`        | J1      | [scenario](../../endpoints/scenarios/admin-export-destinations/GET_admin_export-destinations.md)       |
| `POST /admin/export-destinations/`       | J1      | [scenario](../../endpoints/scenarios/admin-export-destinations/POST_admin_export-destinations.md)      |
| `GET /admin/export-destinations/{id}`    | J1      | [scenario](../../endpoints/scenarios/admin-export-destinations/GET_admin_export-destinations_id.md)    |
| `PATCH /admin/export-destinations/{id}`  | J2      | [scenario](../../endpoints/scenarios/admin-export-destinations/PATCH_admin_export-destinations_id.md)  |
| `DELETE /admin/export-destinations/{id}` | J3      | [scenario](../../endpoints/scenarios/admin-export-destinations/DELETE_admin_export-destinations_id.md) |
