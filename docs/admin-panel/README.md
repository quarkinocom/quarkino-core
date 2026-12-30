# Building the admin panel

For whoever builds the back-office front end over this API, a person or a coding session. The panel
is its own project: this repository has no panel code. These pages say what to build, in what
order, and where every detail of every endpoint is written. They replace the older
`admin-panel-frontend-spec.md`.

| Page                               | What is in it                                                                                   |
| ---------------------------------- | ----------------------------------------------------------------------------------------------- |
| [foundation.md](foundation.md)     | What every screen relies on: session, errors, permissions, lists, money, dates, uploads, stream |
| [screens.md](screens.md)           | Every screen in build order: what it is for, what to watch for, what the API does not offer yet |
| [endpoints.md](endpoints.md)       | Generated: every admin operation, under the screen that owns it, linked to its details          |
| [experimental.md](experimental.md) | When each experimental operation becomes stable                                                 |
| [`screens.json`](screens.json)     | The source of that page: screen, phase, navigation key, path prefixes, gaps                     |

## Catching up after a change

Never read everything again. Keep the ref you last built against (a release tag such as
`v1.0.0-rc.2`, or a commit of `main`), and ask what changed since:

```bash
npm run changes -- --since v1.0.0-rc.2              # up to the working tree
npm run changes -- --since v1.0.0-rc.2 --to v1.0.0-rc.3 --out changes.md
```

The report lists:

- **Operations** added, removed and changed in shape, under the screen that owns them (outside
  `/admin`, under their journey folder). A change made to many operations at once (a new header,
  a new error field) is told once, in "Across the whole API".
- **Changes of meaning**: the notes added to [`docs/api-versioning.md`](../api-versioning.md), which
  say what a call now does or refuses. No schema comparison shows these, so read every one.
- **Documents to read again**: the sections of [screens.md](screens.md) and the journey files that
  changed. Read those, not the rest.

When you are done, record the ref you have now read up to, and start from it the next time.

## How to look up an endpoint

Never guess a path, a field or a status. Look the operation up, in this order:

1. **Find it** in [endpoints.md](endpoints.md), under its screen. The row has the operation, its
   `operationId`, who may use it and a link to its scenario document.
2. **Read its shape** in the OpenAPI document: [`docs/endpoints/openapi.json`](../endpoints/openapi.json),
   or `/docs/json` of a running instance, with a browsable copy at `/docs`. The running instance's
   copy is the one that has a project's own modules and lacks the modules it does not run. One
   operation, without reading a file of this size:

   ```bash
   jq '.paths["/admin/users/"].get' docs/endpoints/openapi.json
   ```

3. **Read its behaviour** in the scenario document: every refusal, edge and round trip that is
   tested, in `docs/endpoints/scenarios/<area>/<METHOD>_<path>.md`. Every operation has one.
4. **Call it** with the Bruno collection, [`docs/endpoints/collection/`](../endpoints/collection/README.md).

| Question                                   | Where                                                                                    |
| ------------------------------------------ | ---------------------------------------------------------------------------------------- |
| What can `error.key` be?                   | [error-keys.md](../endpoints/error-keys.md), and `x-error-keys` in the instance document |
| Which keys arrive on a field?              | [error-keys.md](../endpoints/error-keys.md), the rows marked `field`                     |
| How often may I call it?                   | [RATE-LIMITS.md](../endpoints/RATE-LIMITS.md)                                            |
| What does it depend on, which setting?     | [INVENTORY.md](../endpoints/INVENTORY.md)                                                |
| Why is the operator refused?               | [authorization.md](../authorization.md), and `GET /admin/permissions/explain`            |
| What may a list be sorted and filtered by? | [list-contract.md](../list-contract.md)                                                  |
| What do the conventions promise?           | [api-contract-standards.md](../api-contract-standards.md)                                |
| May this operation change under me?        | `x-stability`, and [support-policy.md](../support-policy.md)                             |
| What changed, and when?                    | [api-versioning.md](../api-versioning.md), [upgrade-notes](../upgrade-notes/)            |

## The client

Generate it. Do not write types by hand.

```bash
npm run project:client -- --core --out <dir>
```

after `npm ci` (the generator, `@hey-api/openapi-ts`, is pinned in `package.json`), writes the client of the committed document, `--core` naming the core's own, into a new or empty folder, never one the repository tracks. It is a TypeScript client over `fetch`, one function per `operationId`
([the guide, step 14](../building-a-project.md#14-the-api-document-and-a-typed-client)).
`openapi-typescript` and `@hey-api/openapi-ts` read the document as well. The resources that several operations
answer with are named schemas, so the client exports a type for each: `User`, `Order`, `Entry`, `ProductUnit`, `Role`,
`Organisation`, `Asset` (media), `Coupon`, `ShippingMethod` and some 160 more. A shape only one or two operations carry
is anonymous: give it a name in the panel and derive it from the generated type.

## Reference panels

To be provided by the owner, for look and flow only. Neither is a source for paths or fields; the
API differs from both.

- [ ] The previous generation's panel.
- [ ] A static Next.js panel with components to start from.

## Build order

1. **Access**: sign in, second factor, refresh, password reset, my account.
2. **Shell and shared kits**: sidebar, user menu, organisation switcher, inbox, global search; then
   the list grid, record and form kits every later screen is made of.
3. **Dashboard**: layout first, then the widgets.
4. **Settings and everything configurable**.
5. **Content modelling**: content types and fields, taxonomies, spec forms, layout templates.
6. **People**: users, customer groups.
7. **Content**: entries, media, menus, collections, translation.
8. **Commerce**.
9. **Engagement**.
10. **Data and oversight**: reports, exports, imports, audit.

Inside a phase, build the screen the project needs first. A screen whose module or feature the
instance does not run is not built for it: the routes answer 404 and the sidebar omits it.

## A screen is done when

- it renders from the generated client, with no hand-written path;
- it has its loading, empty, error, refused (403) and gone (404) states;
- it shows only what the operator may do, and still handles a 403;
- its filters, sort and page live in the URL;
- every message the operator reads comes from `error.message` or the panel's catalogue;
- it works in `fa` (right to left) and `en`;
- a failed write keeps what was typed and marks the fields named in `error.details.fields`;
- a destructive action asks first, naming the record.

## Keeping these pages true

`endpoints.md` is generated:

```bash
npm run gen:admin-panel
```

It fails when an `/admin` operation belongs to no screen. A new endpoint needs its path prefix in
`screens.json` and the page generated again. The gate runs `npm run gen:admin-panel:check` in its static group, so a new operation without the page generated again fails.
