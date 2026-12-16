## Summary

The repository half of #535. The stage stack pulls a tagged image instead of
building on the server, and CI deploys the commit it just built — refusing to go
green unless the box comes back healthy.

The box itself is not here: provisioning the VPS, its DNS record, the deploy key
and the first hand bring-up need a machine and the owner's credentials. **#535
stays open** for those.

## Key changes

- **`docker-compose.stage.yml`** — the three app services take
  `image: ${APP_IMAGE:-quarkino-core:local}` beside their existing `build:`. A
  laptop bring-up still builds; the box pulls. Deploying an image rather than a
  working tree is what makes "which commit is running" answerable from the box
  alone.
- **`deploy_stage`** — runs on every merge to `main`, needs
  `build_and_push_job`, SSHes in, pulls `$SHA_TAG`, recreates with `--no-build`.
  `--no-build` is load-bearing: without it a missing image silently falls back to
  building the working tree on the server, which is the failure this job exists
  to remove.
- **The health gate** — polls `$STAGE_HEALTH_URL` for up to 150s and fails
  unless the body reports **both** `db` and `redis` true. A 200 whose body says
  the database is down is exactly what a status-code check accepts.
- **`deploy_stage_tag`** — manual, takes `TAG`; the way back from a bad deploy
  and the way AC6 is exercised without inventing a commit.
- **`DEPLOY-STAGE.md`** — the manual runbook is now labelled the fallback, with
  the automatic path and the rollback job described above it.

## What CI holds

An SSH key, plus the registry credentials it already had. Every application
secret is generated **on the box** by `scripts/bootstrap-secrets.ts` and never
leaves it, so a compromised pipeline can redeploy the box and still cannot read
what the box knows. Four protected+masked variables are required and are named
in a comment above the job: `STAGE_SSH_KEY`, `STAGE_HOST`, `STAGE_PATH`,
`STAGE_HEALTH_URL`.

## Testing & verification

- `docker compose -f docker-compose.stage.yml config` parses
- `.gitlab-ci.yml` parses; jobs resolve to `test_job`, `build_and_push_job`,
  `deploy_stage`, `deploy_stage_tag` over stages `test → build → deploy`
- `typecheck` · `lint` · `format:check` clean
- **AC7 holds**: `no-client-infrastructure` and `no-client-brand` pass — the new
  runbook names our own host and deploys an image, never a copied tree
- The deploy job itself is unexercised until a box exists. That is stated rather
  than implied.

## Behavior / compatibility

No application change. Until the four CI variables are set, `deploy_stage` is
the only job that can fail, and only on `main`.

## Security 🔒

The pipeline gains the ability to restart the stage box. It gains no ability to
read it: no application secret is in the repository, in CI, or in the image.

## Refs

Part of #535, which stays open for the VPS, the DNS record, the first bring-up
and the destroy-and-rebuild verification. Follows #529's recorded decision in
`docs/milestones/stage-environment-decision.md`.
