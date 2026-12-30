# Starting a project, from zero to production

The whole path in one list, in the order a team does it: what to decide, what to click in GitLab,
which command to type. Each step is short and links the page that holds its detail. Every command
here is one the trial ran ([the fork trial](../releases/fork-trial.md)) or one the guide teaches
([Building a project](../building-a-project.md)).

Tick the boxes in a copy of this page, in the project's own issue tracker.

## 0. Before anything: four decisions

- [ ] **The project's name.** A lower-case slug (`myproject`). It becomes `name` in
      `projects/project.json`, the folder `src/projects/<name>/`, and the build part of every image
      version (`2.0.0+myproject.17`). It never changes.
- [ ] **The core release it starts on.** The newest release tag of the core (`git tag --list 'v*'`
      after the clone). Until 1.0.0 is cut, that is the newest candidate tag (`git tag --list 'v*-rc.*'`): a release candidate is
      fine for building; production runs on a final release. `<core tag>` below is this tag.
- [ ] **Rebase or merge, when a core release is taken.** A rebase keeps the history readable and is
      what the guide teaches, but it rewrites the default branch, so that branch must allow a force
      push. A merge needs nothing special. Decide now: the trial lost a step to a protected `main`
      that refused the rebase ([the trial, step 2](../releases/fork-trial.md)).
