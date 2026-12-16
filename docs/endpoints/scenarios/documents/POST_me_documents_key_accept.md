---
id: POST /me/documents/{key}/accept
auth: user
feature:
test: test/endpoint/documents/documents.test.ts
dependsOn:
  - GET /documents/{key}
  - GET /me/documents
settings: []
i18n: error messages only
notes: "🔒 M80 T80.15. An acceptance is the person's own act: the body cannot name anybody (`additionalProperties: false`), no admin route writes one, and a support session acting as the person is refused."
---

# POST /me/documents/{key}/accept — accept the current version

- **Tier:** 2 · **Auth:** user · **Area:** documents
- **Test:** `test/endpoint/documents/documents.test.ts`

Records who, which version, when, the address the request came from, and the device the
client named (`X-Device-Id`, where it sent a valid one).

`version` is the version the person was **shown**, and it must be the current one. A client that
showed version 1 while version 2 took effect is told `409 documents.version_not_current`, with the
current number in the message, instead of having an acceptance of a text nobody is asked for
recorded in the person's name. Accepting twice is accepting once: one row, and the first moment
stands.

**🔒 Nobody accepts for somebody else.** The route takes the person from the session and nothing
from the body; S5's stray `userId` is refused by the schema. There is no admin write. A support
operator acting as the person is `403 documents.acceptance_is_personal`.

| #   | Given / When                                                       | Then                                                                           | Class              |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------ | ------------------ |
| S1  | the current version, with `X-Device-Id`                            | 200; one row: me, version 1, the device, an address; `acceptedAt` is the row's | happy + round-trip |
| S2  | the same again                                                     | 200; the same `acceptedAt`; still one row                                      | happy              |
| S3  | 🔴 an older version, one not yet in force, one that does not exist | 409 `documents.version_not_current` each, naming version 2; nothing written    | conflict           |
| S4  | an unknown document; one with nothing in force                     | 404 both                                                                       | notfound           |
| S5  | no `version`; a string for it; 🔒 a stray `userId`                 | 400 each; nothing written                                                      | validation         |
| S6  | no session                                                         | 401                                                                            | unauth             |
| S7  | 🔒 an access token minted for a support visit                      | refused; nothing written                                                       | forbidden          |
| S8  | a bearer session                                                   | 200; the row is that person's                                                  | happy              |

**Not applicable:** `list`, `locale`, `pii` (the answer is a key, a number and a time), `ratelimit` beyond the route's own 30 per 10 minutes.
