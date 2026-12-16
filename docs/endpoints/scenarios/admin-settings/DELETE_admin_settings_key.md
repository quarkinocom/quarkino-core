---
id: DELETE /admin/settings/{key}
auth: admin
feature: "—"
test: test/endpoint/admin/admin-settings.test.ts
dependsOn:
  - POST /admin/settings/
settings: []
i18n: n/a
notes: "Deleting a configured key returns its reader to the shipped default; deleting an auto-provisioned secret rotates it silently."
perf:
  notBenchable: "the row is gone after the first request, so every other one takes the 404 path — the harness's 99%-2xx floor refuses the record"
---

# DELETE /admin/settings/{key} — scenarios

- **Tier:** 4 · **Auth:** admin (`settings.destroy` ← `settings:manage`)
- **Test:** `test/endpoint/admin/admin-settings.test.ts`

## 🔴 A deleted row is the shipped default, not `undefined` (issue AC 3)

The criterion's worry is that deleting a seeded setting leaves the feature behind it with no answer.
It does not. Every reader in `src/services/settings/` clamps a missing value to a constant it owns —
`getGatedDownloadPolicy` falls back to `DEFAULT_GATED_DOWNLOAD_TTL_HOURS`, the password policy to
`DEFAULT_PASSWORD_MIN_LENGTH`, and so on — so the failure mode of a deleted row is the behaviour the
instance shipped with.

S2 asserts it **through the reader**, not through the row, and the distinction is the point: "the row
is gone" is exactly what would still be true if the reader had broken. The scenario configures a
three-hour token lifetime, deletes the key, and reads twenty-four hours back out.

Sabotage-verified by removing the `deleteSetting` call: S2 goes red along with the three ordinary
delete scenarios, which is how the assertion is known to be measuring the delete rather than the
default.

## 🔴 Deleting an auto-provisioned secret is a rotation

`ensureDbSecret` generates when the row is absent, so deleting `revalidate_webhook_secret` does not
break the instance — it silently mints a new one on the next call. That is the gentler half of #811's
pair. What it cannot heal is everyone holding the **old** secret: a storefront configured with the
previous token starts being refused, and nothing in the system says why.

Compare `PATCH`, one document over, where the row is present but corrupt and there is no way back at
all. Same two rows, two adjacent buttons, opposite outcomes.

| #   | Given / When                                         | Then                                                                   | Class              |
| --- | ---------------------------------------------------- | ---------------------------------------------------------------------- | ------------------ |
| S1  | a registered key                                     | 204; the row is gone and the read answers 404                          | happy + round-trip |
| S2  | 🔴 `gated_download_ttl_hours` set to 3, then deleted | its reader answers **24 hours** — the shipped default, not `undefined` | round-trip         |
| S3  | an unknown key, then the same key deleted twice      | 404 both times — never a second 204                                    | notfound           |
| S4  | 🔴 an auto-provisioned secret                        | 204; the next `ensureDbSecret` generates a **different** secret        | round-trip         |
| S5  | the audit row left behind                            | exactly one `setting.delete` on that key                               | round-trip         |
| S6  | an admin without `settings:manage`, then no session  | 403 then 401, and the row survives both                                | unauth + forbidden |

**Not applicable:** `validation` (the key is the only input and it is a path parameter), `conflict`,
`ownership`, `list`, `locale`, `feature-gate`, `ratelimit`, `pii`.

Deleting from a developer-gated group is refused, and is
`test/integration/developer-settings-gate.test.ts` S4's subject rather than repeated here.
