# Answering a form

A visitor fills in a form the instance published, perhaps with files, and is thanked by mail. With or
without an account: an account only supplies the contact address and links the answer to the person.

## Who, and what must be true first

- **Anybody.** No session needed; one is used when present.
- **The switch `forms`** is on and the form is PUBLISHED. A draft, a retired and an unknown form are one
  answer: 404 `form.form_not_found`.
- **An email address** from somewhere: the account's, or the first answered question of type `EMAIL`.
- **For files**, the upload policy of the question, otherwise `form_file`.
- Case applications use the same forms under other calls; those are told with the cases.

## The map

```mermaid
flowchart TD
  G["GET /forms/{slug}"] --> F["Fill in"]
  F -->|"a file question"| U["Upload, get an asset id"]
  U --> F
  F --> S["Send"]
  S -->|"trap filled"| T["Thanked, nothing stored"]
  S -->|"422"| F
  S -->|"400 no email"| E["Only a form with an email question, or an account with one, helps"]
  S -->|"201"| L["Lead stored"]
  L --> A["Thank-you mail"]
  L --> M["Mail to the people of the form"]
  L --> EV["Event for other systems"]
```

## Journeys

### J1. Ask for a quotation with a drawing attached

**Where they are.** On a page that shows the form.

1. The page loads the form → `GET /forms/{slug}` with the reader's language → title, description,
   `honeypotKey`, and `fields` in order: key, label, type, required, placeholder, help, choices,
   lengths, `visibleWhen`. Good for a minute in a cache, per language.
2. The client draws the questions, hides those whose `visibleWhen` is not met, and draws the trap
   where no person sees it.
