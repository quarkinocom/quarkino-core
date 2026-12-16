# T82.8 — The trial: from a core tag to a deploy, and one update

> Carried over from the previous tracker: issue 1430, opened 2026-10-14. Milestone: M82 — Starting a Project on the Core. Labels: area::api-contract, area::dx, area::ops, effort::L, persona::devops, persona::dx, persona::product, persona::qa, persona::security, type::task.

> **Milestone:** M82 — Starting a Project on the Core · **Breakdown:** [`docs/milestones/M82-starting-a-project.md`](../blob/main/docs/milestones/M82-starting-a-project.md)
> **Depends on:** T82.5, T82.7

## Goal

Run the whole path once, for real, on a throwaway project, and measure it: the
fork form of M78 T78.1, T78.2 and T78.5 (D82.12). Every snag is either fixed in the core, written
into the Handbook, or filed.

**Personas:** 📊 Product · ⚙️ DevOps · 👨‍💻 DX · 🔒 Security · 🧪 QA

## Current state

The guide's steps 1 and 2 were timed once on a laptop ("40 seconds of machine
time", `docs/building-a-project.md`). The project gate's proof builds a fork in a worktree from the
checked-out commit and runs the gate there (`scripts/project/prove-gate.ts`, about half an hour,
run by hand). No fork has had a GitLab pipeline of its own, an image, an install, or a core update.

## Target state

In a scratch GitLab project (Q82.3) and a temporary directory, never a client's
repository:

1. Fork from the newest core candidate or `main` commit (D82.9); write `projects/project.json`
   (`name: "trial"`).
2. One module of the trial's own, from a short brief written into the report (a table, a `/me`
   route, an admin list with a capability and a navigation entry, a setting, one charge to the
   wallet, one npm dependency); each need placed on the customisation ladder (D-002), each missing
   seam an issue named for the core concept.
3. The starter CI file and the GitLab setting; the pipeline green.
4. The image; installed on a fresh host with the compose bundle (Q82.4); the first operator signs
   in; the trial's route answers; `/admin/system/info` answers the trial's version.
5. A core update: rebase onto a newer core ref (the candidate → 2.0.0, or 2.0.0 → a later `main`
   commit), following the procedure T82.11 will write; resolve what conflicts; pipeline green; new
   image; `upgrade --backup-file` on the same instance; the trial's rows intact.
6. When the owner has cut 2.0.0 and it is not already the base: the path from step 1 once more from
   the tag, timed.

The report, `docs/releases/fork-trial.md` (neutral), records: time from `git clone` to a green
pipeline, to a running instance, and from the update's start to deployed; human edits on each path;
core edits (zero, by `project:check`); conflicts and how they were resolved; runner time and disk;
each issue raised with its state; what the next project should do differently.

## Affected files (likely)

`docs/releases/fork-trial.md` (new); fixes in any M82 file the trial
shows wrong; issues for anything else. Nothing of the trial's own code enters this repository.

## Sub-tasks

- [ ] The brief, neutral, in the report.
- [ ] Steps 1–4, with a log of every command and its wall time.
- [ ] Step 5, the update.
- [ ] Step 6 on the tag (owner-dependent).
- [ ] The report; the notes on #1261, #1262, #1265 (D82.12).
- [ ] The scratch project archived, the host's instance removed.

## Acceptance Criteria

1. Given the trial's repository, then `project:check` against the base passes on every commit, and
   `git diff --stat <base>...HEAD` lists only the project's folders, `RELEASED.lock`, and the two
   dependency files changed by `project:deps`.
2. Given the trial's default-branch pipeline from the template, then every job is green, and the
   pipeline's link is in the report.
3. Given the image installed with the compose bundle on a fresh host, then `/health/ready` answers
   ok, the first operator signs in and changes the password, the trial's admin list answers 200 to
   a role with its capability and 403 to one without, and `/admin/system/info` answers the
   trial's version (T82.6 AC7).
4. Given a record written through the trial's route before the update, when the update is
   deployed with `upgrade --backup-file`, then the record is still there and the instance reports
   the new version.
5. Given the trial's need list, then each need names its rung of the ladder, and every need that
   reached "a new seam in the core" has a core issue opened before its code was written, named for
   the concept.
6. Given the report, then every number in it is measured (a log line or a pipeline link), none is
   estimated, and it names no client and no product (`neutrality:check` over the file).
7. Given the update, then the conflicts met are listed, each with the Handbook paragraph that now
   tells a project how to resolve it.
8. 🔒 Given the scratch host, then every secret of the trial's instance was generated on it
   (`docker compose run --rm secrets`), none is in the report or the pipeline log, and the instance
   is removed at the end.

## Definition of Done

- [ ] All ACs verified with links and logs in the report.
- [ ] The report read by the owner, who records whether the fork model is ready for the first
      project as it stands or needs a fix first (the decision T78.5 asked for).
- [ ] Every snag is fixed, in the Handbook, or an issue; none is left in the report alone.
- [ ] No AI trace in the report, the trial's commits, or the issues.

## Test notes

This task is a measurement, not a test suite; its guards are T82.2–T82.7's tests,
and the report's numbers come from logs.

## Risks / edge cases

The tag may not exist during M82: steps 1–5 run on a candidate or a
commit, and step 6 is the one part that waits for the owner. The runner may be busy with the
core's pipelines; trial pipelines are run when the core's queue is empty. A snag that needs a core
seam may not be fixable inside M82: it is filed, and the report says what the trial did instead.

---
