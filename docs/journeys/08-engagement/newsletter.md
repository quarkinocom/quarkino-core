# Newsletter

An address, and whether its owner agreed to be written to. A visitor types it and proves it by a link; a
signed-in person's own address needs no proof; every marketing mail carries a way out. The operator
reads the list, opens one row, exports it, and takes off somebody who asks; they can subscribe nobody. The record behind this is what the whole
instance asks before any marketing message.

## Who, and what must be true first

- **Anybody** subscribes; five times in ten minutes from one place.
- **The owner of the address**, signed in, is believed at once. Being signed in as somebody else counts
  as being nobody.
- **Newsletter owner** in the panel with `newsletter.list` (the capability `newsletter:view` grants it)
  for the list and for one row, `newsletter.export` for the file, a grant of its own, and `newsletter.edit` to take
  somebody off on request (`newsletter:manage` holds all three).
- **The switch `newsletter`.** Off, subscribing, confirming and the panel's operations answer 404. The way
  out, `GET /newsletter/unsubscribe/{token}`, is mounted outside the switch and keeps working, so the
  links in mails already sent still answer.
- **Mail works.** Without it the first step can never be finished.
- **Scope:** the list is the instance's, not an organisation's. An operator who acts for one
  organisation is 403 `newsletter.instance_only`, on every one of them ([D-013](../../decisions/D-013-whose-people-an-operator-sees.md)).

## The map

```mermaid
flowchart TD
  T["Address typed"] --> O{"signed in, and own address"}
  O -->|"yes"| S["Subscribed"]
  O -->|"no, already subscribed"| N["Told pending, no mail"]
  O -->|"no"| P["Pending, link by mail, 7 days"]
  P -->|"link opened in time"| S
  P -->|"link late"| X["Page: expired"]
  S -->|"link in any mail"| U["Unsubscribed, account consent cleared"]
  P -->|"link in any mail"| U
  S -->|"asked an operator"| U
  P -->|"asked an operator"| U
  U -->|"typed again: still unsubscribed, link by mail"| P2["Unsubscribed, link armed"]
  P2 -->|"link opened in time"| S
  S --> M["Marketing mail allowed"]
  U --> NO["Marketing mail refused, soft opt-in too"]
```

## Journeys

### J1. A visitor subscribes in the footer

**Where they are.** At the bottom of any page.

1. Type the address, press → `POST /newsletter/subscribe` with `{email, source: "FOOTER"}` →
   200 `{status: "pending"}`. The page says "look in your mailbox".
2. Open the mail, press the link → `GET /newsletter/confirm/{token}` → 302 to the site's
   `/newsletter/confirmed?status=subscribed`.
3. The site thanks.

**Result.** SUBSCRIBED with the time of proof. From here campaigns and reminders may be sent.

**If, and else.**

| What is different                        | Answer                            | What the person sees                                                             | What they can do next                             |
| ---------------------------------------- | --------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------- |
| The address is already subscribed        | 200 `pending`, no mail            | "Look in your mailbox", for nothing. The answer must not tell who is on the list | Nothing is needed                                 |
| Not an address                           | 400 `REQUEST_VALIDATION`, `email` | Check the spelling                                                               | Type                                              |
| An unknown `source`                      | 400                               | A fault of the site                                                              | —                                                 |
| The sixth try                            | 429                               | Wait                                                                             | Wait                                              |
| The link is older than seven days        | 302 `status=expired`              | Expired; subscribe again                                                         | Subscribe again: a new mail with a new link comes |
| The link was used, replaced, or mistyped | 302 `status=invalid`              | Not valid, also for somebody who is subscribed and pressed twice                 | Nothing is needed, and the page cannot say so     |
| The mail was lost                        | 200 `pending` on a second try     | The same promise, and a second mail; the first link is now dead                  | Press the link of the second mail                 |
| The address had unsubscribed             | 200 `pending`, a mail             | "Look in your mailbox"; the row stays UNSUBSCRIBED with its time                 | Press the link: only then is it SUBSCRIBED again  |
| The feature was switched off meanwhile   | 404                               | A bare error page                                                                | —                                                 |

**What else changes.** A second typing of a pending address replaces the link, clears the time of proof
and sets the `source`; it keeps the way out, so the unsubscribe link of an earlier mail still works. A
typing of an address that objected arms a new link and changes nothing else. Every typing that issues a
link mails it (the delivery key is the address and the new link), so the IP limit of five in ten minutes
is the only thing that stops repeated mail to one address. Confirming links the account with that
address, if one exists and no other row names it, and sets its marketing consent; registering later
also sets the account's consent from the list at that moment.

**Order and time.** Row first, then mail. Two people typing one address: the last link holds.

**Can it be taken back.** By J3.

### J2. A signed-in person agrees at the checkout

**Where they are.** Ticking a box with their own address.

1. `POST /newsletter/subscribe` with `{email, source: "CHECKOUT"}` and the session → 200
   `{status: "subscribed"}`, no mail.

**Result.** SUBSCRIBED, linked to the account, and the account's consent is on
([my home](../02-people/my-home.md) shows it with the preferences).

