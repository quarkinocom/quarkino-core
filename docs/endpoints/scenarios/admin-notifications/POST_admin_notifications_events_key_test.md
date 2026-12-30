---
id: POST /admin/notifications/events/{key}/test
auth: admin
feature: n/a
test: test/endpoint/admin/notification-events.test.ts
dependsOn:
  - PATCH /admin/notifications/events/{key}
  - PATCH /admin/notifications/events/{key}/channels/{channelKind}
settings: []
i18n: n/a
notes: "#931 repaired — all three switches are read and the answer names the one that stopped the send. 🔴 It still echoes the provider's raw error, a third copy of #917 (W8.16)."
---

# POST /admin/notifications/events/{key}/test — the event test send

- **Auth:** admin (`notifications.create` ← `notifications:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/notification-events.test.ts`

## Already covered elsewhere

M11 T11.2 proves the test send reaches the acting admin. Referenced.

## It tests the configuration that is live, and says so when that configuration says no (#931, repaired)

The route's own OpenAPI summary says:

> Send a test of this event to yourself **via its current routing**

The current routing was precisely what `testEventForAdmin` did not read. It took the first `USER`
route row without consulting `isEnabled` on the row or on the event. Measured before and after:

| state                         | `notify()` → deliveries | `POST .../test` was    | `POST .../test` now                  |
| ----------------------------- | ----------------------- | ---------------------- | ------------------------------------ |
| everything enabled            | 1                       | 1, `{ok:true}`         | 1, `{ok:true, blockedBy:null}`       |
| event `isEnabled: false`      | 0                       | **1**, and `{ok:true}` | **0**, `blockedBy: "event_disabled"` |
| route step `isEnabled: false` | 0                       | **1**, and `{ok:true}` | **0**, `blockedBy: "route_disabled"` |
| channel `isActive: false`     | 0                       | 0, `{ok:false}`        | 0, `blockedBy: "channel_inactive"`   |

The first row is the one that makes the others mean anything, and S4c asserts it so the repair cannot
be "disable test-send" — which would have satisfied every other assertion and destroyed the feature.

**Three switches, not two.** The task's risk note asked for them to be enumerated rather than for the
third to be assumed covered. It was covered: `channel.isActive` was the only one this endpoint read.
That enumeration is why `blockedBy` is a union rather than a boolean, and S4b pins it.

**Reported, not refused.** Testing a channel before enabling it is a legitimate thing to want, and a
404 or a 422 would make this endpoint useless for exactly the moment it is most used. The send is
withheld and the answer names the switch, so the operator's next action is one click away.

### `blockedBy` is the discriminator AC5 asks for

`ok: false` alone cannot tell two different facts apart, and they need different next actions:

- `ok:false, blockedBy:"route_disabled"` — **we refused to try.** Go and switch it on.
- `ok:false, blockedBy:null` — **we tried and the provider said no.** Go and look at the provider.

`blockedBy: null` means the provider was actually called, whatever `ok` then says. S4d asserts the
second row, because a repair that reported everything as blocked would pass every other scenario here.

### 🔴 The assertion is the PROVIDER CALL COUNT, not the body

The two failures this endpoint can have are a body saying "sent" while nothing was, and one saying
"blocked" while something was — and neither is visible from the body. Every scenario below counts
`providerMock.send` and reads the body second.

## 🔴 A third copy of the raw-error echo (#917)

`testEventForAdmin` writes `safeError`'s body out again inline:

```ts
return { ok: false, error: (err instanceof Error ? err.message : String(err)).slice(0, 200) };
```

So a repair applied to `channel-admin.service.ts` alone leaves this endpoint echoing. S5 asserts the
current behaviour so the fix has to reach all three action endpoints, and #917 carries a note saying
where they are.

## AC 5 holds by construction

The sample context is `{[v]: "[v]"}` built from the event's declared variables, and nothing else is
read — not a customer record, not the channel config, not an internal id. S2 asserts the
construction: the rendered message carries `[firstName]`, the provider is handed the channel's real
credential as it must be, and that credential does not appear in what was rendered.

## Scenarios

| #   | Class       | Expect                                                                                                                                                                                                   |
| --- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | happy · pii | 200 — the recipient is the session's; a `to` in the body is 400 (#358)                                                                                                                                   |
| S2  | pii         | 200 — the sample context is placeholders, so no real data reaches the wire                                                                                                                               |
| S3  | conflict    | 200 — a disabled event sends nothing; `blockedBy: "event_disabled"`                                                                                                                                      |
| S4  | conflict    | 200 — a disabled route sends nothing; `blockedBy: "route_disabled"`                                                                                                                                      |
| S4a | happy       | 200 — the user's first route off and another on: the one on is tried; `channelKind` and `audience` name one, `no_route` where there is none like it, 400 for an unknown kind (#358)                      |
| S4b | conflict    | 200 — the third switch: an inactive channel; `blockedBy: "channel_inactive"`                                                                                                                             |
| S4c | happy       | 200 — everything on: EXACTLY one provider call, `blockedBy: null`                                                                                                                                        |
| S4d | happy       | 200 — attempted and failed: one provider call, `ok:false`, `blockedBy:null`                                                                                                                              |
| S5  | pii 🔴      | 200 — a provider failure echoes the raw message (#917)                                                                                                                                                   |
| S6  | happy       | 200 — with no channel configured it reports the reason and sends nothing                                                                                                                                 |
| S7  | round-trip  | 200 — no delivery record and no queued job                                                                                                                                                               |
| S8  | notfound    | 404 — an event key nobody declares                                                                                                                                                                       |
| S9  | forbidden   | 403 — nothing is sent                                                                                                                                                                                    |
| S10 | unauth      | 401 — nothing is sent                                                                                                                                                                                    |
| S11 | happy       | 🔴 An event routed by text goes to the operator's verified phone, no email needed; one not verified is 400 `notification.test_send_phone_unverified` (`test/integration/channel-test-recipient.test.ts`) |
| S12 | happy       | 🔴 a route for `BOTH`, named as `BOTH`, `USER` and `ADMIN`: sent each time (`test/integration/admin-notification-events.test.ts`)                                                                        |
