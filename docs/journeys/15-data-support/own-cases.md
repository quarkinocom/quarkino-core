# Own cases

A case is one person's application, complaint or request against one published entry: "apply for this programme", "repair this device". The applicant fills in a form, submits, waits, is asked something, answers, and reads the outcome. Which statuses there are, which form is asked and whether a stranger may follow the case is configuration of the content type (`config.case`), not code; so one screen must serve them all.

## Who, and what must be true first

- **Visitor**: reads the entry and its form, and may follow a case with its code and the owner's email when the type has `guestTracking`.
- **Signed-in customer**: everything else. No permission, only ownership: a case of somebody else is 404 as if it did not exist.
- **Switch**: `cases`, on by default, needs `forms` [src/services/features/engagement.features.ts]. Off: 404 `feature.not_found` on `/cases/*`, `/me/cases/*` and also on the home page of the account ([my home](../02-people/my-home.md)).
- **The content type**: active, `config.case.enabled`, with `statuses`, `initialStatus`, and optionally `transitions`, `terminalStatuses`, `awaitsCustomerStatuses`, `requiredDocTypes`, `formSlug`, `guestTracking`. Set in [content types](../05-content-model/content-types.md).
- **The entry**: published, public, in the language asked for.
- **The form**, when the type names one: public. A draft form closes the case type for everyone.
- **Setting** `case_tracking_prefix` (default `CASE`): 2 to 12 capital letters or digits; anything else falls back to `CASE` without a word. New cases only.

## The map

```mermaid
stateDiagram-v2
  [*] --> Initial: POST /me/cases/ (form valid)
  Initial --> Initial: PATCH (whole form valid)
  Initial --> WithOfficer: submit, first onward status
  WithOfficer --> AwaitsCustomer: officer asks something
  AwaitsCustomer --> AwaitsCustomer: PATCH
  AwaitsCustomer --> WithOfficer: submit again, a resubmission
  WithOfficer --> Terminal: officer decides
  AwaitsCustomer --> Terminal: officer decides without an answer
  Terminal --> WithOfficer: officer, when the transitions allow it
  note right of Initial
    "Initial" is config.initialStatus,
    "AwaitsCustomer" any of awaitsCustomerStatuses.
    Only in these two may the customer write.
  end note
```

## Journeys

### J1. A person applies for a programme

**Where they are.** The programme's page on the site, signed in. The page has already read the case form of the entry (fields, statuses, required documents; [reading the site](../06-editorial/reading-the-site.md)).

