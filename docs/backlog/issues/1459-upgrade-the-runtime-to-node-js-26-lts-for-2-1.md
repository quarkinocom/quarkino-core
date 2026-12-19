# Upgrade the runtime to Node.js 26 (LTS) for 2.1

> **Done in [#81](https://github.com/quarkinocom/quarkino-core/issues/81)** (2026-12-19), before 1.0.0 rather than after, by the maintainer's decision. Kept as the record of the plan.

> Carried over from the previous tracker: issue 1459, opened 2026-11-07. Labels: area::devops, area::platform, area::tooling, effort::M, persona::devops, persona::docs, persona::dx, persona::qa, priority::medium, type::task.

> **Target release:** 2.1.0, after 2.0.0 final · **Effort:** M (about half a day of work, plus one full pipeline round) · **Self-contained:** this issue is written so a fresh session can do it with no other context.

## Goal

Move the runtime from Node.js 24 to Node.js 26 everywhere the core declares it (the development pin, the production image, the CI images, the project template, the docs) in one change, proven by the full gate and the bundle tests. Projects get an upgrade note telling them what they must change.

**Personas:** 🛠️ DevOps · 👨‍💻 DX · 🧪 QA · 📚 Docs

## Why

- Node.js 26 entered Active LTS on 2026-10-28 and is supported until 2029-04-30. Node.js 24 is supported until 2028-04-30 ([DevX](https://www.devx.com/coding/nodejs-26-lts-new-features-release-date/), [InMotion](https://www.inmotionhosting.com/support/news/nodejs-v26-released/); both secondary sources. **First step: confirm both dates on nodejs.org's release schedule and cite it in the MR.**)
- Node 26 is the last release on the old odd/even schedule; Node 27 starts an annual, all-LTS model. A 2.x line that lives into 2028 should not end on a runtime that leaves support first.

## Current state (measured 2026-11-07)

- **Installed:** `v26.13.0` is in nvm on the development machine (`~/.nvm/versions/node/v26.13.0`), next to `v24.19.0`.
- **Dependencies accept 26.** `engines` read from `node_modules`:
  - `prisma` and `@prisma/client` 7.9.1: `^20.19 || ^22.12 || >=24.0`
  - `argon2`: `>=16.17.0`
  - `esbuild`: `>=18`
  - `bullmq`: `>=14.17.0`
  - `ioredis`: `>=20.0.0`
  - `fastify` and `msgpackr-extract`: none
- **Native code runs on 26.** `argon2` hashes on 26 with the binaries `npm ci` installed under 24 (N-API prebuilds). `npx --no prisma --version` runs on 26.
- **The unit suite is green on 26:** `npx vitest run test/unit` passed, 275 files and 3 441 tests, with the `node_modules` of a Node 24 `npm ci`.
- **Not yet run on 26:** the integration, endpoint and contract suites (real Postgres and Redis); the build of the production image; the bundle tests (install, upgrade, rollback); the PDF renderer; and media upload, which uses streams.

## Known risks to check first

1. **A major changes timing, and a timing change shows up as unrelated failures.** `scripts/node-version.ts` records the 22 → 24 move: the wrong major gave "five failing tests in three files that have nothing to do with the change". The causes were `AsyncLocalStorage.enterWith` and the scheduling of Fastify's `onResponse`. Expect the same shape here. A failure in request-context isolation, the timeline sentinel or the memory measurements is the runtime, not the code under test. Diagnose before changing a test.
2. **Readable streams changed.** Node 26 reads one buffer at a time instead of reading ahead (per the InMotion summary; confirm in the official 26.0.0 notes). The media upload and variants, CSV and XLSX exports, the invoice and document renderer, and the backup and restore paths of the bundle all use streams. Run their suites, and compare any throughput test with its 24 baseline.
3. **Removed APIs.** `http.Server.prototype.writeHeader()`, six legacy stream modules, `--experimental-transform-types`. Search `src/`, `scripts/` and `test/` for each, including in dependencies: `npm ls` plus a grep of `node_modules` for `writeHeader(`.
4. **Native addons.** `argon2` and `msgpackr-extract` are N-API and load on 26. Rebuild them anyway with a fresh `npm ci` on 26, and check `npm ci` prints no `gyp` build, which would mean no prebuild for 26's ABI.
5. **The runner's disk.** The shared runner (#77) must pull `node:26` (about 1.7 GB) and `node:26-bookworm-slim`. It has filled up three times this month. Check `df -h /` on it before the first pipeline (the owner has the access); `/etc/cron.d/docker-prune-6h` cleans it every 6 hours.
6. **Intl and ICU.** `src/services/reports/period.ts` relies on Node 24's full ICU (`Intl` with `timeZone` and `calendar`). Confirm 26 still ships full ICU (`node -p "Intl.DateTimeFormat().resolvedOptions()"` and the reports suite).

## Every place that names Node 24 (from `git grep` on `main`, 2026-11-07)

| File                                                          | Line(s)                           | Change                                                                                                                                                         |
| ------------------------------------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.nvmrc`                                                      | 1                                 | `24` → `26`                                                                                                                                                    |
| `package.json`                                                | `engines.node`                    | `>=24.0.0` → `>=26.0.0` (it is checked against `.nvmrc` by `scripts/node-version.ts`)                                                                          |
| `package-lock.json`                                           | root `engines`                    | regenerated by `npm install --package-lock-only` on 26; review the diff, which should only be the root `engines`                                               |
| `Dockerfile`                                                  | 6                                 | `FROM node:24-bookworm-slim` → `node:26-bookworm-slim`                                                                                                         |
| `ci/node.Dockerfile`                                          | 1, 10                             | the comment and `FROM node:24` → `node:26`                                                                                                                     |
| `.gitlab-ci.yml`                                              | 126, 393, 413, 453, 650, 655, 841 | each `image: node:24` → `node:26`, and the comments that name the image                                                                                        |
| `ci/project.gitlab-ci.yml`                                    | 79, 87                            | the project template's node jobs: `node:24` → `node:26`                                                                                                        |
| `README.md`                                                   | 129, 142, 369                     | "Node.js 24" → 26                                                                                                                                              |
| `docs/supply-chain.md`                                        | 41                                | `node:24-bookworm-slim` → `node:26-bookworm-slim`                                                                                                              |
| `scripts/worktree/new.sh`, `scripts/worktree/remove.sh`       | 24–30, 18–24                      | the comment and `nvm use 24` → `nvm use 26`                                                                                                                    |
| `scripts/db/squash/catalogue.ts`, `scripts/db/squash/dump.ts` | 9, 7                              | comments naming CI's `node:24` image                                                                                                                           |
| `src/services/reports/period.ts`                              | 28                                | the comment "Node 24's full ICU" (after risk 6 is confirmed)                                                                                                   |
| `test/unit/node-version.test.ts`                              | 40–58                             | the fixtures that read `24`: keep them as fixtures of the function, or move them to 26, but the test must still read the real `.nvmrc` and `engines` and agree |
| `test/unit/git-hooks.test.ts`                                 | 103                               | expects "needs Node 24": it follows `.nvmrc`                                                                                                                   |
| `.githooks/pre-commit`                                        | 15, 21                            | reads `.nvmrc`; check its message names no number                                                                                                              |

**Do not change** `docs/endpoints/perf/*.json` (`"nodeVersion": "v24.19.0"`). Those are measurements, and they record the runtime they were taken on. New measurements on 26 record 26 by themselves.

**Also check by search, not by this table:** `git grep -nE "node:24|Node 24|Node\.js 24|nvm use 24|\b24\.19"` must return only `docs/endpoints/perf/` and `docs/releases/` (history) after the change. Any other hit is a place this table missed.

## Sub-tasks

- [ ] Confirm the dates and the breaking changes on nodejs.org (the release schedule and the 26.0.0 announcement), and cite them in the MR.
- [ ] Locally on 26: `nvm use 26`, `rm -rf node_modules`, `npm ci`, `npm run prisma:generate`, then `npm run gate`. Read the line "The gate passed/failed", never the exit code. All 20 commands must pass.
- [ ] Investigate each failure against risks 1 to 6 before touching a test. A changed test needs the reason in its commit.
- [ ] Change every row of the table, one commit per kind of change (pins, images, docs).
- [ ] Build the production image locally on `node:26-bookworm-slim`. Run it with the compose bundle (`deploy/compose/`): `secrets`, `install`, `up -d --wait`, then `curl /health/ready` and `/admin/system/info`.
- [ ] Rebuild the CI image (`ci/node.Dockerfile`) through the pipeline's `ci_images` job, and check `pdftotext` and `unzip` are in it.
- [ ] Write the upgrade note: `docs/upgrade-notes/`, kind `env`, `Action required` first (the format is in `docs/upgrade-notes/README.md`). It must say:
  - the image's runtime is Node 26, nothing to do for an instance that runs the core's image;
  - a project's own `projects/ci/gitlab-ci.yml` copied from the starter names `node:24` and must move to `node:26`;
  - a developer runs `nvm install 26 && nvm use`;
  - a project with its own native dependency rebuilds it.
- [ ] Update the Handbook where it names the runtime (`docs/handbook/`, `docs/building-a-project.md`) and the project CI starter (`ci/project-starter.gitlab-ci.yml`, if it names the image).
- [ ] The MR runs the full pipeline, including `install_test`, `upgrade_test` and `rollback_test`. All green.

## Acceptance criteria

1. **Given** `.nvmrc` and `package.json`, **then** both declare 26, and `scripts/node-version.ts` refuses a Node 24 shell with its message naming 26 and `nvm use`.
2. **Given** a fresh `npm ci` on Node 26.x, **then** `npm run gate` passes, 20 of 20 commands, and the timeout-margin report shows no case at or above 60% of its timeout that was not there on 24. If one is new, it is named in the MR with both numbers.
3. **Given** the merge request's pipeline, **then** every job is green on the `node:26` images, including `install_test`, `upgrade_test` and `rollback_test`.
4. **Given** the production image, **then** `docker run --rm <image> node --version` prints `v26.`, and an instance installed from it with the compose bundle answers `/health/ready` and `/admin/system/info`.
5. **Given** an upgrade from the previous release's image to this one (the `upgrade_test` job, or by hand), **then** it succeeds with the database of the previous release; the runtime change needs no migration.
6. **Given** `git grep -nE "node:24|Node 24|Node\.js 24|nvm use 24"` after the change, **then** it returns only `docs/endpoints/perf/` and `docs/releases/`.
7. **Given** the suites that use streams (media, exports, documents and invoices, backup and restore), **then** they pass on 26. Each throughput or memory measurement among them is within its 24 baseline, or the MR names the difference.
8. **Given** the reports suite, **then** `Intl` with `timeZone` and `calendar` gives the same periods on 26 as on 24.
9. **Given** the upgrade note, **then** it is kind `env`, starts with `Action required`, and tells a project exactly which file of its own to change (`projects/ci/gitlab-ci.yml`) and with what.
10. **Given** `npm ci` on 26, **then** no native module is compiled from source (no `gyp` lines); each loads from its prebuild.

## Definition of Done

- [ ] All ACs verified, each with its evidence in the MR (a command's output, a job's id).
- [ ] `npm run gate` passed locally on 26, 20 of 20; the log's "The gate passed" line is quoted in the MR.
- [ ] The MR pipeline is green, the bundle tests included.
- [ ] The upgrade note is merged with the change, not after it.
- [ ] The README, the Handbook and `docs/supply-chain.md` name Node 26.
- [ ] No AI attribution in any commit, MR or file.
- [ ] The issue is closed with `status::done` on merge, and the MR's release notes (a `feat` or `fix` commit, so semantic-release cuts a version) say the runtime moved.

## Test notes

- The node-version guard is the one test that reads the pins. Run `test/unit/node-version.test.ts` and `test/unit/git-hooks.test.ts` first.
- Sabotage check for AC1: with `.nvmrc` at 26, run a command under Node 24 and watch the guard refuse. Restore with `git checkout --` on committed work only.
- A shell that does not source nvm has no `node` on the PATH; use `export PATH=$HOME/.nvm/versions/node/v26.13.0/bin:$PATH`.

## Risks / edge cases

- A project that copied the CI starter before this release keeps `node:24` in its own `projects/ci/gitlab-ci.yml` until it reads the note. Its pipeline then runs the gate on 24 while the image runs 26. The note must make that the first action.
- If a stream-dependent test regresses and the cause is in a dependency, file it; this issue does not change the dependency's major version.
- The runner's disk: two new base images. Pull them once, when the core's queue is empty.

## Not in this issue

- Moving to Node 27 or any later release.
- Changing a dependency's major version for Node 26. File it separately if one turns out to be needed.
