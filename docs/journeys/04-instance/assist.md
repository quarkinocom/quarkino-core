# Assist actions

Six small jobs an editor does by hand today and may ask a model provider for: draft a description,
shorten a text, propose alt text from the words around an image or from the image itself, write the two
search strings, name the terms that apply. A closed list: no one can type a question. Each answer is a
suggestion; it is written only when a person accepts it.

## Who, and what must be true first

- **Editor** with `content:manage` for four of the actions; **media operator** with `media:manage` for
  the two about alt text. Each action declares its own.
- The content module; the feature `content_automation`; for the image action also `image_description`
  (both off at first).
- A provider for the purpose (`assist`, or `vision` for the image), enabled and healthy.
- The house voice, in settings `automation_voice` and `automation_voice_<language>`: a preference put
  before the action's own instructions [src/services/assist/voice.ts].
- An hourly limit per person (60) and for the instance (600), counted from the ledger.

## The map

```mermaid
flowchart TD
  ED["Entry editor"] --> LIST["GET /admin/assist/actions"]
  LIST --> RUN["POST .../actions/{action}/run"]
  RUN --> GATE{"capability, feature, provider, limit"}
  GATE -->|"refused"| WHY["403, 404, 400, 429 or 502"]
  GATE -->|"passed"| SEND["Declared fields of this entry, or one public image"]
  SEND --> SUG["Suggestions, what was sent, what was left out"]
  SUG -->|"edit and accept"| ACC["POST .../accept: ordinary validated write, field marked"]
  SUG -->|"no"| DIS["POST .../suggestions/discard"]
  SUG -->|"closes the box"| UNK["Verdict unknown"]
  ACC --> REV["Waits for review before publishing"]
```

## Journeys

### J1. An editor asks for a description

**Where they are.** An entry's editor; next to "Description" a small button.

1. On opening, the panel reads → `GET /admin/assist/actions` → the actions **this** operator may run:
   key, label and description in the reader's language (#358), the field it is for, cost class, how many suggestions. Never the prompts.
   The buttons appear beside the fields named.
2. They press → `POST /admin/assist/actions/{action}/run` (`draft_description`) `{entryId}` → after some
   seconds 200: up to three suggestions, `sentFields` (names), `omitted` with why (`never_declared`: the
   type has no such field, `never_send`: marked never to leave, `empty`), `truncated`, the provider,
   `usageId`.
3. The box shows the suggestions, and under them "sent: title, material; left out: care (empty)".

**Result.** Nothing is written to the entry. One ledger row with the cost and one audit row with the
field names, not their values.

**If, and else.**

| What is different                                        | Answer                                                 | What they see                                 | What next                                                                 |
| -------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------- | ------------------------------------------------------------------------- |
| No such action                                           | 404 `assist.action_unknown`                            | —                                             | —                                                                         |
| Not their capability                                     | 403 `auth.you_do_not_have_permission_to`               | The button should not have been there         | —                                                                         |
| Entry gone, restricted, or another organisation's        | 404 `entry.not_found`                                  | —                                             | —                                                                         |
| A `prompt` in the body                                   | 400 `REQUEST_VALIDATION`                               | —                                             | By design                                                                 |
| An image named for a text action                         | 400 `assist.asset_not_applicable`                      | —                                             | —                                                                         |
| Feature off                                              | 400 `automation.disabled`                              | "Switched off"                                | The list still offers the actions (checked): the panel must read features |
| No provider                                              | 400 `automation.not_configured`                        | —                                             | An operator of the instance adds one (J5)                                 |
| The provider cannot write text                           | 404 `assist.provider_cannot_generate`                  | —                                             | A configuration error                                                     |
| Limit reached                                            | 429 `automation.rate_limited`                          | "Later"                                       | Within the hour                                                           |
| The provider times out, refuses, or all are cooling down | 502 `automation.provider_failed`, `details.errorClass` | The kind of failure, never the vendor's words | Try later (Fixed, F-313). The failed call is in the ledger                |
| The entry has unsaved changes                            | 200, from what is **saved**                            | Suggestions from the old text                 | Save first                                                                |
| Too thin                                                 | 200, short or no suggestions                           | An empty box                                  | Show `omitted`                                                            |
| Pressed twice, network lost                              | Two calls, two costs                                   | —                                             | No idempotency; disable the button                                        |
| Persian entry                                            | Suggestions in Persian                                 | Right to left                                 | The voice of that language                                                |

**What else changes.** The provider (a third party) receives the declared fields; spend alerts may be sent to the admin audience; a failing provider opens its breaker. **Order and time.** Waits for the
provider in the request. **Can it be taken back.** What was sent was sent.

