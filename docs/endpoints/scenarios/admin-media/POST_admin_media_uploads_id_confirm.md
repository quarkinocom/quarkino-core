---
id: POST /admin/media/uploads/{id}/confirm
auth: admin
feature: "—"
test: test/endpoint/admin/media-upload-confirm.test.ts
dependsOn:
  - POST /admin/media/uploads
i18n: n/a
notes: "Redeems the grant: verifies the object, sniffs the bytes, applies the policy recorded on the GRANT, and writes the asset the in-process path would have written. Idempotent, and the grant row is the lock."
---

# POST /admin/media/uploads/{id}/confirm — scenarios

- **Auth:** admin · **Permission:** `media.create` · **Feature:** none
- **Depends on:** `POST /admin/media/uploads`
- **Test:** `test/endpoint/admin/media-upload-confirm.test.ts`

## The consequence half of the milestone

The mint creates a capability. This turns a written object into an `Asset` — and the bar it has to
clear is that the row is **the same one the in-process upload would have written for the same
bytes**, column for column. Two upload paths that disagree about what a file is would mean the
answer depended on how the bytes travelled, which is exactly what a storage mode must not change.

`test/integration/upload-mode-parity.test.ts` proves that equality directly, and
`test/integration/upload-confirm.test.ts` owns the rest of the behaviour. This document points at
them rather than restating them; the scenarios below are the four the route adds.

## Same permission as the mint, and deliberately not metered

`media.create`, not a second right. An operator who could mint but not confirm would fill the bucket
with objects nobody could turn into assets — the worst of both, and a way to spend storage with
nothing to show for it.

No rate limit either. The spend already happened at the mint, so throttling here would leave
paid-for objects unclaimed and push callers into abandoning uploads they have already made. The
limit belongs on the capability, not on its redemption.

## Three things the request cannot influence

**The policy is the grant's.** Not one named now. A policy supplied at confirm would let a caller
mint under a permissive rule and redeem under a stricter-sounding one, or the reverse.

**The declared type is an input to the check, never the answer.** The bytes are sniffed, and a
disagreement is a refusal. The declaration is what the sniff is checked _against_.

**The size comes from storage.** `headObject().contentLength` is what the policy is applied to, not
the number the caller declared at mint — and it is read before the fetch, so an object over the
ceiling is never held in memory.

The original name is likewise the one recorded at mint, because a name given twice can differ and the
second would be judged by a rule the first passed.

## The ordering is the whole of the concurrency answer

The obvious arrangement — create the asset, then mark the grant — was written first and fails: two
confirms both miss the checksum dedupe, both create, and the loser dies on the `storage_key` unique
constraint with a raw Prisma error.

Claiming the grant **first** makes the grant row the lock. Exactly one call moves it out of
`PENDING`, only that call writes, and the loser follows the winner and returns its asset. So the
second caller gets a 200 with the same asset rather than an error, which is what makes a retry after
a lost response safe.

The status is **200 whichever way it went** — never 201 on the first and 200 on the second. Whether
this call was the one that created the asset is not the caller's business; the asset is.

> The related race on the **in-process** path — two concurrent uploads of identical bytes — is
> filed rather than fixed, because `storeAccepted` is shared by five upload paths and was not that
> task's to change alone. Recorded here so the next reader does not mistake this endpoint's
> solution for a global one.

**This is the idiom, and it is not the norm.** A single-use token, nonce or state transition is safe
only when the claim is a conditional write that exactly one caller can win, performed _before_ the
work it authorises. `claimPendingGrant` is that. Three sibling surfaces are not, and each is filed:
#1003 (a preview token's nonce spent after the apply, so two simultaneous applies both succeed),
#1018 (an OTP code read and checked in one call and consumed unconditionally in another, so it can be
spent twice) and #1019 (`claimPaymentTransaction` does a check-then-act on status, so two concurrent
receipts both proceed). Read this endpoint as the worked example of the pattern those three are
missing, rather than as evidence the pattern is applied everywhere.

## The refusals, and why each status is the one it is

