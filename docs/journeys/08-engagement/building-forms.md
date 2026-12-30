# Building forms

An operator makes questions once and puts them together into forms: contact, quotation, registration of
interest. The questions are one vocabulary for the whole instance; a form belongs to an organisation and
has an address (its slug), a state, a thank-you message and the people who are told. What visitors then
do is in [answering a form](answering-a-form.md), and what they sent in
[submissions inbox](submissions-inbox.md).

## Who, and what must be true first

- **Form builder** with `forms.list`, `forms.view`, `forms.create`, `forms.edit`, `forms.destroy`;
  `forms:manage` gives all. The same actions cover the questions and the forms.
- **The switch `forms`** is on. Off, both lists answer 404 and nothing is lost.
- **For a file question** an upload policy exists, when one other than the standard `form_file` is wanted.
- **Scope.** A form is read and written inside the acting organisation, another's is 404
  `form.form_not_found`. A question has no organisation: it is the instance's, so creating, editing
  and deleting one needs an operator who speaks for the instance (acting in the root organisation, or
  holding the permission for all organisations); anyone else is 403 `form.questions_are_the_instances`.
  Every builder may read the questions and see which of their own organisation's forms carry one.

## The map

```mermaid
flowchart TD
  F["Questions of the instance"] -->|"chosen by id"| A["Form: draft"]
  A -->|"order, required, label, shown when"| A
  A -->|"status PUBLISHED"| P["Answers at /forms/{slug}"]
  P -->|"DISABLED or DRAFT"| X["404 to the public, leads kept"]
  X --> P
  A -->|"no lead yet"| D["Deleted"]
  P -->|"has leads"| R["Delete refused"]
  F -->|"in a form"| FR["Delete of the question refused"]
  F -->|"which forms carry it"| U["This organisation's forms, with required and order"]
  U --> FR
  P --> CT["Case type that names the slug"]
  P --> SH["Shipping method that names the form"]
```

## Journeys

### J1. Make the questions

**Where they are.** In "Form fields", with the questionnaire on paper.

1. Look whether it exists → `GET /admin/form-fields/?type=EMAIL&page=1` (also `isActive`, `sort`) →
   `{fields, total, page, pageSize}`.
2. Not there: make it → `POST /admin/form-fields/` with `key` (`^[a-z][a-z0-9_]*$`), `label`, `type`,
   and as needed `placeholder`, `helpText`, `options` (`SELECT`, `MULTISELECT`, `RADIO`), `minLength`,
   `maxLength`, `config.uploadPolicyKey` (`FILE` only) → 201.
3. Open one to read it whole → `GET /admin/form-fields/{id}`.
4. Correct it → `PATCH /admin/form-fields/{id}` → 200, and every form of every organisation that uses
   it has changed. Its `key` can change only while no form has it.

**Result.** A question with a key, ready to be chosen.

**If, and else.**

| What is different                                      | Answer                                                   | What the operator sees                                   | What they can do next                      |
| ------------------------------------------------------ | -------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------ |
| The key is taken, perhaps by another organisation      | 409 `form.a_field_with_that_key_already`                 | Taken                                                    | Use that one, or another key               |
| A choice question without choices                      | 422 `content.field_requires_option`, field `options`     | Add choices                                              | Add                                        |
| PATCH sends `type` again, unchanged, without `options` | 422, the same                                            | Confusing: the stored choices are there                  | Send type and options together, or neither |
| The shortest is longer than the longest                | 422 `content.field_length_range_impossible`, both fields | Compared with what is stored, not only with what is sent | Change either                              |
| `config` on something other than a file                | 422 `upload_policy.config_not_supported`                 | Not here                                                 | Send `config: null`                        |
| An upload policy that does not exist                   | 422 naming `uploadPolicyKey`                             | Unknown policy                                           | Choose another                             |
| Type changed to one without choices                    | 200                                                      | The choices are gone                                     | Change back and type them again            |
| Another `key` while a form has the question            | 409 `form.field_key_in_use`                              | The key stays                                            | Change the label, or take it off the forms |
| Not acting for the instance                            | 403 `form.questions_are_the_instances`                   | Not allowed                                              | Ask an instance operator                   |

