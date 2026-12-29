# Terms documents

A text people accept: terms, a privacy notice, house rules. It is written, dated and published in versions; the record says who accepted which, when, from where. A product has it so that "you agreed" can be shown.

## Who, and what must be true first

- **Writing, changing or publishing a document is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
- **Anybody** reads the text in force. **Signed-in person** sees where they stand, and accepts, themselves: an operator visiting as them cannot.
- **Operator**: `terms_documents.list`, `.view`, `.create`, `.edit`, all carried by `settings:manage`. Documents are the instance's; they have no organisation.
- No switch.
- Two flags: `isRequired` (a route guarded by this document asks for it) and `requiredAtRegistration` (a first sign-in must carry it).

## The map

```mermaid
stateDiagram-v2
  [*] --> draft: "version added"
  draft --> draft: "text or date edited"
  draft --> scheduled: "published, date ahead"
  draft --> effective: "published, no date or a past one"
  scheduled --> effective: "its moment comes, by the clock"
  effective --> superseded: "a later date takes effect"
  superseded --> [*]: "kept, acceptances point at it"
```

"Superseded" is not a state in the answers: such a version reads `effective` with `isCurrent: false`.

```mermaid
flowchart LR
  P["Person"] --> G{"Guarded route"}
  G -->|"current version accepted"| OK["Through"]
  G -->|"403, key and version"| R["GET /documents/{key}"]
  R --> A["POST /me/documents/{key}/accept"]
  A -->|"still current"| G
  A -->|"another took effect meanwhile"| R
```

## Journeys

### J1. An operator writes the terms and publishes them

**Where they are.** System, "Documents" ([screens](../../admin-panel/screens.md)).

1. `GET /admin/documents/` (paged; sort by key, title, dates; search in key and title) → each with its current version and how many there are.
2. "New" → `POST /admin/documents/` with `key` (`terms`; small letters, for good), `title` (200), `isRequired` (true if left out), `requiredAtRegistration` (false) → 201. Nobody is asked anything yet.
3. "Add version" → `POST /admin/documents/{key}/versions` with `bodies: {"en": "…", "fa": "…"}` (1 to 32 languages, up to 200,000 characters each) and `effectiveAt` or null → 201, number 1, `draft`.
4. They correct it: `PATCH /admin/documents/{key}/versions/{version}`.
5. `GET /admin/documents/{key}` shows all versions, newest first, with state and which is current.
6. "Publish" → `POST /admin/documents/{key}/versions/{version}/publish` → 200, `effective` or `scheduled`. The screen warns first: from that moment everybody is asked again.

**Result.** A text that cannot change. From its date it is the current one.

**If, and else.**

