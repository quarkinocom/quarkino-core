---
id: POST /admin/form-fields/
auth: admin
feature: forms
test: test/endpoint/admin/form-fields.test.ts
dependsOn:
  - POST /admin/upload-policies/
settings: []
i18n: n/a
notes: "A configuration accepted here becomes a rule on an unauthenticated endpoint. #824 closed: the 422 it answers for an unknown upload policy is now declared, found by the derived thrown-status guard rather than by hand. #833/#822 closed: every config rejection is a 422 naming its field, and an impossible length range is refused on create and on the merged edit."
---

# POST /admin/form-fields/ — declaring a reusable field

- **Auth:** admin (`forms.create` ← `forms:manage`) · **Feature:** `forms`
- **Test:** `test/endpoint/admin/form-fields.test.ts`
- **Named references (#932):** `test/endpoint/admin/named-reference-refusals.test.ts` — the 422-with-its-field rows, beside the 404 control

## Why this endpoint is not ordinary back-office CRUD

The row it writes is a **validation rule on a public, unauthenticated endpoint**. Once the field
is attached to a published form, `POST /forms/{slug}/submissions` enforces its `minLength`,
`maxLength`, `options` and type against whatever a stranger sends. Nothing else about this bundle
matters as much as that, and it is why S14 follows a length range out of the admin API and watches
the public endpoint obey it, rather than stopping at the 201.

The corollary is that a bad configuration accepted here is not an admin-panel annoyance. It is a
rule nobody can satisfy, on a page nobody is watching.

## Where the refusals happen, and why here

Three rules are enforced at definition time rather than at use time, and the reason is stated in
the service: refusing a key the operator just typed is a correction; refusing it later is an
outage for whoever is filling the form.

- A choice type (`SELECT`, `MULTISELECT`, `RADIO`) must carry at least one option. Anything else
  must not, and stray options are nulled out rather than stored — a text field silently holding
  options would be a field the builder draws twice.
- Only a `FILE` field may carry `config`.
- A named `uploadPolicyKey` must resolve to a policy that exists.

## The 422 the route did not declare (#824, closed)

The third of those answers **422 `VALIDATION_FAILED`** with `uploadPolicyKey` named in
`details.fields`. That was always the right answer — `assertUploadPolicyExists` raises a
`ValidationError`, which is this codebase's 422, and naming the offending property is exactly what
the bundle's first acceptance criterion asks for, and exactly what
`docs/api-contract-standards.md` §1 now states as the rule: a reference **named in a body** is a 422
carrying its field. Only the declaration was wrong — the route listed `400`, `401`, `403`, `404` and
`409`, so 422 was absent from the generated OpenAPI document.

🔴 **Nothing caught it, and the issue said what would.** The conformance sweep checks that every
_declared_ error uses the shared envelope and never compares a status actually returned against the
set declared; #824's own text proposed "a sweep that drove each operation's known error paths and
asserted the status was declared". W7.6 built the static form of exactly that —
`test/endpoint/_meta/thrown-status-declarations.test.ts`, which walks each handler's chain for the
classes it can throw — and it found both routes and added the declaration before anybody came back
to this issue. S7 asserts the live behaviour, including the named field; the declaration is now the
guard's.

## The range nobody checked (#822, closed)

`minLength` and `maxLength` were validated independently — both `integer`, `minimum: 0` — and never
against each other. `minLength: 10, maxLength: 5` was a 201, and the field it created could not be
satisfied by any answer: three characters is "at least 10", fifteen is "at most 5", zero is
"required". Measured against the public endpoint; the table is on **#822**.

This was the sharpest example of the framing above. The admin API reported success, the form
rendered normally, and the only evidence was a pair of contradictory inline errors in front of a
visitor who could not act on either.

Now **422 `content.field_length_range_impossible`**, naming **both** bounds in `details.fields` —
told only `minLength` is wrong, an operator cannot know whether to raise the ceiling or lower the
floor. The `PATCH` checks the **merged** result, because lowering only `maxLength` under a stored
`minLength` is exactly the request a check on the payload alone cannot see. `min === max` is
accepted: a single-value range is a configuration, not a mistake. Same check, same message key and
the same posture as the content surface got in wave 6 (#832) — this is the surface that faces the
public, and it was the one without it. S15 drives both paths.

## `assertSurfaceAllows` is the second gate, and the schema is the first

`createField` calls `assertSurfaceAllows("form", body.type)` so a form cannot declare a
`REFERENCE` or an `ALBUM` field. Today the request schema's own `type` enum already excludes those,
so the call refuses nothing that reaches it — which is deliberate and documented in the guard
itself: it is written first so that when the enums are retired and the schemas widen to registry
keys, the allow-list is already load-bearing rather than added on the day the hole opens.

Recorded here because it changes what a sabotage of that function would prove. Breaking
`assertSurfaceAllows` leaves these scenarios green, and the reason is the layer above it, not a
weak test. `editField` does not call it at all, and that is currently harmless for the same reason.

## Acceptance criterion 3 — the FILE field's upload policy, end to end

The criterion reads: "A file-upload field's MIME allowlist and size cap round-trip and are enforced
on the public upload route." Its premise is half stale, and saying so is more useful than working
around it.

Since M36 T36.1b a FILE field does **not** carry a MIME allowlist or a size cap. It carries
`config.uploadPolicyKey`, a reference to an `UploadPolicy` row holding `allowedMimeTypes`,
`allowedKinds` and `maxBytes` — a deliberate consolidation, shared with content `IMAGE`/`ALBUM`
fields and UGC attachments, so that "which rules govern this upload" has one mechanism rather than
three. The criterion is therefore read as: the policy key round-trips, and the policy it names
governs the public route.

**Both halves hold since W6.22 (#821).** They did not. A field naming a policy that allows only
`application/pdf` under 1 KB accepted a 100-byte PNG on `POST /forms/{slug}/upload/{fieldKey}`,
because the bytes were judged against the instance-wide `form_file` system policy instead. Two links
broke it, either alone sufficient: `uploadFormFieldFile` passed no `policyKey` to `uploadFormFile`,
and `toPublicFormDTO` does not carry `config`, so the key was not reachable from where the decision
is made. `uploadFormFile` documented the behaviour that did not happen: "The types and the cap are
the `form_file` policy's, unless the field names another."

Filed as **#821**, repaired in wave 6 (W6.22). It lands in files reached by
`src/routes/form/forms.routes.ts` — bundle T30.28, lane **L4** — so T30.53 filed it rather than
editing across a lane boundary, and this document still does not claim that endpoint's id. Its
scenarios live in the test file under `POST /admin/form-fields/ — a FILE field's upload policy, end
to end`.

**The repair joins the first link and leaves the second alone.** `uploadFormFieldFile` now resolves
the policy from the stored field DEFINITION — `form.fields.find(...)?.field.config` — rather than
from the public descriptor. The descriptor keeps deciding WHICH field may be uploaded to, which is
the question it is the authority on; it does not become the route by which a server-side decision
reaches the server. So the public read is byte-for-byte what it was, and the asymmetry recorded on
`GET /admin/form-fields/{id}` ("a visitor has no business knowing which upload policy governs a
field") survives the fix that the issue's own cause analysis suggested would end it.

**The fallback is `form_file`, and that is a decision rather than an omission.** `policyKeyFrom`'s
module-wide fallback is `default`, which admits SVG and video and caps an image at 15 MB. Reading
the key through the shared mechanism without saying which fallback the context wants would have
silently widened every unconfigured form FILE field that has ever existed, on an unauthenticated
route — a repair that fixes the configured case by loosening the unconfigured one. The fallback is
now an argument to `policyKeyFrom`, supplied by the caller that knows its context; what is never
per-context is the READING, and an unknown key is still a refusal everywhere.

### The scenarios, and what each one can see

(A list rather than a table on purpose: `gen:inventory` counts this endpoint's scenarios from the
**first** markdown table in this document, so a second table above that one silently rewrites the
inventory row — measured, at 17 scenarios becoming 5.)

- **S3** — a PDF-only field refuses a 100-byte PNG, 422, no asset row. Red when the key is not read.
- **S4** — the SAME bytes accepted where the field names no policy, and the asset stored under
  `form_file`. Red when the fallback moves.
- **S6** — identical SVG bytes: refused unconfigured, accepted where `default` is named. Red when the
  fallback moves, from either end.
- **S7** — a field naming a policy deleted underneath it is refused, not widened. Red when a missing
  policy falls back.
- **S8** — the public descriptor's field keys are exactly the eleven it always had. Red when the key
  reaches the public read.

S3 and S4 are halves of one measurement and neither is worth having alone: the two hypotheses —
"the field's policy governs" and "the instance policy governs" — must return _different_ answers to
the same request, 422 against 201. A field policy that differed from `form_file` only in name, or
that was looser rather than stricter, would return the same answer under both and would have
measured nothing. S6 is built the same way for the same reason: an SVG refused by an unconfigured
field proves nothing until the second half shows the same bytes accepted by a field that names
`default`, because "no policy accepts this file" and "this policy refuses this file" are different
statements wearing one status code.

🔴 **A leak sabotage that reddened nothing, and what it taught.** The first attempt at the S8
sabotage added `uploadPolicyKey` to `toPublicFormDTO` alone. S8 stayed green — the Fastify RESPONSE
SCHEMA strips any property it does not declare, so a widened DTO leaks nothing until
`publicFieldSchema` is widened too. The sabotage only discriminates with both halves. S8 therefore
guards the SURFACE, which is what it claims to guard, and a reviewer must not read it as a guard on
the mapper.

**Why the existing coverage did not catch it.** `test/integration/upload-policy-selection.test.ts`
covers this configuration thoroughly — unknown key refused, documented fallback, policy undeletable
while referenced — and every one of those is about the _definition_. None read the policy back at
upload time. A configuration mechanism can be fully tested on the write side and completely inert on
the read side, and the write-side suite will be green and detailed while it is. That file now says
so in its own header, and points here for the enforcement half.

## The lenses

- **operator** — a duplicate key is a 409 and the existing row is left exactly as it was (S8
  asserts both, because the status alone would pass against a handler that half-wrote).
- **security** — S9, S10 and S11 each assert the refusal _and_ that no row was created; a 403 that
  writes first and checks afterwards passes a status-only test.
- **super-admin** — the catalogue is instance-wide by the recorded decision in `scoped-tables.ts`;
  a field created here appears in every organisation's builder. Dismissed, and noted on the
  collection read.
- **customer** — reaches this endpoint only through its consequences, which is what S14 is.
- **ui** — every refusal on this endpoint names its field in `details.fields`, which is what the
  panel renders inline: the 400s from the schema, and since #833 the 422s from the service too.

## Not applicable

`ownership` — no owner column. `list` — not a collection read. `locale` — labels are author strings
on this surface. `ratelimit` — no `config.rateLimit` on the route; it is an authenticated
back-office write.

| #   | Given / When                                                                                     | Then                                                                                                                                                      | Class              |
| --- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | A TEXT field with placeholder, help text, `requiredByDefault` and both bounds                    | 201, and every column named comes back off the row — `options` and `config` null                                                                          | happy · round-trip |
| S2  | A MULTISELECT with two ordered options                                                           | 201; the options persist as JSON **in the order given**                                                                                                   | happy · round-trip |
| S3  | `label` omitted                                                                                  | 400 `REQUEST_VALIDATION` naming `label` in `details.fields`                                                                                               | validation         |
| S4  | `key: "Full Name"`                                                                               | 400 naming `key`, and no row exists                                                                                                                       | validation         |
| S5  | `type: "SELECT"` with `options: []`                                                              | 422 `VALIDATION_FAILED` naming `options`, and no row exists (#833)                                                                                        | validation         |
| S6  | `type: "TEXT"` carrying `config.uploadPolicyKey`                                                 | 422 `VALIDATION_FAILED` naming `config`, and no row exists (#833)                                                                                         | validation         |
| S7  | `type: "FILE"` naming a policy that does not exist                                               | 422 `VALIDATION_FAILED` naming `uploadPolicyKey`; no row exists (#824 closed — 422 is declared)                                                           | validation         |
| S8  | A key that already exists                                                                        | 409 `CONFLICT`; exactly one row, and the first row's label is unchanged                                                                                   | conflict           |
| S9  | No credentials                                                                                   | 401 `UNAUTHORIZED` with no `error.details`, and no row created                                                                                            | unauth             |
| S10 | `access_token=not.a.jwt`                                                                         | 401 `UNAUTHORIZED`, and no row created                                                                                                                    | unauth             |
| S11 | An admin without `forms:manage`                                                                  | 403 `FORBIDDEN`, and no row created                                                                                                                       | forbidden          |
| S12 | `forms` disabled                                                                                 | 404 `NOT_FOUND`, and no row created                                                                                                                       | feature-gate       |
| S13 | A Persian label and a help text mixing RTL, a currency sign and an emoji                         | 201; both survive the round trip byte for byte                                                                                                            | happy · round-trip |
| S14 | A field with `minLength: 3, maxLength: 8` is attached to a published form                        | 2 chars → 422, 10 chars → 422, `"jane"` → 201 and the coerced value is stored on the submission                                                           | round-trip         |
| S15 | `minLength: 10, maxLength: 5`, then the same lowered by PATCH over the store                     | 422 naming **both** `minLength` and `maxLength`, on create and on the merged edit (#822 closed)                                                           | validation         |
| S16 | A FILE field naming `pdf_only` is created                                                        | 201; the key round-trips through the row, the detail read and the catalogue read                                                                          | round-trip         |
| S17 | The policy that field names is then deleted                                                      | refused (403 or 409); the policy row survives, so a field can never point at a policy that vanished                                                       | conflict           |
| S18 | An operator of another organisation (a tenant) who holds the permission, writing a form question | 403 `FORBIDDEN`, key `form.questions_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | forbidden          |
