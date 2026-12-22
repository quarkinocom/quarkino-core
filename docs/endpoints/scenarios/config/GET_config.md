---
id: GET /config/
auth: public
feature: "—"
test: test/endpoint/config/public-config.test.ts
dependsOn:
  - PATCH /admin/features/{key}
settings:
  - site_title
  - logo
  - favicon
  - primary_color
  - secondary_color
  - font_family
  - default_locale
  - text_direction
i18n: per-locale
notes: "The response schema is closed except `settings` (free group and key names): the serialiser strips anything else; what keeps a secret out of `settings` is the service."
---

# GET /config/ — scenarios

- **Tier:** 0 (infrastructure — it is the boot call, and the inventory derives the tier)
- **Auth:** public
- **Depends on:** `PATCH /admin/features/{key}` — the only way to change what this returns, and the
  dependency S4 exercises end to end.
- **Test:** `test/endpoint/config/public-config.test.ts`

## The serialisation net under this endpoint

The route declares a closed response schema (`publicConfigResponseSchema`, #922): the root, `branding`,
`commerce`, `push`, `client` and `maintenance` list what may leave, and Fastify's serialiser strips
anything the service composes beyond it. The handler used to send a pre-serialised string, which made
the serialiser skip the response whatever the schema said; it sends the object now, and the ETag is a
hash of `JSON.stringify(config)`.

What is still open is `settings`: group → key → value, with **free group and key names**, because a
white-label instance defines its own public settings and there is no key set to pin. Each value is a
setting value and says so, but the net does not catch a key that should not be there. What keeps a
secret out of it is the service: the list of keys that may be public (`PUBLIC_SETTING_KEYS`) at the read
and at the write, and that is why S3 asserts over the **whole serialised body** rather than key by
key. A secret that arrived nested inside a structure nobody predicted is still a secret, and a key-by-key
check is exactly the check that misses it.

The payload is **per-locale** (currency names are localised) and therefore so is the ETag.

| #   | Given / When                                                                    | Then                                                                                                   | Class        |
| --- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------ |
| S1  | a guest boots against a bare instance                                           | 200 with `features`, `branding`, `commerce`, `push`, `settings`                                        | happy 200    |
| S2  | an instance with a `site_title` set                                             | 200, and `branding.siteTitle` is that value                                                            | happy 200    |
| S3  | non-public settings hold a Google secret, a CAPTCHA secret and an SMTP password | neither the values nor the KEYS appear anywhere in the body                                            | pii/leak     |
| S4  | a public, enabled, non-core feature is disabled via `/admin/features/`          | it disappears from `features`, and only it                                                             | feature-gate |
| S5  | the same ETag is sent back; then a public setting changes                       | 304 first, then 200 with a different ETag                                                              | contract     |
| S6  | `X-Client-Id: android` at a version below the instance's minimum (M80 T80.12)   | 200 all the same; `client` has the two versions and the URL; `Vary` names `X-Client-Id`                | happy 200    |
| S7  | no client headers; then an id the instance has no line for                      | `client` is null both times, and the `client_versions` text is nowhere in the body                     | pii/leak     |
| S8  | 🔒 two clients, one after the other, the second with the first's ETag           | two `client` blocks, two ETags, and the crossed validator is a 200, not a 304                          | contract     |
| S9  | a `maintenance_message`; then a blank one                                       | `maintenance: { message }`; then null                                                                  | happy 200    |
| S10 | an active web push channel and the feature on (F-241)                           | `push.vapidPublicKey` is the channel's PUBLIC key; the private key and subject are nowhere in the body | pii/leak     |
| S11 | no active channel, a channel switched off, or the feature off                   | `push.vapidPublicKey` is null each time                                                                | feature-gate |

## What it says to an installed client (M80 T80.12)

This is one of the three routes the client version gate does not guard
(`docs/api-contract-standards.md` §7): a build that is told `426 client.upgrade_required`
everywhere else reads **here** which version to reach and where to get it. So S6 asks as a client
below the minimum and is answered 200.

`client` is the instance's line for the id in `X-Client-Id` and nothing else: the other clients'
lines are not public, and the setting they are written in is not one of the public settings (S7).
Because the body now differs by that header, the response says `Vary: X-Client-Id` and the ETag is
of the body the caller got; S8 sends one client's validator as another and must get a 200. A cache
that keyed this route by URL alone would hand an Android build the iOS store link.

`maintenance` is a notice for every client, set by an operator, and null when there is none. The
server refuses nothing because of it: what a client does with the notice is the client's.

S4 **chooses** its target from the admin catalogue rather than taking the first feature: features are
config-guarded, and a core one or one with an enabled dependent is legitimately refused with 409. The
first draft flipped whatever came first, got that 409, and was wrong about the endpoint.

**Round-trip:** not applicable directly — but S4 IS the round trip for
`PATCH /admin/features/{key}`: write through the admin endpoint, read back through the public one.

**Perf:** benchable, tier 0 — `good: 30ms`, `great: 15ms`. Cached with an ETag, so a realistic
storefront mostly gets 304s; the bench measures the cold 200.
