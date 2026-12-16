# My home: dashboard, tour and preferences

What a person meets right after signing in: one call that fills the first page, a guided tour that
editors write, and the few switches that say how the instance may disturb them.

## Who, and what must be true first

- Any signed-in person. The dashboard is part of the `cases` feature and is 404 without it, also for an
  instance that has no cases and would want the rest. The tour and the preferences are always there.
- The tour is content: a type `tour` with published entries in the **default** language. The
  announcements and the questions on the dashboard are the types `dashboard_announcement` and `faq`.
- Preferences are declared by the modules in code.

## The map

```mermaid
flowchart TD
  IN["Signed in"] --> D["GET /me/dashboard"]
  IN --> O["GET /me/onboarding"]
  O -->|"steps left"| S["Coach mark on its target"]
  S --> C["POST /me/onboarding/complete"] --> O
  O -->|"none authored, or all done"| Q["Nothing is shown"]
  D --> N["Inbox, case, saved, profile"]
  IN --> P["GET /me/preferences"] --> W["PATCH /me/preferences"] --> P
```

## Journeys

### J1. A person opens their home page

**Where they are.** The first page after signing in.

1. → `GET /me/dashboard` → the latest case or null, how many cases, unread notifications and the newest
   five, how many saved articles, the profile percentage, up to five announcements and six questions.
   `Cache-Control: private, no-store`.
2. The page draws each block; an empty one is left out. Each leads on: the case, the inbox, saved
   articles (other folders), the profile ([my-profile.md](my-profile.md)).

**Result.** One call, the whole page.

**If, and else.**

| What is different           | The answer                                                                  | What the person sees                            | What next                             |
| --------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------- |
| A new person                | 200, nulls and zeros                                                        | A welcome in place of blocks                    | The tour                              |
| `cases` is off              | 404                                                                         | The client must build the page from other calls | See below                             |
| Reading in another language | 200; announcements and questions in **whatever** language they were written | Two languages side by side                      | The client cannot tell which is which |
| One part fails              | The whole answer is 500                                                     | No home page                                    | Retry                                 |
| Many cases                  | All are loaded to show one and a count                                      | Slow                                            | —                                     |
| A support visit             | 200 as the person                                                           | —                                               | —                                     |

**What else changes.** Nothing; reading the home page marks nothing as read.

**Order and time.** Computed on each read. Five rows and a count of eight are both right.

**Can it be taken back.** Nothing to take back.

### J2. A newcomer takes the tour

**Where they are.** Any page of the site or the panel that carries coach marks, on a first visit.

1. → `GET /me/onboarding` → the steps in authored order: key, title, body, target (a name that the client
   places), the language it was served in, whether it is done and when; counts.
2. The client shows the first open one at its target; "Next" →
   `POST /me/onboarding/complete` `{ stepKey }` → 200, the whole tour, re-drawn from the answer.
3. At the last, the tour is not shown again.

**Result.** Progress is stored by the step's key: editing or translating the step keeps it.

**If, and else.**

| What is different                           | The answer                                     | What the person sees                | What next                                    |
| ------------------------------------------- | ---------------------------------------------- | ----------------------------------- | -------------------------------------------- |
| No tour, type inactive, drafts only         | 200, empty                                     | Nothing                             | —                                            |
| A step not translated                       | It comes in the default language and says so   | Mixed languages                     | Mark or skip                                 |
| A step written only in another language     | Not in the tour at all                         | —                                   | Editors must write the default first         |
| A step of a feature that is off, or unknown | Left out, and not counted                      | A tour that can still reach the end | —                                            |
| A step without a key                        | Left out                                       | —                                   | The editor sees nothing wrong: below         |
| Two steps with one key                      | Both are done at once                          | —                                   | —                                            |
| A key that nothing carries                  | 404 `onboarding.step_unknown`, nothing written | —                                   | Read the tour again: it was edited meanwhile |
| The same step twice, a lost answer          | 200, the first time stands                     | —                                   | —                                            |
| A step left out because its feature is off  | 200: it may still be completed                 | —                                   | —                                            |
| An empty or over-long key                   | 400 naming it                                  | —                                   | —                                            |
| The target is not on the page               | The API does not know                          | A mark pointing at nothing          | The client skips it                          |
| A new step after the end                    | It is open again                               | The tour returns for one step       | —                                            |
| More than a hundred steps                   | The first hundred                              | —                                   | —                                            |

