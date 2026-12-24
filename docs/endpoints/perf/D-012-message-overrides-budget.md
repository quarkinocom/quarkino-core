# The cost of message overrides (D-012 E), measured

Measured on 2026-12-23 for #20 D14. The targets are those of
[D-012 E](../../decisions/D-012-locales-and-message-overrides.md): with no overrides and with 1,000,
no change to p95 beyond run-to-run noise on a tier-1 read (`GET /config/`) and an error path (a 404
whose message is resolved through the catalogue); a reload of 5,000 rows under 50 ms.

**Before** is the build of `43d7e163`, the commit this change starts from. **After** is the build of
this change. Both are built artefacts (`node dist/server.js`, `NODE_ENV=production`) on the perf
database (500 entries, 200 users), side by side on one machine, an i7-12700 with 20 threads, on
Node 26.

**The machine was shared.** Other sessions were running test suites, and the load average moved
between 9 and 35 during these runs. A p95 read alone moved by a factor of three from one minute to
the next. So every comparison here is paired: the builds run in the same rounds, in an order that
alternates, and the answer is the median of the per-round ratios, after ÷ before, with its range.
A quiet A/A run before the change (two copies of the before build, five rounds of 10 s) put the
harness's own noise at 1 ms of p95 at 13 ms.

## The lookup itself

`scripts/perf/resolve-message-bench.ts` puts each build in one process and times `resolveMessage`
over 587 real keys. It runs 30 rounds of 200,000 calls per build, in alternating batches.

| Locales looked up              | Before | After, none | After, 1,000 | After, 5,000 |
| ------------------------------ | -----: | ----------: | -----------: | -----------: |
| `fa`, `en`                     | 266 ns |       1.025 |        1.177 |        0.987 |
| `fa`, `en`, `zz-qq`            | 319 ns |       1.070 |        1.137 |        1.042 |
| `zz-qq` (no catalogue, a miss) | 283 ns |       1.204 |        1.302 |        1.167 |

- **No overrides, a language with a catalogue:** within noise. A lookup tests one `size` and goes to
  the table as before.
- **1,000 overrides:** about 50 ns more a call, the one `Map` lookup D-012 E expected. Most keys are
  not overridden, so they read the override map and then the table. At 5,000, nearly every key
  sampled is overridden, so the lookup stops at the override map; that is why it is not slower.
- **A language with no catalogue of its own:** about 40 ns more. This is the regional parent of
  D-012 B (`pt-br` → `pt` → `en`): one more table read before English. Each language's parents are
  remembered, so the tag is not sliced again. A request reaches this path only with a language the
  build cannot speak.

A request on these paths takes 13–40 ms, so 50 ns is a thousandth of a percent of one.

## The requests

`scripts/perf/messages-bench.ts`: autocannon, 10 connections, 10 s a round, `Accept-Language: fa`.
p95 in ms; the ratio is after ÷ before, per round.

| Overrides | Path              | Before p50 / p95 | After p50 / p95 | Ratio, median (range) | Load |
| --------: | ----------------- | ---------------: | --------------: | --------------------- | ---: |
|         0 | `GET /config/`    |      26.5 / 46.5 |     25.5 / 47.0 | 0.98 (0.83–1.61)      |   17 |
|         0 | 404, `content.*`  |        36 / 66.0 |     37.5 / 70.0 | 1.05 (0.55–1.43)      |   17 |
|     1,000 | `GET /config/`    |        13 / 30.0 |       13 / 28.5 | 0.94 (0.52–1.20)      |   11 |
|     1,000 | 404, `content.*`  |      16.5 / 37.0 |       18 / 38.0 | 1.09 (0.73–1.15)      |   11 |

Every median ratio is inside its own range, which crosses 1. So no change is detected beyond the
noise: the target. The 404 answers with the override (`content.not_found` in `fa` was one of the
1,000), so the error path does read the override map.

## A reload

`scripts/perf/message-override-reload-bench.ts` times `loadMessageOverrides` over 5,000 sound
overrides (21 reloads after a warm-up). Its parts are the stamp, the rows and each row's state.

| What the reload read                     | Median | Slowest |
| ---------------------------------------- | -----: | ------: |
| Every column, through the client (first) |  67 ms |   87 ms |
| Five columns, one raw query (as built)   |  30 ms |   38 ms |

The full rows took 61 ms to decode alone. The snapshot needs the locale, the key, the message, the
digest and the latest change, and the fingerprint is now taken from those same rows. Placeholder
sets and base digests are remembered by text. Under the 50 ms target, at a load of 35.

## The messages list

`GET /admin/i18n/messages` (record: [`GET_admin_i18n_messages.json`](GET_admin_i18n_messages.json))
is measured on its worst read: a Persian search over every catalogue key, with 1,000 overrides
stored. It first measured a p95 of 228 ms. It built a view of all 2,941 keys before paging, and it
decoded every override row on every request. It now filters on the raw texts, builds the page's
views alone, and holds the sorted keys, the lowercased search texts and the decoded rows. The keys
and texts are held while the catalogue is the same. The rows are held while their fingerprint is
the same, so another process's write shows on the next request. Measured: p95 56 ms at a load of
11, beside the control `GET /admin/i18n/coverage` at 37 ms (25 ms in its record, on a quiet
machine).
