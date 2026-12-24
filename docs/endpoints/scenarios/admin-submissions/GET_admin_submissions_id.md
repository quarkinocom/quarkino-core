---
id: GET /admin/submissions/{id}
auth: admin
feature: forms
test: test/endpoint/admin/submissions.test.ts
dependsOn:
  - GET /admin/submissions/
settings: []
i18n: n/a
notes: "🔴 `value` is declared as `{}` in the response schema, so nothing is stripped — the leak assertion is over the whole serialised body, not key by key."
---

# GET /admin/submissions/{id} — one lead with its answers and thread

**Labels (F-230).** The answer carries `labels` (`key`, `name`, `colour`, `assignedAt`) beside the record: the labels on it that this operator may use, as the label list shows them; none is `[]`.

- **Auth:** admin (`submissions.view` ← `submissions:manage`) · **Feature:** `forms`
- **Test:** `test/endpoint/admin/submissions.test.ts`

## 🔴 There is no serialisation net under an answer

```js
// form-submission.schemas.ts
value: {},   // "Any JSON scalar/array — left unconstrained so fast-json-stringify passes it through as-is"
```

`fast-json-stringify` strips undeclared properties, which is normally the last line of defence
against a mapper leaking something. Here the field is declared as accepting **anything**, on purpose,
because a submission answer can be a string, a number, a boolean or an array. So whatever
`parseValues` puts in `value` reaches the client verbatim.

Two consequences, and both shape how this endpoint is tested:

- The `pii` assertion is written over the **whole serialised body** rather than key by key, on the
  `GET /config/` precedent — a leak here has nothing above it to catch it.
- A sabotage at the mapper is the right way to test this endpoint's leak assertions. That is the
  reverse of the usual advice: elsewhere in this repository a mapper-level leak sabotage comes back
  green because the schema strips the field, and reads as a weak test. Measured here — putting a
  signed storage URL into a FILE answer at the mapper turns S2 red, so the reach is real.

## AC 4 — an attachment is a handle, not a link

A FILE answer carries the **asset id** the two-step upload returned, and (F-222) a `file` object
beside it: the name, type and size, and a `downloadUrl` that is a path on this API
(`/admin/submissions/{id}/files/{assetId}`), opened through the operator's own session; see
[its scenario](GET_admin_submissions_id_files_assetId.md). S2 asserts the id is present and
that no `http://`, `https://`, `s3://`, `.amazonaws.com` or `X-Amz-Signature` appears anywhere in the
body. That is the difference between a reference the media route can refuse and a link that outlives
every permission check — a signed URL in a JSON body is a capability, and it does not expire when the
operator's session does.

## The snapshot is the submitter's, not the form's

The answers come from `valuesJson`, frozen at submit time with the label and type each answer was
captured under. S1 asserts all four fields of each entry rather than the values alone, because the
label is what makes a submission readable after the form has moved on — and the export next door
(#849) is what happens when a surface reads the live form instead.

## Scoping — the counter-example to #846

Every service on this surface takes an `organizationId` and uses it, including the by-id read:
`findSubmissionById` is a `findFirst` with the organisation in the `where`, and its own comment says
why a `findUnique` would not do. S6 pins it and also asserts the other tenant's address appears
nowhere in the body. Worth pinning rather than assuming, because the forms surface one bundle over
looked equally fine and was not.

## Not applicable

`round-trip`, `validation`, `conflict` — a read. `ownership` — the axis is the organisation.
`locale` — the submitter's words. `ratelimit` — none on the route.

| #   | Given / When                                                           | Then                                                                                         | Class       |
| --- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------- |
| S1  | A submission with a text and a file answer                             | 200; each entry carries the key, label, type and value captured at submit time               | happy       |
| S1b | A lead whose sender gave only a phone                                  | 200 with `contactEmail: null` and `contactPhone` set, here and in the list                   | happy       |
| S2  | The same submission                                                    | the FILE answer is an asset id, and no storage URL or signature appears anywhere in the body | happy · pii |
| S3  | Two replies a minute apart                                             | 200; the thread comes back oldest first                                                      | happy       |
| S4  | An id matching nothing                                                 | 404 `NOT_FOUND`, never a 500                                                                 | notfound    |
| S5  | No credentials, then a garbage token                                   | 401 for both                                                                                 | unauth      |
| S6  | A submission belonging to another organisation                         | 404, and its contact address appears nowhere in the response                                 | forbidden   |
| S7  | An unprivileged admin asks for an id that exists and one that does not | both 403, and equal — no id oracle                                                           | forbidden   |
| S8  | Any successful read                                                    | no credential material at any depth                                                          | pii         |
