# API contract standards

Cross-cutting rules every endpoint follows, with the guard that enforces each one. A rule here is
executable: if it cannot be stated as a sentence a test can check, it belongs in a review comment,
not in this file.

## 1. What a write answers when it names something the system does not know

> **The status is decided by WHERE the reference came from, not by what kind of thing it names.**
>
> - **Addressed** — the value is a **path parameter**. The caller asked about a thing, and it is not
>   there: **`404 NOT_FOUND`**.
> - **Named** — the value is a **field in the request body**. The caller described something, and
>   one of the words is wrong: **`422 VALIDATION_FAILED`, with `details.fields.<field>` naming the
>   field they typed.**
> - **Stored** — the value came from the server itself: a stored column, a configured default, a
>   registry key written in a settings row. The caller supplied nothing and can fix nothing, so it
>   is neither of the above. It is an instance fault, and reporting it as a client error tells the
>   wrong person. **Never a 4xx, and never `details.fields`:**
>   - **`503 SERVICE_UNAVAILABLE`** (`ServiceUnavailableError`) where the caller can route around
>     it — a payment provider this build does not have: "this way to pay is not available" is true,
>     and a customer can choose another.
>   - **`500 INTERNAL_SERVER_ERROR`** (`MisconfigurationError`) where nobody at the request can — a
>     workflow effect stored on a transition row and registered by no module. It is logged like any
>     500, because it is the thing somebody should be paged about.

