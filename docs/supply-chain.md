# Supply chain: what a release says it is made of

Every release attaches a software bill of materials (SBOM): the packages the application ships,
each with its version, package URL, licence and hash, and which needs which. Its image is signed,
and the SBOM attached to it as a signed attestation (#1224). Enterprise
buyers and security questionnaires ask for one; `licences:check` (`docs/dependency-licensing.md`)
was until now the only supply-chain step, and it reads the same tree.

## The SBOM

| What              | Where                                                                                  |
| ----------------- | -------------------------------------------------------------------------------------- |
| The document      | `sbom.cdx.json`, an asset of every GitHub release, beside `openapi.json`               |
| The format        | CycloneDX 1.6, JSON (`application/vnd.cyclonedx+json`)                                 |
| What it describes | the application, at the release's version, and every package `dependencies` reach      |
| Made by           | `npm run sbom` (`scripts/sbom/`), in semantic-release's `prepare` step, before the tag |
| Checked in review | GitLab's `sbom` job did, on a change to the dependencies; GitHub's CI does not yet     |

```bash
npm run sbom                      # sbom.cdx.json at the package's version (0.0.0-development)
npm run sbom -- --version 1.2.0   # what the release job writes for 1.2.0
```

The output is reproducible: no timestamp, no serial number, sorted lists. A local run at a
release's commit with its version is the same bytes as the release's asset, which is how anyone
can check the asset against the source. The first run installs the generator from the registry into
`scripts/sbom/tool/`; every later run is offline.

**What it lists, exactly.** The tree `licences:check` judges: every package `dependencies` reach in
`package-lock.json`, and nothing else. `npm run sbom` refuses to write a document that lists a
package outside that tree, misses one inside it, or has a component without a package URL
(`scripts/sbom/bom.ts`, `bomFindings`). Development tools (the test runner, the linter, the
release tooling) are not in it.

**What it does not list.** The package SBOM is of the lockfile's tree, not of the image. The
image also holds the operating system's packages of `node:26-trixie-slim`, and the renderer's Typst
and fonts. That is what the **image's own SBOM** is for (below). Since #1447 the image no longer carries the development tree: its runtime stage holds what
`npm prune --omit=dev` leaves (the Prisma CLI is a production dependency, because `quarkino install`
and `upgrade` apply migrations with it, and so is tsx, which runs the operator scripts of the
production checklist). It is not exactly the package SBOM's tree. Measured on the first slim build,
the image held 23 packages the lockfile marks `devOptional` and the SBOM leaves out (TypeScript,
which Prisma names as an optional peer, with a few packages of the configuration loader's parser,
all MIT or Apache-2.0), and lacked 56 optional platform builds (esbuild's and sharp's for other
systems) the SBOM lists. The image's own SBOM below is the list of what is there.

### The image's SBOM

The `sign` job reads the pushed digest with syft (`anchore/sbom-action`), writes a CycloneDX
document of the image (operating system packages and the node tree as installed), checks that it
describes a container with components, and attaches it to the digest as a **second** signed
CycloneDX attestation, beside the package SBOM's. A digest therefore carries two attestations of
type `cyclonedx`; the image's is the one whose `metadata.component.type` is `container`:

```bash
cosign verify-attestation "$IMAGE" --type cyclonedx \
  --certificate-identity-regexp '^https://github\.com/quarkinocom/quarkino-core/\.github/workflows/release\.yml@refs/heads/' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  | jq -r .payload | base64 -d | jq 'select(.predicate.metadata.component.type == "container") | .predicate'
```

It is not a release asset: the asset stays the package SBOM, which `npm run sbom` writes before the
tag exists. The image's can only be made after the image is built and pushed.

## The image's signature

A release's image is signed **keyless**, in the `sign` job of `.github/workflows/release.yml`
([`releasing.md`](releasing.md)): GitHub gives the job an OIDC token, Sigstore's Fulcio exchanges it
for a certificate valid for ten minutes that names the workflow which asked
(`https://github.com/quarkinocom/quarkino-core/.github/workflows/release.yml@refs/heads/<branch>`),
cosign signs the image's **digest** with it, and the signature goes to Sigstore's public
transparency log, Rekor. There is no key to create, keep or lose. The same job attaches the
release's `sbom.cdx.json` as a signed CycloneDX attestation, checked first to be of this version,
and adds GitHub's build provenance (`actions/attest-build-provenance`, SLSA). It signs each copy:
GHCR's, and Docker Hub's when the release was pushed there (a signature is stored in the
registry beside the image, so each registry holds its own). It verifies both before it ends.

### For anyone: checking a release's image

The digest is on the release page and in the `publish` job's summary; `docker buildx imagetools
inspect ghcr.io/quarkinocom/quarkino-core:<version>` prints it too. With cosign 2.6 or newer:

```bash
IMAGE=ghcr.io/quarkinocom/quarkino-core@sha256:<digest>   # or docker.io/quarkino/quarkino-core@…

# Signed by this repository's release workflow, from one of its branches:
cosign verify "$IMAGE" \
  --certificate-identity-regexp '^https://github\.com/quarkinocom/quarkino-core/\.github/workflows/release\.yml@refs/heads/' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com

# Its SBOM, signed the same way, as the predicate of a CycloneDX attestation:
cosign verify-attestation "$IMAGE" --type cyclonedx \
  --certificate-identity-regexp '^https://github\.com/quarkinocom/quarkino-core/\.github/workflows/release\.yml@refs/heads/' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  | jq -r .payload | base64 -d | jq .predicate

# GitHub's build provenance (GHCR only):
gh attestation verify "oci://$IMAGE" --repo quarkinocom/quarkino-core
```

The identity is what is checked: a signature made by any other workflow, repository or fork fails
it. The predicate has the same content as the release's `sbom.cdx.json` asset.

### Before GitHub: the GitLab pipeline's key pair

The GitLab pipeline (`.gitlab-ci.yml`, kept for reference) signed with a key pair instead, in its
`sign_image` job (`scripts/release/sign.ts`), and a release it signed is checked with `cosign.pub`,
which stays in the repository for that reason and for the job's own tests. What follows is how that
pair was made; GitHub releases need none of it.

#### For the owner: the key pair, once

The key is made on your machine and never passes through the repository, a merge request, a
chat or a CI log. Nobody else creates, sees or stores it.

1. Install cosign 2.6.5 from its release page,
   <https://github.com/sigstore/cosign/releases/tag/v2.6.5>, and check the binary against
   `cosign_checksums.txt` there (`sha256sum -c`).
2. In an empty directory outside any repository:

   ```bash
   cosign generate-key-pair
   ```

   It asks for a password twice. Choose a long one: it is the second half of the key. It writes
   `cosign.key` (the private half, encrypted with that password) and `cosign.pub` (the public
   half). Do not use `cosign generate-key-pair gitlab://…`: it creates the CI variables itself,
   neither protected nor masked, so every pipeline, a merge request's included, could read them.

3. In GitLab, project **Settings → CI/CD → Variables**, add two variables:

   | Key                  | Type     | Value                                      | Protect | Mask        |
   | -------------------- | -------- | ------------------------------------------ | ------- | ----------- |
   | `COSIGN_PRIVATE_KEY` | File     | the whole of `cosign.key`, BEGIN/END lines | yes     | no (\*)     |
   | `COSIGN_PASSWORD`    | Variable | the password from step 2                   | yes     | yes, hidden |

   (\*) GitLab masks single-line values only; the key is several lines, and is encrypted. A
   `Variable` holding the key's text works too: the job uses a file path or the PEM text, whichever
   it is given.

4. Make sure the release tags are protected (**Settings → Repository → Protected tags**, `v*`,
   Maintainers). A protected variable reaches a pipeline of a protected ref only; on an unprotected
   tag the job finds no key and passes unsigned.
5. Commit `cosign.pub` at the repository's root, in a merge request of its own. It is public by
   design: it is how everyone checks a signature, and the job verifies with it.
6. Keep `cosign.key` and the password in your password manager, then delete the working copies.
   A lost key is replaced by a new pair (steps 2 to 5); a release signed before is checked with
   the public key it was signed with, so keep each retired `cosign.pub` (for example as
   `cosign-<year>.pub`) when you replace it.

#### Checking an image the GitLab pipeline signed

The digest of a release's image is on its GitLab release page (the "Container image" link). With
cosign 2.6.5 or newer, and the `cosign.pub` of that release's tag:

```bash
IMAGE=<registry>/<project>@sha256:<digest>

# Signed by the key whose public half is cosign.pub:
cosign verify --key cosign.pub --insecure-ignore-tlog=true "$IMAGE"

# Its SBOM, signed by the same key, as the predicate of a CycloneDX attestation:
cosign verify-attestation --key cosign.pub --insecure-ignore-tlog=true --type cyclonedx "$IMAGE" \
  | jq -r .payload | base64 -d | jq .predicate
```

`--insecure-ignore-tlog=true` is there because nothing is written to the public transparency log
(below); the check is that the holder of the private key signed this digest. The predicate has the
same content as the release's `sbom.cdx.json` asset.

## Overrides

`package.json` → `overrides` lifts a transitive package only where its parent pins an exact version
with a published advisory and has no release that moves it. Each entry names that parent, and
`test/unit/dependency-overrides.test.ts` fails when the parent changes its pin, so the entry is read
again then. A package the parent takes as a range needs no override: move it in the lockfile.

| Parent (version)                        | Package                 | From, to                     | Ships                                                                                                                              |
| --------------------------------------- | ----------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `prisma` 7.10.1                         | `mysql2`                | 3.24.4 → 3.27.0              | yes, with the CLI; only Prisma Studio loads it, for a MySQL URL                                                                    |
| `@prisma/config` 7.10.1                 | `effect`                | 3.20.0 → 3.22.6              | yes; the CLI validates `prisma.config.ts` with its `Schema`                                                                        |
| `@hey-api/shared` 0.5.0                 | `cross-spawn`, `semver` | 7.0.6 → 7.1.2, 7.8.4 → 7.8.6 | the parent does not, but its exact pins held back the one hoisted copy that `fastify`, `argon2` and the Prisma CLI's tree also use |
| `@hey-api/json-schema-ref-parser` 1.4.4 | `js-yaml`               | 4.2.0 → 4.3.3                | no; the client generator                                                                                                           |

The Prisma entries go away with Prisma 8, which is a migration of its own: the CLI, the client and
the adapter move together (`test/unit/prisma-pin.test.ts`).

## Decisions, and what they rest on

**The generator is CycloneDX's own `@cyclonedx/cyclonedx-npm`**, version 7.0.1 (published
2026-11-13), Apache-2.0, pinned with its whole tree in `scripts/sbom/tool/package-lock.json`.

