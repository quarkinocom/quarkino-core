---
id: GET /admin/settings/{key}
auth: admin
feature: "—"
test: test/endpoint/admin/admin-settings.test.ts
dependsOn:
  - POST /admin/settings/
settings: []
i18n: per-locale
notes: "🔴 An auto-provisioned instance secret is served whole; only `overridable: false` marks it as unlike a site title."
---

# GET /admin/settings/{key} — scenarios

- **Tier:** 4 · **Auth:** admin (`settings.view` ← `settings:manage`)
- **Test:** `test/endpoint/admin/admin-settings.test.ts`

## 404, not 403, for a key the caller may not see

`getSettingForAdmin` answers 404 when the key is absent **or** when its group is gated above the
caller's tier. That is not carelessness about status codes: a 403 would confirm that an install-level
setting by that name exists, to somebody who is not entitled to know. The developer-gated half is
`test/integration/developer-settings-gate.test.ts` S2's subject.

Note the deliberate asymmetry with `PATCH`, one document over, where writing into a gated group is a
**403**. The difference is what the answer discloses: the group names are static and known, so
refusing a write to `instance` tells a caller nothing they could not read in the source; the
existence of a particular key inside it is the sensitive part, and only the read can leak that.

## 🔴 What a secret looks like through this endpoint

`ensureDbSecret` stores every DB-held instance secret as an ordinary `Setting` row — secret-boxed,
`isPublic: false`, `type: "TEXT"`, `group: "frontend"`. Two ship today, `content_preview_secret` and
`revalidate_webhook_secret`.

So this endpoint returns the ciphertext envelope to any admin holding `settings:manage`. For an
administration surface that is defensible, and it is recorded here rather than filed, because the
endpoint is doing what it says. What it cannot do is behave differently, since nothing on the row
says the row is a secret.

The one thing that does mark it is `overridable: false`, inherited from its group being instance-only
in the override classification. **The classification therefore knows this row is special, and the
publish path does not consult it** — which is the whole of #810, and is measured under
`PATCH /admin/settings/{key}` S4.

| #   | Given / When                                                                         | Then                                                                           | Class              |
| --- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ | ------------------ |
| S1  | a registered key                                                                     | 200 with the same DTO the list serves, for one row                             | happy              |
| S2  | a key that is not in the registry                                                    | 404 `NOT_FOUND`                                                                | notfound           |
| S3  | 🔴 an auto-provisioned secret's key                                                  | 200; `isPublic: false`, `overridable: false`, and the `v1:` ciphertext in full | happy              |
| S4  | an admin without `settings:manage`, then no session                                  | 403 then 401                                                                   | unauth + forbidden |
| L1  | 🔴 Read with `Accept-Language: fa` (in `test/endpoint/admin/setting-labels.test.ts`) | The label in Persian with its `labelKey`, as the list answers it               | locale             |

**Not applicable:** `validation`, `round-trip`, `conflict` (read-only), `ownership`, `list`,
`feature-gate`, `ratelimit`. `locale` is covered once, on the list, because both surfaces go through
the same `localizeSettingDTO`.
