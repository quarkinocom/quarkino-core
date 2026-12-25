---
id: GET /admin/profile-fields/
auth: admin
feature: "—"
permission: profile_fields.list
test: test/endpoint/admin/profile-field-endpoints.test.ts
dependsOn:
  - POST /admin/profile-fields/
settings: []
i18n: per-locale
notes: "A user administrator may READ the declared questions — `users:manage` grants `profile_fields` read-only, one of the few deliberate narrowings in the alias layer."
---

# GET /admin/profile-fields/ — scenarios

For an operator acting for one organisation `answerCount` is left out, since it counts everybody's (#222), covered by
`test/endpoint/_meta/instance-writes.test.ts`.

- **Auth:** admin, `profile_fields.list` · **Test:** `test/endpoint/admin/profile-field-endpoints.test.ts`

## Scenarios

| #   | class             | actor                   | expectation                                                |
| --- | ----------------- | ----------------------- | ---------------------------------------------------------- |
| S1  | happy · list      | `settings:manage`       | 200; inactive rows only under `includeInactive`            |
| S2  | validation · list | `settings:manage`       | 400 — page size beyond the maximum is refused, not clamped |
| S3  | 🔴 happy          | `users:manage` **only** | 200 — reading is allowed (AC 5)                            |
| S4  | forbidden         | bare admin              | 403                                                        |
| S5  | unauth            | guest                   | 401                                                        |

S1 asserts both directions of `includeInactive`: the retired key absent by default and present when
asked for. The second half is what stops the first passing against a list that returned nothing.

## 🔴 The first non-degenerate actor matrix in this lane

| permission                                   | capabilities that grant it        |
| -------------------------------------------- | --------------------------------- |
| `profile_fields.list`, `.view`               | `users:manage`, `settings:manage` |
| `profile_fields.create`, `.edit`, `.destroy` | `settings:manage` **only**        |

`users:manage` names `profile_fields` under `readOnlyResources` — one of the handful of deliberate
narrowings in `legacy-aliases.ts`, with its reason written beside it. So unlike `/admin/roles`,
`/admin/organizations` and the membership surface, where every permission collapses to one capability
(#956), **AC 5 here can be witnessed by a real actor**, and the write endpoints assert it with
`users:manage` rather than with an admin holding nothing.

🔴 The actor must be `asAdminWithCapability`, never `asAdmin`. `asAdmin` resolves a capability list to
the least-privileged **system** role granting it, and that role carries whatever else it carries —
here it also holds `settings:manage`, so every AC 5 refusal came back **201** on the first run and
read exactly like a defect against the acceptance criterion. `asAdminWithCapability` mints a role
holding precisely what is named.

## Existing coverage, referenced rather than repeated

`profile-fields.test.ts` (462 lines), `profile-field-metadata.test.ts` and `capability-flags.test.ts`
between them meet AC 1 to AC 5 — the type allow-list, the unique flag as a real partial index, the
key that could not name an index, the delete refused while answered, and the read/write split. None
of it is restated here.
