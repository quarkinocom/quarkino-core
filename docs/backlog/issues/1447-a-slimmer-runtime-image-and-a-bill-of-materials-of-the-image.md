# A slimmer runtime image, and a bill of materials of the image itself

> Carried over from the previous tracker: issue 1447, opened 2026-10-14. Labels: area::ops, effort::M, type::task.

## Goal

The release image ships what it runs and nothing else, and its bill of materials covers the image, not only the package tree.

## Current state

- The image keeps the whole development tree: one `npm ci` in `Dockerfile`, so every devDependency (test runner, linters, type tooling) is in the production image.
- The SBOM a release attaches since #1224 (`npm run sbom`, `sbom.cdx.json`) is of the shipped package tree from the lockfile. It does not list the base image's OS packages, nor the development packages the image carries in fact. `docs/supply-chain.md` records this as a gap.
- An image SBOM needs a scanner (syft or an equivalent) on the runner, which is short of disk.

## Target state

1. A multi-stage `Dockerfile` whose runtime stage has `npm ci --omit=dev` (or a pruned copy) plus what the runtime needs at boot (the Prisma engine and the generated client, the migration runner the upgrade uses). Measured before and after: image size, cold start, and the install/upgrade/rollback jobs green.
2. An image SBOM (OS packages and the node tree as installed), attached as an attestation beside the package SBOM, or the decision not to, with its reason, once the runner's disk is known (the remote gate machine may change that).

## Acceptance Criteria

- [ ] The runtime image has no package `licences:check` treats as development-only; a test proves it from the built image's tree.
- [ ] `install_test`, `upgrade_test` and `rollback_test` are green on the slimmer image.
- [ ] Size before and after is recorded in the merge request.
- [ ] `docs/supply-chain.md` says what the release's SBOMs cover, with the gap either closed or restated.

## Notes

Found while closing #1224 (the SBOM commit's body: "The SBOM is of the package tree, not of the image"). Not a 2.0.0 blocker.
