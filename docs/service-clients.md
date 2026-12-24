# Service clients: a key for an outside service

A partner's back end, a reporting job, an integration: something that is not a person and needs to
call this API. It calls **as itself**. It has a key of its own, it reaches only what it was given,
it is counted against its own rate, and what it writes is audited under its own name (M81 T81.13,
decision D81.11).

A service client is a principal of its own kind. It is never a user with a flag, it has no session,
it holds none of the capabilities an operator holds, and it never reaches `/me` or `/admin`.

## The parts

| Part       | What it is                                                                                                  |
| ---------- | ----------------------------------------------------------------------------------------------------------- |
| **Client** | A row an operator makes: a slug, a name, the scopes it holds, optionally address ranges and a rate.         |
| **Key**    | What the client is believed by. A client has at most two live keys.                                         |
| **Scope**  | Leave to do one thing, declared by a module as `<unit>:<verb>`. A `service` route requires exactly one.     |
| **Route**  | An operation under `/service/…`, contributed by a module. The kernel and the first-party modules have none. |

An instance none of whose modules declares a `service` route has no `/service` at all.

## The key

```text
qsk_<prefix>_<secret>
```

- `qsk` is fixed. It is what makes a key recognisable wherever it turns up.
- `<prefix>` is ten characters, lower case and digits. It is **public**: the row is found by it, and
  it is what a log line, an audit entry and the operator's list name a key by. It proves nothing.
- `<secret>` is 43 characters of base64url, from 32 random bytes.

The instance stores the prefix and the SHA-256 of the secret. **The whole key is shown once**, in
the response to `POST /admin/service-clients/{id}/keys`, and cannot be shown again: a lost key is
replaced, never recovered. That response is sent `Cache-Control: no-store`.

A key is presented as a bearer token:

```http
GET /service/<module's path> HTTP/1.1
Authorization: Bearer qsk_<prefix>_<secret>
```

### Scanning for a leaked key

The common leak is a key committed to a repository. Give your secret scanner this pattern:

```text
qsk_[a-z0-9]{10}_[A-Za-z0-9_-]{43}
```

The fixed word and the underscores are there for this: an underscore is not a base64 character, so
a random string or a hash does not match by accident. If a key is found anywhere it should not be,
treat it as used by somebody else: issue a second key, move the service to it, and revoke the first.
The prefix in the match tells an operator which key that is.

## What a request is answered

| Situation                                                        | Answer                                 |
| ---------------------------------------------------------------- | -------------------------------------- |
| No key, a malformed key, an unknown, revoked or expired key      | 401 `client.key_invalid`               |
| The key is good and its client is switched off                   | 403 `client.disabled`                  |
| The key is good and the call is from outside the client's ranges | 403 `client.address_not_allowed`       |
| The key is good and the client was not given the route's scope   | 403 `client.scope_required`            |
| The client is over its rate                                      | 429 `RATE_LIMITED`, with `Retry-After` |

The first row is one answer on purpose. A caller is not told whether a prefix exists, was revoked
or has expired, and the work done is the same in each case: the lookup, the hash and a
constant-time comparison run even where there is nothing to compare against. The two 403s about the
client itself are said only to a caller that has proved the secret.

A service key on a `/me` or `/admin` route is 401. A person's session on a `/service` route is 401,
an operator's included.

**Rate.** The `service` tier is 300 requests a minute, counted per client, not per address. An
operator sets another number for one client (`ratePerMinute`). A request refused for its key or its
scope is not counted against the client.

**Idempotency.** A `service` route that opts in honours `Idempotency-Key` as a person's route does.
The stored answer belongs to the client: the same key from another client, or from a person, is
another request.

**Audit.** An audit entry written during a client's request has the client's id as its actor,
whatever the code that wrote it passed. A change record and a timeline node written during one are
attributed to the client's id as well, with the kind `SYSTEM`: the stored vocabulary of actor kinds
has no value for a service client yet.