- [ ] **What the core already does.** Read [`docs/modules.md`](../modules.md) and
      [`docs/extension-points.md`](../extension-points.md) before designing. Write down each need
      of the product, and next to it the core module or extension point that covers it, or
      "missing". Keep that table in the project's own issue tracker, in the copy of this page, or in
      a file under `docs/projects/` (the project's own folder: `project:check` accepts it). A missing
      seam is an Extension request issue on the core, never an edit to a core file
      ([the contracts](contracts.md)).

## 1. The GitLab repository

- [ ] Create an **empty** GitLab project for the product (no README, no licence file: the push
      below brings the tree).
- [ ] Clone the core, keep it as a second remote, and push your branch:

```bash
git clone <the core's repository> myproject && cd myproject
git remote rename origin core
git remote add origin <your project's repository>
git switch -C main <core tag>                # your main, at the core release you start on
git push -u -o ci.skip origin main           # no pipeline yet: see below
git push -o ci.skip origin <core tag>        # the pipeline's check fetches it from your repository
```

**Handed a clone instead of cloning?** Skip the first line and work in it. A checkout detached
at a tag is fine: `git switch -C main <core tag>` makes your branch from it. Run
`git remote -v` first: the remote that points at the core must be named `core`, so rename it
as above before adding yours. `git tag --list 'v*'` shows which tags the clone carries.

**`-o ci.skip` on the first pushes** because the project's CI configuration file is not set yet
(the table below). A core release up to `v1.0.0-rc.5` still carries a `.gitlab-ci.yml` of its own,
which GitLab would run on your `main`, red or wasted; a later one carries none, and Auto DevOps may
run instead. Set the file, then push normally.

**Pushing over HTTPS** needs a token with `write_repository` (a personal, project or group
access token) in place of a password. Let a credential helper hold it: `git config
  --global credential.helper store` (plain text in `~/.git-credentials`) or your system's keychain,
then give the token as the password when `git push` asks. Writing it into the remote's URL
(`https://oauth2:<token>@host/…`) works too, but the URL, token included, is then kept in clear
in `.git/config` of that checkout: use SSH, or the helper, for anything that lasts.

- [ ] In the project's GitLab settings:

| Setting                                                           | Value                                                                                                                                                                                                                                     | Through the API (`PUT /projects/:id` unless said)                                                                                      |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| _Settings > Repository > Branch defaults_                         | `main`                                                                                                                                                                                                                                    | `default_branch=main`                                                                                                                  |
| _Settings > Repository > Protected branches_, `main`              | for a rebase team: _Allowed to force push_ on, for maintainers only. For a merge team: no force push; _Allowed to merge_ names the roles that merge (GitLab's default, Maintainers, leaves Developers able only to open a merge request). | `POST /projects/:id/protected_branches` with `name=main`, `allow_force_push`, `merge_access_level` (`40` Maintainers, `30` Developers) |
| _Settings > CI/CD > General pipelines > CI/CD configuration file_ | `projects/ci/gitlab-ci.yml` (step 3)                                                                                                                                                                                                      | `ci_config_path=projects/ci/gitlab-ci.yml`                                                                                             |
| _Settings > General > Visibility, project features, permissions_  | _Container registry_ on: the pipeline pushes the project's image to it                                                                                                                                                                    | `container_registry_access_level=enabled`                                                                                              |
| _Settings > CI/CD > Runners_                                      | a runner that meets [what the jobs need](#what-the-runner-must-offer), whose tag you write in step 3                                                                                                                                      | `POST /projects/:id/runners` with `runner_id`, to enable a runner of another project or group for this one                             |
| _Settings > Merge requests_                                       | _Pipelines must succeed_ on                                                                                                                                                                                                               | `only_allow_merge_if_pipeline_succeeds=true`                                                                                           |
| _Settings > CI/CD > Auto DevOps_                                  | off: a core tag carries no `projects/ci/gitlab-ci.yml`, and GitLab would run Auto DevOps on it                                                                                                                                            | `auto_devops_enabled=false`                                                                                                            |

Your repository carries the core tag the project is on: `project:check` compares with it, and the
pipeline fetches it from your repository, not from the core's. Push each new one as you take it
([taking a core release](taking-a-core-release.md#3-moving-the-fork)). Never push to the core's
repository from the fork: the `core` remote is for fetching.

## 2. The project file and the first run

- [ ] Write `projects/project.json` ([schema](../../scripts/project/project-file.schema.json),
      [the guide, step 1](../building-a-project.md#1-the-projects-repository)):

```json
{
  "name": "myproject",
  "core": "<core tag>",
  "modules": ["wallet", "myfeature"],
  "dependencies": {},
  "foreignKeys": []
}
```

`foreignKeys` stays empty until a table of yours points at `users.id`; then each key is declared
there ([the guide, step 3](../building-a-project.md#3-a-table)). A package you need is declared
under `dependencies` at an exact version, and installed by `npm run project:deps`: a package that
is only below another of the core's packages (not named in the core's `package.json`) may be
declared; one the core names may not ([the guide, step 1](../building-a-project.md#1-the-projects-repository)).

- [ ] **Node 26 and Docker** on the machine (`node --version` prints `v26`; `docker --version`
      answers). The version is pinned in `.nvmrc`. With no Node installed, install
      [nvm](https://github.com/nvm-sh/nvm) (or any installer of Node 26 from nodejs.org), open a new
      shell, and run `nvm install` in the checkout, which reads `.nvmrc`; `nvm use` picks it on
      later days. An older Node makes `npm ci` fail in ways that do not name Node.
- [ ] Run it on your machine. PostgreSQL listens on 5435 and Redis on 6385. When another stack holds
      a port, move it in `.env`: uncomment `DEV_POSTGRES_PORT` or `DEV_REDIS_PORT` and set the same
      port in the host of `DATABASE_URL` or `REDIS_URL` under it, or the API looks at the other
      stack's database. Docker Compose names its containers and its `postgres_data` volume after the
      folder, so two checkouts of the same folder name on one machine share both: give each its own
      name with `COMPOSE_PROJECT_NAME=<name>` in `.env` (commented in `.env.example`) before the
      first `docker compose up -d`:

```bash
npm ci
cp .env.example .env
npm run bootstrap:secrets     # every secret, generated on this machine
docker compose up -d          # PostgreSQL and Redis for development
npm run prisma:generate       # the typed client; npm ci does not write it
npm run prisma:deploy         # the schema
npm run prisma:seed           # reference data and a first operator
npm run dev                   # the API; npm run worker in a second terminal
```

`npm ci` and `npm run project:deps` end with warnings that install scripts of some packages are
"not yet covered", and an audit of vulnerabilities. They are the core's lockfile talking, and
nothing failed: [troubleshooting](troubleshooting.md#on-a-laptop) says what to do about each.

- [ ] `curl -s localhost:4000/health/ready` answers with `"db":true` and `"redis":true`.
- [ ] Commit `projects/project.json`. Nothing else of the core's has changed:

```bash
npm run project:check
```

## 3. The project's pipeline

- [ ] Copy the starter and set the two lines that are yours, the runner tag and the npm mirror
      (delete the `NPM_CONFIG_REGISTRY` line if the runner reaches the public npm registry):

```bash
mkdir -p projects/ci
cp ci/project-starter.gitlab-ci.yml projects/ci/gitlab-ci.yml
```

- [ ] Commit and push it on a branch, open a merge request, and watch the first pipeline: `check`,
      then `gate:static`, `gate:database`, `gate:suite`, `contract`. On the trial's runner the
      whole pipeline took about 30 minutes once a runner took the first job; a runner shared with
      other projects adds its queue to that
      ([`docs/project-gate.md`](../project-gate.md#a-forks-pipeline)).
- [ ] After the merge, the default branch also builds the image (`ci_images`, `project_image`) and
      pushes it to the project's registry, tagged `<core>_<name>.<pipeline number>` and `<name>-edge`.

### What the runner must offer

The template's jobs ask a runner for these, and nothing more:

| Job                                               | Needs                                                                                                                                                                                     |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check`, `gate:*`, `contract`                     | a Docker (or Kubernetes) executor that pulls `node:26` and starts the service containers `postgres:17-alpine` and `redis:7-alpine` beside the job                                         |
| `ci_images`, `project_image` (the default branch) | a Docker daemon the job reaches: the runner mounts the host's `/var/run/docker.sock` into the job. The template starts no daemon of its own, so a runner that is not privileged is enough |
| every job                                         | a way to pull images and `npm ci`: the public registries, or the mirror `NPM_CONFIG_REGISTRY` names                                                                                       |

**The tag.** The starter puts one tag under `default.tags`. A job runs only on a runner that
carries that tag, or, when you delete the `tags:` block, on a runner set to _Run untagged jobs_.
**Delete the block only if the runner runs untagged jobs**: on one that does not, the job stays
`pending` with no message (the job's `stuck` is `null` in the API), however idle the runner is.
A Maintainer finds out in _Settings > CI/CD > Runners_: it lists the runners the project may use
(its own, its group's and the instance's), each with its tags, whether it runs untagged jobs, and
whether it is online. Through the API: `GET /projects/:id/runners` lists the runners without their
tags; `GET /runners/:runner_id`, for an id from that list, answers `tag_list` and `run_untagged`.
If the runner you were told of is not listed, the project may not use it: an instance-wide runner
can be switched off for a project there, and a group or project runner is enabled for it by an
Owner or Maintainer. If neither shows the tags, ask whoever runs the runner for the tag and for
whether it takes untagged jobs.

A job that stays `pending` is waiting for a runner. [Troubleshooting](troubleshooting.md#gitlab)
says how to tell a queue from a runner that will never take it.

What each job proves, and what the template leaves out of the core's own gate, is
[`docs/project-gate.md`](../project-gate.md). Never edit `ci/project.gitlab-ci.yml`: it is a core
file and moves with each core release you take.

## 4. Building the product

The work of every day, on a branch, through a merge request. The guide shows each kind of change
with a file of the reference module to copy; the table says where, and what to run afterwards.

| I want to add …                                   | Read                                                                                  | Then run                                                                                                                                |
| ------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| a module (a feature of the product)               | [step 2](../building-a-project.md#2-a-module)                                         | add it to `src/projects/index.ts` and to `modules` in `projects/project.json`                                                           |
| a table, or a column                              | [step 3](../building-a-project.md#3-a-table)                                          | `npm run db:migration -- <name> --module <module>`, read the SQL, `npm run db:lock`, `npm run prisma:deploy`, `npm run prisma:generate` |
| an endpoint (public, a person's own, the panel's) | [step 4](../building-a-project.md#4-routes-public-a-persons-own-and-the-panels)       | `npm run project:openapi`, and commit `docs/projects/openapi.json` with the route                                                       |
| a permission and a screen in the panel            | [step 5](../building-a-project.md#5-a-permission-and-a-place-in-the-panel)            |                                                                                                                                         |
| a feature switch or a setting                     | [step 6](../building-a-project.md#6-a-feature-flag-and-a-setting)                     |                                                                                                                                         |
| an error a client reads, in two languages         | [step 7](../building-a-project.md#7-an-error-in-two-languages)                        | `npm run gen:error-keys`                                                                                                                |
| a message to a person (mail, SMS, push)           | [step 8](../building-a-project.md#8-telling-a-person-something)                       |                                                                                                                                         |
| a background job or a schedule                    | [step 9](../building-a-project.md#9-work-on-a-clock-a-queue-a-worker-a-schedule)      | `npm run worker` runs it locally                                                                                                        |
| a charge to a person's wallet                     | [step 10](../building-a-project.md#10-charging-the-wallet-for-a-call)                 |                                                                                                                                         |
| an external provider behind a slot                | [step 11](../building-a-project.md#11-a-slot-of-your-own-with-two-providers)          |                                                                                                                                         |
| reference data an instance starts with            | [step 12](../building-a-project.md#12-reference-data-and-a-recipe)                    | `npm run prisma:seed` on a fresh database                                                                                               |
| an npm package                                    | [step 1](../building-a-project.md#1-the-projects-repository), "A library of your own" | declare it in `projects/project.json`, then `npm run project:deps`                                                                      |
| tests                                             | [step 13](../building-a-project.md#13-tests)                                          | `npx vitest run src/projects test/projects`                                                                                             |

Before each push, the short check, then the whole one before a merge request is marked ready:

```bash
npm run project:check
npm run typecheck && npx vitest run src/projects test/projects
npm run project:gate          # what the pipeline runs; about 7.5 minutes on a laptop
```

When the project gate refuses something, its message names the file and the fix. The rules it
holds a project to, and why, are [`docs/project-gate.md`](../project-gate.md).

## 5. The front end

- [ ] The front end takes the API document from the repository (`docs/projects/openapi.json`, kept
      current by `npm run project:openapi`) or from a running instance (`/docs/json`).
- [ ] A TypeScript front end takes the typed client: the pipeline's `contract` job keeps it as an
      artifact, and `npm run project:client -- --out <dir>` writes it locally. A front end in another
      language generates its own from the document ([the guide, step 14](../building-a-project.md#14-the-api-document-and-a-typed-client)).
- [ ] A mobile app sends `X-Session-Transport: token` at sign-in
      ([`docs/api-contract-standards.md`](../api-contract-standards.md)).

## 6. The first instance

[From a laptop to production](laptop-to-production.md) has every step. In short:

- [ ] A host with Docker; the bundle of `deploy/compose/` from the core tag your project is on.
- [ ] `.env`: `QUARKINO_IMAGE` is **your project's image, by digest**, never the core's and never
      `edge`; `QUARKINO_MODULES` is the list of `modules` in `projects/project.json`.
- [ ] `docker compose run --rm secrets`, `docker compose run --rm install`,
      `docker compose up -d --wait`, then the first sign-in, which forces a new password.
- [ ] A mail relay before anyone tries to sign in as a person: a person's sign-in code goes by mail
      or SMS.
- [ ] [`docs/production-checklist.md`](../production-checklist.md), every line, before real users.

## 7. Living with it

- [ ] **A core release arrives**: [taking a core release](taking-a-core-release.md). Read its
      upgrade notes, rebase (or merge), move `core`, run the project gate, let the pipeline build
      the new image, then `upgrade --backup-file` on each instance.
- [ ] **The core lacks something**: an Extension request issue on the core, from its template. The
      core adds the seam; the project waits for the release that carries it, or keeps a workaround
      inside its own files.
- [ ] **Backups**: `docker compose run --rm backup` on a schedule, and one restore tried
      ([`docs/install.md`](../install.md#what-to-back-up)).

## When something refuses

[Troubleshooting](troubleshooting.md) lists every refusal the trial and the documentation test met,
with its cause and its fix.
