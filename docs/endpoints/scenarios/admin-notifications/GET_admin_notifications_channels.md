---
id: GET /admin/notifications/channels/
auth: admin
feature: n/a
test: test/endpoint/admin/notification-channels.test.ts
dependsOn:
  - POST /admin/notifications/channels/
settings: []
i18n: n/a
notes: "🔴 Unbounded, and its pagination exemption states a reason belonging to the provider registry nested inside it (#920). The list is a THIRD serialisation point for the mask and the only one the M11 suite does not reach."
---

# GET /admin/notifications/channels/ — the masked registry

- **Auth:** admin (`notifications.list` ← `notifications:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/notification-channels.test.ts`
- **Whose:** the instance's. An operator acting for one organisation is 403 `organization.instance_only` (#222), covered by `test/endpoint/_meta/instance-writes.test.ts`.

## Already covered elsewhere — referenced, not repeated

`test/integration/admin-notification-channels.test.ts` (M11 T11.1) proves the mask on **create** and
on **get-by-id**, that the stored value is ciphertext that decrypts back, and that the surface is
401 without a cookie and 403 for an admin lacking the capability. None of it is restated here.

## What this endpoint adds: a third place the same row is serialised

`listChannelsForAdmin` and `getChannelForAdmin` build their DTOs through the same `toDTO`, but they
are different call sites, and a mask that held in two places and not the third is exactly the shape
that ships. S1 asserts it here.

## 🔴 The assertion that looks right and proves nothing

The obvious way to test a mask is to search the response body for the secret. On this endpoint that
assertion is very nearly vacuous, and it took a sabotage to see why: **the plaintext is never at
rest**. What is stored is a secret-box blob, so a `maskConfig` changed to copy the secret field
straight through leaks the _ciphertext_ and the body still contains no `s3cr3t-pass`.

Measured: with the mask sabotaged to copy the value, `expect(res.body).not.toContain(SECRET)` stayed
green in every scenario that had only that. The assertion that caught it is
`expect(channel.config.password).toBeUndefined()` — the **absence of the field name**. Both are kept,
the weak one as a backstop against a future path that does handle plaintext, and the comment in the
test says which is load-bearing so the next reader does not delete the wrong one.

After strengthening the detail and PATCH scenarios the same way, the sabotage reddens three
scenarios across three endpoints instead of one.

## 🔴 Unbounded, with an exemption that describes something else (#920)

Twelve channels created, twelve returned, no envelope. The endpoint is EXEMPT in
`test/endpoint/_meta/list-pagination-contract.test.ts` with the reason _"the notification channel
registry, declared in code"_, sitting among entries that are genuinely code-declared — the bulk
action registry, the six stock-movement kinds, the admin nav tree.

A channel is not one of those. It is a row an operator creates, which is what
`POST /admin/notifications/channels/` is for. Something on this response _is_ declared in code —
`configFields`, the provider registry — and it is nested **inside each channel**, one level below
the list the entry exempts. The reason is true about the thing one level down. That is the fifth
instance of this shape in the round (#845, #850, #826, #823).

The payload risk is genuinely low. It is filed for the pattern: an exemption that reads as correct
to a reviewer is the one that survives.

## The capability, measured rather than read

Six permission names appear across this surface — `notifications.list`, `.view`, `.create`, `.edit`,
`.destroy`, `.process` — one per route, which reads as a six-way split. It is not one.
`legacy-aliases.ts:242` expands `notifications:manage` to the whole MANAGE action set on the
`notifications` resource, and a role stores coarse capabilities and nothing finer, so no grant
yields listing without deletion. S7 on the verify document asserts that as reachability across all
six routes in both directions rather than leaving it as an impression.

## Scenarios

| #   | Class       | Expect                                                         |
| --- | ----------- | -------------------------------------------------------------- |
| S1  | happy · pii | 200 — the list masks the secret at its own serialisation point |
| S2  | list        | 200 — no channels is an empty list, not a 404                  |
| S3  | unauth      | 401 — no cookie                                                |
| S4  | forbidden   | 403 — an admin without `notifications:manage`                  |
| S5  | list 🔴     | 200 — twelve rows, twelve back, no envelope (#920)             |

The inbox channel the system made is named in the reader's language until somebody renames it, and saving that phrase
renames nothing (`test/endpoint/admin/notification-inbox-name.test.ts`).
