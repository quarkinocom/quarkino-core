---
id: POST /admin/settings/
auth: admin
feature: "—"
test: test/endpoint/admin/admin-settings.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "A field created `isPublic: true` is refused unless the code names the key as public, and never for a secret (#810)."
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

## A declared key keeps its group (F-044)

A key the kernel declares in `setting-specs.ts` stays in the group it was declared in. The group decides
both the capability that guards the key and whether an organisation may override it
(`isOverridable`). While `i18n_active_locales` had no row, an operator with `settings:manage` alone could
create it under `general`. Now the declared group's capability is asked as well as the body's (403 when
either is missing), and any other group is **422** `settings.key_belongs_to_its_group` on `group`, on
create and on re-grouping. A key nobody declared is the instance's own, in any group.

## The order of the checks is deliberate

`createSettingForAdmin` runs the group capability check **before** `assertSurfaceAllows`. A 422
naming the type would otherwise answer a caller who may not touch that group at all — the ordering
BUG-AUTH-01 settled for the capability gate.

## The write that crosses a trust boundary (issue AC 2, #810)

`isPublic` is an ordinary property of the create body, but publishing a row is the code's decision and
not the body's: `assertMayBePublished` refuses `isPublic: true` with a 422 naming `isPublic` for a key
that holds a secret (`settings.this_setting_holds_a_secret`) and for one that is not on the list of keys
that may be public (`PUBLIC_SETTING_KEYS`, `settings.this_setting_is_not_on_the_public`), and the
public read filters by the same list. The cost is deliberate: an operator cannot invent a storefront
field from the panel alone, which does nothing for a storefront whose code has never heard of it, and
what the anonymous payload can contain is reviewable.

S5 asserts the refusal and that no row was written; S5b that the same key is created when it is not
published. The same list holds on `PATCH` — see that document.

## 🔴 What the audit records, and what it was asked to record (issue AC 4)

The criterion asked for old and new values, redacted where the registry marks a key secret. **The
registry has no such marking**: `SettingType` has no `SECRET` member, `Setting` has no `isSecret`
column, and `ensureDbSecret` writes instance secrets as `type: "TEXT"` like everything else. There is
nothing to redact against.

What the log records is the act and its target: `setting.create`, `targetType: "setting"`,
`targetId` the key, the actor, and `metadata: null`. That is the safe direction — a settings log that
carried values would be a second copy of every secret in the instance — and it is not what was
specified, so S6 pins it. A later change that starts recording values has to come through this test.

| #   | Given / When                                                        | Then                                                                         | Class              |
| --- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------ |
| S1  | a well-formed NUMBER field with a value                             | 201; the row is persisted and reads back through `GET /admin/settings/{key}` | happy + round-trip |
| S2  | `type: NUMBER` with `value: "not-a-number"`                         | **422** `VALIDATION_FAILED` naming `value`; no row is written                | validation         |
| S3  | `key: "Not A Key!"`                                                 | **400** `REQUEST_VALIDATION` naming `key`; no row is written                 | validation         |
| S4  | a key that already exists, with a different label                   | 409; the original row keeps its label                                        | conflict           |
| S5  | a field created `isPublic: true` on a key the code does not publish | 422 naming `isPublic`; no row is written (#810)                              | validation         |
| S5  | a field created `isPublic: true` that the code does not publish     | 422 naming `isPublic`; no row is written (#810)                              | validation         |
| S6  | 🔴 the audit row left behind by a create                            | `setting.create` on the key, `metadata: null` — the value appears nowhere    | round-trip         |
| S7  | an admin without `settings:manage`, then no session                 | 403 then 401, and nothing is written                                         | unauth + forbidden |

**Not applicable:** `notfound` (no path parameter), `ownership`, `list`, `locale` (the create body is
not localized; labels are translated through the translation store, not here), `feature-gate`,
`ratelimit`, `pii`.

Creating into a developer-gated group is refused, and is
`test/integration/developer-settings-gate.test.ts` S4's subject rather than repeated here.
