---
id: POST /admin/entries/{id}/translate
auth: admin
feature: "—"
test: test/endpoint/admin/entry-derivation.test.ts
dependsOn:
  - GET /admin/entries/{id}
  - GET /admin/entries/{id}/translate/{jobId}
settings:
  - i18n_active_locales
  - i18n_default_locale
i18n: per-locale
notes: "🔴 #991 — it queues a translation of ANY entry by id: another organisation's, or one restricted to roles the operator lacks. The worker then writes sisters into that organisation and spends the provider's metered quota. #993 repaired — `staleOnly` is independent of `force`, and its two refusals are distinct."
---

# POST /admin/entries/{id}/translate — scenarios

- **Auth:** admin · **Permission:** `content.*.create` · **Feature:** none
- **Depends on:** `GET /admin/entries/{id}`, `GET /admin/entries/{id}/translate/{jobId}`
- **Settings:** `i18n_active_locales`, `i18n_default_locale`
- **Test:** `test/endpoint/admin/entry-derivation.test.ts`

## What a 202 here means, and what it does not

This endpoint records a job and queues it. The provider call, the sister writes and every per-field
outcome happen on a worker afterwards, so the 202 says _the request was accepted and a row exists to
answer on_. It says nothing about whether a single word was translated.

That is the correct shape — a synchronous answer would hold a request open for a vendor round-trip
per field — but it moves where the assertions have to go. Half the scenarios here read the
**`TranslationJob` row** rather than the response, because the response is the same 202 whether the
run will translate eleven fields or refuse every one of them.

Two consequences worth naming:

- **`only: ["nope"]` is accepted.** An unknown field path is not refused at the wire and not refused
  at create; the run collects nothing matching it and the job finishes with
  `errorClass: "nothing_translatable"` and nothing bought. That is honest reporting rather than
  silent success, and it is why scenario 8 asserts the job's `onlyFields` rather than expecting a 400.
- **`staleOnly` is the opposite.** It resolves to a field list at create time, so "nothing has gone
  stale" is knowable immediately and is a **400**. The same "nothing to do" condition is refused in
  one branch and accepted in the other, on purpose: one is answerable now and the other is not.
  It is usable on its own, and that took a repair — see #993 below.

## The one thing this endpoint cannot take back

It is in `METERED_ENDPOINTS`, with the reason _"machine translation, billed per character by the
provider"_. A queued job is a spend commitment against a vendor quota, and unlike every other write
on this surface there is no delete that undoes it. That is the frame for the defect below.

## 🔴 #991 — it translates any entry, in any organisation, restricted or not

`postEntryTranslateRequest` passes the entry id, the body and the actor id. Nothing else.
`createTranslationJob` resolves the source with `findEntryById(entryId)` — which accepts a viewer and
is called without one, and takes no organisation at all.

```
alpha: POST /admin/entries/{beta's entry}/translate  -> 202 { job: { entryId: <beta's> } }
```

Measured in both directions, and on the role axis as well:

| As an editor in another organisation, or without the restricting role | Answer  |
| --------------------------------------------------------------------- | ------- |
| `GET /admin/entries/{id}`                                             | 404     |
| `POST /admin/entries/{id}/duplicate`                                  | 404     |
| `POST /admin/entries/{id}/translate`                                  | **202** |

The worker then resolves everything from the job's own entry row — `entry.organizationId` for the
glossary and for `translateOneSister` — so it writes **sister entries into the victim's
organisation**, compiled against the victim's glossary, with machine-origin rows attached. A tenant
receives content nobody there asked for, in a language they may not publish in.

What bounds it: the metered tier caps the rate, and the sister inherits
`visibleToRoleIds` from the source (`duplicateEntry` copies it), so the restricted case is a spend
and an unwanted write rather than an exfiltration of the text. That guarantee rests on one line in a
service two calls away — if a later change gives the copy scope a say over `visibleToRoleIds`, this
becomes "translate the board minutes into Persian and then read them" with no other change.

**The same feature's bulk path is correct.** `bulk-translate.service.ts` calls
`assertSelectionVisible` and then `whereForOrg("own_org", …)` on the selection and again on the run
read. `POST /admin/i18n/bulk-translate/` — fifty entries in one act, added later in M61 — refuses
what the one-at-a-time route accepts.

