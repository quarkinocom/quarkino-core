---
kind: migration
action: none
---

One migration, `20261014165950_terms_documents_required_at_registration`, gives a document a
`required_at_registration` flag, false for every document that exists (#1377). It adds a column
with a constant default and rewrites no row. Nothing is asked of an instance that upgrades.

**What it switches on, when an operator sets it.** `PATCH /admin/documents/{key}` with
`requiredAtRegistration: true` makes the document's current version a condition of a new account:
`POST /auth/otp/verify` and `POST /auth/google` refuse a first sign-in that would create one without
`acceptedDocuments` naming it (422 `documents.acceptance_required_at_registration`, the documents
owed in `details.documents`), and a module's `identityApi.signIn` does the same for a new subject.
An existing account is never refused at sign-in for it. `GET /auth/config` lists what a new account
is asked to accept, so a sign-in screen can show it before the first attempt.
