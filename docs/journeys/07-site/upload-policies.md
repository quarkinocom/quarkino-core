# Upload policies

An upload policy is a named rule for files: which kinds, how large, how many, public or private, and which
sizes a picture is cut into. The media library has one, a form has one, a field of a content type may name
its own. The operator changes the rule here, tries a file against it, and rebuilds old pictures after it
changed.

## Who, and what must be true first

- **Operator** with `media.list` and `media.view` to read and try, `media.config` to change. The writing
  level of media lacks `media.config`.
- Policies belong to the **instance**: changing one changes it for all organisations.
- Six come with the system and cannot be deleted: `default`, `form_file`, `ugc_attachment`, `import_file`,
  `claim_evidence`, `payment_receipt`.
- A running worker for the rebuild.

## The map

```mermaid
flowchart TD
  new["New policy"] --> use["Named by a field, a form, a type of visitor content"]
  use --> up["Judges every upload from now on"]
  edit["Change"] --> up
  edit -.->|"old files are not judged again"| old["Files already there"]
  edit --> reg["Rebuild sizes"]
  reg --> job["Worker: pictures whose size names differ"]
  job --> mail["Message to the operators at the end"]
  use --> del{"Delete?"}
  del -->|"a system one"| no1["409"]
  del -->|"a field names it"| no2["409, says which"]
  del -->|"somebody once uploaded straight to storage under it"| no3["An unexplained error"]
  del -->|"otherwise"| gone["Gone; its files keep standing without a policy"]
```

## Journeys

### J1. Read the rules

**Where they are.** System, Upload policies.

1. The list → `GET /admin/upload-policies/` → all of them, with a title in the reader's language for the
   system ones.
2. One → `GET /admin/upload-policies/{id}` → every limit, the sizes, how many files stand under it.

**If, and else.**

| What is different | The answer                    | What the person sees  | What they can do |
| ----------------- | ----------------------------- | --------------------- | ---------------- |
| Gone              | 404 `upload_policy.not_found` | Back to the list      |                  |
| Without `config`  | 200                           | Everything, read only |                  |

**Result.** They know what is allowed. **What else changes.** Nothing. **Order and time.** None. **Can it
be taken back.** Reading only.

### J2. Make a rule for certificates

1. Key `certificate`, name, 5 MB, PDF only, private → `POST /admin/upload-policies/` `{key, name, maxBytes,
…}` → 201.
2. In the content type, the field names the key ([fields](../05-content-model/content-fields.md)).

**If, and else.** The field is marked each time; all are 422 unless said.

