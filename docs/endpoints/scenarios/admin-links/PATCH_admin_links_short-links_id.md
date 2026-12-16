---
id: PATCH /admin/links/short-links/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/short-links.test.ts
dependsOn:
  - POST /admin/links/short-links
settings:
  - redirect_allowed_hosts
  - storefront_url
i18n: n/a
notes: "The key is immutable. Supplying one target field alone now moves the link; supplying both without a targetType is a 422 (#1009, repaired in W7.24)."
---

# PATCH /admin/links/short-links/{id} — scenarios

- **Auth:** admin · **Permission:** `links.edit` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/short-links.test.ts`

## The key is not in the body, and that is the design

`updateShortLinkBodySchema` declares `targetType`, `targetUrl`, `targetEntryId`, `expiresAt`, `enabled`
and `note`. It does not declare `key`, and `additionalProperties: false` turns an attempt into a 400
naming the field. A short code is printed on things; changing it is not an edit, it is a new link and a
dead one. S8 asserts the refusal, because an immutability that nothing checks is a convention.

`minProperties: 1` refuses an empty patch, and the 400 it produces names the field `_` — the
validation mapper has no field to blame for a whole-object keyword. It is not wrong, but an operator
reading "`_`: Invalid value." learns nothing; recorded here so the next reader knows the `_` in S7 is the
contract rather than a test artefact.

## 🔴 Two write paths used to accept a change and discard it — #1009, repaired in W7.24

`resolveTarget` was called with `{ ...row, ...input }`, so `input.targetType` was never undefined and
the inference that would have read the kind from whichever target field was supplied was dead. The
row's existing kind always won:

- `{ targetUrl: "/moved" }` on a link pointing at an entry → **200**, `targetUrl` came back null, the
  entry unchanged.
- `{ targetEntryId: <a real entry> }` on a link pointing at a URL → **200**, `targetEntryId` came back
  null, the old URL still live.

Spelling `targetType` out always worked. So the endpoint was correct for the caller who sent both
fields and silently wrong for the one who sent the field the schema says is enough.

The kind is now decided from what the PATCH supplied, **before** the merge, and both directions move
the link. Both target fields at once with no `targetType` is a **422 naming both** — inferring a kind
from the one field somebody set is one thing, choosing between two targets they both named is
another. S6 still asserts the explicit form, which is what made S4 and S5 findings rather than an
untested guess.

## 🔴 The entropy re-check is off for the default case

**#1007.** The guard is `if (visibility === "private" && row.isManual)`, and the comment above it says
it exists so that "a link pointed at a DRAFT after being created against a published entry would
otherwise keep its short key". A GENERATED key — the default, and what every automatically minted link
has — is not covered, so the case the comment describes is the case that gets through: a 7-character
key repointed at a draft stays 7 characters. Nothing leaks today, because the resolver refuses to
resolve an unpublished entry, which is why the issue is `priority::low` — but the defence the module was
built around is off for the common path. S9 asserts the current behaviour.

## The allow-list applies here too, and that needed checking

The existing suite drives `OPEN_REDIRECT_EVASIONS` through the CREATE. `updateShortLink` reaches the
same `validateRedirectTarget` through the same `resolveTarget`, but through a different call site, and
"the same function is called" is exactly the claim that turns out to be false often enough to be worth a
scenario. S10 drives one evasion through the PATCH.

## Not applicable

`list`, `conflict` (the key cannot be changed, so there is nothing to collide), `feature-gate`, `locale`,
`ratelimit` (tier `authenticated-write`, derived and centrally asserted; see the list endpoint's note).

| #   | Given / When                                                        | Then                                                                                                                                        | Class              |
| --- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | `{ enabled: false }` on a live link, then the link is followed      | 200 with `enabled` false; the row says so; `/s/{key}` now answers the uniform 404                                                           | happy · round-trip |
| S2  | `{ note: "retired after the spring push" }`                         | 200; the note persisted; nothing else on the row changed                                                                                    | happy · round-trip |
| S3  | `{ expiresAt: <future> }` then `{ expiresAt: null }`                | 200 both times; the expiry is set and then cleared — null means "never", not "leave it alone"                                               | happy · round-trip |
| S4  | `{ targetUrl: "/moved" }` on a link pointing at an ENTRY            | 200; the link becomes a URL link, the entry id nulled, and `/s/{key}` follows (#1009)                                                       | happy · round-trip |
| S5  | `{ targetEntryId: <a visible entry> }` on a link pointing at a URL  | 200; the link becomes an ENTRY link and stops serving the old URL (#1009)                                                                   | happy · round-trip |
| S5b | both target fields, no `targetType`                                 | **422** naming both — the one case inference cannot resolve; naming the type is the way out (#1009)                                         | validation         |
| S5c | `{ note: "…" }` — a patch naming no target                          | 200 and the target untouched; the refusal does not fire on an ordinary patch (#1009 AC2)                                                    | happy              |
| S6  | `{ targetType: "URL", targetUrl: "/moved" }` on the same ENTRY link | 200; the type, the URL and the null entry id all as asked — the explicit form works                                                         | happy · round-trip |
| S7  | `{}` — an empty patch                                               | 400 `REQUEST_VALIDATION`; the field is named `_`, the whole-object keyword having nothing to blame                                          | validation         |
| S8  | `{ key: "spring" }`                                                 | 400 `REQUEST_VALIDATION` naming `key` — a printed code is not editable                                                                      | validation         |
| S9  | a GENERATED 7-character key repointed at a draft                    | 200 and the key unchanged — the entropy re-check misses the default case (#1007)                                                            | security           |
| S10 | `{ targetType: "URL", targetUrl: <an evasion from the corpus> }`    | 422 `VALIDATION_FAILED` on `targetUrl` — the update reaches the same validator as the create                                                | validation         |
| S11 | a manual key's link repointed at a draft                            | 422 naming `targetEntryId` — the half of the re-check that does fire                                                                        | security           |
| S12 | an id that never existed                                            | 404 `NOT_FOUND` in the standard envelope                                                                                                    | notfound           |
| S13 | a patch, then the audit log                                         | one `short_link.update` row naming the actor, the key and the resulting `enabled`                                                           | round-trip         |
| S14 | a URL link created in organisation A, patched by an operator in B   | 404 `NOT_FOUND` and the note unchanged; the owner's own PATCH then lands — 200 (#1006)                                                      | ownership          |
| S15 | an admin lacking `content:manage`, then a customer, then no cookie  | 403 `FORBIDDEN`, 403, then 401 with no `details.fields` whatever the body                                                                   | forbidden · unauth |
| S16 | a supervisor with `content:manage` at `all_orgs`, acting in another | the note lands (200); repointing at an entry of THEIR organisation is 422 `targetEntryId`; an entry of the link's owner lands (200) (#1006) | ownership          |

## 🔴 S4 and S5 need TWO sabotages, and that is the argument for the fix

The obvious way to prove the pair was to repair the inference — read the kind from whichever target
field the patch supplied — and watch both go red. Tried **inside `resolveTarget`**, it does not work:
preferring the supplied `targetEntryId` reddens S5 and leaves S4 green; preferring `targetUrl`
reddens S4 and leaves S5 green. Each ordering fixes one direction by breaking the tie in that
direction, and after the merge both fields are populated, so there is nothing left to say which the
operator meant.

🔴 **That experiment measured the layer, not the problem, and the conclusion it produced —
"inference cannot be made correct here" — was wrong.** The information is not destroyed; it is
destroyed _by the merge_, and the merge happens in `updateShortLink`. Deciding the kind from
`input` **before** the spread has the answer in hand: exactly one target field is set, and which one
it is IS the operator's intent. W7.24 does that, and both S4 and S5 move.

What survives from the original analysis is the genuinely ambiguous case — both fields, no type —
which no amount of looking earlier can resolve, and which is now the 422. So the old conclusion was
right about one case and generalised from it. **An experiment run at the wrong layer proves a limit
of that layer.**

## 🔴 S1's round-trip has two halves and only one of them is the row

Asserting `enabled: false` on the response and on the row proves the column was written. It does not
prove the link stopped working — the resolver reads `enabled` itself, and a resolver that ignored the
column would leave both those assertions green. So S1 follows the link afterwards and asserts the
uniform 404. That is the assertion that fails if the disable becomes decorative.
