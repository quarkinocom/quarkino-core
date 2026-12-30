# Admin panel: foundation

What every screen relies on. Checked against the API document's `info.version` 1.0.0 (tag `v1.0.0-rc.1`) on 2026-12-01; "Step-up" and "Writing" again on `main` on 2026-12-23.

## Where the panel lives

- The API is one base URL. The panel is a browser client with **cookie sessions**.
- Send every request with credentials (`credentials: "include"`).
- **Same site.** `COOKIE_SAMESITE` is `lax` by default, so the panel and the API share a
  registrable domain, for example `panel.example.com` and `api.example.com` with
  `COOKIE_DOMAIN=example.com`. `none` allows another domain over HTTPS, and a strict browser may
  still block it. Prefer the same site.
- **The panel's origin is in `CORS_ORIGIN`** (comma-separated, exact origins). A write that carries a
  cookie from an origin outside it is 403 `auth.origin_not_allowed`. There is no CSRF token to send.
- Serve the API at the root of its host. The refresh cookie's path is `/auth`, so under a proxy
  prefix such as `/api/auth` the browser would not send it.
- A script on an allowed origin may read `Content-Disposition`, `ETag`, `Retry-After` and
  `Idempotent-Replayed`.

### Choosing the domain

| Setup                             | Example                                      | Instance settings                                                                           | Verdict                                                                                     |
| --------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Two hosts of one domain           | `panel.example.com`, `api.example.com`       | `COOKIE_DOMAIN=example.com`, `COOKIE_SAMESITE=lax`, `CORS_ORIGIN=https://panel.example.com` | **Use this**                                                                                |
| Panel under the storefront's host | `example.com/admin`, `api.example.com`       | The same, with `CORS_ORIGIN=https://example.com`                                            | Works. A script of the storefront then runs in the panel's origin: prefer its own host      |
| Panel on another domain           | `panel.other.com`, `api.example.com`         | `COOKIE_SAMESITE=none`, HTTPS                                                               | Avoid: browsers that block third-party cookies cannot sign in                               |
| Two projects under one domain     | `panel.a.example.com`, `panel.b.example.com` | `COOKIE_DOMAIN=a.example.com` for the first, `b.example.com` for the second                 | Works, and only so: with `example.com` for both, each sign-in overwrites the other's cookie |

`COOKIE_DOMAIN` is sent on every cookie, and any host under it receives the session. Set it to the
narrowest domain that holds the panel, the storefront and the API. The storefront and the panel share
one cookie name: a person signed in to the panel is signed in to the storefront of the same domain.

### Developing the panel

- **Against an instance on the same machine**: the API on `http://localhost:4000`, the panel on
  `http://localhost:5173`, `COOKIE_DOMAIN=localhost`, `CORS_ORIGIN=http://localhost:5173`. Two ports
  of `localhost` are one site. Use `localhost` for both, never `127.0.0.1` for one of them.
- **Against an instance on a server**: the panel on `localhost` and the API on `api.example.com` are two
  sites, so a `lax` cookie is not sent. Do not set `none` on the server for this. Put the panel's dev
  server in front of the API as a proxy, so that the browser sees one host:
  - proxy at the **root** paths (`/admin`, `/auth`, `/me`, `/config`, `/realtime`), or with a prefix and
    a path rewrite of the cookies: the refresh cookie's path is `/auth`;
  - rewrite the cookies' `Domain` to nothing, since the browser refuses `example.com` from `localhost`;
  - send the API's own address (`PUBLIC_APP_URL`) as `Origin`, or remove the header: a write from an origin that is not
    listed is 403. Add `http://localhost:5173` to `CORS_ORIGIN` only on a test instance.

  With Vite:

  ```js
  const api = "https://api.example.com";
  const proxied = {
    target: api,
    changeOrigin: true,
    ws: true,
    cookieDomainRewrite: "",
    configure: (proxy) => proxy.on("proxyReq", (req) => req.setHeader("origin", api)),
  };
  // The slash matters: a bare "/me" would also catch "/media".
  export default { server: { proxy: { "^/(admin|auth|me|config|realtime)(/|$)": proxied } } };
  ```

  The panel's own routes must then not be under one of these paths. `Secure` cookies work on
  `http://localhost` in Chrome and Firefox; Safari needs the dev server on HTTPS.

