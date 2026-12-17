---
id: GET /forms/{slug}
auth: public
feature: "—"
test: test/endpoint/forms/public-forms.test.ts
dependsOn: []
settings: []
i18n: per-locale — title, description and labels merge default→base, never blank
notes: "A DRAFT form 404s exactly like a slug nobody has ever used — unpublished work is not discoverable."
---

# GET /forms/{slug} — scenarios

- **Auth:** public
- **Test:** `test/endpoint/forms/public-forms.test.ts`

## Two unpublishable states, one answer

`DRAFT` and `DISABLED` both answer 404, identical to a slug that has never existed. That is the
whole security property of this endpoint: an operator drafting next quarter's campaign form must not
be discoverable by anyone guessing slugs, and a form taken down must stop existing rather than
announce that it used to. Three separate scenarios, because "unknown slug 404s" is the one a casual
test writes and the other two are the ones that matter.

## The response schema is a real guard here

`publicFormSchema` declares its properties and does not set `additionalProperties`, so Fastify
**strips** anything the mapper adds. That is the opposite of the UGC surface in this same lane, where
every response is `additionalProperties: true` and the mapper is the only guard. It matters for how
the leak scenario is written: the assertion is over the raw body for values that exist in the row —
the ops notification addresses, the acknowledgement copy, the internal ids — because the schema will
quietly swallow a mapper mistake, and the test would then be asserting the schema rather than the
mapper. Both layers are named in the scenario so a future reader knows which one is holding.

## The honeypot key is published, and that is not a bug

`honeypotKey` is part of the public descriptor, because the frontend has to know which input to hide.
So the trap catches a bot that posts to the form without reading the descriptor — which is most of
them — and does not catch one that reads it first. Recorded rather than filed: any server-rendered
trap has this property, and the alternative (a per-session token) is a different feature.

## 🔒 A form answers on its own organisation's storefront only (F-056)

The form is resolved inside the organisation of the storefront key the request carries. A form that
belongs to another organisation answers **404**, in the same envelope and with the same message as an
unknown slug, so a key for one storefront can neither read, fill in nor upload to another's form, and
cannot tell that the slug exists there. Without a storefront key the instance's own organisation
answers, as before. Proved in `test/endpoint/forms/public-forms.test.ts`.

## Scenarios

| #   | Given / When                                                                                  | Then                                                                                         | Class        |
| --- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------ |
| S1  | A published form with several field types                                                     | 200; fields in `sortOrder`, each with its label, type, `required`, options and length bounds | happy        |
| S2  | A **different input**: a form with a conditional field and a honeypot                         | 200; `visibleWhen` and `honeypotKey` are both present, since the client needs them to render | happy        |
| S3  | 🔴 A DRAFT form, a DISABLED form, and a slug nobody has                                       | 404 three times, in the same envelope, with the same message                                 | notfound     |
| S4  | 🔴 A form carrying ops recipients, ack copy and internal ids                                  | none of them reach the body — and the scenario names which layer strips what                 | pii          |
| S5  | `?locale=fa` against a translated form, then a locale nobody has                              | the fa title and labels, then the default copy — never blank, never a 500                    | locale       |
| S6  | The response headers                                                                          | a short public `max-age` and `Vary: Accept-Language`, since the copy varies by language      | happy        |
| S7  | 🔒 a published form of organisation A, requested with organisation B's storefront key (F-056) | 404; the same request without a key still reads the root organisation's form                 | feature-gate |

**Not applicable:** `validation` — the only input is a path segment. `unauth`/`forbidden` — public by
design. `round-trip`, `conflict`, `ownership` — no write. `list` — a form is one object.
`feature-gate` — no flag on this route. `ratelimit` — reads are not limited; the cache header is the
load control and it is asserted in S6.