**Logs.** A key is never logged. An authenticated request's line names the client's slug and the
key's prefix; a refused request's line names the prefix it presented, where what it presented was
shaped as a key, and the reason (`malformed`, `unknown`, `wrong_secret`, `revoked`, `expired`,
`client_disabled`, `address_not_allowed`). The reason is for the operator and is never in the
response. The `Authorization` header is redacted from every line.

## For an operator

`/admin/service-clients`, behind the capability `service_clients:manage`, which the `developer` and
`super_admin` roles hold. Every write also asks for a fresh step-up.

| Operation                                         | What it does                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------ |
| `GET /admin/service-clients`                      | The clients, and `availableScopes`: every scope this instance has. |
| `POST /admin/service-clients`                     | Make a client. It has no key yet.                                  |
| `GET /admin/service-clients/{id}`                 | One client and every key it has had, each by its prefix.           |
| `PATCH /admin/service-clients/{id}`               | Change its name, description, scopes, ranges, rate or status.      |
| `POST /admin/service-clients/{id}/keys`           | Issue a key. The response is the only place the key appears.       |
| `DELETE /admin/service-clients/{id}/keys/{keyId}` | Revoke a key. It is refused from the next request.                 |

**Rotating a key.** Two keys may be live at once, so there is no moment without one: issue the
second, deploy it to the service, watch `lastUsedAt` on the first stop moving, revoke the first. A
third key is refused (409 `service_client.key_limit`) until one of the two is revoked or expires.
`lastUsedAt` is written at most once a minute per key: it says a key is in use, not when exactly.

**Switching a client off.** `status: DISABLED` refuses every key of the client from its next
request and revokes none; `ACTIVE` brings them back. There is no delete: a client and a revoked key
are kept, so the audit entries that name them still name something and a prefix is never issued
twice.

**Scopes.** A client is given scopes from `availableScopes` only. Give the fewest that do the job:
a key that leaks is worth what its client may do. A scope whose module is later switched off stays
on the client's row and reaches nothing.

**Address ranges.** CIDR, IPv4 or IPv6 (`203.0.113.0/24`; one address is `/32` or `/128`). Empty
means anywhere. Behind a reverse proxy the instance must be told to trust it (`TRUST_PROXY`), or
every call appears to come from the proxy.

**A service client is the instance's, not an organisation's.** Where organisations are in use, a
scope does not say whose data a route reads: the module's route decides and documents that.

## A storefront's server: public reads counted as the client (#286)

A storefront rendered by its own server reads the public API for every visitor, from the server's
one address. The anonymous limit is keyed by address, so all of its visitors were one caller, and
the busiest page refused them together.

A client given the kernel's scope **`kernel:public_read`** sends its key in its own header:

```http
GET /catalog/products HTTP/1.1
X-Service-Key: qsk_<prefix>_<secret>
```

- **Which requests.** An anonymous `GET` or `HEAD` that has no limit of its own (the
  `public-unauthenticated` tier at `RATE_LIMIT_MAX`) and is a page a shop's server renders. Anything
  else, a write, a sign-in, a code sent by SMS, a route with a number of its own, a signed-in route,
  does not read the header at all. Neither does a link a browser follows: a gateway's return or
  redirect, an emailed or signed token, a draft's preview, a sign-in's link, a guest's own helpdesk
  ticket, the probes. Those stay
  counted by address at the anonymous number, key or not. The spec marks each route that reads it
  with `x-rate-limit-service-read`, and `test/endpoint/_meta/service-read-routes.test.ts` pins the
  list.
- **Counted against the client**, not the address: the client's `ratePerMinute`, or 300 a minute
  where it sets none (never below `RATE_LIMIT_MAX`). Like the anonymous limit, the number is per
  route. One key from several addresses is one bucket. **Still counted: no key is an exemption.**
- **It grants nothing.** The header is read only by the limiter. It is not the client's
  authentication for a `/service` route (that is `Authorization`), it does not make the request
  the client's in the audit log, and it reaches no route an anonymous visitor could not.
