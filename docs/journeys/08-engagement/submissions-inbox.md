# Submissions inbox

The panel's list of what came in through forms: read it, sort it along a small pipeline, answer by mail,
take it away as a file. It is an inbox and not a conversation: the sender's answer to an answer arrives
in somebody's mailbox and never here.

## Who, and what must be true first

- **Lead handler** with `submissions.list`, `submissions.view`, `submissions.edit` (read and unread),
  `submissions.process` (status, answer), `submissions.export`. `submissions:manage` gives these.
- **Personal columns in a file** need `submissions.personal.export`, which only `personal_data:export`
  gives. Without it the file comes without them, and without saying no.
- **`ownerId`** is the account that **sent** the lead; whoever may list leads may name any account. Leads
  have no assignee.
- **The switch `forms`.** Off, the inbox answers 404 and old leads are out of reach until it is on.
- **Scope:** always the acting organisation; `:all_orgs` widens nothing here.

## The map

```mermaid
flowchart TD
  M["Mail about a new lead"] --> L["List"]
  B["Menu badge: unread"] --> L
  L --> O["One lead"]
  O -->|"mark read or unread"| L
  O -->|"status"| P["NEW, IN_PROGRESS, CLOSED, ARCHIVED"]
  O -->|"answer"| R["Mail to the sender, marked read"]
  R --> DS["queued, then delivered or failed"]
  R -->|"the sender answers"| OUT["A mailbox outside the system"]
  L --> X["A form's leads as a file"]
```

## Journeys

### J1. Work through the new leads

**Where they are.** The panel's menu shows a number beside "Leads".

1. `GET /admin/submissions/?isRead=false&status=NEW&page=1` → rows with the form, contact name, email,
   phone, status, read flag, date. More filters: `formSlug`, `q` (name, email, phone), dates, `ownerId`,
   `sort` (`createdAt`, `status`).
2. Open one → `GET /admin/submissions/{id}` → every answer with the label the visitor saw, the account
   if there was one, and the answers sent so far with their delivery.
3. The screen marks it read itself; opening does not → `PATCH /admin/submissions/{id}` with
   `{isRead: true}` → 200.
4. Take it → `PATCH /admin/submissions/{id}/status` with `{status: "IN_PROGRESS"}` → 200.
5. Done with → the same with `CLOSED`, or `ARCHIVED`.

**Result.** The badge counts unread; the board counts statuses; the two never touch each other.

**If, and else.**

| What is different                                | Answer                                                                    | What the operator sees                                                      | What they can do next                            |
| ------------------------------------------------ | ------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------ |
| A form slug that does not exist, or is another's | 404 `form.form_not_found`                                                 | No such form here                                                           | Choose from the list of forms                    |
| A form of their own with no leads                | 200, empty                                                                | No leads yet                                                                | —                                                |
| Another organisation's lead                      | 404 `form.submission_not_found`                                           | Not there                                                                   | Reload                                           |
| An answer is a file                              | 200                                                                       | The file's name, type, size and a link that opens it                        | Open it                                          |
| The attached file is gone                        | 200, `file: null`                                                         | The answer without a file                                                   | —                                                |
| Two operators take it                            | 200, 200                                                                  | Both think it is theirs: nobody is assigned by a status                     | Agree outside                                    |
| `ownerId` of one sender                          | 200                                                                       | The leads that account sent                                                 | —                                                |
| The sender erased the account                    | 200                                                                       | The lead without personal parts                                             | Nothing to answer to                             |
| The sender gave only a phone                     | 200, `contactEmail: null`, `contactPhone` set, in the list and the detail | The phone where the email would be; the global search finds it by the phone | Call or message them (J2 cannot mail)            |
| Twenty to close                                  | —                                                                         | Select and use the bulk actions                                             | [Bulk actions](../03-governance/bulk-actions.md) |

**What else changes.** A status writes audit `SubmissionStatusChange` with from and to, read under a lock
on the row. Read and unread write none. The bulk form writes one summary with the ids and the failures
and without the earlier states [src/services/admin/bulk.service.ts:154].

**Order and time.** Last one wins.

**Can it be taken back.** Any status to any other; read to unread.

