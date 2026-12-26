---
id: POST /forms/{slug}/submissions
auth: public
feature: "—"
test: test/endpoint/forms/public-forms.test.ts
dependsOn:
  - GET /forms/{slug}
  - POST /forms/{slug}/upload/{fieldKey}
settings:
  - lead_notification_emails
i18n: the acknowledgement copy is resolved in the request locale
notes: "🔴 A signed-in submitter's contact email comes from the ACCOUNT, never the payload — the one place spoofing is refused rather than validated."
perf:
  notBenchable: "rate-limited — 10 submissions per 10 minutes; a load test measures the limiter"
---

# POST /forms/{slug}/submissions — scenarios

- **Auth:** optional — a session links the submission to an account and changes whose address is trusted
- **Test:** `test/endpoint/forms/public-forms.test.ts`

## AC 1 — a client-only rule is not a rule

Every field type in the form is validated server-side by the shared field registry, and each failure
lands in `details.fields` under the field's own key. The scenario sends **one** request with a bad
value for every type at once and asserts the map names each of them — a request per field would pass
against a validator that stops at the first error, which is exactly the shape that makes a form
unusable: the visitor fixes one field, resubmits, and is told about the next.

Two of the registry's answers were wrong once and the corrections are worth re-asserting here rather
than trusting: a ticked HTML checkbox posts the string `"on"`, which was read as `false` and recorded
a yes as a no with no error; and `Date.parse("3/4/2020")` is two different days depending on the
reader. Both now refuse rather than guess.

## AC 2 — the round trip is the snapshot, not the answers

`valuesJson` stores the **cleaned** list — `{ key, label, type, value }` per field, in order — not the
raw payload. The label is copied in deliberately, so a submission stays readable after the form is
edited or a field is retired. The scenario asserts the stored snapshot, the contact columns derived
from it, and the linked asset id, because the 201 carries only an id and a thank-you message.

The acknowledgement fires **exactly once**, and that is asserted by counting the calls rather than
by observing one: the notification carries a `dedupeKey` of `form-ack-<submission id>`, which is a
promise about repeated delivery that a single-call assertion would not test.

## 🔴 A signed-in submitter cannot post somebody else's address

`contactEmail` is `activeAccount?.email ?? emailFromValues ?? null`; a submission with neither an email
nor a phone is refused with 400 `form.contact_required`, and one with only a phone is stored with a null
email (a database check holds that one of the two is set). With a session present the account wins
and the payload's EMAIL field is ignored for contact purposes — a submission under your session
always reaches you. It is one of the few places in the product where a mismatch is silently corrected
rather than refused, and the reason is sound: the visitor typed their own address into a form and the
session is the stronger evidence.

The scenario sends a _different_ address in the payload from a signed-in account and asserts the row
carries the account's. Without it, the two are equal in every ordinary fixture and the rule is
invisible.

## 🔴 Only a proved address is thanked — F-059

