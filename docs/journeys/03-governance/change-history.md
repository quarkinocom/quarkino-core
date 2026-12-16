# Change history

The audit log says that somebody changed a thing; the history says which field, from what, to what. It hangs on
records as a panel. Three things can be done with it: read it, search all of it for a value, and, for a setting, put an old value back.

## Who, and what must be true first

| Target                       | Who may read                      | What is recorded                                                      | Restorable |
| ---------------------------- | --------------------------------- | --------------------------------------------------------------------- | ---------- |
| `user`                       | `users:manage`                    | Locale, status and role by value; other fields only that they changed | no         |
| `role_assignment`            | `users:manage`                    | Who, which role. Target id is `user:role`                             | no         |
| `role_capability`            | `users:manage`                    | Role and capability. Target id is `role:capability`                   | no         |
| `setting`                    | `settings:manage`                 | Value, group, label, whether public                                   | **yes**    |
| `order`, `entry`             | `orders:manage`, `content:manage` | Declared by their modules                                             | no         |
| `claim_item`, `subscription` | Declared by commerce              | Declared by commerce                                                  | no         |

- Searching needs `history:search` **and** the target's own capability. `history:search` is delivered to no role, and no operator can
  grant it ([roles](roles.md), Found 3).
- A value longer than 2000 characters is cut, and marked `truncated`. A field may be recorded as changed with no values
  (`valuesRecorded: false`).
- Changes made in one request are one batch. `actorKind` is `ADMIN`, `CUSTOMER`, `SYSTEM` or `IMPERSONATED`.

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
  Q -->|"403: nobody holds history:search"| N3["Dead end on a default instance"]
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

| What is different                                | Answer                            | What they see                                       | What next                                                                                          |
| ------------------------------------------------ | --------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Not a setting                                    | 409 `history.not_restorable`      | No button                                           | Change it on its own screen                                                                        |
| The batch is not of this key                     | 404 `history.batch_not_found`     | Reload                                              | —                                                                                                  |
| Only fields that are not in it                   | 409 `history.nothing_to_restore`  | —                                                   | The narrower `history.field_not_in_batch` comes only when one named field matches and one does not |
| Values withheld                                  | 409 `history.values_not_recorded` | No button                                           | —                                                                                                  |
| The setting was deleted                          | 404 `history.target_not_found`    | **Dead end**: a deletion cannot be undone from here | Make it again with its key (04-instance)                                                           |
| The batch is its creation                        | 200                               | The setting becomes empty                           | Do not offer it on the first batch                                                                 |
| The old value was cut at 2000 characters         | 200                               | A setting with half a value                         | See Found 2; hide the button when `truncated`                                                      |
| The old value is a text that looks like a number | 200                               | A number                                            | Known, accepted in the code                                                                        |
| Someone saved a newer value a minute ago         | 200                               | Theirs is gone                                      | It is in the history: put that one back                                                            |
| Second click                                     | 200                               | Nothing changes; perhaps no new line                | —                                                                                                  |
| An option list lost that value since             | 200                               | A value the form does not offer                     | See Found 1                                                                                        |

**What else changes.** The settings caches and the pages that baked the value in are dropped, for its group now and its group
before. A history line. **No audit row.** What a setting's change sets in motion elsewhere (04-instance) other than caches:
`_unverified_` that all of it follows a restore.

**Order and time.** Last writer wins.

**Can it be taken back.** By restoring the batch the restore made.

### J3. Find where a value came in

**Where they are.** Somebody has a value in hand, "who was moved to this status", "which setting was ever set to this host".

1. → `POST /admin/history/search` with `targetType`, `field`, `value`, page → hits: record, field, old, new, when, who.
2. They open a hit's record and its J1.

**Result.** The records that **became** that value, exactly, and that they may see.

**If, and else.**

| What is different                                     | Answer                                   | What they see                                        | What next                                        |
| ----------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------- | ------------------------------------------------ |
| Any operator of a default instance                    | 403 `auth.you_do_not_have_permission_to` | A screen nobody can use: **dead end**                | Nobody can grant it through the API              |
| A field with no recorded values, excluded or invented | 400 `history.field_values_not_recorded`  | One answer for the three                             | On purpose: it must not tell which columns exist |
| Half a value, other case                              | 200, empty                               | Exact match only                                     | Type it whole, as stored                         |
| They ask what it was **before**                       | —                                        | Only what it became is searched                      | —                                                |
| More than 2000 candidates                             | 200                                      | The newest 2000 were looked at; only the log says so | Narrow                                           |
| Nothing                                               | 200, empty                               | Nothing they may see                                 | —                                                |

**What else changes.** An audit row `history.searched` with the field and **not** the value: the search is itself on record.

**Order and time.** Now. **Can it be taken back.** The audit row stays.

## Seen as a product

1. **Found (checked):** src/services/history/restore.service.ts:73 and :115 — a restore asks `settings:manage` and writes the row. The settings
   service asks more: a group's own capability (src/services/settings/setting-groups.ts:28 — `instance` needs `instance:manage`, `locales`
   needs `locales:manage`), whether the key may be published (src/services/settings/settings.service.ts:459), and the value's own rules. A
   super admin, whom the settings screen refuses those groups, can read their history and put old values of them back; a restore of
   `isPublic` can publish a secret setting again if it ever was.
2. **Found (checked):** src/services/history/restore.service.ts:104 — `truncated` is not asked, so a value cut at 2000 characters is written back cut.
   A batch of a creation writes null.
3. **Found (checked):** src/services/history/history.service.ts:59-105 and src/services/history/history-search.ts:183 — `claim_item` and `subscription` are
   tracked and have no arm in the visibility check: any id answers, and the search returns them unfiltered. Both belong to
   organisations through their parents, so an operator acting in one reads another's.
4. **Found (checked):** src/services/history/registry.ts:207 — a setting's value is recorded in full with no exception for secret keys
   (src/services/settings/secret-settings.ts). What is written since values are encrypted is ciphertext; a secret saved before that stands in
   the history as it was typed, or is recorded as the old value at the next save, and `settings:manage` reads it.
5. **Found (checked):** src/services/history/restore.service.ts:67 — no audit row for a restore, unlike the save it repeats.
6. **Found (checked):** src/services/authz/capabilities.ts:474 — `history:search` can be given to nobody (see [roles](roles.md)).
7. A deleted setting's history exists and cannot be opened (checked), which is when it is wanted most.
8. The two ids of a grant are joined by a colon, and a capability has a colon in it: a panel must build `role:users:manage`
   without splitting (checked).

Open questions: should a restore go through the settings service? Which fields of a person may be searched by value, and by whom?

## Operations told here

| Operation                                             | Journey | Scenario document                                                                                     |
| ----------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------- |
| `GET /admin/history/{targetType}/{targetId}`          | J1      | [scenario](../../endpoints/scenarios/admin-history/GET_admin_history_targetType_targetId.md)          |
| `POST /admin/history/{targetType}/{targetId}/restore` | J2      | [scenario](../../endpoints/scenarios/admin-history/POST_admin_history_targetType_targetId_restore.md) |
| `POST /admin/history/search`                          | J3      | [scenario](../../endpoints/scenarios/admin-history/POST_admin_history_search.md)                      |
