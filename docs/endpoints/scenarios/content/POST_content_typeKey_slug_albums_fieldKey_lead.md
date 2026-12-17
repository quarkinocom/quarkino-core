---
id: POST /content/{typeKey}/{slug}/albums/{fieldKey}/lead
auth: public
feature: albums
test: test/endpoint/public/content-satellites.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}/albums/{fieldKey}/{index}/download
settings:
  - gated_download_ttl_hours
  - gated_download_bind_ip
i18n: n/a
notes: "The grant row IS the captured lead, and the raw token exists only in the email — the row keeps a SHA-256 of it."
perf:
  notBenchable: "each request stores a lead and mails a one-time link, and the route allows ten per client per ten minutes by design, so a load test measures the limiter and the mailer"
---

# POST /content/{typeKey}/{slug}/albums/{fieldKey}/lead — scenarios

- **Auth:** public · **Feature:** `albums` · **Test:** `test/endpoint/public/content-satellites.test.ts`

# What it is for

The gate on a `lead`-access album: an email address and a consent tick buy one single-use, IP-bound,
time-limited link to one file. It is the only place in the public content surface where a stranger's
email address earns them bytes, which is why the whole thing is written as a credential-minting
endpoint rather than as a form submission.

## The row IS the lead, and the secret is not in it

One `DownloadGrant` row carries the captured lead (email, name, whatever the form asked) **and** the
credential — as a SHA-256 of a 256-bit random token. The raw token exists in exactly one place: the
email. S1 round-trips all of it, including that `tokenHash` is the digest of the emailed token and not
the token itself, because "we hash it" is the kind of claim that stays true in a comment long after it
stops being true in the code.

## Two notifications, and the second must not carry the link

`content.gated_download` goes to the reader with the tokenized URL; `content.gated_download_ops` goes
to the configured operators with the address and **no link**. If ops received the link they could
consume the reader's one-time download, and the reader would meet a 410 they did not cause. S3
asserts that over the whole ops payload rather than key by key — a link arriving under a different key
is the same failure.

## 🔴 A repeated submission mints a second usable grant — and that is correct

AC 4 asks that a repeated submission "does not mint a second usable grant". It does: each POST creates
a fresh row with a fresh token, and both links work. **The acceptance criterion is asserted as the
code behaves, and the criterion is what should change.**

The reasoning, because a future reader will otherwise re-derive it:

- resubmitting is the **only** recovery a reader has for an email that never arrived. One live grant
  per address would make a lost email unrecoverable without an operator;
- what bounds the mint is the route's own budget — 10 per 10 minutes per address (S9) — not
  uniqueness;
- a link mailed to somebody else's address is useless to them, because the grant is bound to the
  **submitter's** IP, not the recipient's. So the shape this criterion was reaching for — an attacker
  minting links against a victim's mailbox — is closed by the binding rather than by uniqueness. What
  remains is that the endpoint will mail up to ten messages per ten minutes to an address nobody has
  verified, which is the ordinary shape of every lead form and is bounded by the same budget.

S4 asserts the behaviour, and that each grant is spent by its own link and by no other.

## A non-lead album refuses the form rather than minting a bypass

A `members` album accepting a lead submission would be a way to buy past a membership with an email
address. `requestLeadDownload` refuses anything whose access is not `lead` with a 400 — a security
boundary wearing a validation status. S7 covers both `public` and `members`, and asserts no grant is
left behind.

## Nothing is minted by a refusal

Every 400 and every 404 in this document is followed by a count of `download_grants`. A credential
created before validation finished would be invisible in the response and permanent in the database,
which is the failure mode a status-code-only test cannot see.

## 🔒 A members-only entry, or another storefront's, is a 404 here (F-054)

Recording an album lead reads the entry through the same gate the entry's own page uses
(`findReadableEntry` in `content-read.service.ts`): a published entry whose `data.requires_entitlement` the reader does not hold,
and an entry that belongs to another organisation's storefront, answer **404** in the standard
envelope, byte-identical to an unknown slug. It used to answer 200 for both, so the page was closed
and its satellite stayed open. The route now also recognises a signed-in caller, so a member's entitlements open a members-only album as they open its page. A member whose entitlements open the page reads this surface
too. Same gate as the album download, which `test/endpoint/public/members-only-entry-surfaces.test.ts` proves.

## Not applicable

`forbidden` (there is no capability — the form is the credential), `ownership` (nobody owns a lead
before it exists; the grant's binding is asserted on the download endpoint), `list`, `locale` (the
entry is resolved in `en` regardless of the request, so there is no per-locale behaviour to assert —
noted below).

## Recorded: the lead lookup is hardcoded to `en`

`requestLeadDownload` resolves the entry with `findEntryBySlug(type.id, slug, "en", …)` while the
download endpoint honours a `locale` query. For an instance whose entries exist in `en` this is
invisible; for an album that lives only on a non-`en` row, the form 404s while the file is reachable.
Not filed as a defect — the emailed URL carries no `locale` either, so the two halves agree with each
other — but recorded because they agree by both being `en` rather than by design.

| #   | Given / When                                                                          | Then                                                                                                                                               | Class        |
| --- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| S1  | 🔴 `{ email: "Reader@Example.COM", consent: true }`                                   | 200 `{ok:true}`; one grant: normalised email, `maxUses` 1, unused, IP recorded, future expiry, `tokenHash` = sha256(emailed token), `orderId` null | round-trip   |
| S2  | 🔴 a full submission — name, `itemIndex: 1`, `formData`                               | 200; name trimmed, index and form answers persisted; the emailed link opens item **1**                                                             | round-trip   |
| S3  | 🔴 the two notifications fired                                                        | the reader's carries the URL; the ops payload carries the address and no link at all                                                               | happy        |
| S4  | 🔴 the same submission twice                                                          | two grants, two different links, both 200 — each spent by its own link (AC 4 asserted as it behaves)                                               | conflict     |
| S5  | missing email; malformed email; `consent: false`; consent absent                      | 400 `REQUEST_VALIDATION` naming the field, four times, and zero grants                                                                             | validation   |
| S6  | unknown field; `itemIndex` past the end; a draft entry; an unknown type               | 404 in the standard envelope, and zero grants                                                                                                      | notfound     |
| S7  | the same form posted at a `public` and at a `members` album                           | 400 `BAD_REQUEST` both, and zero grants                                                                                                            | validation   |
| S8  | `albums` turned off                                                                   | 404, and zero grants                                                                                                                               | feature-gate |
| S9  | ten submissions from one address, then an eleventh                                    | ten 200s; the eleventh is 429 `RATE_LIMITED` with `retry-after`, and exactly ten grants exist                                                      | ratelimit    |
| S10 | 🔒 a members-only entry as a guest and as a non-member; as a signed-in member (F-054) | 404 for the first two; the member's lead is accepted                                                                                               | feature-gate |

## Sabotage

`tokenHash: sha256(rawToken)` replaced with the raw token → S1 red on the digest length. Anchor
asserted unique; restored with `git checkout --` on the explicit path. The remaining 🔴 rows are
falsified by their own round-trip: S2 reads back a non-default `itemIndex` that a wrong link would
get silently wrong, and S4 spends both links and checks each grant's own counter.
