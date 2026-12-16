# T30.201 — The outbound link check

Endpoint QA for the four `/admin/links/checks` routes. Four scenario documents, 26 scenarios added to
the existing suite (43 in the file now, all passing), no file under `src/` changed.

Closes #799.

## 🔴 The finding: a 465-line suite that claimed no endpoints

`test/endpoint/admin/link-check.test.ts` existed before this bundle and is a good suite — it proves
the sequential fetching, the policy-refusal-versus-broken distinction, the storefront exemption, and
that the stored row holds nothing the target sent. **The registry could not see any of it.**

`_meta/conventions.test.ts` reads a file's endpoints out of its `describe` titles, splits on an em
dash, and `continue`s past a file whose titles do not parse. The titles were `AC 7 —
operator-triggered, on the queue` and siblings: real text, a real em dash, no endpoint. So:

- all four endpoints showed as untested in the inventory, and a later bundle could have been sent to
  write them again;
- the rule that a file naming a **write** endpoint must reference a round-trip helper never applied to
  it, because the file named no write endpoint.

Neither is a defect in the registry — it fails open by design, and the skill says so — but the
combination is worth recording: **the fail-open case is silent in both directions.** The inventory
says "no test" and the registry says "no rule to apply", and those two agree with each other while
being wrong. The fix is in the titles: the describes added here name their endpoints, which makes the
whole file legible.

`GET /admin/links/checks` — the run list — had no coverage at all. Seven of the scenarios below are
its first.

## Two wrong scenarios, caught by running them

Both passed review in my head and failed on the machine, and both are the kind that would otherwise
have shipped green and meaningless.

🔴 **`links.create` is a permission, not a capability.** `asAdminWithout(app, "links.create")` returns
the least-privileged role that does not _list_ it — and no role lists it, because roles hold coarse
capabilities and permissions are expanded from them by the alias layer. The actor came back holding
everything, the endpoint answered 202, and the scenario read that as its 403. The capability the
`links` resource expands from is `content:manage`. A `forbidden` scenario built on a permission string
is a scenario that cannot fail.

🔴 **A signed-in customer gets 403, not 401.** The existing suite asserts
`expect([401, 403]).toContain(res.statusCode)`, which is true under either and would stay true if the
admin gate stopped running altogether. The real contract is three-valued: no credentials is 401, a
customer's session is 403 ("Administrator access required" — they were identified), and an admin
without the capability is 403 from the permission guard. The scenarios now assert each separately.

## 🔴 And one absence claim that no single sabotage can break

POST S6 says the 202 carries `id` and `status` and nothing else. Leaking the requester's id from the
controller left the suite **green** — the response schema declares eleven run properties and strips
the twelfth on the way out. Declaring it in the schema while the controller still sends a literal is
also green. It takes both (sabotage 10) to redden.

That is defence in depth, and it is the right shape here — but it means the scenario is a second floor
under the claim rather than the claim's guard, and a reader who assumed otherwise would delete the
schema's property list believing a test covered it. Recorded in the test comment and in the document,
because the first version of that comment said the opposite.

## What the scenarios add

| Endpoint                               | New | What they cover                                                                                                                                                                        |
| -------------------------------------- | --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/links/checks`             | 6   | the envelope, non-idempotence, the audit row, 403 by capability, 401/403/403 apart, the acknowledgement's key set                                                                      |
| `GET /admin/links/checks`              | 7   | its first coverage: ordering, the empty list, paging, the closed querystring, the organisation boundary, the wire's key set, both guards                                               |
| `GET /admin/links/checks/{id}`         | 5   | the counts, a FAILED run distinguished from a clean one, 404 equality with the never-existed case, both guards, the key set                                                            |
| `GET /admin/links/checks/{id}/results` | 8   | the pagination meta, all four narrowings plus the cross-contamination check, an invalid outcome, the empty set, the unknown run id, the ordering, and the secret read off the **wire** |

The boundary itself — the refusal on the resolved address inside the connection's own lookup, the IP
literal judged before any lookup, the redirect refused on its hop, and the structural check that no
raw `fetch` to a variable host exists in `src/` — is proved by `test/unit/safe-fetch.test.ts` and
`test/unit/ip-range.test.ts`. Each scenario document carries an audit table naming the file and the
block, so nobody writes a third copy.

## The one thing I could not do, written down rather than worked around

The `coverage` sentence is built in English in the controller, so an operator working in `fa` reads an
English line in an otherwise translated panel. Moving it into the message catalogue touches
`src/i18n/messages/*`, which a QA bundle may not edit. Recorded in
`GET_admin_links_checks_id.md` as a known gap rather than left as an apparent oversight. No issue
filed: it is a one-line relocation for whoever owns the panel's i18n pass, not a defect in this
surface.

## Every 🔴 scenario was proved able to fail

Ten sabotages, each at an anchor asserted unique, each restored with `git checkout -- <path>` and the
tree verified clean after every one.

| #   | What was broken                                              | What went red                                             |
| --- | ------------------------------------------------------------ | --------------------------------------------------------- |
| 1   | the detail read drops the organisation from its `where`      | detail S3 **and** the existing result-list isolation test |
| 2   | the run list drops the organisation from its `where`         | list S5 — another organisation's run in the body          |
| 3   | the run schema declares `organizationId` and `requestedById` | list S6 and detail S5 — the schema is the guard           |
| 4   | the result list stops reading the run first                  | results S5 and the existing isolation test                |
| 5   | the `outcome` clause is dropped from the query               | results S2 and the existing narrowable-list test          |
| 6   | the create guard is removed from the route                   | POST S4 — an operator without the capability starts a run |
| 7   | the acknowledgement carries the requester                    | **nothing** — the response schema strips it               |
| 8   | the run list comes back oldest first                         | list S1                                                   |
| 9   | the request is not written to the audit trail                | POST S3                                                   |
| 10  | sabotage 7 **and** the schema declaring the field            | POST S1 and S6 — which is what makes S6 non-vacuous       |

Sabotage 7 is the one worth keeping: a sabotage that lands at a unique anchor, changes real behaviour
in the controller, and changes nothing observable because a layer above compensates.

## Fast check

| Command                               | Result                    |
| ------------------------------------- | ------------------------- |
| `npm run typecheck`                   | clean, all four tsconfigs |
| `npx vitest run test/endpoint/admin`  | 56 files, 918 passed      |
| `npx vitest run test/endpoint/_meta/` | 21 files, 146 passed      |

The file itself: 43 passed, 0 skipped.

`npm run gen:inventory` was run to validate the front-matter and reverted: the four rows come back
complete (7 · 6 · 5 · 8 scenarios, all ticks) and the generated files are the coordinator's.

No benchmark (rule 7). `POST` carries a `notBenchable` reason — every request starts a run and
enqueues a job, so a load test measures the queue filling up — and the three reads omit `perf`.

## Issues filed, scenarios skipped

None and none. Every scenario in this bundle runs. The registry observation above is a finding about
the test harness rather than a product defect, and it is fixed in this branch by the titles; the
`coverage` i18n gap is recorded in the scenario document and belongs to the panel's i18n pass.