| What is different                                            | Answer                                                                                                                        | What the operator sees                         | What next                                                                                                         |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Key taken; second press                                      | 409 `documents.key_taken`                                                                                                     | —                                              | Open it                                                                                                           |
| Key with capitals or spaces                                  | 400                                                                                                                           | —                                              | —                                                                                                                 |
| No languages                                                 | 400                                                                                                                           | —                                              | —                                                                                                                 |
| A language code that is not one; only spaces                 | 422 `documents.invalid_version`, by field: `documents.locale_invalid`, `documents.body_required`                              | Error at that language                         | —                                                                                                                 |
| Too long                                                     | 400 at the schema                                                                                                             | —                                              | —                                                                                                                 |
| Two people add at once                                       | 409 `documents.version_conflict` for one                                                                                      | —                                              | Press again                                                                                                       |
| Second press on "Add"                                        | 201 twice, two drafts                                                                                                         | —                                              | A draft cannot be deleted: **dead end**, it stays in the list                                                     |
| Editing or publishing a published one                        | 409 `documents.version_published`                                                                                             | —                                              | A new version                                                                                                     |
| An edit beats a publish by a moment                          | 409 `documents.draft_changed` (#358); still a draft                                                                           | The text they read is not the draft's any more | Read it again, then publish                                                                                       |
| Publish beats an edit by a moment                            | The edit gets the 409                                                                                                         | The text published is the one before the edit  | Read before publishing: `If-Match` does not exist, so a colleague's edit a second earlier **is** published unseen |
| No such document or version                                  | 404 `documents.not_found` / `documents.version_not_found`                                                                     | —                                              | —                                                                                                                 |
| `effectiveAt` past, and another version took effect after it | 409 `documents.version_never_in_force`, naming that version; it stays a draft (#349). A past date with none after it is taken | It would never be in force                     | A later date, or none                                                                                             |
| Two versions with one date                                   | The higher number is current                                                                                                  | —                                              | —                                                                                                                 |
| A scheduled version with a mistake                           | Cannot be changed or withdrawn                                                                                                | —                                              | Publish another with a date a moment later; people may be asked twice                                             |
| The old text must come back                                  | No rollback                                                                                                                   | —                                              | A new version with the old words                                                                                  |
| Only one language of three                                   | 200, no warning                                                                                                               | —                                              | Readers get the fallback                                                                                          |
| Right to left text                                           | Plain text, stored as sent                                                                                                    | —                                              | The screen sets direction by the language                                                                         |
| No permission                                                | 403                                                                                                                           | —                                              | —                                                                                                                 |

**What else changes.** Audit `TermsDocumentCreate`, `TermsVersionWrite` (version and languages, not the text), `TermsVersionPublish`. **Nobody is told**: no notice to people, no event; the 403 at a guarded route is the first they hear.

**Order and time.** Becoming current is by the clock at each read; nothing runs at that moment. Two instances with clocks apart disagree for as long.

**Can it be taken back.** Draft: edited, never deleted. Published: no.

### J2. An operator changes what a document asks

1. `PATCH /admin/documents/{key}` with `title`, `isRequired`, `requiredAtRegistration` → 200.

**If, and else.** `isRequired: false` opens every guarded route to everybody at once; true closes them at once to all who have not accepted, with no date. `requiredAtRegistration: true` on a document with nothing in force asks nothing. Set while an old app is in people's hands that does not send `acceptedDocuments`: new accounts are refused with 422 `documents.acceptance_required_at_registration` until it is updated; existing people are not stopped at sign-in ([signing in](../01-access/signing-in.md)). Empty change: 400. No document: 404.

**What else changes.** Audit `TermsDocumentUpdate` with what it was set to. **Can it be taken back.** Yes, the same way.

### J3. A visitor reads the text before signing up

1. `GET /documents/{key}` → title, version, date, `locale` served, `availableLocales`, `body`.

**If, and else.** None, or only drafts, or only scheduled: 404 `documents.not_found`, one answer. Reader's language missing: the instance-wide fallback language `en`, else the first by code; `locale` says which, so the page sets direction and says "only in English". `title` is in one language only. Older versions cannot be read by the public: a person cannot see again what they accepted last year. No cache headers are set by this route (_checked in the controller_).

### J4. A person accepts

**Where they are.** A guarded route answered 403 `documents.acceptance_required` with `details: {key, version}`; or the account page shows a notice.

1. `GET /me/documents` → every document in force: `currentVersion`, `acceptedVersion`, `acceptedAt`, `accepted`, `acceptanceRequired`.
2. They read it (J3).
3. "I accept" → `POST /me/documents/{key}/accept` `{version: 3}`, the one that was shown → 200 with `acceptedAt`.
4. The page repeats what was refused.

**Result.** A row: person, version, time, address, device. One for each version, kept.

**If, and else.**

| What is different                          | Answer                                               | What the person sees   | What next                                                                                                          |
| ------------------------------------------ | ---------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------ |
| A new version took effect while they read  | 409 `documents.version_not_current` with the version | "The text has changed" | Read again                                                                                                         |
| Accepted before; second press; lost answer | 200 with the **first** time                          | Same                   | —                                                                                                                  |
| No such document, or nothing in force      | 404 `documents.not_found`                            | —                      | —                                                                                                                  |
| An operator is visiting as them            | 403 `documents.acceptance_is_personal`               | —                      | The person does it. A visit meets every wall the person has not passed                                             |
| Over 30 in ten minutes                     | 429                                                  | —                      | —                                                                                                                  |
| Signed out                                 | 401                                                  | Sign-in                | Visitors cannot accept; a guest order keeps a ticked box and the version of the checkout's document (F-522)        |
| They do not want to                        | Nothing                                              | The wall               | There is no "decline" record, and no withdrawal of an acceptance: **dead end** for a person who changes their mind |
| Not required                               | 200                                                  | Recorded all the same  | —                                                                                                                  |
| Read in English, the Persian text differs  | 200; the row keeps no language                       | —                      | Seen as a product, 3                                                                                               |

**What else changes.** Nothing is sent. No audit row: the acceptance is the record. A checkout writes the same row for a signed-in buyer acting for themselves, for the version of the document `checkout_terms_document` names ([checkout](checkout.md)). **Can it be taken back.** No.

## Seen as a product

1. **Deliberate (F-208):** no route of the core is guarded by a document: `requiresAcceptance` (`src/plugins/require-acceptance.ts`) is exported to modules (`src/modules/kernel/public/documents.ts`) and used by none here, so `isRequired`, true by default, does nothing until a project's module uses it; only registration asks. The published description of `isRequired` now says so (`src/models/documents/terms.schemas.ts`; `docs/api-versioning.md`, "Documentation: the published description of `isRequired`").
2. **The checkout's agreement and these documents know each other (F-522, fixed).** The setting `checkout_terms_document` (`terms` by default, empty for none) names the document a checkout agrees to. When it has a current version, the order records it (`agreedTerms: { key, version, versionId, effectiveAt }` on the buyer's and the operator's order reads), and a signed-in buyer's acceptance of that version is written in the same transaction; a guest's order carries the version only. `consent_doc_version`, typed by hand, is still frozen beside it, and is all an order carries when no document is in force. The text of a version is read from `GET /admin/documents/{key}`, whose versions carry `id`.
3. **The language accepted is not recorded.** checked: `src/services/documents/terms.service.ts` writes person, version, time, address and device. Two languages of one version are two texts.
4. Who accepted is not readable by an operator here: no list, no count, no export (a person's own data is in the privacy export, _unverified_).
5. Publishing tells nobody; a notice some days before is usual and in places required.
6. `updateVersion` and `publish` without `If-Match`: a text can be published that the publisher has not read.
7. Drafts cannot be deleted.
8. The fallback is the fixed code language, not the instance's default one: `FALLBACK_LOCALE` in `getCurrentDocument`, while the route's words say "the instance's fallback".
9. **Fixed (#349):** a version whose date is before one that already took effect is not published (`publishVersionForAdmin`).
10. The name "documents" is three things: these, papers of an order, case documents. The panel's words should part them.

## Operations told here

| Operation                                                | Journey | Scenario document                                                                                                                                      |
| -------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /admin/documents/`                                  | J1      | [GET_admin_documents.md](../../endpoints/scenarios/admin-documents/GET_admin_documents.md)                                                             |
| `POST /admin/documents/`                                 | J1      | [POST_admin_documents.md](../../endpoints/scenarios/admin-documents/POST_admin_documents.md)                                                           |
| `GET /admin/documents/{key}`                             | J1      | [GET_admin_documents_key.md](../../endpoints/scenarios/admin-documents/GET_admin_documents_key.md)                                                     |
| `POST /admin/documents/{key}/versions`                   | J1      | [POST_admin_documents_key_versions.md](../../endpoints/scenarios/admin-documents/POST_admin_documents_key_versions.md)                                 |
| `PATCH /admin/documents/{key}/versions/{version}`        | J1      | [PATCH_admin_documents_key_versions_version.md](../../endpoints/scenarios/admin-documents/PATCH_admin_documents_key_versions_version.md)               |
| `POST /admin/documents/{key}/versions/{version}/publish` | J1      | [POST_admin_documents_key_versions_version_publish.md](../../endpoints/scenarios/admin-documents/POST_admin_documents_key_versions_version_publish.md) |
| `PATCH /admin/documents/{key}`                           | J2      | [PATCH_admin_documents_key.md](../../endpoints/scenarios/admin-documents/PATCH_admin_documents_key.md)                                                 |
| `GET /documents/{key}`                                   | J3      | [GET_documents_key.md](../../endpoints/scenarios/documents/GET_documents_key.md)                                                                       |
| `GET /me/documents`                                      | J4      | [GET_me_documents.md](../../endpoints/scenarios/documents/GET_me_documents.md)                                                                         |
| `POST /me/documents/{key}/accept`                        | J4      | [POST_me_documents_key_accept.md](../../endpoints/scenarios/documents/POST_me_documents_key_accept.md)                                                 |
