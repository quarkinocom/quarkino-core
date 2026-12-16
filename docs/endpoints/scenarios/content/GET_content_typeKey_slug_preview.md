---
id: GET /content/{typeKey}/{slug}/preview
auth: public
feature: "—"
test: test/endpoint/public/content-read.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}/page
settings:
  - content_preview_secret
i18n: n/a
notes: "🔴 The token opens one door, not the building — and all four ways of failing are the same 401."
perf:
  notBenchable: "an editor's draft preview, reached only with a token an editor mints for one entry and version; uncached by design, and nobody from the public waits on it"
---

# GET /content/{typeKey}/{slug}/preview — scenarios

- **Auth:** public, HMAC token
- **Depends on:** `GET /content/{typeKey}/{slug}/page`
- **Test:** `test/endpoint/public/content-read.test.ts`

## Four ways to fail, one answer

No token, a tampered signature, an expired token and a token minted for another entry all return the
same `401` with the same body. Which of the four went wrong is not a visitor's business, and telling
them would be an oracle: "your token is expired" says the slug is a real draft, which is what an
embargoed page is trying not to say.

The tampering case flips **one byte of the signature**, so the payload still parses and only the HMAC
disagrees. A truncated or garbage token is refused by the shape check before the signature is ever
compared, and would prove nothing about the comparison — a real forgery is well-formed.

The expiry case mints a token with a negative time-to-live. It is the case the existing
service-level suite does not cover, and it is the one that matters most in practice: a preview link
pasted into a chat outlives the review it was made for, and a token that never expired would be a
permanent public URL for a draft.

## The token opens one door

S29 asserts the draft is still `404` on its slug route, on its composed page and on its url-key
**while the same token works on the preview route**. Both halves in one scenario, because either
alone passes against a system that let the token widen access: checking only that preview works says
nothing about the other addresses, and checking only that they 404 says nothing about whether the
token did anything.

## No secret, no preview

An instance that never configured `content_preview_secret` refuses every token, including a
well-formed one. A shop that has not turned preview on has no preview, and a token minted against a
guessed secret must not become one.

| #   | Given / When                                                            | Then                                                          | Class  |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------------------- | ------ |
| S27 | 🔴 a valid, unexpired token                                             | 200 with the composed draft, `Cache-Control: no-store` — AC 3 | happy  |
| S28 | 🔴 no token · a tampered signature · an expired token · another entry's | 401, identical body for all four — AC 3                       | unauth |
| S29 | 🔴 the same draft on its slug, page and url-key, with the token valid   | 404 on all three while preview returns 200 — AC 3             | happy  |
| S30 | a valid token on an instance with no preview secret                     | 401                                                           | unauth |

**Not applicable:** `validation` (a missing or malformed token is S28's 401, deliberately not a 400 —
a validation error would distinguish the failures), `round-trip` (read-only), `forbidden` (the token
is the whole authorisation and its absence is a 401), `notfound` (a real draft and an unknown slug
both answer 401 without a token, which is the point), `conflict`, `ownership`, `list`,
`feature-gate`, `locale`, `pii` (the payload is a draft the token's holder is entitled to see),
`ratelimit` (app default).
