---
id: GET /me/cases/{id}/documents/{docId}/download
auth: user
feature: "—"
test: test/endpoint/cases/case-documents.test.ts
dependsOn:
  - POST /me/cases/{id}/documents/{docId}/download-token
settings: []
i18n: n/a
notes: "Since #894 the token is bound to its MINTER and the caller's access is re-checked when it is spent; all four clauses of AC 2 hold."
perf:
  notBenchable: "redeems a single-use, IP-bound download token: every request after the first is refused, so a load test measures the refusal"
---

# GET /me/cases/{id}/documents/{docId}/download — scenarios

- **Auth:** user, **and** a freshly minted single-use token
- **Depends on:** `POST /me/cases/{id}/documents/{docId}/download-token`
- **Test:** `test/endpoint/cases/case-documents.test.ts`

## AC 2 has four clauses and all four hold (#894)

> _"A download token is short-lived, single-use and bound to the case and the caller — reuse,
> expiry and use by another user each fail with the documented status."_

Reuse is a 410, expiry a 403, a foreign address a 403 — and **use by another user was a 200**.
`redeemDownloadToken` checked the token, its use, its expiry and the minting address and never the
caller, while `mintDownloadToken` next door already ran `accessibleDocument` and refused a stranger.
The hole was only in redemption, and "same address" is a household, an office, a school or a mobile
carrier's NAT — while the raw token travels in a **query string**, so it reaches access logs, proxy
logs and the browser's own history.

**Two checks now, and they answer different questions.**

1. `grant.mintedById === caller` — a token found in a log is useless to anybody but the person it was
   issued to, including an administrator who could have minted their own.
2. `accessibleDocument(caller, …)` — the same check the mint runs, re-evaluated at the moment the
   bytes leave, so an access withdrawn during the token's two minutes stops it. The minter check alone
   would pass that.

Both refuse with the **404** every other document-not-yours answer on this surface gives, so a token
cannot become an oracle for which document ids exist. A row minted before the column existed has no
recorded minter and is refused: failing closed on a two-minute single-use token costs one re-mint.

The download's audit row now names the caller. It named nobody, which for the one action this surface
exists to control is an audit trail that cannot answer its own question — and the grant records
`mintedById` and `usedById` so the two agree even if the audit row is rotated away.

**#945 is the same defect on the admin route.** One `redeemDownloadToken` serves both, so they were
repaired together; see `admin-cases/GET_admin_cases_id_documents_docId_download.md`.

## The four headers are not decoration

An identity document rendered inline in the site's origin, or sniffed by the extension, is the
failure `attachment` + `nosniff` + a sandbox CSP + `private, no-store` exist for. They are asserted
together on the success path, because a partial set reads as compliance and is not.

## The verdict still applies

A token establishes that this person may see this **file**. It says nothing about the bytes, and an
infected document is not made safe by its audience being authorised — so
`isServableToAuthorised` still gates the stream and only the privacy half of the media rule is
waived (M60 T60.6).

## 🔴 Single use is guarded TWICE, and either guard alone holds — measured

Removing the early `if (grant.usedAt) throw GoneError` leaves every scenario green. So does making
`consumeCaseDownloadToken`'s `updateMany` unconditional. Only removing **both** turns the reuse
scenario red.

That is not a weak test; it is a correctly redundant implementation, and the redundancy is load
bearing in a way a single-threaded test cannot show. The early check is a fast path with a precise
message. The conditional update — `where: { id, usedAt: null }` — is the one that makes two
simultaneous redemptions safe: it is a single atomic statement, and exactly one of them gets
`count === 1`. A read-then-write pair would let both through.

Recorded because the obvious "simplification" is to delete one of them, and the test suite would say
nothing. The one to keep is the conditional update.

## A refused redemption must not spend the token

S4 checks `usedAt` after a foreign-address refusal. A guard that consumed first and checked second
would turn a mistyped address into a lost download, and the person would have to mint again for a
reason nothing told them.

| #   | Given / When                                                          | Then                                                                                                | Class      |
| --- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 the owner redeems a live token                                     | 200 with the bytes; the four headers; `usedAt` stamped                                              | round-trip |
| S2  | 🔴 the same token again (AC 2)                                        | 410 — held by **two** guards; see the measurement above                                             | conflict   |
| S3  | 🔴 a token past its two minutes (AC 2)                                | 403                                                                                                 | validation |
| S4  | 🔴 a token redeemed from another address (AC 2)                       | 403, **and the token is not spent**                                                                 | validation |
| S5  | no token at all, then a token nobody minted                           | 400, then 403                                                                                       | validation |
| S6  | no credentials, holding a valid token                                 | 401 — possession of the link is not a session                                                       | unauth     |
| S7  | another signed-in user, same address, holding the token (**#894**)    | 404 — the same answer an unknown document id gives, and the token is not spent                      | ownership  |
| S7b | the minter redeems after the document's owner changed underneath them | 404 — access is re-checked when the token is SPENT, not when it was minted                          | ownership  |
| S7c | the audit log after a successful download                             | one `case_document.downloaded` row naming the caller; the grant records `mintedById` and `usedById` | pii        |

**Not applicable:** `forbidden` as a class of its own (the 403s above are the token's own checks
rather than a capability), `notfound` (a document whose asset is gone is a 404, exercised by the
delete scenarios next door), `feature-gate`, `locale`, `list`, `pii` (the response IS the
person's document — the seam is what this endpoint guards), `ratelimit` (app default; single use is
the stronger bound).
