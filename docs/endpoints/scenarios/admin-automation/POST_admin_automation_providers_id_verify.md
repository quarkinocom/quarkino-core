---
id: POST /admin/automation/providers/{id}/verify
auth: admin
feature: "—"
test: test/endpoint/admin/automation-providers.test.ts
dependsOn:
  - POST /admin/automation/providers
settings:
  - automation_actor_calls_per_hour
  - automation_instance_calls_per_hour
i18n: "`error` is in the request's language"
notes: "Tries a model vendor's account with the smallest request of its purpose; the vendor may charge for it."
---

# POST /admin/automation/providers/{id}/verify — scenarios

- **Auth:** admin · **Permission:** `settings.edit` · **Feature:** none; with `content_automation` off it answers `blockedBy: "feature_off"`
- **Test:** `test/endpoint/admin/automation-providers.test.ts`

## A wrong key is found by the person who typed it

🔴 #367: a vendor could be configured and switched on, and nothing proved its address, key or model until an editor's translation failed. This is the channels' `verify` for a model vendor. It sends one word to translate, one word to write or one tiny picture, by the row's purpose, through the method a job calls, so it works for every adapter and proves the model too.

It answers 200 whether or not the account works. `blockedBy` says nothing was sent: `no_provider`, `credentials_missing`, `settings_missing`, `feature_off`, `rate_limited`. `reason` says what went wrong at the vendor: `auth`, `connection`, `timeout`, `refused`, `rate_limited`, `unavailable`, `unusable_answer`, `unknown`. The vendor's own words and the key are in neither the answer nor the log.

## It costs money and moves nothing else

The try is in the usage ledger and counts towards the hour's allowance. It has no action key, so it is in no quality figure. It does not call the health service: failures open no cooldown and a success closes none. Unlike a channel's `verify` it is audited, because a vendor may charge for it.

## Scenarios

| #   | Given / When                                                                        | Then                                                                                          | Class                 |
| --- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | --------------------- |
| 1   | 🔴 A row that is off, for each purpose; the vendor answers                          | `ok`, `billed`; one ledger row and one audit row; the row is still off; no quality figure     | `round-trip`, `audit` |
| 2   | 🔒 The vendor answers 401, 404, 429, 503 or 200, quoting the key                    | `auth`, `refused`, `rate_limited`, `unavailable`, `unusable_answer`; no word of it, nor a log | `pii`                 |
| 3   | It does not answer in time, or cannot be reached                                    | `timeout`, `connection`                                                                       | `upstream`            |
| 4   | It answers, not in the form asked for, and counts tokens                            | `ok: false`, `billed: true`, the cost on the failed ledger row                                | `round-trip`          |
| 5   | 🔴 Six failures on an enabled row; then a success while the vendor cools down       | no health row; the cooldown stands                                                            | `side-effect`         |
| 6   | No key; no settings; automation off; the allowance used up; an adapter that is gone | the five `blockedBy`, and the vendor is not called                                            | `ratelimit`           |
| 7   | `echo`, for each purpose, and a module's adapter                                    | `ok`; `echo` is not billed and leaves no ledger row                                           | `round-trip`          |
| 8   | An unknown id                                                                       | 404                                                                                           | `notfound`            |
| 9   | No cookie / no `settings.edit` / a company's operator                               | 401 / 403 / 403 `automation.providers_are_the_instances`                                      | `unauth`, `forbidden` |

**Not applicable.** `validation`, `conflict` — no body.
