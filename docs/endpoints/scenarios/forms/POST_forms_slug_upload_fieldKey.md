---
id: POST /forms/{slug}/upload/{fieldKey}
auth: public
feature: "—"
test: test/endpoint/forms/public-forms.test.ts
dependsOn:
  - GET /forms/{slug}
settings: []
i18n: refusals are message keys
notes: "Step one of a two-step submit: the file is stored first and its id is answered back for the submission to carry."
perf:
  notBenchable: "multipart upload to object storage — a bench measures the bucket, not the route"
---

# POST /forms/{slug}/upload/{fieldKey} — scenarios

- **Auth:** optional — a session is recorded on the asset, and is not required
- **Test:** `test/endpoint/forms/public-forms.test.ts`

## AC 5 — refused before it is stored, and the order is the assertion

The service resolves the form, then the field, and only then hands the bytes to the media layer:

```ts
const field = publicForm.fields.find((f) => f.key === params.fieldKey);
if (!field || field.type !== "FILE") throw new BadRequestError(...);
return uploadFormFile({ ... });
```

So an upload aimed at a field that is not a FILE field — or at a key the form does not have — is a
400 with **no asset row and nothing in the bucket**. The scenario asserts the row count as well as
the status, because "rejected" and "rejected before storing" are different claims and only one of
them is what the criterion asks for.

The bytes are still _received_: the controller buffers the file before calling the service. That is a
property of the multipart reader rather than of this route, and it is written down here so nobody
reads the scenario as proof the connection was cut early.

## Two limits, in two places

The controller refuses a `truncated` stream — the multipart plugin's own ceiling, hit before the
handler sees a complete file — and the media layer applies the field's upload policy: its MIME
allow-list, its byte cap, its kinds, and a magic-byte sniff. A scenario that only sends a large
buffer therefore proves whichever of the two fired first, so the type refusal and the size refusal
are separate rows and the type one uses a file whose bytes really are what they claim.

## Which policy that is — true only since W6.22 (#821)

"The media layer applies the field's upload policy" was a description of the intent for as long as
this document has existed, and not of the behaviour. `uploadFormFieldFile` passed no `policyKey`, so
every upload here was judged by the instance-wide `form_file` policy and a field naming
`uploadPolicyKey: "pdf_only"` accepted any image `form_file` allows, at `form_file`'s cap. S7 above
was green throughout — it sends a type NO policy allows, which both hypotheses refuse. **A refusal
scenario can only distinguish two policies with a file exactly one of them accepts**, and the pair
that does that lives on `POST /admin/form-fields/` (S3/S4), because the discriminating fixture is an
admin write.

The rule now: the field's policy governs, falling back to `form_file` — **not** to the module-wide
`default` — when the field names none, and a policy that has vanished is a refusal rather than a
quiet widening. The key itself is resolved server-side from the stored definition and never appears
on `GET /forms/{slug}`.

## 🔒 A form answers on its own organisation's storefront only (F-056)

An upload is resolved inside the organisation of the storefront key the request carries. A form that
belongs to another organisation answers **404**, in the same envelope and with the same message as an
unknown slug, so a key for one storefront can neither read, fill in nor upload to another's form, and
cannot tell that the slug exists there. Without a storefront key the instance's own organisation
answers, as before. Proved in `test/endpoint/forms/public-forms.test.ts`.

## Scenarios

| #   | Given / When                                                                                  | Then                                                                     | Class        |
| --- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------ |
| S1  | A PNG uploaded to a FILE field of a published form                                            | 201 `{ assetId, kind, url }`                                             | happy        |
| S2  | A **different input**: a PDF, from a signed-in visitor                                        | 201, and the asset records the account that uploaded it                  | happy        |
| S3  | 🔴 The asset row after S1                                                                     | it exists, with the right kind and size, and the bytes reached the store | round-trip   |
| S4  | 🔴 An upload aimed at the form's EMAIL field (AC5)                                            | 400, and **no** asset row exists                                         | validation   |
| S5  | 🔴 An upload aimed at a field key the form does not have (AC5)                                | 400, and no asset row                                                    | validation   |
| S6  | A DRAFT form, a DISABLED form, an unknown slug                                                | 404 three times, before the field is even considered                     | notfound     |
| S7  | A file whose type the policy does not allow                                                   | 422, and no asset row                                                    | validation   |
| S8  | A multipart body with no file part                                                            | 400                                                                      | validation   |
| S9  | Twenty-one uploads inside the window                                                          | 429 in the standard envelope                                             | ratelimit    |
| S10 | The 201 body                                                                                  | an id, a kind and a URL — no storage key, no bucket, no policy internals | pii          |
| S11 | 🔒 a published form of organisation A, requested with organisation B's storefront key (F-056) | 404, and no asset row is stored                                          | feature-gate |

**Not applicable:** `unauth`/`forbidden` — public by design, exactly like the submission it feeds.
`conflict` — two uploads are two assets; the submission decides which id it carries. `list`,
`locale`, `feature-gate`. `ownership` — the asset has no owner to protect at the moment it is
stored, which is precisely the hole that was recorded on the submission endpoint as
[#910](../../../../issues/910); see below.

## What this upload now RECORDS, and where it is read (#910, W6.23)

The upload stamps the asset with what it was for — `form_field:<formId>:<fieldKey>`, built by
`assetIntent()` — and `POST /forms/{slug}/submissions` refuses any FILE value that does not name
that intent, that was uploaded by somebody else, or that has already been referenced once.

Two consequences belong here rather than on the submission:

- **Two uploads of identical bytes for two different fields are two assets.** The intent is part of
  the asset's dedupe key precisely so that they are: one row cannot be stamped for both fields, and
  re-uploading could never clear the mismatch, because identical bytes dedupe to the same row every
  time.
- **This endpoint still refuses nothing new.** It has no ownership to check — the visitor is
  anonymous and the asset does not exist yet. What changed is that it now writes down the one fact
  the submission needs and could not otherwise have.