- **Not `Authorization`**, because a storefront's server forwards its visitor's session, and a key
  beside it must not take the session's place.
- **A refused key is refused after it is counted by address**: a revoked, expired, unknown or
  malformed key is 401 `client.key_invalid`, a disabled client or an address outside the client's
  ranges 403, a key without the scope 403 `client.scope_required`. A caller sending junk keys is
  limited as any anonymous caller is. A request without the header costs no lookup.
- **The key is a secret.** The header is redacted from the logs. Keep it on the server: a key
  sent from a browser is a key anybody has. Pin the client to the server's egress ranges.
- **Rotate it without a gap.** A revoked key stops the shop's public reads counting as the client
  (they are refused 401), so rotate as above: issue the second key, move the server to it, then
  revoke the first. The two are live together for as long as the move takes.

The alternatives were weighed and refused: exempting a request that names a storefront
(`x-storefront-key` is public, anybody can send it), an allow-list of addresses (static, and it
leaks to whoever shares the egress), and raising `RATE_LIMIT_MAX` (it raises it for everybody).

## For a module's author

Declare the scope, and put a route behind it:

```ts
export const lookupsRead = defineClientScope({
  key: "metered_lookup:read",
  label: "Read lookups",
  description: "Read the lookups of any account.",
});

async function serviceRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/lookups/:id",
    { onRequest: fastify.requireScope(lookupsRead.key), schema: {/* … */} },
    async (request) => {
      // request.client is { id, key, scopes }. There is no request.user.
    },
  );
}

defineModule({
  // …
  routes: [{ scope: "service", prefix: "/lookups", plugin: serviceRoutes }],
  contributes: { clientScopes: [lookupsRead] },
});
```

- The key is `<unit>:<verb>` and the unit is the module that declares it. Two modules declaring one
  key do not compose.
- A `service` route with no `requireScope` in its own `onRequest` stops the app while the route is
  registered. So does a route requiring a scope no composed module declares.
- The context adds the rest: the `service` tag, the `serviceKey` security requirement and
  `x-client-scope` on the operation, so a partner's client can be generated from the operations
  tagged `service` alone; the `service` rate tier; the client as the audit actor.
- Write the description for the operator who will decide whether to give it. "Read the lookups of
  any account" is a decision; "lookup access" is not.
- A route says whose data it reads. A client is not a tenant and carries no organisation.

The reference is [`test/fixtures/modules/service-probe/module.ts`](../test/fixtures/modules/service-probe/module.ts).

## What was looked at, and what was left out

- **The key's shape** follows GitHub's token format and its reasons: a fixed, greppable word, an
  underscore as the separator, a public identifying part
  (<https://github.blog/engineering/platform-security/behind-githubs-new-authentication-token-formats/>).
  GitHub's guidance to services that want their keys scanned asks for the same: a defined prefix
  and high entropy
  (<https://docs.github.com/en/code-security/secret-scanning/secret-scanning-partnership-program/secret-scanning-partner-program>).
- **Shown once, scoped, limited by address, rotated** are Stripe's practices for its secret and
  restricted keys (<https://docs.stripe.com/keys-best-practices>).
- **A plain SHA-256** and not a password hash: a slow hash defends a guessable secret, and 256
  random bits are not guessable. A fast hash is also what lets every request be checked against
  the table with no cache of credentials, so a revocation holds from the next request.
- **Not built: a checksum in the key.** GitHub appends one so a scanner can discard a look-alike
  without asking the server. The specification's format has none, and adding one later is a new
  key shape beside the old.
- **Not built: reporting a leaked key to the instance** (the scanner's half of a partner
  programme), **expiry of a key by default**, and **an overlap timer** that revokes the old key by
  itself. Rotation is the operator's three steps above.
- **Not built: a limit on refused attempts of its own.** A request without a good key is refused
  before the client's limiter, which counts a proven client. Guessing a secret is not feasible; a
  flood of bad keys is the address-level abuse control's to stop.
