---
id: GET /admin/links/checks/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/link-check.test.ts
dependsOn:
  - POST /admin/links/checks
settings: []
i18n: the coverage sentence is built in English in the controller — a known gap, recorded below
notes: "Carries a coverage sentence, and the findings are NOT nested: a run can hold five figures of them."
---

# GET /admin/links/checks/{id} — scenarios

- **Auth:** admin · **Permission:** `links.view` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/link-check.test.ts`

## The two numbers an operator must be able to tell apart

A completed run that found nothing and a run that **died** both read "0 broken". Only one of them
means the links are fine. `status: "FAILED"` and `failureReason` are what separate them, and they have
to reach the wire for the distinction to exist for the person reading the screen — which is why S2
asserts all three together rather than asserting the status alone.

## `coverage` is a sentence, not a flag

"Entry bodies only. Menus, layout blocks, taxonomy descriptions and settings are not checked." A
report that silently omits a surface reads as a surface with no broken links, and a boolean could not
say which surfaces those were. It is built in the controller rather than stored, so it cannot go stale
against the code that decides what a run reads.

🔴 **Known gap, recorded rather than fixed:** that sentence is English in the controller, so an
operator working in `fa` reads an English coverage line in an otherwise translated panel. Moving it
into the message catalogue touches `src/i18n/messages/*`, which a QA bundle may not edit, so it is
written down here instead of worked around.

## The findings are deliberately not here

A run reads up to `MAX_ENTRIES_PER_RUN` entries contributing up to `MAX_URLS_PER_ENTRY` links each, so
"the results" is a collection that can reach five figures. Nesting it would be an unpaginated array
whose size is set by how much content the instance has, and the narrowing an operator actually wants
(_show me the broken ones_) would have nowhere to live. S1 asserts the absence, because an endpoint
that "helpfully" inlined them later would break every client by growing rather than by failing.

| #   | Given / When                                                | Then                                                                                        | Class                |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------- |
| S1  | a completed run with counts                                 | 200; the status and counts; `coverage` names what was looked at; `results` is absent        | happy                |
| S2  | a run that failed mid-flight                                | 200; `status: "FAILED"`, the reason, and `brokenCount` 0 — distinguishable from a clean run | happy                |
| S3  | an id that never existed, and a run in another organisation | 404 both times, with the **same code and the same message** — the narrowing is in the WHERE | notfound · ownership |
| S4  | an admin without `content:manage`, then no cookie           | 403, then 401                                                                               | forbidden · unauth   |
| S5  | a freshly requested run, body read as raw text              | `coverage` present; no `organizationId` and no requester id                                 | pii                  |

**Not applicable.** `validation` (one string path parameter; an unknown shape is S3's 404),
`round-trip` (a read), `conflict`, `list`, `feature-gate`, `ratelimit`.

## Audit — what already covered this

`link-check.test.ts` → `AC 7 — reports a finished run with what it covered` already proved the
coverage sentence and the absent `results`. It is referenced rather than rewritten; what S1 adds is
the counts, and S2–S5 are new.
