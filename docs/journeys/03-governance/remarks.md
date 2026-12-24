# Remarks

Remarks are what colleagues write to each other on a record: "he called, ship on Monday", "@sara look at the second line". They are never
shown to the customer by this surface. They survive the erasure of the customer they talk about, because they are the
office's record of how a case was handled, and that is a reason to be careful what is written in them.

## Who, and what must be true first

- **Operator** who may read the record: `order` needs `orders:manage`, `entry` `content:manage`, `user` `users:manage`, `case` `cases:manage`. There is
  no permission for remarks of their own. Other kinds: 404 `remark.target_not_supported`.
- The record must be there in the acting organisation.
- A mention is `@username`, the operator's username, 2 to 64 of letters, digits, dot, dash, underscore; not inside a word, so an email address
  is not one.
- **A note on a person** (`user`) records the organisation it was written in. An organisation reads and writes its own, about
  its own people; the instance reads all, and a note older than this is the instance's. A mention reaches only somebody who may
  read the note itself ([D-013](../../decisions/D-013-whose-people-an-operator-sees.md)).

## The map

```mermaid
flowchart TD
  L["GET the record's remarks: pinned first"] --> W["POST a remark or a reply"]
  W --> M{"@mention"}
  M -->|"may read the record"| N["Inbox and letter, 140 characters of it"]
  M -->|"may not"| U["mentionsNotDelivered, no reason"]
  M -->|"nobody by that name"| T["Plain text, nothing said"]
  N --> TH["Colleague opens the thread by the reply's id"]
  L --> E["PATCH: words, author only"]
  L --> P["PATCH: pin alone, any reader"]
  L --> D["DELETE: author only, final"]
```

## Journeys

### J1. Leave a note for whoever comes next

**Where they are.** An order, an entry, a person or a case; the _Notes_ panel.

1. → `GET /admin/remarks/{targetType}/{targetId}` (paged) → pinned ones first whatever their age, then newest first or as asked.
2. They type, 5000 characters at most, perhaps with the pin → `POST /admin/remarks/{targetType}/{targetId}` `{ body, parentId?, isPinned? }` → 201
   with the remark and `mentionsNotDelivered`.

**Result.** It stands under their name.

**If, and else.**

| What is different                             | Answer                                   | What they see                       | What next                                                           |
| --------------------------------------------- | ---------------------------------------- | ----------------------------------- | ------------------------------------------------------------------- |
| Nothing yet                                   | 200, empty                               | "No notes"                          | Write one                                                           |
| A kind that keeps none                        | 404 `remark.target_not_supported`        | No panel                            | —                                                                   |
| Without the kind's capability                 | 403 `auth.you_do_not_have_permission_to` | No panel                            | Asked before the record is looked up                                |
| The record is gone, or another organisation's | 404 `remark.target_not_found`            | —                                   | What they typed should be kept by the panel                         |
| Empty or over 5000                            | 400                                      | The field marked                    | —                                                                   |
| Replying to one that was just deleted         | 404 `remark.parent_not_found`            | —                                   | Offer to post it as a new note                                      |
| Second click, or a retry after a lost answer  | 201                                      | The note twice; mentions told twice | The panel disables the button; on no answer, re-read the list first |
| Persian text with a Latin handle              | 201                                      | Mixed direction                     | Draw the handle as an isolated left-to-right run                    |
| Text that looks like HTML                     | 201                                      | As typed                            | It is stored as text: the panel must escape it                      |

**What else changes.** Nobody is told but those mentioned. No audit row for writing. Nothing on the record itself changes, its
"updated" date included.

**Order and time.** Pinned is the team's choice and stays above any sort.

**Can it be taken back.** J3.

### J2. Call a colleague to it, and be called

**Where they are.** The same box, typing `@`. The panel needs a list of operators with usernames (02-people).

1. The remark is posted as J1; each colleague named who may read the record gets `remark.mention`: author, kind and id of the record, and 140
   characters, by the channels of 14-messaging. Writing one's own name sends nothing. Twice in one note is once.
2. `mentionsNotDelivered: ["sara"]` → the panel says "_sara_ was not told". Never why.
3. The colleague opens the inbox item, which names the **reply** → `GET /admin/remarks/threads/{id}` → the whole thread, oldest first, whichever of
   its remarks was asked for.

**Result.** They are on the same page.

**If, and else.**

