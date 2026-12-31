# Outbound webhooks: what a receiver is sent

An instance can tell another server about the facts it states: an order placed, an entry published,
an account registered. An operator subscribes a URL to some of the instance's domain events, and
each time one of them happens the instance posts it to that URL, signed, and keeps posting it until
the receiver answers or about three days have passed (#1246, the design in
`docs/milestones/1246-outbound-webhooks.md`).

This page is for whoever writes the **receiver**. The operator's side is at the end.

## The request

```http
POST /your/path HTTP/1.1
Content-Type: application/json
webhook-id: 0c7f3e2a-5b1d-4f0e-9a43-6d2b8f1c7e90
webhook-timestamp: 1792040400
webhook-signature: v1,<the base64 HMAC-SHA256 of the signed content>

{"type":"commerce.order.placed","timestamp":"2026-10-14T09:00:00.000Z","data":{"orderId":"…","organizationId":"…"}}
```

The wire format is [Standard Webhooks](https://www.standardwebhooks.com/), v1. Its verification
libraries, in most languages, verify these requests as they are, with the subscription's secret.

| Part                | What it is                                                                                                                                          |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `webhook-id`        | The **event's** id. The same on every attempt, on an operator's re-send, and to every subscription that receives the event. Dedupe on it.           |
| `webhook-timestamp` | Unix seconds when **this attempt** was signed. New on every attempt.                                                                                |
| `webhook-signature` | `v1,` and the base64 HMAC-SHA256 of the signed content. Two of them, separated by a space, while a rotated secret's overlap lasts (see _Rotation_). |
| `type`              | The event's key.                                                                                                                                    |
| `timestamp`         | When the event happened. The same on every attempt.                                                                                                 |
| `data`              | The event's payload: ids and the minimum fields, never a person's record or a credential. Call back with credentials of your own for anything more. |

What each event's `data` holds is published two ways, from one list: `GET /admin/webhooks/events`
answers it to an operator, and the API document (`docs/endpoints/openapi.json`) carries it in its
own `webhooks`, one entry per event, with the headers and the envelope above. A payload is contract
from the release its event is first sent in (`since`): a field gone, or no longer always sent, is a
breaking change, held by `spec:diff` as a response is. An event not marked `stable` may still change
in a minor release; today every event is experimental (`docs/api-versioning.md`).

## The events a storefront rebuilds on

A shop's front end that keeps rendered pages needs to know when one of them moved. These events say
which page did, so the receiver can rebuild it without asking the API which entry an id is (no
public read turns an id into a slug: it would let anybody walk the ids). An event about an
organisation's record names the organisation: a subscription receives every organisation's events,
so a receiver that serves one shop filters on `organizationId`. Each is stated in the transaction that makes it true, so it exists
exactly when its data committed; a campaign's start and end, and a unit's availability, are stated by the worker within
a minute.

| Event                         | `data`                                                                                                                                                         | When                                                                                                                                                                                                                                                                                          |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `content.entry.published`     | `entryId`, `organizationId`, `republished`, `typeKey`, `slug`, `entryLocale`                                                                                   | An entry is published, by an editor or its schedule. The address fields are always sent now, and optional in the schema: a re-send carries the payload stored when the delivery was first made.                                                                                               |
| `content.entry.unpublished`   | `entryId`, `organizationId`, `typeKey`, `slug`, `entryLocale`                                                                                                  | A published entry goes back to draft, by an editor or its schedule. Not for a draft unpublished again.                                                                                                                                                                                        |
| `content.entry.updated`       | the same, and `previousSlug` when the save changed the slug                                                                                                    | An editor saves an entry that is published, or was until that save. A draft's saves are not told.                                                                                                                                                                                             |
| `content.entry.deleted`       | `entryId`, `organizationId`, `typeKey`, `slug`, `entryLocale`                                                                                                  | A published entry is moved to the trash. A trashed draft is not told; a restore brings it back as a draft, and states nothing.                                                                                                                                                                |
| `content.collection.changed`  | `collectionId`, `key`, `organizationId`, `change` (`created`, `updated`, `deleted`, `items`)                                                                   | A hand-picked collection is made, renamed or deleted, or a member is added, removed or moved. A member's own edits are its entry's events.                                                                                                                                                    |
| `content.taxonomy.changed`    | `taxonomyId`, `key`, `change` (`created`, `updated`, `deleted`, `reordered`)                                                                                   | A taxonomy is made, changed or deleted, or its terms are put in a new order.                                                                                                                                                                                                                  |
| `content.term.changed`        | `termId`, `taxonomyKey`, `slug`, `previousSlug` when it changed, `change` (`created`, `updated`, `deleted`)                                                    | A term is made, edited, moved under another parent, or deleted (with its subtree).                                                                                                                                                                                                            |
| `content.menu.changed`        | `menuId`, `slug`, `change` (`created`, `updated`, `deleted`, `items`)                                                                                          | A menu is made, changed or deleted, or one of its links is added, changed, moved, removed or reordered.                                                                                                                                                                                       |
| `engagement.review.moderated` | `postId`, `entryId`, `organizationId`, `status` (`PENDING`, `APPROVED`, `REJECTED`, `SPAM`), and `typeKey`, `slug`, `entryLocale` while the entry is published | A review's status moves: a moderator's decision, or the community's reports putting it back on hold. A decision that leaves the status as it was states nothing; a comment states nothing. A review of a draft or a trashed entry is told without the address: it has no page.                |
| `commerce.campaign.changed`   | `campaignId`, `key`, `scope`, `isActive`, `startsAt` and `endsAt` when set, `change` (`created`, `updated`, `deleted`)                                         | An operator makes, changes or deletes a campaign.                                                                                                                                                                                                                                             |
| `kernel.setting.changed`      | `key`, `group`, and `organizationId` when an organisation's override moved                                                                                     | A setting `GET /settings/` serves changes, at the instance or as one organisation's override (written or removed). Never a secret or a private key, and never the value: read it back.                                                                                                        |
| `kernel.asset.changed`        | `assetId`, `organizationId`, `kind` (`IMAGE`, `VIDEO`, `SVG`, `RAW`), `change` (`updated`, `deleted`)                                                          | A public file of the library has its focal point, alt text, title, caption or a video's poster changed, or is deleted. Not for a private file, an upload, a move to another folder, or the scheduled purge of files nothing uses. Another picture chosen for a page is that page's own event. |
| `kernel.assets.rebuilt`       | `policyKey`                                                                                                                                                    | The sizes of an upload policy's public pictures were made again (`regenerate`): once, when the pass is over, and only when it made something. Any page of any organisation may show one: drop every page kept.                                                                                |

**`commerce.campaign.started`** and **`commerce.campaign.ended`** carry `campaignId`, `key`, `scope`, and `startsAt` and
`endsAt` when set. They say that a campaign began to run or stopped, once each time: by its window, within a minute of
the edge; or by an operator who made, moved, switched off or deleted it, with that change. A new end given to a campaign
that keeps running is `changed` alone. A window that opened and closed while the worker was down is told late, both edges.

**`commerce.unit.availabilityChanged`** carries `entryId`, `organizationId`, `typeKey`, `slug`, `entryLocale` and `units`:
the units whose offer changed, each `{productUnitId, availability}`, where `availability` is `in_stock`, `reserved`,
`sold` or `retired` (no longer on sale) and `productUnitId` is a variant's `id` on the product's page. Never a quantity.
It is stated within a minute of the change, one event for each published language of the product, whatever wrote the
stock: a sale, a hold, a delivery, a stocktake, an import, a threshold. Only what differs from before is told: a piece
held and released within the minute is not, so a product is told of once a minute at most. A sale season opening or
closing is not told: the dates are on the page. Why both work so: [D-016](decisions/D-016-events-no-write-states.md).

**`commerce.price.changed`** carries `entryId`, `organizationId`, `slug` and `currencies` (each
currency whose price moved, once, sorted), and never an amount: the receiver reads the price it shows
from the catalogue. It is stated when a product's own price, a unit's or a price list's row is saved
or removed on its own, from the panel or by a price import, in the transaction of the write. Writes of
one product fold into its event while the event waits to be sent: a file that reprices a product in
five currencies is one event naming the five, whether the import commits once or row by row. A write
after the event left starts a new one. A product made with its prices (a duplicate) is told by its
entry's events, not this one.

**A picture is named by its id, not by the pages that show it.** `kernel.asset.changed` cannot say which: a receiver that
does not remember which pages it drew the picture on refreshes those that show pictures. The former addresses go on
answering, so a page that is refreshed late shows an old crop and never a broken picture.

**The instance's own records name no organisation.** Taxonomies, terms, menus and campaigns are
shared by every organisation, so `content.taxonomy.changed`, `content.term.changed`,
`content.menu.changed` and the three `commerce.campaign` events carry no `organizationId`, and a receiver that
serves one shop takes them all.

Not stated: the sitemap's rebuild (not to be built). The frontend revalidation hook (`revalidate_webhook_url`) still calls on a price saved
or deleted, as before.

The reference-data sync (`quarkino data:sync`, and the one an install or upgrade runs) states no
events: a sync comes with an upgrade, and a storefront rebuilds with it.

## Verifying a request

The secret is `whsec_` and the base64 of 32 random bytes. The key is the bytes, not the string.

1. Read the body **as bytes, before any JSON parser touches it**. A re-serialised body does not
   verify.
2. Refuse a `webhook-timestamp` more than five minutes from your clock, either way. It is a replay,
   or your clock is wrong.
3. Sign `"<webhook-id>.<webhook-timestamp>.<body>"` with HMAC-SHA256 keyed by the secret's bytes,
   and base64 the result.
4. Accept the request when it equals **any one** of the space-separated `v1,` signatures, compared
   in constant time.
5. Dedupe on `webhook-id`: the same event can arrive more than once, by a retry whose answer was lost
   or by an operator's re-send.

In Node, with nothing but `node:crypto`:

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

export function verify(secret: string, headers: Record<string, string>, body: string): boolean {
  const id = headers["webhook-id"];
  const timestamp = Number(headers["webhook-timestamp"]);
  if (!id || !Number.isInteger(timestamp)) return false;
  if (Math.abs(Date.now() / 1000 - timestamp) > 300) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest();
  return (headers["webhook-signature"] ?? "").split(" ").some((signature) => {
    const [version, value] = signature.split(",");
    if (version !== "v1" || !value) return false;
    const given = Buffer.from(value, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}
```

The instance checks its own signer against the specification's published test vector
(`src/services/webhooks/signing.test.ts`).

## Answering

- **Answer 2xx, within 15 seconds, and do the work after.** Anything slower is a timeout, and a
  timeout is a failure.
- **Anything else is a failure**: a 4xx, a 5xx, a 3xx (a redirect is never followed: a signed body
  is not chased to another address; change the subscription's URL instead), a refused connection.
- **410 Gone** says the endpoint is gone for good. The delivery is not tried again, and the
  subscription is switched off.
- **429 or 503 with `Retry-After`** (seconds or an HTTP date) is honoured: the next attempt waits at
  least that long, and never more than a day.

The response body is never read past a small drain, and never kept: a status code and the first
line of what went wrong are all the instance records of an answer.

## Retries

Ten attempts. After a failure the next waits, each wait moved by up to a tenth either way so that a
receiver coming back is not met by every instance at once:

| After attempt | Wait       |
| ------------- | ---------- |
| 1             | 5 seconds  |
| 2             | 5 minutes  |
| 3             | 30 minutes |
| 4             | 2 hours    |
| 5             | 5 hours    |
| 6             | 10 hours   |
| 7             | 14 hours   |
| 8             | 20 hours   |
| 9             | 24 hours   |

About three days in all. After the tenth failure the delivery is `FAILED` and is not tried again
unless an operator re-sends it.

**A subscription that answers nothing but failures for three days is switched off**
(`disabledReason: "failing"`), and the instance's operators are told
(`webhook_subscription.disabled`). Its deliveries still to be tried are closed as failed, unsent. It
stays off until an operator switches it on again, which starts the three days anew.

## Rotation

An operator can rotate a subscription's secret. The new secret is shown to the operator once. For
the next 24 hours every request carries **two signatures**, one by the new secret and one by the
old, so the receiver can move to the new secret at its own pace without a request it cannot verify.
After the overlap, only the new one signs. An operator who believes the old secret leaked can end
the overlap at once.

## The test event

An operator can send a subscription `webhook.test`, whose `data` is `{ "subscriptionId": "…" }`.
Nobody subscribes to it. It is signed and retried like any other, with a `webhook-id` of its own.
Answer it 2xx and do nothing else.

## Where requests come from, and where they cannot go

A subscription's URL is `https:`, carries no credentials, and names a public host. The instance
refuses a private, loopback, link-local or local name when the URL is saved, and judges the address
again on every send, inside the connection's own lookup, so a name that later resolves to a private
address is still refused. Such a refusal is not retried.

## The operator's side

Everything is under `/admin/webhooks`, behind the feature `webhooks` (off by default: 404 while it
is off) and the capability `webhooks:manage`, which the developer and super-admin roles hold. Every
write asks for a fresh step-up. A subscription receives every organisation's events, so only an
operator acting for the instance (in the root organisation, or holding the permission `:all_orgs`)
is served; anyone else is 403 `webhook.subscriptions_are_the_instances`.

| Route                                                      | What it does                                                                   |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `GET`, `POST /admin/webhooks/`                             | List the subscriptions; subscribe a URL to events (answers its secret, once).  |
| `GET`, `PATCH`, `DELETE /admin/webhooks/{id}`              | Read one; change its URL, events, description or whether it is on; delete it.  |
| `GET /admin/webhooks/{id}/deliveries`                      | What was sent to it and what each attempt was answered, newest first.          |
| `POST /admin/webhooks/{id}/deliveries/{deliveryId}/resend` | Send a delivered or failed delivery again: the same event, a new round of ten. |
| `POST /admin/webhooks/{id}/rotate-secret`                  | A new secret, answered once; the old one signs beside it for 24 hours.         |
| `POST /admin/webhooks/{id}/test`                           | Send it `webhook.test`.                                                        |
| `GET /admin/webhooks/events`                               | The events it can be subscribed to, each with its payload's schema.            |

A secret is in the answer that made it or rotated it and nowhere else: the instance keeps it sealed
in the secret box and never shows it again. The audit log names a receiver by its host, never its
URL, which may carry the receiver's own token.

The log of deliveries is kept 30 days from when each was made (the retention job
`webhook_deliveries`, never less than four days, past the three a delivery is retried for).
