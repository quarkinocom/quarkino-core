---
id: POST /me/media/{id}/private-link
auth: user
feature: "—"
test: test/endpoint/media/my-private-link.test.ts
dependsOn: []
settings:
  - media_private_link_ttl_seconds
i18n: refusals are message keys
notes: "🔴 A capability mint for a person's own file: ownership is decided before any other answer, so no refusal confirms a stranger's file exists."
perf:
  notBenchable: "metered — 30 an hour per actor; a load test measures the limiter, and each call mints a capability"
---

# POST /me/media/{id}/private-link — scenarios

- **Auth:** user; the asset id is the only input and the owner comes from the session
- **Test:** `test/endpoint/media/my-private-link.test.ts`

A person opens a private file they uploaded: an identity card sent to complete a profile, a CV
attached to an application (#178). The link is the one `POST /admin/media/{id}/private-link` mints,
signed and short-lived, and it carries a mark that it is the person's own: neither the mint nor the
download writes an audit row (#178, decision 3).

## Who owns a file

The uploader, through an upload door, while every record that uses the file is theirs
(`ownsPrivateFile`, ADR D-010):

| Condition                                   | Why                                                                                         |
| ------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `createdById` is the caller                 | the record alone is not enough: the kernel cannot name the person of every module record    |
| the upload carried an intent                | a library upload is the organisation's; an operator who loses a role keeps no way to it     |
| every usage is the caller's post or profile | attached to anybody else's record, it is theirs now; an unknown kind of record fails closed |

Ownership is read again when the link is opened: a file attached to somebody else's record after
the mint stops opening.

| #   | Given / When                                                     | Then                                                     | Class      |
| --- | ---------------------------------------------------------------- | -------------------------------------------------------- | ---------- |
| P2  | 🔴 the uploader of a private file sent through an upload door    | 201 `no-store`; the link serves the bytes                | happy      |
| P2  | after the mint and the download                                  | no audit row; an operator's link to it audits both ends  | round-trip |
| P1  | no credential                                                    | 401                                                      | unauth     |
| P3  | 🔴 another person's file; a guest's upload                       | 404 `media.media_not_found`, the body of an unknown id   | ownership  |
| P4  | 🔴 attached to another person's post, or to an operator's record | 404; a link minted before stops opening                  | ownership  |
| P5  | 🔴 a library upload by the caller                                | 404                                                      | forbidden  |
| P6  | attached to the caller's own post, or their own avatar           | 201                                                      | happy      |
| P7  | a public file; a submission's file or a receipt                  | 409 `…_public_file` / `…_opened_elsewhere`, to the owner | conflict   |
| P7  | an unknown cut                                                   | 404 `media.media_variant_not_found` to the owner only    | validation |
| P3  | an unknown id                                                    | 404, the same body as another person's                   | notfound   |

**Not applicable:** `locale` — the response carries no text. `list`, `pii` — one link, which names
no person.

**Round-trip:** P2 opens the minted link and reads the audit table.

**Perf:** not benchable (metered).
