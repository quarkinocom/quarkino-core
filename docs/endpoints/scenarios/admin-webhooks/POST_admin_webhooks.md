---
id: POST /admin/webhooks/
auth: admin
feature: webhooks
permission: webhooks.create
test: test/endpoint/admin/webhooks.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "201 with the subscription and its secret, the one time it is shown, `Cache-Control: no-store`. A URL that is not https or names a private host is 422; an event nothing composes is 422. Fresh step-up; the instance's only."
---

# POST /admin/webhooks — scenarios

- **Auth:** admin, `webhooks.create` (the capability `webhooks:manage`), **plus an unconditional
  fresh step-up**, acting for the instance
- **Feature:** `webhooks`
- **Test:** `test/endpoint/admin/webhooks.test.ts`

Subscribes a URL to domain events (#1246 T5). The answer carries the signing secret, `whsec_` and
32 random bytes, and **is the only place it appears**: the table holds it sealed by the secret box,
and every other answer and the audit entry hold no part of it (W8).

## What a URL may be (W7)

`https:`, no credentials, and a host that is neither a private, loopback or link-local address nor a
name that means something only inside a network (`localhost`, a bare label, `.local`,
`.internal`): 422 `webhook.url_invalid`, `webhook.url_not_https` or `webhook.url_private`. No name is
resolved here; what a name resolves to is judged on the socket of each send, by `safeFetch`.

## The lenses

- **Security.** The audit entry names the receiver by host, not by URL: a receiver's token is often
  in the query.
- **Operator.** `enabled: false` makes a subscription that sends nothing until it is switched on.

| #   | Given / When                                                                                                           | Then                                                                              | Class      |
| --- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------- |
| S1  | a URL with a token in its query, one event, a description, a fresh step-up                                             | 201; `no-store`; a `whsec_` secret; the row's secret is sealed and opens to it    | happy      |
| S2  | S1, read back by the list and by id                                                                                    | neither carries the secret; the audit entry holds the host, events and `enabled`  | round-trip |
| S3  | 🔒 plain http; credentials; 127.0.0.1; 10.x; 169.254.169.254; `[::1]`; localhost; a bare label; `.internal`; not a URL | 422 with the key for each; no table changed                                       | validation |
| S4  | an event nothing composes; an empty list; a repeated event                                                             | 422 `webhook.event_unknown`; 400 naming `events`; 400; no table changed           | validation |
| S5  | the capability and a stale step-up                                                                                     | 403 `STEP_UP_REQUIRED`; no table changed                                          | forbidden  |
| S6  | 🔒 a tenant's operator                                                                                                 | 403 `webhook.subscriptions_are_the_instances`; no table changed; `:all_orgs`: 201 | ownership  |
| S7  | no cookie; a customer; an operator without the capability                                                              | 401; 403; 403                                                                     | forbidden  |

**Not applicable.** `conflict`: two subscriptions to one URL are allowed (two integrations may share
a receiver). `locale`: no translatable content.