**The registry says this is fine, about a different caller.**
`test/endpoint/_meta/organization-scope-parent-reads.test.ts` exempts
`translate-job.service.ts → readTranslationJob` under the heading _"scheduled sweeps and
worker-driven jobs — no request, no actor, therefore no acting organisation"_. True of
`runTranslationJob` directly above it. Not true of a function an admin route calls with a request in
hand. A repair has to delete that entry, not amend it.

## #993 — `staleOnly` was inert without `force`, and the refusal described the opposite case (repaired)

`resolveTargets` skipped any locale that already had a sister unless `force`. A locale can only be
**stale** if it has a sister. So the set `staleOnly` exists to operate on was exactly the set
`resolveTargets` had already discarded, the target list came back empty, and the request was refused
with `translation_job.no_targets` — _"every enabled language already has a version"_. The one
situation the caller was reporting, read back to them as the reason they could not act on it.

**The coupling was backwards on its own terms.** `force` guards against overwriting a PERSON's work.
`staleFields` is defined in `entry-coverage.service.ts` as _"which fields a machine wrote and no
person has touched"_, and the human-authored counterpart (`reviewNeeded`) carries its own rule that
_"nothing may act on it automatically"_. `staleOnly` is therefore the one operation on this endpoint
that provably **cannot** overwrite somebody's work, and it was the only one that required the flag
guarding against exactly that.

So the test inverts under `staleOnly`: a sister is the prerequisite, and a locale WITHOUT one is what
gets skipped. `force` is accepted and does nothing.

Measured against an entry the coverage endpoint reports as `stale: 1`:

| Body                                                      | Was                                                | Now                           |
| --------------------------------------------------------- | -------------------------------------------------- | ----------------------------- |
| `{ staleOnly: true }`                                     | 400 "every enabled language already has a version" | 202, `onlyFields: ["body"]`   |
| `{ staleOnly: true, targetLocales: ["fa"] }`              | 400, the same                                      | 202, the same                 |
| `{ staleOnly: true, targetLocales: ["fa"], force: true }` | 202, `onlyFields: ["body"]`                        | 202 — `force` changes nothing |

### Three situations, and they used to share two sentences

| Situation                                       | Answer                                                                     |
| ----------------------------------------------- | -------------------------------------------------------------------------- |
| No sister in any target locale                  | 400 `translation_job.nothing_translated_yet` — send it without `staleOnly` |
| Sisters exist, nothing machine-written is stale | 400 `translation_job.nothing_stale`                                        |
| Something is stale                              | 202, targeting **only** the locales that have something stale              |

The third row is also a repair: the union of stale paths used to be applied to every resolved locale,
so one sister's stale field was re-translated in a sister that had nothing wrong with it.

### Why no test caught it

Every existing exercise of the flag — `test/integration/entry-coverage.test.ts`, three call sites —
passed `force: true` alongside it, which is why T45.2e AC3 was green and the flag was never measured
on its own. **A flag tested only next to its companion cannot reveal that it needs one.** The
scenario that proves it is now un-skipped and sends `staleOnly` alone.

## #992 — the 422 this route can return and did not declare (repaired)

`assertEnabledLocale` throws `ValidationError`, which is a **422** `VALIDATION_FAILED` carrying
`details.fields.locale`. The route declared 400, 401, 403, 404 and 429, so a client generated from
the spec had no branch for the status it meets the first time an operator names a locale that is not
switched on. The body schema bounds `targetLocales` items to 2–10 characters with **no enum**, which
is right — the enabled set is a runtime setting, not a compile-time list — so this 422 is the normal
answer for that request rather than an edge.

**Closed by W7.6's derived sweep, before #992's own task reached it.** The reach walks from the named
handler through its imports collecting `new <Error>`, found this `ValidationError` among eighty, and
the declaration landed with the other seventy-nine. Scenario 9 asserts the declaration beside the
behaviour now. That is the argument for a derivation over a fix, in one operation: the issue was
filed by hand on 2026-09-08 and the repair arrived without anyone reading it.

## Scenarios