## Session

| Step                 | Operation                                                                       |
| -------------------- | ------------------------------------------------------------------------------- |
| Sign in              | `POST /admin/auth/login` `{ email, password }`                                  |
| Second factor        | `POST /auth/2fa` `{ challengeToken, code }`, or `webauthn`                      |
| Who am I             | `GET /admin/auth/me`: the account, panel language, second factor, `isDeveloper` |
| What may I do, where | `GET /admin/me`: capabilities, roles and the acting organisation                |
| Renew                | `POST /auth/refresh`, no body                                                   |
| Sign out             | `POST /admin/auth/logout`; everywhere, `POST /auth/logout-all`                  |

`POST /admin/auth/login` always sets cookies: the token transport does not apply to the back office.
A 200 is one of **three** answers; tell them apart by the field, never by the status:

| Answer                                               | Do                                                                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `admin`                                              | Signed in. When `admin.passwordChangeRequired`, go to the change-password form                          |
| `twoFactorRequired: true`, `challengeToken`          | No cookie yet. Ask for the code (authenticator or recovery), or use a passkey, then `POST /auth/2fa`    |
| `challengeRequired: true`, `powChallenge`, `captcha` | Too many failures. Solve it and send the sign-in again with `powPrefix`/`powSolution` or `captchaToken` |

- The 401 is one generic message for every cause. Show it as it is; do not guess which field was wrong.
- For a passkey: `POST /auth/2fa/webauthn/options` with the challenge token, then
  `POST /auth/2fa` with `webauthn`.
- While `passwordChangeRequired`, everything but `GET` and `PATCH /admin/auth/me` is refused with
  code `PASSWORD_CHANGE_REQUIRED`.
- `admin.twoFactor` is `{ enabled, policy }`. With `policy: "required"` and no factor enabled, take
  the operator to enrolment (`/me/security/2fa/*`, passkeys `/me/security/webauthn/*`).

### Refresh

The access token lives minutes (15 by default) in a cookie the panel cannot read. Plan around the answer:

| Answer                                               | Do                                                      |
| ---------------------------------------------------- | ------------------------------------------------------- |
| 401 `auth.access_expired`                            | Refresh **once**, then repeat the request               |
| 401 `auth.missing_or_invalid_access_token`           | The same; if the refresh fails, the sign-in page        |
| `POST /auth/refresh` is 401                          | Sign-in page, remembering where the operator was        |
| 401 with any other key (a wrong current password, …) | Not about the session. Show it; never answer by refresh |