**What else changes.** Each create and edit writes an audit row with the actor (`form_field.create` with
the key and type, `form_field.update` with the key and the names of the fields sent); the earlier text
is not kept, and no version guards two people. Labels, help and choices can be translated, by an
operator who speaks for the instance (otherwise 403 `translation.rows_are_the_instances`), and the
public form shows them in the reader's language
([translating records](../04-instance/translating-records.md)).

**Order and time.** At once on the next read of every published form (its answer may be cached for a
minute).

**Can it be taken back.** By editing back, from memory.

### J2. Put a form together and open it

**Where they are.** "Forms", new.

1. `POST /admin/forms/` with `slug`, `title`, and `status` left out → 201, a DRAFT.
2. Choose and order the questions → `PATCH /admin/forms/{id}` with the whole
   `fields: [{fieldId, required, sortOrder, labelOverride, visibleWhen: {field, equals}}]`.
3. Say who is told and what the sender reads → the same call with `notifyEmails`, `ackSubject`,
   `ackHeadline`, `ackBody`.
4. Name a trap for robots → `honeypotKey`, a name no question of the form has.
5. Open it → `PATCH /admin/forms/{id}` with `{status: "PUBLISHED"}`.
6. Look at it as a visitor → `GET /forms/{slug}` ([answering a form](answering-a-form.md)).

**Result.** The public address answers. Each later save of `fields` replaces the whole set in one step.

**If, and else.**

| What is different                                     | Answer                                                                               | What the operator sees                                                       | What they can do next |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- | --------------------- |
| The slug is taken, even by a form they cannot see     | 409 `form.a_form_with_that_slug_already`                                             | Taken, and not in the list                                                   | Another slug          |
| A question twice                                      | 422 `form.a_field_can_only_be_added`, `fields`                                       | Once only                                                                    | Remove one            |
| A question deleted meanwhile                          | 422 `form.one_or_more_field_ids_do`                                                  | Does not say which                                                           | Reload the questions  |
| A deactivated question the form does not have yet     | 422 `form.field_inactive` on `fields`                                                | Named by key; one the form already has is kept                               | Choose another        |
| A `fields` entry without `required`                   | 200                                                                                  | `required` is the question's `requiredByDefault`; a sent `required` wins     | —                     |
| A condition names itself, a stranger, or makes a ring | 422 `field.condition_self`, `field.condition_unknown_field`, `field.condition_cycle` | Named under `fields`                                                         | Repair                |
| A wrong address to tell                               | 400 `REQUEST_VALIDATION`, or 422 `form.invalid_email` with the value                 | The bad address                                                              | Repair                |
| No address to tell                                    | 200                                                                                  | The instance's setting for leads is used; if that is empty, nobody is mailed | Fill the setting      |
| Published without one email question                  | 200                                                                                  | Nothing. A visitor without an account email can never send it                | Add one               |
| Published empty                                       | 200                                                                                  | A form with a button                                                         | Add questions         |
| The trap's name is a real question's key              | 422 `form.honeypot_is_a_question` on `honeypotKey`                                   | The clash, counted over the questions the form will have                     | Rename the trap       |

**What else changes.** An audit row per save, with the actor: `form.create` (slug and status), then
`form.update`, or `form.publish` when the status becomes PUBLISHED, with the slug, the names of the
fields sent and, when the status changed, `from` and `to`. No [change history](../03-governance/change-history.md) of the content. Cases use a form by slug in the content type's
configuration, shipping methods by id; both are checked when _they_ are saved, not when the form is
([content types](../05-content-model/content-types.md)).

**Order and time.** Two builders saving: the last whole set wins, silently.

**Can it be taken back.** Back to DRAFT or DISABLED at any moment; the previous set of questions, no.

### J3. Find a form, retire it, remove it

**Where they are.** The campaign is over.

1. `GET /admin/forms/?page=1&sort=…` → the organisation's forms with their questions, and when each was made
   and last changed. `?slug=` finds the one with that slug, exactly.
2. `GET /admin/forms/{id}` → one, with `usedBy`: the content types whose enquiries open with it, and the
   helpdesk's intake when its setting names the form. A page of the storefront that shows it is not known here.
3. Stop collecting → `PATCH /admin/forms/{id}` with `{status: "DISABLED"}`.
4. If nobody ever answered → `DELETE /admin/forms/{id}` → 204.