1. They fill in the form. The site may not keep half a form on the server: creating a case validates the **whole** form.
2. "Start" → `POST /me/cases/` with `type`, `slug`, `data`, `locale` → 201 with the case: `status` (the type's initial), `trackingCode` such as `CASE-7KQ2MXRA`, and `data` as it was cleaned (unknown keys dropped, values trimmed and typed by the form). A type without a form stores `{}` whatever is sent.
3. The site goes to the case's page → `GET /me/cases/{id}` → status, `editableByCustomer: true`, the answers, the timeline (one `created` row), and how many documents there are per status.
4. They upload what the checklist asks for ([case documents](case-documents.md)).
5. They read it over, change a word → `PATCH /me/cases/{id}` with the **whole** `data`: it replaces, it does not merge. A left-out optional answer is gone; a left-out required one is 422.
6. "Submit" → `POST /me/cases/{id}/submit`, no body → 200. The status is the first of `transitions[initial]`, or the next one in the list when there is no map; `submittedAt` is now. The button goes, the form becomes read-only (`editableByCustomer: false` on the next read; the submit answer is a summary and does not carry it).
7. They write down the tracking code.

**Result.** The case stands in the officers' queue, counted as open. It is the newest case on the person's home page.

**If, and else.**

| What is different                                              | Answer                                                                                         | What the person sees                              | What next                                                                                                                          |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Not signed in, or the session ended while filling in           | 401                                                                                            | Sign-in                                           | The answers live only in the page; the site must keep them over the sign-in                                                        |
| `cases` off                                                    | 404 `feature.not_found`                                                                        | Not found                                         | **Dead end**                                                                                                                       |
| Type unknown or inactive                                       | 404 `content.type_not_found`                                                                   | —                                                 | —                                                                                                                                  |
| Type takes no cases                                            | 400 `case.this_content_type_does_not_accept`                                                   | —                                                 | Site bug: the button should not be there                                                                                           |
| Entry unpublished, restricted, trashed, or in another language | 404 `entry.not_found`                                                                          | "No longer open"                                  | Back to the list. With no `locale` the language is the instance's default                                                          |
| A members-only entry the person holds no entitlement for       | 404 `entry.not_found`, the answer its page gives                                               | Not found                                         | Become a member, then start again. No storefront narrows this call: an entry of another storefront the person may read is accepted |
| The form is a draft or was unpublished meanwhile               | 409 `case.case_form_not_available`, on create, edit and submit                                 | "This form is not available now"                  | **Dead end** for the person; an operator must publish the form                                                                     |
| An answer is missing or wrong                                  | 422 `validation.failed`, `details.fields` by field key                                         | Messages at the fields                            | Correct and send again                                                                                                             |
| Half a form, to finish tomorrow                                | 422                                                                                            | Cannot be kept                                    | Finish now, or lose it                                                                                                             |
| "Start" clicked twice, or the network dropped after the first  | Two cases, two codes                                                                           | Two drafts in the list                            | Neither can be deleted; submit one, leave the other                                                                                |
| A second programme, or the same one again                      | 201                                                                                            | Nothing limits cases per person or per entry      | —                                                                                                                                  |
| Edit after submit                                              | 409 `case.a_submitted_case_can_no_longer`                                                      | "Already submitted"                               | Wait to be asked (J2)                                                                                                              |
| Submit twice                                                   | 409 `case.this_case_has_already_been_submitted`                                                | Treat as success: read the case                   | —                                                                                                                                  |
| Submit, the form got a new required field since the draft      | 422 naming a field                                                                             | The page must show the form, not only the summary | Edit, submit                                                                                                                       |
| Submit with required documents missing                         | **200**                                                                                        | The case goes to the officer without them         | The checklist is advice; nothing enforces it [src/services/case/case.service.ts]                                                   |
| The type stopped being a case type                             | `GET` 200 with `editableByCustomer: false`; edit and submit 409 `case.this_case_s_type_is_no`  | A case that can be read and not moved             | **Dead end**                                                                                                                       |
| Somebody else's id                                             | 404 `case.case_not_found`                                                                      | Not found                                         | —                                                                                                                                  |
| Another language                                               | Errors in the request's language; **statuses and document labels are the type's bare strings** | `needs_info` on a Persian page                    | The site carries its own words per status key                                                                                      |

**What else changes.** Timeline row `created`, then `submitted` with both statuses. Edits leave no row: nothing says what the answers were before. At submit: `case.submitted` to the owner (email and inbox; `caseLabel`, `trackingCode`) and `case.submitted.ops` to the case inbox of the organisation (email; the person's email, or phone when they have none). No audit-log row for create, edit or submit. The badge "Cases" in the panel and the open-cases widget (60 s cache) grow at submit, not at create. The profile and privacy export carry the case ([privacy](../02-people/privacy-and-retention.md)).

**Order and time.**

- The submit is read, decide, write: two submits at the same instant can both pass, leaving two `submitted` rows and, since each notice is keyed by its own timeline event, two of each notice. Two clicks one after the other are safe.
- An officer moving the case while the person edits: the edit that had already passed its check still lands, after the status changed. The last `data` written wins; there is no version.
- A draft never expires and is never reminded of.
- 100 writes a minute per account.

**Can it be taken back.** No. There is no "withdraw" and no delete, for a draft or a submitted case. On account erasure the case stays without naming anybody (retained by law); on a merge it moves to the surviving account.

### J2. The officer asked something; the person answers

**Where they are.** Their inbox: "Your application (CASE-7KQ2MXRA) is now 'needs_info'".

1. → `GET /me/cases/` → newest first, paged, `sort` and date ranges as every list. Each row: status, code, dates; not the answers.
2. They open it: `GET /me/cases/{id}`. The newest timeline row carries the officer's `note` ("Please add your address abroad"), which the email and the inbox message also carry. Who wrote it is never shown.
3. `editableByCustomer: true` (the status is in `awaitsCustomerStatuses`). The form opens again, with the old answers.
4. `PATCH /me/cases/{id}`, then `POST /me/cases/{id}/submit` → 200, the first onward status of **where it is**, not of the beginning. `submittedAt` keeps the first date. Timeline: `resubmitted`.

**Result.** Back with the officers.

**If, and else.**

| What is different                                                  | Answer                                                            | What the person sees                                      | What next                                      |
| ------------------------------------------------------------------ | ----------------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------- |
| The type has no `awaitsCustomerStatuses`                           | 409 on edit and submit                                            | The question can be read and not answered in the case     | **Dead end**: answer by some other way         |
| The only thing asked is a document                                 | Upload works in **every** status ([documents](case-documents.md)) | —                                                         | Then submit again, with unchanged answers: 200 |
| `needs_info` is the last status in the list and has no transitions | 200, status unchanged                                             | "Submitted" and still editable: can be submitted for ever | Configuration mistake; nothing warns           |
| A second round of questions                                        | —                                                                 | A message again, one per move (Seen as a product, 1)      | Answer as the first time                       |
| Nothing was changed before submitting                              | 200                                                               | —                                                         | Allowed                                        |

**What else changes.** The `resubmitted` row. `case.submitted` to the owner and `case.submitted.ops` to the organisation's case inbox again: each submission is keyed by its own timeline event, so a resubmission is not dropped as a duplicate.

**Order and time.** An officer may close the case while the person types: the submit then answers 409 "already submitted" though the truth is "decided". Read the case again on any 409.

**Can it be taken back.** No.

### J3. Somebody without an account follows a case

**Where they are.** A public "Follow your request" page. A parent holds the code a child wrote down.

1. They type code and email → `POST /cases/track` → 200: code, status, `submittedAt`, and a timeline of `type`, `toStatus`, `at` only. No note, no name, no answers, no documents.

**Result.** Nothing changes; nobody is told.

**If, and else.**

| What is different                                                              | Answer                            | What the person sees                                           | What next                                                                          |
| ------------------------------------------------------------------------------ | --------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Wrong code; right code and wrong email; type not trackable; owner has no email | 404 `case.case_not_found`, always | One sentence for all: "We found no request with these details" | Deliberate. For an owner with only a phone this is a **dead end**: sign in instead |
| Code in small letters                                                          | 404                               | The same                                                       | The page should capitalise it; the server only trims                               |
| Not an email address                                                           | 400                               | Error at the field                                             | —                                                                                  |
| A draft never submitted                                                        | 200, `submittedAt: null`          | "Not yet submitted"                                            | —                                                                                  |
| Switch off                                                                     | 404 `feature.not_found`           | —                                                              | —                                                                                  |
| More than 100 a minute from the address                                        | 429                               | "Try again in a minute"                                        | —                                                                                  |

**What else changes.** Nothing. **Order and time.** `private, no-store`. A changed email of the owner changes what opens the case, at once. **Can it be taken back.** Nothing to take back.

## Seen as a product

1. **Fixed (F-254):** the dedupe keys are `case-submitted-<event.id>` and `case-submitted-ops-<event.id>` (src/services/case/case.service.ts), so a case sent back and answered again notifies the person and the officers again; the case desk does the same.
2. **Fixed (F-257):** with no `locale` in the body the entry is looked for in the instance's default language, no longer `en`; the form view has the same default (src/services/case/case.service.ts, src/services/case/case-config.service.ts).
3. **Fixed (F-253):** a case is created in the organisation of its entry (`organizationId: entry.organizationId`, src/services/case/case.service.ts:83), so that organisation's officers see it and its own inbox is reachable.
4. Required documents do not hold up a submit (checked). Decide: refuse, warn, or rename "required" to "asked for".
5. A draft is not a draft: create and edit want the whole form (checked). A long form needs saving in parts.
6. No withdraw and no delete of a draft; a double click leaves a case for ever (checked).
7. A status is a machine word with no label and no translation, and it is put into emails as it is (checked: `statuses` is a list of strings).
8. No reminder of a draft left standing or a question left open.
9. `GET /me/cases/` does not say which entry a case is about, only `entryId`; a list of three codes means nothing to a person.
10. The docs' scenario "only submitted once" for the submit (POST_me_cases_id_submit) predates resubmission.

## Operations told here

| Operation                    | Journey | Scenario document                                                      |
| ---------------------------- | ------- | ---------------------------------------------------------------------- |
| `POST /me/cases/`            | J1      | [scenario](../../endpoints/scenarios/cases/POST_me_cases.md)           |
| `GET /me/cases/`             | J2      | [scenario](../../endpoints/scenarios/cases/GET_me_cases.md)            |
| `GET /me/cases/{id}`         | J1, J2  | [scenario](../../endpoints/scenarios/cases/GET_me_cases_id.md)         |
| `PATCH /me/cases/{id}`       | J1, J2  | [scenario](../../endpoints/scenarios/cases/PATCH_me_cases_id.md)       |
| `POST /me/cases/{id}/submit` | J1, J2  | [scenario](../../endpoints/scenarios/cases/POST_me_cases_id_submit.md) |
| `POST /cases/track`          | J3      | [scenario](../../endpoints/scenarios/cases/POST_cases_track.md)        |
