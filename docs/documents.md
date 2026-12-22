# Documents a person accepts

M80 T80.15. "By continuing you accept the terms" is a claim an operator must be able to prove:
which text, which version, when. This is the part of the core that holds the texts, records the
acceptances, and lets a route refuse until the current text is accepted.

## The three things

- **A document** is a key (`terms`, `privacy`, or one a module declares), a title for the panel,
  and an `isRequired` flag. The flag blocks nothing by itself: it is what a route that opts in with
  `requiresAcceptance` (below) asks, so it decides whether those routes refuse a person who has not
  accepted, and a document no route guards blocks nobody. Registration has its own flag,
  `requiredAtRegistration`.
- **A version** is the document's text per locale and the moment it takes effect. It is a draft
  until it is published. Published, its text and its date never change: a change is a new version.
- **An acceptance** is one person, one version, a time, and the address and device the request
  came from.

The **current** version of a document is the published one whose effective date is the latest that
has passed. A version published for next month is not current until next month, and becomes
current then with no deploy and no job: every read compares the dates with the clock.

The models are `TermsDocument`, `TermsDocumentVersion` and `TermsAcceptance`
(`prisma/schema/kernel/documents.prisma`). They are not named `Legal…` because `LegalDocument` is
commerce's fiscal document, an invoice or a credit note.

## The surface

| Who      | Route                                                    | What                                                    |
| -------- | -------------------------------------------------------- | ------------------------------------------------------- |
| anybody  | `GET /documents/{key}`                                   | the current text, in the reader's language              |
| a person | `GET /me/documents`                                      | each document, its current version, and what I accepted |
| a person | `POST /me/documents/{key}/accept` `{ version }`          | accept the current version                              |
| operator | `GET`, `POST /admin/documents/`                          | list, create                                            |
| operator | `GET`, `PATCH /admin/documents/{key}`                    | read with versions; rename, or set `isRequired`         |
| operator | `POST /admin/documents/{key}/versions`                   | add a draft                                             |
| operator | `PATCH /admin/documents/{key}/versions/{version}`        | edit a draft                                            |
| operator | `POST /admin/documents/{key}/versions/{version}/publish` | publish it                                              |

The operator routes need the `terms_documents` permissions (`list`, `view`, `create`, `edit`),
which the `settings:manage` grant carries. There is no delete, of a document or of a version: an
acceptance points at both.

## Guarding a route

```ts
import { requiresAcceptance } from "../../modules/kernel/public/documents.js";

fastify.post(
  "/lookups",
  { onRequest: fastify.authenticate, preHandler: requiresAcceptance("terms") },
  postLookup,
);
```

Until the person has accepted the current version of `terms`, the route answers

```json
{
  "error": {
    "code": "FORBIDDEN",
    "key": "documents.acceptance_required",
    "message": "You need to accept the current version of a document first.",
    "details": { "key": "terms", "version": 3 }
  }
}
```

The client reads `GET /documents/terms`, shows it, and posts
`/me/documents/terms/accept` with `{ "version": 3 }`. When version 4 takes effect the route
refuses again, for everybody, until version 4 is accepted.

The guard lets everybody through when the document does not exist, has no version in force, or is
not required. A module can therefore ship a guard for a document nobody has written yet, and the
operator switches it on by publishing.

## A module's own document

```ts
import { declareDocument } from "../../modules/kernel/public/documents.js";

await declareDocument({ key: "lookup-terms", title: "Lookup terms" });
```

makes the document exist, so it appears in the panel for the operator to write. It is safe to
call at every start: once the row is there, its title and whether it is required are the
operator's, and a later call changes nothing. A module declares that a document exists, never what
it says.

## What is kept, and for whom

- An acceptance is part of the person's data export (`documentAcceptances`): document, version,
  time, address, device.
- It is kept for as long as the account exists and is on no retention clock: the oldest acceptance
  is the one a dispute is most likely to be about. It goes with the account when the account is
  erased.
- Nobody accepts for somebody else. The accept route takes the person from the session and nothing
  from the body, no operator route writes an acceptance, and a support session acting as the
  person is refused (`documents.acceptance_is_personal`).

## Required when an account is created

A document can also be **required at registration** (`requiredAtRegistration`, set on create or
with `PATCH /admin/documents/{key}`; #1377). Its current version is then a condition of a new
account, at every door that makes one:

| Door                                    | Takes the acceptance in                               |
| --------------------------------------- | ----------------------------------------------------- |
| `POST /auth/otp/verify`, email or phone | the body's `acceptedDocuments: [{ key, version }]`    |
| `POST /auth/google`                     | the same                                              |
| a module's `identityApi.signIn`         | the option `acceptedDocuments` (`docs/identities.md`) |

A first sign-in that would create an account without one of them, or with an older version, is
refused before anything is written:

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "key": "documents.acceptance_required_at_registration",
    "details": {
      "fields": { "acceptedDocuments": "To create an account, accept …" },
      "fieldKeys": { "acceptedDocuments": "documents.acceptance_required_at_registration" },
      "documents": [{ "key": "terms", "version": 3 }]
    }
  }
}
```

The client shows each text (`GET /documents/{key}`) and sends the same request again with them. The
refusal spends nothing: the sign-in code, or Google's token, that was refused is still good. With
them, the account and its acceptances are written in one transaction, with the request's address
and `X-Device-Id`; a document named at its current version that is not required is recorded too.
`GET /auth/config` lists what a new account is asked for (`documentsAtRegistration`), so a sign-in
screen can show it before the first attempt.

**An existing account is never refused at sign-in for a document**, through any door, the password
and the second factor included: the guard is what asks it, on the routes that need it. The
acceptances a sign-in body carries are read only when it creates the account.

Each repository function that creates an account at a sign-in door takes the acceptances as a
required argument of a type only `acceptancesForRegistration` makes, so a door that skips the
question does not compile. An operator's account creation and an import are not sign-in doors and
write no acceptance: nobody accepts for somebody else.

The flag is separate from `isRequired`. A document can be required of a new account and not guard
any route, or guard routes and not be asked at registration.
