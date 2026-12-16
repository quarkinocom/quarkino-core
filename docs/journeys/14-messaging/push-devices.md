# Push devices

The browsers and phones on which a person allowed notifications. A push goes to all of a person's devices of the channel that takes it; there is no "send it to this one".

## Who, and what must be true first

- **Signed-in person**, their own devices only.
- For registering: the feature `web_push_notifications` (it stands for phones too). Listing and removing work without it: the rows are data about the person.
- An active push [channel](channels.md) of the right transport, for anything to arrive.
- For a browser: the instance's public push key. No operation hands it out (the only reader of it is the provider): the site must be built with it.

## The map

```mermaid
flowchart LR
  ASK["The site asks the browser"] -->|"allowed"| SUB["Subscription, or the app's token"]
  ASK -->|"denied"| NO["Nothing can be done from here"]
  SUB --> REG["POST /me/push-devices"]
  REG --> ROW["One row per device"]
  ROW -->|"a push is sent"| OK["lastSuccessAt"]
  ROW -->|"the service says gone"| DEL["Row removed, silently"]
  ROW -->|"the person removes it"| DEL
```

## Journeys

### J1. A customer allows notifications in their browser

1. They press "Notify me", **not** on loading the page: a refusal at the browser is hard to undo.
2. The browser's own question; allowed; the site gets endpoint and keys.
3. `POST /me/push-devices` `{endpoint, keys: {p256dh, auth}, label: "Laptop"}` → 201 `{id}`. A phone's app sends `{token, label}` instead.
4. The site repeats step 3 at each visit, and the app whenever its token changes: the same device updates its row.

**Result.** The next event with a push route arrives there.

**If, and else.**

| What is different                                    | Answer                                                          | What the person sees                           | What next                                                                  |
| ---------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------- |
| Feature off                                          | 404 `feature.not_found`                                         | Do not show the button                         | —                                                                          |
| Both forms, neither, a malformed endpoint or token   | 400                                                             | —                                              | —                                                                          |
| Blank after trimming                                 | 400 `notification.push_subscription_invalid`                    | —                                              | —                                                                          |
| The browser is registered to another account         | 403 `notification.push_subscription_not_yours`                  | "Somebody else uses notifications here"        | The other signs in and removes it, or the browser makes a new subscription |
| They signed out and another signs in on this browser | Signing out removes nothing                                     | **The first person's messages keep appearing** | The site must call `DELETE` before signing out                             |
| More than 20 in an hour                              | 429                                                             | —                                              | Register once per visit, not per page                                      |
| No label                                             | Stored as none; a repeat without a label **erases** the old one | "Unnamed"                                      | Send it each time                                                          |
| Label over 120                                       | 400                                                             | —                                              | —                                                                          |
| Second click, two tabs                               | One row                                                         | —                                              | —                                                                          |
| Session ended                                        | 401                                                             | —                                              | Sign in                                                                    |
| Network lost                                         | Repeat: idempotent per endpoint                                 | —                                              | —                                                                          |

**What else changes.** The keys are kept encrypted. Nothing is sent as a greeting. **Order and time.** — **Can it be taken back.** J2.

### J2. A customer tidies their devices

1. `GET /me/push-devices` → label, transport, when registered, when a push last reached it. Never the endpoint or the keys.
2. `DELETE /me/push-devices/{id}` on the old phone → 204.

**Result.** Nothing more goes there.

**If, and else.** Another's, or gone: 404 `notification.push_subscription_not_found`. A second click at the same instant may answer 500 once (the row is read, then deleted). The browser keeps its own permission: the site should end the subscription too. None: "no devices". A device that failed for months stays listed with an old date; only an answer of "gone" removes it. The list does not say which one is **this** browser; the site must remember the id it got.

**What else changes.** Nothing. **Order and time.** Jobs under way may still reach it. **Can it be taken back.** Register again.

### J3. A push comes

1. The worker takes the route's push channel; one transport's devices only. With none there, it is passed over and the next channel is tried.
2. Each device is called. One that answers is enough: `SENT`.
3. A device that is gone is deleted; nobody is told.

**If, and else.** A person with a phone and a browser is told once, through the **first** channel with a device ([push](../../push-notifications.md)). All fail: the failure is classed and tried again. All are gone: the row counts as sent, though nobody was reached. No device at all: `FAILED`, terminal. A browser keeps a message at most a day while it is off.

**What else changes.** `lastSuccessAt`. **Order and time.** — **Can it be taken back.** No.

## Seen as a product

1. **Found:** signing out leaves the registration. On a shared computer the next person sees the first one's order messages. Tie a device to the session that registered it, or remove it on signing out. (No sign-out code touches the table; searched by its name in src.)
2. **Found:** when every device answers "gone", no failure is counted and the delivery is `SENT`: src/services/notifications/providers/push.provider.ts:188 returns without a failure and the check compares failures with all devices. The route's next channel is not tried.
3. **Found:** a repeated registration without `label` clears the label (src/repositories/notifications/notification.repository.ts, `upsertPushSubscription`).
4. The 403 on a shared browser is a dead end for the second person; the site should end the old subscription and make a new one.
5. Registrations are limited by rate and not in number; an account can hold thousands, each a call per message.
6. **Found:** a browser needs the public key to subscribe and no public answer carries it (searched `publicKey` and the key's name in src: the provider alone). Changing the channel's key silently orphans each browser, and the site must be rebuilt.
7. Wanted: "send a test to this device" for the person; "this device" in the list.

## Operations told here

| Operation                      | Journey | Scenario                                                                   |
| ------------------------------ | ------- | -------------------------------------------------------------------------- |
| `GET /me/push-devices`         | J2      | [scenario](../../endpoints/scenarios/profile/GET_me_push_devices.md)       |
| `POST /me/push-devices`        | J1      | [scenario](../../endpoints/scenarios/profile/POST_me_push_devices.md)      |
| `DELETE /me/push-devices/{id}` | J2      | [scenario](../../endpoints/scenarios/profile/DELETE_me_push_devices_id.md) |
