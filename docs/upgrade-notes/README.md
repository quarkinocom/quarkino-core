# Upgrade notes

What an operator must know before moving an instance past a change, written in the merge request
that makes the change (M74 T74.3; D-005 §1 and §2). One file per note, in this folder. Every
release's notes carry the notes added since the previous release, so nobody collects them by hand.

## When a merge request needs one

`release:hygiene` (`scripts/release/hygiene.ts`, one of the static checks of every pull request)
fails when the range from the merge base to the head does one of these without adding a note of the matching kind:

| The merge request                                                                                  | Kind        |
| -------------------------------------------------------------------------------------------------- | ----------- |
| adds a migration (`prisma/migrations/<name>/migration.sql`)                                        | `migration` |
| changes `src/config/env.schema.ts`                                                                 | `env`       |
| changes a module's `id` or `dependsOn` (`src/modules/<id>/module.ts`), or adds or removes a module | `module`    |
| removes an extension point the catalogue marks `experimental` (`docs/extension-points.json`)       | `module`    |

A merge request that does two of them adds two notes, one of each kind. One that does none needs
none. A note may still be written for a change the check does not see; the rules below apply to it
the same way.

## The file

`docs/upgrade-notes/<name>.md`, the name in lower-case words joined by hyphens:

```markdown
---
kind: env
action: required
---

`EXAMPLE_KEY` is now required, and the app refuses to start without it. Set it in the instance's
environment before upgrading: 32 random bytes, base64 (`openssl rand -base64 32`).
```

- **`kind`**: `migration`, `env` or `module`. `module` also covers a change to the module API that a
  module author must follow, which D-005 §1 releases as a minor with a note; the check cannot see
  one, so its author writes it.
- **`action`**: `required` when the operator must do something. Say what, and whether it is before
  or after the upgrade. `none` when nothing is needed. Say what changed, so an operator reading the
  release knows it was considered.
- **The body** is Markdown, and never empty. The check reads no other front-matter key, and refuses
  one it does not know rather than ignoring a misspelt `action`.

## How a note reaches a release

The release job's notes plugin (`scripts/release/upgrade-notes.ts`, named in `.releaserc.json`)
reads, with git, the notes **added** between the previous release and this one. It appends them to
the release notes under **Upgrade notes**, `Action required` first. So:

- a note is released once, with the first release that contains it;
- the very first release carries none, and says why: nothing upgrades to it. The notes in this
  folder when the public line began (`1.0.0-rc.1`) were written on the private pre-release line
  that reached `2.0.0-rc.6`; they stay, as the record of those changes, and the second release
  lists only the notes added after the first;
- editing a released note does not release it again;
- a note is never moved, renamed or deleted to "mark it done": nothing needs marking. The one
  exception is the archive below, made once per major;
- a malformed note fails the release rather than vanishing from it. `release:hygiene` refuses it on
  its merge request first.

## The archive

`released/<version>/` holds the notes a major's first release carried, moved there once that
release is out: [`released/1.0.0/`](released/1.0.0/) is what the private line's 1.0.0 was made of, not the public
1.0.0. A file in a
sub-folder is not a note to the release job or to `release:hygiene`, and a move is not an addition,
so an archived note is never released again. This folder then holds only the notes of the releases
since.

## Checking before you push

```sh
npm run release:hygiene -- --base $(git merge-base HEAD origin/main)
npm run release:hygiene -- --base $(git merge-base HEAD origin/main) --labels breaking-change
```

The same run checks the other half of `release:hygiene`: the `breaking-change` label and a breaking
commit marker go together (docs/api-versioning.md). Without `--labels` that half is not checked, and
the run says so.
