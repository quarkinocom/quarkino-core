# Change history

The audit log says that somebody changed a thing; the history says which field, from what, to what. It hangs on
records as a panel. Three things can be done with it: read it, search all of it for a value, and, for a setting, put an old value back.

## Who, and what must be true first

| Target                       | Who may read                      | What is recorded                                                      | Restorable |
| ---------------------------- | --------------------------------- | --------------------------------------------------------------------- | ---------- |
| `user`                       | `users:manage`                    | Locale, status and role by value; other fields only that they changed | no         |
| `role_assignment`            | `users:manage`                    | Who, which role. Target id is `user:role`                             | no         |
| `role_capability`            | `users:manage`                    | Role, capability and scope. Target id is `role:capability`            | no         |
| `setting`                    | `settings:manage`                 | Value (withheld for a secret one), group, label, whether public       | **yes**    |
| `order`, `entry`             | `orders:manage`, `content:manage` | Declared by their modules                                             | no         |
| `claim_item`, `subscription` | Declared by commerce              | Declared by commerce                                                  | no         |

- Searching needs `history:search` **and** the target's own capability. `history:search` is delivered to no role; a holder of
  `instance:manage` may grant it, and its holders pass it on ([roles](roles.md), Fixed 3).
- What a person may read is narrowed to their acting organisation: a claim or a subscription of another organisation is 404 to the
  read and absent from a search [src/services/history/visibility.ts].
- A value longer than 2000 characters is cut, and marked `truncated`. A field may be recorded as changed with no values
  (`valuesRecorded: false`).
- Changes made in one request are one batch. `actorKind` is `ADMIN`, `CUSTOMER`, `SYSTEM` or `IMPERSONATED`.
- The history of an account (`user`, its addresses, `role_assignment`) is for an operator who speaks for the instance: 404 to anyone
  else, and absent from their search ([D-013](../../decisions/D-013-whose-people-an-operator-sees.md)).

## The map

```mermaid
flowchart TD
  P["History panel on a record"] --> G["GET history of the target"]
  G -->|"not tracked"| N1["404: this kind keeps none"]
  G -->|"200"| D["Batches: who, when, field, old, new"]
  D -->|"a setting, values recorded"| R["POST restore"]
  R -->|"200"| D
  R -->|"other kinds"| N2["409 not restorable: go to the screen that owns it"]
  S["A value seen somewhere"] --> Q["POST history search"]
  Q -->|"403: without history:search"| N3["Granted by a holder of instance:manage"]
  Q -->|"200"| H["Records where the value arrived"]
  H --> G
```

## Journeys

### J1. See what a record used to say

**Where they are.** A person's page, an order, an entry, the settings: the _History_ tab.

1. → `GET /admin/history/{targetType}/{targetId}` (paged, sorted and bounded on `occurredAt`) → batches; per field a label in the
   reader's language (the column's name where there is none), `valuesRecorded`, old, new, `truncated`.
2. The screen draws one line a field: "Status: ACTIVE → BLOCKED". A withheld one: "Email changed", never "from empty to empty".

**Result.** The past, as far as it was recorded.

**If, and else.**

| What is different                            | Answer                                   | What they see                                                  | What next                                                                                                                            |
| -------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| A kind with no history                       | 404 `history.target_not_tracked`         | No tab                                                         | —                                                                                                                                    |
| Without the kind's capability                | 403 `auth.you_do_not_have_permission_to` | No tab                                                         | Told before the record is looked up                                                                                                  |
| The record is gone or another organisation's | 404 `history.target_not_found`           | "That record does not exist"                                   | A deleted record's history cannot be opened, though the rows remain. Grants are the exception: a removed grant's history is readable |
| Nothing was ever changed                     | 200, empty                               | "No changes recorded": also for records older than the feature | —                                                                                                                                    |
| The whole person was made in one go          | 200, one batch with old values null      | "Created"                                                      | —                                                                                                                                    |
| A long text                                  | 200, `truncated: true`                   | The beginning, "cut"                                           | —                                                                                                                                    |
| By the system                                | 200, `SYSTEM`                            | "System", no avatar                                            | —                                                                                                                                    |
| During a support visit                       | 200, `IMPERSONATED`                      | The operator, marked                                           | The visit is in 15-data-support                                                                                                      |

**What else changes.** Nothing. The answer forbids shared caches (`private, no-store`).

**Order and time.** Written in the same transaction as the change: a change that was rolled back left nothing here.

**Can it be taken back.** Nothing to take back.

### J2. Put a setting back

**Where they are.** The settings screen, the _History_ of one key, after "the site looks wrong since this morning".

1. They read J1, find the line, press _Put back_ → the panel shows the old value and asks → `POST
/admin/history/setting/{key}/restore` with `changeRecordId`, perhaps `fields` → 200 `{ restored: true }`. (The operation is
   `POST /admin/history/{targetType}/{targetId}/restore`.)
2. The panel reloads the setting **and** the history: the restore is a new line, `RESTORE`.

**Result.** The **old** value of that batch is the value now, whatever came between.

**If, and else.**