### J2. The editor accepts, perhaps with a change

**Where they are.** The box with three suggestions.

1. They choose the second, change a word, "Use" → `POST /admin/assist/actions/{action}/accept`
   `{entryId, value, usageId, suggestion}` (`suggestion` is the untouched original) → 200
   `{entryId, fieldPath, unpublished}`.
2. The editor's field shows the new value with a mark "machine-assisted".

**Result.** Written through the same validation as typing; for `propose_seo` into the two search
strings (first line the title, the rest the description), for `suggest_terms` as term assignments. The
field is marked; the verdict (accepted, or edited and how alike) is worked out by the server from the
digest of what was produced; audit `AssistAccepted`.

**If, and else.**

| What is different                                | Answer                                                                    | What they see                      | What next                                                               |
| ------------------------------------------------ | ------------------------------------------------------------------------- | ---------------------------------- | ----------------------------------------------------------------------- |
| The type has no such field                       | 422 `validation.failed`, `field.unknown_key`                              | It cannot be used                  | **Dead end** after a paid call: the action list is not filtered by type |
| Too long, or against a rule                      | 422 `validation.failed`                                                   | On the field                       | Shorten it                                                              |
| Another required field of the entry is invalid   | 422 for that field                                                        | An unrelated error                 | Repair the entry first                                                  |
| The editor had unsaved changes                   | 200 on the saved entry                                                    | Their next save may overwrite it   | Save before                                                             |
| A term that does not exist                       | 400 `assist.suggested_term_unknown` naming it                             | Nothing assigned                   | Remove it from the text                                                 |
| A term of a taxonomy not for this type           | 400 `term.taxonomy_not_applicable`                                        | —                                  | —                                                                       |
| "No alt text needed" (an empty answer)           | 200 for the two alt-text actions, the field is written empty              | "Decorative" is kept               | Fixed (F-314)                                                           |
| An empty `value` for any other action            | 422 on `value`, `assist.value_required`                                   | Nothing written                    | —                                                                       |
| A `suggestion` that was never produced           | 200                                                                       | —                                  | The verdict stays unknown                                               |
| Another organisation's entry                     | 404 `entry.not_found`                                                     | —                                  | —                                                                       |
| The entry is published, and they may not publish | 403 `assist.published_needs_publish`                                      | Nothing written; the page stays up | Ask somebody who may publish, or type it by hand                        |
| Pressed twice                                    | 200, 200                                                                  | —                                  | —                                                                       |
| The entry is published                           | 200, `unpublished: true`: it is a draft now, with the answer in it (#258) | The page is off the site           | [Review](translation-review.md) it, then publish it                     |

**What else changes.** Everything an entry's save changes (06-editorial): history, pages, references;
the mark that keeps a draft from being published until
[reviewed](translation-review.md). **Order and time.** The write first, then the mark, then the
verdict: a crash between the first two leaves an unmarked machine text. **Can it be taken back.**
Restore an earlier version of the entry.

### J3. The editor says no

**Where they are.** The same box; none will do.

1. "Discard" → `POST /admin/assist/suggestions/discard` `{usageId}` → 200 `{verdict: "discarded"}`.
   Closing the box without pressing records nothing: the verdict is unknown, never guessed.

**If, and else.**

| What is different                               | Answer                                   | What they see            | What next                                                                     |
| ----------------------------------------------- | ---------------------------------------- | ------------------------ | ----------------------------------------------------------------------------- |
| Somebody else's, a translation's, an unknown id | 404 `automation.usage_not_found`         | —                        | All three answer alike, on purpose                                            |
| No right to the action that produced it         | 403 `auth.you_do_not_have_permission_to` | —                        | —                                                                             |
| `usageId` was null in the answer                | —                                        | No way to say no         | The ledger could not be written; the suggestion still stands                  |
| Pressed twice                                   | 200                                      | —                        | —                                                                             |
| Accepted afterwards                             | 200                                      | —                        | The last verdict stands                                                       |
| Session ended, network lost                     | 401, or none                             | The box is closed anyway | Nothing depends on it                                                         |
| Feature switched off meanwhile                  | 200                                      | —                        | Neither this nor accepting asks for the switch: what was paid for can be used |

**Result.** The cost of a kept suggestion is read by `GET /admin/automation/suggestion-quality` (product 7). **What else
changes.** One column of the ledger row. **Order and time.** Any time later. **Can it be taken back.**
By accepting.

### J4. A media operator has an image described

**Where they are.** An entry with a picture; "Describe the image". The panel must say first that the
picture itself leaves the house.

1. → `POST /admin/assist/actions/{action}/run` (`describe_image`) `{entryId, assetId}` → 200 with one
   suggestion and the `assetId` sent.
2. Accept as J2: the text goes into the entry's field `alt`.

**If, and else.**

| What is different                     | Answer                                           | What next                                  |
| ------------------------------------- | ------------------------------------------------ | ------------------------------------------ |
| No image named                        | 400 `assist.asset_required`                      | —                                          |
| Not found, or another organisation's  | 404 `media.asset_not_found`                      | —                                          |
| Private, itself or by its upload rule | 403 `assist.private_asset`, before anything else | Write it by hand: by design                |
| Not an image                          | 400 `assist.asset_not_image`                     | —                                          |
| The feature is off                    | 400 `assist.image_description_disabled`          | An owner decides ([features](features.md)) |
| Over 10 MB                            | 400 `assist.asset_too_large`                     | The original is sent, not a smaller copy   |
| The file is missing from storage      | 500                                              | _Unverified_ which error the storage gives |
| The provider cannot see images        | 404 `assist.provider_cannot_describe`            | —                                          |
| The picture is decoration             | 200 with an empty suggestion                     | Accept it empty (J2; Fixed, F-314)         |

**Result, side effects.** A ledger row with the image as its target: "which of our pictures has this
provider seen" can be answered, failed calls included. **Order and time, taking back.** As J1.

### J5. An operator sets up a model vendor

**Where they are.** The settings of the instance, with an API key from OpenAI, OpenRouter or a service like them in hand.

1. The list of vendors → `GET /admin/automation/providers`: each row names its adapter, purpose and whether it is on, and its credentials only by field name. Beside the rows, `adapters` are the ones to choose from for each purpose, with the credentials and settings the form asks for, named in the reader's language; `usageCurrency` is the currency a price is typed in.
2. They choose "OpenAI-compatible service" for one purpose, type the address, the model and the key, and save it switched off → `POST /admin/automation/providers` → 201. Credentials are encrypted on write and never returned.
3. "Test" → `POST /admin/automation/providers/{id}/verify` → 200 `{ok: true, billed: true}`. The screen says before the press that the service may charge for it (`metered` of the adapter).
4. They switch it on → `PATCH /admin/automation/providers/{id}` `{enabled: true}`. The other two purposes are two more rows; the same key may serve all three.

**If, and else.**

| What is different                                        | Answer                                                               | What they see                          | What next                                |
| -------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------- | ---------------------------------------- |
| Switched on without its key                              | 422 `automation.provider_credentials_missing`                        | Which one is missing                   | Type it                                  |
| Switched on without its address or model                 | 422 `automation.provider_settings_missing`, by field                 | The same                               | The row may be saved off, half filled in |
| An address that is none, a wait of 5 ms, a price in text | 422, by field (`settings.baseUrl`)                                   | The field that is wrong                | —                                        |
| The test: a wrong key                                    | 200 `ok: false`, `reason: "auth"`                                    | A sentence of ours, never the vendor's | `correlationId` finds the log line       |
| The test: a wrong model or address                       | `reason: "refused"`, or `"unusable_answer"` where a web page answers | The same                               | —                                        |
| The test: a model that cannot see, for images            | `reason: "refused"` or `"unusable_answer"`                           | The same                               | Another model                            |
| The test: no credit, too many requests                   | `reason: "rate_limited"`                                             | The same                               | The vendor's own site                    |
| Automation is off, or the hour's allowance is used up    | 200 `ok: false`, `blockedBy: "feature_off"` or `"rate_limited"`      | Nothing was sent                       | [Features](features.md), or wait         |
| A company's own operator                                 | 403 `automation.providers_are_the_instances`                         | —                                      | The vendors serve every organisation     |

**What else changes.** A test is a row of the usage ledger and of the audit log. It does not switch the vendor on, touches no cooldown, and is no suggestion in the figures of product 7. **Order and time.** A test waits 30 seconds at most.

A change (`PATCH /admin/automation/providers/{id}`) keeps a credential that is left out or empty and replaces `settings` whole; switching on checks both again. Removing one (`DELETE`) leaves the usage ledger as it was: its rows keep the vendor's key as a recorded value.

## Seen as a product

1. **Fixed (F-226):** providers are configured through `GET/POST/PATCH/DELETE` in `src/routes/admin/automation-providers.routes.ts`, which call `provider-config.service.ts`.
2. **Fixed (F-313):** the error handler turns a `ProviderError` into 502 `BAD_GATEWAY` with the key `automation.provider_failed` and `details.errorClass`, never the vendor's words (`src/plugins/errorHandler.plugin.ts`).
3. **Fixed (F-187, #258):** accepting an answer on a published entry takes it back to a draft in the same
   write (`offline` of `updateEntryForAdmin`, src/services/content/entry-admin.service.ts), as a forced
   translation does ([translating records](translating-records.md)). The page is offline from then until a
   person approves it in the review queue and publishes it: the answer's `unpublished` says so, and a panel should say it before the press. It asks for `content.*.publish`, as
   unpublishing does, so nobody who only describes pictures can take a page down. To
   decide later: a pending version beside the live one, as
   [Drupal's content moderation](https://classic.drupal.org/docs/8/core/modules/content-moderation/overview)
   keeps: the page would stay up while the answer waits. This product has no such version, so the page goes.
4. **Fixed (F-190):** `suggest_terms` is given `candidateTerms`, the names of the terms of every active
   taxonomy that applies to the entry's type (at most 200), beside the `terms` it already has, and
   accepting ADDS the named terms to the assignment instead of replacing it. Still true: names are
   matched over all taxonomies and the last of two equal names wins (`setEntryTermsDirect` then refuses a
   term whose taxonomy does not apply to the type).
5. **Fixed (F-314):** `value` may be empty; `acceptSuggestion` keeps an empty answer for the alt-text actions ("decorative") and refuses it for the others with 422 `assist.value_required` (`src/services/assist/assist.service.ts`).
6. The access narrowing is the organisation and the restricted-entry rule, not "own entries only" (checked, `src/controllers/assist/assist.controller.ts:28`); the ordinary entry update does the same (`src/controllers/content/content-entry-admin.controller.ts:143`), so this is 06-editorial's question first. What differs is that a media operator with no editorial right may write an entry's `alt` field here.
7. **Fixed (F-261):** the figure "cost per kept suggestion" is read by `GET /admin/automation/suggestion-quality`, which answers what each assist action cost, per currency and as one converted figure (#366), and how much of it was kept (`suggestionQualityByAction`, `src/services/automation/suggestion-quality.service.ts`).
8. Alt text goes to the entry's field, one per entry, while a gallery has ten pictures and an image has
   an alt text of its own (07-site): the suggestion cannot reach it.
9. An action is offered whatever the type; the first sign that it cannot be used is a refusal after the
   money is spent.
10. Labels are English only (checked).
11. **Fixed (F-593):** the scenario documents of the list, the run and the accept now tell the per-action capability (no blanket gate, #1001) and each action's own destination (#1000) (`docs/endpoints/scenarios/admin-assist/`).

## Operations told here

| Operation                                      | Journey              | Scenario document                                                                                   |
| ---------------------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------- |
| `GET /admin/assist/actions`                    | J1                   | [scenario](../../endpoints/scenarios/admin-assist/GET_admin_assist_actions.md)                      |
| `POST /admin/assist/actions/{action}/run`      | J1, J4               | [scenario](../../endpoints/scenarios/admin-assist/POST_admin_assist_actions_action_run.md)          |
| `POST /admin/assist/actions/{action}/accept`   | J2                   | [scenario](../../endpoints/scenarios/admin-assist/POST_admin_assist_actions_action_accept.md)       |
| `POST /admin/assist/suggestions/discard`       | J3                   | [scenario](../../endpoints/scenarios/admin-assist/POST_admin_assist_suggestions_discard.md)         |
| `GET /admin/automation/suggestion-quality`     | Seen as a product, 7 | [scenario](../../endpoints/scenarios/admin-automation/GET_admin_automation_suggestion-quality.md)   |
| `GET /admin/automation/providers`              | J5                   | [scenario](../../endpoints/scenarios/admin-automation/GET_admin_automation_providers.md)            |
| `POST /admin/automation/providers`             | J5                   | [scenario](../../endpoints/scenarios/admin-automation/POST_admin_automation_providers.md)           |
| `PATCH /admin/automation/providers/{id}`       | J5                   | [scenario](../../endpoints/scenarios/admin-automation/PATCH_admin_automation_providers_id.md)       |
| `POST /admin/automation/providers/{id}/verify` | J5                   | [scenario](../../endpoints/scenarios/admin-automation/POST_admin_automation_providers_id_verify.md) |
| `DELETE /admin/automation/providers/{id}`      | J5                   | [scenario](../../endpoints/scenarios/admin-automation/DELETE_admin_automation_providers_id.md)      |