**The stored side, and why it took a decision of its own (#1098).** The first two sides were one
vocabulary task; this one moved statuses on a customer-facing checkout path. It answered `400` on
the payment path and `404` on the mandate and workflow paths — a customer resuming a payment was
told their request was wrong, and an operator reading the log saw a 4xx, which nobody pages about.
A 503 is not an apology for the instance: it is the one answer a customer at a payment step can do
something with. A route that can answer it declares it — `thrown-status-declarations` derives
which.

**Why the split is the rule rather than the thing.** Both of the first two cases are "unknown", and
only one of them is addressable. A panel draws inline errors from `details.fields` — that is the
entire reason the key exists — so a refusal that carries none leaves an operator with a page-level
"not found" for a field they can see on screen. #859 is the canonical instance:
`POST /admin/campaigns` answered `404` for an unknown `currencyCode` while every other bad field on
the same endpoint answered `422` with the field named.

**Why it is one rule and not seven fixes.** #932 measured one question answered four ways on one
surface — 422 with the field, 404 without one, 400, and a silent 201 — with **two of the answers on
the same endpoint**. An inconsistency inside one handler is not a set of independent oversights; it
is the absence of a rule anybody could have followed, and filing the sites separately means the next
one is written a different way again.

### The trap this rule exists to close

A validator resolves a reference by calling the same lookup helper a READ uses, and inherits that
helper's status. `getCurrency(code)` throws `NotFoundError`, which is right for its own callers — it
is a lookup — and wrong inside `validate()`, which is building a field error one line above.

> **A helper that throws `NotFoundError` is a lookup, and a validator may not call one.** A
> validator resolving a reference uses the `find*` form that returns `null` and raises its own
> `ValidationError` naming the field.

Enforced by `test/endpoint/_meta/named-reference-answers.test.ts`, which walks every field-error
validator's call graph and fails when it can reach a `NotFoundError`.

### And the vocabulary stays single

> **One message key, one error class.** A key that says "I do not know that thing" —
> `*.not_found`, `*.unknown`, `*.no_such_*` — is thrown with exactly one of `NotFoundError`,
> `ValidationError` or `BadRequestError` across the whole tree.

A key thrown two ways is the same question answered two ways, which is #932 restated in the only
vocabulary a machine can check. When a key genuinely spans both sides of the split — the same thing
addressed by one endpoint and named by another — the registry takes a row saying which site is on
which side, rather than the rule being dropped. The side decides the class, for all three sides: a site declared
`stored` that throws anything but `ServiceUnavailableError` or `MisconfigurationError` fails the
same guard (#1098).

## 2. A route declares the statuses its handler chain can throw

> **A status a service can throw is declared by every route that can reach it.**

`422` comes from the domain `ValidationError` and `409` from `ConflictError` — statuses produced
three or four files below the route, by a service the route file does not import. Four issues
(#914, #969, #973, #994) were the same omission found by hand on four surfaces, which is the
definition of something that should be derived.

Enforced by `test/endpoint/_meta/thrown-status-declarations.test.ts`. The derivation
over-approximates on purpose; its blind spots are documented in `error-reach.ts`, and the inverse
guard is deliberately not written — #1095 records why.

## 3. A PATCH names at least one field

> **Every PATCH body refuses `{}` — `minProperties: 1`, or a field it requires.**

`{}` asks for nothing. Accepted, it was answered as though something happened: the handler ran a
write with no column in it, Prisma still moved `updatedAt`, and on the glossary it advanced the
translation memory's revision (#985). #1058 measured the published contract — forty-three PATCH bodies
accepted `{}` and twelve refused it — and chose refusal over "a no-op that writes nothing", because only
the refusal can be enforced on the document: the no-op has to be remembered in every handler, and was
forgotten in at least two. RFC 7396 would read `{}` as an empty merge patch; these bodies are validated
field lists, not merge-patch documents.

Enforced by `spec-empty-patch` in `test/endpoint/_conformance/conformance.test.ts`, over the built app's
document, with a floor on the PATCH population and no allowlist.

## 4. Every operation has a hand-chosen `operationId`

> **Every route's `schema` names its operation: camelCase, verb first, unique across the document.**

A generator names each client function after the operation's `operationId`, or after its URL when there
is none. There was none on any of the 763 operations, so orval named `GET /` `useGet`, and
`GET /admin/cases/{id}/documents/{docId}/download` `useGetAdminCasesIdDocumentsDocIdDownload` (#1132).
Those names move when a path segment is renamed. The panel's data layer is generated from this document
(#13), so a URL tidy-up would have become a rename across the panel.

The convention:

- **The CRUD verbs, each on its one method.** `list` and `get` are `GET`, `create` is `POST`, `update` is
  `PATCH`, `replace` is `PUT`, `delete` is `DELETE`. `listCases`, `getCase`, `createCoupon`.
- **A domain verb where the operation is one.** `publishEntry`, `refundOrder`, `reorderMenuItems`,
  `downloadMyCaseDocument`. A `PUT` that writes one value is `set…`, and an action that starts a two-step
  flow is `begin…` / `finish…`.
- **The surface in the noun, where two surfaces share one.** `/me` operations say `My`
  (`listMyOrders`); a storefront read of a resource the back office also reads says `Public`
  (`getPublicMenu` beside `getMenu`).
- **Sign-in is `signIn…` / `signOut…`**, never `login` / `logout`.

The name lives in the route's `schema`, beside its `summary`, not in a table keyed by URL. A path renamed
tomorrow keeps its name, which is what the name is for. Each of the 763 was proposed from method, path and
summary, then reviewed by hand; 390 proposals changed in review. The table, proposal beside choice, is
`docs/milestones/1132-operation-ids.tsv`.

**From then on a name is contract.** Renaming one renames the function every generated call site
imports. oasdiff reports `api-operation-id-removed` at `info` by default, because the HTTP exchange is
unchanged, and documents raising its level for a team whose clients are generated
(https://www.oasdiff.com/checks/api-operation-id-removed). That is this repository, so
`spec:diff` classifies a changed or removed `operationId` as breaking. Adding one where there was none is
informational.

Enforced by `test/endpoint/_meta/operation-ids.test.ts` over the built app's document: a missing name,
a duplicate, a name that is not camelCase, and a CRUD verb on the wrong method each fail it.

## 5. A refusal names itself with a key

Every error is `{ error: { code, key, message, details? } }`. A throw that a client could act on
differently from its neighbours passes a `messageKey`, and that key is `error.key`:

```ts
throw new ConflictError({ messageKey: "wallet.insufficient_funds" });
```

The key is a literal at the throw, or something the type checker can read back to literals: a
union type, a constant, a row of a constant table, the argument of a helper. `npm run gen:error-keys`
reads every throw site that way and writes [`endpoints/error-keys.md`](endpoints/error-keys.md);
`gen:error-keys:check` is a gate step and fails on a key it cannot read, naming the file and the
expression. A key that has to travel as data (a rule returning its `reasonKey`) is named in
`scripts/error-keys/declared.ts` with the place its keys are written. A module outside the core that
hands the core such a key (a value filter's refusal, a guard's reason, the key given to
`tooManyRequests`) lists it in `error-keys.declared.ts` beside its `module.ts`, by the seam it
travels through (`src/modules/error-key-seams.ts`), and it joins the module's own list (#1419).

The page lists the keys a response puts on a field too (`error.details.fieldKeys`, #349), marked
`field`. A field map the scan cannot read is named in `DECLARED_FIELD_SITES`, in the same file; a
module outside the core has none, and lists what could be read. `x-error-keys` holds `error.key` only.

A key has a message in every locale, belongs to its unit's namespace, and is never a sentence. The
`error.` namespace is reserved for the keys of throws that named none. From 1.0.0 a key is
contract: `docs/api-versioning.md`, "An error key is contract".

Enforced by `scripts/gen-error-keys.ts` over `src/`, by `test/unit/error-keys.test.ts` over the
shapes it must read, and from the other direction by `expectError` in `test/helpers/contract.ts`:
every refusal an endpoint test receives must carry a key the list has.

## 6. A list pages by page, or by cursor, and never by both

Two conventions, and a rule for choosing.

|          | By page                                              | By cursor                             |
| -------- | ---------------------------------------------------- | ------------------------------------- |
| Request  | `?page=&pageSize=`                                   | `?cursor=&limit=`                     |
| Response | `{ items, total, page, pageSize }`                   | `{ items, nextCursor, limit }`        |
| Helper   | `src/utils/pagination.ts`, `src/utils/list-query.ts` | `src/utils/cursor.ts`                 |
| For      | a table somebody sorts, filters and jumps around in  | an append-only feed read newest first |

**Choose the cursor when rows are added at the reading end while the list is being read**: a
ledger, an inbox, an activity feed. A new row at the top moves every row down by one, so page 2
repeats the last row of page 1; a cursor is a position in the data ("after this row") and does not
move. **Choose the page everywhere else.** A cursor has no total and cannot jump to the seventh
page, which is what an operator's table is for. Every list that existed at 1.0.0 pages by page and
none of them changes.

A cursor is opaque and signed: it names the last row by its sort key and its id (the id breaks a
tie between rows written in the same instant), and it is cut for one list. An edited cursor, and a
cursor from another list, are both answered 400 with `pagination.invalid_cursor`; the remedy in
every case is to start again from the first page. `nextCursor` is `null` on the last page.

```ts
const resolved = resolveCursor("wallet.entries", request.query);
const rows = await prisma.walletLedgerEntry.findMany({
  where: { walletId, ...cursorWhere(resolved.after, { key: "createdAt" }) },
  orderBy: cursorOrderBy({ key: "createdAt" }),
  take: resolved.take,
});
return cursorPage("wallet.entries", rows, resolved, (row) => ({ key: row.createdAt, id: row.id }));
```

Enforced by `test/endpoint/_meta/cursor-convention.test.ts` over the committed OpenAPI document: a
route that declares `cursor` beside `page` or `pageSize`, takes a cursor and answers a `total`, or
answers `nextCursor` and takes no `cursor`, fails it by name. The order itself is held by
`test/integration/cursor-pagination.test.ts` against a real table.

## See also

- `docs/list-contract.md` — the querystring vocabulary every admin list speaks.
- `docs/concurrency-contract.md` — what a write does when two of them arrive at once.
- `docs/api-versioning.md` — what counts as a breaking change, and every row this repository has
  shipped.

## 7. A client that is not redeployed with the server says which version it is

M80 T80.12. A web page ships with the server that serves it. An installed app does not: a build
released a year ago is still calling the API today, and when the API moves in a way that build
cannot follow, the server needs a way to say "update first" that the build was written to
understand.

**The rule.** A client that is installed sends two headers on every request:

| Header             | Value                                                                                |
| ------------------ | ------------------------------------------------------------------------------------ |
| `X-Client-Id`      | which client it is: 1 to 32 of `a-z`, `0-9`, `-`, `_` (`android`, `ios`), any case.  |
| `X-Client-Version` | its version, as SemVer (`1.4.0`, `1.4.0-beta.2`). Build metadata (`+12`) is ignored. |

When the instance has set a minimum for that id and the version is below it, the answer is

```json
{
  "error": {
    "code": "CLIENT_UPGRADE_REQUIRED",
    "key": "client.upgrade_required",
    "message": "This version of the app is no longer supported. Please update to 1.4.0 or newer.",
    "details": { "minimumVersion": "1.4.0", "storeUrl": "https://…" }
  }
}
```

with status **426**. It is the answer on every route, whatever the route would have said, with
three exceptions: `GET /config/`, `GET /health` and `GET /health/ready`. A client that is told to
update must still be able to read the configuration that says to what, and a probe has no version
to be too old. `GET /config/` reports the instance's line for the caller's id under `client`
(`minimumVersion`, `recommendedVersion`, `storeUrl`), so a client can also suggest an update before
it is required.

**The gate refuses on a fact, never on a doubt.** A request with neither header, with one of the
two, with an id the instance has no line for, with a line that sets no minimum, or with a version
that is not SemVer, is served. A browser sends neither header and is never refused. This is not
access control and must not be used as one: the headers are the client's own word.

**Where the minimum is set.** One setting, `client_versions`, in the `clients` group: a line per
client,

```
<client id> <minimum version> <recommended version> <store URL>
```

with `-` where there is none. A line that cannot be read is refused when the setting is written
(`422 clients.invalid_versions`, naming the line), so a typo cannot be stored and silently enforce
nothing, or lock every user out. The process that writes the setting enforces it at once; another
process of the same instance follows within thirty seconds. `maintenance_message`, beside it, is a
notice `GET /config/` hands every client under `maintenance`; the server refuses nothing because
of it.

**In the OpenAPI document** the gate is declared once, as `x-client-version-gate` (the headers, the
status, the key, the exempt routes), rather than as a 426 on each of several hundred operations.

Held by `test/integration/client-version-gate.test.ts`, `src/services/clients/client-versions.test.ts`
and `GET /config/`'s scenarios S6 to S9.

## 8. A write that must not happen twice takes an `Idempotency-Key`

M80 T80.8. A phone on a bad connection sends a request, never sees the answer, and sends it again.
For a read that is harmless. For a write that moves money or creates a record it is the write
happening twice, and the client cannot tell whether its first attempt arrived.

**The rule.** A route whose repeat would do harm opts in:

```ts
config: { idempotency: { required: false } },
```

and a client then names each attempt with a header of its own choosing:

| Header            | Value                                                               |
| ----------------- | ------------------------------------------------------------------- |
| `Idempotency-Key` | 16 to 128 characters. A UUID, made once per attempt, is the choice. |

The first request with a key runs the handler, and its status and body are stored. A repeat with
the same key is answered with that status and body and the header `Idempotent-Replayed: true`, and
the handler does not run. The header follows the IETF HTTPAPI draft
([draft-ietf-httpapi-idempotency-key-header](https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-idempotency-key-header)).

| The request                                                    | The answer                                                    |
| -------------------------------------------------------------- | ------------------------------------------------------------- |
| a key, first time                                              | the handler's own answer, stored                              |
| the same key, the same request                                 | the stored answer, `Idempotent-Replayed: true`                |
| the same key, another method, route, parameter, body or tenant | 422 `idempotency.key_reused`; the handler does not run        |
| the same key while the first attempt is still running          | the first attempt's answer if it comes within two seconds;    |
|                                                                | otherwise 409 `idempotency.in_progress`, and the client waits |
| no key, on a route with `required: true`                       | 400 `idempotency.key_required`                                |
| no key, on a route with `required: false`                      | an ordinary request, as before the route opted in             |
| a key shorter than 16 or longer than 128 characters            | 400 `idempotency.key_invalid`                                 |

**What "the same request" means.** The method, the route, its path parameters, the body and the
organisation the request acts in. The order of a body's fields is not part of it; a query string is
not either, because a route that opts in is a write and its input is its body.

**A refusal is an answer.** Every status below 500 is stored, a 409 or a 422 from the handler
included. A transfer refused for insufficient funds is refused again when it is repeated with the
same key, even after the funds arrive: the key names that attempt. A new attempt is a new key.

**A 5xx is not stored.** The key is given back, and the same key may be sent again.

**A key belongs to one person.** The store is keyed by the authenticated user and the key. The same
key from two accounts is two requests, and one never reads the other's answer. For that reason only
an authenticated route can opt in: one with no `fastify.authenticate` in its `onRequest` is refused
when it is registered, and the app does not start.

**How long it is remembered.** `security_idempotency_retention_days`, seven by default, at least
one. After that the retention sweep removes the record and the key is a new key. A client that
repeats a request a week later is making a new request.

**A stored answer is a copy of a response**, so it can hold what the response held. A route whose
answer carries a secret says `sensitive: true` and its answer is stored encrypted (the secret box).
A replayed answer is always sent `Cache-Control: private, no-store`.

**When the process dies mid-request**, the record has no answer and never will. A repeat within a
minute is told `idempotency.in_progress`; after a minute the key is taken over and the handler
runs. The handler's own guarantees decide what that second run does, so a route that moves money
keeps its domain key as well (the ledger's idempotency key, the deposit's unique receipt). This
header is the transport's guarantee, on top of the domain's and never in place of it.

**Routes that opt in today:** `POST /me/wallets/{id}/transfers` and
`POST /me/wallets/{id}/deposits` (stored encrypted), both with `required: false`. The OpenAPI
document carries the header on exactly the operations that honour it.
`test/integration/idempotency-key.test.ts` holds the rule.

## 9. A session has one transport: cookies for a browser, tokens for a client that keeps its own

M80 T80.11. A browser is handed its session as two HttpOnly cookies and never sees a token; that
is the safest place a page can keep one. An installed app has a keystore and no use for a cookie
jar. It needs the tokens themselves, and the server needs to know which of the two it is talking
to before it puts a credential in a response body.

**The rule.** A client that is not a browser sends `X-Session-Transport: token` where a session is
issued: `POST /auth/otp/verify`, `/auth/password`, `/auth/google`, `/auth/2fa`, `/auth/refresh`.
The answer then carries, beside what it carried before,

```json
{
  "accessToken": "…",
  "refreshToken": "…",
  "expiresInSeconds": 900,
  "refreshExpiresInSeconds": 2592000,
  "stepUpToken": "…",
  "stepUpExpiresInSeconds": 600
}
```

and sets **no cookie**, with `Cache-Control: private, no-store`. Without the header, or with any
other value, the answer sets the cookies and carries none of those fields. A token is never in a
body a browser can read, and a cookie is never set for a client that asked for tokens.

From then on the client sends `Authorization: Bearer <accessToken>` on every request. Every
operation the OpenAPI document secures with `cookieAuth` is secured with `bearerAuth` as well: the
guards read one access token from either place.

| The request                                                        | The answer                                                                                                                |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| a bearer header **and** an `access_token` cookie                   | 400 `auth.two_transports`, on any route                                                                                   |
| an access token that has expired, on either transport              | 401 `auth.access_expired`: refresh, then repeat                                                                           |
| no access token, or one that is malformed or not this instance's   | 401 `auth.missing_or_invalid_access_token`                                                                                |
| `POST /auth/refresh` with `{ "refreshToken" }` in the body         | a new pair in the body; the old refresh token is dead                                                                     |
| a rotated refresh token presented again                            | within `auth_refresh_reuse_seconds` (30): the same successor; later: 401 `auth.refresh_reused`, and that session is ended |
| a refresh token on the transport its session was not opened on     | 401 `auth.refresh_invalid`; nothing is spent                                                                              |
| `POST /auth/logout` with `{ "refreshToken" }`, known or not        | 200                                                                                                                       |
| a write with a bearer header and a foreign `Origin`, and no cookie | served: there is no ambient credential to borrow                                                                          |

**One session, one transport.** A session is opened on a transport and stays on it: its refresh
token is honoured only the way it was issued. A cookie session cannot be turned into tokens in a
body, which is what a script on a compromised page would ask for, and a token session cannot be
turned into cookies.

**The lifetimes are the instance's own**, the same for both transports. The access token's is
`ACCESS_TOKEN_TTL`. A session's is two settings in the `auth` group (M81 T81.21):
`auth_session_idle_days`, how long an unused session lasts (unsaved, `REFRESH_TOKEN_TTL`), and
`auth_session_max_days`, the longest it lasts whatever the activity (`0` or unsaved, no such end).
A refresh answers a token that expires at the earlier of the two, and `refreshExpiresInSeconds`
is that token's real remaining life: a client reads it from each answer and plans around nothing
else. `GET /auth/config` says neither number. A maximum holds the sessions that already exist,
from each one's own start: saving one shorter than sessions already open ends those at their next
refresh, and the save does not count them first (the query that does is in
`docs/upgrade-notes/session-lifetime-settings.md`). A session past its end is 401
`auth.refresh_expired`, as an unused one is: sign in again. Rotation, reuse detection and revocation are one implementation: a session
revoked from `/me/security/sessions`, or by an operator, has its bearer token refused on the next
request.

**`X-Device-Id`** (optional, 8 to 128 of letters, digits, `.`, `_`, `:`, `-`) names the device where
a session is issued. It is stored on the session and shown in `/me/security/sessions` beside the
session's `transport`. It is the client's own word and is trusted for nothing; a value that is not
one is ignored, never refused.

**What a cookie did, and what a token-transport client does instead:**

| Cookie           | Under token transport                                                                                                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `access_token`   | `accessToken` in the body; sent as `Authorization: Bearer`.                                                                                                                                             |
| `refresh_token`  | `refreshToken` in the body; presented in the body of `/auth/refresh` and `/auth/logout`.                                                                                                                |
| `step_up`        | `stepUpToken` in the body of a sign-in and of `POST /me/security/step-up`; presented as `X-Step-Up-Token`.                                                                                              |
| `trusted_device` | **Not available.** It is neither read nor set, and `rememberDevice` is ignored: an account with a second factor is asked for it at every sign-in. The refresh token is what keeps the client signed in. |
| `cart_token`     | Unchanged. It is not a session credential; a client that wants a guest cart keeps the cookie.                                                                                                           |

**Where it does not apply.** The back-office sign-in (`/admin/auth/*`) and support impersonation
issue cookie sessions whatever the header says: the panel is a browser. A progressive web app is a
browser too, and keeps its cookies.

**A customer's own password** (M81 T81.14) is the same on both transports, and is where the
step-up proof is most often presented by a client that keeps its own tokens. Where the instance
offers password sign-in, `PUT /me/security/password` `{ newPassword, currentPassword? }` sets or
replaces it and `DELETE /me/security/password` removes it; `GET /me/security/` says `hasPassword`.

| The account                            | `PUT` asks for                                             | Without it                            |
| -------------------------------------- | ---------------------------------------------------------- | ------------------------------------- |
| has a password                         | `currentPassword`; a step-up does not stand in             | 422 `auth.current_password_required`  |
| has a password, and the field is wrong | the same, counted and locked out as a failed sign-in       | 401 `auth.current_password_incorrect` |
| has none                               | a live step-up: the `step_up` cookie, or `X-Step-Up-Token` | 403 `STEP_UP_REQUIRED`                |

A sign-in by code answers the step-up proof, so a client that has just signed a person in can set
a first password with no further prompt for `stepUpExpiresInSeconds`. A change ends every other
session of the account, on both transports, and keeps the one that made it: the other sessions'
access tokens are refused on their next request and their refresh tokens are dead. The 401 above
is not about the session; a client tells it from `auth.access_expired` by the key and must not
answer it with a refresh. A forgotten password has no reset link: sign in by code, remove the
password (the removal asks for the step-up, not the password), set a new one. A removal ends no
session and sends the account a security notice, `account.password_removed` (the M81 review's Q4).
Where the instance
does not offer passwords both writes are 404 `auth.password_sign_in_is_not_offered`.

**Logs.** The server's log redaction covers the new body fields, the step-up header and a
password in a request body (`password`, `newPassword`, `currentPassword`). A client,
and anything between it and the server, must treat the body of a session-issuing answer as it
treats a password.

`test/endpoint/auth/token-transport.test.ts` holds the rule; each sign-in path's own test holds
the two halves of the envelope (`S-T`).

## 10. What happens as it happens arrives on a stream, and the API stays the source of truth

A client learns that something changed in one of two ways: it asks again, or it is told. Being told
is the real-time layer (M81, [D-008](decisions/D-008-real-time-and-services-for-a-second-product.md)),
and four rules hold on every stream.

**A stream is of a declared kind.** A module declares a kind (`defineStreamKind`): who may
subscribe, every event with a closed and bounded schema, how much is kept. Nothing is published
that the kind does not describe, so an event's `data` is a contract as a response body is. The
kinds the core ships are listed in [`realtime-kinds.md`](realtime-kinds.md).

**A client sends by HTTP and receives on the stream.** What a person does is a `POST` with a
schema, an `Idempotency-Key` where it must not happen twice (§8) and a rate limit. A stream carries
no application message from a client.

**The request that makes something also returns it.** The log behind a stream is a hot cache with
a bounded history, not a record. If the layer is switched off or its store is down, a client is
slower to learn something and is never wrong about it; if a client is told `rt.reset`, it reloads
from the API. A screen that could only be drawn from events is a defect.

**A refusal does not say whether the topic exists.** A topic that may not be read and one that does
not exist are one answer: `rt.denied` on a stream, 403 `realtime.no_topic_allowed` by HTTP. Never a
404, which would say which ids exist.

How a client connects, resumes and is told to come back is [`realtime.md`](realtime.md).
`test/endpoint/realtime/sse.test.ts` and `test/contract/stream-kinds.test.ts` hold the rules.
