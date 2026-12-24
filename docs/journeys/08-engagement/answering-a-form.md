# Answering a form

A visitor fills in a form the instance published, perhaps with files, and is thanked by mail. With or
without an account: an account only supplies the contact address and links the answer to the person.

## Who, and what must be true first

- **Anybody.** No session needed; one is used when present.
- **The switch `forms`** is on and the form is PUBLISHED. A draft, a retired and an unknown form are one
  answer: 404 `form.form_not_found`. With a storefront key, so is another organisation's form.
- **A way to answer the sender**: an email address (the account's, or the first answered question of
  type `EMAIL`) or a phone number (the first answered question of type `PHONE`, or the account's). A
  shop whose visitors have only a phone asks for that alone.
- **For files**, the upload policy of the question, otherwise `form_file`, which the seed makes
  private: the file goes to the instance's private storage location and the public `/media/{id}` answers
  404 for it.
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
  S -->|"400 no email and no phone"| E["Only a form with an email or phone question, or an account with one, helps"]
  S -->|"201"| L["Lead stored"]
  L --> A["Thank-you mail, only to a signed-in verified address"]
  L --> M["Mail to the people of the form"]
  L --> EV["Event for other systems"]
```

## Journeys

### J1. Ask for a quotation with a drawing attached

**Where they are.** On a page that shows the form.

1. The page loads the form → `GET /forms/{slug}` with the reader's language → title, description,
   `honeypotKey`, and `fields` in order: key, label, type, required, placeholder, help, choices,
   lengths, `visibleWhen`. Title, description, each label, help text and choice label are in the
   requested language (else the default, else the base); a choice's `value` and a label the form
   overrides are as stored. Good for a minute in a cache, per language.
2. The client draws the questions, hides those whose `visibleWhen` is not met, and draws the trap
   where no person sees it.
3. Choose the drawing → `POST /forms/{slug}/upload/{fieldKey}` (multipart, one file) →
   `{assetId, kind, isPrivate, url}`. The file is private (the `form_file` rule) and tied to this form,
   this question and this uploader, so `isPrivate` is true and `url` is null (#178): nobody opens it
   from the form, an operator opens it from the submission.
4. Send → `POST /forms/{slug}/submissions` with `{values: {name, email, message, drawing: assetId}}` →
   201 `{id, message}`.
5. Mails leave: the lead to the form's people and, only when the sender is signed in with a verified
   address, the thank-you to that address in the reader's language. A guest is thanked on the page only.

**Result.** A lead with status NEW, unread, holding the answers **with the labels as they were**, the
contact name, address and phone, the language it was written in, and the file's id, which is now
spent.

**If, and else.**

| What is different                                      | Answer                                                    | What the visitor sees                                              | What they can do next                             |
| ------------------------------------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------- |
| Closed while typing                                    | 404 `form.form_not_found`                                 | The form is gone, with what they typed                             | Nothing (**dead end**)                            |
| A required answer missing, too long, not a choice      | 422 `validation.failed`, one message per key              | The messages, in the request's language                            | Repair                                            |
| An answer to a question their other answers hide       | 422, `field.hidden_not_writable` on that key              | A message about a question they cannot see                         | The client must drop it before sending            |
| A key the form does not have                           | 201                                                       | Ignored                                                            | —                                                 |
| No email and no phone question, guest                  | 400 `form.contact_required`                               | An email or a phone is needed, and there is nowhere to type either | Nothing (**dead end**)                            |
| Only a phone answered, or an account with only a phone | 201; the lead's email is null, its phone set              | Thanked on the page                                                | An operator calls back: a reply cannot be emailed |
| Signed in and types another address                    | 201                                                       | The thank-you goes to the account's address                        | Sign out                                          |
| A guest, or an account whose address is unproved       | 201                                                       | Thanked on the page; no thank-you mail                             | —                                                 |
| A person fills the trap (an auto-fill)                 | 201 `{id, message}`, `id` random of a real shape          | Thanked; nothing arrived anywhere                                  | Nothing (**dead end**)                            |
| Pressed twice, no file                                 | 201 twice                                                 | Two leads, two mails                                               | —                                                 |
| Pressed twice, with a file                             | 201, then 422 on the file                                 | "Please re-upload", after it succeeded                             | Ignore                                            |
| Uploads the same file again for a second request       | 422 at the send                                           | The same bytes lead back to the spent upload                       | Change the file (**dead end** for most people)    |
| Uploaded as a guest, then signed in                    | 422 on the file                                           | "Please re-upload"                                                 | Upload again                                      |
| Wrong kind or too big                                  | 415, 413 `media.file_too_large`, 422 of the policy        | The limit                                                          | Another file                                      |
| Not multipart                                          | 400 `media.expected_multipart`                            | A fault of the client                                              | —                                                 |
| The question is not a file question                    | 400 `form.this_form_has_no_such_file`                     | A fault of the client                                              | Reload the form                                   |
| More than 10 sends, or 20 uploads, in 10 minutes       | 429                                                       | Slow down; an office behind one address shares the limit           | Wait                                              |
| Refusals from one address trip the abuse counter       | 429 (`engagement.form_submission`, `media.public_upload`) | Slow down                                                          | Wait                                              |
| The private file would go to a public location         | 409 `media.private_on_public_location`                    | A fault of the instance's storage set-up (_unverified_)            | Tell the operator                                 |

**What else changes.** The event `engagement.form.submitted` leaves with the lead, in one transaction,
for [messaging](../14-messaging/README.md) and webhooks, and so does the kernel's `kernel.form.submitted`.
Where the helpdesk runs and the form's organisation names the form in `helpdesk_intake_forms`, the
lead also becomes a helpdesk ticket in that organisation, after the answer and in the background
(#182 C7): one conversation per submission, its first message the answers, the requester the
visitor's account when signed in and otherwise the address they gave; a guest who gave only a phone
opens no ticket, and the lead stays in the inbox. The visitor is told nothing
of it here; an operator answers on the ticket. If the ticket cannot be opened, the lead still
stands and the ticket is tried again. The network address and browser are stored and no panel
screen shows them.

**Order and time.** Lead and event together; then the files are marked spent; then the mails. A failure
after the lead answers an error although the lead exists, and pressing again makes a second.

**Can it be taken back.** No. A visitor has no list of what they sent, not even signed in; the
[data copy](../02-people/privacy-and-retention.md) has it. Erasing the account removes the personal
parts of the lead and leaves the lead. A guest's lead is the account's by its verified address, or,
when it gave only a phone, by the account's verified phone; an unverified one claims nothing. The
erasure reads it the same way as the copy: it now matches guest records by verified contact only.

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

1. **Fixed (F-623):** `submitForm` passes the request's locale to `validateSubmission`, which words
   each field message in it (`src/services/form/validation.ts`, `src/services/form/form-submission.service.ts`).
   **Found:** the thanks returned in the body (`ACK_MESSAGE`) and the greeting and fallback texts of the
   thank-you mail are still English constants [src/services/form/form-submission.service.ts:62 and :289–307].
2. **Fixed (F-624):** a filled trap answers 201 with `plausibleSubmissionId()`, a random id of a stored
   one's shape, and the same `message`, and still stores and mails nothing (`src/services/form/form-submission.service.ts`).
3. **Fixed (F-056):** `getPublishedForm` and the submit path find the form with `findPublicForm(slug, storefront)`, which narrows to the storefront's organisation when there is one (src/repositories/form/form.repository.ts).
4. **Fixed (F-059):** the thank-you goes only to a signed-in account's verified address; a guest gets no
   mail and is thanked on the page, so a typed address is never mailed by it
   (`submitForm`, `ackRecipient`, in src/services/form/form-submission.service.ts).
5. Re-sending the same document is refused for ever for the same question, because identical bytes lead
   back to a spent upload. [src/services/form/form-submission.service.ts:254 says so] Read; _unverified_
   by running.
6. No idempotency key, where payment and broadcast calls have one.
7. A form that closes while somebody types should say so (410 with a text), not look like a wrong address.
8. The thank-you mail does not contain what was sent. Is that wanted?
9. Labels and choices are translated since F-431: see [building forms](building-forms.md).

## Operations told here

| Operation                              | Journey | Scenario document                                                              |
| -------------------------------------- | ------- | ------------------------------------------------------------------------------ |
| `GET /forms/{slug}`                    | J1, J2  | [scenario](../../endpoints/scenarios/forms/GET_forms_slug.md)                  |
| `POST /forms/{slug}/upload/{fieldKey}` | J1      | [scenario](../../endpoints/scenarios/forms/POST_forms_slug_upload_fieldKey.md) |
| `POST /forms/{slug}/submissions`       | J1      | [scenario](../../endpoints/scenarios/forms/POST_forms_slug_submissions.md)     |
