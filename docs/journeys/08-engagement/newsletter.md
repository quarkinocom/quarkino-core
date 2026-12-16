# Newsletter

An address, and whether its owner agreed to be written to. A visitor types it and proves it by a link; a
signed-in person's own address needs no proof; every marketing mail carries a way out. The operator
reads and exports the list and can change nothing in it. The record behind this is what the whole
instance asks before any marketing message.

## Who, and what must be true first

- **Anybody** subscribes; five times in ten minutes from one place.
- **The owner of the address**, signed in, is believed at once. Being signed in as somebody else counts
  as being nobody.
- **Newsletter owner** in the panel with `newsletter.list`, for the list and for the file alike.
- **The switch `newsletter`.** Off, all five answer 404, the links in mails already sent included.
- **Mail works.** Without it the first step can never be finished.
- **Scope:** the list is the instance's, not an organisation's.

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
  U -->|"typed again"| P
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

| What is different                        | Answer                            | What the person sees                                                             | What they can do next                                                      |
| ---------------------------------------- | --------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| The address is already subscribed        | 200 `pending`, no mail            | "Look in your mailbox", for nothing. The answer must not tell who is on the list | Nothing is needed                                                          |
| Not an address                           | 400 `REQUEST_VALIDATION`, `email` | Check the spelling                                                               | Type                                                                       |
| An unknown `source`                      | 400                               | A fault of the site                                                              | —                                                                          |
| The sixth try                            | 429                               | Wait                                                                             | Wait                                                                       |
| The link is older than seven days        | 302 `status=expired`              | Expired; subscribe again                                                         | Subscribe again: accepted, and **no mail comes** (**dead end**, see below) |
| The link was used, replaced, or mistyped | 302 `status=invalid`              | Not valid, also for somebody who is subscribed and pressed twice                 | Nothing is needed, and the page cannot say so                              |
| The mail was lost                        | 200 `pending` on a second try     | The same promise, no second mail, and the first link is now dead                 | Nothing (**dead end**)                                                     |
| The feature was switched off meanwhile   | 404                               | A bare error page                                                                | —                                                                          |

**What else changes.** A second typing replaces the link, the way out, the time of proof, the time of
leaving and the `source`. Confirming does not touch an account with the same address; registering
later does: the account's consent is set from the list at that moment.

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

**What else changes.** The stored way out is replaced, so the link of an older newsletter mail stops
working; the links that the engine signs keep working.

**Order and time.** The account's consent first, the list second, not in one transaction.

**Can it be taken back.** By J3 or the preferences.

### J3. Leave

**Where they are.** In a mail, pressing "unsubscribe".

1. `GET /newsletter/unsubscribe/{token}` → 302 to `/newsletter/unsubscribed?status=unsubscribed`.

**Result.** UNSUBSCRIBED with the time; an account with that address, linked or not, loses its consent.
The row stays as the proof of the objection. Reminders to customers stop as well.

**If, and else.**

| What is different             | Answer             | What the person sees                 | What they can do next            |
| ----------------------------- | ------------------ | ------------------------------------ | -------------------------------- |
| Pressed twice                 | 302 `unsubscribed` | The same; the first time stands      | —                                |
| A replaced or wrong link      | 302 `invalid`      | Not valid, and the mails keep coming | Press the link of a newer mail   |
| Their mail system opens links | 302                | Unsubscribed without having pressed  | Subscribe again                  |
| The feature is off            | 404                | A way out that does not exist        | Write to somebody (**dead end**) |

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

| What is different             | Answer | What the operator sees           | What they can do next                                                         |
| ----------------------------- | ------ | -------------------------------- | ----------------------------------------------------------------------------- |
| Somebody phones to be removed | —      | No button                        | Ask them to press the link of a mail (**dead end** without one; known gap D7) |
| A tenant's operator           | 200    | Every organisation's subscribers | —                                                                             |
| A very long list              | 200    | One long answer, written at once | Filter by date                                                                |

**What else changes.** The export is audited with its filters and the number of rows; the list is not.

**Order and time.** As it stands now. **Can it be taken back.** The file is out.

## Seen as a product

1. **Found:** the confirmation mail can be sent once per address and language in 90 days. Its key is the
   address alone; an equal key is skipped silently; the rows that hold the keys live 90 days. So after
   an expired link, a lost mail or an unsubscription, subscribing again answers "pending", **kills the
   earlier link** and sends nothing: that visitor cannot subscribe. Only a delivery that the queue
   refused may be repeated. The tests replace the sender by a stub, so they see a call and not a mail.
   [src/modules/engagement/newsletter/services/newsletter.service.ts:125;
   src/services/notifications/notify.ts:1024; src/services/retention/policy.ts:208;
   test/endpoint/newsletter/newsletter.test.ts:10] Checked by reading the whole path; not run.
2. **Found:** anybody can undo somebody's objection by typing the address. UNSUBSCRIBED becomes PENDING
   and the time of leaving is erased; only UNSUBSCRIBED counts as an objection, so reminders to a
   customer are allowed again and the proof is gone.
   [src/modules/engagement/newsletter/repositories/newsletter-subscriber.repository.ts:116–123;
   src/modules/engagement/newsletter/services/consent-record.ts:109; src/services/notifications/consent.ts:91] Checked.
3. **Found:** the same typing replaces the stored way out, so the older stored-token link of
   earlier mails answers "invalid" while the person keeps receiving. Links in mails sent on consent are
   signed by subscriber id and still work. The owner's own subscription does it too, against the
   comment three lines above it that promises to keep the link.
   [newsletter-subscriber.repository.ts:120 and :174–181] Checked.
4. **Found:** confirming does not give the consent to an account that has this address, nor link it, where
   unsubscribing looks the account up. The list says yes and the account says no.
   [src/modules/engagement/newsletter/services/newsletter.service.ts:140 against :174] Checked.
5. **Found:** the file is opened by `newsletter.list`; the action `newsletter.export` exists and guards
   nothing. [src/modules/engagement/newsletter/routes, both operations] Checked by search.
6. **Found:** switching the feature off kills the unsubscribe link of mails already delivered.
   [src/modules/engagement/module.ts, the gate on `/newsletter`] Read.
7. Both links act on a plain GET. Mail scanners open links: they confirm people who never did, and remove
   people who wanted to stay. A page with one button, or the one-click header for leaving, is the cure.
8. The instance's list is shown to every tenant's operator. Is the newsletter the instance's or the shop's?
9. The panel needs: unsubscribe on request, the default filter "subscribed" on export, the proof's history.
10. Descriptions and scenario texts still tell of an existing account being subscribed at once, which is
    no longer so.

## Operations told here

| Operation                                  | Journey | Scenario document                                                                                    |
| ------------------------------------------ | ------- | ---------------------------------------------------------------------------------------------------- |
| `POST /newsletter/subscribe`               | J1, J2  | [scenario](../../endpoints/scenarios/newsletter/POST_newsletter_subscribe.md)                        |
| `GET /newsletter/confirm/{token}`          | J1      | [scenario](../../endpoints/scenarios/newsletter/GET_newsletter_confirm_token.md)                     |
| `GET /newsletter/unsubscribe/{token}`      | J3      | [scenario](../../endpoints/scenarios/newsletter/GET_newsletter_unsubscribe_token.md)                 |
| `GET /admin/newsletter/subscribers`        | J4      | [scenario](../../endpoints/scenarios/admin-observability/GET_admin_newsletter_subscribers.md)        |
| `GET /admin/newsletter/subscribers/export` | J4      | [scenario](../../endpoints/scenarios/admin-observability/GET_admin_newsletter_subscribers_export.md) |