**Result.** DISABLED keeps the leads and closes the door; the public sees a 404.

**If, and else.**

| What is different             | Answer                          | What the operator sees       | What they can do next |
| ----------------------------- | ------------------------------- | ---------------------------- | --------------------- |
| One lead exists               | 409 `form.form_has_submissions` | Cannot                       | Disable               |
| Foreign or gone               | 404 `form.form_not_found`       | Not there                    | Reload                |
| A visitor sends while closing | their call: 404                 | Their typed answers are lost | —                     |

**What else changes.** An audit row `form.delete` with the slug and the actor. Case and shipping flows
that named the form break without a warning on this screen. The translations stay.

**Order and time.** The form's row is locked, the leads counted and the form deleted in one
transaction: a lead being written at that moment makes the delete answer 409, and a lead that comes
after fails on the missing form instead of being deleted with it.

**Can it be taken back.** A deletion, no. A retirement, yes.

### J4. Remove a question nobody needs

1. `DELETE /admin/form-fields/{id}` → 204 when no form holds it.

**Where they are.** In the question list, tidying.

**Result.** Gone; old leads keep the answer and the label as it was when answered.

**If, and else.**

| What is different        | Answer                     | What the operator sees                                                      | What they can do next                             |
| ------------------------ | -------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------- |
| Some form holds it       | 409 `form.field_in_use`    | Not which. If it is another organisation's form, it can never be found      | Open each form; otherwise leave it (**dead end**) |
| Unknown                  | 404 `form.field_not_found` | Gone                                                                        | Reload                                            |
| Wants to hide it instead | 200 for `isActive: false`  | It can no longer be added to a form; forms that have it keep it and show it | Take it out of each form                          |

**What else changes.** An audit row `form_field.delete` with the key and the actor. **Order and time.** At once.
**Can it be taken back.** Make it again under the same key.

### J5. See which forms carry a question before changing or deleting it

**Where they are.** On one question, about to change its text or type, or after a delete answered 409
`form.field_in_use`.

1. Ask → `GET /admin/form-fields/{id}/forms` (`forms.view`) → `{forms: [{id, slug, title, status,
required, sortOrder}], total}`: the forms of the acting organisation that hold the question, ordered
   by title, at most 200 in `forms`, and `total` the real count. `required` is what that form says,
   which may differ from the question's `requiredByDefault`.
2. Open each one → `GET /admin/forms/{id}` (J3), and take the question out → `PATCH /admin/forms/{id}`
   with the whole `fields` set without it (J2).
3. When `total` is 0 for every organisation, the delete of J4 succeeds.

**Result.** Nothing changes; the operator knows which of their own forms an edit will reach.

**If, and else.**

| What is different                               | Answer                                   | What the operator sees                                                           | What they can do next                          |
| ----------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------- |
| No form of this organisation holds it           | 200, `forms: []`, `total: 0`             | Unused here. Another organisation's forms may still hold it, and are not counted | Delete; a 409 then means another organisation  |
| More than 200 forms                             | 200, 200 in `forms`, the real `total`    | A list cut short, with the number                                                | No page parameter: the rest cannot be listed   |
| Unknown or deleted question                     | 404 `form.field_not_found`               | Gone                                                                             | Reload the questions                           |
| The delete still answers 409 after `total` is 0 | 409 `form.field_in_use` on `DELETE` (J4) | Another organisation's form holds it, and no call names which                    | Ask that organisation's builder (**dead end**) |
| The switch `forms` is off                       | 404, as for the other form routes        | Not there                                                                        | Turn it on                                     |
| Without `forms.view`                            | 403                                      | Not allowed                                                                      | Ask for the permission                         |

**What else changes.** Nothing: a read, not audited.

**Order and time.** The forms and the count are two reads side by side: a form saved in between can
make `total` differ from the list by one. A form added afterwards is not in an answer already shown.

**Can it be taken back.** Nothing to take back.

## Seen as a product

1. **Fixed (F-041):** questions have no organisation, and an edit reaches every organisation's live forms;
   only an operator who speaks for the instance may now create, edit or delete one, anyone else is 403
   `form.questions_are_the_instances`. [src/services/form/form-admin.service.ts
   `assertSpeaksForTheInstance` in `createField`, `editField` and `removeField`] Checked.