3. Choose the drawing → `POST /forms/{slug}/upload/{fieldKey}` (multipart, one file) →
   `{assetId, kind, isPrivate, url}`. The file is private (the `form_file` rule) and tied to this form,
   this question and this uploader, so `isPrivate` is true and `url` is null (#178): nobody opens it
   from the form, an operator opens it from the submission.
4. Send → `POST /forms/{slug}/submissions` with `{values: {name, email, message, drawing: assetId}}` →
   201 `{id, message}`.
5. Two mails leave: the thank-you in the reader's language, and the lead to the form's people.

**Result.** A lead with status NEW, unread, holding the answers **with the labels as they were**, the
contact name, address and phone, and the file's id, which is now spent.

**If, and else.**

| What is different                                 | Answer                                             | What the visitor sees                                    | What they can do next                          |
| ------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------- |
| Closed while typing                               | 404 `form.form_not_found`                          | The form is gone, with what they typed                   | Nothing (**dead end**)                         |
| A required answer missing, too long, not a choice | 422 `validation.failed`, one message per key       | The messages, **always in English**                      | Repair                                         |
| An answer to a question their other answers hide  | 422, `field.hidden_not_writable` on that key       | A message about a question they cannot see               | The client must drop it before sending         |
| A key the form does not have                      | 201                                                | Ignored                                                  | —                                              |
| No email question, guest                          | 400 `form.an_email_address_is_required_to`         | An email is needed, and there is nowhere to type it      | Nothing (**dead end**)                         |
| No email question, account with only a phone      | 400, the same                                      | The same                                                 | Add an email to the account                    |
| Signed in and types another address               | 201                                                | The thank-you goes to the account's address              | Sign out                                       |
| A person fills the trap (an auto-fill)            | 201 `{id: null}`                                   | Thanked; nothing arrived anywhere                        | Nothing (**dead end**)                         |
| Pressed twice, no file                            | 201 twice                                          | Two leads, two mails                                     | —                                              |
| Pressed twice, with a file                        | 201, then 422 on the file                          | "Please re-upload", after it succeeded                   | Ignore                                         |
| Uploads the same file again for a second request  | 422 at the send                                    | The same bytes lead back to the spent upload             | Change the file (**dead end** for most people) |
| Uploaded as a guest, then signed in               | 422 on the file                                    | "Please re-upload"                                       | Upload again                                   |
| Wrong kind or too big                             | 415, 413 `media.file_too_large`, 422 of the policy | The limit                                                | Another file                                   |
| Not multipart                                     | 400 `media.expected_multipart`                     | A fault of the client                                    | —                                              |
| The question is not a file question               | 400 `form.this_form_has_no_such_file`              | A fault of the client                                    | Reload the form                                |
| More than 10 sends, or 20 uploads, in 10 minutes  | 429                                                | Slow down; an office behind one address shares the limit | Wait                                           |

**What else changes.** The event `engagement.form.submitted` leaves with the lead, in one transaction,
for [messaging](../14-messaging/README.md) and webhooks, and so does the kernel's `kernel.form.submitted`.
Where the helpdesk runs and the form's organisation names the form in `helpdesk_intake_forms`, the
lead also becomes a helpdesk ticket in that organisation, after the answer and in the background
(#182 C7): one conversation per submission, its first message the answers, the requester the
visitor's account when signed in and otherwise the address they gave. The visitor is told nothing
of it here; an operator answers on the ticket. If the ticket cannot be opened, the lead still
stands and the ticket is tried again. The network address and browser are stored and no panel
screen shows them.

**Order and time.** Lead and event together; then the files are marked spent; then the mails. A failure
after the lead answers an error although the lead exists, and pressing again makes a second.

**Can it be taken back.** No. A visitor has no list of what they sent, not even signed in; the
[data copy](../02-people/privacy-and-retention.md) has it. Erasing the account removes the personal
parts of the lead and leaves the lead.

### J2. Come back to a half-filled form

**Where they are.** Tomorrow, on another device.

1. `GET /forms/{slug}` again. Nothing was kept on the server: answers live in the browser, files that
   were uploaded and never sent are still stored and cannot be reached.

**Result.** The client may keep a draft locally; a kept `assetId` works while the asset exists and the
same person (the same account, or still a guest) sends it.

**If, and else.**

| What is different               | Answer          | What the visitor sees                        | What they can do next |
| ------------------------------- | --------------- | -------------------------------------------- | --------------------- |
| The operator changed a question | 422 on send     | A message about a question that is not drawn | Reload                |
| Choices were replaced           | 422 on that key | Not a choice                                 | Reload                |

**What else changes.** Nothing. **Order and time.** When unused uploads are cleaned is told with the
media files; _unverified_ here. **Can it be taken back.** Nothing to take back.

## Seen as a product

1. **Found:** field messages are always English: the renderer falls back to the base language and the
   caller passes none. [src/services/fields/render.ts:23 and :40;
   src/services/form/form-submission.service.ts, `validateSubmission`] Checked. The thanks returned
   in the body and the greeting and default text of the mail are English constants too
   [src/services/form/form-submission.service.ts:47 and :272].
2. **Found:** the trap's answer is told apart from a real one: `id: null` against an id, so a robot
   learns it. [src/services/form/form-submission.service.ts:169 and :307] Checked.
3. **Fixed (F-056):** `getPublishedForm` and the submit path find the form with `findPublicForm(slug, storefront)`, which narrows to the storefront's organisation when there is one (src/repositories/form/form.repository.ts).
4. **Found:** anybody can make the instance mail anybody: a guest types a stranger's address and the
   thank-you goes out with the name they typed in its greeting. Ten in ten minutes per address, no
   puzzle, where comments have one. [src/services/form/form-submission.service.ts:271] Checked.
5. Re-sending the same document is refused for ever for the same question, because identical bytes lead
   back to a spent upload. [src/services/form/form-submission.service.ts:254 says so] Read; _unverified_
   by running.
6. No idempotency key, where payment and broadcast calls have one.
7. A form that closes while somebody types should say so (410 with a text), not look like a wrong address.
8. The thank-you mail does not contain what was sent. Is that wanted?
9. Labels and choices stay in the base language: see [building forms](building-forms.md), item 6.

## Operations told here

| Operation                              | Journey | Scenario document                                                              |
| -------------------------------------- | ------- | ------------------------------------------------------------------------------ |
| `GET /forms/{slug}`                    | J1, J2  | [scenario](../../endpoints/scenarios/forms/GET_forms_slug.md)                  |
| `POST /forms/{slug}/upload/{fieldKey}` | J1      | [scenario](../../endpoints/scenarios/forms/POST_forms_slug_upload_fieldKey.md) |
| `POST /forms/{slug}/submissions`       | J1      | [scenario](../../endpoints/scenarios/forms/POST_forms_slug_submissions.md)     |
