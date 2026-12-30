---
id: GET /admin/notifications/channels/{id}
auth: admin
feature: n/a
test: test/endpoint/admin/notification-channels.test.ts
dependsOn:
  - POST /admin/notifications/channels/
settings: []
i18n: n/a
notes: "`maskedConfigSchema` is `additionalProperties: true`, so there is no serialisation net here — the projection is the only guard, and the assertion has to be the absence of the field NAME, not the absence of the plaintext."
---

# GET /admin/notifications/channels/{id} — one config

- **Auth:** admin (`notifications.view` ← `notifications:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/notification-channels.test.ts`
- **Whose:** the instance's. An operator acting for one organisation is 403 `organization.instance_only` (#222), covered by `test/endpoint/_meta/instance-writes.test.ts`.

## No net under this one

Most PII assertions in this suite are backed twice: the mapper omits the field and the response
schema would strip it anyway. Not here. `channelResponseSchema.config` is

```ts
const maskedConfigSchema = { type: "object", additionalProperties: true } as const;
```

which is open by necessity — a channel's config shape is whatever its plugin declares — and
therefore strips nothing. `maskConfig` is the entire guard. That is the same shape as the
unconstrained `value: {}` found in T30.55, and it means the sabotage target for any credential
assertion on this surface is the **projection**, never the schema.

The projection is well built for it: the only branch that copies a value is the one for fields that
are **not** secret, and it iterates the plugin's declaration rather than the stored object, so a
stray key at rest is dropped rather than forwarded.

## What `configFields` may and may not carry

The declaration is returned so the admin form is generated rather than authored. S1 asserts it
describes the password field — `{name: "password", secret: true}` — and that none of its values is
the password. A declaration is a description of a field; the moment it carries an example or a
current value it becomes the read path the mask exists to close.

## The assertion that had to change

S1 originally proved the mask by searching the body for the plaintext. Sabotage showed that cannot
work: what is at rest is the secret-box blob, so a fully broken mask leaks ciphertext and the body
still has no `s3cr3t-pass` in it. The scenario now asserts `config.password` is undefined, and says
in a comment which of its two assertions is load-bearing. See the list document for the measurement.

## Scenarios

| #   | Class       | Expect                                                              |
| --- | ----------- | ------------------------------------------------------------------- |
| S1  | happy · pii | 200 — the declared schema beside the masked config, no secret field |
| S2  | notfound    | 404 — an id that is not a channel                                   |
| S3  | forbidden   | 403 — an admin without `notifications:manage`                       |
| S4  | unauth      | 401 — no cookie                                                     |

The inbox channel the system made is named in the reader's language until somebody renames it, and saving that phrase
renames nothing (`test/endpoint/admin/notification-inbox-name.test.ts`).
