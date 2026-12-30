# Outside identities

A person who arrives through another system (a messenger's bot, a partner's sign-on) is known here
by that system's own id for them, has an account from the first moment, and gains a phone number or
an email address later (M81 T81.11, D81.9).

This page is for the author of a module that talks to such a system, and for the operator who
decides what it may do. The slot is `identityProviders` in
[`extension-points.md`](extension-points.md); the functions are `identityApi`, exported by
`src/modules/kernel/public/identities.ts`.

## The model

An **identity** is `(provider, subject)`: a provider's key, and the id that provider uses for the
person, as text. It belongs to exactly one account, and an account has at most one identity per
provider. Both are unique indexes in the database, and every write here leans on them instead of
looking first.

Beside the two, a row keeps what the provider last said of the person (`profile`: a display name, a
handle; a small JSON object, at most 4 kB), when the link was made, and when the provider last spoke
for the person (`lastSeenAt`).

An identity is matched by `(provider, subject)` **and by nothing else**. A name, a handle, an email
address or a phone number that a provider reports is kept in `profile` and is never used to find an
account. Handles change hands, and an address a provider merely reports is how one person is signed
in to another's account. OpenID Connect says the same of its own claims
([Core 1.0 §5.7](https://openid.net/specs/openid-connect-core-1_0.html#ClaimStability): only `sub`
together with `iss` identifies an end-user), and the study of pre-hijacked accounts
([Sudhodanan and Paverd, 2022](https://arxiv.org/abs/2205.10174)) is the catalogue of what follows
from matching on an identifier nobody proved. Auth0 models linked accounts the same way, as a list
of `(provider, user_id)` on one profile, and
[does not merge profiles automatically](https://auth0.com/docs/manage-users/user-accounts/user-account-linking):
linking is something an application does after both sides authenticated.

Two accounts of one person become one only by a merge that somebody decided
([One account from two](#one-account-from-two), T81.12). Nothing matches two accounts by itself.

## Declaring a provider

```ts
import { defineIdentityProvider } from "../kernel/public/identities.js";

export const messenger = defineIdentityProvider({
  key: "example_messenger", // 2 to 40 of a-z, 0-9 and _
  label: "Example Messenger", // English, where no translation is found
  labelKey: "example.identity.messenger", // its name in the module's catalogue
  createsAccounts: true, // may be a person's first way in, where an operator lists it
  feature: "example_messenger", // optional: the feature that switches it off
});
```

Contributed through `contributes.identityProviders`. A key two units declare does not compose: the
key is half of what names an account, so an instance has one owner for it. A provider whose feature
is off is, for every function below, a provider nobody declared.

## 🔒 What a module must have checked before it calls

**Every function of `identityApi` takes the module's word for who it is talking to.** The kernel
cannot check it. So, before any call:

- **The request in the module's hands came from the provider.** A signature the provider put on a
  callback, verified with the provider's key; or a webhook secret, compared in constant time. A
  request that only _says_ which provider it is from is not from that provider.
- **The subject was read from the verified part of that request**, not from a query string, a
  header or a body field beside it.
- **For `link`, the same person holds the account.** The module has a session of `userId` in the
  same exchange, or sent the account a code and got it back. Verifying only the provider's side and
  linking to an account the person named is how an account is taken over.
- **For `attachVerifiedPhone`, the provider itself verified the number** and says so in the verified
  message (a messenger's "share my contact" of the sender's OWN contact). A number a person typed
  into a chat is not verified by anybody, and a contact card a person forwarded is somebody else's
  number. **A chat-bot handler passes the answer of `ownContactPhone(update)` and nothing else**
  (exported by the `chat_bots` module, `src/modules/chat_bots/public/index.ts`; the M81 review's
  A4): it answers a number only where the card's `user_id` is the sender's own, and `null`
  otherwise, which is not passed on. A module for another kind of provider owes the same check in
  its own terms.
- **For `createSessionHandoff`, the code goes to the person it is for and to nobody else**: into the
  private chat with that subject, never a group, never a log line.

None of `identityApi` is reachable from an HTTP route of the core, and a test lists who imports it
(`test/unit/identity-sign-in-importers.test.ts`). The one service of the core that calls the
functions behind it is the Google door, which verifies Google's token itself ([Google](#google)). A module that puts it behind a route of its own
owns the verification in front of it. The core's own example of doing that is the chat-bots module
(T81.16).

## The functions

```ts
identityApi.find(ref): Promise<{ userId: string } | null>;
identityApi.signIn(ref, { profile?, locale?, acceptedDocuments? }): Promise<{ userId: string; isNewUser: boolean }>;
identityApi.link(userId, ref, { profile? }): Promise<void>;
identityApi.unlink(userId, provider): Promise<void>;
identityApi.attachVerifiedPhone(userId, phone, { provider, absorb? }): Promise<{ outcome; otherUserId?; userId? }>;
identityApi.createSessionHandoff(userId, { ttlSeconds? }): Promise<{ code: string }>;
```

| Function               | Refuses with                                                                                                                                                                                                                                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| every one with a `ref` | `identity.unknown_provider` (400): no composed unit declares the key, or its feature is off. `identity.invalid_reference` (400): not a subject or profile                                                                                                                                                                             |
| `signIn`               | `identity.account_creation_closed` (403): a new subject, and the provider may not make accounts here or registration is closed. `identity.account_disabled` (403). `documents.acceptance_required_at_registration` (422): a new subject, and a document required at registration is not in `acceptedDocuments` at its current version |
| `link`                 | `identity.already_linked` (409): the subject is another account's, or the account has another subject of the provider. `identity.account_disabled` (403)                                                                                                                                                                              |
| `unlink`               | `identity.not_linked` (404). `identity.last_identifier` (409)                                                                                                                                                                                                                                                                         |
| `attachVerifiedPhone`  | `identity.not_linked` (404): the account has no identity of that provider. `account.phone_invalid` (400). `identity.account_disabled` (403)                                                                                                                                                                                           |
| `createSessionHandoff` | `identity.account_disabled` (403). `identity.handoff_role_holder` (403): the account holds a role                                                                                                                                                                                                                                     |

**`signIn`** finds the account an identity names, or makes one. A known subject always answers its
account. A new one makes an account only where the provider declares `createsAccounts` **and** an
operator listed its key (below) **and** the instance takes new accounts at all
(`auth_registration_open`, below); the account, its identity and `kernel.user.registered` are one
transaction, and `kernel.account.provision` then runs, so a module's welcome grant and the wallet's
provisioning behave as for any other new account. Two first sign-ins for one subject leave one
account: the unique index refuses the second insert and its transaction takes its user back.

**A new account owes the documents required at registration** (#1377), at this door as at the
others. Where the instance requires one, a new subject is refused with
`documents.acceptance_required_at_registration`, the documents and versions owed in
`details.documents`, and nothing is made. The module shows each text in its own way (a bot's
message with a button that accepts it; `GET /documents/{key}` is the text) and calls `signIn` again
with `acceptedDocuments: [{ key, version }]`; the acceptances are written in the transaction that
makes the account. A known subject is never refused for a document.

**A module that serves people outside an HTTP session calls `signIn` at every message, not once.**
It has no `authenticate` hook to refuse a deactivated account; `identity.account_disabled` is that
check.

**`link`** is for a person who already has an account. Linking the identity the account already has
is not an error.

**`unlink`** removes the account's identity of a provider, also one whose module is no longer
composed.

**`attachVerifiedPhone`** puts a number on the account with `phoneVerifiedAt` set, normalised as
`POST /auth/otp/request` normalises one, so a code the person later asks for finds the same account.
`attached`: the account had no number, or had this one unverified. `unchanged`: the account already
has this number verified, **or has a different number, which is never replaced here** (changing what
somebody signs in with is the proved change of `PATCH /me/profile`). `held_by_other`: another
account holds the number; nothing changes and `otherUserId` names it. With `absorb: true`, and where
an operator switched it on, that answer becomes `absorbed`: see below.

## An account that starts from an identity

It has no email and no phone. It is a whole account: it has wallets, it can be written to by a
module, an operator finds it by the subject. What it lacks of the instance's
`auth_required_identifiers` is reported on its profile as `missingIdentifiers`, as for an account
made by a sign-in code, so a client asks for it.

An account keeps at least one of an email address, a phone number and an outside identity.
`DELETE /me/identities/{provider}` and `identityApi.unlink` answer 409 `identity.last_identifier`
for the last of them. An identifier the instance requires is changed and never removed, as before;
one it does not require may be given up while an identity remains.

## One account from two

A person used a product through a messenger and, separately, on the web with their phone. When both
are shown to be theirs there is one account, one balance and one history (M81 T81.12, D81.10).

```ts
import { accountApi } from "../kernel/public/accounts.js";

accountApi.absorb({ fromUserId, intoUserId, actor, reason }): Promise<{ fromUserId; intoUserId; absorbed }>;
```

`from` is absorbed into `into`, in one transaction under a lock on both accounts (the lower id
first). What is the person's moves to `into`; `from` is left a tombstone (`deletedAt`, `DISABLED`,
scrubbed as an erased account's row is) whose `mergedIntoId` names its survivor; its sessions are
revoked; one audit entry, `user.absorbed`, is written inside the transaction with both ids, who
decided, why, what moved by model and what each step reported; `kernel.user.absorbed` is stated.

**It is not undone.** Afterwards the two accounts' rows cannot be told apart, and one account's
credentials were destroyed. A hosted commerce platform says the same of its own customer merge,
and Auth0, which only links identities,
[discards the secondary account's metadata](https://auth0.com/docs/manage-users/user-accounts/user-account-linking).
Asked again for the same pair, `absorb` answers `absorbed: false` and writes nothing.

### 🔒 Who may start one

`absorb` takes its caller's word that both accounts are one person's. So there are two ways to it and
no third:

- **An operator**, `POST /admin/users/{id}/absorb` `{ fromUserId, reason }`: the capability
  `users:merge`, which no role holds but the super-admin and which `users:manage` does not include,
  behind a fresh step-up.
- **`identityApi.attachVerifiedPhone(userId, phone, { provider, absorb: true })`**, where the answer
  would have been `held_by_other` and the setting `auth_account_merge` is `on_verified_identifier`
  (absent, which is `off`, by default). The account that holds the identity is absorbed **into the
  account that signs in with the phone**, and the answer is `absorbed` with the surviving `userId`.
  The direction is fixed: the web account is the one with purchases and a history of consent. It
  happens only where the other account's number is verified there.

  Switching this on makes a provider's word about a phone number a way into the account holding it.
  A number is reassigned by its carrier after its owner gives it up, and a messenger account may
  still be bound to it: of 259 recycled numbers sampled at two US carriers, 171 were still tied to
  somebody's accounts ([Lee and Narayanan, 2021](https://ieeexplore.ieee.org/document/9738792/)).

  🔒 **Not into an account that has a second factor** (the M81 review's A3). After a merge the
  identity is the survivor's, and whoever the provider says is that subject acts as the survivor
  inside the chat, where no second step is asked. Somebody who enrolled a second factor (a TOTP
  secret or a passkey) said that one factor is not enough to be them, and a provider's word about a
  number is one factor. So where the account that holds the phone has one, nothing is merged: the
  answer stays `held_by_other`, exactly as with the setting off, so the caller learns nothing about
  the other account's security, and the refusal is a `warn` line in the log naming both accounts and
  the provider. The check is read just before the merge and not under its lock: a second factor
  enrolled in the same instant as the merge is not seen.

  An operator's merge is **not** refused by a second factor on the survivor: it is made by a named
  person, behind a fresh step-up, with a reason on the audit trail.

### The survivor is told

A merge adds ways of signing in to the surviving account. Once it has committed, the surviving
account is sent the notification event `account.absorbed_another` (group `account_security`, so its
holder cannot switch it off; channels email and inbox), for both doors: the provider's word and the
operator's desk. It names the providers whose identities moved, by key (`identities`, or `none`),
and never a subject. It is addressed by account, so an account with a phone and no email is reached
by whichever kind can reach it; **an account with neither an email nor a channel of a kind the
event is routed to is not told**, and an instance whose accounts are phone-only should add the
`sms` kind to the event's route. A merge that was refused, blocked, or found already done tells
nobody. The notice is sent after the merge's transaction and outside it: a process that stops
between the two has merged and told nobody, and the audit entry `user.absorbed` is then the record.

The built-in copy is English, as every event's is (`BUILT_IN_COPY_LOCALE`): the kernel ships one
locale of notification copy, and an instance writes its Persian template in the back office
(`PUT /admin/notifications/events/{key}/templates/{channelKind}`).

A module calls `accountApi.absorb` itself only for two accounts a person proved to it, BOTH of them
([Auth0: authenticate both accounts before linking](https://auth0.com/docs/manage-users/user-accounts/user-account-linking)).
A merge on one proved half is how an account is taken over.

### What is never merged, and what only waits

`account.merge_refused` (403), with a reason: the same account; one that is closed, deactivated or
already absorbed elsewhere (`account_closed`); an administrator on either side (`administrator`: a
merge is neither a way to a role nor a way to end one); accounts that belong to different
organisations (`organizations_differ`); at the desk, the operator's own (`own_account`).

`account.merge_blocked` (409), with a reason: something stands in the way that somebody can clear.
`wallet_hold` (an active hold on the absorbed account's balance), `wallet_frozen`,
`membership_conflict` (both accounts have an active membership in one plan category). Nothing was
changed, and the same merge can be asked again. A hosted commerce platform refuses a merge outright where either
profile has store credit or a subscription; here a balance moves through the ledger, and only what
cannot be decided for the person blocks.

### What a merge does to each table

**Every model that points at a user says so in its declaration**, and the app does not start while
one does not:

| `merge`          | What it means                                                                                       |
| ---------------- | --------------------------------------------------------------------------------------------------- |
| `"moves"`        | The row is the person's. The kernel re-points its user column in one statement.                     |
| `"stays"`        | The row is the history of what that account did, or names who acted. It is left with the tombstone. |
| `{ step: key }`  | A merge step handles it: a row that can clash with the survivor's, or that is worth something.      |
| `"not_personal"` | The column looks like a user's and is not one.                                                      |

Every answer but `moves` carries its reason (`mergeBecause`). The kernel's own are in
`src/services/account/merge/kernel-models.ts`; a module's are in its `models.ts`. Three rules decide
almost all of them:

1. What is the person's moves. Where the survivor already has its equal (one cart per organisation,
   one reaction per post), **the survivor's wins and the absorbed account's row stays with it**.
2. What records an act stays: a login attempt, an audit entry, the operator who changed an order.
3. 🔒 What proves a person or gives power never moves. Sessions are revoked; passkeys, recovery
   codes, trusted devices, hand-off codes and password hashes of the absorbed account are destroyed;
   its roles, organisation memberships and customer groups stay with it. The survivor keeps exactly
   what was proved and granted to IT.

The kernel's steps: identities (moved; where both have one of a provider the survivor keeps its own,
the other is dropped and the audit entry says which), identifiers (the survivor gains a **verified**
email or phone it lacks; one the absorbed account merely carried is never moved), contact numbers and
addresses, preferences (the survivor's win), document acceptances (the later acceptance of each
version is kept), what the desk wrote about the person (remarks and labels follow them), and last
the credentials. The wallet's step is in [`wallet.md`](wallet.md).

### A step of your own

```ts
import {
  defineAccountMergeStep,
  mergeBlocked,
  moveRowsWhereFree,
} from "../kernel/public/accounts.js";

export const badges = defineAccountMergeStep({
  key: "loyalty.badges", // <unit>.<name>
  order: 650, // lower runs first: the kernel's 100 to 150, the wallet 500, the credentials 9000
  async run(tx, context) {
    const { moved } = await moveRowsWhereFree(
      tx,
      "LoyaltyBadge",
      { column: "userId", unique: [["slot"]] }, // the other fields of each unique index on the column
      context,
    );
    return { badgesMoved: moved }; // counts and keys for the audit entry, never a person's data
  },
});
```

Contributed through `contributes.accountMergeSteps`, and named by the model it handles
(`merge: { step: "loyalty.badges" }`). A step writes through `tx` and nothing else; what it throws
undoes the whole merge, and `mergeBlocked("reason")` is how it says "not yet". Steps of a module that
is switched off still run: its tables still hold the person's rows.

**A grant given to every new account is given twice to a person with two, and a merge adds them.**
A module that grants decides whether its grant survives a merge, with a step of its own.

For what a module does afterwards and outside the transaction (a cache, a message), it handles
`kernel.user.absorbed` `{ fromUserId, intoUserId }`.

### Known limits

- A row written for the absorbed account by a request already in flight when the merge commits stays
  with the tombstone. The row lock makes such a write wait for the merge; it does not redirect it.
- A polymorphic reference to a user (`targetType: "user"` on an audit entry, a change record, a
  timeline node, a follow) is history and stays, except remarks and labels.
- The absorbed account's email or phone is dropped where the survivor already has one: the address
  is free again, and a sign-in with it starts a new account.
- An erasure of the survivor also erases what a merge left with the accounts it absorbed. A data
  export of the survivor holds what moved, and not what stayed.

## The session hand-off

How a link sent into a messenger opens the web dashboard signed in:

1. The module, having verified the person, calls `identityApi.createSessionHandoff(userId)` and is
   answered a code.
2. It sends the person a link to the client's page, carrying the code.
3. The page posts `{ code }` to `POST /auth/handoff` and is handed a session: cookies for a browser,
   tokens in the body under `X-Session-Transport: token`.

The code is OAuth's authorization code in miniature
([RFC 6749 §4.1.2](https://datatracker.ietf.org/doc/html/rfc6749#section-4.1.2)), because it
travels through places that keep what passes: 48 random bytes, good for one exchange and for 120
seconds (a module may ask for 10 to 600), and stored only as a SHA-256. A spent, an expired and an
unknown code, a good code for an account that may no longer sign in, and a good code for an
account that holds a role, are one 401 `auth.handoff_invalid`.

🔒 **Not for an account that holds a role** (the M81 review's A5). The hand-off turns a module's
word into a web session; for an operator that would be the panel, opened by a link in a chat
history. An account that holds a role is one whose `role` is not `CUSTOMER`, **or** that has any
role assignment (a demoted account keeps its grants, and an assignment is counted whether or not it
is live today): the predicate a merge refuses an administrator by (`holdsARole`,
`src/services/authz/role-holder.ts`). It is asked twice:

- at `createSessionHandoff`, which refuses with `identity.handoff_role_holder` (403) and writes no
  code, so the module can tell the operator to sign in at the panel;
- at the exchange, after the code is spent, for a role granted between the two. The answer is the
  401 every other refusal gets: the door does not say whose code it was.

What an operator does **inside the chat** is unaffected: the bot acts for them there, by whatever a
module's handler allows. Only the web session is not made from a chat link. A role held only through
a membership of an organisation is not counted.

- **The link must not spend the code on a GET.** Messengers fetch a link to preview it. The page
  the link opens exchanges the code by a POST of its own; a client that exchanges on load is
  exchanging for the preview robot.
- **The second factor applies.** An account with one is answered the two-factor challenge and no
  session, as at every sign-in.
- **No step-up window is opened**, unlike the other doors: a module vouched for the person, the
  person authenticated nothing.
- A document the instance requires acceptance of is asked for by the routes guarded with it, as for
  any session.

## Google

Google's identity is one of these (M81 T81.22). The kernel declares the provider `google` itself
(`src/services/identity/google.ts`), with the subject Google gives (`sub`) and, as `profile`, the
address and picture Google last reported. `POST /auth/google` is the one place in the core that
calls the identity service with a subject, and it is held to what a module is held to: it has
verified Google's signature and the audience on the token in its hands, and it names the `sub` of
that token and nothing else (`test/unit/identity-sign-in-importers.test.ts` reads that off its
source).

- **A known subject** is found and refused as any provider's is. The door answers a refusal as it
  answers a token that does not verify (401 `auth.invalid_or_expired_google_credential`), so a
  deactivated account is not told apart from a bad token.
- **A new subject is not given to `signIn`.** `google` declares `createsAccounts: false`: the
  contract makes an account with no email and no phone, and a first Google sign-in makes one by the
  address Google verified, under the rule every door that creates by email is under (the instance
  must require an email address of an account: `assertDoorMayCreateBy`). So
  `auth_identity_providers_creating_accounts` neither opens nor closes Google, and a module cannot
  make an account by naming a Google subject.
- **The one address taken on a provider's word.** Nothing above matches an account by what a
  provider reports. The Google door does, and always did: a new subject whose **verified** address
  is an account's is linked to that account. The token must carry `email_verified`, and the door
  refuses one that does not. It is the door's own rule, kept as it was, and not a property of the
  contract; whether it stays is put to the owner.
- **One Google account per account.** An address whose account already has another Google account
  linked is refused as a bad token is. The table the door had before refused the same link with an
  unhandled error.
- **A person can remove it** (`DELETE /me/identities/google`), which they could not before, and an
  account that holds a Google link counts as holding an identity wherever that is asked (it may
  give up an email address the instance does not require). Removing the link is not a ban: the
  address still signs the person in through Google, and links again.

### The table it came from

`google_identities` held the link until this release, and the release before reads nothing else.
The move is the two halves of [`migrations.md`](migrations.md), "Expand and contract":

| Release                      | Code                                                                                                                  | Migration                                                       |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| 1.0.0-rc.1                   | reads `external_identities` only; writes both tables                                                                  | copies every row of `google_identities` (expand)                |
| 1.0.0-rc.2                   | stops writing `google_identities`; the registries keep erasing its rows                                               | none                                                            |
| the release after 1.0.0-rc.5 | stops asking for the table at all: the merge and erasure steps and the registry rows go, and the model is `@@ignore`d | empties `google_identities`                                     |
| the one after that           | the model goes                                                                                                        | drops `google_identities` (`-- contract-of:` the release above) |

- **The copy** keeps each row's own id, so running it again changes nothing, and it ends by counting
  the rows that have no copy: any at all fails the migration with the number, and what was copied
  stays. A link is as old as its old row; the person was last seen through it when the old door
  last refreshed that row.
- **Until the table is dropped** it is empty, and no code can ask for it: the client has no such
  model. It is not dropped in the release that empties it, because 1.0.0-rc.5 still asks it for a
  person's rows in a merge and an erasure, and an instance may be rolled back to that release. The
  release that empties it runs with the table gone
  (`test/endpoint/auth/google-identity.test.ts`, T13), so the drop may follow it.
- **The rows were not copied once more before they went.** A link a person removed since 1.0.0-rc.2
  still had its row there, and a second copy would have brought it back (T14).
- **A rollback to the release before** signs in everybody who has a link, the links made since the
  upgrade included. A link that release makes while an instance is rolled back to it is not in
  `external_identities` when the instance moves forward again: the person is found by their
  address and linked again, and where the address no longer matches, run the copy's `INSERT` once
  more (the upgrade note gives it).
- **The export** shows a Google link where it showed one before, as the `google` line of `signIn`
  with the same four keys, and now also in `identities` with its subject. The old row is a copy
  and is not exported a second time.

## For the operator

- **`auth_identity_providers_creating_accounts`** (group `auth`, instance-wide, absent by default):
  the provider keys that may make an account, comma-separated. Composing a module opens nothing;
  listing its provider here does. Removing a key stops new people and leaves those who came: they
  still answer.
- **`auth_registration_open`** (group `auth`, absent by default, which is open) closes this door
  with the others (the M81 review's Q1). Off, no outside identity makes a new account, whatever the
  list above says: `signIn` refuses a new subject with the same 403
  `identity.account_creation_closed` it answers for a provider that is not listed, and writes
  nothing. An account that exists still signs in by its identity, as it still signs in by a code.
  The list says **which** providers make accounts; this setting says whether **any** door does. It
  is read by the same reader the code's door reads (`registrationOpen`), for the instance.
- **The user detail** lists a person's identities with their subject; the user list's `q` and the
  panel's search find a person by a subject, whole.
- **`auth_account_merge`** (group `auth`, instance-wide, absent by default, which is `off`):
  `on_verified_identifier` lets a module merge the account of a person it verified into the account
  that signs in with the phone number the provider vouches for. Read "Who may start one" first.
- **`users:merge`** is granted to no role by an upgrade. Give it to the people who may decide that
  two accounts are one person's.
- **Audit**: `identity.linked`, `identity.unlinked`, `identity.phone_attached`,
  `identity.handoff_issued`, `identity.handoff_used`, each on the account, naming the provider and
  never the subject.
- **A subject may be reused** by the other system after a person leaves it. Nothing unlinks by
  itself: `lastSeenAt` is what to read before trusting an old link.

## A person's data

The export has an `identities` section: provider, subject, profile, and the three times; a Google
link is one of its rows and is also the `google` line of `signIn`. An erasure
deletes the identities and any hand-off code, and the subject is free to arrive again as a new
person. Both tables are instance-wide: an identity belongs to a person, not to an organisation.

## Known and not built

- `google_identities` is empty and unused, and the release after the one that emptied it drops it
  ([Google](#google)).
- Linking a Google account from inside a session (a person who signs in by a code and wants the
  Google button to reach the same account when the two addresses differ) has no route.
- An operator cannot unlink or link on a person's behalf from the panel.
- A second exchange of a code revokes nothing that the first exchange issued (RFC 6749 says an
  authorization server SHOULD). It is put to the owner.
