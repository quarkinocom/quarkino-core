# The system's messages

The sentences the system says by itself: a refusal at checkout, the subject of an e-mail, a label in
the panel. They come with the build, in English and Persian and in every language the deployment
adds. An operator who wants one to say something else, because it reads badly in their shop or uses
a word their customers do not, opens the messages screen, finds the sentence, and writes their own.
Decided in [D-012](../../decisions/D-012-locales-and-message-overrides.md), decisions C and E.

## Who, and what must be true first

- **An operator with `messages:manage`**, which the developer and the super-admin hold by default
  (`system.messages`). Fixing a sentence is an operator's job; adding a language is not
  ([languages](languages.md), the developer tier). The caller must speak for the instance: an
  operator acting inside one organisation is refused with 403 `message_override.instance_only`,
  whatever their role there grants [src/controllers/i18n/admin-messages.controller.ts].
- **The sentence exists in English**: only a key of the composed `en` baseline can be overridden,
  in a language the build knows. A language that is known and not enabled is allowed, so a
  translation can be prepared before it is switched on.
- **The storage** is one `message_overrides` row per language and key, at instance scope. No
  feature switch.

## The map

```mermaid
flowchart TD
  L["GET /admin/i18n/messages?locale=fa&q=…"] --> SEE["The sentence: en base, base here, override, what readers see, placeholders, state"]
  SEE --> PICK{"do what"}
  PICK -->|"write my own"| PUT["PUT /admin/i18n/messages/fa/{key} {message}"]
  PICK -->|"go back to the system's"| DEL["DELETE /admin/i18n/messages/fa/{key}"]
  PUT -->|"a placeholder lost or added"| R1["422 message_override.placeholders"]
  PUT -->|"markup"| R2["422 message_override.markup"]
  PUT -->|"5,000 already"| R3["422 message_override.limit"]
  PUT -->|"200"| DONE["Stored, audited, recorded; this process answers with it now, the others within 2 s"]
  DEL -->|"200"| BASE["The base answers again; the text stays in the history"]
  BASE --> HIS["POST /admin/history/message_override/fa:{key}/restore puts it back"]
  UP["An upgrade changes a base or removes a key"] --> ST["outdated / orphaned / invalid, counted at the list's head and by quarkino doctor"]
  ST --> SEE
```

## Journeys

### J1. An operator finds the sentence a customer complained about

**Where they are.** System → Messages, in Persian.

1. They type the words they saw → `GET /admin/i18n/messages?locale=fa&q=سبد` → 200, a page of rows
   (`total`, `page`, `pageSize`), each with `key`, `unit`, `english`, `base` (the Persian text, or
   null when Persian has none and falls back), `effective` (what a Persian reader is answered now),
   `override` (with `updatedBy`), `placeholders` and `state`.
2. The list's head shows `summary`: how many overrides the instance holds in every language, and how
   many are outdated, orphaned or invalid.

**Result.** Nothing changes.

**If, and else.**

| What is different                  | Answer                                | What they see                   | What next                                      |
| ---------------------------------- | ------------------------------------- | ------------------------------- | ---------------------------------------------- |
| Only the overridden ones           | `state=overridden`                    | The instance's sound overrides  | —                                              |
| One module's sentences             | `unit=commerce`                       | The keys that module owns       | —                                              |
| A language the build does not know | 422 `message_override.unknown_locale` | —                               | Add it ([adding a language](../../locales.md)) |
| No language                        | 400 `REQUEST_VALIDATION`              | —                               | —                                              |
| Without `messages:manage`          | 403 `FORBIDDEN`                       | The screen is not in their menu | Ask an administrator                           |
| Acting inside an organisation      | 403 `message_override.instance_only`  | —                               | Switch to the instance                         |

**What else changes.** Nothing. **Order and time.** The list is read live. **Can it be taken back.**
Not applicable.

### J2. An operator rewrites it

**Where they are.** The row of `cart.piece_already_in_cart`, Persian.

1. The editor shows the English (what the sentence must mean), the current Persian, and the
   placeholders it must keep. They write their sentence and save →
   `PUT /admin/i18n/messages/fa/cart.piece_already_in_cart` `{ "message": "…" }` → 200 with the row, now
   `overridden`.

**Result.** One row, with the SHA-256 of the Persian base it replaced; one `message_override.set`
audit row with the text before and after; one history record. Every Persian reader is answered with
it: at once by the process that saved it, within two seconds by every other API and worker process
(each reads a Redis stamp every 2 s), and within thirty if that stamp was lost (each compares the
rows every 30 s). An e-mail rendered after that says it too.

**If, and else.**

