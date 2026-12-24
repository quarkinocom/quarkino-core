---
id: PATCH /admin/profile-fields/{id}
auth: admin
feature: "—"
permission: profile_fields.edit
test: test/endpoint/admin/profile-field-endpoints.test.ts
dependsOn:
  - POST /admin/profile-fields/
settings: []
i18n: per-locale
notes: "🔴 `key` is not updatable and is guarded TWICE, independently — the body schema refuses the property and the service never writes it. Either alone holds."
---

# PATCH /admin/profile-fields/{id} — scenarios

- **Auth:** admin, `profile_fields.edit` · **Test:** `test/endpoint/admin/profile-field-endpoints.test.ts`

## Scenarios

| #   | class                      | actor                   | expectation                                                                                                                           |
| --- | -------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | happy · round-trip         | `settings:manage`       | 200; an absent field is left alone, not nulled                                                                                        |
| S2  | 🔴 validation · round-trip | `settings:manage`       | `key` does not move, **and the stored answer stays addressable**                                                                      |
| S3  | notfound                   | `settings:manage`       | 404 on an id that is not a definition                                                                                                 |
| S4  | 🔴 forbidden               | `users:manage` **only** | 403, **and the definition is unchanged** (AC 5)                                                                                       |
| S5  | unauth                     | guest                   | 401, **and the definition is unchanged**                                                                                              |
| S6  | validation                 | `settings:manage`       | `config` is checked as on create: `config.pattern` and `config.checksum` (`profile_field.checksum_invalid`) are refused where written |

## 🔴 S2 — AC 4's first clause, and nothing tested it

The key is the address of every answer already given: it names a JSON path inside each person's
metadata bag **and** a partial unique index. Renaming it would orphan every value silently, because an
orphan in a shared JSONB bag is invisible — nothing lists it and nothing validates it, and the only
way anybody learns it is there is a later definition claiming the same key and inheriting somebody
else's old answer.

S2 asserts the **row**, not the status, and accepts either 200 or 400: whether the schema rejects the
property or Fastify strips it, the contract that matters is that the key on disk did not move. It then
reads the person's stored answer back under the original key.

### Which layer is the real guard: both, measured

| sabotage                                          | result                                       |
| ------------------------------------------------- | -------------------------------------------- |
| the service writes `key` when given it            | **green** — the schema never lets it through |
| the body schema stops refusing unknown properties | **green** — the service never writes it      |
| **both at once**                                  | **S2 reddens**                               |

So key immutability is defence in depth rather than one guard with a comment, and S2 is non-vacuous —
it can fail, but only when both layers are gone. Recorded because a single sabotage here looks like a
test that cannot fail, and it is not.

## 🔴 The AC 5 refusal is attributable, which is rare on this lane

`users:manage` grants `profile_fields` **read-only**; `settings:manage` grants the writes. So this
403 is caused by the permission its title names, not by an actor holding nothing — the only place on
this lane's surface where that is true. Sabotage A widened `users:manage` to full write on the
resource and reddened exactly the four AC 5 scenarios and nothing else.

The actor is `asAdminWithCapability`, never `asAdmin`: `asAdmin` picks the least-privileged **system**
role granting the list, and that role also holds `settings:manage`, so this scenario returned 201 on
the first run and looked exactly like a defect.

## Existing coverage, referenced rather than repeated

`profile-fields.test.ts` (462 lines) and `capability-flags.test.ts` meet AC 1 to AC 5 between them.
None of it is restated here.

## A presentation key is refused here too (#1015)

`assertProfileFieldConfig` is the same validator the create path runs, so a `PATCH` that adds
`width` / `icon` / `cssClass` to a definition's `config` answers **422** with `details.fields` naming
each offender, exactly as `POST` does. Owned by `POST /admin/profile-fields` S6/S7 rather than
restated as scenarios here — one rule, one owner — and it holds on this path because the two paths
share the validator, not because somebody remembered to add it twice.
