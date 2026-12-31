# Upload policies

An upload policy is a named rule for files: which kinds, how large, how many, public or private, and which
sizes a picture is cut into. The media library has one, a form has one, a field of a content type may name
its own. The operator changes the rule here, tries a file against it, and rebuilds old pictures after it
changed.

## Who, and what must be true first

- **Making, changing, removing or rebuilding a policy is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open, without `assetCount` (how many files it took, everywhere).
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
  reg --> job["Worker: pictures whose sizes differ, by name, size, encoding or quality"]
  job --> mail["Message to the operators at the end"]
  use --> del{"Delete?"}
  del -->|"a system one"| no1["409"]
  del -->|"a field names it"| no2["409, says which"]
  del -->|"otherwise"| gone["Gone, with its grants; its files keep standing without a policy"]
```

## Journeys

### J1. Read the rules

**Where they are.** System, Upload policies.

1. The list → `GET /admin/upload-policies/` → all of them, with a title in the reader's language for the
   system ones, and how many files stand under each (`assetCount`, 0 for none).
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

| What is different                                      | The answer                                                                                                                                                                                   | What they can do                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Key with capitals, or not starting by a letter         | `upload_policy.key_invalid` (or 400 from the schema)                                                                                                                                         | `a-z`, digits, `_`                                                                                                                                                                                                                                                                           |
| Key taken                                              | 409 `upload_policy.key_taken`                                                                                                                                                                | Another; also the answer to a second click                                                                                                                                                                                                                                                   |
| No name, no size                                       | `upload_policy.name_required`, `upload_policy.max_bytes_required`                                                                                                                            |                                                                                                                                                                                                                                                                                              |
| Size not whole, below the least, range upside down     | `upload_policy.size_not_integer`, `_max_bytes_too_small`, `_bytes_range_inverted`                                                                                                            |                                                                                                                                                                                                                                                                                              |
| Least number of files above the most                   | `upload_policy.files_range_inverted`, `upload_policy.max_files_too_small`                                                                                                                    |                                                                                                                                                                                                                                                                                              |
| A type or ending that is none                          | `upload_policy.mime_invalid`, `upload_policy.extension_invalid`                                                                                                                              |                                                                                                                                                                                                                                                                                              |
| An unknown kind, or a bad limit for one                | `upload_policy.kind_unknown`, `upload_policy.kind_max_bytes_invalid`                                                                                                                         |                                                                                                                                                                                                                                                                                              |
| Sizes: more than 12, a bad name, above 8000            | `upload_policy.too_many_renditions`, `_rendition_name_invalid`, `_rendition_invalid`, `_rendition_too_large`, `_rendition_set_invalid`                                                       | Up to 12                                                                                                                                                                                                                                                                                     |
| Private, and the place its files would go to is public | `upload_policy.private_on_public_target`, with the location. With no place named that is the private location; the check reads the place a file would really go to, the default one included | Another place, a private location, or public                                                                                                                                                                                                                                                 |
| A place that does not exist                            | `upload_policy.storage_target_invalid`, `upload_policy.storage_target_unknown`, with the name                                                                                                | Any configured location, `local` and `s3` included. The places are the storage locations: `GET /admin/storage/status` lists them ([storage locations](storage-locations.md#j1-see-where-the-files-are-and-whether-each-store-answers)), and an operator with the storage permission adds one |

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

| What is different                              | The answer                                                                                           | What the person sees                       | What they can do            |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------ | --------------------------- |
| Any of J2                                      | 422                                                                                                  | The field                                  |                             |
| A new key                                      | 400, unknown field                                                                                   |                                            | A new policy                |
| Nothing changed                                | 400, field `_`                                                                                       |                                            |                             |
| `default` is made private, or without pictures | 200, unless the place its files would go to is public (422 `upload_policy.private_on_public_target`) | The whole library and every editor feel it | Ask twice in the screen     |
| Files already there are larger                 | 200                                                                                                  | They stay                                  |                             |
| A grant is open                                | 200                                                                                                  | The confirm is judged by the **new** rule  | The uploader may be refused |
| Sizes added, or a size's `quality` changed     | 200                                                                                                  | Old pictures do not have them              | J5                          |

**Result.** The next upload is judged by it, and a storefront finds a new size in every public picture's
`variants` with no change of its own. As shipped a public picture has seven: `webp` at full width, and `thumb` 200, `small`
400, `card` 600, `medium` 800, `large` 1200 and `full` 1600; a private one has `webp`, `thumb`, `card` and `full`. **What else changes.** Audit with the limits before and after;
other fields are not in it. **Order and time.** Last writer wins. **Can it be taken back.** By hand, from
the audit row.

### J5. Rebuild the sizes of old pictures

1. "Rebuild" → `POST /admin/upload-policies/{id}/regenerate` → 202 `{policyId, assetCount}`. The audit log keeps who asked
   (`upload_policy.regenerate`, with the policy's key and `assetCount`).
2. The worker goes through the pictures of the policy, up to four at once (no more than the processors it has), one job at a time: leaves those whose
   sizes are already right (the names, the encoding, the quality, and the width and height that were cut), makes the
   rest in the location each picture is in, and removes the objects of sizes no longer named or now stored
   under another key [src/services/media/regeneration.service.ts `variantsMatch`]. A size kept under its
   name but made in another encoding than the policy now declares is out of date: it is made again, and
   the object it replaces is deleted.
3. Meanwhile `GET /admin/upload-policies/{id}` answers `regeneration` (#349): `status` (`queued`, `running`,
   `done`, `failed`), `requestedAt`, `startedAt`, `finishedAt`, and, when done, `counts` (`processed`,
   `skipped`, `failed`). It is what the queue remembers: null before the first, a day after one that
   finished and seven after one that failed. Like `assetCount`, only for who speaks for the instance.
4. At the end a message goes to the operators, with how many were made, left and failed.
   When any was made, the storefronts are told once (`kernel.assets.rebuilt`,
   [webhooks](../../webhooks.md#the-events-a-storefront-rebuilds-on)).

**If, and else.**

| What is different                                   | The answer                    | What the person sees                                                            | What they can do           |
| --------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------- | -------------------------- |
| Gone                                                | 404 `upload_policy.not_found` |                                                                                 |                            |
| Only a width changed                                | 202                           | The pictures are cut again at the new width                                     |                            |
| A picture moved to another location during the pass | 202                           | It is cut again where it went, once; a second move counts it among the failures |                            |
| No worker                                           | 202                           | Silence                                                                         | The operator of the server |
| A picture's source is gone                          | 202                           | One among the failures                                                          |                            |
| Second click                                        | 202                           | The same pass while it waits; one more after it when it already runs (#349)     |                            |

**Result.** Old pictures have the new sizes. **What else changes.** Storage grows and shrinks; a size is
asked again by browsers and proxies on every view, so the new cut is shown
([pictures](pictures-and-video.md)). **Order and time.** An upload during the run is made right by itself.
**Can it be taken back.** Put the rule back and rebuild; a removed size is made anew from the original.

### J6. Take a rule away

1. `DELETE /admin/upload-policies/{id}` → 204.

**If, and else.**

| What is different                                       | The answer                                                         | What the person sees                                        | What they can do               |
| ------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------- | ------------------------------ |
| A system rule                                           | 409 `upload_policy.system_policy_undeletable`                      | No delete button                                            | Change it instead              |
| A field, form field or type of visitor content names it | 409 `upload_policy.in_use_by_fields` with the count and the fields | The fields                                                  | Change those first             |
| A direct upload under it is open                        | 204; the grant goes with the policy                                | The uploader's confirm answers 404 `upload_grant.not_found` | Ask again under another policy |
| Gone                                                    | 404 `upload_policy.not_found`                                      | Treat as done                                               |                                |

**Result.** Gone, and every upload grant under it with it (`ON DELETE CASCADE`); the objects those grants
staged are not swept any more (_unverified_ whether anything else removes them). Its files stay and have
no policy. A later new focus point of such a picture uses the
sizes of the library's rule. **What else changes.** Audit with the limits. **Order and time.** A field naming it at
the same instant is not seen; that field then answers `upload_policy.unknown_key` at each upload. **Can it
be taken back.** Make it again with the same key; the files do not come back under it.

## Seen as a product

1. Works well: "try" answers with the uploader's own sentence, and says what it did not judge. Checked.
2. **Fixed (F-197, #349):** the rebuild is queued, one waiting per policy, and again as often as it is asked for after it ran: its job id was fixed, and a finished job is kept for a day (`src/controllers/media/upload-policy.controller.ts` `postUploadPolicyRegeneration`).
3. **Fixed (F-427):** an upload grant holds its policy with `onDelete: Cascade`, so deleting a policy
   removes its grants and the deletion no longer ends in a database refusal
   (`prisma/schema/kernel/media.prisma`). The staging objects of those grants are left behind.
4. **Fixed (F-428):** "already right" compares the names, the encoding and the width and height of each
   cut (`src/services/media/regeneration.service.ts` `variantsMatch`).
5. **Fixed (F-413):** sizes live under `media/<checksum>/<organisation>/<policy>/<name>`, so two
   organisations or two policies with the same picture have their own cuts (`src/lib/storage/keys.ts`
   `variantKey`, `scopeOf` in `src/services/media/regeneration.service.ts`).
6. **Fixed (#341):** rebuilding a picture whose cuts were made before item 5 deleted the old shared object of each size (`media/<checksum>/<name>`), although a twin under another organisation or policy might still name it. A size another asset names is kept, and goes with the last one that names it (`variantKeysOfTwins`, src/services/media/regeneration.service.ts).
7. Missing: how far a running rebuild is, and a run started by hand for one picture.
8. **Done:** the list of places to store is `GET /admin/storage/status` and `GET /admin/storage/locations` ([storage locations](storage-locations.md)).
9. **Done (#222):** one organisation's holder of `media.config` no longer changes the rules of all.
10. To decide: `fromVideoAtSec` is accepted in a size and no code takes a frame from a video (_unverified_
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
