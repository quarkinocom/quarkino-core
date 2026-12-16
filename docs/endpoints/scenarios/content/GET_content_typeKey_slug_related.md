---
id: GET /content/{typeKey}/{slug}/related
auth: public
feature: "—"
test: test/endpoint/public/content-read.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}
settings: []
i18n: per-locale
notes: "The support floor is on the wire so 'nobody saved this yet' can be told from 'not enough people did'."
---

# GET /content/{typeKey}/{slug}/related — scenarios

- **Auth:** public
- **Depends on:** `GET /content/{typeKey}/{slug}`
- **Test:** `test/endpoint/public/content-read.test.ts`

## An empty answer with its reason attached

"Entries the people who saved this also saved" is a recommendation, and a recommendation with too
little data behind it is worse than none — three people's favourites are not a pattern, they are
three people.

So the response carries `supportFloor` beside `related`, and an empty list is not ambiguous: a
client can tell "nobody has saved this yet" from "not enough people have saved it for us to say
anything", and can word the section accordingly instead of hiding it.

That the floor is on the wire at all is the decision worth recording. It could have been a private
threshold and an empty array, and then every client would have invented its own explanation for the
silence.

## A draft has no recommendations

Both a draft and an unknown slug are 404 — the same rule as every other read of an entry, applied
here because a recommendation surface that answered for a draft would confirm the draft exists.

| #   | Given / When                   | Then                                                           | Class    |
| --- | ------------------------------ | -------------------------------------------------------------- | -------- |
| S21 | a published entry nobody saved | 200 `{ related: [], supportFloor: <n> }` — the floor is stated | happy    |
| S22 | a draft, and an unknown slug   | 404 for both                                                   | notfound |

**Not applicable:** `validation` (paging is the shared list contract's), `round-trip` (read-only),
`unauth` and `forbidden` (public), `conflict`, `ownership`, `list` (the population is a
recommendation set, not a browsable collection — there is no filter or sort to assert),
`feature-gate`, `locale` (negotiated by the detail route's rule), `pii` (the response names entries,
never the people whose saves produced them — which is the whole reason for the floor), `ratelimit`
(app default).
