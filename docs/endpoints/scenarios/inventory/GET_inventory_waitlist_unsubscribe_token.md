---
id: GET /inventory/waitlist/unsubscribe/{token}
auth: public
feature: "—"
test: test/endpoint/inventory/waitlist.test.ts
dependsOn:
  - POST /inventory/waitlist
settings: []
i18n: n/a
notes: "Changes nothing: answers what the POST of the same path does, the same for every token, so a mail scanner that follows the link unsubscribes nobody (F-454)."
perf:
  notBenchable: "a constant answer from a link in one mail: it reads and writes nothing, so a load test measures the router"
---

# GET /inventory/waitlist/unsubscribe/{token} — scenarios

- **Auth:** public · **Permission:** none · **Rate limit:** bespoke, 20/minute keyed by address
- **Test:** `test/endpoint/inventory/waitlist.test.ts`

## A GET that writes nothing (F-454)

The link in the back-in-stock mail is a GET, and a mail client, a link scanner or a preview follows every
GET it sees. It used to unsubscribe, so a scanner took people off a list they never left. It now reads
nothing and writes nothing: it answers `{ ok: true, action: "unsubscribe", confirmWith: "POST" }`, the
same for a real token and for one never issued (a different answer would be a way to test tokens). The
state change is `POST /inventory/waitlist/unsubscribe/{token}`
(`POST_inventory_waitlist_unsubscribe_token.md`); the page the link opens sends it when the person
confirms.

## Not applicable

`unauth` and `forbidden` (public), `conflict`, `list`, `notfound` (a token is never looked up), `ownership`,
`feature-gate`, `locale`, `pii` (the body carries no data).

| #   | Given / When                                 | Then                                                                                      | Class      |
| --- | -------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------- |
| S1  | a real token, then one never issued          | 200 with the same body for both, and the row still has `unsubscribedAt: null` (**F-454**) | security   |
| S2  | a token of 129 characters                    | 400 `REQUEST_VALIDATION` in the envelope — the declared 128 is the real bound             | validation |
| S3  | 21 requests from one address inside a minute | the 21st is 429 `RATE_LIMITED` in the standard envelope                                   | ratelimit  |
