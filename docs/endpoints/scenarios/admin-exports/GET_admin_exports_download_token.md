---
id: GET /admin/exports/download/{token}
auth: admin
feature: "—"
test: test/endpoint/admin/exports.test.ts
dependsOn:
  - POST /admin/exports/
  - GET /admin/exports/jobs/{id}
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "The only endpoint here that hands over the file. The link is bound to the operator, the token is stored hashed, and three of the four refusals are byte-identical."
perf:
  notBenchable: "each request consumes a single-use fixture — a job, a file in storage and a token that must be minted by a real run; a load test would measure the fixture builder"
---

# GET /admin/exports/download/{token} — scenarios

- **Auth:** admin · **Permission:** none beyond being an administrator; the binding is
  `requestedById`
- **Test:** `test/endpoint/admin/exports.test.ts`
- **See also:** `GET /admin/exports/jobs/{id}/download`, the same file by its job, for the export the
  worker built: the token reaches only the runner that built the file (F-249).

## The link is the operator's, not the file's

A signed URL that only checked its own signature would work for anybody who ever saw it — and export
links get forwarded, pasted into tickets and left in inboxes. The binding to `requestedById` is what
makes that survivable, and it is the whole difference between a signed link and a merely long one.

Removing it reddens S3 **and** S5, which is worth noting: S5 compares the refusals byte for byte, so
a wrong-operator request that suddenly succeeds changes what it is being compared against. A sabotage
that reddens two scenarios has not necessarily proved two things.

## 🔴 Hashed at rest, and "not equal to the token" is the weak form

The acceptance criterion is that a leaked row — a database backup, or an export of the transfer table
itself — cannot fetch anybody's file. The existing integration assertion is `tokenHash !== token`,
which a truncation or a reversible encoding satisfies.

S2 asserts the column **is** the SHA-256 of that exact token, and that the plaintext appears nowhere
on the row. Storing a reversible encoding on both sides — so that the lookup and the download still
work perfectly — reddens S2 and nothing else in the file. That is the sabotage the weaker assertion
cannot see.

## 🔴 Four refusals, three of which must be indistinguishable

Telling "not yours" apart from "never existed" is how a token space gets probed: a prober who can
distinguish the two learns which tokens are real. So the three are compared **byte for byte** rather
than by status code, which would not notice a differing message key.

| Presented                             | Answer                                                                                |
| ------------------------------------- | ------------------------------------------------------------------------------------- |
| a real token, by another operator     | 403 `transfer.download_refused`                                                       |
| a token that never existed            | 403, byte-identical                                                                   |
| any token after the job was cancelled | 403, byte-identical — a cancelled job holds no token, so this **is** the previous row |
| a real token whose file has aged out  | 404 `transfer.download_expired` — deliberately different                              |

The expiry is allowed to differ and must: an operator whose link has aged out needs to know the file
is gone rather than that they are looking at the wrong thing.

There is a fifth branch in `resolveDownload` — a job with a token that is not `READY` — and it is
unreachable here. `tokenHash`, `objectKey` and `expiresAt` are written in the same update that sets
`READY`, so no row can hold a token without being ready. It became reachable through
`GET /admin/exports/jobs/{id}/download` (F-249), which reaches a job by id, so since then it is
checked **before** the expiry branch: a queued job has no expiry yet, and is refused, not "expired".

## The file is an attachment, and never cached

A CSV rendered in the browser is a stored-XSS surface on our own origin, and there is no case for
previewing an export in a tab. `Cache-Control: private, no-store` — the body is one operator's
private file, and the storage layer's default of an immutable one-year cache is exactly wrong for it.

## Scenarios

| #   | Given / When                                                                 | Then                                                                                                                                                                  | Class     |
| --- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| S1  | A finished export collected by its requester                                 | 200 with a non-empty body, `Content-Disposition: attachment`, `Cache-Control: private, no-store`                                                                      | happy     |
| S2  | 🔴 The row behind that link                                                  | `tokenHash` is the SHA-256 of the token presented, and the plaintext appears nowhere on the row                                                                       | pii       |
| S3  | 🔴 The same link presented by another operator                               | 403, while the same link is 200 for its requester in the same test — the premise asserted, not assumed                                                                | ownership |
| S4  | 🔴 A token that never existed                                                | 403, byte-identical to S3's body                                                                                                                                      | notfound  |
| S5  | 🔴 Any token presented after the job was cancelled                           | 403, byte-identical to S3's body — because a cancelled job holds no token, this is the same case as S4                                                                | forbidden |
| S6  | 🔴 A real token whose `expiresAt` has passed                                 | 404 `transfer.download_expired` in the standard envelope, and a body that differs from S3's                                                                           | notfound  |
| S7  | The same link collected twice                                                | 200 both times, and two separate audit entries — an export downloaded twice is two disclosures of the same file, and an entry on the request alone could not say that | happy     |
| S8  | No session; a signed-in customer                                             | 401; 403                                                                                                                                                              | unauth    |
| S9  | 🔴 the audit row cannot be written; the file has personal columns, then none | 503 `transfer.download_not_recorded`, no byte; 200                                                                                                                    | failure   |

**Not applicable.** `validation` — the token is a path parameter with a declared length range, and
the route has no body and no querystring schema. `conflict` — a read; repeated collection is S7 and
is a success. `feature-gate` — not behind a flag. `locale` — the response is a file. `list` — a
single object. `ratelimit` — not rate-limited; the control is the token's binding and its life, and
a limit here would refuse an operator re-downloading their own file.

## Perf

`notBenchable` — each request consumes a single-use fixture. A load test would measure the builder,
not the route.
