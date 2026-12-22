---
id: PATCH /admin/settings/{key}
auth: admin
feature: "—"
test: test/endpoint/admin/admin-settings.test.ts
dependsOn:
  - POST /admin/settings/
settings: []
i18n: n/a
notes: "🔴 One PATCH publishes any row to anonymous callers (#810); one PATCH leaves an auto-provisioned secret undecryptable (#811)."
---

# PATCH /admin/settings/{key} — scenarios

- **Tier:** 4 · **Auth:** admin (`settings.edit` ← `settings:manage`)
- **Test:** `test/endpoint/admin/admin-settings.test.ts`

## The value is validated against the type the row will HAVE

A body may change `type` and `value` together, and `updateSettingForAdmin` validates against
`body.type ?? existing.type`. S2 asserts both directions in one scenario, because a handler that
validated against the _existing_ type would pass the accepting half and fail the refusing one, and a
handler that validated against nothing would pass both.

## 🔴 There is no public allowlist (issue AC 2, #810)

The criterion asked that a setting not on the public allowlist never appear in `GET /settings/` or
`GET /config/`, **however it was written**. There is no allowlist. The public read is:

```ts
return prisma.setting.findMany({ where: { isPublic: true }, orderBy });
```

and `isPublic` is a writable property of `updateSettingBodySchema`. So "however it was written"
describes the mechanism rather than excluding it: one PATCH moves a row across the boundary between
the instance's private configuration and the storefront's boot payload, and nothing in between
consults a list of permitted keys.

S4 measures it against the sharpest row in the registry — an instance secret the system provisioned
for itself, in a group the override classification already refuses to let a tenant touch. Both halves
are asserted:

- the **ciphertext reaches** an anonymous caller, on `/settings/` and on `/config/`;
- the **plaintext does not** — the secret box holds, and saying so is what keeps this a disclosure of
  a stored envelope rather than a key leak.

Sabotage-verified in the direction that matters: adding a refusal to `listPublicSettings` turns S4
red. The test is written to today's behaviour, so the fix cannot land quietly.

## 🔴 An operator can wedge a secret from a form that looks ordinary (#811)

This endpoint validates against the row's registered type — `TEXT` — and stores exactly what it was
given. `ensureDbSecret` reads the same column expecting a secret-box envelope, so an operator who
edits `content_preview_secret` writes a bare string that the next preview request cannot decrypt:

```
PATCH /admin/settings/content_preview_secret  { "value": "hunter2" }  → 200
ensureDbSecret("content_preview_secret", …)   → throws: Malformed or unsupported encrypted secret.
```

**There is no path back.** The generate-if-absent branch is guarded on the value being _empty_, and
the value is not empty — it is wrong. Contrast `DELETE`, one document over, where the row is absent
and the instance heals itself. The difference between recoverable and wedged is which of two adjacent
buttons the operator pressed.

## The log has to tell a tenant's answer from the instance's edit

Acting inside a company, this endpoint writes the **overlay** rather than the instance row, and the
controller records `setting.override` instead of `setting.update`. S6 drives both in one scenario and
asserts the pair in order, because an audit that could not tell them apart would make the whole
overlay invisible to anybody reading the log afterwards.

What a company may _not_ change — the type, the group, `isPublic`, whether the setting exists at all
— is `test/endpoint/admin/setting-overrides.test.ts`'s subject and is not repeated here.

| #   | Given / When                                                                | Then                                                                              | Class              |
| --- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------ |
| S1  | a new value and a new label                                                 | 200; both persisted, and the read-back agrees                                     | happy + round-trip |
| S2  | `type: NUMBER` with a text value, then with `7`                             | 422 then 200 — validated against the type the row will have                       | validation         |
| S3  | a key that is not in the registry                                           | 404; nothing is created                                                           | notfound           |
| S4  | 🔴 `isPublic: true` on an auto-provisioned secret, then the anonymous reads | the ciphertext appears in `/settings/` **and** `/config/`; the plaintext does not | round-trip         |
| S5  | 🔴 a plaintext `value` written over an auto-provisioned secret              | 200 and persisted; `ensureDbSecret` then throws, and does not re-provision        | round-trip         |
| S6  | the instance edits a key, then a company answers it                         | the log reads `setting.update` then `setting.override`, in that order             | round-trip         |
| S7  | an admin without `settings:manage`, then no session                         | 403 then 401, and the old value survives both                                     | unauth + forbidden |

**Not applicable:** `conflict` (the key is the path, not the body), `ownership`, `list`, `locale`
(labels are translated through the translation store, not through this body), `feature-gate`,
`ratelimit`, `pii`.

## A declared key keeps its group (F-044)

A key the kernel declares in `setting-specs.ts` stays in the group it was declared in. The group decides
both the capability that guards the key and whether an organisation may override it
(`isOverridable`). While `i18n_active_locales` had no row, an operator with `settings:manage` alone could
create it under `general`. Now the declared group's capability is asked as well as the body's (403 when
either is missing), and any other group is **422** `settings.key_belongs_to_its_group` on `group`, on
create and on re-grouping. A key nobody declared is the instance's own, in any group.

## Two people with it open (#95)

The read answers a `version`; a change may send it back. When somebody saved since, the change is
refused with 409 `common.changed_since_read` and their save stands; the form reloads. Without
`version` the last save wins, as before. Two saves of one version at the same moment are one save
and one 409: the write is a claim on the id and the version, so the row lock lets one through.
Test: `test/integration/stale-saves.test.ts`.

Inside an organisation the version is the one shown: its own answer's, or the instance's where it
has none. A first answer based on the instance's is refused once another operator answered.
