# Releasing

A release is cut by a person, on GitHub, by one workflow: `.github/workflows/release.yml`. It
derives the version from the commits, builds the image once, tests that image installing,
upgrading and rolling back, then creates the tag and the GitHub release, pushes the tested image to
GHCR (and Docker Hub when configured) and signs it. The rules it follows are
[D-005](decisions/D-005-versions-and-upgrades.md); what a version promises is
[`support-policy.md`](support-policy.md) and [`api-versioning.md`](api-versioning.md).

## The version line

The public line starts at **1.0.0**. Its first releases are candidates: `1.0.0-rc.1`, `-rc.2`, …
until the maintainer cuts the stable `1.0.0`. A private pre-release line reached `2.0.0-rc.6`
before the project moved to GitHub; it is history, and nothing upgrades from it.

| Branch   | What a run cuts                      | `.releaserc.json`                                          |
| -------- | ------------------------------------ | ---------------------------------------------------------- |
| `main`   | the next candidate, `X.Y.Z-rc.N`     | `{ "name": "main", "prerelease": "rc", "channel": false }` |
| `stable` | a stable release, `X.Y.Z`            | `{ "name": "stable" }`                                     |
| `N.N.x`  | a backport on an older line, `N.N.Z` | `{ "name": "+([0-9]).+([0-9]).x" }`                        |

The number comes from Conventional Commits since the last tag: on `main`, any `feat`, `fix` or
breaking commit counts the candidate up (`1.0.0-rc.1` → `1.0.0-rc.2`); a run with only `docs`,
`chore`, `test` and the like since the last release cuts nothing and stops in its first job.

`channel: false` puts every tag on the default channel, so a tag made by hand, without
semantic-release's git note, still counts as the last release. `stable` is there because
semantic-release refuses a configuration with no release branch on the remote; it also is how the
stable `1.0.0` will be cut.

## Once, before the first release

1. **Create the `stable` branch** at the first commit, and push it:

   ```bash
   git push origin "$(git rev-list --max-parents=0 main | tail -n 1):refs/heads/stable"
   ```

   Protect it like `main` (no direct pushes). Nothing is released from it until the stable 1.0.0.

2. **Make sure there is a releasable commit.** With no tag, the first run cuts `1.0.0-rc.1` if any
   commit on `main` is a `feat`, a `fix` or a breaking change; a history of only `baseline` or
   `chore` commits releases nothing. No tag needs to be placed by hand.

3. **Docker Hub, if wanted.** Under _Settings → Secrets and variables → Actions_:

   | Name                  | Kind     | Value                                                                      |
   | --------------------- | -------- | -------------------------------------------------------------------------- |
   | `DOCKERHUB_USERNAME`  | secret   | the Docker Hub account that pushes                                         |
   | `DOCKERHUB_TOKEN`     | secret   | a Docker Hub access token of that account, _Read & Write_                  |
   | `DOCKERHUB_NAMESPACE` | variable | the organisation or user the image goes under; `quarkino` when it is unset |

   Without both secrets the run publishes to GHCR only and says so in its summary. Nothing else is
   needed: GHCR, the GitHub release and the signatures use the workflow's own token.

4. **After the first run, make the GHCR package public**: the organisation's _Packages →
   quarkino-core → Package settings → Change visibility_. GitHub creates a package private, and an
   install pulls without signing in. Docker Hub creates a public repository on the first push
   unless the account's default says otherwise.

5. **Actions may create releases**: _Settings → Actions → General → Workflow permissions_ must allow
   _Read and write_ (the workflow asks for what it needs, and an organisation may cap it).

## Cutting a release

_Actions → Release → Run workflow_, choose the branch (`main` for a candidate), _Run_. One release
runs at a time, and a running release is never cancelled by another.

