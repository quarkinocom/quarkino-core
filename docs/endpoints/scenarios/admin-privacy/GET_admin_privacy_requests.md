---
id: GET /admin/privacy/requests
auth: admin
feature: "—"
test: test/endpoint/admin/privacy-requests.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The privacy requests an operator can see: data exports and postponed erasures, newest first. Read only, the instance's. Experimental."
---

# GET /admin/privacy/requests — scenarios

- **Auth:** admin · **Permission:** `users.list`
- **Test:** `test/endpoint/admin/privacy-requests.test.ts`

## Two kinds, one list

A person's request for a copy of their data (`kind: export`) and an erasure a retention obligation
postponed (`kind: erasure`) are two tables. The list merges them newest first and counts both. An
erasure that could be carried out at once leaves no request; the audit log records it. `overdue` says
an erasure was due and has not been carried out.

## It names no one it does not have to

An export row names the account by `userId`. An erasure's subject is masked (`g***@example.test`), and
the document number that obliges the delay is shown, because it is what the operator acts on. No full
address is in the response (S1).

## The instance's, not an organisation's

Both tables belong to the instance, so an operator acting in another organisation is refused with
`privacy.requests_instance_only` and sees no row (S5). There is no write: a person asks for their own
copy with `POST /me/data-export`, and an account is erased with `DELETE /admin/users/{id}`.

## Not applicable

- **round-trip**, **conflict**, **notfound**, **ratelimit**, **locale**, **feature-gate** — a read with no
  id.

## Scenarios

| #   | Given / When                                                                                     | Then                                                                              | Class                    |
| --- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ------------------------ |
| S1  | Two exports and a postponed erasure                                                              | 200, newest first, no-store; kind, status, due date; the erasure's subject masked | `happy` · `list` · `pii` |
| S2  | An erasure past its date; a discharged one                                                       | `overdue: true` and `PENDING`; `DISCHARGED` and not overdue                       | `list`                   |
| S3  | `kind`, `status`, `userId`, `dueBefore`, and an impossible pairing                               | each narrows with the filtered total; an export is never `DISCHARGED`             | `list`                   |
| S4  | An empty set; `pageSize=3` then page 2; a bad kind, status, date, `pageSize=500`, an unknown key | 200 empty; paged across both kinds with the total; 400 naming the parameter       | `list` · `validation`    |
| S5  | 🔴 An operator acting in another organisation                                                    | 403 `privacy.requests_instance_only`, no row in the body                          | `ownership`              |
| S6  | No cookie; a garbage token; an admin without users                                               | 401, 401, 403                                                                     | `unauth` · `forbidden`   |
