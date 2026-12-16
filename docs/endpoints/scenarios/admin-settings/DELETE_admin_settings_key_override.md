---
id: DELETE /admin/settings/{key}/override
auth: admin
feature: "—"
test: test/endpoint/admin/admin-settings.test.ts
dependsOn:
  - PATCH /admin/settings/{key}
settings: []
i18n: n/a
notes: "At the instance this is a 403 that says there is nothing to clear — a 404 would send an operator looking for a key that is right there."
perf:
  notBenchable: "the override is gone after the first request, so every other one takes the 404 path; it also needs an `X-Organization` context the harness does not mint"
---

# DELETE /admin/settings/{key}/override — scenarios

- **Tier:** 4 · **Auth:** admin (`settings.edit` ← `settings:manage`), acting inside an organization
- **Test:** `test/endpoint/admin/admin-settings.test.ts`

## Its own act, not "write the instance's value back"

Those two are different, and only one of them keeps following the instance afterwards. Setting the
key to whatever the instance currently says freezes today's answer into the company's row; clearing
the override makes the company follow the instance again, including the next time the instance
changes its mind.

The round trip that proves it — override, clear, follow the instance again — is
`test/endpoint/admin/setting-overrides.test.ts`'s subject. **This document covers the refusal surface
that file does not**, because two tests of one rule disagree the day the rule changes.

## 🔴 Three ways to have nothing to clear, and they are not the same answer

- **At the instance** — 403, with a message saying this is the instance's own value. Not a 404: a 404
  would read as "no such setting" and send an operator hunting for a key that is right there in the
  list. The mistake is that they are not acting inside a company, and only the 403 can say that.
- **Inside a company, a key with no override** — 404. The setting exists; this company's answer to it
  does not.
- **Inside a company, a key that is not registered at all** — also 404, deliberately the same answer.
  Distinguishing them would let a tenant enumerate the instance's registry through the override
  endpoint.

## Clearing is its own line in the log

`setting.override_clear`, distinct from `setting.override`. S4 drives an override and then clears it,
and asserts the pair in order — an audit that logged both as an update would make the overlay
invisible to anybody reading afterwards.

| #   | Given / When                                        | Then                                                                     | Class              |
| --- | --------------------------------------------------- | ------------------------------------------------------------------------ | ------------------ |
| S1  | 🔴 at the instance, a key that exists               | **403**, and the message names the instance                              | forbidden          |
| S2  | inside a company, a registered key with no override | 404                                                                      | notfound           |
| S3  | inside a company, a key that is not in the registry | 404 — the same answer, so the registry cannot be enumerated              | notfound           |
| S4  | inside a company, a key this company has answered   | 200; the overlay row is gone and the log reads override → override_clear | happy + round-trip |
| S5  | an admin without `settings:manage`, then no session | 403 then 401                                                             | unauth + forbidden |

**Not applicable:** `validation` (the key is the only input and it is a path parameter), `conflict`,
`list`, `locale`, `feature-gate`, `ratelimit`, `pii`. `ownership` is exercised as the
instance-versus-company distinction in S1 rather than as one caller reaching another's row.