| What is different                                  | The answer                                                                                                                             | What they can do                                                                                                                                                                                                                         |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Key with capitals, or not starting by a letter     | `upload_policy.key_invalid` (or 400 from the schema)                                                                                   | `a-z`, digits, `_`                                                                                                                                                                                                                       |
| Key taken                                          | 409 `upload_policy.key_taken`                                                                                                          | Another; also the answer to a second click                                                                                                                                                                                               |
| No name, no size                                   | `upload_policy.name_required`, `upload_policy.max_bytes_required`                                                                      |                                                                                                                                                                                                                                          |
| Size not whole, below the least, range upside down | `upload_policy.size_not_integer`, `_max_bytes_too_small`, `_bytes_range_inverted`                                                      |                                                                                                                                                                                                                                          |
| Least number of files above the most               | `upload_policy.files_range_inverted`, `upload_policy.max_files_too_small`                                                              |                                                                                                                                                                                                                                          |
| A type or ending that is none                      | `upload_policy.mime_invalid`, `upload_policy.extension_invalid`                                                                        |                                                                                                                                                                                                                                          |
| An unknown kind, or a bad limit for one            | `upload_policy.kind_unknown`, `upload_policy.kind_max_bytes_invalid`                                                                   |                                                                                                                                                                                                                                          |
| Sizes: more than 12, a bad name, above 8000        | `upload_policy.too_many_renditions`, `_rendition_name_invalid`, `_rendition_invalid`, `_rendition_too_large`, `_rendition_set_invalid` | Up to 12                                                                                                                                                                                                                                 |
| Private, on a place that is public                 | `upload_policy.private_on_public_target`                                                                                               | Another place, or public                                                                                                                                                                                                                 |
| A place that does not exist                        | `upload_policy.storage_target_invalid`, `upload_policy.storage_target_unknown`                                                         | The places are the storage locations: `GET /admin/storage/status` lists them ([storage locations](storage-locations.md#j1-see-where-the-files-are-and-whether-each-store-answers)), and an operator with the storage permission adds one |

**Result.** A rule ready to be named. **What else changes.** Audit. **Order and time.** Unique by key.
**Can it be taken back.** Delete it while nobody uses it.

### J3. Try a file against a rule

1. Beside the policy, "Try": type, name, size, no file → `POST /admin/upload-policies/{id}/simulate`
   `{declaredMime, originalName, sizeBytes}` → 200 `{accepted, refusal, checksNotEvaluated}`; the refusal has
   the key and the sentence the uploader would read, in the operator's language.

**If, and else.**

| What is different                       | The answer                    | What the person sees                                                         |
| --------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------- |
| The rule would refuse                   | 200, `accepted: false`        | The sentence                                                                 |
| The content is not what the name says   | 200, accepted                 | "Not judged: `upload.content_mismatch`". Say that a real file may still fail |
| Pixels, a broken picture, a hostile SVG | 200, accepted                 | The same; those are not named in the answer                                  |
| Gone                                    | 404 `upload_policy.not_found` |                                                                              |

**Result.** An answer to "why can my customer not upload this?". **What else changes.** Nothing, not
audited. **Order and time.** None. **Can it be taken back.** Nothing to take back.

### J4. Change the rule

1. "Pictures up to 8 MB" → `PATCH /admin/upload-policies/{id}` with what changed → 200. The key is fixed.

**If, and else.**

| What is different                              | The answer                     | What the person sees                       | What they can do            |
| ---------------------------------------------- | ------------------------------ | ------------------------------------------ | --------------------------- |
| Any of J2                                      | 422                            | The field                                  |                             |
| A new key                                      | 400, unknown field             |                                            | A new policy                |
| Nothing changed                                | 400, field `_`                 |                                            |                             |
| `default` is made private, or without pictures | 200 unless the place is public | The whole library and every editor feel it | Ask twice in the screen     |
| Files already there are larger                 | 200                            | They stay                                  |                             |
| A grant is open                                | 200                            | The confirm is judged by the **new** rule  | The uploader may be refused |
| Sizes added                                    | 200                            | Old pictures do not have them              | J5                          |

**Result.** The next upload is judged by it. **What else changes.** Audit with the limits before and after;
other fields are not in it. **Order and time.** Last writer wins. **Can it be taken back.** By hand, from
the audit row.

### J5. Rebuild the sizes of old pictures

1. "Rebuild" → `POST /admin/upload-policies/{id}/regenerate` → 202 `{policyId, assetCount}`.
2. The worker goes through the pictures of the policy, 50 at a time, one job at a time: leaves those whose
   size **names** are already right, makes the rest, removes sizes no longer named.
3. At the end a message goes to the operators, with how many were made, left and failed.

**If, and else.**

| What is different            | The answer                      | What the person sees           | What they can do           |
| ---------------------------- | ------------------------------- | ------------------------------ | -------------------------- |
| **As the code stands today** | 500, from the queue (see below) | An error, nothing is rebuilt   | Nothing: **dead end**      |
| Gone                         | 404 `upload_policy.not_found`   |                                |                            |
| Only a width changed         | 202                             | Nothing happens to any picture | Rename the size: a trick   |
| No worker                    | 202                             | Silence                        | The operator of the server |
| A picture's source is gone   | 202                             | One among the failures         |                            |
| Second click                 | meant to be the same job        |                                |                            |

**Result.** Old pictures have the new sizes. **What else changes.** Storage grows and shrinks; browsers and
proxies that keep the old bytes for a year go on showing them
([pictures](pictures-and-video.md)). **Order and time.** An upload during the run is made right by itself.
**Can it be taken back.** Put the rule back and rebuild; a removed size is made anew from the original.

### J6. Take a rule away

1. `DELETE /admin/upload-policies/{id}` → 204.

**If, and else.**

| What is different                                       | The answer                                                         | What the person sees             | What they can do      |
| ------------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------- | --------------------- |
| A system rule                                           | 409 `upload_policy.system_policy_undeletable`                      | No delete button                 | Change it instead     |
| A field, form field or type of visitor content names it | 409 `upload_policy.in_use_by_fields` with the count and the fields | The fields                       | Change those first    |
| Anybody ever asked for a direct upload under it         | an unmapped database refusal (see below)                           | "Something went wrong", for ever | Nothing: **dead end** |
| Gone                                                    | 404 `upload_policy.not_found`                                      | Treat as done                    |                       |

**Result.** Gone; its files stay and have no policy. A later new focus point of such a picture uses the
sizes of the library's rule. **What else changes.** Audit with the limits. **Order and time.** A field naming it at
the same instant is not seen; that field then answers `upload_policy.unknown_key` at each upload. **Can it
be taken back.** Make it again with the same key; the files do not come back under it.

## Seen as a product

1. Works well: "try" answers with the uploader's own sentence, and says what it did not judge. Checked.
2. **Fixed (F-197):** the rebuild is queued as `regenerate-<policy>`, with a dash (`src/controllers/media/upload-policy.controller.ts:104`), which the queue library accepts.
3. **Found:** an upload grant holds its policy with `Restrict` (prisma/schema/kernel/media.prisma:425), no
   code deletes grants, and the deletion (src/services/media/policy-admin.service.ts:280) asks only the
   fields. The database's refusal is mapped nowhere, so it ends as 500 (_unverified_ by a run). Checked.
4. **Found:** "already right" compares the names of the sizes only
   (src/services/media/regeneration.service.ts:60); a changed width rebuilds nothing. Checked.
5. **Found:** sizes live under a key made of the file's fingerprint and the size's name
   (src/services/media/image-pipeline.ts:330). Two organisations, or two policies, with the same picture
   share those files: each rebuild overwrites the other's, and removing a size removes it for both
   (src/services/media/regeneration.service.ts:174). Checked.
6. Missing: progress of a rebuild, and a run started by hand for one picture.
7. **Done:** the list of places to store is `GET /admin/storage/status` and `GET /admin/storage/locations` ([storage locations](storage-locations.md)).
8. To decide: one organisation's holder of `media.config` changes the rules of all. Root only?
9. To decide: `fromVideoAtSec` is accepted in a size and no code takes a frame from a video (_unverified_
   beyond the pipeline).

## Operations told here

| Operation                                     | Journey | Scenario document                                                                                       |
| --------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------- |
| `GET /admin/upload-policies/`                 | J1      | [scenario](../../endpoints/scenarios/admin-upload-policies/GET_admin_upload-policies.md)                |
| `GET /admin/upload-policies/{id}`             | J1      | [scenario](../../endpoints/scenarios/admin-upload-policies/GET_admin_upload-policies_id.md)             |
| `POST /admin/upload-policies/`                | J2      | [scenario](../../endpoints/scenarios/admin-upload-policies/POST_admin_upload-policies.md)               |
| `POST /admin/upload-policies/{id}/simulate`   | J3      | [scenario](../../endpoints/scenarios/admin-upload-policies/POST_admin_upload-policies_id_simulate.md)   |
| `PATCH /admin/upload-policies/{id}`           | J4      | [scenario](../../endpoints/scenarios/admin-upload-policies/PATCH_admin_upload-policies_id.md)           |
| `POST /admin/upload-policies/{id}/regenerate` | J5      | [scenario](../../endpoints/scenarios/admin-upload-policies/POST_admin_upload-policies_id_regenerate.md) |
| `DELETE /admin/upload-policies/{id}`          | J6      | [scenario](../../endpoints/scenarios/admin-upload-policies/DELETE_admin_upload-policies_id.md)          |