2. **Fixed (F-191):** saving a form whose trap (`honeypotKey`) has the key of one of its own questions is
   refused with 422 `form.honeypot_is_a_question`, naming `honeypotKey`. The check looks at the resulting
   form: it runs when the trap is set, when the question set is replaced, and when both change at once.
   [src/services/form/form-admin.service.ts `assertTrapIsNoQuestion`]
3. **Fixed (F-229):** `requiredByDefault` of a question is the `required` of a form assignment that does
   not send one, and a deactivated question cannot be added to a form (422 `form.field_inactive`); one a
   form already has stays when the form is saved. The public form still shows a retired question it
   already has, on purpose (recorded in docs/api-versioning.md, "The content model stops losing data on
   edit") [src/services/form/form-admin.service.ts:400–428].
4. **Fixed (F-192):** deleting a form locks its row, counts the leads and deletes in one transaction. A
   lead being written holds the form, so the delete waits for it, sees it and answers 409
   `form.form_has_submissions`; a lead that comes after the lock fails on the missing form instead of being
   deleted by the cascade. [src/repositories/form/form.repository.ts `deleteFormIfEmpty`]
5. **Fixed (F-193):** the key of a question that any form has cannot change: `PATCH /admin/form-fields/{id}`
   answers 409 `form.field_key_in_use`. Conditions, uploads and export columns are stored under the key, so
   the label is what is changed instead. A question no form has can still be renamed. Answers kept after a
   question was taken off every form are not looked at: nothing reads them by that key again.
6. **Fixed (F-431):** `getPublishedForm` passes each field through `localizeFields`: label, help text and
   choice labels are the requested language's translation (else the default, else the base); a choice's
   `value` and a per-form label override are unchanged (src/services/form/form-public.service.ts).
7. Forms and questions write audit rows that name the fields changed, not their values, and neither
   appears in [change history](../03-governance/change-history.md): an earlier label or set of
   questions cannot be read back.
8. No version on a save that replaces the whole set. Two tabs lose work.
9. The list should say how many leads each form has, and each question in how many forms it sits.
10. No preview of a draft, no copy of a form, no search in either list.
11. Should publishing refuse a form that cannot be sent (no email question, no questions)?

## Operations told here

| Operation                           | Journey | Scenario document                                                                   |
| ----------------------------------- | ------- | ----------------------------------------------------------------------------------- |
| `GET /admin/form-fields/`           | J1      | [scenario](../../endpoints/scenarios/admin-forms/GET_admin_form_fields.md)          |
| `POST /admin/form-fields/`          | J1      | [scenario](../../endpoints/scenarios/admin-forms/POST_admin_form_fields.md)         |
| `GET /admin/form-fields/{id}`       | J1      | [scenario](../../endpoints/scenarios/admin-forms/GET_admin_form_fields_id.md)       |
| `PATCH /admin/form-fields/{id}`     | J1      | [scenario](../../endpoints/scenarios/admin-forms/PATCH_admin_form_fields_id.md)     |
| `DELETE /admin/form-fields/{id}`    | J4      | [scenario](../../endpoints/scenarios/admin-forms/DELETE_admin_form_fields_id.md)    |
| `GET /admin/form-fields/{id}/forms` | J5      | [scenario](../../endpoints/scenarios/admin-forms/GET_admin_form_fields_id_forms.md) |
| `GET /admin/forms/`                 | J3      | [scenario](../../endpoints/scenarios/admin-forms/GET_admin_forms.md)                |
| `POST /admin/forms/`                | J2      | [scenario](../../endpoints/scenarios/admin-forms/POST_admin_forms.md)               |
| `GET /admin/forms/{id}`             | J3      | [scenario](../../endpoints/scenarios/admin-forms/GET_admin_forms_id.md)             |
| `PATCH /admin/forms/{id}`           | J2, J3  | [scenario](../../endpoints/scenarios/admin-forms/PATCH_admin_forms_id.md)           |
| `DELETE /admin/forms/{id}`          | J3      | [scenario](../../endpoints/scenarios/admin-forms/DELETE_admin_forms_id.md)          |