**One refresh at a time**, across tabs too: refresh rotates the token, and a rotated token presented
again more than `auth_refresh_reuse_seconds` (30) later is 401 `auth.refresh_reused`, which ends this session
(not the operator's others). Within those seconds the repeat is answered with the same pair's refresh token, so
a refresh whose answer was lost (a 502, a dropped connection) is simply sent again, once, at once. Use one
shared promise per tab and a lock between tabs (`navigator.locks`). On `auth.refresh_reused` say why on the sign-in
page: the session was ended as a precaution. The same key answers the operator whose session somebody
else's replay ended (#205).

### Step-up

A write may answer 403 with code **`STEP_UP_REQUIRED`**: the operator is asked for recent proof.
Open a dialog, `POST /me/security/step-up` with `{ code }` (account with a second factor) or
`{ password }` (without), then repeat the request. A fresh sign-in counts. An account with a passkey
can prove it with the key instead: `POST /me/security/step-up/options` gives the challenge, and the
browser's answer goes to `POST /me/security/step-up` as `{ webauthn: { authToken, response } }`. An
account whose only second step is a passkey is refused a typed code with 400
`security.step_up_passkey_only`: offer the key ([journey](../journeys/01-access/password-and-step-up.md)).

- Where the operator's two-factor policy is `required`, this applies to **every** admin write.
- Some writes always ask: impersonation, absorbing an account, sending a broadcast, and changes to
  service clients and webhooks.

Handle it in one place, in the request layer.

### Impersonation

`POST /admin/users/{id}/impersonate` (or `/impersonate/readonly`) replaces the access cookie with a
short session that acts as that person and **cannot reach `/admin`**. The panel's own requests fail
from then on. Open the storefront, and offer `POST /auth/impersonate/stop`, which is not under
`/admin` for that reason and hands the operator their session back.

## Acting organisation

`X-Organization: <key>` says which organisation a request acts as. Without it, it is the root
organisation, with exceptions for somebody who is not in it
([authorization.md](../authorization.md#the-acting-organisation)). Switching **replaces** the
capabilities: after a switch, drop every cache and read `GET /admin/me` and `GET /admin/navigation`
again. Operators pick from `GET /me/organizations`. A 403 after a switch does not say why, by design.

## Permissions

Two vocabularies, and the panel meets both:

- **Capabilities**, coarse: `users:manage`. `GET /admin/me` lists the operator's; the sidebar and
  the widgets are filtered by them on the server.
- **Permissions**, fine: `users.list`, `orders.process`. The same answer carries them, expanded, as
  `permissions`. `GET /admin/permissions` is the catalogue with labels.

Every admin operation says how it decides, as `x-authorization`:

| `x-authorization` | Show it when                                                                        |
| ----------------- | ----------------------------------------------------------------------------------- |
| `permission`      | `permissions` covers its `x-permission`                                             |
| `capability`      | `capabilities` has its `x-capability`                                               |
| `target`          | The permission is that of the thing named. Offer what the group's own list returned |
| `session`         | Always: it is the operator's own, or is filtered to what they may see               |
| `public`          | Before signing in                                                                   |

A held permission covers a wanted one segment by segment: the same number of segments, each equal or
`*` in the held one (`content.*.edit` covers `content.article.edit`). Drop a `:scope` suffix first: it
narrows the rows, not the right. An `x-permission` with `*`, such as `content.*.view`, is covered by a
grant on any one type; the rows are narrowed.

Some operations are the whole instance's, and refuse an operator acting for one organisation whatever they hold there.
Every one that does so whatever is sent says it as `x-instance-only`:

| `x-instance-only` | Who may send it                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------ |
| `all_orgs`        | Whoever acts in the root organisation, or holds its permission for every one (`:all_orgs`) |
| `root`            | Only whoever acts in the root organisation                                                 |

**No mark means that being in an organisation does not by itself refuse it.** It does not mean every request is
taken: an operation that keeps one part for the instance (one list, one field, one kind of record) has no mark, and
its description says which part and with which 403. These are bulk actions and saved views of `users`, the
translation of a shared record, a setting's definition, `tax` on the desk's new customer, the wallets without a
`userId`, and an organisation's `key` and `status`. Show such an operation, and hide or explain the part. A restore
from the history has no mark either, and works only from the root organisation: offer it there.

A 403 still happens (a grant may end while the page is open): say so and read `GET /admin/me` again.
`GET /admin/permissions/explain` answers why an account is refused a permission; it is for
administrators, not something to call per button.

Hiding is a convenience. The server decides.

## Features and modules

`GET /config/` (public) gives branding, currencies, enabled `features`, public settings and
maintenance. An operation of a feature that is off, or of a module the instance does not run, is
**404**. Build each screen so that its absence is a missing screen, never an error page.

## Errors

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "key": "…",
    "message": "…",
    "details": { "fields": { "email": "…" } }
  }
}
```

| Field                       | Use                                                                     |
| --------------------------- | ----------------------------------------------------------------------- |
| `message`                   | Localised. Show it                                                      |
| `key`                       | Which refusal. Branch on it                                             |
| `code`                      | Kind of refusal. Branch on it when the key does not matter              |
| `details.fields`            | Message per form field; `details.fieldKeys` names the same without text |
| `details.retryAfterSeconds` | On a 429: when to try again (repeats `Retry-After`)                     |

| Status | Meaning for the panel                                                      |
| ------ | -------------------------------------------------------------------------- |
| 400    | The request's shape is wrong, usually a panel bug; field errors may be set |
| 401    | See Refresh                                                                |
| 403    | May not, or `STEP_UP_REQUIRED`, or `PASSWORD_CHANGE_REQUIRED`              |
| 404    | Gone, out of scope, or the feature is off                                  |
| 409    | Conflict with the current state. Reload the record, keep what was typed    |
| 422    | Understood and refused: show the fields                                    |
| 429    | Wait                                                                       |
| 5xx    | Offer a retry. Never repeat a write by itself                              |

Most operations do not declare a 429 in the document. Handle it everywhere: the envelope is the same.

## Lists

- By page: `?page=&pageSize=`, answered with `total`, `page`, `pageSize` and the rows. A few
  append-only feeds use `?cursor=&limit=`. **The key of the rows is each list's own** (`users`,
  `roles`, `settings`, …); read it from the document.
- `sort` takes one alias, `-` first for descending. The aliases are in the document.
- `…From` / `…To` are half-open. `dateCalendar=persian` sends them as Jalali days.
- `ids`, `notIds`, `createdBy`, `ownerId` where declared. Naming another person in the last two
  needs `supervision:read`.
- A value out of bounds is 400, never clamped.
- Free text: only the lists whose operation declares `q` have it. Most do not (D4).
- Saved views (`/admin/saved-views`), bulk actions (`/admin/bulk/{resource}`, with `dryRun`) and
  exports (`/admin/exports`) belong to the grid, not to one screen. A bulk answer is 200 even when
  some rows failed: read `results`.

Offer a filter or a sort only where the operation declares it.

### Figures over a list

`?counts=running,scheduled` answers `counts` beside the page: how many rows the list has under each name,
for the figures over a table and the numbers on its tabs. A count is the list's own total for a set of its
own filters, so the tab, opened with the filter, shows as many rows as its number said. The page's other
filters do not narrow it. An unknown name is 400; one that could not be counted in time is `null`: leave the
number out. Ask for the names only when the screen draws them, and not again for each page. A page
and its counts are one request to the rate limit.

| List                                | Names                                             | The filter it added |
| ----------------------------------- | ------------------------------------------------- | ------------------- |
| `GET /admin/campaigns`              | `running`, `scheduled`, `ended`, `off`            | `state`             |
| `GET /admin/commerce/price-lists`   | `running`, `scheduled`, `ended`, `off`            | `state`             |
| `GET /admin/orders`                 | `needsWork`, `drafts`                             | `needsWork`         |
| `GET /admin/claims`                 | `open`, `closed`                                  | `status`            |
| `GET /admin/coupons`                | `on`, `off`                                       | `isActive`          |
| `GET /admin/currencies`             | `active`, `inactive`                              | `isActive`          |
| `GET /admin/payments/transactions`  | `flagged`, `claimed`, `pending`                   | `attention`         |
| `GET /admin/wallet/top-up-products` | `on`, `off`                                       | `enabled`           |
| `GET /admin/entries`                | `drafts`, `published`, `toPublish`, `toUnpublish` | `schedule`          |
| `GET /admin/content-types`          | `active`, `inactive`                              | `isActive`          |
| `GET /admin/cases`                  | `waiting`                                         | `waiting`           |
| `GET /admin/forms`                  | `drafts`, `published`, `disabled`                 | `status`            |
| `GET /admin/broadcasts`             | `drafts`, `queued`, `sending`, `sent`, `failed`   | —                   |
| `GET /admin/users`                  | `customers`, `operators`, `disabled`              | —                   |
| `GET /admin/roles`                  | `system`, `custom`                                | `isSystem`          |
| `GET /admin/profile-fields`         | `active`, `inactive`                              | `isActive`          |
| `GET /admin/service-clients`        | `withLiveKeys`, `withoutLiveKeys`                 | `keys`              |
| `GET /admin/report-schedules`       | `on`, `off`                                       | `enabled`           |
| `GET /admin/webhooks`               | `on`, `off`, `failing`                            | `enabled`, `state`  |

`GET /admin/media?withSize=true` answers `totalBytes`, the size of the original files of everything the
filters match.

## Writing

- `PATCH` sends what changed, at least one field.
- **Order drafts** need `If-Match` with the draft's `version` on every write, and so does converting a
  reservation to one, which the document does not show (422 without it).
- **Two people with one form open.** A setting (and an organisation's answer to it), a role, an
  entry, a content type and an entry's spec sheet answer a `version`. Send it back with every change:
  when somebody saved since, the change is 409 `common.changed_since_read`; reload and show what they
  saved. A spec sheet never saved has `version: null`; send that. A change of a role's grants moves
  the role's version. Layout, collections and sale rules already worked this way under their own
  names. Without `version` the last save wins (#95).
- **Retried writes.** Sending a broadcast needs an `Idempotency-Key` (a UUID per attempt). These take one:
  recording a stock movement and a stock transfer; creating an order draft, adding a line or a free
  line, setting a line's price; converting and extending a hold; adding a line to a placed order, a
  refund and a status move; deciding and moving a claim; adjusting a wallet. Send it always, and
  repeat after a timeout with the same key. Any other admin write takes no key: never repeat it after
  a timeout, reload first. `docs/endpoints/openapi.json` names the header on each operation that
  takes it.

## Money, dates, language

- Money is an integer of minor units with a currency code. `GET /config/` gives each currency's
  `minorUnit`, symbol and symbol position. Compute nothing with floats.
- The ceiling of an amount is **2 147 483 647** minor units. Every stored or authored money
  property (`…Minor`, and the older `…Cents`) carries it as `maximum` in the document, in requests
  and in responses, so a form can refuse the amount before sending it. Above it the service answers
  422 `money.amount_too_large` on the field (the wallet's own key is `wallet.amount_too_large`); a
  few request fields whose schema itself carries the maximum are refused by validation first, as a
  400 with the field in `error.details.fields`. Sums the document does not bound are the cart's
  computed `money`, the translation cost estimates, and a wallet's `driftMinor` and the per-kind
  totals of its statement: they are not stored and may pass it. The rial (`IRR`) and the toman
  (`IRT`) both have **exponent 0**: an amount is a whole number of that unit, and one toman is ten
  rials. So the ceiling is about 2.1 billion rials, or 214.7 million tomans. `GET /config/` gives
  the exponent of every currency the instance uses, as `minorUnit`.
  When the columns are widened to 64 bits (`docs/STATUS.md`), amounts stay JSON **numbers**, not
  strings: the ceiling in the document rises and nothing else in the shape changes.
- Times are ISO 8601. Show them in the calendar of the operator's language. Reports and date filters
  use the instance's `reports_timezone`.
- Language: `?locale=`, then `Accept-Language`, then the operator's `panelLocale`
  (`PATCH /admin/auth/me`), then the instance default. `GET /admin/auth/me` gives `effectiveLocale`
  and `direction`. Send `Accept-Language` with the panel's language.
- The locale of the panel and the locale of the content being edited are different things.

## Files

1. `POST /admin/media/uploads` with `policyKey`, name, type and size: a signed grant.
2. POST the file to `grant.url` with `grant.fields` as a form, directly to storage.
3. `POST /admin/media/uploads/{id}/confirm`. Safe to repeat. An unconfirmed object is swept.

`POST /admin/media/` (library) and `POST /admin/media/editor` (rich text, returns a `url`) take
multipart; the document declares each such body, with its `file` part as `format: binary`, and the
scenario document tells the rest. `Accept-Language` and `X-Organization` are shared header
parameters of the document too. Ask
`POST /admin/upload-policies/{id}/simulate` whether a policy would take a file.
See [media-policies.md](../media-policies.md).

## Real time

`GET /realtime/sse` with the session cookie (`new EventSource(url, { withCredentials: true })`), or
`/realtime/ws`. The kinds are in [realtime-kinds.md](../realtime-kinds.md); the panel's inbox is
`kernel.inbox:<user id>`. Read the API first and on `rt.reset`; on `rt.reauth`, refresh and
reconnect: it is routine, minutes apart. One connection per tab with all its topics (five per person
by default). The whole contract is [realtime.md](../realtime.md). It is experimental.

## Long work

Exports, imports, report exports, bulk translation and link checks are jobs: create, poll, then
fetch. A failed job has an `errorKey`.

## Experimental operations

An operation carrying `x-stability: experimental` works and is tested, but its shape may change in a
minor release, with an upgrade note. In the panel they are broadcasts, webhooks, service clients,
deposits, assist, bulk translation with its review and memory, real time, and a few single ones. Keep
each behind one module of the panel. When each becomes stable: [experimental.md](experimental.md).
