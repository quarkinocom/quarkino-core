# Support policy

Which releases receive fixes, how long a deprecated feature keeps working, and how a security fix
reaches the instances that need it. The version rules behind it are
[D-005](decisions/D-005-versions-and-upgrades.md); moving an instance between releases is
[`upgrade.md`](upgrade.md).

> **The window started on 2026-10-10, with 1.0.0.** Nothing before it is supported: a
> `1.0.0-rc.N` promised nothing (SemVer keeps what comes before a release for development, where
> anything may change: [SemVer §4](https://semver.org/spec/v2.0.0.html#spec-item-4) and §9), and
> from 1.0.1 on such a candidate is not a version an instance can upgrade from
> (`release-policy.json`). The newest minor is `1.0`, and there is no older one yet. The next release
> is `2.0.0`; a `2.0.0-rc.N` is for trying and promises nothing either, though it upgrades to the next.

## What a version promises

A release is numbered `MAJOR.MINOR.PATCH`, and a minor or a patch keeps working with what the
previous release of its major offered, for:

- the HTTP API (`docs/endpoints/openapi.json`; [`api-versioning.md`](api-versioning.md) says what
  counts as breaking);
- the environment variables;
- the `quarkino` commands, their flags and their exit codes;
- the settings keys and the feature keys;
- the recipe schema;
- the data contract ([`data-contract.md`](data-contract.md)).

The promise covers what is marked **stable**. A part marked **experimental** (an operation carrying
`x-stability: experimental`, and the variables, commands and keys
[`releases/1.0-surface-review.md`](releases/1.0-surface-review.md) names) may change in a minor,
with an upgrade note.

Anything else may change in a minor. **The module API is experimental** until M77 decides
otherwise: a change that breaks a module ships in a minor, with an upgrade note saying what a module
author must change.

What this means for a project built on the core, as a fork, is
[the handbook's contracts page](handbook/contracts.md).

## Which releases receive fixes

| Release                                 | Receives                                                                    |
| --------------------------------------- | --------------------------------------------------------------------------- |
| The newest minor (`1.4` when it is)     | Everything: features, bug fixes, security fixes                             |
| The two minors before it (`1.3`, `1.2`) | Security fixes, released as patches on their `N.N.x` branches               |
| Older minors                            | Nothing. Upgrade to a supported one: within a major, straight to the newest |

The target is a minor a month and a patch when one is needed, so a minor is supported for about
three months after its successor ships. There is no long-term support line.

This is GitLab's window: bug fixes for the current stable release, security fixes for it and the
two monthly releases before it ([GitLab maintenance policy](https://docs.gitlab.com/policy/maintenance/)).

## Deprecation

A feature that SemVer protects (the list above) is removed only in a **major** release. Before
that, it is **deprecated for at least three minor releases or three months, whichever is longer**:
it keeps working, and says it is going.

- The release that deprecates it says so in its release notes, in an upgrade note that names what
  replaces it.
- Where the surface can say so itself, it does: an endpoint or a field says it is deprecated in
  its description in `openapi.json`.
- A deprecated HTTP field stays beside its replacement until the major that removes it
  ([`api-versioning.md`](api-versioning.md): additive first).

Why three: SemVer asks for at least one minor release carrying the deprecation before the major
that removes it
([SemVer FAQ](https://semver.org/spec/v2.0.0.html#how-should-i-handle-deprecating-functionality)).
Kubernetes keeps a deprecated beta API served for nine months or three minor releases, whichever
is longer ([Kubernetes deprecation policy](https://kubernetes.io/docs/reference/using-api/deprecation-policy/)).
Three minors is this project's support window, so every instance on a supported release has run a
release that announced the deprecation before the one that removes it.

## Security fixes

- **Report a vulnerability privately**, as a confidential issue in the project, never a public
  one. The fix is made there, and the issue stays confidential until the release.
- **A fix ships to every supported line at once**: a patch of the newest minor and of the two
  before it, on the same day.
- **The release says so.** The GitLab release of each of those patches has a security section:
  what was affected, from which version, and how serious it is. The release notes are the
  announcement. There is no separate channel, and an instance does not check for updates by itself
  (IDEA-74.2).
- **To hear of them**, watch the project's releases on GitLab (the notification level "Custom",
  with "New release"), and upgrade within the patch's major as [`upgrade.md`](upgrade.md) says.
