# T30.28 — Public forms & newsletter subscription

Endpoint QA for the six routes of issue #597 — the lead-capture surfaces, and the only writes in the
product that anybody on the internet can perform without a session.

`docs/endpoints/scenarios/{forms,newsletter}/*` (six) ·
`test/endpoint/forms/public-forms.test.ts` · `test/endpoint/newsletter/newsletter.test.ts` —
52 scenarios, three of them skipped against filed defects.

## 🔴 Three defects filed, one of them the sharpest this lane has found

**[#909](../../../../issues/909) — a stranger can restore a withdrawn marketing consent (high).**
The account branch of `subscribe()` is an unconditional upsert to `SUBSCRIBED` with
`unsubscribedAt: null`, plus `setMarketingConsent(userId, true)`. Nothing asks who is making the
request. So an account holder unsubscribes, anybody at all types their address into the storefront
footer, and they are back on the list with their account's consent flag flipped, no confirmation
email, and a `confirmedAt` timestamp asserting they consented at a moment they did not.

The reasoning in the code is that an account holder's address is proven by their having logged in.
That is true and it is not the question: it proves the address belongs to them, not that _they_ asked
to be put back on. The non-account branch does the opposite in the same situation — an unsubscribed
address with no account goes back to `PENDING` with a fresh token and a new confirmation email — and
that contrast is asserted as a passing scenario beside the skipped one, because it is the argument.

**[#908](../../../../issues/908) — the same endpoint is an account-enumeration oracle (medium).**
An address with an account answers `subscribed`; an address nobody has answers `pending`. Five per
ten minutes per source address, no session, linked from the footer. AC 4 asks for exactly the
opposite. The rest of the product is careful about this — the auth flows answer identically whether
or not the account exists — and this is the exception.

**[#910](../../../../issues/910) — a submission may reference any asset in the instance (medium).**
`findAssetsByIds` confirms the referenced asset rows exist and asks nothing else: not who uploaded
them, not for which form, not under which policy. So a guest may attach a case document, a data
export or another visitor's CV to a public lead, and the operator who opens it sees the file. Same
shape as [#898](../../../../issues/898) on the UGC path, where the check exists but skips both
unowned sides; here there is no check at all. Both are missing the same thing — a shared "may this
actor reference this asset".

## AC 1 — one request, every bad value, and the map names all of them

The validation scenario builds a form carrying every field type and sends **one** submission with a
bad value for each. A request per field would pass against a validator that stops at the first error,
which is the shape that makes a form unusable in practice: the visitor fixes one field, resubmits,
and is told about the next.

Two of the registry's answers were wrong once, and both are re-asserted here rather than trusted: a
ticked HTML checkbox posts the string `"on"`, which was read as `false` and recorded a yes as a no
with no error at all; and `Date.parse("3/4/2020")` is two different days depending on the reader.
Both now refuse rather than guess, and the happy-path scenario pins `"on"` arriving as `true`.

## AC 2 — the stored snapshot, and a count rather than an observation

`valuesJson` is the **cleaned** list — `{ key, label, type, value }` per field, in order — not the
raw payload, and the label is copied in so a submission stays readable after the form is edited or a
field retired. The scenario asserts the snapshot, the contact columns derived from it, and the linked
asset, because the 201 carries only an id and a fixed sentence.

The acknowledgement is asserted by **counting** the calls and reading the dedupe key, not by
observing that one happened. "Exactly once" is a claim about repetition, and a single-call assertion
does not test it.

## 🔴 A session's address wins over the payload

`contactEmail` is `activeAccount?.email ?? emailFromValues`. With a session present, the EMAIL field's
value is ignored for contact purposes — a submission made under your session always reaches you. The
scenario sends a _different_ address from a signed-in account and asserts both the stored row and the
acknowledgement's recipient. In any ordinary fixture the two are equal and the rule is invisible.

## 🔴 The honeypot answers 201, and that is the whole point

A filled trap returns the same message a real submission gets, with a null id. Asserting the 201
proves nothing; the scenario asserts **no row** and **no notification**. An implementation that stored
the row and merely hid it from the list would pass any status-code check.

Related and recorded rather than filed: `honeypotKey` is published in the public descriptor, because
the frontend has to know which input to hide. The trap therefore catches a bot that posts without
reading the descriptor — most of them — and not one that reads it first. Any server-rendered trap has
this property.

## AC 3 — single-use is a property of the row

`markNewsletterSubscriberConfirmed` nulls the token beside the status, so a replayed link cannot find
a row. The scenarios assert the **cleared column** as well as the redirect: an implementation that
kept the token and merely refused a second confirm would answer identically today and fail the day
somebody adds a resend path.

The sequence the criterion names is subscribe → confirm → unsubscribe → replay the confirm link. It
gets its own scenario rather than an inference, because the guarantee could be lost by a change
nobody would connect to unsubscription.

The unsubscribe token makes the **opposite** choice and it is the right one: it is kept, so every
footer link in every email ever sent keeps working, and `unsubscribedAt` records when the person
first withdrew rather than the last time they clicked a stale link. Getting that backwards is a
GDPR failure of the most ordinary kind — a person clicks unsubscribe in an old newsletter, is told
the link is invalid, and reasonably concludes they are still subscribed.

## AC 5 — refused, and refused _before_ storing

The upload service resolves the form, then the field, and only then hands the bytes to the media
layer. So an upload aimed at a non-FILE field, or at a key the form does not have, is a 400 with no
asset row and nothing in the bucket — and the scenarios assert the row count and the store's size,
not just the status. "Rejected" and "rejected before storing" are different claims, and only one of
them is what the criterion asks for.

## Recorded, not filed

- **A draft form and a disabled form are indistinguishable from a slug nobody has.** Three scenarios,
  and the assertion is that all three messages are _identical_ — three different messages would be
  three different facts about what exists.
- **Every newsletter outcome is a 302**, including the failures, because the caller is a mail client
  following a link. A scenario asserting a 404 for a bad token would be asserting a contract this
  surface deliberately does not have, so each one reads the `status` parameter of the Location header.
- **`publicFormSchema` is a real serialisation net**, unlike the UGC surface in this same lane where
  every response is `additionalProperties: true`. The leak scenario names which layer strips what, so
  a future reader knows the mapper is under test and the schema is the net beneath it.

## Every 🔴 scenario was proved able to fail

Fourteen sabotages, each applied at an anchor asserted unique, each restored with
`git checkout -- <path>`, and both the file count and the test count read on every run.

| #   | What was broken                                          | What went red                                                  |
| --- | -------------------------------------------------------- | -------------------------------------------------------------- |
| 1   | a DRAFT form becomes readable                            | `GET /forms/{slug}` S3                                         |
| 2   | a signed-in submitter's payload address is trusted again | `submissions` S4                                               |
| 3   | the honeypot stores the row it was supposed to drop      | `submissions` S5                                               |
| 4   | a FILE value stops being checked against real assets     | `submissions` S6                                               |
| 5   | the confirmation token survives its use                  | `confirm` S2, S3 **and** S5 — the whole of AC 3, from one edit |
| 6   | an expired confirmation link is honoured                 | `confirm` S6                                                   |
| 7   | the unsubscribe token is consumed like the confirm one   | `unsubscribe` S3                                               |
| 8   | a second unsubscribe click moves the date of withdrawal  | `unsubscribe` S3                                               |
| 9   | an unsubscribe stops reaching the account's consent flag | `unsubscribe` S2                                               |
| 10  | an already-subscribed address is mailed a second link    | `subscribe` S8                                                 |
| 11  | the upload stops checking the field is a FILE field      | `upload` S4 and S5 (AC5)                                       |
| 12  | the acknowledgement loses its dedupe key                 | `submissions` S10 (AC2)                                        |
| 13  | a failed field is skipped instead of reported            | `submissions` S3 and S12 (AC1)                                 |
| 14  | the hidden-field pass stops running                      | `submissions` S12                                              |

Sabotages 7 and 8 are worth reading as a pair: two different edits, one in the repository and one in
the service, both land on the same scenario — because that scenario asserts the token **and** the
timestamp, and the two halves of "idempotent" live in different files.

## Fast check

| Command                                                       | Result                        |
| ------------------------------------------------------------- | ----------------------------- |
| `npm run typecheck`                                           | clean, all four tsconfigs     |
| `npx vitest run test/endpoint/forms test/endpoint/newsletter` | 2 files, 49 passed, 3 skipped |
| `npx vitest run test/endpoint/_meta/`                         | 21 files, 146 passed          |

`npm run gen:inventory` re-run: all six rows complete and no further diff; generated files reverted
per the parallel-round rule. The scenario counts it derived:

| Endpoint                               | Scenarios |
| -------------------------------------- | --------- |
| `GET /forms/{slug}`                    | 6         |
| `POST /forms/{slug}/submissions`       | 13        |
| `POST /forms/{slug}/upload/{fieldKey}` | 10        |
| `POST /newsletter/subscribe`           | 10        |
| `GET /newsletter/confirm/{token}`      | 7         |
| `GET /newsletter/unsubscribe/{token}`  | 6         |

No benchmark (rule 7). The three rate-limited routes and the upload carry a `notBenchable` reason;
the two token redirects and the form descriptor are benchable and carry no `perf` key.

## Skipped

Three scenarios, each against a filed defect and each asserting the behaviour the endpoint should
have: `subscribe` S4 against [#908](../../../../issues/908), `subscribe` S5 against
[#909](../../../../issues/909), and `submissions` S7 against [#910](../../../../issues/910).

No file under `src/` is changed by this branch.