The EMAIL field of a form is whatever the sender typed, and the acknowledgement used to be mailed to it,
so a public form let anyone have the instance mail any address with a name of their choosing. The
thank-you mail now goes only to a signed-in account's **verified** address. A guest gets the thank-you on
the page and no mail; an account whose address is not verified gets none either. The form's own
recipients (`notifyEmails`) are still told, and the submission is stored as before. Asserted by S10b in
`test/endpoint/forms/public-forms.test.ts` ("S10b 201 🔒 — a guest is thanked on the page, and no mail
goes to the address they typed (F-059)"); S10 now counts the single acknowledgement for a verified
signed-in submitter.

## 🔴 The honeypot answers 201 and stores nothing

A filled trap returns `{ id, message }` — a random id of a stored submission's shape and the same message a real submission gets, so a robot cannot tell the two apart (F-624). Asserting
the 201 proves nothing; the scenario asserts **no row exists** and **no notification fired**. An
implementation that stored the row and merely hid it would pass any status-code check.

## 🔴 A FILE value was checked for existence, not for ownership — fixed in W6.23

`findAssetsByIds` confirmed the referenced asset rows existed. Nothing checked that the asset was
uploaded _for this form_, by this submitter, or under the form's upload policy — so any asset id in
the instance could be attached to a public submission, and an operator opening the lead saw it.
[#910](../../../../issues/910), the same shape as [#898](../../../../issues/898) on the UGC
attachment path, filed separately because it is a different door into the same room.

**Both doors are now one rule.** `src/services/media/asset-intent.ts` answers "may this actor
reference this asset, here?" and each surface maps its reasons to its own vocabulary — a form gives
one 422 per field, the UGC door keeps its 403. Three parts, each separately reachable:

1. **The intent.** An upload records what it was FOR when the bytes are accepted:
   `form_field:<formId>:<fieldKey>`. A reference naming anything else is refused, including the
   empty intent that every other upload door writes — a media-library file, a case document, an
   import.
2. **The actor.** The actor who uploaded is the actor who may reference, and _nobody_ is an actor:
   a guest may reference only an unowned asset, and a member only their own. Both directions were
   holes on the UGC door, where each operand of the ownership expression was conditional.
3. **The spend.** A reference is single-use. Two anonymous visitors of one form are both
   `createdById: null`, so no ownership rule can tell them apart; single use shrinks "any guest may
   reference any guest's upload to this field" to "…in the window before the uploader submits",
   which is as far as an unauthenticated surface goes without giving the visitor an identity.

**Ownership could not have carried this on its own**, which is why the column exists.
`createdById` is null for every guest upload — so it separates no two guests — and identical for
every upload by one member, so it would not stop that member attaching their own case document.
What an upload was FOR is a fact only the upload holds.

**The intent is part of the asset's DEDUPE KEY**, and that is not incidental. `Asset` is deduped on
`[checksum, uploadPolicyId, organizationId]`: without the intent there, a visitor attaching one
document to two questions would get the row stamped for the first field back from the second
upload, their second reference would be refused, and re-uploading could never clear it, because
identical bytes dedupe to the same row every time. S17 is that scenario.

🔴 **The refusal message is the same for all four reasons, deliberately.** "That file is not yours"
and "no such file" would together make an unauthenticated endpoint an oracle for which asset ids
exist. Which means no endpoint scenario can say WHICH reason refused it — so S7…S7d each change
exactly one thing from S14's happy path, and the four reasons are asserted directly in
`test/unit/asset-reference-rule.test.ts`.

## 🔒 A form answers on its own organisation's storefront only (F-056)

A submission is resolved inside the organisation of the storefront key the request carries. A form that
belongs to another organisation answers **404**, in the same envelope and with the same message as an
unknown slug, so a key for one storefront can neither read, fill in nor upload to another's form, and
cannot tell that the slug exists there. Without a storefront key the instance's own organisation
answers, as before. Proved in `test/endpoint/forms/public-forms.test.ts`.

## Scenarios

| #    | Given / When                                                                                     | Then                                                                                                                                               | Class        |
| ---- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| S1   | A guest submits a valid answer to every field type                                               | 201 `{ id, message }`; the row's `valuesJson` is the ordered cleaned snapshot                                                                      | happy        |
| S2   | A **different input**: a signed-in submitter, minimal answers                                    | 201, the row linked to the account, `contactName` from the account when the form asks for none                                                     | happy        |
| S3   | 🔴 One request, one bad value per type (AC1)                                                     | 422 `VALIDATION_FAILED` whose `details.fields` names **every** offending key, not the first                                                        | validation   |
| S4   | 🔴 A signed-in submitter whose payload carries a different address                               | the row's `contactEmail` is the account's — the payload cannot speak for the session                                                               | round-trip   |
| S5   | 🔴 The honeypot field is filled                                                                  | 201 with a string `id`, **no** row, and **no** notification                                                                                        | happy        |
| S6   | A FILE field referencing an asset id nobody has                                                  | 422 naming that field, and no row                                                                                                                  | validation   |
| S7   | 🔴 A FILE field referencing an asset uploaded for ANOTHER form, same visitor                     | 422 naming the field, no row, and the asset's intent is **not** spent                                                                              | ownership    |
| S7b  | 🔴 …or for another FIELD of the same form                                                        | 422 — which is what makes the per-field upload policy (#821) worth anything                                                                        | ownership    |
| S7c  | 🔴 A guest submitting a MEMBER's upload, form and field agreeing                                 | 422 — only the actor differs, so only the actor rule can refuse it                                                                                 | ownership    |
| S7d  | 🔴 A member claiming a GUEST's upload                                                            | 422 — the other unowned side, the one #898 names on the UGC door                                                                                   | ownership    |
| S8   | A DRAFT form, a DISABLED form, an unknown slug                                                   | 404 three times                                                                                                                                    | notfound     |
| S9   | A form with no EMAIL and no PHONE field, submitted by a guest                                    | 400 `form.contact_required` — the lead needs a way back to its sender                                                                              | validation   |
| S9b  | A guest answering a form whose only contact question is a PHONE                                  | 201; the row carries the phone and a null `contactEmail`                                                                                           | round-trip   |
| S10  | 🔴 A valid submission by a signed-in, verified account (AC2)                                     | exactly one `form.submission_ack`, carrying the submission's dedupe key                                                                            | round-trip   |
| S10b | 🔴 A guest submits with a typed address; then an account whose address is unverified (**F-059**) | 201 with the thank-you message; **no** acknowledgement is sent, the lead notification to the form's own recipients still is, and the row is stored | pii          |
| S11  | A form naming ops recipients, then one naming none                                               | the lead notification fires for the first and is skipped for the second                                                                            | round-trip   |
| S12  | Keys the form does not define, and an answer to a hidden field                                   | the extras are ignored and never stored; the hidden answer is refused                                                                              | validation   |
| S13  | Eleven submissions inside the window                                                             | 429 in the standard envelope                                                                                                                       | ratelimit    |
| S14  | 🔴 A guest's own upload, then a member's own (AC2/AC5)                                           | 201 both times, and the accepted reference spends the intent                                                                                       | happy        |
| S15  | 🔴 The same upload referenced by a second submission (AC3)                                       | 422, and the first submission stands                                                                                                               | ownership    |
| S16  | 🔴 A media-library asset id in a FILE field                                                      | 422 — an upload that declares no intent matches no reference                                                                                       | ownership    |
| S17  | 🔴 The SAME bytes uploaded for two fields of one form                                            | two assets, both accepted — the intent is part of the dedupe key                                                                                   | round-trip   |
| S18  | 🔒 a published form of organisation A, requested with organisation B's storefront key (F-056)    | 404, and no submission row is stored                                                                                                               | feature-gate |
| S19  | 🔴 `Accept-Language: fa`, then `en`, and the trap filled (#341)                                  | the thanks in the body and the mail are in that language; the trap answers the same words                                                          | locale       |

**Not applicable:** `unauth`/`forbidden` — the endpoint is public and a session only adds. `conflict`
— a resubmission is a second lead, not a duplicate; deduplication is the operator's job downstream.
`list`, `feature-gate`. `pii` is S10b, and is folded into S4 and the descriptor's own scenario: the 201 body is an
id and a fixed sentence.
