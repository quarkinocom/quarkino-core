# Preferences and the way out

What a person agrees to hear: per group of messages and per channel, at once or gathered. And the one click, without signing in, that ends marketing.

## Who, and what must be true first

- **Signed-in person** for the settings page. **Anybody with the link** for the way out; the token is signed, names an account, and never expires.
- Groups are the code's. Three are mandatory: account security, money, essential delivery. One is marketing. Operators' groups are not shown: those go to the desk's addresses, not to a person.

| Group                                                                                                     | Can be switched off   | Can be gathered |
| --------------------------------------------------------------------------------------------------------- | --------------------- | --------------- |
| `account_security`, `money`, `essential_delivery`                                                         | No, with a reason     | No              |
| `order_lifecycle`, `community`, `stock_and_holds`, `watchlist`                                            | Yes                   | At least 1 h    |
| `case_progress`, `claim_progress`                                                                         | Yes                   | At least 4 h    |
| `membership_lifecycle`, `membership_reminders`, `organization_membership`, `enquiries`, `account_updates` | Yes                   | No              |
| `marketing`                                                                                               | Off unless subscribed | No              |

## The map

```mermaid
flowchart TD
  M["A message for this person"] --> A{"Mandatory group?"}
  A -->|"yes"| GO["Sent now"]
  A -->|"no"| B{"Their row for group and channel"}
  B -->|"off"| SK["SKIPPED"]
  B -->|"on"| C
  B -->|"none"| O{"Older preference in the profile"}
  O -->|"off"| SK
  O -->|"on or none"| C{"Marketing?"}
  C -->|"yes, no consent and no purchase"| SK
  C -->|"yes, allowed"| GO
  C -->|"no"| D{"Gathered?"}
  D -->|"yes"| W["Waits for the window"]
  D -->|"no"| GO
```

## Journeys

### J1. A customer quiets the order messages

**Where they are.** "My account > Notifications": a table, groups down, channels across.

1. `GET /me/notification-preferences` → each group with label and hint in their language, `mandatory` with its reason, `marketing`, and only the channels its events can really take: `enabled`, `cadence` or null, `windowMinutes`, `isDefault`. Beside them `tracking: {enabled}`.
2. They switch order SMS off and order mail to "once a day": `PATCH /me/notification-preferences` with **only what changed**: `preferences: [{groupKey, channelKind, enabled: false}, {groupKey, channelKind, enabled: true, cadence: "daily"}]`.
3. The answer is the whole page again.

**Result.** The next order SMS is `SKIPPED` "recipient switched off order_lifecycle on sms"; the mails of a day come as one.

**If, and else.**

| What is different                                      | Answer                                                                                             | What the person sees              | What next                                  |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------------ |
| Nothing set yet                                        | All on, marketing as their newsletter says, `isDefault: true`                                      | —                                 | —                                          |
| A mandatory group off                                  | 422 `notification.preference_invalid`, `fields["preferences.2.enabled"]` = `…preference_mandatory` | The reason, beside a fixed switch | —                                          |
| A channel that group never takes                       | 422, `…preference_unknown_channel`                                                                 | —                                 | —                                          |
| "Daily" on a group that is not gathered                | 422, `…preference_not_digestible`                                                                  | Hide it                           | —                                          |
| A word that is in no list; an empty body               | 400                                                                                                | —                                 | —                                          |
| One of ten is wrong                                    | 422 and **none** of the ten is stored                                                              | The wrong one marked              | Correct                                    |
| …and `tracking` was in the same body                   | 422, and tracking **is** stored                                                                    | "Not saved", half saved           | —                                          |
| Only `cadence` for a group they had switched **off**   | 200, and the group is **on** again                                                                 | Messages return                   | Always send `enabled` with it              |
| Only `enabled` for a group on "daily"                  | 200, and it is "at once" again                                                                     | —                                 | Always send `cadence` with it              |
| "Hourly" on case progress                              | 200, and `windowMinutes` 240: the group's own least                                                | Show the minutes, not the word    | —                                          |
| Marketing **on**, never subscribed                     | 200, shown on; every message is still skipped for want of consent                                  | A switch that does nothing        | Subscribe to the newsletter                |
| The older switch "order updates" in the profile is off | This page shows on (`isDefault`), the messages are skipped                                         | A contradiction                   | Set it here: a row wins over the older one |
| Account closed meanwhile                               | 401                                                                                                | —                                 | —                                          |
| Two tabs                                               | Each writes its own rows; the same one: last wins                                                  | —                                 | —                                          |