**What else changes.** One progress row. No event.

**Order and time.** Two devices complete different steps: both stand.

**Can it be taken back.** No. "Show me the tour again" does not exist.

### J3. A person asks for less noise

**Where they are.** "My account", "Preferences".

1. → `GET /me/preferences` → each preference: key, type, default, value, label and description in their
   language. Today two, each from its module: order updates and community replies.
2. They flip one → `PATCH /me/preferences` with a map of key and value → 200, the whole screen again.

**Result.** Messages of that kind no longer come, on the channels the preference covers.

**If, and else.**

| What is different            | The answer                                                                                                                    | What the person sees                    | What next                                     |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | --------------------------------------------- |
| An empty body                | 400                                                                                                                           | Nothing                                 | —                                             |
| An unknown key               | 422 `account.preference_invalid`, `account.preference_unknown` on it; nothing of the request is stored                        | The switch springs back, with a message | Read again: the module may be off             |
| Not a boolean                | 422, `account.preference_type`                                                                                                | A client's bug                          | —                                             |
| Two flips at the same moment | The later writes the whole bag: one is lost                                                                                   | One switch is as it was                 | Send one at a time, draw from the answer      |
| Security notices             | Not among them, and cannot be silenced                                                                                        | They are not on the screen              | —                                             |
| The finer matrix of channels | [`GET /me/notification-preferences`](../../endpoints/scenarios/profile/GET_me_notification-preferences.md), in `14-messaging` | Two screens about one thing             | One screen must show both, or they contradict |

**What else changes.** Only what was answered is stored, so a changed default reaches everybody who never
chose.

**Order and time.** Read when a message is made: one already queued still goes.

**Can it be taken back.** Flip it. Returning to "the default, whatever it is" is not possible.

## Seen as a product

1. **Found:** the announcements and questions are read without language, visibility or organisation, and
   their whole `data` is sent (`src/services/case/me-dashboard.service.ts:125`). An entry restricted to a
   role (`visibleToRoleIds`) is open here, and so are fields that its public view withholds.
2. The dashboard (and the percentage) depend on `cases`; a shop without cases has no home call. Checked:
   `src/modules/engagement/module.ts:30`.
3. One failing part takes the whole page; the admin dashboard marks a widget as failed instead.
4. Every case is loaded to show the newest. Checked.
5. An editor gets no warning for a tour step without a key or with a doubled one.
6. **Found:** the scenario document of the tour (S11, `docs/endpoints/scenarios/profile/GET_me_onboarding.md:87`)
   says that only twenty steps arrive; the code asks for a hundred since the repair
   (`src/services/content/onboarding/onboarding.service.ts:129`).
7. Preferences and notification preferences overlap, under two paths, with no word in either.

## Operations told here

| Operation                      | Journey | Scenario document                                                            |
| ------------------------------ | ------- | ---------------------------------------------------------------------------- |
| `GET /me/dashboard`            | J1      | [scenario](../../endpoints/scenarios/cases/GET_me_dashboard.md)              |
| `GET /me/onboarding`           | J2      | [scenario](../../endpoints/scenarios/profile/GET_me_onboarding.md)           |
| `POST /me/onboarding/complete` | J2      | [scenario](../../endpoints/scenarios/profile/POST_me_onboarding_complete.md) |
| `GET /me/preferences`          | J3      | [scenario](../../endpoints/scenarios/profile/GET_me_preferences.md)          |
| `PATCH /me/preferences`        | J3      | [scenario](../../endpoints/scenarios/profile/PATCH_me_preferences.md)        |