| What is different                                                                 | Answer                                        | What they see                                       | What next                                                                                          |
| --------------------------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Not a setting                                                                     | 409 `history.not_restorable`                  | No button                                           | Change it on its own screen                                                                        |
| The batch is not of this key                                                      | 404 `history.batch_not_found`                 | Reload                                              | —                                                                                                  |
| Only fields that are not in it                                                    | 409 `history.nothing_to_restore`              | —                                                   | The narrower `history.field_not_in_batch` comes only when one named field matches and one does not |
| Values withheld, or a secret setting's value                                      | 409 `history.values_not_recorded`             | No button                                           | —                                                                                                  |
| Acting inside an organisation                                                     | 403 `history.restore_belongs_to_the_instance` | "A restore is the instance's"                       | Act at root                                                                                        |
| Without the setting group's own right                                             | 403 `settings.you_do_not_have_permission_to`  | No button                                           | The same right an edit of it asks                                                                  |
| The setting was deleted                                                           | 404 `history.target_not_found`                | **Dead end**: a deletion cannot be undone from here | Make it again with its key (04-instance)                                                           |
| The batch is its creation                                                         | 409 `history.creation_not_restorable`         | No button on the first batch                        | —                                                                                                  |
| The old value was cut at 2000 characters                                          | 409 `history.value_truncated`                 | No button when `truncated`                          | Type the value on the settings screen                                                              |
| The old value is a text that looks like a number                                  | 200                                           | Read by the setting's type: text stays text         | —                                                                                                  |
| Someone saved a newer value a minute ago                                          | 200                                           | Theirs is gone                                      | It is in the history: put that one back                                                            |
| Second click                                                                      | 200                                           | Nothing changes; perhaps no new line                | —                                                                                                  |
| An option list lost that value since, or another rule of the value refuses it now | 409 `history.value_no_longer_valid`           | "That value is no longer valid"                     | Choose a value the setting takes today                                                             |

**What else changes.** The settings caches and the pages that baked the value in are dropped, for its group now and its group
before. A history line, `RESTORE`. An audit row `history.restore`: who, which change, which fields, never the values. The write
goes through the settings service's own update, so what an edit of the setting sets in motion (04-instance) follows a restore too.

**Order and time.** Last writer wins.

**Can it be taken back.** By restoring the batch the restore made.

### J3. Find where a value came in

**Where they are.** Somebody has a value in hand, "who was moved to this status", "which setting was ever set to this host".

1. → `POST /admin/history/search` with `targetType`, `field`, `value`, page → hits: record, field, old, new, when, who.
2. They open a hit's record and its J1.

**Result.** The records that **became** that value, exactly, and that they may see.

**If, and else.**

| What is different                                         | Answer                                   | What they see                                        | What next                                        |
| --------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------- | ------------------------------------------------ |
| Without `history:search` (every role of a fresh instance) | 403 `auth.you_do_not_have_permission_to` | No screen                                            | A holder of `instance:manage` grants it          |
| Records of another organisation                           | 200, left out                            | Nothing they may not see                             | —                                                |
| A field with no recorded values, excluded or invented     | 400 `history.field_values_not_recorded`  | One answer for the three                             | On purpose: it must not tell which columns exist |
| Half a value, other case                                  | 200, empty                               | Exact match only                                     | Type it whole, as stored                         |
| They ask what it was **before**                           | —                                        | Only what it became is searched                      | —                                                |
| More than 2000 candidates                                 | 200                                      | The newest 2000 were looked at; only the log says so | Narrow                                           |
| Nothing                                                   | 200, empty                               | Nothing they may see                                 | —                                                |

**What else changes.** An audit row `history.searched` with the field and **not** the value: the search is itself on record.

**Order and time.** Now. **Can it be taken back.** The audit row stays.

## Seen as a product

1. **Fixed (F-035):** a restore of a setting goes through the settings service, so it is asked what an edit is asked (`src/services/history/restore.service.ts`, `restoreSettingForAdmin`).
2. **Fixed (F-036):** a restore refuses a value the history cut (`history.value_truncated`) and the batch of a creation (`history.creation_not_restorable`) in `src/services/history/restore.service.ts`.
3. **Fixed (F-037):** one `visibleTargetIds` (`src/services/history/visibility.ts`) answers for the read and for the search, and it has an answer for `claim_item` and `subscription` through their organisation.
4. **Fixed (F-038):** the capture withholds the value of a secret setting (`withheldFor` in `src/services/history/registry.ts`), and `scrubSecretSettingHistory` (`src/services/history/scrub-secrets.ts`) empties the rows written before.
5. **Fixed (F-039):** a restore writes the audit row `history.restore`: who, which change, which fields, never the values.
6. **Fixed (F-232):** `assertMayGrant` (`src/services/authz/guards.ts`) lets the holder of `instance:manage` grant a capability of `UNASSIGNED_BY_DEFAULT`, `history:search` among them.
7. A deleted setting's history exists and cannot be opened (checked), which is when it is wanted most.
8. The two ids of a grant are joined by a colon, and a capability has a colon in it: a panel must build `role:users:manage`
   without splitting (checked).

Open questions: which fields of a person may be searched by value, and by whom?

## Operations told here

| Operation                                             | Journey | Scenario document                                                                                     |
| ----------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------- |
| `GET /admin/history/{targetType}/{targetId}`          | J1      | [scenario](../../endpoints/scenarios/admin-history/GET_admin_history_targetType_targetId.md)          |
| `POST /admin/history/{targetType}/{targetId}/restore` | J2      | [scenario](../../endpoints/scenarios/admin-history/POST_admin_history_targetType_targetId_restore.md) |
| `POST /admin/history/search`                          | J3      | [scenario](../../endpoints/scenarios/admin-history/POST_admin_history_search.md)                      |
