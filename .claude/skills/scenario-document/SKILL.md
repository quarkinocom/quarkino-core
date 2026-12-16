---
name: scenario-document
description: How to write an endpoint's scenario document under docs/endpoints/scenarios/ — the YAML front-matter the inventory generator parses, the thirteen mandatory classes and how they derive a count, and what separates a document that explains an endpoint from one that lists its status codes. Use before writing endpoint tests for any M30 bundle, and whenever adding an endpoint. Pairs with `endpoint-testing` (the tests) and `performance-budget` (the numbers).
---

# The scenario document

One markdown file per endpoint, at
`docs/endpoints/scenarios/<area>/<METHOD>_<path_with_underscores>.md`. It is the **single writer**
for everything about an endpoint that cannot be derived from the OpenAPI spec, and
`npm run gen:inventory` reads it into `INVENTORY.md`.

Write it **before** the tests. The document is where the thinking happens; the test file is where it
is enforced. Writing the tests first produces a document that describes what you happened to test.

## The front-matter is a contract, and the generator is strict

```yaml
---
id: GET /reference/countries/{code}/provinces   # REQUIRED, must match the spec exactly
auth: public                                     # public · user · admin · machine
feature: "—"                                     # the feature flag, or an em dash
test: test/endpoint/reference/provinces.test.ts  # REQUIRED to tick ☑ tests
dependsOn:
  - GET /reference/countries                     # each must be a real endpoint id
settings:
  - warranty_months
i18n: per-locale                                 # or n/a, or pending
notes: "one line the matrix shows"
perf:
  notBenchable: "rate-limited — a load test measures the limiter"
---
```

A malformed block **throws with the file named** rather than being skipped, deliberately: a document
the generator silently ignored would show as an un-worked endpoint and send somebody to redo finished
work.

Three ways it will refuse you:

- **`test:` must exist under `test/endpoint/`.** The generator walks only that directory, which is how
  B-AC2 is enforced. Pointing at `test/integration/…` fails the run — if the coverage lives there,
  write the endpoint-level test as well; the integration test keeps the seed/flow invariants.
- **`dependsOn:` entries must be real endpoint ids**, so the graph cannot rot.
- **`id:` must match the spec**, including the `{param}` spelling.

🔴 **Never state the tier in the document.** It is derived, and `performance-budget`'s target is read
from it — a document asserting its own tier is a second source for the number the budget depends on.

## The scenario table, and how the count is derived

The first markdown table in the body is the endpoint's scenario list, and **only rows with both
behaviour cells filled are counted.** A scaffolded row with empty cells counts as nothing, on purpose:
scaffolding the whole surface would have reported the milestone as done on the day it started.

| #   | Given / When | Then | Class |
| --- | ------------ | ---- | ----- |

The owner's rule was "at least 5 scenarios per endpoint", but a raw count is not reviewable — five
weak tests satisfy it. So the count is **derived from the mandatory classes**; the floor lands at 5
naturally and a typical endpoint lands at 8–12. Show every applicable class, or say why it does not
apply.

| Class | Applies to | Assertion |
| --- | --- | --- |
| `happy` | every endpoint | 200/201 for **≥ 2 different** inputs, not one golden case |
| `validation` | any endpoint with a body or query | 400 `REQUEST_VALIDATION` **with `details.fields`** naming the field |
| `unauth` | every non-public endpoint | 401 with no credentials, and 401 with a garbage token |
| `forbidden` | every admin/user endpoint | 403 for an authenticated actor lacking the capability |
| `notfound` | any endpoint taking an id/slug/key | 404 in the standard envelope, never 500 |
| `round-trip` | **every write** | read the row back and assert the persisted values, nested fields included |
| `conflict` | every create / unique-keyed write | 409 on duplicate; double-submit idempotent or cleanly rejected |
| `ownership` | `/me/*` and owner-scoped resources | user A cannot touch user B's row — two real actors |
| `feature-gate` | anything behind a feature flag | flag off → the documented 404/403, and absent from the surface that lists it |
| `locale` | translatable content | `?locale=fa` returns fa, `Content-Language` set, unknown locale degrades — never 500 |
| `pii` | any response carrying a user | no `passwordHash`, `twoFactorSecret`, `recoveryCodes`, raw tokens |
| `list` | every collection endpoint | pagination bounds, one filter, one sort, and the **empty set** |
| `ratelimit` | every rate-limited endpoint | 429 in the standard envelope after the threshold |

**Write the non-applicable classes down too**, in a short "Not applicable" line with the reason. "This
endpoint is not rate-limited" is a decision worth being visible; its absence reads as an oversight.

## Before the table: run the endpoint past the five lenses

`lens-ui`, `lens-ux`, `lens-operator`, `lens-customer`, `lens-super-admin` are the five people on
the other end of this endpoint. Each asks a handful of questions and each produces **claims, not
findings** — every one of them carries its own falsification section, and most claims die there.

Do it **before** the table, because a lens's surviving claim usually becomes a row in a class you
would not otherwise have written: the operator lens produces the second actor in `ownership`, the
super-admin lens produces the second half of `feature-gate`, the customer lens produces `pii` over
the whole body rather than key by key.

Two rules, both learned the expensive way:

- **A lens may not change product behaviour to be satisfied.** Its output is a scenario row, an
  issue, or a line of prose saying it was considered and dismissed. Never a code edit that makes the
  objection go away.
- **Write down the ones you dismissed.** An unrecorded dismissal is re-derived by the next session,
  every time.

## What separates a good document from a list of status codes

The table is the cheap half. The prose above it is what the next person actually reads, and it should
answer: **what is this endpoint for, and what is the thing that can go wrong that a status code does
not describe?**

Three examples from the first bundle, all of which changed how the tests were written:

- **`GET /config/`** — its response schema is `{ type: "object", additionalProperties: true }`, so
  Fastify strips **nothing**; there is no serialisation net under it. That single fact is why the
  leak assertion is written over the whole serialised body rather than key by key.
- **`GET /health`** — a liveness probe that touches a dependency turns an outage into a **crash loop**,
  because an orchestrator restarts on liveness and merely de-rotates on readiness. The document says
  so; the test asserts the handler mentions no `prisma` or `redis`.
- **`GET /settings/`** — a non-public key is **absent, not `null`**, because `null` still says the key
  exists. That is a one-line decision that would never survive as a code comment alone.

If the prose only restates the table, the document is not earning its place.

## Record what the work found, including what it found in itself

A document is also where a **deliberate deviation** and a **known-wrong assumption** are written
down. T30.8's readiness document carries the measurement that proved #760 (`closed port → still
pending after 5s; a port that answers → rejected in 20ms`) because the number is the argument for the
fix, and a future reader deciding whether the bound is still needed should not have to re-measure it.

Where a bundle issue's own "Current state" turns out to be wrong — it is generated, and it has been
wrong — say so in the document rather than quietly working around it.
