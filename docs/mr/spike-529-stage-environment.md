## Summary

SPIKE #529 asked whether Quarkino Core needs a stage environment of its own. It does — and the spike
found something more urgent on the way to the answer.

## The runbook in this repository deployed to the client's box

`DEPLOY-STAGE.md`, at the root of Quarkino Core, said:

```bash
rsync -az --delete  ./  root@<an-address>:/opt/<a-directory>/
```

That address resolves to the **client's live stage box** — verified by a DNS lookup of the client's
stage hostname during the spike. The address is not repeated here on purpose: the guard test below
forbids it in tracked files, and a document that quotes it is one more place to copy it from.

So the documented redeploy step for this repository was: copy this working tree, **with `--delete`**,
over the client's running deployment. The two repositories are permanently separate, and this is
precisely the crossing that separation exists to prevent — sitting in the file a person opens when
they are in a hurry.

**The de-brand (#121) made it harder to notice rather than safer.** It rewrote
the client's stage hostname → `stage-api.example.com` and left the address and the
application directory untouched. Before that commit the runbook at least announced whose box it was; afterwards it read as
a neutral template while still pointing at a client's hardware. A rename that drops the name but
keeps the address removes the warning, not the danger.

## The decision

`docs/milestones/stage-environment-decision.md` — **one small VPS, deployed by CI from the registry
image, tracking `main`, seeded with demo data only, before M39.**

The case for a box is only what a test suite **cannot** stand in for, and the doc names four:

| What                  | Why a suite cannot cover it                                                                |
| --------------------- | ------------------------------------------------------------------------------------------ |
| Provider callbacks    | A fixture proves our verifier reads a fixture. It cannot prove Stripe can reach us at all. |
| The clock             | Reserve-48h and M41 reminders fail by _not firing_; a faked clock passes either way.       |
| Deliverability        | SPF/DKIM/DMARC have no unit test.                                                          |
| **The install story** | The strongest one — see below.                                                             |

`bootstrap-secrets.ts` + `provisionInstanceSecrets()` are the product's central claim: an instance
brings itself up with its own secrets. **That path has never been executed on a real host from this
repository.** The existing box predates the split and was rsynced from a working tree — it was never
installed, it was copied. So the first bring-up is the only existing test of what we intend to sell,
and it is far cheaper to fail now than at a delivery.

The doc also records **why "wait until the panel exists" is the wrong gate**: none of the four is
driven by a UI. A webhook does not need a panel to arrive; a 48-hour hold does not need one to
expire. Gating the box on M31/M32 would delay it past exactly the milestones that need it.

Rejected explicitly, so they are not re-argued each milestone: sharing the client's box, any copy of
the client's data (scrubbed or not), doing nothing, and per-MR ephemeral environments.

## Why the artifact must be an image

The rsync habit is what produced the defect above. A working-tree copy has no identity — nobody can
say afterwards what is running, two people copying at once interleave, and the command carries a
hostname that outlives its context. An image tag names the commit it was built from, and CI already
pushes it on `main`. The hazard and the staleness disappear for the same reason.

## Enforcement, not documentation

Five defects fixed in this repository lately shared one shape: **declared correctly, enforced
nowhere.** This one had that shape too, so the rule is executable.

`test/unit/no-client-infrastructure.test.ts` fails the suite if any tracked file names that host,
its app directory, or deploys by copying a working tree to a remote host — the last pattern narrow
enough that a `root@example.com` in a fixture is not a false positive.

**Verified against the real violations before fixing them:** it caught all four remaining lines in
`tools/project-mcp/knowledge/05-deployment.md`. A guard only ever seen passing is not a guard.

## Also corrected

- `README.md` said "Staging runs as a Docker Compose stack" in the present tense. There is no stage.
- `01-overview.md` listed the client's box under "Live environments" as ours.

## Follow-up

**#535** — stand the box up: provision, first manual bring-up (deliberately the first real run of the
white-label install path), `image:` in the compose file, a `deploy_stage` CI job gated on
`GET /health/ready`, and a rebuild-from-zero acceptance criterion. It carries one constraint found
here: `npm run dummy` refuses a stage box twice over (`NODE_ENV=production`, and a database name that
is not disposable) — correct behaviour that must not be loosened with a `--force`.

## Verification

- `npm run lint` · `npm run typecheck` · `npm run format:check` — clean
- **353 test files / 2598 tests passing** (from 352 / 2594)
