# Taking a core release

The update cycle of a project: learning that the core released, reading what the release asks,
moving the fork onto it, proving the result, and upgrading each instance. In the order of the work.
Every command here is one the fork trial ran on its updates ([the trial](../releases/fork-trial.md),
steps 2 and 3).

## 1. Knowing a release exists

- **Watch the core's releases.** On the core's GitLab project: _Notifications > Custom > New
  release_. Each release is a tag (`v<major>.<minor>.<patch>`, or a candidate with `-rc.<n>`) with release notes.
- **Which releases still receive fixes**, and for how long, is
  [`docs/support-policy.md`](../support-policy.md). A security patch is a patch release of each
  supported minor; take it within the window that page names.
- **A candidate** (`-rc.N`) is for trying a release on a stage instance before it is final. A
  production instance runs a final release.

## 2. Reading what it asks

Before touching the fork, read the release notes of **every** release between the one the project
is on (`core` in `projects/project.json`) and the one you take. Each carries a section **Upgrade
notes**, `Action required` first ([how they are written](../upgrade-notes/README.md)).

| A note of kind | Is for                               | What it asks                                                      |
| -------------- | ------------------------------------ | ----------------------------------------------------------------- |
| `module`       | the project's developers             | a change to the module API, or a module added, removed or renamed |
| `env`          | whoever runs the project's instances | a setting in `.env` added, changed or now required                |
| `migration`    | whoever runs the project's instances | a migration the upgrade applies; a backup before it               |

Also read, in the release notes, the **breaking changes** of the HTTP API: the project's own
document, regenerated in step 5, shows which of them reach the project's clients.

**Crossing a major** (from 2.x to 3.x): stop at the last minor of the previous major first, take
it, upgrade every instance to it, then take the new major
([`docs/upgrade.md`, "The rules"](../upgrade.md#the-rules)). A major removes what the previous
major deprecated, and its migrations assume the previous major's last schema.

## 3. Moving the fork

A project chose rebase or merge when it started
([starting a project, step 0](start-a-project.md#0-before-anything-four-decisions)). Rebase is the
default: the project's commits stay on top of the core's, one line, and `project:check` compares
with one tag. It rewrites the default branch, so that branch must allow a maintainer's force push.

```bash
git fetch core --tags
git switch -c core-<tag> main                     # the update on a branch of its own
git rebase --onto <tag> <old tag>                 # old tag: core in projects/project.json
```

Then, in the same branch, move `core` in `projects/project.json` to `<tag>` and commit it, and
push the tag to your repository before the branch: the pipeline's `check` fetches the tag
`core` names from there, and fails without it.

```bash
git push -o ci.skip origin <tag>
```

**By merge**, when the default branch is protected against a force push:

```bash
git fetch core --tags
git switch -c core-<tag> main
git merge --no-ff <tag>
```

Either way the update goes through a merge request of its own, so the pipeline proves it before
the default branch takes it. With a rebase, the merge request's branch is the new history: after
it is green, `git push --force-with-lease origin core-<tag>:main` by a maintainer, or merge it
with fast-forward only (_Settings > Merge requests > Merge method: Fast-forward merge_).

## 4. Conflicts

While the project edits no core file, only three files can conflict, each for a known reason.

| Conflict in                         | Why                                                                | Recipe                                                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `prisma/migrations/RELEASED.lock`   | both the release and the project added migrations                  | `git checkout <tag> -- prisma/migrations/RELEASED.lock`, `npm ci`, `npm run prisma:generate`, `npm run db:lock`, `git add` it, continue |
| `package.json`, `package-lock.json` | the release changed its dependencies, and the project declared one | `git checkout <tag> -- package.json package-lock.json`, `npm run project:deps`, `git add` both, continue                                |
| `src/projects/index.ts`             | never: the core ships it empty and never changes it                | if it conflicts, the project edited it in a way the core did too; that is a defect to report on the core                                |

**Anything else that conflicts** means a core file was edited on the project's side. Find it on
the old base before going further:

```bash
git rebase --abort
npm run project:check -- --base <old tag>
```

It names each core file the project changed. Move each change into the project's own files, or
open an Extension request for the seam it needed, then start again.

**A release migration dated before a project migration.** Migrations apply in the order of their
folder names. A project migration written before the release was cut sorts before the release's
newer ones, and one the instance already applied can sort after a release migration it has not.
`db:check` holds names, the `-- depends-on:` header and the lock, not that order across a fork,
and what `upgrade` does with such a history is not proven yet (spike S1, #1249). Until it is: when
a release carries a migration, upgrade a copy of the production database on the stage instance
first, and read the migrations the upgrade's preflight lists
([`docs/upgrade.md`, step 3](../upgrade.md#3-a-check-if-you-want-one-first)).

## 5. Regenerating

```bash
npm ci
npm run prisma:generate
npm run project:deps          # when projects/project.json declares a dependency
npm run project:openapi       # the instance's document, the core's routes with yours
npm run gen:error-keys        # the error keys, the core's with yours
```

Commit what they changed. Then read the merge request's `spec:diff` as **what the core changed for
the project's clients**: a breaking change there is the release's, and the merge request needs the
`breaking-change` label and a note to the project's front-end team.

## 6. Proving it

```bash
npm run project:check
npm run project:gate
```

Push the branch and open the merge request. The pipeline runs the same gate by group, and after
the merge the default branch builds the image with its new version: `<tag>+<name>.<n>`, tagged
`<tag>_<name>.<n>` ([from a laptop to production](laptop-to-production.md#4-the-image-and-its-version)).

## 7. Upgrading each instance

Stage first, production after. On each instance, with the new image's **digest**:

```bash
docker compose run --rm backup                    # prints the archive's path
# set QUARKINO_IMAGE in .env to the new image, by digest
docker compose pull
docker compose run --rm upgrade --backup-file <the archive's path>
docker compose up -d --wait
curl -fsS <public address>/health/ready
```

Take the bundle's `docker-compose.yml` from the new core tag too, when the release notes say it
changed. The pipeline's `deploy` job does all of this when the project has set its variables
([from a laptop to production](laptop-to-production.md#6-deploying-from-the-pipeline)). On Dokploy:
take a backup by hand first, then redeploy with the new image
([`deploy/dokploy/README.md`](../../deploy/dokploy/README.md#before-real-data)).

Then check `/admin/system/info`: the version is `<tag>+<name>.<n>`.

**Going back**: [`docs/upgrade.md`, "Going back"](../upgrade.md#going-back). Within a major, the
previous image runs on the upgraded database; across one, restore the backup.
