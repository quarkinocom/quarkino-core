# Working on Quarkino Core

Instructions for anyone, person or coding agent, who changes this repository. Read this file first,
then [`docs/STATUS.md`](docs/STATUS.md) for where the work stands and what comes next.

## What this is

A Fastify 5 + TypeScript + Prisma 7 + PostgreSQL 17 + Redis/BullMQ backend: a white-label **kernel**
and **modules** an instance switches on (content, commerce, payments, wallet, engagement, chat bots).
Two processes: the **API** (`src/server.ts`, only work that fits in one request) and the **worker**
(`src/worker.ts`, everything slow, retryable or scheduled). It serves JSON over HTTP and WebSocket;
the web front ends and the admin panel are separate applications.

Layering is strict: `routes → controllers → services → repositories → Prisma`. Only repositories
touch Prisma. External integrations live in `src/lib/*` behind small facades. A product built on the
core adds modules in a fork without editing core files: [`docs/handbook/`](docs/handbook/README.md).

## Where the knowledge is

| You need                                    | Read                                                                                                                              |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| How to design, code, test, review and ship  | The skills in `.claude/skills/<name>/SKILL.md` (index below). Any agent can read them as plain Markdown.                          |
| What each endpoint does, for whom, in order | [`docs/journeys/`](docs/journeys/README.md): every operation as a user journey (`npm run journeys:check`)                         |
| What is broken today                        | [`docs/journeys/FINDINGS.md`](docs/journeys/FINDINGS.md): 654 findings, ranked S1–S5; most are fixed, and the journeys mark which |
| Endpoint scenarios, inventory, performance  | `docs/endpoints/` (generated parts are checked by the gate; never hand-edit a generated file)                                     |
| Decisions and their reasons                 | `docs/decisions/` (ADRs), and `docs/*.md` per area (authorization, privacy, retention, payments, realtime, upgrade, install, ...) |
| The admin panel's contract                  | [`docs/admin-panel/`](docs/admin-panel/README.md)                                                                                 |
| Guards that were green for the wrong reason | [`docs/milestones/lane-contract.md`](docs/milestones/lane-contract.md): read before trusting a green check                        |
| How past work was planned and merged        | `docs/milestones/` (breakdowns) and `docs/mr/` (merge request descriptions). History, not instructions                            |
| The open backlog carried over               | `docs/backlog/issues/`: one file per open issue of the previous tracker, to be opened on GitHub                                   |
| Design knowledge for agents                 | `tools/project-mcp/knowledge/` (served by `tools/project-mcp/server.mjs` as an MCP server, `.mcp.json`)                           |

Issue numbers like `#1234` and merge requests like `!123` in older documents refer to the previous
tracker (a private GitLab). They are kept as history; new work is tracked on GitHub.

### Skills

`architecture`, `code-standards`, `testing`, `endpoint-testing`, `scenario-document`,
`response-contract`, `i18n`, `performance-budget`, `definition-of-done`, `milestone-workflow`,
`milestone-breakdown`, `personas`, the five `lens-*` reviews (customer, operator, super-admin, ui,
ux), `tooling`, `issue-tracking`, `merge-request`, `parallel-sessions`, `parallel-milestones`,
`compact-prep`. `issue-tracking`, `merge-request`, the `parallel-*` skills and the commands under
`.claude/commands/` describe the GitHub flow (`gh`, pull requests, the merge queue). `scripts/gitlab/*`
and its pinning tests are the retired GitLab flow, still in the tree until a later step; do not run
them.

## Setup and the gate

```bash
nvm use && docker compose up -d && npm ci
cp .env.example .env && npm run bootstrap:secrets
npm run prisma:generate && npm run prisma:deploy && npm run prisma:seed
npm run gate -- --list        # the 22 commands and where each runs
npm run gate > /tmp/gate.log 2>&1; tail -5 /tmp/gate.log
```

