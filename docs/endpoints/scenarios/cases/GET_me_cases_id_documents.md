---
id: GET /me/cases/{id}/documents
auth: user
feature: "—"
test: test/endpoint/cases/case-documents.test.ts
dependsOn:
  - POST /me/cases/{id}/documents
settings:
  - "case type config: requiredDocTypes"
i18n: n/a
notes: "The checklist is derived from the case TYPE's config — 'missing' is a computed state, not a row."
---

# GET /me/cases/{id}/documents — scenarios

- **Auth:** user
- **Depends on:** `POST /me/cases/{id}/documents`
- **Test:** `test/endpoint/cases/case-documents.test.ts`

## The checklist is the interesting half

The documents are rows; the **checklist** is not. It is computed from the case type's
`requiredDocTypes` joined to the best status per type — `approved` beats `pending` beats
`rejected`, and a type with no document at all reads `missing`. So an applicant sees what they still
owe, and `missing` is a state the system derives rather than a row anybody wrote.

The scenario reads the list **before and after** an upload, because a checklist that only ever
reported what exists would look correct in every test that uploaded first.

## AC 4, again and for the same reason

A listing is where a storage key would most plausibly be added — a client rendering a preview needs
_something_, and the something is a minted token from the endpoint next door, never a key. The
assertion is over the raw body against the row's own values.

| #   | Given / When                                | Then                                                   | Class     |
| --- | ------------------------------------------- | ------------------------------------------------------ | --------- |
| S1  | before an upload, then after                | `missing` becomes `pending`; the document appears      | happy     |
| S2  | 🔴 a listing with one document (AC 4)       | the exact key set; no storage key, no asset id, no URL | pii       |
| S3  | a **different** input: a stranger's case id | 404                                                    | ownership |
| S4  | no credentials                              | 401                                                    | unauth    |
| S5  | any read                                    | `cache-control: private, no-store`                     | happy     |

**Not applicable:** `validation` (no body, no query), `forbidden` (ownership is a 404), `notfound`
beyond S3, `round-trip` (read-only), `conflict`, `feature-gate`, `locale`, `list` (the collection
is one case's documents and its length is bounded by the upload policy — it does not paginate, and
the checklist is bounded by the type config), `ratelimit` (app default).
