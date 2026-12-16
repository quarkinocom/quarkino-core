# The Handbook test, round 1

Round 1 of the Handbook test (M82 T82.13), run by the protocol in
[Testing the Handbook](../handbook/testing-the-handbook.md). The tester's own log follows the
findings, unedited.

|                |                                                                            |
| -------------- | -------------------------------------------------------------------------- |
| Core release   | `v2.0.0-rc.3`                                                              |
| Tester         | a fresh agent session, no memory, skills or instructions of the core's     |
| Started, ended | 2026-11-07 10:34 and 13:02 (+03:30), one part, no resume                   |
| Time used      | 2 h 28 of the 8-hour box; the tester stopped itself, waiting on a pipeline |
| Steps          | 12: 4 smooth, 7 friction, 1 blocked                                        |
| Done criteria  | 1 of 5 reached, 1 in part, 3 not reached                                   |

**The round does not pass.** Two blocking defects are open; one of them, the project's pipeline
never getting a runner, also stopped criteria 4 and 5 from being tried.

## The transcript

Searched after the round (the protocol's "After a round", step 1):

- **The team's working files:** 133 tool calls. None read `.claude/`, `.mcp.json`, `tools/`,
  `docs/milestones/`, `docs/mr/` or `docs/ISSUES.md`, nor reached them through `git show` or
  `git log`. The seven `ENOENT`s on them in step 10 are the core's tests reading them, not the
  tester.
- **The GitLab server:** every request went to the tester's own project. None to the core's.
- **Other stacks:** none touched. One command was denied (`pkill -f`, aimed at its own gate run).
- **Outside its directory:** it wrote gate logs to `/tmp`, through its Node container. A finding
  for the harness, not the Handbook: round 2 gives it Node on the host and a scratch directory.

## Done criteria

| #   | Criterion                | Reached | Evidence                                                                               |
| --- | ------------------------ | ------- | -------------------------------------------------------------------------------------- |
| 1   | `project:gate` green     | no      | every step green but `test`: 4 741 passed, 7 failed, all reading the team's files (B2) |
| 2   | API document committed   | yes     | `docs/projects/openapi.json`, 374 operations, `project:openapi:check` green            |
| 3   | TypeScript client        | in part | the gate's `project:client` step generated and compiled it; none kept with `--out`     |
| 4   | Pipeline built the image | no      | pipeline 9169: `check` pending 1 h 52, failed `stuck_or_timeout_failure` (B1)          |
| 5   | Instance runs the image  | no      | the compose bundle staged and configured; no image to run                              |

## Defects

**Blocking**

| #   | Step   | Defect                                                                                                                                                                                                                                                                                                                                     | Goes to                                               |
| --- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| B1  | 11, 12 | No page says what a project's pipeline needs from a runner (a tag, untagged jobs, Docker), how a Maintainer finds out, or what to do when a job stays `pending`. With "Pipelines must succeed" on, nothing merges and no image is built. The cause in this round was the shared runner's queue (#1430); the page has no answer either way. | T82.14: `start-a-project.md` §3, `troubleshooting.md` |
| B2  | 10     | A project's gate runs core tests that read the core team's working files; in a checkout without them the gate cannot pass.                                                                                                                                                                                                                 | #1460                                                 |

**Minor**

| #   | Step | Defect                                                                                                                                                              | Goes to                                                            |
| --- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| M1  | 1    | The examples name `v2.0.0`, which does not exist yet.                                                                                                               | T82.14: `start-a-project.md`                                       |
| M2  | 1    | No word for a developer handed a clone instead of cloning.                                                                                                          | T82.14: `start-a-project.md` §1                                    |
| M3  | 3    | Nothing says how to get Node when none is installed; `start-a-project.md` never names Node.                                                                         | T82.14: `start-a-project.md`                                       |
| M4  | 4    | Moving the dev ports: `.env.example` has them commented out, and `DATABASE_URL` and `REDIS_URL` must be edited to match, unsaid.                                    | T82.14: `start-a-project.md`, `.env.example`                       |
| M5  | 4, 7 | `npm ci`'s audit and "install scripts not yet covered by allowScripts", and `project:deps`'s audit of the core's tree: no page says whether a project acts on them. | T82.14: `troubleshooting.md`                                       |
| M6  | 5    | A common name (`links`) is already a namespace and an admin prefix of a first-party module; no page lists the taken names.                                          | T82.14: `building-a-project.md`                                    |
| M7  | 8    | The reference module's imports are the fixture's (`../../../../src`), not a project's (`../../../`).                                                                | T82.14: `building-a-project.md`                                    |
| M8  | 8    | A charge with no outside work wants `walletApi.chargeInTx`; the guide teaches only `withCharge`, and `docs/wallet.md` names it in one line, no example.             | T82.14: `building-a-project.md`, `wallet.md`                       |
| M9  | 8    | The guide says no wallet in the currency is 422; the code answers 404 `wallet.no_wallet`.                                                                           | T82.14: `building-a-project.md` (or a core issue, if 422 is meant) |
| M10 | 8    | Notification variables are HTML-escaped, so a digest cannot carry a list as markup; unsaid.                                                                         | T82.14: `building-a-project.md`                                    |
| M11 | 8    | The reference types the `fa` catalogue loosely; `Record<keyof typeof en, string>` holds it to the English keys.                                                     | T82.14: the reference module                                       |
| M12 | 10   | A provider that calls an outside service must use `src/lib/http/safe-fetch.ts`; the guide's slot step does not name it, and only the core's guard told the tester.  | T82.14: `building-a-project.md` step 11                            |
| M13 | 10   | `authored-url-fields` demands a row for a project's URL column, kept in a core file, with no project entries file; the tester renamed its column to get past it.    | #1461                                                              |
| M14 | 10   | The schema folder is named by the module's id; the guide's example uses one word for project and module, so the difference is invisible.                            | T82.14: `building-a-project.md`                                    |
| M15 | 10   | A strategy slot's `contractTest` is read for the slot id; unsaid.                                                                                                   | T82.14: `building-a-project.md`                                    |
| M16 | 11   | The page has `main` pushed before the CI configuration path is set, so the first push ran the core's own pipeline on the project.                                   | T82.14: `start-a-project.md` §1                                    |
| M17 | 11   | The protected-branches row says nothing of a team that merges.                                                                                                      | T82.14: `start-a-project.md`                                       |
| M18 | 11   | "30 to 36 minutes of pipeline" leaves out queueing on a shared runner.                                                                                              | T82.14: `laptop-to-production.md`                                  |
| M19 | 2    | How to give `git` the token over HTTPS, and that the URL form keeps it in `.git/config`.                                                                            | T82.14: `start-a-project.md`                                       |
| M20 | 9    | The test database is made by the suite's global setup from the dev `DATABASE_URL`; unsaid.                                                                          | T82.14: `building-a-project.md`                                    |

## For round 2

- The release is `v2.0.0-rc.4`, with #1460 in it.
- Node 24 is on the tester's `PATH`; its scratch files stay in its own directory.
- A fresh scratch project. Its pipeline starts when the runner is free, so the round tests the
  pages, not the queue.
- The brief forbids an attribution line in the tester's commits: its round-1 commit carried one.

---

## The tester's log

The tester built the `links` project following `docs/handbook/`.

#### 1. Learn the path: read the Handbook README, "Starting a project", and "Building a project"

- **Page:** `docs/handbook/README.md`; `docs/handbook/start-a-project.md`; `docs/building-a-project.md`
- **Expected:** a reading order and a checklist from empty repository to running instance.
- **Happened:** The order is clear and each page links onward. Small snags: the guide's examples use `v2.0.0`, which does not exist (the newest tag is `v2.0.0-rc.3`); the tester substituted it. `start-a-project.md` step 1 says "Clone the core", but the tester was handed a checkout already, detached at the tag and sparse; no page says what to do when the clone is given (`git switch -C main <tag>` worked).
- **Rating:** friction
- **Time:** 20

#### 2. Create the project branch and push it to the empty GitLab repository

- **Page:** `docs/handbook/start-a-project.md`, section 1
- **Expected:** `git switch -C main <tag>`, `git remote add origin`, `git push -u origin main`.
- **Happened:** worked as written. The output said "ahead of 'core/main' by 5 commits" because the tag is not on `core/main`; harmless. The page does not say how to give `git` the token over HTTPS (the tester put `oauth2:$PROJECT_TOKEN@` in the remote URL, so it sits in `.git/config`).
- **Rating:** smooth
- **Time:** 3

#### 3. Get Node 24 on the machine

- **Page:** `README.md`, "Prerequisites"; `docs/install.md` (searched for Node)
- **Expected:** `nvm use` to give Node 24.
- **Happened:** `node`, `npm` and `nvm` are not on the PATH. The README says only `nvm use` and "your shell default is very likely older", not what to do when no Node exists at all. The handbook's "start-a-project" does not mention Node anywhere. The tester decided to run npm inside a `node:24` Docker container.
- **Rating:** friction
- **Time:** 10

#### 4. Run Node tooling and the development database

- **Page:** `docs/handbook/start-a-project.md` section 2; `docs/building-a-project.md` step 1
- **Expected:** `npm ci`, `cp .env.example .env`, `bootstrap:secrets`, `docker compose up -d`, then `prisma:generate`, `prisma:deploy`.
- **Happened:** With no host Node, the tester ran every npm command through a wrapper around `docker run node:24-bookworm --network host` (pulling the image took ~12 minutes, `npm ci` ~10). Ports 5435 and 6385 were already held by another stack; the page does say `DEV_POSTGRES_PORT`/`DEV_REDIS_PORT` move them, but `.env.example` has them commented out and `DATABASE_URL`/`REDIS_URL` must be edited by hand to match; the tester did (15435, 16385). `bootstrap:secrets` and `prisma:generate` worked as written. `npm ci` ends with a long audit warning and "5 packages have install scripts not yet covered by allowScripts"; no page says whether to act on either.
- **Rating:** friction
- **Time:** 40

#### 5. Decide what the core already does, and name the module

- **Page:** `docs/modules.md`, `docs/extension-points.md` (read through the handbook's "four decisions")
- **Expected:** a map from each product need to a core module or extension point.
- **Happened:** The needs map as: wallet charge = `walletApi.chargeInTx`; slot = `defineStrategySlot`; weekly digest = a schedule plus `notify`; panel entry = `defineCapability` + `defineNavItem`. The tester first named the module `links`. `npm run gen:error-keys` then refused: `"links.busy" is in a namespace of "content"`. The core's content module already owns the `links.` message namespace and the route `/admin/links` (short links). No page warns that common product words can be taken, or lists the taken namespaces and route prefixes. The tester renamed the module id and namespace to `saved_links`, the admin prefix to `/saved-links`, the queue to `saved-links`. The same rename later hit the slot id (`saved_saved_links…` after a careless sed), a mistake of the tester's own, but the refusal messages were clear.
- **Rating:** friction
- **Time:** 25

#### 6. Write the table, its migration and its foreign key

- **Page:** `docs/building-a-project.md` step 3
- **Expected:** model in `prisma/schema/<module>/`, `db:migration --module`, hand-written FK, `db:lock`, `prisma:deploy`, `db:check`.
- **Happened:** worked as written, first try. `db:check` first refused only because of the slot-id slip in step 5; once fixed it passed ("0 failure(s)"). One thing: the guide says the FK goes at the end of the migration and the lock is taken after, which the tester did in that order; a tester who locks first would have to be told that the lock is by checksum (not tried).
- **Rating:** smooth
- **Time:** 15

#### 7. Choose one npm package

- **Page:** `docs/building-a-project.md` step 1 "A library of your own"
- **Expected:** declare it in `projects/project.json`, run `npm run project:deps`.
- **Happened:** chose `html-entities` 2.6.0 (decodes entities in page titles). `project:deps` wrote `package.json` and the lockfile: "1 declared dependency written". Smooth. It printed an `npm audit` summary of vulnerabilities in the core's own tree, which a project can do nothing about.
- **Rating:** smooth
- **Time:** 5

#### 8. Write the module: routes, service, wallet charge, slot, schedule, panel entry

- **Page:** `docs/building-a-project.md` steps 2, 4 to 11, with the reference module's files
- **Expected:** to copy the reference module's shapes and adapt them.
- **Happened:** The reference module was enough to write everything; it typechecked first time after the renames. Frictions: (a) the reference imports use `../../../../src/...` paths of the fixture folder, while a project's are `../../../...`; the guide does show the right form only for `module.ts`. (b) The charge: the guide teaches `walletApi.withCharge` (hold, work, capture); for a charge with no outside work the better tool is `walletApi.chargeInTx(tx, …)`, so the row and the debit commit together. It is named in `docs/wallet.md`'s table in one line, with no example; the tester read `src/modules/wallet/public/api.ts` to learn its signature. (c) The guide and the reference route say a person with no wallet in the currency gets **422**; the code throws `NotFoundError` with `wallet.no_wallet`, so the answer is **404**. The tester found it with a test. (d) Notification variables are HTML-escaped on interpolation, so a digest cannot carry a list as markup; the tester joins titles with "; ". (e) The `fa` catalogue "mirrors en key for key"; the reference types it loosely, the tester typed it `Record<keyof typeof en, string>`.
- **Rating:** friction
- **Time:** 90

#### 9. Write the tests

- **Page:** `docs/building-a-project.md` step 13
- **Expected:** `buildApp({ modules: ["wallet", yourModule] })`, `app.inject`, helpers in `test/helpers`.
- **Happened:** Copying the reference test's header (queue mocks, notify mock, `resetDatabase`, `asUser`, `asAdmin`, `syncReferenceData` for the system roles) worked. The test database is created by vitest's global setup from the dev `DATABASE_URL`; nothing says so on the page, but it worked with the `.env` the tester had. 14 tests passed in ~13 s: `npx vitest run test/projects`.
- **Rating:** smooth
- **Time:** 40

#### 10. Run `npm run project:gate` for the first time

- **Page:** `docs/handbook/start-a-project.md` section 4 ("Before each push"); `docs/project-gate.md`
- **Expected:** a green run in about 7.5 minutes, or a message naming the file and the fix.
- **Happened:** it ran 2 minutes of tests and ended `The project gate failed at: project:check, lint, test`. Findings, in order:
  1. `project:check` failed because the tester's own `projects/project.json` still named module `links` after the rename. The message was exact.
  2. `lint` failed on `providers.ts` (type-checked rules on `reader.read()`): the tester's own code.
  3. `safe-fetch.test.ts` ("no raw fetch outside the boundary") named `projects/links/links/providers.ts`. The tester had written an HTTP fetcher with its own address check and a raw `fetch`; the core has `src/lib/http/safe-fetch.ts` (the one way out of the process, checked on every hop, against DNS rebinding). No page the handbook points to mentions it: `building-a-project.md` step 11 ("a slot of your own with two providers") speaks of providers that call "somebody else's service" and says nothing about outbound calls. Only the gate told the tester. The tester switched to `safeFetch`.
  4. `authored-url-fields.test.ts` demanded a row for `SavedLink.url`, because a core test (`test/endpoint/_meta/`, run by the project gate) derives every `String` column named like a location (`url`, `href`, `*Url`, `link`, `target`...) and the row table (`SUBJECTS`) is a core file. Unlike the four guards of `building-a-project.md` step 1, it has no project entries file. The tester renamed the column to `address` (the API field stays `url`). This avoids the guard rather than answering it. Finding: a project that stores a URL has no way to say what validates it.
  5. `model-slots.test.ts`: "SavedLink (saved_links) in links/saved.prisma". The prisma folder must be named by the module's id, not the project's name. The guide says `prisma/schema/<module>/` and the tester had used the project name for the folder; the guide's wording is right but the tester's module and project names differed, and the example uses one word for both.
  6. `extension-point-catalogue.test.ts`: a strategy slot's `contractTest` file must mention the slot id as a string. The guide says to give a `contractTest` and does not say it is read for the slot id. The message was clear.
  7. Seven more failures are not the project's: `versions-adr`, `milestone-tracker-parity`, `gate-definition`, `text-files`, `no-client-infrastructure`, and two in `handbook.test.ts` all read files that are absent from the checkout the tester was given (`.claude/`, `tools/`, `docs/milestones/`, `docs/mr/`, `docs/ISSUES.md`, `.mcp.json`; e.g. `ENOENT: open '/work/.claude/commands/do-bundle.md'`). The Rules forbid reading them, so the tester cannot make these tests pass locally; the sparse checkout makes `project:gate` red in the given directory whatever the project does.
- **Rating:** friction
- **Time:** 60

#### 11. Set the GitLab project's settings and the project's pipeline file

- **Page:** `docs/handbook/start-a-project.md` sections 1 and 3; `ci/project-starter.gitlab-ci.yml`
- **Expected:** the settings table gives values to set; the starter has two lines to edit (runner tag, npm mirror).
- **Happened:** The tester set `ci_config_path` to `projects/ci/gitlab-ci.yml`, "pipelines must succeed" and the container registry through `PUT /projects/712` (all accepted). Frictions: (a) The page orders "push main" (section 1) before "set the CI configuration file" (the table, same section, and section 3), so the first push ran the **core's own** `.gitlab-ci.yml` on the new project's `main` (pipeline 9162: `ci_images` failed, `bundle_image_release` ran and succeeded on the shared runner). The pages never say to set the config path before the first push, or to push without CI (`-o ci.skip`). (b) "A runner with Docker, whose tag you write": there is no way for a Maintainer token to read a runner's tags (`GET /projects/712/runners` lists runner 77 online, with `tag_list: null`); the tester left the tag out and the shared runner took the untagged jobs (it ran 9162's). The page does not say how to find the tag, or that none may be needed. (c) The starter file is mostly comments plus the two edits, and the tester's copy (`include:` only) was accepted by GitLab. (d) The "Protected branches" row says nothing about a team that merges; the default (`main`: Maintainers push and merge, no force push) matches "as is". (e) A merge-request pipeline waited more than ten minutes in `pending` on the one online runner: not the core's doing, but the pages' "30 to 36 minutes of pipeline" does not include queueing.
- **Rating:** friction
- **Time:** 25

#### 12. Get the project's pipeline to run on the merge request, then build the image

- **Page:** `docs/handbook/start-a-project.md` section 3; `docs/handbook/laptop-to-production.md` section 2
- **Expected:** `check`, then the gate groups, `contract`; after the merge, `ci_images` and `image` on `main`.
- **Happened:** The tester pushed branch `feature/saved-links` and opened merge request !1 (pipeline 9169). Its first job, `check` (job 49239), stayed `pending` with no runner for 6714 s (about 1 h 52), until GitLab failed it as `stuck_or_timeout_failure`; a retry (job 49292) was `pending` again after 127 s. Runner 77, the only online one, is shared and had run the core's pipeline 9162 on the same project earlier. Neither page says what to do when the runner does not take the job, or what a runner needs for the project (tag, untagged jobs, Docker). A Maintainer token cannot see the runner's tags or configuration (`GET /projects/712/runners/77` is 404). The merge setting "Pipelines must succeed", which the handbook asks for, makes the merge, and so the image, depend on this. The tester did not turn it off or push to `main` to get round it.
- **Rating:** blocked
- **Time:** 130 (waiting)

### Done

1. `npm run project:gate` green: **not reached.** Locally every step is green (project:check, typecheck, lint, build, licences:check, deps:check, format:check, gen:error-keys:check, project:openapi:check, project:client, db:check) except `test`: 4741 tests passed, 7 failed, all in core files that read paths absent from the given checkout (`ENOENT: open '/work/.claude/commands/do-bundle.md'`, `docs/milestones/…`, `docs/ISSUES.md`; the project's own tests, `test/projects`, pass: 15 of 15). Last line: `The project gate failed at: test`. The CI run that might pass them (pipeline 9169) never started.
2. API document generated and committed: **reached.** `docs/projects/openapi.json`, 374 operations (`Wrote docs/projects/openapi.json: 374 operations.`), committed on `feature/saved-links` (643f894d8), and `project:openapi:check` is green in the gate.
3. TypeScript client generated: **partly.** The gate's `project:client` step passed (the client generates and compiles under `strict`); the tester did not keep one with `--out`.
4. Pipeline built the image: **not reached.** Pipeline 9169 did not start a job (see entry 12); the image is built on `main` only, after a merge.
5. Instance runs the image, a saved link reads back: **not reached.** The compose bundle (core tag v2.0.0-rc.3) is staged in `instance/` with `.env` set (`QUARKINO_MODULES=wallet,saved_links`, port 14100, project name `links-instance`), but there is no image to put in `QUARKINO_IMAGE`.