**If, and else.**

| What is different                  | Answer           | What the person sees                     | What they can do next |
| ---------------------------------- | ---------------- | ---------------------------------------- | --------------------- |
| Another address than the account's | 200 `pending`    | As a visitor                             | J1                    |
| The session has ended              | 200 `pending`    | As a visitor, a mail instead of a tick   | J1                    |
| The account has only a phone       | 200 `pending`    | As a visitor                             | J1                    |
| Had unsubscribed before            | 200 `subscribed` | Subscribed: this is the owner's own word | —                     |

**What else changes.** The stored way out is kept, so the link of an older newsletter mail keeps
working; a row that had none takes a new one. A pending link is cleared.

**Order and time.** The account's consent first, the list second, not in one transaction.

**Can it be taken back.** By J3 or the preferences.

### J3. Leave

**Where they are.** In a mail, pressing "unsubscribe".

1. `GET /newsletter/unsubscribe/{token}` → 302 to `/newsletter/unsubscribed?status=unsubscribed`.

**Result.** UNSUBSCRIBED with the time; an account with that address, linked or not, loses its consent.
The row stays as the proof of the objection. Reminders to customers stop as well.

**If, and else.**

| What is different             | Answer             | What the person sees                        | What they can do next          |
| ----------------------------- | ------------------ | ------------------------------------------- | ------------------------------ |
| Pressed twice                 | 302 `unsubscribed` | The same; the first time stands             | —                              |
| A replaced or wrong link      | 302 `invalid`      | Not valid, and the mails keep coming        | Press the link of a newer mail |
| Their mail system opens links | 302                | Unsubscribed without having pressed         | Subscribe again                |
| The feature is off            | 302 `unsubscribed` | The same: the way out is outside the switch | —                              |

**What else changes.** Transactional mail is not touched. **Order and time.** At once, for every message
not yet sent.

**Can it be taken back.** By subscribing again: one's own account at once, otherwise by a link.

### J4. Read and export the list

**Where they are.** An operator before a campaign.

1. `GET /admin/newsletter/subscribers?consentStatus=SUBSCRIBED&source=CHECKOUT&q=…&page=1` → address,
   state, source, account if any, the times. Sorted by `createdAt` or `email`.
2. `GET /admin/newsletter/subscribers/export` with the same filters → a CSV, oldest first, everything.

**Result.** A file. **Without a filter it contains the people who left**; whoever imports it elsewhere
writes to them.

**If, and else.**

| What is different                 | Answer                               | What the operator sees                      | What they can do next           |
| --------------------------------- | ------------------------------------ | ------------------------------------------- | ------------------------------- |
| It cannot be recorded who took it | 503 `transfer.download_not_recorded` | No file                                     | Try again                       |
| Somebody phones to be removed     | —                                    | The row, by its address                     | Open it and take them off (J6)  |
| A tenant's operator               | 403 `newsletter.instance_only`       | Nothing: the subscribers are the instance's | Ask an operator of the instance |
| A very long list                  | 200                                  | One long answer, written at once            | Filter by date                  |

**What else changes.** The export is audited with its filters and the number of rows; the list is not.

**Order and time.** As it stands now. **Can it be taken back.** The file is out.

### J5. Open one subscriber

**Where they are.** In the list of J4, on one row, or following a link to it from somewhere else in
the panel.

1. `GET /admin/newsletter/subscribers/{id}` (`newsletter.list`) → 200 with the row as the list shows
   it: `id`, `email`, `source`, `consentStatus`, `userId` and `user` (the account's name, or a
   "deleted" marker when the account is gone), `confirmedAt`, `unsubscribedAt`, `createdAt`. Never
   a token.

**Result.** Nothing changes. The operator sees the state of one address and when it was proved or
withdrawn. The route is marked experimental in the document.

**If, and else.**

| What is different             | Answer                                | What the operator sees                      | What they can do next           |
| ----------------------------- | ------------------------------------- | ------------------------------------------- | ------------------------------- |
| Unknown id                    | 404 `newsletter.subscriber_not_found` | Not there                                   | Back to the list                |
| Without `newsletter.list`     | 403                                   | Not allowed                                 | Ask for the permission          |
| A tenant's operator           | 403 `newsletter.instance_only`        | Nothing: the subscribers are the instance's | Ask an operator of the instance |
| The person asks to be removed | —                                     | The row                                     | Take them off (J6)              |
| The switch is off             | 404                                   | Not there                                   | —                               |

**What else changes.** Nothing: a read of one row is not audited, as the list is not.

**Order and time.** As it stands at the moment of the read; a confirmation or a leave a second later
is not seen until the row is read again.

**Can it be taken back.** Nothing to take back.

### J6. Take somebody off who asks for it

**Where they are.** On one subscriber (J5), with the person on the phone or their letter at hand.

1. Press "Unsubscribe", say why → `POST /admin/newsletter/subscribers/{id}/unsubscribe` `{reason}`
   (`newsletter.edit`, 3 to 500 characters) → 200 with the row, `consentStatus: UNSUBSCRIBED` and
   `unsubscribedAt`.

