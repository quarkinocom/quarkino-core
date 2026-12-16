---
id: GET /admin/field-metadata/profile
auth: admin
feature: "—"
permission: profile_fields.view
test: test/endpoint/admin/field-metadata-endpoints.test.ts
dependsOn:
  - "POST /admin/profile-fields/"
settings: []
i18n: per-locale
notes: "🔴 The one off-diagonal cell — TWO capabilities open it, deliberately. It was also the surface where presentation reached the wire through an ordinary API call; repaired in W7.20 (#1015)."
---

# GET /admin/field-metadata/profile — scenarios

- **Auth:** admin, `profile_fields.view` · **Test:** `test/endpoint/admin/field-metadata-endpoints.test.ts`

## Scenarios

| #   | class     | actor                                | expectation                                                                                             |
| --- | --------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| S1  | happy     | `settings:manage`                    | 200; no key, because there is one profile                                                               |
| S2  | forbidden | `content:manage`                     | 403                                                                                                     |
| S3  | 🔴 happy  | `users:manage` and `settings:manage` | 200 from **both** — the AC's "other four" is not literal                                                |
| S4  | unauth    | guest                                | 401                                                                                                     |
| S5  | 🔴 pii    | `content:manage`, `settings:manage`  | the document never names a permission, on any surface                                                   |
| S6  | 🔴 happy  | `settings:manage`                    | a presentation key already in a stored config stays off the wire, and the real setting survives (#1015) |

S5 is asserted once, here, across the content, setting and profile documents.

## 🔴 S3 — an acceptance criterion that is literally false, and correctly so

The bundle's AC 3 says an admin holding one surface's rights is refused **the other four**. On this
route that is not true, and asserting it as written would redden on a deliberate design decision:

- `users:manage` reaches `profile_fields` through `readOnlyResources` — an operator editing a customer
  must know which questions the instance asks, or the editor cannot render.
- `settings:manage` reaches it as a full resource — deciding _what_ the instance asks is configuration.

Both are written down with their reasons in `legacy-aliases.ts`, and #640 asserted the write half of
the same split. So the honest assertion is the one the code makes: **refused every surface its
capability does not name**, which is what the 5x5 matrix asserts, with this as its single off-diagonal
cell.

## 🔴 S6 — #1015, repaired in W7.20

`toFieldMetadata` spread a definition's stored `config` verbatim, and the response schema permits
anything inside `config` — the one place in that schema where `additionalProperties` is not `false`.
So:

```
POST /admin/profile-fields  { ..., "config": { "width": "half", "icon": "star" } }  -> 201
GET  /admin/field-metadata/profile                                                  -> 200, carrying both
```

No seed, no migration, no direct database write: an ordinary authorised call put presentation into
the metadata contract, which AC 2 forbids at any depth **including inside a definition's stored
config**.

Both halves were repaired, and they answer different people. `toFieldMetadata` now strips every
presentation key recursively, which covers all five surfaces and every row already in an instance's
database; `POST /admin/profile-fields` refuses one outright with `details.fields`, which is what an
author needs. S6 is now written the only way it still can be — the row is written **directly**,
because the front door will not produce it any more.

The guard that should have caught this — `FORBIDDEN_PRESENTATION_KEYS`, scanned recursively in
`test/unit/field-metadata.test.ts` — was vacuous: it built its documents with a clean config and
asserted nothing forbidden was found, so it could not tell stripping from pass-through, and it was
pass-through. **A guard for a stripping rule has to introduce the thing being stripped** — and needs
a second assertion saying what SURVIVES, or emptying `config` altogether passes it. Rewritten and run
against the unrepaired tree first, it reported 418 findings.

## 🔴 S5 — and the vacuous assertion I nearly shipped in it

The controller promises the document never names the permission that would grant a withheld field:
a field the reader may not see is **absent**, identically to one that does not exist, because naming
the capability would turn the metadata into a map of the permission model.

Two things had to be fixed before S5 meant anything:

1. The pattern. A capability reads `content:manage` and a permission reads `content_types.view`. The
   first draft matched only the colon form — and it is the **permission** the controller promises
   never to name. Both vocabularies are matched now.
2. The fixture. The content field originally carried no `writePermission`, so the branch that reads
   one never executed. A sabotage that leaked `field.writePermission` into the document came back
   **green** — not because the assertion was wrong but because the fixture never let the code run.
   `contentType()` now sets a write permission by default, and the same sabotage reddens.
