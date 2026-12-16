---
id: GET /me/push-devices
auth: user
feature: "—"
test: test/endpoint/account/push-devices.test.ts
dependsOn:
  - POST /me/push-devices
settings: []
i18n: n/a
notes: "🔴 Never returns the endpoint or either key — together they ARE the ability to push."
---

# GET /me/push-devices — scenarios

- **Tier:** 2 · **Auth:** user
- **Depends on:** `POST /me/push-devices`
- **Test:** `test/endpoint/account/push-devices.test.ts`

## 🔴 What is deliberately not in the response (issue AC 5)

A browser's push subscription is three things: an **endpoint** URL minted by the push service, and
two **keys** (`p256dh`, `auth`). Together they are not a description of a device — they are the
**capability to send it messages**, usable by anyone holding them, from anywhere.

So the list returns a label and two dates. `listPushDevices` maps the row to `id`, `label`,
`createdAt`, `lastSuccessAt` and nothing else, and the keys are secret-boxed at rest
(`encryptSecret`) rather than merely omitted from a projection.

The assertion is written over the **whole serialised body**, not key by key: a leak that arrives as a
nested field or a renamed one would pass a key-by-key check, and the point is that the values must
not appear at all.

## The dates are the useful part

`createdAt` says when this browser was registered and `lastSuccessAt` when it last actually received
something. A device with an old `lastSuccessAt` is one whose subscription the browser has probably
revoked — which is what a person is looking for when they open this list to prune it.

| #   | Given / When                                              | Then                                                                            | Class     |
| --- | --------------------------------------------------------- | ------------------------------------------------------------------------------- | --------- |
| S1  | two registered browsers                                   | 200; both, each with `id`, `label` and `createdAt`                              | happy     |
| S2  | 🔴 a device registered with a real endpoint and both keys | the endpoint and **both key values are absent from the entire serialised body** | pii       |
| S3  | a device never pushed to                                  | `lastSuccessAt: null` — distinguishable from a device pushed to long ago        | happy     |
| S4  | 🔴 user B lists while user A has devices                  | B sees only B's; A's device ids appear nowhere                                  | ownership |
| S5  | an account with no devices                                | 200 `{ devices: [] }`                                                           | list      |
| S6  | no cookie, then a garbage token                           | 401 both times                                                                  | unauth    |

**Not applicable:** `validation` (no body, no query), `round-trip` (read-only), `forbidden`,
`conflict`, `notfound`, `locale`, `feature-gate`, `ratelimit` (app default; the WRITE is the one
with its own ceiling).
