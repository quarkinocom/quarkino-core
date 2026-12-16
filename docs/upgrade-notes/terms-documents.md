---
kind: migration
action: none
---

`20261011012945_terms_documents` creates three tables, `terms_documents`,
`terms_document_versions` and `terms_acceptances`, and touches no existing one. Nothing is asked
of an instance that upgrades.

They hold the documents an instance asks its users to accept, the versions of each, and the record
of who accepted which version and when (`docs/documents.md`). An upgraded instance has no document,
so nobody is asked anything until an operator writes one in the panel and publishes a version. The
operator routes need the new `terms_documents` permissions, which a role holding
`settings:manage` already has.