| What is different                                                                                        | Answer                                    | What they see                           | What next                                                          |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------- | --------------------------------------- | ------------------------------------------------------------------ |
| A placeholder missing, added or renamed (against the English and the base here)                          | 422 `message_override.placeholders`       | "It must carry exactly: min. It has: —" | Put the placeholder back                                           |
| The same placeholders in another order, or repeated, or the base here's own set (Persian drops `{noun}`) | 200                                       | —                                       | —                                                                  |
| `<` or `>` the base does not have                                                                        | 422 `message_override.markup`             | —                                       | Write it as text                                                   |
| Blank                                                                                                    | 422 `message_override.blank`              | —                                       | —                                                                  |
| Over 1,000 characters, spaces at the ends counted                                                        | 400, on `message`                         | The field's own limit                   | The form can stop there: `maxLength` is in the document            |
| A key the system does not have                                                                           | 422 `message_override.unknown_key`        | —                                       | —                                                                  |
| 5,000 overrides already                                                                                  | 422 `message_override.limit`              | —                                       | Remove one; a directory file is how a whole language is translated |
| The same text again                                                                                      | 200, nothing written                      | —                                       | —                                                                  |

**What else changes.** The stamp `i18n:v1:overrides:version` moves. **Order and time.** Last write
wins. **Can it be taken back.** Yes: J3, and the history keeps every earlier text.

### J3. An operator goes back to the system's sentence, and changes their mind

1. They choose "Use the system's" → `DELETE /admin/i18n/messages/fa/cart.piece_already_in_cart` → 200 with
   the row, now `base`: the Persian base answers again, everywhere, as a save does. One
   `message_override.removed` audit row.
2. The next day they want their sentence back. In the record's history →
   `POST /admin/history/message_override/fa:cart.piece_already_in_cart/restore` with the removal's
   `changeRecordId` → 200: the text is stored again, as a `RESTORE`, held to the same rules as a save.

**If, and else.**

| What is different                                 | Answer                              | What next                       |
| ------------------------------------------------- | ----------------------------------- | ------------------------------- |
| No override to remove                             | 404 `message_override.not_found`    | —                               |
| An orphaned override (its key left in an upgrade) | 200                                 | —                               |
| The restored text's placeholders no longer match  | 409 `history.value_no_longer_valid` | Write it again against the base |
| Acting inside an organisation                     | 403                                 | Switch to the instance          |

### J4. After an upgrade, an operator is told which overrides to look at

1. A release changed the English of a message somebody overrode, removed another, and changed the
   placeholders of a third. Nothing fails at boot.
2. `quarkino doctor` warns: "of 12 overrides: 1 outdated (fa:cart.piece_already_in_cart); 1 orphaned
   (fa:retired.key); 1 invalid (en:order_desk.query_too_short)". The list's head shows the same counts, and
   `state=outdated` lists them.
3. An **outdated** override still answers; the operator checks it still says what the new base
   means and saves it again, which records the new base. An **orphaned** one answers nowhere and is
   removed (J3). An **invalid** one answers nowhere (the base answers) until it is rewritten with the
   new placeholders (J2).

## Seen as a product

1. A language falls back to its regional parent before English (`pt-br` → `pt` → `en`), and an
   override wins at each step. An English override therefore applies wherever English is shown,
   including a language that falls back to it.
2. The pseudo-locale (`en-XA`, not in production) shows the effective English, override included.
3. Overrides are the instance's. Organisation scope is designed for (a reserved column, held null)
   and not built.
4. The list pages by `page` and `pageSize`, as every list here does, rather than by the cursor D-012
   sketched.
5. Plural forms are not expressible yet (D-012 F): an override keeps the base's `{name}`
   placeholders and nothing more.

## Operations told here

| Operation                                    | Journey | Scenario document                                                                             |
| -------------------------------------------- | ------- | --------------------------------------------------------------------------------------------- |
| `GET /admin/i18n/messages`                   | J1, J4  | [scenario](../../endpoints/scenarios/admin-messages/GET_admin_i18n_messages.md)               |
| `GET /admin/i18n/messages/{locale}/{key}`    | J2      | [scenario](../../endpoints/scenarios/admin-messages/GET_admin_i18n_messages_locale_key.md)    |
| `PUT /admin/i18n/messages/{locale}/{key}`    | J2      | [scenario](../../endpoints/scenarios/admin-messages/PUT_admin_i18n_messages_locale_key.md)    |
| `DELETE /admin/i18n/messages/{locale}/{key}` | J3      | [scenario](../../endpoints/scenarios/admin-messages/DELETE_admin_i18n_messages_locale_key.md) |
