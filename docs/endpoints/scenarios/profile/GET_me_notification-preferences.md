---
id: GET /me/notification-preferences
auth: user
feature: "—"
test: test/endpoint/account/notification-preferences.test.ts
dependsOn:
  - PATCH /me/notification-preferences
settings: []
i18n: per-locale
notes: "Reading creates no row: the absence of a preference must never be mistaken for the absence of a notification."
---

# GET /me/notification-preferences — scenarios

**`consent` (F-240).** A marketing group carries `consent`: `granted`, `pending` or `none`. A PATCH that switches one on for somebody with no recorded consent starts the double opt-in (the confirmation mail of `POST /newsletter/subscribe`) and answers `pending`; the send path still honours only the consent.

- **Auth:** user
- **Depends on:** `PATCH /me/notification-preferences`
- **Test:** `test/endpoint/account/notification-preferences.test.ts`

## A closed vocabulary over somebody's own rows

The group keys and channel kinds come from code registries — `NOTIFICATION_GROUPS` and the channel
registry — and never from the request. What this endpoint returns is therefore the **vocabulary**
joined to whatever the person has answered, not a list of their rows. A person who has never opened
this screen still gets every group, at its declared default.

That is the shape the endpoint is built around, and it decides what can go wrong:

- **Reading must not write.** If a read materialised the defaults as rows, the difference between
  "never answered" and "answered, and chose the default" would be gone — and with it any chance of
  changing a default later without overwriting people's decisions. S3 asserts the table is still
  empty after a read.
- **A default is marked as one.** `isDefault` on each channel says whether this value came from the
  registry or from the person, so a client can show "using the default" rather than implying a
  choice nobody made.
- **The absence of a preference is not the absence of a notification.** A group missing from a
  response would read to a client as "this person cannot be notified about this", which is the
  opposite of the truth.

## Marketing is off, and the opt-in lives somewhere else

Every non-marketing group defaults ON and every marketing group defaults OFF (D51.2). The asymmetry
is asserted over the whole vocabulary rather than for a named group, with a non-vacuity check that
the vocabulary really holds one of each — a loop over a set with one side empty proves nothing about
an asymmetry.

The one exception is a newsletter subscriber: the consent record **is** the opt-in, so their
marketing switches read ON. Showing OFF would tell somebody who subscribed that they had not, and
the switch they then moved would write a row that changed nothing.

## The operator groups are not here at all

An ops notice goes to a recipient list an organisation names (#153), not to a person who may leave
it. So groups with an operator audience are absent from this surface entirely, rather than present
and greyed out. A greyed-out switch is a switch somebody will eventually make writable.

## `mandatoryReason` is a biconditional

A reason exists **exactly** when the group is mandatory. Both directions matter: a mandatory group
with no reason is a switch a person cannot move and cannot find out why, and a reason on an optional
group is a sentence nothing justifies. S6 asserts it over every group in the vocabulary rather than
for two examples.

| #   | Given / When                                  | Then                                                                                     | Class     |
| --- | --------------------------------------------- | ---------------------------------------------------------------------------------------- | --------- |
| S1  | a person who has never answered               | 200; every non-operator group with its channels, each at its declared default            | happy     |
| S2  | 🔴 nothing on either endpoint names a person  | no path parameter on the route; a `userId` in the query or body reaches nothing — AC 1   | ownership |
| S3  | 🔴 a read by a person with no rows            | the preference table is still empty afterwards — AC 4                                    | happy     |
| S4  | 🔴 any caller                                 | no operator-audience group appears — AC 8                                                | happy     |
| S5  | the whole vocabulary                          | marketing groups default OFF, everything else ON, with a non-vacuity check on both sides | happy     |
| S6  | 🔴 the whole vocabulary                       | `mandatoryReason` is present exactly when `mandatory` is true — AC 9                     | happy     |
| S7  | a newsletter subscriber                       | their marketing switches read ON, and still as defaults                                  | happy     |
| S8  | a person who has answered one switch          | that channel reads their value with `isDefault: false`; the rest are unchanged           | happy     |
| S9  | 🔴 person A reads while person B has answered | A sees defaults; none of B's values appear                                               | ownership |
| S10 | `Accept-Language: fa`                         | labels and descriptions resolved in the negotiated locale — AC 9                         | locale    |
| S11 | 🔴 no cookie                                  | 401 — AC 10                                                                              | unauth    |

**Not applicable:** `validation` (no body, no path parameter, and no query this endpoint reads),
`round-trip` (read-only — the write's round-trip is on the PATCH), `forbidden` (any authenticated
person reads their own; there is no capability to lack), `notfound` (takes no id), `conflict`,
`feature-gate`, `list` (the vocabulary is fixed and unpaginated by design — a person cannot have a
second page of notification groups), `pii` (the response carries no user fields at all),
`ratelimit` (app default).