**A file the person attached.** `GET /admin/submissions/{id}/files/{assetId}` downloads it as an
attachment, private upload policy or not. Each request checks the session, `submissions.view`, the
submission's organisation, that the file is one of this submission's answers and that the scan has
cleared it; anything else is 404 `form.submission_file_not_found`. The lead says beforehand what the scan
found (`file.scan.status`, #349): offer the download for `CLEAN` and `SKIPPED`, and say "being checked", "a
virus was found" or "the check failed" for the rest. Each download is in the audit log
as `form_submission.file_downloaded` with the asset id; when that row cannot be written the answer is 503
`form.submission_file_not_recorded` and none of the file: say so, with "Try again".

### J2. Answer the person

**Where they are.** In one lead.

1. Write (1 to 5 000 characters), send → `POST /admin/submissions/{id}/replies` with `{body}` → the lead
   with the new answer, `deliveryState` queued.
2. Reload later → `GET /admin/submissions/{id}` → delivered with a time, or failed with an error.

**Result.** The sender has a mail. The lead is read. The status is as it was.

**If, and else.**

| What is different                  | Answer                          | What the operator sees                                                                                                      | What they can do next                  |
| ---------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Pressed twice                      | Success twice                   | Two answers, two mails                                                                                                      | Apologise                              |
| The sender gave only a phone       | 409 `form.reply_needs_an_email` | Nothing kept, nothing mailed: there is no address                                                                           | Call or message the sender             |
| The address bounces                | Success, later `failed`         | Only when the lead is opened again; nothing raises it                                                                       | Phone, if a phone was given            |
| The person was erased              | Success                         | Queued, to an address that is not one                                                                                       | Nothing                                |
| Several paragraphs                 | Success                         | Fine here; in the mail the lines run together                                                                               | Short text                             |
| A lead written in another language | Success                         | The mail is sent in the language the lead was written in; a lead from before that was stored has none, and gets the default | —                                      |
| The text is wrong                  | —                               | No edit and no withdrawal                                                                                                   | Another answer                         |
| Mail is off                        | Success                         | Delivery says skipped or failed, per channel                                                                                | [Messaging](../14-messaging/README.md) |

**What else changes.** The answer's author and their email are shown to colleagues. No audit row; the
answer itself is the record.

**Order and time.** The answer is stored first, so it is never lost; then the mail is queued, then the
answer is stamped. Delivery is read back from the mail's own record, which lives 90 days.

**Can it be taken back.** No.

### J3. Take a form's leads away as a file

**Where they are.** On the form, "Export".

1. `GET /admin/forms/{id}/submissions/export` → within three seconds 200 and a CSV; otherwise 202 with
   `{job}`.
2. With 202, ask for the job until it is done, and download it: `GET /admin/exports/jobs/{id}`, told in
   `15-data-support`.

**Result.** One row per lead: contact columns, one column per question of today, and one per question
that old leads answered and the form no longer has.

**If, and else.**

| What is different                 | Answer                                 | What the operator sees                         | What they can do next          |
| --------------------------------- | -------------------------------------- | ---------------------------------------------- | ------------------------------ |
| No right to personal columns      | 200                                    | A smaller file, without a word                 | Ask for `personal_data:export` |
| The form is another's             | 404 `form.form_not_found`              | Not there                                      | —                              |
| Writing the file failed           | 500 `transfer.inline_export_failed`    | Try again                                      | Try again                      |
| It cannot be recorded who took it | 503 `transfer.download_not_recorded`   | No file                                        | Try again                      |
| Somebody cancelled the job        | 409 `transfer.inline_export_cancelled` | Cancelled                                      | Start again                    |
| An answer begins with `=`         | 200                                    | Guarded, so that a spreadsheet does not run it | —                              |
| A question's key was renamed      | 200                                    | Two columns for one question                   | Join by hand                   |
| A lead that gave only a phone     | 200                                    | Its Email cell empty, its Phone set            | —                              |

**What else changes.** The export job is recorded with a fixed reason, because this older address asks
for none.

**Order and time.** Only what exists when the job runs; no filter by status or date.

**Can it be taken back.** The file is out.

## Seen as a product

1. **Fixed (F-222):** the lead's detail names each file a visitor attached (`file`: `name`, `mimeType`,
   `sizeBytes`, `downloadUrl`), and `GET /admin/submissions/{id}/files/{assetId}` opens it as a forced
   download, checked on every call (session, `submissions.view`, the lead's organisation, and that the file
   is one of this lead's own answers) and recorded as `form_submission.file_downloaded`. The upload policy
   `form_file` is private by default, so the public proxy does not serve these files. Policies and files
   that already exist keep their setting (see the options in `docs/api-versioning.md`).
   [src/services/form/form-submission-admin.service.ts `openSubmissionFile`]
2. **Fixed (F-448):** a submission stores the language it was written in (`form_submissions.locale`, null
   on older rows), and `replyToSubmission` sends the answer in it (src/services/form/form-submission-admin.service.ts).
3. **Fixed (F-449):** `formSlug` is resolved inside the acting organisation first
   (`findFormBySlugForOrg`): an unknown slug and another organisation's form are 404 `form.form_not_found`,
   and only a form of one's own with no leads is an empty page (src/services/form/form-submission-admin.service.ts).
4. **Fixed (F-626):** a line break typed in an answer is a `<br>` in the mail's HTML part, after escaping,
   for every template (src/services/notifications/render/interpolate.ts; render.test.ts holds it).
5. **Fixed (F-450):** `ownerId` is the sender and is free to name any account for whoever may list leads
   (`freeToNameOthers: ["ownerId"]`); there is no assignee
   (src/routes/admin/submissions.routes.ts, src/models/form/form-submission.schemas.ts).
6. Marking read is one flag for the whole team: one person's read clears everybody's badge.
7. No deletion, not even of obvious junk: forms have neither a spam screen nor a trash. `submissions.trash`
   exists as a permission without an operation.
8. Should a failed answer come back as work (unread again, a notification)?
9. Address and browser are kept without a screen that uses them. Then why keep them?

## Operations told here

| Operation                                     | Journey | Scenario document                                                                                 |
| --------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------- |
| `GET /admin/submissions/`                     | J1      | [scenario](../../endpoints/scenarios/admin-submissions/GET_admin_submissions.md)                  |
| `GET /admin/submissions/{id}`                 | J1, J2  | [scenario](../../endpoints/scenarios/admin-submissions/GET_admin_submissions_id.md)               |
| `PATCH /admin/submissions/{id}`               | J1      | [scenario](../../endpoints/scenarios/admin-submissions/PATCH_admin_submissions_id.md)             |
| `PATCH /admin/submissions/{id}/status`        | J1      | [scenario](../../endpoints/scenarios/admin-submissions/PATCH_admin_submissions_id_status.md)      |
| `POST /admin/submissions/{id}/replies`        | J2      | [scenario](../../endpoints/scenarios/admin-submissions/POST_admin_submissions_id_replies.md)      |
| `GET /admin/submissions/{id}/files/{assetId}` | J1      | [scenario](../../endpoints/scenarios/admin-submissions/GET_admin_submissions_id_files_assetId.md) |
| `GET /admin/forms/{id}/submissions/export`    | J3      | [scenario](../../endpoints/scenarios/admin-forms/GET_admin_forms_id_submissions_export.md)        |
