---
id: PATCH /admin/cases/{id}/status
auth: admin
feature: cases
test: test/endpoint/admin/cases-and-documents.test.ts
dependsOn:
  - GET /admin/cases/{id}
settings: []
i18n: n/a
notes: "AC2, and it holds. THREE distinct refusals: an unconfigured status is a 400, an illegal move between configured ones is a 409, and a repeat of the current status is a 400 — keeping them apart is the contract."
---

# PATCH /admin/cases/{id}/status — scenarios

- **Auth:** admin · **Permission:** `cases.process` · **Feature:** `cases`
- **Depends on:** `GET /admin/cases/{id}`
- **Test:** `test/endpoint/admin/cases-and-documents.test.ts`

## The status list is the content type's, not the code's

A case type's `config.case` declares `statuses`, `initialStatus`, `terminalStatuses` and a
`transitions` map. Nothing in the service knows what "submitted" means; it knows what this type says
is reachable from where the case is now. That is the whole of AC2's first half and it is why the
scenarios seed a type with a deliberately strict flow (`draft → submitted → approved`) rather than
using whatever the seed provides.

**Three refusals, three meanings, and keeping them apart is the useful part:**

```
{"status":"banana"}     → 400 BAD_REQUEST  "banana" is not a valid status for this case type.
{"status":"approved"}   → 409 CONFLICT     A case cannot move from "draft" to "approved".
{"status":"submitted"}  → 400 BAD_REQUEST  The case is already in that status.
   (…on a case already submitted)
```

The first says the word means nothing here. The second says the word is real and the move is not — a
workflow state a user can be told about, rather than a bug in the caller. The third is neither: asking
for the state the case is already in is a no-op request, and it answers 400 rather than 409 because
nothing conflicts.

An implementation that answered 400 to all three would erase the distinction a client acts on, so S3
asserts the codes and the messages, not just that a refusal happened. The third was found by the run:
the first draft of this document expected a 409 for the repeat, on the assumption that it was a move
like any other.

## An accepted transition writes two things and neither is the response

The criterion asks that each accepted transition round-trips a case event **and** its notification.
The 200 body is the case, so both have to be read elsewhere: a `status_changed` timeline entry with
`fromStatus`, `toStatus`, the note and the acting officer, and a `notify` call. S2 asserts both,
because a transition that persisted and told nobody is the failure an operator discovers from a
customer's complaint.

## Not applicable

- **ownership** — every case admin may process every case today (#946).
- **feature-gate** is asserted here; **ratelimit**, **list**, **locale** do not apply — no limiter, not
  a collection, and the status keys are configuration rather than translatable copy.
- **pii** — the body is the case; asserted with the same boundary as the list.

## Scenarios

| #   | Given / When                                                     | Then                                                                                                    | Class                     |
| --- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------- |
| S1  | `draft → submitted`, the type's declared move                    | 200; the row's status changes                                                                           | `happy` · `round-trip`    |
| S2  | 🔴 The same transition, with a note (AC2)                        | a `status_changed` timeline entry carrying both statuses, the note and the officer; and `notify` called | `round-trip`              |
| S3  | 🔴 An unconfigured status; then a configured but unreachable one | `400 BAD_REQUEST` then `409 CONFLICT`; the case is unchanged after both                                 | `validation` · `conflict` |
| S4  | The same transition applied twice                                | the second is `400 BAD_REQUEST` "already in that status" — not silently accepted, and not a 409         | `validation`              |
| S5  | No `status`; then an undeclared property                         | 400 `REQUEST_VALIDATION` with `details.fields`; the case unchanged                                      | `validation`              |
| S6  | An id that names nothing                                         | 404 in the envelope, not 500                                                                            | `notfound`                |
| S7  | The `cases` feature disabled                                     | 404                                                                                                     | `feature-gate`            |
| S8  | No cookie, then a garbage token                                  | 401 both; the case unchanged                                                                            | `unauth`                  |
| S9  | An admin holding `content:manage` only                           | 403; the case unchanged and no notification sent                                                        | `forbidden`               |
