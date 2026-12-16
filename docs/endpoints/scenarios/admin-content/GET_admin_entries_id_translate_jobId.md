---
id: GET /admin/entries/{id}/translate/{jobId}
auth: admin
feature: "—"
test: test/endpoint/admin/entry-derivation.test.ts
dependsOn:
  - POST /admin/entries/{id}/translate
i18n: n/a
notes: "🔴 #991 — the entry id in the path is never read. Any job id is served through any entry's path, in any organisation."
---

# GET /admin/entries/{id}/translate/{jobId} — scenarios

- **Auth:** admin · **Permission:** `content.*.view` · **Feature:** none
- **Depends on:** `POST /admin/entries/{id}/translate`
- **Test:** `test/endpoint/admin/entry-derivation.test.ts`

## The endpoint that answers for the 202

`POST …/translate` returns before anything has been translated, so this is where the outcome
actually lives. It is the only place an operator learns that the provider refused three fields, that
a sister already existed, or that the run cost 4,000 characters.

The shape is deliberate. `results` is a flat array of `{ locale, path, ok, errorClass }` rather than
a nested per-locale tree, because the question asked of it is "what failed" and a flat list answers
that without a walk. `PARTIAL` is its own status and not a flavour of completed: some sisters were
written and some were not, and an operator has to be able to tell which.

What it does **not** carry is any translated text. That is the right call and worth recording,
because it is the reason a leaked job is a smaller event than a leaked entry — see below.

## 🔴 #991 — the entry id in the path is decoration

```ts
export async function getEntryTranslationJob(request, reply) {
  return reply.code(200).send({ job: await readTranslationJob(request.params.jobId) });
}
```

`request.params.id` is never read. `readTranslationJob` is
`prisma.translationJob.findUnique({ where: { id: jobId } })` with no organisation and no viewer. So:

- a job is served through **any** entry's path, including one it has nothing to do with;
- a job belonging to another organisation's entry is served to an editor of this one, and the
  response's `entryId` tells them whose it was;
- it is symmetrical — measured in both directions with two real organisations.

This is the same shape as #946 (case documents, T30.39): a nested route whose parent segment is
never used, so the nesting reads as scoping to everyone except the handler.

What leaks: `entryId`, `sourceLocale`, `targetLocales`, `onlyFields` — the field paths of another
tenant's content type — and `usageUnits`, which is another tenant's billing number. Not the
translated text, because `results` carries only outcomes.

**The registry says this read is fine, about a different caller.**
`test/endpoint/_meta/organization-scope-parent-reads.test.ts` exempts
`translate-job.service.ts → readTranslationJob` with _"the same job read back for its status"_,
under the heading _"scheduled sweeps and worker-driven jobs — no request, no actor, therefore no
acting organisation."_ That is true of `runTranslationJob`, listed immediately above it, which is
driven from a queue payload. It is not true of a function an admin route calls with a request in
hand. The exemption examined the function, found a true sentence about one of its two callers, and
stopped — which is why the guard was green over a surface it had not measured.

`TranslationJob` is declared `scoped("Entry")`, so the narrowing this read owes is through its
entry, and the entry id is already in the path.

## Scenarios

| #   | Given / When                                                | Then                                                                                                          | Class        |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------ |
| 1   | A job just queued                                           | 200 `{ job }` with `status: "QUEUED"`, `results: []`, `usageUnits: 0`                                         | `happy`      |
| 2   | A finished job with mixed outcomes                          | 200, `status: "PARTIAL"`, one `ok: true` and one `ok: false` result carrying its `errorClass`                 | `happy`      |
| 3   | 🔴 The response against the row                             | every field matches the `TranslationJob` row, `finishedAt` serialised as an ISO string and null while running | `round-trip` |
| 4   | A job id nothing has                                        | 404 `NOT_FOUND` naming the job, never a 500                                                                   | `notfound`   |
| 5   | An entry id nothing has, with a real job id                 | 404 today would be right; **200** is what happens — covered by scenario 8                                     | `notfound`   |
| 6   | No cookie, then a garbage token                             | 401 both times                                                                                                | `unauth`     |
| 7   | An admin holding every capability but `content:manage`      | 403 `FORBIDDEN`                                                                                               | `forbidden`  |
| 8   | 🔴 A job read through an unrelated entry's path             | **should** 404; today 200 — `skip`, #991                                                                      | `ownership`  |
| 9   | 🔴 An editor acting in A reads a job belonging to B's entry | **should** 404; today 200 — `skip`, #991                                                                      | `ownership`  |
| 10  | The response body                                           | carries no `passwordHash`, token or secret, and no translated text                                            | `pii`        |

**Not applicable.** `validation` — the only inputs are two path parameters, and a malformed one is a
404 rather than a 400; there is no body and no query. `list` — one job, not a collection.
`conflict` — a read. `locale` — the job names locales but is not itself translatable content.
`feature-gate` — not behind a flag. `ratelimit` — the admin read tier applies and no bespoke limiter
does; the tier is proved for every route at once in `test/endpoint/_meta/rate-limit-policy.test.ts`.
