---
id: GET /me/cases/{id}
auth: user
feature: "—"
test: test/endpoint/cases/cases.test.ts
dependsOn:
  - POST /me/cases/
settings: []
i18n: n/a
notes: "🔴 A stranger's id is a 404 whose BODY must carry no field of the case it refused."
---

# GET /me/cases/{id} — scenarios

- **Auth:** user
- **Depends on:** `POST /me/cases/`
- **Test:** `test/endpoint/cases/cases.test.ts`

## AC 3 asks for something a status code cannot say

_"User A requesting user B's case id gets the documented 404 **with no field of B's case in the
body**."_ The status code is the easy half. The half worth a test is that the refusal carries
nothing — not the tracking code, not the entry id, not a name from the intake answers.

That is asserted by searching the raw response for each of those values rather than by checking key
names, because the failure it guards against is an error handler that helpfully includes the row it
found before deciding the caller could not have it.

It is a 404 and never a 403: a 403 would confirm the id names a case.

## What the detail adds over the summary

The timeline and a per-status document summary. The timeline here is the owner's own, so unlike the
public tracker it may carry more — but the endpoint still hands back the caller's own answers and
nothing about anybody else, and the response is `private, no-store` for the same reason the list is.

| #   | Given / When                              | Then                                                                      | Class     |
| --- | ----------------------------------------- | ------------------------------------------------------------------------- | --------- |
| S1  | the owner reads their own case            | 200; the timeline starts with `created`; a `documents` summary is present | happy     |
| S2  | 🔴 a stranger reads it (AC 3)             | 404, and the body contains no tracking code, entry id or intake answer    | ownership |
| S3  | an id nobody has                          | 404 in the standard envelope                                              | notfound  |
| S4  | no credentials                            | 401                                                                       | unauth    |
| S5  | a **different** input: the owner, on data | their own answers come back; no credential material; `private, no-store`  | pii       |

**Not applicable:** `validation` (no body; the id is a path parameter with its own params schema),
`forbidden` (ownership is expressed as 404 — see above), `round-trip` (read-only), `conflict`,
`feature-gate`, `locale`, `list`, `ratelimit` (app default).
