# Push notifications: browsers and phone apps

Who reads this: an operator connecting push, the author of a client that registers a device, and
whoever adds another push provider.

## Two providers of one kind

The `push` kind addresses a person's **devices**, not an address: one notification goes to every
device that person registered. Two providers ship:

| Channel type | Reaches                                   | A device is                                |
| ------------ | ----------------------------------------- | ------------------------------------------ |
| `WEB_PUSH`   | browsers, over VAPID                      | a subscription: an endpoint and two keys   |
| `PUSH_FCM`   | phone apps, over Firebase Cloud Messaging | the app's registration token on that phone |

Both are gated by the feature `web_push_notifications`, which is the push kind's switch whatever
its key says.

## Registering a device

`POST /me/push-devices` takes one of two bodies, never both:

- a browser: `{ "endpoint": "https://…", "keys": { "p256dh": "…", "auth": "…" }, "label"? }`
- a phone's app: `{ "token": "<the registration token from the push SDK>", "label"? }`

Registering the same endpoint or token again updates the row. One already registered to another
account is refused (403), never reassigned. `GET /me/push-devices` lists a person's devices with
their `transport` (`webpush` or `fcm`), and never the endpoint, the keys or the token.
`DELETE /me/push-devices/{id}` removes one. An app registers its token after sign-in and again
whenever the SDK hands it a new one, and removes its device at sign-out.

## A route with both

A route is tried in order and ends at the first channel that sends. A push channel that has none of
the person's devices is **passed over**: recorded on the attempt chain as refused, counted against
nobody, and the next channel is tried. So a person with a phone and no browser is reached through
the phone's channel wherever it stands on the route.

A person with both is told once, through the first channel that reaches one of their devices. Put
the channel you want to win first. With no device anywhere the delivery is failed and terminal, as
it was.

## Setting up Firebase Cloud Messaging

1. In the Firebase console, open the project the app belongs to, then _Project settings_ >
   _Service accounts_, and generate a private key. It downloads a JSON file.
2. `POST /admin/notifications/channels/` with `type: "PUSH_FCM"` and, from that file,
   `config: { projectId: <project_id>, clientEmail: <client_email>, privateKey: <private_key> }`.
   The private key is stored encrypted and never returned. It may be pasted as it is in the file.
3. `POST /admin/notifications/channels/{id}/verify`: asks Google for an access token, which sends
   nothing and proves the key.

What is used of the API (HTTP v1, read 2026-10-12): the service account signs an assertion and
exchanges it at `https://oauth2.googleapis.com/token` for an access token, held in memory until a
minute before it lapses; each message is one
`POST https://fcm.googleapis.com/v1/projects/{project}/messages:send` to one registration token,
with the notification's title and body and its data as a map of strings.

| The service answers                         | What happens                                                |
| ------------------------------------------- | ----------------------------------------------------------- |
| 200                                         | sent; the device's `lastSuccessAt` is stamped               |
| 404 `UNREGISTERED`                          | the app is gone from that phone: the device row is deleted  |
| 401 or 403 (a refused key, a wrong project) | the route's next channel is tried; **no device is deleted** |
| 429 or 5xx                                  | the next channel                                            |
| any other 4xx                               | final for that device                                       |
| no answer                                   | retried on the same channel                                 |

One phone answering is a delivered notification. A failure carries the HTTP status and Firebase's
own error code, and nothing else of its body. Delivery to the handset is not reported back.

The instance needs outbound HTTPS to `oauth2.googleapis.com` and `fcm.googleapis.com`. Where the
network it runs in cannot reach them, the verify step fails and says so.

Not verified against a real Firebase project.

## Folding notifications: the collapse key

A producer that sends many notifications about one thing (replies in one conversation) passes
`notify(event, context, { collapseKey })`. A newer notification with the same key replaces the
older one on the device, so ten replies are one notification and not ten; FCM also drops an older
one it is still holding for an offline Android phone. Without a key every notification stands on its own, as before.

| Provider   | Where the key goes                                                           |
| ---------- | ---------------------------------------------------------------------------- |
| `PUSH_FCM` | `android.collapse_key`, and `apns.headers["apns-collapse-id"]` for an iPhone |
| `WEB_PUSH` | `tag` in the payload, beside `title`, `body` and `data`                      |

A browser does nothing with a `tag` by itself: the page's service worker reads the payload and
passes `tag` to `showNotification`, as it passes the title. A key is at most 64 characters of
`[A-Za-z0-9._:-]` (APNs takes 64 bytes); one outside that is dropped with a warning and the
notification is sent without it. A digest is one notification already and carries no key.

## Adding a push provider

A `NotificationChannelProvider` of `kind: "push"` and `renderContract: "push"`, with its own
`transport` value on the device rows it sends to. It implements `reaches(userId)`, answering
whether the person has a device of that transport, so that it is passed over and not failed for a
person it cannot reach. Copy `src/services/notifications/providers/push-fcm.provider.ts`.

It is contributed like every channel provider (M81 T81.15): `defineChannelProvider`, listed under
`notificationChannelProviders` by the unit that brings it. A module's provider needs no edit to the
kernel. [`notification-channel-providers.md`](notification-channel-providers.md) is the guide, and
says what a provider of the `chat` kind adds to this.
