# Stage environment for Quarkino Core — the decision (#529)

> SPIKE output. The question was: does this repository need its own stage box, and if so, what
> shape? Recorded here so it is not reopened every milestone.

## Verdict

**Yes — one small box, deployed by CI from the registry image, tracking `main`, seeded with demo
data only.** Not the shape the client's box has, and not by the runbook this repository currently
carries.

Stand it up **before M39** (Order Desk), because M39 is the first milestone whose behaviour arrives
from outside the process.

---

## What the spike found first

This repository has no stage environment — but it does have a **runbook that deploys to somebody
else's**.

`DEPLOY-STAGE.md`, at the root of Quarkino Core, said:

```bash
rsync -az --delete  ./  root@<an-address>:/opt/<a-directory>/
```

That address is not a placeholder, and it is not ours. Resolving the client's stage hostname — from
the client's repository, which is where it belongs — returns exactly it: **the client's live stage
box.** (The address itself is deliberately not written down here; a test forbids it, and a document
that repeats it is one more place it can be copied from.)

So the documented "redeploy after code changes" step for this repository was: copy this working
tree, **with `--delete`**, over the client's running deployment. The two repositories are
permanently separate; this is exactly the crossing that separation exists to prevent, and it sat in
the file a person opens precisely when they are in a hurry to deploy.

