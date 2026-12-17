---
id: POST /admin/settings/
auth: admin
feature: "—"
test: test/endpoint/admin/admin-settings.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "🔴 A field created `isPublic: true` is served to anonymous callers immediately — there is no allowlist (#810)."
perf:
  notBenchable: "the key is unique, so every request after the first is a 409 — a bench would measure the conflict path and the harness's 99%-2xx floor refuses the record"
---

# POST /admin/settings/ — scenarios

- **Tier:** 4 · **Auth:** admin (`settings.create` ← `settings:manage`)
- **Test:** `test/endpoint/admin/admin-settings.test.ts`

## Two refusals that look alike and are not

A key of the wrong shape is **400**: `key` has a pattern in `createSettingBodySchema`, so AJV answers
before the handler runs. A value that does not match its declared type is **422**: the body is
well-formed and a domain rule refused it, and the field named is the registered type's.

Both name the offending field in `details.fields`, which is what the panel renders inline. "It
rejects" is not the contract; "it says which field" is.

## A declared key keeps its group's guard (F-044)

A key the kernel declares in `setting-specs.ts` is guarded by the capability of the group it was
declared in. While `i18n_active_locales` had no row, an operator with `settings:manage` alone could
create it under `general`, and the instance's languages were behind `settings:manage` from then on.
Now the declared group's capability is asked as well as the body's (403 when either is missing), and
a group guarded by another capability than the declared one is **422** `settings.key_belongs_to_its_group`
on `group`. A group with the same guard is accepted: moving `tagline` from `general` to `frontend`
changes nothing anybody may do. A key nobody declared is the instance's own, in any group.

## The order of the checks is deliberate

`createSettingForAdmin` runs the group capability check **before** `assertSurfaceAllows`. A 422
naming the type would otherwise answer a caller who may not touch that group at all — the ordering
BUG-AUTH-01 settled for the capability gate.

## 🔴 The write that crosses a trust boundary (issue AC 2, #810)

`isPublic` is an ordinary property of the create body, and the public read is
`findMany({ where: { isPublic: true } })`. So a field created public is in the storefront's boot
payload on the next anonymous request, with no list of permitted keys anywhere in between.

S5 asserts it end to end rather than on the column, because the column being `true` is not the claim.
The claim is that the value leaves the instance. The same mechanism reached through `PATCH` is where
it gets sharp — see that document.

## 🔴 What the audit records, and what it was asked to record (issue AC 4)

The criterion asked for old and new values, redacted where the registry marks a key secret. **The
registry has no such marking**: `SettingType` has no `SECRET` member, `Setting` has no `isSecret`
column, and `ensureDbSecret` writes instance secrets as `type: "TEXT"` like everything else. There is
nothing to redact against.

What the log records is the act and its target: `setting.create`, `targetType: "setting"`,
`targetId` the key, the actor, and `metadata: null`. That is the safe direction — a settings log that
carried values would be a second copy of every secret in the instance — and it is not what was
specified, so S6 pins it. A later change that starts recording values has to come through this test.

| #   | Given / When                                        | Then                                                                         | Class              |
| --- | --------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------ |
| S1  | a well-formed NUMBER field with a value             | 201; the row is persisted and reads back through `GET /admin/settings/{key}` | happy + round-trip |
| S2  | `type: NUMBER` with `value: "not-a-number"`         | **422** `VALIDATION_FAILED` naming `value`; no row is written                | validation         |
| S3  | `key: "Not A Key!"`                                 | **400** `REQUEST_VALIDATION` naming `key`; no row is written                 | validation         |
| S4  | a key that already exists, with a different label   | 409; the original row keeps its label                                        | conflict           |
| S5  | 🔴 a field created `isPublic: true`                 | the anonymous `GET /settings/` serves its value immediately (#810)           | round-trip         |
| S6  | 🔴 the audit row left behind by a create            | `setting.create` on the key, `metadata: null` — the value appears nowhere    | round-trip         |
| S7  | an admin without `settings:manage`, then no session | 403 then 401, and nothing is written                                         | unauth + forbidden |

**Not applicable:** `notfound` (no path parameter), `ownership`, `list`, `locale` (the create body is
not localized; labels are translated through the translation store, not here), `feature-gate`,
`ratelimit`, `pii`.

Creating into a developer-gated group is refused, and is
`test/integration/developer-settings-gate.test.ts` S4's subject rather than repeated here.