| Situation                                     | Status  | Why not the neighbour                                                                                |
| --------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------- |
| No such grant, or somebody else's             | **404** | A distinct answer for "exists but not yours" would tell one tenant that another's grant exists       |
| The grant is valid, nothing was uploaded      | **409** | The caller may use this grant; there is simply nothing there yet. A 404 would say the grant is wrong |
| The grant is `EXPIRED`, `SWEPT` or `REJECTED` | **410** | Gone, not missing — the capability existed and has lapsed                                            |
| The bytes are not what the policy allows      | **422** | The grant and the object are both real; the content is not acceptable                                |

The staging object is deleted after a successful confirm, best-effort: a failure there leaves an
object the sweep will collect, which is strictly better than failing a confirm that has already
produced a valid asset.

## 🔴 Two keys, and an assertion that named the wrong one

Found by sabotage, against this file's own test.

Scenario 1 asserts that the storage key does not travel. The first version named the **grant's
staging key** and was **blind**: a sabotage that put `asset.storageKey` into the DTO _and_ declared
it in the response schema left the scenario green. After a confirm the asset lives at a
**content-addressed** key, which is not the staging key the grant was minted under — so the leak
did not contain the string the assertion was looking for.

There are two keys on this path and the test now names both, plus the raw bucket host, because the
client's `url` is a proxied media URL and never a bucket one.

The layering behaves exactly as the mint document describes, and the sabotage pair shows it:

| What was broken                                   | Result                                                                  |
| ------------------------------------------------- | ----------------------------------------------------------------------- |
| the DTO carries `storageKey`                      | **green** — `fast-json-stringify` strips what the schema does not model |
| the DTO carries it **and** the schema declares it | **red**                                                                 |

So the schema is the layer doing the stripping, the mapper is the layer that does not produce, and
only breaking both answers whether the test can see the field at all. A single-layer green here says
the other layer held; it says nothing about the test.

## Why this file exists beside the mint's

The mint suite's storage double is **deliberately empty**, with a comment saying why: a plausible
object in that fixture would let route-level cases drift into asserting pipeline behaviour against a
fixture that never resembles one. Correct — and it leaves the confirm's contract _when there is an
object_ unasserted at the wire. The four scenarios below are the ones neither that file nor the
service suites can make.

Scenario 3 is the sharpest of them, and it is the one case for this whole programme in miniature.
The service narrows by the organisation it is **handed**, and a service test passes that actor in
directly — so no service test can prove the **wiring**, only the narrowing. Sabotaging the controller
to hand over the root organisation instead of the acting one turns this scenario red and leaves every
integration test green.

That is the defect shape found five times elsewhere in this lane. See #1025 for why it recurs: the
accessor here takes its scope as a **required positional parameter**, while `findEntryById` has no
organisation axis at all and is called 32 times against `findEntryInOrganization`'s 4.

## Scenarios

| #   | Given / When                                       | Then                                                                                                                                                               | Class                |
| --- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------- |
| 1   | 🔴 A grant with real bytes behind it               | 200 with the asset DTO; the row's organisation is the grant's; **neither** the staging key nor the asset's own key appears in the body, and the URL is the proxy's | `round-trip` · `pii` |
| 2   | 🔴 The same confirm twice                          | 200 both times, the same asset id, **one** asset row                                                                                                               | `conflict`           |
| 3   | 🔴 Another organisation's grant, through the route | 404 **byte-identical** to a made-up id's; no asset, the grant still `PENDING`, the object untouched                                                                | `ownership`          |
| 4   | 🔴 A grant whose status is `EXPIRED`               | 410, nothing created, the object left for the sweep                                                                                                                | `notfound`           |

**Already covered and not restated.** The gate (401 for a guest, 403 for a customer and for an
operator without the right), the 404 for an unknown id and the 409 for a grant nobody uploaded to are
`media-upload-grant.test.ts` G9. The asset's equality with the in-process path, the staging cleanup,
the sniffed-type refusal, the racing confirms, the checksum dedupe, the two-policy separation and
both size ceilings are `test/integration/upload-confirm.test.ts`.

**Not applicable.** `validation` — the only input is a path parameter; there is no body, and a
malformed id is the 404 of the mint suite's G9. `happy` beyond scenario 1 — the second input worth
having is the second _call_, which is scenario 2. `list` — one asset. `locale` — no translatable
content. `feature-gate` — the mode gates the sibling local-upload route, not this one. `ratelimit` —
deliberately unmetered, for the reason above.