**What else changes.** Not audited, not announced. **Order and time.** Read at each sending; a window already open closes at its time, and **what is in it is sent** although the group was switched off since (_unverified_ against a re-check; none was found in closing). **Can it be taken back.** Yes.

### J2. A customer has their messages gathered

1. As J1 with a cadence. The first event opens a window (60 minutes for "hourly", 1 440 for "daily", never less than the group's own); later ones join; nothing prolongs it.
2. At its close one message goes: one event reads as itself; several become one mail with a line "3 updates", one text, one inbox row.

**Result.** Fewer messages.

**If, and else.** An event whose text cannot be rendered any more is left out and marked `SKIPPED`. No channel accepts the address any more: all skipped. In a chat only the first message's buttons remain. Through a gateway of approved patterns only the **first** message of several can go, and the others count as carried. The time is counted from the first event, so "daily" is not "each evening". Language: the window's, taken when it opened.

**What else changes.** One billable attempt; each event keeps its delivery row. **Order and time.** Closed by the 5-minute scan, by one worker. **Can it be taken back.** "At once" again, for what comes after.

### J3. A previous customer ends marketing from a mail

1. They press the link: `GET /notifications/opt-out/{token}` → 302 to the site's `/notifications/opted-out?status=opted_out`.
2. The page says so, and offers the settings (after signing in).

**Result.** Marketing off on **every** channel, those added later included.

**If, and else.**

| What is different                      | Answer                                                                | What the person sees          | What next                                               |
| -------------------------------------- | --------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------- |
| Token false, or account gone           | 302 with `status=invalid`                                             | "This link is not valid"      | Sign in and use the settings                            |
| Pressed again, years later             | `opted_out`                                                           | Same                          | —                                                       |
| A mail scanner opens every link        | The same: they are out, and pressed nothing                           | No more marketing             | They may not notice                                     |
| The mail was forwarded                 | The friend unsubscribes the owner                                     | —                             | Settings                                                |
| More than 30 a minute from one address | 429                                                                   | A machine text                | A minute                                                |
| Tracking is on                         | The link goes through the click tracker first, and dies with the row  | The front page, after 90 days | See **Found** 3                                         |
| They are a newsletter subscriber       | Other mails carry the newsletter's own link, told with the newsletter | —                             | Both switch off what they say; neither undoes the other |

**What else changes.** Preference rows; the newsletter subscription itself is **not** ended. **Order and time.** At once; messages queued go. **Can it be taken back.** In the settings.

## Seen as a product

1. **Found:** a patch that names only a cadence writes `enabled` from the **default** and not from the stored row (src/services/account/notification-preferences.service.ts:281): a person who switched a group off and then changes its rhythm is written to again. Likewise a patch of `enabled` alone resets the rhythm to "at once" (:282). The comment above claims "the same default the screen showed".
2. **Found:** `tracking` is stored before the list is checked (src/controllers/account/notification-preferences.controller.ts:35): a 422 leaves half a save.
3. **Found:** the way out is rewritten by the tracker (src/services/notifications/tracking/rewrite.ts:34); see [tracking](delivery-log-and-tracking.md).
4. **Found:** the way out acts on GET. A page with one button, and the one-click header for mail programs, keep scanners from deciding.
5. **Found:** the page ignores the older preference bag which the send reads (`describeNotificationPreferences` reads rows and consent only, `deliveryDecisionFor` reads the bag third): it may show "on" for what is muted.
6. **Fixed (F-240):** switching a marketing group on for somebody with no recorded consent starts the newsletter's double opt-in (the same confirmation mail subscribing sends, through the consent record's `requestConsent`), and the answer's `consent` says `pending` until they follow the link (`granted` after, `none` where nothing was asked). The switch stays their decision; the send still honours only the consent, so nothing goes out as marketing before the confirmation. Saving the screen again does not mail them again.
7. A group that holds nothing on this instance (`membership_reminders`, see [reminders](reminders.md)) need not be shown.
8. Open: should the rhythm have an hour ("every evening at seven")?

## Operations told here

| Operation                            | Journey | Scenario                                                                               |
| ------------------------------------ | ------- | -------------------------------------------------------------------------------------- |
| `GET /me/notification-preferences`   | J1, J2  | [scenario](../../endpoints/scenarios/profile/GET_me_notification-preferences.md)       |
| `PATCH /me/notification-preferences` | J1, J2  | [scenario](../../endpoints/scenarios/profile/PATCH_me_notification-preferences.md)     |
| `GET /notifications/opt-out/{token}` | J3      | [scenario](../../endpoints/scenarios/notifications/GET_notifications_opt_out_token.md) |
