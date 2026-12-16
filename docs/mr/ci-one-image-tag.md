# One image tag, and the commit recorded in the image instead

Branch `ci/one-image-tag`, based on `main` at `89e86413` (the wave-10 merge, !289).

## Summary

The container registry held **32 tags**: `latest`, `cache`, and **30 per-commit images of ~565 MB
each — about 15 GB**. None had ever been pulled. There are no releases, no version numbers and no
stage box yet (#535, `$STAGE_HOST` is unset), so every one of those images was built, pushed and
never deployed or rolled back to.

The 30 were deleted from the registry. This change is what stops them accumulating again: the build
job now pushes `latest` and `cache` only.

## What the per-commit tag was for, and what happened to each half

| what it gave                                        | what now                                                                                                                                                                                                                 |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **"Which commit is running", from the box**         | **Kept.** The commit is recorded in the image as `org.opencontainers.image.revision`, with `source` and `created` beside it. A label costs no layer and no rebuild, and `docker inspect` answers the question.           |
| **A target for `deploy_stage_tag` to roll back to** | 🔴 **Not kept.** This is the honest cost. The job stays — the job is right, the tags are what is missing. It is acceptable while nothing is deployed from this pipeline; it stops being acceptable the day something is. |

`deploy_stage` consequently deploys `$LATEST_TAG`, a moving name where it used to pin an immutable
one. Deliberate, temporary, and written into the file as such rather than left to be discovered.

## 🔴 A cleanup policy that has never once fired

Worth knowing before anyone concludes the registry was unmanaged. The project **has** a container
expiration policy, enabled, running every 7 days:

```
enabled: true · cadence: 7d · keep_n: 5 · older_than: 90d · name_regex: ".*" · name_regex_keep: null
```

It has deleted nothing and could not have: the project is about two months old, so no tag has ever
been 90 days old. It reads as configured and is inert. Fixing it belongs with the tag scheme, so it
is **D4 in #1149** rather than a second guess made here.

(`name_regex: ".*"` also matches `latest` and `cache`. Whether this GitLab version protects `latest`
implicitly should be confirmed rather than assumed — #1149 sets `name_regex_keep` explicitly either
way.)

## Testing & verification

- `glab ci lint .gitlab-ci.yml` → **valid**.
- `test/unit/gate-definition.test.ts` → 6 passed. It is the test that reads this file, and it fails
  when a gate command appears here and not in `scripts/gate/definition.ts`. This change adds no
  command.
- The file was parsed independently and the job graph read back: four jobs,
  `deploy_stage.DEPLOY_TAG = $LATEST_TAG`, and no `SHA_TAG` anywhere outside one comment recording
  what used to be there.
- **The registry was checked before deleting anything**: `latest`, `cache` and `89e86413` all
  resolve to the same digest `sha256:b89bd39d…`, so removing the commit-shaped tag could not take the
  live image with it. Confirmed after the deletion — `latest` still resolves to that digest, 565 MB.

The full suite is not re-run locally for a YAML-only change; this merge request's own pipeline is
the gate, and it runs the same eleven commands.

## Behaviour / compatibility

No application code is touched. The only behavioural change is what the pipeline publishes and what
the (currently disabled) deploy job would pull.

## Migrations & ops

None. **Ops note:** the 30 tags are already deleted, but a GitLab registry reclaims the underlying
blobs on its **garbage-collection** run, not at delete time. If the ~15 GB is wanted back promptly,
an instance admin has to run the registry garbage collector.

## Security 🔒

No security-relevant change. The added labels carry the commit SHA, the project URL and a build
timestamp — all already public to anyone who can read the repository, and the image is in a private
registry.

## Reviewer guide

`.gitlab-ci.yml` only, in three places: the `variables` block (`SHA_TAG` gone), `build_and_push_job`
(one tag, three labels) and the two deploy jobs (what they point at, and the note that one of them
now points at nothing).

## Refs

Follow-up: **#1149** — versioning, the install and update procedures, and the migration rule an
update depends on. It carries the research and the decisions this change deliberately did not make.
Related: **#535** (the stage box) deploys a tag, and #1149 decides which tags exist.

## Checklist

- [x] `glab ci lint` valid; the test that reads this file passes
- [x] The deleted tags were verified as safe to delete before deleting them
- [x] What was lost is named, not glossed — and filed as #1149
- [x] No AI trace
