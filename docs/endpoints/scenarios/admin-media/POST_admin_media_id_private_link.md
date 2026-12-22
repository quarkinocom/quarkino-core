---
id: POST /admin/media/{id}/private-link
auth: admin
feature: "—"
test: test/endpoint/media/private-link.test.ts
dependsOn: []
settings:
  - media_private_link_ttl_seconds
i18n: en, fa
notes: "The link capability opens nothing by itself: the file's own content decides too."
---

# POST /admin/media/{id}/private-link — scenarios

- **Auth:** admin holding `media:private_link` (`private_links.create`) and the permission of the
  file's content · **Test:** `test/endpoint/media/private-link.test.ts`

Mints a signed link to one variant of a private file (#158 E, ADR D-010). The link lasts
`media_private_link_ttl_seconds`, held between 30 and 600 seconds, and is audited when minted and
again when used.

## The permission of the content, not of the library

A private file belongs to something: a lead's submission, a payment, a claim, a comment. Holding the
link capability does not make an operator a reader of all of them. The file's content decides:

| The file               | Also asks for |
| ---------------------- | ------------- |
| a comment's attachment | `ugc.view`    |
| a `claim_evidence`     | `claims.list` |
| anything else          | `media.view`  |

…in the file's organisation, unless that permission reaches every organisation. A file the operator
may not open is the same 404 the public route gives, so the endpoint confirms nothing.

A file whose record has a stricter door of its own is refused and sent there: a case document keeps
its single-use, minter-bound link from its case (#894); a submission's file and a payment receipt
are opened from the submission and the payment, whose doors check more than a permission and an
organisation. A reusable link must never stand in for any of them.

| #   | Given / When                                                           | Then                                                     | Class      |
| --- | ---------------------------------------------------------------------- | -------------------------------------------------------- | ---------- |
| L3  | a private file, an operator who may open it                            | 201 `no-store`; a `/media/private/` URL, 120 s           | happy      |
| L2  | an unknown variant                                                     | 404 `media.media_variant_not_found`                      | validation |
| L3  | after the mint                                                         | an audit row `media.private_link_minted`                 | round-trip |
| L1  | no credential                                                          | 401                                                      | unauth     |
| L1  | an operator without `media:private_link`                               | 403                                                      | forbidden  |
| L1  | 🔴 the link capability alone; a library reader for a submission's file | 404 `media.media_not_found`                              | forbidden  |
| L1  | an unknown id                                                          | 404, the same body as another organisation's             | notfound   |
| L2  | a case document; a public file                                         | 409 `media.private_link_case_document` / `…_public_file` | conflict   |
| L1  | 🔴 another organisation's file, by an operator of a company            | 404 `media.media_not_found`; its own file 201            | ownership  |
| L7  | the lifetime set to 5, 300 and 99 999                                  | 30, 300 and 600 seconds                                  | happy      |

**Not applicable:** `locale` — the response carries no text. `list`, `pii` — one link, which names
no person.

**Round-trip:** L3 reads the audit row the mint wrote.

**Perf:** pending — the coordinator benches per area after merge.