PostgreSQL is on **5435** and Redis on **6385** locally (remapped on purpose). Read the gate's own
last line (`The gate passed` / `The gate failed: ...`), never just an exit code, and never a summary
that cannot tell a skipped test from a passing one. `npm run test:impacted` runs only what your
change can affect. CI (`.github/workflows/ci.yml`) runs the static checks on every pull request and the whole gate, in six shards, in the merge queue before anything lands on `main`.

## Rules that are not negotiable

1. **Every change ships with its tests.** Touching an untested file means writing its tests then.
   Tests run against a real database and Redis; never call a real vendor in a test.
2. **A guard is trusted only after you have seen it fail.** Commit first, break the code, watch the
   guard fail with a message that names the problem, restore with `git checkout -- <file>`.
3. **A new Prisma model owes its registries**: privacy class, tenant scope (with a leakage-matrix row
   factory), retention, audit/history, export. The module form is one `defineModel({...})` in
   `src/modules/<id>/models.ts`; the gate names anything missing. See the `architecture` skill.
4. **Migrations**: `prisma migrate deploy` applies a migration statement by statement, so a failure
   half-applies it; a table rewrite (`ADD COLUMN ... STORED`, a type change) ends with `ANALYZE`.
   Released migrations are locked (`prisma/migrations/RELEASED.lock`); never edit one.
5. **The API contract**: a change of shape fails `spec:diff`. A breaking change needs a row in
   `docs/api-versioning.md` and the `breaking-change` label. A green `spec:diff` says nothing about a
   change of meaning: check that yourself.
6. **Nothing user-facing is hard-coded**: errors use the code registry (`src/i18n/error-codes.ts`)
   and the message catalogue; see the `i18n` and `response-contract` skills.
7. **No client identity in the core.** `npm run neutrality:check` refuses any client's name, brand
   or fixture. Products built on the core live in their own repositories.
8. **Metered providers** (SMS, AI, push) are multi-provider, with a usage ledger, a kill switch and
   alerts, and deliberately **no hard spend ceiling**. That is a decision, not an oversight.
9. **Secrets** are generated per instance (`npm run bootstrap:secrets`); stored secrets go through the
   secret box. Never print a secret, never commit `.env`.
10. **Research before deciding.** For a design choice, look at how mature systems solve it, cite the
    source in the issue or ADR, state the trade-off, then recommend.
11. **The journeys and the panel's screens move with the endpoint.** A change that adds an endpoint,
    or changes one in shape or in meaning (a refusal, a side effect, an order, a time, a setting it
    reads), updates its user journey in `docs/journeys/` and `manifest.json`, and for an `/admin`
    operation its screen in `docs/admin-panel/screens.md` and `screens.json`, in the same pull
    request. It also adds a note to `docs/api-versioning.md`: a `###` section with a row per operation saying what it now does or refuses, a change of meaning `spec:diff` cannot see included. A fix that closes a finding says so in the journey that named it. `journeys:check`
    fails an operation told nowhere and `gen:admin-panel:check` an admin operation on no screen; a
    change of meaning passes both, so check the prose yourself.

## Methods that save days

- **Cross-check a number** you derived with a script against an invariant the system already
  enforces. A wrong count looks like a finding, not like an error.
- **Wait on a command's own exit**, never on `pgrep -f` (it matches the waiting shell) or on a file
  being non-empty (it fires on partial output).
- **Reproducing a race**: use a rendezvous or a stagger, not a delay; volume is not discrimination;
  a mock intercepts the export binding, not a call inside the same module.
- **Read the code before trusting an issue's premise**; issues go stale.

## Commits and pull requests

- Work on a branch, never on `main`. Conventional Commits (`feat(scope): ...`, `fix(...)`,
  `docs(...)`), present-tense subject that says what is now true.
- **No AI attribution anywhere**: no `Co-Authored-By` trailer naming a tool or a model, no
  "Generated with ..." line, in commits, pull requests, issues or files. The author is the
  maintainer.
- One pull request per coherent change, with a description proportional to it (see the
  `merge-request` skill): what, why, how it was proved, what it does not do.
- Give every issue a commit of its own when one pull request closes several.