| What is different                         | Answer                               | What they see                                                                              | What next                                            |
| ----------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| A name with a typing mistake              | 201, no mention                      | Nothing at all                                                                             | The panel should link only known handles             |
| The colleague lost the right in between   | 403                                  | A note in the inbox that cannot be opened                                                  | Ask                                                  |
| Remark deleted                            | 404 `remark.not_found`               | "That remark does not exist"                                                               | Open the record: the rest of the thread may be there |
| The thread's first note was deleted       | 404 for it; its answers went with it | The whole thread is gone                                                                   | —                                                    |
| Four hundred replies                      | 200, all of them                     | A long answer, no pages                                                                    | —                                                    |
| Acting in an organisation other than root | 201                                  | Told: colleagues who are active members of the record's organisation and may read it there | — (Fixed 2)                                          |
| A blocked, erased or demoted colleague    | 201, the handle is plain text        | Nothing at all                                                                             | — (Fixed 1)                                          |

**What else changes.** Notifications only. The excerpt travels in a letter: it leaves the building.

**Order and time.** One letter per remark and person, however often it is edited.

**Can it be taken back.** The letter cannot.

### J3. Correct it, pin it, withdraw it

**Where they are.** The same panel, the three dots of a note.

1. _Edit_ → `PATCH /admin/remarks/{id}` `{ body }` → 200. Only handles the edit **adds** are told.
2. _Pin_ / _Unpin_ → `PATCH /admin/remarks/{id}` `{ isPinned }` → 200, by anybody who may read the record.
3. _Delete_ → `DELETE /admin/remarks/{id}` → done; every answer under it goes too, at any depth.

**Result.** As said. An edited note shows a later `updatedAt` and not what it said before.

**If, and else.**

| What is different                                                   | Answer                 | What they see                                       | What next                                |
| ------------------------------------------------------------------- | ---------------------- | --------------------------------------------------- | ---------------------------------------- |
| Somebody else's words, or their note to delete                      | 403 `remark.not_yours` | No such menu                                        | Reply with the correction                |
| Words and pin in one body, by a reader                              | 403 `remark.not_yours` | Neither happens                                     | Send the pin alone                       |
| The author has left                                                 | —                      | Nobody may edit or delete it: **dead end**, decided | Reply; unpin                             |
| Pinning also moves `updatedAt` (a column the database layer stamps) | 200                    | It looks edited                                     | Do not draw "edited" from the date alone |
| Gone                                                                | 404 `remark.not_found` | Reload                                              | —                                        |
| Somebody else pinned it at the same moment                          | 200                    | Same end                                            | No second audit row when nothing moved   |

**What else changes.** Pinning and unpinning are audited (`remark.pin`, `remark.unpin`) with the record and the author. Deleting is audited (`remark.delete`) with the record and how many answers went with it; editing is not.

**Order and time.** Last edit wins. **Can it be taken back.** An edit or a deletion: no. A pin: yes.

## Seen as a product

1. **Fixed (F-034):** `resolveMentions` (`src/services/remarks/mentions.ts`) finds only an active, undeleted `ADMIN` account, so a blocked, erased or demoted one is left as plain text.
2. **Fixed (F-034):** `canRead` in `src/services/remarks/mentions.ts` judges the colleague's right in the record's own organisation (`organizationOfTarget`), not the one they would land in by default.
3. Deleting is final. It is audited (`remark.delete`, with the record and how many answers went with it,
   src/services/remarks/remark.service.ts:372), but the words are not kept: an operator can still remove their own words about a
   disputed order, and the log says only that they did (checked).
4. An edit leaves no earlier text (checked).
5. A mistyped mention is silent (checked: decided).
6. Remarks are kept when the customer is erased (checked: comment at src/services/remarks/remark.service.ts:250). The box should say
   "do not write personal details here".
7. No count of notes on a list row (checked): an order with a warning looks like any other.

## Operations told here

| Operation                                     | Journey | Scenario document                                                                             |
| --------------------------------------------- | ------- | --------------------------------------------------------------------------------------------- |
| `GET /admin/remarks/{targetType}/{targetId}`  | J1      | [scenario](../../endpoints/scenarios/admin-remarks/GET_admin_remarks_targetType_targetId.md)  |
| `POST /admin/remarks/{targetType}/{targetId}` | J1      | [scenario](../../endpoints/scenarios/admin-remarks/POST_admin_remarks_targetType_targetId.md) |
| `GET /admin/remarks/threads/{id}`             | J2      | [scenario](../../endpoints/scenarios/admin-remarks/GET_admin_remarks_threads_id.md)           |
| `PATCH /admin/remarks/{id}`                   | J3      | [scenario](../../endpoints/scenarios/admin-remarks/PATCH_admin_remarks_id.md)                 |
| `DELETE /admin/remarks/{id}`                  | J3      | [scenario](../../endpoints/scenarios/admin-remarks/DELETE_admin_remarks_id.md)                |