**Result.** The end state of their own link (J3), whether they had confirmed or not: no marketing message
goes to the address, and an account that holds it no longer consents.

**If, and else.**

| What is different                       | Answer                                                               | What the operator sees                         | What they can do next             |
| --------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------- |
| They had already left                   | 200, the row as it is; the first time stands, and nothing is audited | Already unsubscribed                           | —                                 |
| No reason, a blank one, any other field | 400                                                                  | The reason is owed                             | Write it                          |
| Unknown id                              | 404 `newsletter.subscriber_not_found`                                | Not there                                      | Back to the list                  |
| Without `newsletter.edit`               | 403                                                                  | No button                                      | Ask for the permission            |
| A tenant's operator                     | 403 `newsletter.instance_only`                                       | Nothing                                        | Ask an operator of the instance   |
| The switch is off                       | 404                                                                  | Not there                                      | The person's own link still works |
| They want to be on the list again       | No operation                                                         | No button, by design: only the person consents | They subscribe (J1, J2)           |

**What else changes.** Audit `newsletter_subscriber.unsubscribe`, with who did it and the reason. The person
is sent nothing. The links in mails already sent keep answering.

**Order and time.** At once, for every message not yet sent; two presses at once leave one time and one record.

**Can it be taken back.** Not by the operator. The person subscribes again.

## Seen as a product

1. **Fixed (F-223):** every link issued is mailed. The delivery key is the address plus a hash of the
   new token, so subscribing again after an expired link or a lost mail sends a new mail (the earlier
   link is replaced, as before). Only a delivery the queue refused is repeated under one key.
   [src/modules/engagement/newsletter/services/newsletter.service.ts; test/endpoint/newsletter/newsletter.test.ts]
2. **Fixed (F-060):** subscribing again with an address that objected leaves it UNSUBSCRIBED with its time; only following the mailed link puts it back (`armResubscribeConfirmation` in src/modules/engagement/newsletter/services/newsletter.service.ts).
3. **Fixed (F-087):** subscribing again, as a stranger or as the owner, keeps the stored way out. The
   unsubscribe link of an earlier confirmation mail still works; the new mail carries the signed link
   that names the subscriber. [newsletter-subscriber.repository.ts; newsletter.service.ts]
4. **Fixed (F-086):** `confirmSubscription` in src/modules/engagement/newsletter/services/newsletter.service.ts gives the consent to the account that holds the address (`setMarketingConsent`).
5. **Fixed (F-061):** `GET /admin/newsletter/subscribers/export` is guarded by `newsletter.export`, the list by `newsletter.list`, which the capability `newsletter:view` grants without the export; no system role holds `newsletter:view` by default (src/modules/engagement/newsletter/routes/admin-newsletter.routes.ts, `src/services/authz/legacy-aliases.ts`).
6. **Fixed (F-443):** the way out is its own plugin mounted with no feature, so with the newsletter
   switched off `GET /newsletter/unsubscribe/{token}` still answers; subscribe and confirm stay behind the
   switch, and the method is still a GET (`src/modules/engagement/newsletter/routes/newsletter-unsubscribe.routes.ts`, `src/modules/engagement/module.ts`).
7. Both links act on a plain GET. Mail scanners open links: they confirm people who never did, and remove
   people who wanted to stay. A page with one button, or the one-click header for leaving, is the cure.
8. **Fixed:** the list is the instance's, and a tenant's operator is 403 `newsletter.instance_only` on all three routes (`src/modules/engagement/newsletter/routes/admin-newsletter.routes.ts`).
9. An operator takes somebody off on request (J6). The panel still needs: the default filter "subscribed" on export, the proof's history.
10. Descriptions and scenario texts still tell of an existing account being subscribed at once, which is
    no longer so.

## Operations told here

| Operation                                             | Journey | Scenario document                                                                                             |
| ----------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------- |
| `POST /newsletter/subscribe`                          | J1, J2  | [scenario](../../endpoints/scenarios/newsletter/POST_newsletter_subscribe.md)                                 |
| `GET /newsletter/confirm/{token}`                     | J1      | [scenario](../../endpoints/scenarios/newsletter/GET_newsletter_confirm_token.md)                              |
| `GET /newsletter/unsubscribe/{token}`                 | J3      | [scenario](../../endpoints/scenarios/newsletter/GET_newsletter_unsubscribe_token.md)                          |
| `GET /admin/newsletter/subscribers`                   | J4      | [scenario](../../endpoints/scenarios/admin-observability/GET_admin_newsletter_subscribers.md)                 |
| `GET /admin/newsletter/subscribers/export`            | J4      | [scenario](../../endpoints/scenarios/admin-observability/GET_admin_newsletter_subscribers_export.md)          |
| `GET /admin/newsletter/subscribers/{id}`              | J5      | [scenario](../../endpoints/scenarios/admin-observability/GET_admin_newsletter_subscribers_id.md)              |
| `POST /admin/newsletter/subscribers/{id}/unsubscribe` | J6      | [scenario](../../endpoints/scenarios/admin-observability/POST_admin_newsletter_subscribers_id_unsubscribe.md) |
