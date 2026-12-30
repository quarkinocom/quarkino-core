---
id: GET /media/private/{token}
auth: public
feature: "—"
test: test/endpoint/media/private-link.test.ts
dependsOn:
  - POST /admin/media/{id}/private-link
settings:
  - media_private_link_ttl_seconds
perf:
  notBenchable: "a token minted for one file a few minutes earlier, which the benchmark's fixtures cannot hold; the path is one HMAC, one indexed read of the asset and the same object stream `GET /media/{assetId}` is measured on"
i18n: en, fa
notes: "The token is the whole credential: one 404 for every failure."
---

# GET /media/private/{token} — scenarios

- **Auth:** none; the signed token is the credential · **Test:** `test/endpoint/media/private-link.test.ts`

Streams the one variant of the one private file a link names (#158 E, ADR D-010). The token is an
HMAC-SHA256 under the instance's own `media_link_key` over the asset, the variant, the expiry and
the operator who minted it, compared in constant time. It is not single-use: its lifetime bounds
it, and each use writes an audit row in the minter's name.

The response is never cached (`private, no-store`, no ETag, no 304) and is sent with
`Referrer-Policy: no-referrer`, so the address never leaves in a header. The request logger writes
the path with the token censored. The file is read again on every use: a file deleted, made public
or quarantined since the link was made is refused.

| #   | Given / When                                                                                              | Then                                                                                                                                                                             | Class     |
| --- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| L3  | a link just minted                                                                                        | 200, the bytes, `private, no-store`, `no-referrer`, audited                                                                                                                      | happy     |
| L4  | 🔴 the variant or the asset changed in the payload, the expiry pushed, the MAC altered, a malformed token | 404 `media.private_link_invalid`, every one                                                                                                                                      | notfound  |
| L4  | 🔴 the link after its lifetime                                                                            | 404 `media.private_link_invalid`                                                                                                                                                 | notfound  |
| L5  | the file quarantined, or made public, after the mint                                                      | 404                                                                                                                                                                              | notfound  |
| L4  | a link to the thumbnail                                                                                   | serves the thumbnail and cannot be made to serve the original                                                                                                                    | ownership |
| L6  | 🔴 the same private file at `/media/{id}`, `/original`, a variant, its key                                | 404, and none of its bytes                                                                                                                                                       | ownership |
| L7  | 🔴 storage does not hold the file                                                                         | 404 `media.media_not_found`, and no audit row (#192)                                                                                                                             | notfound  |
| L9  | 🔴 the audit row cannot be written                                                                        | a file a person sent: 503 `media.private_link_not_recorded` and none of its bytes; a file of the library: 200, and the loss is logged (#356)                                     | conflict  |
| L8  | 🔴 the header that lets another origin embed a file                                                       | `Cross-Origin-Resource-Policy: same-origin`: the link is opened as a page or a download, which the header does not restrict, and no other site may embed it (#192)               | ownership |
| L10 | 🔴 a refusal asked for as `text/html`, in Persian; a link that ended; every other `Accept`                | the same status as a page in that language, "Try again" on the 503 and not on the 404, `no-store`, a CSP of `default-src 'none'`, nothing of the token or the file; the envelope | failure   |

L7 and L8 are in `test/endpoint/media/public-file.test.ts`.

**Not applicable:** `unauth`, `forbidden` — no session is asked for; the token is the credential.
`validation` — a malformed token is the same 404 as a forged one, on purpose. `list`, `locale`,
`pii` — a file's bytes, served to whoever an operator gave the link to.

**Round-trip:** L3 reads the download's audit row.

**Perf:** not benchable as such; see the front matter. The stream is `GET /media/{assetId}`'s.
