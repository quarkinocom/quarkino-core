---
id: POST /cases/track
auth: public
feature: "—"
test: test/endpoint/cases/cases.test.ts
dependsOn:
  - POST /me/cases/{id}/submit
settings:
  - "case type config: guestTracking"
i18n: n/a
notes: "🔴 The timeline items declare additionalProperties:true — the explicit map is the only guard."
---

# POST /cases/track — scenarios

- **Auth:** public
- **Depends on:** `POST /me/cases/{id}/submit`
- **Test:** `test/endpoint/cases/cases.test.ts`

## 🔴 There is no serialisation net on the timeline

`caseTrackSchema` declares `timeline: { items: { type: "object", additionalProperties: true } }`,
so Fastify strips **nothing** from a timeline entry. And a `CaseEvent` row is not a small thing: it
carries `note` — free text an officer wrote — plus `actorId`, `fromStatus` and a `metadata` bag.

The only thing between an operator's note and an unauthenticated page is the explicit three-field
map in `trackCase`:

```ts
timeline: events.map((e) => ({
  type: e.type,
  toStatus: e.toStatus,
  at: e.createdAt.toISOString(),
}));
```

That is a good pattern and it currently holds. It is also one `...e` away from publishing an
officer's assessment of an applicant. So the leak assertion is written over the **whole serialised
body**, with an event deliberately seeded carrying a note, an actor and a risk score — and there is
a second assertion on the exact key set of the body and of a timeline entry, so growing the map is a
decision that turns a test red rather than a diff nobody reads.

`expectNoPii` cannot carry this: its list is credential material, and none of a note, an officer's
id or a risk score is on it.

## Three ways to be refused, and they must be one answer

A wrong tracking code, a right code with the wrong address, and a code whose case type does not
enable `guestTracking` are all 404 — and all **byte-identical**. Each distinction would be a
different oracle: a code alone telling a caller whether it is real, an address alone telling them
whether that person has a case here, and the type refusal telling them a code exists but is private.

The scenarios compare the bodies rather than the status codes, because all three already agree on
the status.

## Two secrets, and the second one is the point

Tracking is deliberately gated on **code + owner's address together**. A tracking code travels on
paperwork and in email subject lines; an address is guessable. Either alone is weak, and requiring
both is what makes a public tracker acceptable at all.

| #   | Given / When                                                              | Then                                                                           | Class      |
| --- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------- |
| S1  | a submitted case, its code and the owner's address                        | 200 with the code and status; `private, no-store`                              | happy      |
| S2  | 🔴 an event carrying a note, an officer id and a risk score               | none of them, nor the case id, the owner's address or the answers, in the body | pii        |
| S3  | 🔴 a wrong code, then a wrong address                                     | 404, **byte-identical** — neither half is an oracle                            | notfound   |
| S4  | 🔴 a case whose type does not enable guest tracking                       | 404, identical to an unknown code                                              | notfound   |
| S5  | a missing address, a missing code, a malformed address, an extra property | 400 `REQUEST_VALIDATION` naming the field                                      | validation |
| S6  | a **different** input: the address in upper case                          | 200 — matched case-insensitively, as every other lookup does                   | happy      |
| S7  | 🔴 a successful lookup, with the row read before and after                | the case and its events are **unchanged** — a POST that writes nothing         | round-trip |

## It is a POST that writes nothing, and that is worth an assertion

The method is a POST because the tracking code and the address must not travel in a URL — not
because anything is created. A tracker that appended a "viewed" event, or stamped the case, would be
a public endpoint mutating a row for somebody who proved only that they hold two strings. S7 reads
the case and its event count before and after.

**Not applicable:** `unauth` and `forbidden` (the endpoint is public by design — that is what makes
S2 the sharp row), `conflict`, `ownership` (there is no caller identity;
the two secrets are the equivalent), `feature-gate` (the case type's `guestTracking` flag is the
gate and S4 is its scenario), `locale`, `list`, `ratelimit` (app default — worth revisiting if the
tracker is ever advertised, since it is a guessing surface).
