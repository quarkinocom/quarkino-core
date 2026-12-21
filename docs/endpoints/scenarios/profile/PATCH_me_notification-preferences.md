---
id: PATCH /me/notification-preferences
auth: user
feature: "—"
test: test/endpoint/account/notification-preferences.test.ts
dependsOn:
  - GET /me/notification-preferences
settings: []
i18n: per-locale
notes: "🔴 A mandatory group is REFUSED, never accepted-and-ignored: somebody who believes they switched off a security alert is worse off than somebody who was told they could not."
---

# PATCH /me/notification-preferences — scenarios

**`consent` (F-240).** A marketing group carries `consent`: `granted`, `pending` or `none`. A PATCH that switches one on for somebody with no recorded consent starts the double opt-in (the confirmation mail of `POST /newsletter/subscribe`) and answers `pending`; the send path still honours only the consent.

- **Auth:** user
- **Depends on:** `GET /me/notification-preferences`
- **Test:** `test/endpoint/account/notification-preferences.test.ts`

## 🔴 The load-bearing scenario is a refusal

A preference that suppresses a security alert is the failure this whole surface is shaped to
prevent. The dangerous implementation is not one that lets it through — it is one that **accepts and
silently ignores it**: the request returns 200, the screen shows the switch as off, and the alerts
keep arriving. The person then either believes they are not being watched over, or believes the
product ignores them. Both are worse than a refusal.

So S6 asserts three things together, and all three are needed:

1. the status is 422, not 200;
2. the offending entry is named, so a client can point at the switch;
3. **nothing was written** — a refusal that half-applies is worse than an acceptance, because the
   person is told no and the row says yes.

## The whole request, or none of it

One bad entry refuses the batch. A partial write leaves preferences half-applied with nothing in the
response saying which half, and a client that retries then re-sends the entries that already landed.
S7 sends a good entry followed by a mandatory one and asserts the good one did not land either.

## Naming the entry by its index

A 422 saying "invalid" leaves a client with eighteen switches guessing which one it got wrong, and
the guess it makes is usually "all of them" — which is how a settings screen comes to re-post its
whole tree. Every refusal here names `preferences.<n>.<field>`.

S9 is the one that makes this real: it puts the bad entry at **index 2**, behind two good ones. A
validator that reports the first path it built rather than the failing one is indistinguishable from
a correct one as long as every test sends a single-entry list, and single-entry lists are what one
naturally writes.

## Writing only what was named, and why it is asserted over the rows

A PATCH that does not mention marketing must not switch marketing on. That cannot be asserted from
the response, because the response shows marketing off either way — off is also its default. The bug
it catches is a screen that posts its whole tree back and writes a default over an answer somebody
gave, and the only place the difference is visible is the stored rows. S3 counts them.

## A patch merges over what is stored — F-062

A group left out of the body keeps its stored `enabled` and `cadence`. It used to be written back as the
default, so a screen that sent only the group it had changed silently turned a muted group back on, or
reset a daily digest to immediate. Muting a group and then changing only another group's rhythm leaves
the muted group muted. Asserted in `test/endpoint/account/notification-preferences.test.ts` ("a patch
merges over what is stored: a muted group stays muted when only its rhythm changes (F-062)"), by reading
the stored rows.

## Two ways to store a switch nothing reads

Both are the settings-table failure one level down, where a control exists, moves, persists, and
changes nothing:

- **A channel a group's events never route to.** `enquiries` is email-only in the registry, so an
  SMS switch there would store a value nothing ever reads. It is absent from the group **and**
  refused on write — the pair, because absent-but-writable is the same bug reached from the API.
- **A cadence on a group that is never digested.** Accepted and ignored, it would show a person a
  daily digest setting for events that are always sent at once.

## The closed vocabulary is enforced twice, at two status codes

An unknown group key, channel kind or cadence is refused at the **schema** edge with 400
`REQUEST_VALIDATION`, because the enums are in the body schema. A known key used wrongly — a
mandatory group, a channel the group does not route to, a cadence on an undigested group — is
refused by the **service** with 422. The split is deliberate and worth knowing: 400 means "that word
is not in the vocabulary", 422 means "that word is real and you may not do that with it".

| #   | Given / When                                                                       | Then                                                                                                              | Class      |
| --- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | one switch set off                                                                 | 200; the row exists and reads back with `isDefault: false`                                                        | round-trip |
| S2  | the same switch set twice                                                          | one row, updated — not two                                                                                        | round-trip |
| S3  | 🔴 a patch naming only `order_lifecycle`                                           | exactly one stored row; marketing was not switched on — asserted over the rows — AC 3                             | round-trip |
| S3b | 🔴 a group is muted, then a patch changes only another group's cadence (**F-062**) | 200; the muted group is still `enabled: false` and a stored cadence is unchanged — a group left out keeps its row | round-trip |
| S4  | 🔴 nothing in the request names a person                                           | no path parameter; a `userId` in the body is a 400 and reaches nobody — AC 1                                      | ownership  |
| S5  | a cadence on a group that IS digested                                              | 200, and it reads back                                                                                            | happy      |
| S6  | 🔴 switching off a mandatory group                                                 | 422 naming the entry, **and no row written** — AC 2                                                               | validation |
| S7  | 🔴 a good entry followed by a mandatory one                                        | 422; neither entry landed                                                                                         | validation |
| S8  | 🔴 an unknown group, channel and cadence, each alone                               | 400 `REQUEST_VALIDATION`, each naming `preferences.0.<field>` — AC 5                                              | validation |
| S9  | 🔴 a bad entry at index 2, behind two good ones                                    | named at index 2, not at zero, and nothing written — AC 5                                                         | validation |
| S10 | 🔴 a channel the group's events never route to                                     | absent from the group on the read, and 422 on the write — AC 6                                                    | validation |
| S11 | 🔴 a cadence on a group that is never digested                                     | 422 naming `preferences.0.cadence` — AC 7                                                                         | validation |
| S12 | 🔴 person A patches while person B has answers                                     | B's rows are untouched                                                                                            | ownership  |
| S13 | 🔴 no cookie                                                                       | 401 — AC 10                                                                                                       | unauth     |

**Not applicable:** `forbidden` (any authenticated person writes their own; there is no capability
to lack), `notfound` (no id — an unknown group is a 400, not a 404), `conflict` (setting the same
switch twice is an update, not a collision; asserted as S2), `feature-gate`, `list`, `locale` (the
response body is the read's, whose locale handling is asserted there), `pii` (the response carries
no user fields), `ratelimit` (app default).