**The de-brand (#121) made it worse rather than better.** It rewrote
the client's stage hostname → `stage-api.example.com` and left the address and the
application directory untouched. Before that commit the runbook at least announced whose box it was. Afterwards it reads
as a neutral template while still pointing at production hardware belonging to a client. A rename
that removes a name but keeps the address removes the warning, not the danger.

Fixed in this change, and now guarded: see [Enforcement](#enforcement).

---

## Why a box, and not just CI

CI already runs the full suite against a real Postgres and Redis, and already builds and pushes the
runtime image (`.gitlab-ci.yml` → `build_and_push_job`). Anything a test can assert, CI asserts.
The case for a box is only the things a test **cannot stand in for** — and there are four, all
concrete:

| What                   | Why a suite cannot cover it                                                                                                                                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Provider callbacks** | A Stripe webhook signature is computed by Stripe over a payload Stripe composed and delivered to a public URL. A fixture proves our verifier reads a fixture. It cannot prove a provider can reach us at all.              |
| **The clock**          | Reserve-48h holds, and M41's reminders, fail by _not firing_. Tests fake time, so a faked clock passes whether or not a delayed BullMQ job survives a process restart. Only a box that stays up for two days answers that. |
| **Deliverability**     | SMTP and SMS either arrive at a real inbox or handset from a real domain, or they do not. SPF/DKIM/DMARC have no unit test.                                                                                                |
| **The install story**  | See below — this is the one that is actually about the product.                                                                                                                                                            |

### The install story is the real argument

Quarkino Core's central claim is that a new white-label instance brings itself up: `bootstrap-secrets.ts`
generates `JWT_SECRET` / `COOKIE_SECRET` / `ENCRYPTION_KEY` into a fresh `.env`, and
`provisionInstanceSecrets()` provisions the DB-stored secrets on the first `prisma:seed`.

**That path has never been executed on a real host from this repository.** The existing box predates
the split and was rsynced from a developer's working tree — it was never installed, it was copied.
So the first bring-up of a Quarkino Core stage box is not merely somewhere to click: it is the only
existing test of the thing we intend to sell. If a clean instance cannot come up from an image, an
empty `.env` and a seed, that is a product defect, and it is much cheaper to find now than at the
first delivery.

### Why "wait until the panel exists" is the wrong gate

The issue asks whether a box is worth it before M31/M32 give it a UI to drive. It is — because
**none of the four items above is driven by a UI.** They are driven by providers and by the clock.
A Stripe webhook does not need an admin panel to arrive; a 48-hour hold does not need one to expire.
Gating the box on the panel would delay it past M39–M41, which are precisely the milestones that
need it. The panel, when it arrives, gets a working backend to point at — a consequence, not a
precondition.

---

## The shape

| Question           | Decision                                                                                                                                                                                                                                           |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Provisioning**   | One small VPS: Docker Compose (`docker-compose.stage.yml`, unchanged) behind host Nginx with Let's Encrypt. The topology is proven; only its operator changes.                                                                                     |
| **Artifact**       | **The registry image, by tag** — `$CI_REGISTRY_IMAGE:$CI_COMMIT_SHORT_SHA`, which CI already pushes on `main`. Never an rsync of a working tree.                                                                                                   |
| **Who deploys**    | **CI**, over a deploy key held in a masked/protected CI variable. No developer laptop has credentials to the box.                                                                                                                                  |
| **Tracks `main`?** | **Yes, automatically**, with a manual job to redeploy any earlier tag.                                                                                                                                                                             |
| **Data**           | `npm run prisma:seed` only — the same demo content a new instance gets. **Never** a copy of the client's database, scrubbed or otherwise.                                                                                                          |
| **Secrets**        | Generated **on the box, once**, by `node scripts/bootstrap-secrets.ts` before first start; DB-stored secrets provision themselves on the first seed. The CI deploy job carries the SSH key and registry credentials and **no application secret**. |
| **Database name**  | `quarkino_core_stage`, distinct from dev/test/perf.                                                                                                                                                                                                |
| **Smoke test**     | The deploy job fails unless `GET /health/ready` returns 200 with `db` and `redis` both true. A deploy that leaves the box down must be a red pipeline, not a surprise.                                                                             |

### Why the artifact must be an image, not an rsync

The rsync habit is what produced the defect at the top of this document. A working-tree copy has no
identity: nobody can say what is running, two people copying at once interleave, and the command
carries a hostname that outlives its context. An image tag is reproducible, names exactly the commit
it was built from, and is pushed by a pipeline that already ran the tests. The hazard and the
staleness both disappear for the same reason.

### Why automatic, and why that is safe here

A stage box that needs a human to remember is stale within a fortnight, and a stale stage box is
worse than none: people still trust it. Migrations apply automatically already — the compose
`migrate` service runs `prisma migrate deploy` before `api` and `worker` start. The data is seeded
demo content, so there is nothing on the box worth protecting from a bad migration; if one lands, the
answer is to fix forward or rebuild, both cheap. The manual re-tag job is the escape hatch for a
demo that must not move under a viewer's feet.

---

## Explicitly rejected

**Reuse the client's box on a second port/subdomain.** Two separate repositories sharing one host,
one Docker daemon and one Nginx is the separation existing only on paper. That box is also part of a
delivery that eventually leaves our hands. Rejected on both counts.

**A scrubbed copy of the client's data.** Forbidden by the repository separation, and scrubbing is a
promise rather than a guarantee — one un-scrubbed column is a real person's data on a box whose
purpose is to be poked at. The seed is already representative; where volume is wanted, see the
constraint below.

**No box at all, keep relying on CI.** Rejected on the four items above. CI would remain the gate for
correctness; it simply cannot receive a webhook or wait two days.

**Ephemeral per-MR review environments.** A good idea later and a poor one now: the behaviours that
justify a box are long-lived (a 48-hour hold, a DNS-verified sending domain, a webhook endpoint
registered with a provider). Those need an address that stays put. Revisit once the panel makes
per-branch previews useful to a reviewer.

---

## Constraints discovered, for whoever builds this

1. **`npm run dummy` will refuse this box.** `assertSafeTarget()` in `scripts/dummy/plan.ts` throws
   outright when `NODE_ENV=production` — which stage sets — and separately requires a database name
   matching `_dev|_test|_perf|_dummy|qc_wt*`; `quarkino_core_stage` matches neither. This is correct
   behaviour and must not be quietly loosened. If volume data on stage is wanted, that is its own
   decision with its own guard, not a `--force` in a runbook.
2. **Stage is deliberately permissive, and stage is public.** `docs/production-checklist.md` records
   `CORS_ORIGIN=*`, `COOKIE_SAMESITE=none` and `DOCS_ENABLED=true` as staging values. On an
   internet-facing box that also means a public Swagger and a public `/admin` login. Keep the docs
   public — for this product they are the shop window — but `ADMIN_PASSWORD` must be generated, not
   chosen, and the box gets a firewall (22/80/443 only).
3. **The box must not be a pet.** Everything it holds is derivable from an image tag plus a seed. If
   rebuilding it from zero is ever hard, something has been done to it that should have been a commit.

## Cost

One small VPS — the sizing driver is Postgres, not the Node processes; the client's box is the
reference shape. Weighed against the alternative (finding out at delivery that a clean instance does
not come up, or that webhooks never reached us), it is the cheapest insurance in the programme.

---

## Enforcement

A decision in a document is the same shape as the five defects this repository has already fixed:
declared correctly, enforced nowhere. So the part that can be executed, is —
`test/unit/no-client-infrastructure.test.ts` fails the suite if any tracked file names the client's
stage host, its app directory, or deploys by copying a working tree to a remote host.

## What happens next

A follow-up task carries the runbook and the CI deploy job. This document is the decision; it does
not need revisiting unless one of these changes:

- the two repositories stop being separate (they will not), or
- the programme drops provider integrations and time-based jobs (it will not), or
- the panel gains per-branch preview needs that ephemeral environments serve better — the one item
  above genuinely worth reopening.
