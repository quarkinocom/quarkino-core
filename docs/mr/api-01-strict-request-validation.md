Closes #530.

## The defect

`src/app.ts` constructed Fastify with **no `ajv` option**, so Fastify 5's defaults applied to every part of every request at once. Two of them made the schemas untrue.

**`additionalProperties: false` — declared 189 times across 48 files — rejected nothing.** An undeclared property was silently _deleted_ from the body before the handler saw it and the caller received a 200. That is [OWASP API6:2019, Mass Assignment](https://owasp.org/API-Security/editions/2019/en/0xa6-mass-assignment/).

Verified against a running instance rather than inferred:

```
POST /newsletter/subscribe {"email":"…","sorce":"FOOTER"}   → 200 {"status":"pending"}
POST /newsletter/subscribe {"email":["a@b.c"]}              → 200   (array unwrapped)
POST /newsletter/subscribe {"email":"…","source":"BOGUS"}   → 400   (control)
```

`sorce` is a typo of `source`. Accepted, discarded, reported as success.

After:

```
… "sorce" → 400 {"fields":{"sorce":"Unknown field."}}
… ["a@b.c"] → 400 {"fields":{"email":"Must be of type string."}}
… valid    → 200
… unknown header → 200   (headers deliberately untouched)
```

## What the suite proved

Eight tests failed, and **every one was a test written to assert the silent drop as the security control**. Two carry the 🔒 marker:

| test                   | asserted                                                 |
| ---------------------- | -------------------------------------------------------- |
| `admin-users`          | "keeps email immutable — ignored, not applied"           |
| `profile`              | "ignores an attempt to change the email (immutable)"     |
| `content-admin`        | "cannot change key or kind (stripped by schema)"         |
| `content-entry-admin`  | "ignores an author supplied in the body"                 |
| `customer-groups`      | 🔒 "group membership cannot be asserted by the client"   |
| `order-rules-snapshot` | 🔒 "a client cannot assert one"                          |
| `tax-place-of-supply`  | "cannot exempt itself — the field is stripped"           |
| `user-locale`          | "panelLocale is meaningless — stripped, never persisted" |

So the codebase **knew** about mass assignment and defended against it correctly. The defence worked — it just never said anything. A customer changing their own email, a client forging authorship, a buyer granting themselves a tax exemption: each got a 200 and each was entitled to believe it had worked.

**This is a deliberate behaviour change and the point of the issue — not a test made green by weakening the product.** The protected property is unchanged in all eight cases and is still asserted. The ACs were _strengthened_: they now also assert the **legal** field travelling alongside the illegal one is not written either. Previously it was applied, which is how a partial write looked like a complete one.

`customer-groups` is split rather than rewritten: query-parameter forgery is now refused outright, while the original property — that forged **headers** change nothing, headers being deliberately unvalidated — gets its own assertion so it does not vanish with the old one.

## The design: one validator per HTTP part

Not one stricter global object, because the right answer genuinely differs by part. This is Fastify's own documented mechanism — `setValidatorCompiler` receives `httpPart`, and [fastify#3121](https://github.com/fastify/fastify/issues/3121) exists for exactly this.

| part                    | `removeAdditional` | `coerceTypes` | why                                                            |
| ----------------------- | ------------------ | ------------- | -------------------------------------------------------------- |
| `body`                  | `false` — refuse   | `false`       | JSON carries real types; a string for a number is a caller bug |
| `querystring`, `params` | `false` — refuse   | `"array"`     | everything arrives as text; coercion is the point              |
| `headers`               | `true` — drop      | `"array"`     | unknown headers are **normal**; refusing them breaks proxies   |

**`allErrors` stays off.** Fastify [disabled it in its defaults](https://github.com/fastify/fastify/commit/74c3157ca90c3ffed9e4434f63c2017471ec970e) because it is a documented DoS vector — a crafted payload can force unbounded error accumulation. Returning every bad field at once is desirable but not worth reversing a framework security decision without bounds proved first. **This corrects the recommendation the issue originally made.**

## Two findings the sweep produced

**1. 71 schemas had no `additionalProperties` at all**, across 29 files — and they became _more_ permissive under this change, since the undeclared property is now kept rather than dropped. All 71 now declare it, and `test/endpoint/_meta/request-schema-strictness.test.ts` makes the declaration mandatory. A genuinely open shape declares `additionalProperties: true`; what is refused is **silence**. The test also asserts its own matcher still finds a realistic number of schemas, so a naming refactor cannot turn it into a no-op.

**2. `?locale=` is a protocol-level parameter that almost nothing declares.** `resolveRequestLocale` reads `request.query.locale` on every request and documents it as the **highest-priority** locale source, above `Accept-Language` and above the user's stored preference. No query schema declares it, because it never needed to — `removeAdditional: true` dropped it _after_ the locale plugin had read it.

Under strict validation the same request becomes a **400 on nearly every endpoint with a query schema**, and exactly one test happened to cover it. Declaring it in seventy-odd schemas would be seventy chances to forget, so the compiler injects it once for querystring schemas, where the rule actually lives.

## Verification

- `typecheck` · `lint` · `format:check` · `build` — green.
- **348 files / 2574 tests** — green (2 new tests).
- Behaviour verified against a running instance, before and after, with the probes above.

## ⚠️ Breaking — and intentionally so

Any client sending a field a schema does not declare now gets a **400** where it previously got a 200. That is the point: those fields were being discarded and the caller was never told.

**What to tell the frontend:** the eight behaviours in the table above are the known cases inside this repo. The pattern to look for is any request that sends a field the endpoint does not accept — most commonly a whole entity `PATCH`ed back when only some fields are writable.

**One risk worth watching.** Six _public_ query schemas are now strict: `publicEntryQuerySchema`, `publicListQuerySchema`, `reverseQuerySchema`, `breadcrumbQuerySchema`, `searchQuerySchema` and `checkoutPaymentMethodsQuerySchema`. If a campaign or ad link ever forwards tracking parameters (`utm_*`) to the API rather than stopping at the storefront, those requests would 400. `?locale=` is handled; nothing else is. If that turns out to be real, the narrow fix is to accept a documented set of tracking parameters on public query schemas — not to loosen the rule.

## Not in this branch

`#531` (pagination) and `#532` (the systematic contract audit) are separate. The `coerceTypes` decision recorded here — off for bodies, on for query and params — is the one the issue asked for; there is no remaining open question in #530.