- **`npm sbom` was measured and refused.** npm ships it since v10 and it writes CycloneDX
  ([docs](https://docs.npmjs.com/cli/v11/commands/npm-sbom)). On this lockfile, with
  `--omit dev`, it listed 251 of the 302 shipped packages: it leaves out every package a production
  dependency and a development one both reach. `dotenv`, a direct dependency that `prisma`'s
  configuration loader also uses, was missing; so were `ajv`, `yaml` and `semver`. An SBOM that
  omits shipped packages is worse than none.
- **The CycloneDX generator lists every shipped package** (302 of 302 when this was measured, 454
  since the Prisma CLI and tsx became production dependencies). Asked for the tree without `dev` from the
  lockfile, it also lists development packages that npm installs as peers (the Prisma CLI was one
  until #1447), and it marks each of those
  `cdx:npm:package:development`. `npm run sbom` takes the marked ones out, which leaves exactly the
  `licences:check` tree. It validates the document against the CycloneDX schema itself, and
  `npm run sbom` refuses a run whose output does not say it did (before 7.0 the tool skipped the
  validation silently when its validator was missing; now it fails)
  ([README](https://github.com/CycloneDX/cyclonedx-node-npm)).
- **Not a dependency of the project.** Added to `devDependencies`, version 6 brought 103 packages
  into the root lockfile. In a lockfile of its own it costs nothing until `npm run sbom` runs, and it
  is installed with `--ignore-scripts`. Its 34 packages are permissive by the rules `licences:check`
  holds a shipped package to (`test/unit/sbom.test.ts`).
- **The tool's manifest names the JSON validator** (`ajv`, `ajv-formats`, `ajv-formats-draft2019`).
  From 7.0 the generator installs none
  ([release notes](https://github.com/CycloneDX/cyclonedx-node-npm/releases/tag/v7.0.0)), so a bump
  of the generator alone stops the release at its SBOM. The XML validator, `libxmljs2`, is left out:
  the document is JSON, and that native module brought `node-gyp`, `tar`, `glob` and `cross-spawn`.
- **The file name** follows the CycloneDX convention for JSON documents, `*.cdx.json`
  ([specification overview](https://cyclonedx.org/specification/overview/)). The document
  stays at CycloneDX 1.6, asked for by name: the generator also writes 1.7, its default since 7.0,
  and moving the release's asset to it is a decision about who reads it.

**The release asset is the SBOM of the package tree, and the image has an SBOM of its own.** The
GitLab pipeline could not make an image SBOM: it needs a scanner that reads the image (syft is the
usual one), a tool pulled onto the runner, and that runner was short of disk. A GitHub-hosted runner
has the room, so since #1447 the `sign` job makes it (above), as a second attestation on the
digest. The package SBOM stays the release's asset because it is what `licences:check` governs and
it exists before the tag. The base image's packages are its publisher's; the image SBOM lists them
so a buyer's questionnaire has an answer. The development tree is gone from the image, which
closes the gap this section used to record. The first release that runs the new step is the proof
of it; until then it is read, not run.

**On GitHub, keyless.** GitHub's OIDC issuer is one the public Sigstore instance trusts, so the
reason below for a key pair no longer holds: the release workflow signs keyless, with
`id-token: write`, and the certificate names the workflow and branch that signed. That reverses
the next two decisions for GitHub releases: there is no key, and every signature is in the public
transparency log, which is what makes a keyless signature checkable (the certificate outlives its
ten minutes only through the log's timestamp). Publishing a release's digest there costs nothing:
the digest is public on GHCR anyway.

**On GitLab, a key pair, not keyless signing.** Keyless signing swaps the job's OIDC token for a short-lived
certificate from Sigstore's Fulcio, which issues one only for an OIDC issuer it trusts. The public
instance trusts GitLab.com, and GitLab documents keyless signing for GitLab.com only; a
self-managed GitLab needs a self-hosted Sigstore (Fulcio and Rekor) of its own
([GitLab](https://docs.gitlab.com/ci/yaml/signing_examples/)). This GitLab is self-managed, so the
honest choice is a key pair: the private half a protected CI variable, the public half in the
repository, as the triage of #1224 proposed. The variables are created by hand because cosign's own
`gitlab://` provider writes them unprotected and unmasked (`pkg/cosign/git/gitlab/gitlab.go` at
v2.6.5).

**On GitLab, nothing in the public transparency log** (`--tlog-upload=false`). With a key pair, the key is
the root of trust; the log would add a public timestamp of each signature. It would also make the
job depend on a service outside this GitLab, from a runner whose internet access has failed
before (#1306), and publish each release's digest. Left for the owner to reverse: removing the
flag uploads, and the verifier then drops `--insecure-ignore-tlog=true`.

**cosign 2.6.5, not 3.x** (on GitHub too: `sigstore/cosign-installer` installs 2.6.5, verified
against its checksum, so both pipelines sign in the same format). cosign 3 turns on by default the protobuf bundle format, service URLs
fetched from Sigstore's TUF repository, and signatures stored as OCI 1.1 referring artifacts
([changelog](https://github.com/sigstore/cosign/blob/main/CHANGELOG.md)). The first needs the
network the key pair avoids, and the last needs a registry that serves the referrers API, which
this GitLab registry is not known to. 2.6.x stores the signature and the attestation as tags beside
the image, which every OCI registry accepts, and still receives security fixes (2.6.5 carries
GHSA-fx35-mq7g-6g98). cosign 3.1 verifies what 2.6 signs. It is pinned in `ci/sign.Dockerfile`,
downloaded once by `ci_images` and checked against the release's sha256; the image shares its base
with the Docker-driving jobs' image, so the runner adds cosign's layer (about 140 MB) and nothing
pulls it again.

**Not a step of `npm run gate`.** The gate needs no network, and the first `npm run sbom` installs
the generator from the registry. The suite tests everything but the generator's run
(`test/unit/sbom.test.ts`); the `sbom` job runs it on a merge request that changes the
dependencies, and the release job before every tag.