| Job                              | What it does, and what it proves                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`                        | semantic-release's dry run (`scripts/release/next-version.ts`): the version this commit would be. Stops the run when there is none. Then the stable guard (`scripts/release/stable-guard.ts`): a stable version is refused until `v1.0.0` exists or the repository variable `RELEASE_STABLE_ENABLED` is `true`.                                                                                             |
| `image`                          | Builds the `Dockerfile` once with buildx, `linux/amd64`, with the version, commit and date baked in and the OCI labels (source, version, revision, licences `Apache-2.0`). Pushes it to GHCR **by digest, with no tag**: nothing names it until it has passed the tests.                                                                                                                                    |
| `install`, `upgrade`, `rollback` | `scripts/ci/bundle-test.ts` on the compose bundle, side by side, each on its own runner, all on that digest. `install`: three installs (no recipe, `corporate-site`, `corporate-site` + `shop`) and their smoke checks. `upgrade`: the previous release installs and takes data, this image upgrades it from a backup, the data reads back. `rollback`: the previous release runs on the upgraded database. |
| `publish`                        | semantic-release for real: the tag `vX.Y.Z[-rc.N]` on this commit, the GitHub release with its notes, the upgrade notes, and the assets `openapi.json`, `recipe.schema.json`, `sbom.cdx.json`. It fails unless the tag it made is the dry run's, on this commit. Then the tested digest is tagged (below), never rebuilt.                                                                                   |
| `sign`                           | cosign, keyless: each pushed digest signed with GitHub's OIDC identity, the package SBOM and the image's own SBOM attached as CycloneDX attestations, all verified, plus GitHub's build provenance. [`supply-chain.md`](supply-chain.md) says how anyone checks them.                                                                                                                                       |

**The previous release** an upgrade starts from is the newest `v*` tag before this commit, and its
image `ghcr.io/quarkinocom/quarkino-core:<that version>` (`scripts/ci/previous-release.ts`). Before
the first release there is none: `upgrade` and `rollback` say so, report a skipped case, and pass;
from the second release on they run. A tag whose image cannot be pulled fails them.

**The tags** (`scripts/release/image.ts release-tags`, D-005 §3): `X.Y.Z[-rc.N]` always, pushed
once and never overwritten (a run that finds it naming another digest fails); for a stable release
that is the newest of its lines, also `X.Y`, `X` and `latest`. A candidate moves no tag but its
own. The same tags go to `docker.io/<namespace>/quarkino-core` when Docker Hub is configured. Every
tag names the digest the tests ran (`skopeo copy --preserve-digests`, checked after each copy).

**After a release**, record what its stored workflows may name: on the released commit,
`npx tsx scripts/release/stored-workflow-keys.ts X.Y.Z[-rc.N]`, and commit
`test/fixtures/released-workflow-keys.json`. `test/contract/shipped-workflow-rollback.test.ts` holds
the shipped workflows to it, so the `rollback` job is not the first to find a row the release before
refuses. Left undone, the check is only stricter.

**A run that fails:**

- before `publish`: nothing was released. Fix, merge, run again. The untagged image stays in GHCR;
  the package's untagged versions can be deleted from its page.
- in `publish`, after the tag: _Re-run failed jobs_. The job finds its tag on this commit, skips
  semantic-release, takes the SBOM from the release, and pushes the image.
- in `publish`, when GitHub refused the release after the tag was pushed (1.0.0-rc.2: notes over
  its 125,000 characters, fixed since by `scripts/release/notes.mjs`): the tag has no release,
  so a re-run cannot take the SBOM from it. Create the release by hand at the tag, as a
  pre-release for a candidate, with the notes and the three files the configuration attaches
  (`openapi.json` and `recipe.schema.json` from the tag, and `sbom.cdx.json` from
  `npm run sbom -- --version X.Y.Z-rc.N` in a checkout of the tag). Then _Re-run failed jobs_.
- in `sign`: _Re-run failed jobs_. A second signature of the same digest is harmless.

## The stable 1.0.0, when the maintainer decides

Move `stable` to the tested commit of `main` (a fast-forward), set the repository variable
`RELEASE_STABLE_ENABLED` to `true`, run the workflow on `stable`, then remove the variable. The
release branch has no stable tag yet, so semantic-release cuts `1.0.0`. In the same change, raise
`release-policy.json`'s `minUpgradeFrom` to `1.0.0`: until then one candidate upgrades to the next;
after it, a candidate is no longer a version to upgrade from. From then on `main`'s
candidates count toward the next version (`1.1.0-rc.1`), and `stable` cuts the stable releases.

## Decisions to know

- **amd64 only.** An arm64 image built on the amd64 runner runs under QEMU: the `npm ci` (native
  argon2 and sharp) and the TypeScript build would take several times as long, and the
  install/upgrade/rollback tests would not have run on arm64 at all. Doing it properly means a
  second build on GitHub's arm64 runners, the three tests there too, and a multi-platform index
  assembled in `publish`, whose digest is what gets signed: about twice the runner time per
  release.
- **Docker Hub is a mirror.** It is skipped, visibly, when its secrets are absent; GHCR is the
  registry the documentation names.
- **`edge` is not published on GitHub yet.** No workflow pushes `main`'s head. Stage boxes follow
  the release candidates until one does.
- **There is no `CHANGELOG` file.** What changed is on the
  [releases page](https://github.com/quarkinocom/quarkino-core/releases): semantic-release writes each release's
  notes from its Conventional Commits (`scripts/release/notes.mjs`), then the upgrade notes added
  since the release before (`docs/upgrade-notes/`, `scripts/release/upgrade-notes.mjs`). Nothing is
  written back to the repository. What an endpoint now does differently is in
  [`api-versioning.md`](api-versioning.md).
