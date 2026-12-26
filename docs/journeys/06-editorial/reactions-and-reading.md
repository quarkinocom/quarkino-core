# Reactions, reading depth and related entries

Three small things under a page: "I liked this", how far people actually read, and "who saved this
also saved". The first is an act of an account. The second is a silent measurement. The third is made
once a day out of what people saved.

## Who, and what must be true first

- **Reactions:** a signed-in customer, and a type with `engagement.reactions` on; a thumbs-down needs
  `engagement.negativeReactions` as well. Off, unknown and unpublished are one 404, so that nobody can
  learn which surfaces exist.
- **Depth:** anybody who may read the entry.
- **Related:** anybody who may read the entry; pairs exist only after the daily run and only where 5
  different people saved both.
- **Setting** `engagement_reactions_per_minute` (default 20). Depth is fixed at 60 a minute.

## The map

```mermaid
flowchart LR
  read["Reading an entry"] --> react["React"]
  react -->|"guest: 401"| login["Sign in"]
  react --> counts["Counts on the entry"]
  read --> beacon["Depth beacon on leaving"]
  beacon --> visit{"A visit to attach to?"}
  visit -->|"yes"| maxi["Keep the greatest claim"]
  visit -->|"no"| nothing["Nothing, still 204"]
  read --> rel["Related list"]
  fav["Saved by 5 people together"] -->|"daily run"| rel
```

## Journeys

### J1. Say I liked it, or change my mind

**Where they are.** On an entry, with a thumbs-up and its count; their own mark is in
`engagement.reactions.mine` if they are signed in.

1. Press → `POST /content/{typeKey}/{slug}/react` `{value: 1}` (or -1) → 200 `{likeCount,
dislikeCount, myReaction}`. The page may move the number at once and correct it from the answer.
2. Press again → the page sends `{value: 0}`, which clears.

**Result.** One mark per account and entry.

**If, and else.**

| What is different                           | The answer                                  | What the person sees                         | What they can do                                 |
| ------------------------------------------- | ------------------------------------------- | -------------------------------------------- | ------------------------------------------------ |
| Guest, or session expired                   | 401, before anything else is looked at      | Sign in; the page presses for them on return | Sign in                                          |
| Reactions off, draft, unknown, other locale | 404 `content.not_found`, one body           | Put the number back                          | Nothing                                          |
| -1 where not offered                        | 400 `content.negative_reaction_not_offered` | A bug in the page                            |                                                  |
| A value other than 1, -1, 0                 | 400 `REQUEST_VALIDATION`                    |                                              |                                                  |
| 21st in a minute                            | 429                                         | Put the number back, say nothing             | Wait. The budget is per account, not per address |
| Second click, lost network, retry           | 200, the same totals                        | Nothing                                      | Setting the same value twice is the same         |
| Two devices                                 | The last one wins, the counts stay right    |                                              | The row of the entry is locked while counting    |

**What else changes.** The counts on the entry. Every refusal is counted against the address in the
abuse counter that can end in a block (`04-instance`). No event, no mail, no audit. The composed page
is not refreshed by this call (_unverified_ whether its stored counts matter to a storefront).

**Order and time.** Reactions are per entry and locale, each sister its own.

**Can it be taken back.** Yes, with 0.

### J2. The page reports how far I read

**Where they are.** Leaving the page; the person does nothing and sees nothing.

1. On leaving or hiding → `POST /content/{typeKey}/{slug}/depth` `{dwellSeconds, scrollDepth}` as a
   beacon → 204.

**Result.** If a counted visit exists for this reader and entry, it keeps the greatest figures ever
claimed, cut to 1800 seconds and 100 percent, and remembers that it was cut.

**If, and else.** Not readable → 404. Outside the declared bounds (more than 86 400 seconds or 1000)
→ 400. More than 60 in a minute → 429. No visit, already too old, storage failing → 204 all the same,
on purpose. Nobody is ever shown any of it.

**What else changes.** The figures feed the entry's reading report (`15-data-support`), where a rate
is shown only from 20 samples up.

**Order and time.** Beacons come twice and out of order; the maximum makes that harmless. A page
rendered from the composed page has a visit too, since that read counts one (F-393, see
[reading the site](reading-the-site.md)).

**Can it be taken back.** No.

### J3. See what else people like me saved

**Where they are.** At the end of an entry.

1. `GET /content/{typeKey}/{slug}/related` → at most 20 entries with title, address and type, and
   `supportFloor: 5`.

**Result.** A short list, or none.

**If, and else.** Nothing qualifies, which is usual on a young site → 200 with an empty list: hide the
block, do not fill it with "popular". Not readable → 404. An entry since unpublished, restricted to a role (#336), or members-only
for this reader, is left out.

**What else changes.** Nothing. **Order and time.** Rewritten once a day in one transaction, so a run
that fails leaves yesterday's list. Only `favourite` counts, not `watch` or `follow`
[src/services/content/related-entries.service.ts]. The floor is a privacy rule with a database check
behind it, and not a setting. The list mixes types. An entry related in another language is replaced by
its published sister in the reader's language where one exists; without one it stays, in its own
language (F-391). With a storefront key only that organisation's entries are listed, and each row is
judged with the entitlements of its own organisation (F-392).

**Can it be taken back.** Un-saving takes effect at the next run.

## Seen as a product

1. **Fixed (F-054):** reacting resolves the entry through `findReadableEntry` with the reader and storefront (src/services/content/entry-reaction.service.ts), so a restricted entry is the same 404 as a missing one.
2. **Fixed (F-391):** `relatedEntriesFor` takes the reader's language and swaps an entry of another
   language for its published sister in that language (src/services/content/related-entries.service.ts).
   By design, as the code's comment states, an entry with no sister in the reader's language is still
   listed in its own language rather than dropped.
3. **Fixed (F-392):** each related row is judged with the entitlements of its own organisation, held per
   organisation (`entitlementsOf` in src/services/content/related-entries.service.ts), not with the first
   row's.
4. A refused reaction counts towards an address block. An office behind one address, with a page that
   offers a thumbs-down wrongly, can talk itself into a block.
5. To decide: should reactions be shared by sisters? A translated article starts again at 0.

## Operations told here

| Operation                               | Journey | Scenario document                                                                 |
| --------------------------------------- | ------- | --------------------------------------------------------------------------------- |
| `POST /content/{typeKey}/{slug}/react`  | J1      | [scenario](../../endpoints/scenarios/content/POST_content_typeKey_slug_react.md)  |
| `POST /content/{typeKey}/{slug}/depth`  | J2      | [scenario](../../endpoints/scenarios/content/POST_content_typeKey_slug_depth.md)  |
| `GET /content/{typeKey}/{slug}/related` | J3      | [scenario](../../endpoints/scenarios/content/GET_content_typeKey_slug_related.md) |
