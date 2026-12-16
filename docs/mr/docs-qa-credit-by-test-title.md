# Credit a borrowed test by its TITLE, not by its path

Docs only. No test and no `src/` file changes.

## What this fixes

Three M30 bundles in the platform-back-office lane deliberately did **not** restate rules that are
already proved elsewhere — T30.110's scope predicate in `gate.test.ts`, T30.155's citation ordering
in `export-presets.test.ts`, T30.111's engine behaviour across five `import-*` suites. That split is
right: two encodings of one rule drift apart, and the drift is invisible because both stay green.

But it leaves an obligation, and the scenario documents were not meeting it. They credited the
borrowed proof by **file path**.

A path reference is correct when it is written and **cannot be falsified afterwards**. Somebody
weakens or deletes the test it points at, and the acceptance criterion silently loses its proof, with
nothing red anywhere and nothing to re-read. It is the shape #976 names: a claim that is true on the
day and unreviewable after it.

A **title** is greppable. An orphaned credit is one search away.

## What changed

Nine credits across seven scenario documents now name the test, not the file.

| Document                                                 | Now credits                                         |
| -------------------------------------------------------- | --------------------------------------------------- |
| `admin-exports/POST_admin_exports.md`                    | three `gate.test.ts` titles for the scope predicate |
| `admin-export-presets/POST_admin_export_presets.md`      | two `export-presets.test.ts` titles for D57.7       |
| `admin-export-presets/DELETE_admin_export_presets_id.md` | the resolved-columns title                          |
| `admin-imports/GET_admin_imports_key_template.md`        | the template round-trip title                       |
| `admin-imports/POST_admin_imports_jobs_id_preview.md`    | two `import-preview.test.ts` titles                 |
| `admin-imports/POST_admin_imports_jobs_id_apply.md`      | three `import-apply.test.ts` titles                 |
| `admin-imports/GET_admin_imports_jobs_id_records.md`     | the retention-class title                           |

`docs/mr/qa-t30.111-768.md` gets the same treatment in its acceptance-criteria table, and a short
section saying why.

## Verified

Every one of the fourteen titles quoted was grepped for across `src/` and `test/` and found exactly
once. That check is the whole point of the change, and running it immediately caught that
`gate.test.ts` lives under `src/` rather than `test/` — a sweep over the test tree alone reports
three of the fourteen as missing.

The check is one line, and it is what a reviewer should run against any credit added this way:

```bash
grep -rcF "the exact test title" src/ test/ --include=*.ts
```

## Note on the branches

The three bundles this corrects are all merged (!223, !228, !233), so this rides on its own branch
rather than amending them.
