## Summary

Four issues, worked in the order agreed after `#531`: the systematic contract audit (`#532`), the
seed typecheck gate (`#528`), the product-overview reconciliation (`#527`) and the de-branding
(`#121`).

They turned out to share a theme. Three of the four uncovered a defect of the **same class as `#530`
and `#531`**: a declaration that was correct, an enforcement that was absent, and nothing failing.
That is now the third time this shape has surfaced, so each one leaves behind an executable rule
rather than only a fix.

## `#532` — systematic API contract audit

Driven from the **live OpenAPI document**, so coverage is total by construction and an endpoint added
tomorrow is swept without anyone remembering to add it.

**Three defects confirmed and fixed.**

1. **Three hand-written copies of the error envelope** on 13 routes. Each omitted
   `additionalProperties: true` on `details`, which the shared envelope has. Reproduced against
   `fast-json-stringify` — the serialiser Fastify actually uses:

   ```
   handler produced : {"fields":{…},"conflictingId":"clx123","retryAfter":30}
   local 422 schema : {"fields":{…}}
   ErrorResponse    : {"fields":{…},"conflictingId":"clx123","retryAfter":30}
   ```

   Not a live defect today, because every `AppError` currently puts only `fields` in `details`. It was
   a trap armed for whoever added the first non-`fields` detail — and the constructor accepts an
   arbitrary record.

2. **`produces: ["text/csv"]`** on the two export endpoints is applied by fastify-swagger to _every_
   response, so the document claimed a `401` error body was a CSV. A generated client would have
   tried to parse the error envelope as one. Verified before and after against the live spec.

3. **Three webhooks declared no response at all**, so the document said nothing and Fastify
   serialised whatever the handler returned. Now declared — deliberately _not_ with the shared
   envelope, because the reader is the provider: Stripe parses `{received:false}` to decide whether
   to re-deliver.

**One class ratcheted rather than fixed.** 329 unbounded request inputs across 116 endpoints —
strings with no `maxLength`, arrays with no `maxItems`, numbers with no `maximum`. None is a live
defect, but an unbounded input reaches the database as it arrives and the schema is the only place a
caller can learn the limit. Too many for an allowlist and too many for a reviewable big-bang fix, so
the count is a baseline that may only fall. The sweep fails when it rises **and** when it goes stale
after the debt is paid down, so it cannot drift from the truth in either direction.

The rules live in the existing M30 conformance sweep and reuse its allowlist, which already enforces
that every exemption carries a reason and that anything marked `debt` names an issue. Six exemptions
recorded. Both hard rules and the ratchet were validated against deliberate regressions.

`docs/endpoints/CONTRACT-AUDIT.md` records the findings, the checks that found **nothing** (evidence,
not wasted effort), and explicitly what the sweep does not cover.

## `#528` — the seed typecheck gate, and the bug it was hiding

`npm run typecheck` used the src-only build config, so it never compiled `prisma/seed` — the code
every white-label instance runs first, and the least-checked path in the repository. 19 errors,
three causes, and one of them was live:

**`SettingSpec` had no `config` field and the write loop never passed one.** Four SELECT settings
declare their dropdown `options` there. Every freshly seeded instance got them with `config = NULL`
and an admin opened a dropdown with nothing in it. Proven against a real seeded database:

```
default_locale | SELECT |                                          ← before
default_locale | SELECT | {"options":[{"label":"English",…}]}       ← after
```

The other 15 were five copies of `type Json = Record<string, unknown>` (`unknown` is not assignable
to Prisma's `InputJsonValue`) and two index accesses under `noUncheckedIndexedAccess`.

The gate is `tsconfig.seed.json`, wired into `npm run typecheck` and verified by introducing a
deliberate error. Runtime behaviour was proved unchanged by seeding two fresh databases and comparing
the rows: the same 68 settings, differing only in the four `config` values that were previously lost.

> ⚠️ This work also uncovered **`#533`** — the seed does **not finish** on a fresh database. A
> product's `reference` collides with its own Persian translation, because the unique index on
> `data->>'reference'` is scoped by neither locale nor translation group. The consequence is larger
> than the seed: a product carrying a reference cannot be translated at all. It needs a data-model
> decision, so it is filed rather than fixed here.

## `#527` — the product overview says what is true

The document described organizations, RMA, memberships, import/export, the reporting engine and
field-level history in the present tense. All backlog. Every planned capability now carries
`🕒 Mxx` naming the milestone that builds it, and the feature map gains a "today" column.

Verified against the schema rather than assumed — none of `Organization`, `Membership`,
`Entitlement`, `Claim`, `CreditNote`, `StockLedger`, `Waitlist`, `Reaction`, `FieldHistory`,
`Redirect` or `ShortLink` exists. The notification channel registry is real, but SMTP is the only
implemented provider: there is no SMS and no in-app inbox.

Two of the overstatements were about our own engineering, which made them the easiest to miss: §19.3
claimed every endpoint is tested without exception (the inventory says 404 endpoints, 5 with a
scenario document — that is `#120`, still open), and §19 claimed responses are compared against a
recorded snapshot (still `IDEA-30.3`).

The convention is stated in the document itself so it survives the next edit: a capability with no
marker is an error, not an implicit "shipped".

## `#121` — de-brand the core

A fresh instance still spoke one client's identity: order numbers began with the client's brand prefix, welcome emails
greeted customers with that name, the entry a customer scanned into their authenticator carried it,
and the seeded demo catalogue sold real designer bags from two named fashion houses — third-party trademarks
shipping as demo data in a product core that goes to other clients.

- **Identity comes from settings.** `getSiteName()` reads `site_title`; `notify()` injects it as an
  ambient `{{siteName}}` variable every template may use and no caller has to pass. The 2FA issuer,
  invoice legal-name fallback, JSON-LD site name and email header/footer all follow the same source,
  with a neutral fallback so a mis-seeded instance says something obviously placeholder.
- **The order prefix is a setting, not a per-type sale rule.** The issue proposed the shop type's
  sale panel, beside the coupon and product-code prefixes. That does not work: an order is created
  from a cart whose lines can come from several shop types, so "the type's prefix" has no single
  answer when the number is minted. Changing it stays safe — the sequence counts only rows sharing
  the same prefix, so a new prefix starts its own run and `@unique` holds across the mix.
- **The demo dataset is fictional**: Acme Atelier, selling two house brands, on `example.com` —
  the RFC-2606 reserved domain, which can never accidentally point at a real site.

`test/unit/no-client-brand.test.ts` is the rule, and it earned its place immediately: it caught two
live strings a case-sensitive grep had missed (the client's brand name, upper-cased, as `BRAND_NAME` in the email
theme, and the same in the seeded footer). It is deliberately narrow — it guards against a _client's_
identity returning, not against the word "Italy", which legitimately appears in a VAT example, a
shipping zone and a demo visa case.

Thirty test files were updated to the new fixtures rather than deleted.

## Verification

- `npm run typecheck` — clean, and now covers `prisma/seed`
- `npm run lint` — clean, zero warnings
- `npm run format:check` — clean
- **350 test files / 2586 tests passing** (from 349 / 2580)
- Every new rule validated against a deliberate regression

## Follow-ups filed

- **`#533`** — the seed fails on a fresh database; a product's reference collides with its own
  translation. Needs a data-model decision.
