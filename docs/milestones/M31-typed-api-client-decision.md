# M31 — the typed API client: which generator, and what the document owes it

> **Status:** decided 2026-09-22 (spike #13, one day). Input to the M31 breakdown; nothing here is
> production code. The spike's harness lived outside the repository and is described below so it
> can be re-run.

## The question

M31's admin panel gets its data layer from a client generated from `docs/endpoints/openapi.json`.
Which generator: `orval`, `kubb`, or `openapi-typescript` with a thin hand-written TanStack Query
layer? The research added a fourth that the issue did not name, `@hey-api/openapi-ts`, because it is
where the wider practice has moved (below).

## The answer

**`@hey-api/openapi-ts`, with its fetch client and its TanStack Query plugin, pinned to an exact
version.** It generates an SDK function per operation, plus `queryOptions` / `mutationOptions`
factories that the panel passes to `useQuery`, `useQueries`, `prefetchQuery` and friends. It does not
generate a hook per endpoint.

**orval is the runner-up**, and would be the answer if the panel team wants generated MSW mocks,
which orval has and hey-api does not.

**Before any generator can be used, the document has to be fixed.** As committed it is refused by
three of the four (#1131), and it gives a generated client neither stable names (#1132) nor named
types (#1133). Those three issues are M31's real prerequisites. The generator choice is the easy part.

## What was run

Each generator was run against the committed document, then against a corrected copy, and each
output was typechecked with `tsc --strict` (`skipLibCheck`, `lib: ES2022, DOM, DOM.Iterable`). The
spec has 759 operations, `openapi: 3.0.3`, cookie auth, and six component schemas.

|                    | openapi-typescript 7.13 (+ openapi-fetch 0.17, openapi-react-query 0.5.4) | @hey-api/openapi-ts 0.99                                  | orval 8.36                                                  | kubb 5.3                          |
| ------------------ | ------------------------------------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------- |
| committed document | ❌ `Expected SchemaObject, received string`                               | ❌ crash: `Cannot use 'in' operator to search for '$ref'` | ❌ refuses: 8 528 validation findings                       | not reached (config churn, below) |
| corrected document | ✅ 1.6 s                                                                  | ✅ 2.0 s                                                  | ✅ 2.1 s                                                    | ✅ 3.1 s                          |
| output             | one 3.3 MB `.d.ts`; runtime is the two libraries                          | 5 files, 3.3 MB                                           | 96 files (tags-split), 5.5 MB                               | 2 289 files, 5.1 MB               |
| `tsc --strict`     | ✅ — and it caught a wrong field name in the probe                        | ✅                                                        | ✅                                                          | ✅                                |
| TanStack Query v5  | via `openapi-react-query` (`$api.useQuery("get", path, …)`)               | `queryOptions` / `mutationOptions` factories              | a hook per operation, plus 311 `get…QueryOptions` factories | a hook per operation              |
| mocks              | —                                                                         | —                                                         | MSW + Faker, built in                                       | plugin                            |

"Corrected" means three edits, each now an issue (#1131). The header was relabelled `3.1.0`, which is
what the schemas are written in. Two query "parameters" that are really the `type` and
`additionalProperties` keywords of `GET /checkout/return/{providerKey}`'s free-form querystring were
removed. So was a `variant` path parameter that `GET /media/{assetId}` borrowed from its sibling
route.

## What the wider practice says

- **The runtime half of option three is frozen.** On 29 December 2025 the openapi-typescript
  maintainer put `openapi-fetch`, `openapi-react-query` and `openapi-metadata` into maintenance mode
  ("won't get future updates"), to concentrate on `openapi-typescript` itself
  ([discussion #2559](https://github.com/openapi-ts/openapi-typescript/discussions/2559)). The types
  remain best in class. A panel built on the two runtimes would be building on libraries with no
  future, and replacing them means hand-writing the typed fetch layer they provide. That is the
  "thin layer" the issue imagined, and on inspection it is not thin.
- **The ecosystem moved from generated hooks to generated options.** Once TanStack Query v5
  shipped `queryOptions()`, a generated `useGetX()` became a thin wrapper that cannot be called
  conditionally or inside `useQueries`, and that ties the API layer to React
  ([Typesafe API code generation for React in 2026](https://www.saschb2b.com/blog/typesafe-api-codegen-2026)).
  hey-api's plugin generates exactly those factories
  ([Hey API, TanStack Query plugin](https://heyapi.dev/docs/openapi/typescript/plugins/tanstack-query)).
  orval still defaults to hooks, but also exports the factories.
- **kubb is the flexible one and pays for it in weight.** Its own comparison presents it as the
  modular choice, and third-party write-ups note that file-system cost becomes noticeable around a
  thousand operations ([PkgPulse, 2026](https://www.pkgpulse.com/guides/orval-vs-openapi-typescript-vs-kubb-openapi-client-2026);
  [Kubb's comparison](https://kubb.dev/docs/5.x/guide/comparison)). Here it wrote 2 289 files for
  759 operations.

## Why hey-api over orval

- **The idiom.** `queryOptions` factories are what TanStack Query v5 recommends. They compose with
  every query API and keep the SDK usable outside React (a loader, a test, a script).
- **One small output.** Five files against 96 (orval) or 2 289 (kubb). That keeps generated diffs
  reviewable, and the panel repo will commit them.
- **Against it: it is pre-1.0 (0.99) and moves fast.** Pin the exact version, and regenerate in CI
  with a diff check, so an upgrade is a reviewed change and never a surprise.
- **Against it: its crash on the committed document was opaque.** orval named the offending paths;
  hey-api said `'$ref' in object`. The answer is not to pick the tool with the better error
  message. It is #1131's validator, which makes the document's validity our check rather than
  whichever generator happens to trip first.

Choose orval instead if the panel wants generated MSW mocks. That is orval's real advantage, and
it is not a small one for a panel built before every backend flow is seeded.

## Why not kubb

The most configurable, and on this spike the most friction. Its v5 CLI rejects v4's `input: { path }`
shape. It needs an adapter plus a separate HTTP-client plugin before it will generate. Its packages
installed at mixed majors (`plugin-oas` 4.39 beside `cli` 5.3). It sends telemetry unless
`KUBB_DISABLE_TELEMETRY=1`. Run non-interactively it once hung waiting on stdin instead of exiting.
None of these is disqualifying on its own. Together they are the upkeep the panel would take on for
flexibility nobody has asked for.

## What M31 inherits

| issue | what                                                                       | why it comes first                                                                             |
| ----- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| #1131 | the document is valid for the version it declares, and a gate validates it | three of four generators refuse it today                                                       |
| #1132 | an `operationId` on every operation, with a `_meta` rule                   | otherwise the panel's function names are its URLs: `getAdminCasesByIdDocumentsByDocIdDownload` |
| #1133 | the repeated shapes become components                                      | otherwise "a quote" is 28 structurally identical, unrelated types                              |

## Re-running the spike

In an empty directory: `npm i -D @hey-api/openapi-ts orval openapi-typescript kubb @kubb/adapter-oas
@kubb/plugin-ts @kubb/plugin-fetch @kubb/plugin-react-query @tanstack/react-query typescript`, copy
`docs/endpoints/openapi.json` in, then run:

- `npx openapi-typescript openapi.json -o out-oat/schema.d.ts`
- `npx openapi-ts -i openapi.json -o out-hey -p @hey-api/client-fetch @tanstack/react-query`
- `npx orval` with `{ input, output: { client: "react-query", mode: "tags-split", httpClient: "fetch" } }`
- `KUBB_DISABLE_TELEMETRY=1 npx kubb generate < /dev/null`, with `adapter: adapterOas()` and
  `plugins: [pluginTs(), pluginFetch(), pluginReactQuery()]`

Then typecheck each output with `tsc --strict`. Once #1131 is fixed, all four should succeed on the
committed document without edits. That is #1131's AC 4.