| #   | Given / When                                                                             | Then                                                                                                                                                                                               | Class        |
| --- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 1   | An entry, `targetLocales: ["fa"]`                                                        | 202 `{ job }` with `status: "QUEUED"`, `sourceLocale` the entry's                                                                                                                                  | `happy`      |
| 2   | No body at all                                                                           | 202 — the targets default to every enabled locale with no sister yet                                                                                                                               | `happy`      |
| 3   | 🔴 The job read back from the database                                                   | one row, `entryId` the source, `targetLocales` as asked, `results` empty, `usageUnits` 0                                                                                                           | `round-trip` |
| 4   | 🔴 The queue after a 202                                                                 | the translation queue received exactly one job carrying that job id                                                                                                                                | `round-trip` |
| 5   | 🔴 `staleOnly` with one stale field, `force` and the locale named                        | 202, and the job's `onlyFields` is that field path — resolved at create, not at run time; `force` is harmless, not required                                                                        | `round-trip` |
| 5b  | 🔴 `staleOnly` ALONE against a stale sister                                              | 202 with the same `onlyFields` — the flag works without a companion (#993)                                                                                                                         | `round-trip` |
| 5c  | `staleOnly` with no sister anywhere, then with a sister and nothing stale                | 400 twice, with two DIFFERENT sentences, neither about every language already having a version                                                                                                     | `validation` |
| 6   | `staleOnly` on an entry with no sister at all                                            | 400 `BAD_REQUEST` naming nothing-stale, no job row written                                                                                                                                         | `validation` |
| 6b  | 🔴 `staleOnly` alone, against a sister the coverage endpoint calls stale                 | **should** queue the stale fields; today 400 naming the wrong problem — `skip`, #993                                                                                                               | `validation` |
| 7   | `targetLocales: ["en"]` on an `en` entry                                                 | 400 `BAD_REQUEST` — no locale to translate into                                                                                                                                                    | `validation` |
| 8   | `only: ["no-such-field"]`                                                                | 202, `onlyFields` recorded verbatim — the run reports `nothing_translatable`, the request does not refuse                                                                                          | `validation` |
| 9   | `targetLocales: ["zz"]`                                                                  | 422 `VALIDATION_FAILED` naming `locale`, and 422 declared on the operation (#992)                                                                                                                  | `validation` |
| 10  | An undeclared body property, then a 51-item `targetLocales`                              | 400 `REQUEST_VALIDATION` naming the field                                                                                                                                                          | `validation` |
| 11  | An id no entry has                                                                       | 404 `NOT_FOUND`, no job row                                                                                                                                                                        | `notfound`   |
| 12  | A soft-deleted entry                                                                     | 404                                                                                                                                                                                                | `notfound`   |
| 13  | No cookie, then a garbage token                                                          | 401 both times                                                                                                                                                                                     | `unauth`     |
| 14  | An admin holding every capability but `content:manage`                                   | 403 `FORBIDDEN`                                                                                                                                                                                    | `forbidden`  |
| 15  | A locale that already has a sister, without `force`                                      | 400 — every named target was skipped, so there is nothing to queue                                                                                                                                 | `conflict`   |
| 16  | The same with `force: true`                                                              | 202, and the job records `force: true`                                                                                                                                                             | `conflict`   |
| 16b | 🔒 `force` against a published sister, by an operator without `content.*.publish` (#258) | 403 `translation_job.published_needs_publish`, no job; the same on a draft sister is 202; a sister published after the request is left alone by the run (`published_needs_publish` in its results) | `forbidden`  |
| 17  | 🔴 An editor acting in A translates B's entry                                            | **should** 404; today 202 and a job against B's entry — `skip`, #991                                                                                                                               | `ownership`  |
| 18  | 🔴 A source restricted to a role the operator lacks                                      | **should** 404; today 202 — `skip`, #991                                                                                                                                                           | `ownership`  |
| 19  | The response body                                                                        | carries no `passwordHash`, token or secret                                                                                                                                                         | `pii`        |

**`locale` has no row of its own**, deliberately: it is carried by scenarios 1, 2, 7 and 9. This
endpoint takes no locale parameter on the wire — the locales it names _are_ its subject, so a
separate row would restate whichever of those four it copied.

**Not applicable.** `list` — not a collection. `feature-gate` — machine translation is configured by
the `locales` settings group, not a flag; scenarios 7 and 9 are that configuration. `ratelimit` — the
endpoint **is** metered (30/hour keyed by the actor) and the tier is proved for every route at once
by `test/endpoint/_meta/rate-limit-policy.test.ts`; tripping it here would be a second assertion of
one rule, and a slow one.
