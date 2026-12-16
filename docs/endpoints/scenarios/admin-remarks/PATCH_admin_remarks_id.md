---
id: PATCH /admin/remarks/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/remarks.test.ts
dependsOn:
  - POST /admin/remarks/{targetType}/{targetId}
settings: []
i18n: n/a
notes: "The words are the author's alone; the pin is the record's, and any operator who can read the record may move it (#1121)."
---

# PATCH /admin/remarks/{id} — correcting one's own note

Two fields, each optional and each moving alone: the wording and the pin. Pinning is a patch rather than
its own endpoint because it is the same act — deciding what this note should look like on the record.

**Only the author may change the words.** Another operator holding the same capability, who can read the
note perfectly well, is refused 403 for a body. AC4, and it is the rule that makes a remark a claim by a
person rather than a shared field on the record. **The pin is different** (#1121, below): anyone who may
read the record may change `isPinned` alone.

The edit notifies only the handles it **added**, derived by re-parsing the previous body rather than from
a stored mention set — a stored set would be a second copy of a fact the text already carries, and it
would go stale the first time a remark was edited by a path that forgot to update it.

## Only the author, and the comment now says so (#1057)

`loadOwn`'s doc comment used to say editing is "the author's, **or a manager's**" and that anything
narrower "would mean a note nobody but its author could ever correct". Three lines below, both callers
did the narrower thing — AC4 asks for author-only — so the comment described the opposite of the
decision, directly above the check that implements it: the shape that gets "fixed" by widening the check.

It says what the code does and why now. A remark is the back office's record of how a record was
handled, attributed to its author and kept even when the customer it names is erased; a colleague who
could reword it would put words under somebody else's name, and one who could delete it could remove the
account of a decision. The departed-author concern is decided rather than left open: a stale note is
corrected by a **reply**, which keeps note and correction side by side. The one cost a reply cannot
answer — a pin only its author can lift — is **#1121**.

## The pin is the record's (#1121)

#1057's rule is about a remark's **words**: a colleague rewording one would put words under somebody else's
name. A pin is not words. It is how the record's notes are presented — `listRemarks` puts pinned notes
first — and a reply cannot move a pinned note down, so a pin by an operator who has left used to hold the
top of the record for good.

So any operator who may read the record may set `isPinned` alone, the way a pin in a shared channel
belongs to the channel rather than to whoever pinned it (Slack treats pins the same way). A request that
also carries a `body` is the author's, as before, and a colleague's is refused whole: nothing is written,
not even the pin. Every pin change is audited as `remark.pin` / `remark.unpin`, naming who moved it and
whose note it is, because it changes the first thing every reader of the record sees.

## An empty patch is refused (#1058)

`{}` used to be valid here: the service spread two empty objects into the update and Prisma wrote a row
that changed no column and advanced `updatedAt` — the timestamp an operator reads to know whether a note
has been revised since they last looked. It is a 400 now, and nothing is written.

The issue called this route the exception against twelve siblings. Measured, it was the other way round
— forty-three PATCH bodies accepted `{}` and twelve refused it — so the fix is the convention, enforced:
`spec-empty-patch` in `_conformance` fails on any PATCH body that accepts `{}`, with no allowlist.

## Scenarios

| #   | Given / When                                                           | Then                                                                                            | Class              |
| --- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a reword, then a pin, on the same note                                 | 200 for both; the row carries the new wording AND the pin — each field moved alone              | happy · round-trip |
| S2  | another operator holding the same capability                           | 403; the row is unchanged (AC4)                                                                 | 🔒 ownership       |
| S3  | an empty body                                                          | 400 `REQUEST_VALIDATION`; `updatedAt` unmoved (#1058)                                           | validation         |
| S4  | `authorId`, and a body past 5000                                       | 400 `REQUEST_VALIDATION` for both                                                               | validation         |
| S5  | an id that never existed                                               | 404                                                                                             | notfound           |
| S6  | a guest                                                                | 401                                                                                             | unauth             |
| S7  | a note on a record the caller may not reach                            | 404 before the author check — the target is what hides it                                       | security           |
| S8  | the author pins, is deactivated; a colleague lifts the pin             | 200; the pin is off, the words untouched, and both pin changes audited by who made them (#1121) | happy · round-trip |
| S9  | a colleague's body, alone or beside `isPinned`                         | 403 for both; neither the words nor the pin moved (#1121)                                       | 🔒 ownership       |
| S10 | an operator in another organisation lifts a pin on a root order's note | 404; the pin stays (#1121)                                                                      | 🔒 ownership       |

**Not applicable.** `conflict` — a patch states the end state and nothing collides. `list`,
`locale` — one row, the operator's own words. `pii` — as the create. `feature-gate`,
`ratelimit` — the target's capability, at the shared tier.

## What the sharp one is sharp about

**S2 asserts the row, not the status.** A 403 from a handler that had already written before refusing
would be indistinguishable by status alone, and the order of the author check against the update is
exactly what a refactor reorders. The claim is that nothing happened.

**S4 names `authorId` deliberately.** A patch that could move authorship would make S2 decorative: the
author-only rule is only as strong as the immutability of the field it reads. `additionalProperties:
false` is what enforces it, and asserting the 400 is what keeps that from being deleted as boilerplate.
