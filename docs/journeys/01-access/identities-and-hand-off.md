# Outside identities and hand-off

A person who is already known to another system (a messenger, Google, a mini app) arrives here through a
link and is signed in without typing anything; later they see which outside systems know them, and
disconnect one.

## Who, and what must be true first

- For the hand-off: somebody who holds a code a **module** issued after it verified them elsewhere.
  Nobody can ask this API for one, and no setting switches this door: an instance whose modules issue
  none answers 401 to everything.
- The account may sign in as a customer and holds no role. A module that asks for a code for an
  administrator or a role holder is refused in its own process (403 `identity.handoff_role_holder`), and
  a disabled account is 403 `identity.account_disabled`.
- For the list: a session, of any age. No step-up is asked to disconnect.
- Linking cannot be started here: Google links at its [sign-in](signing-in.md), the rest is a module's.

## The map

```mermaid
flowchart TD
  M["Another system verified the person"] --> C["Module issues a code (2 minutes, once)"]
  C --> L["Link opens the app or storefront"]
  L --> H["POST /auth/handoff"]
  H -->|"200"| S["Session, no step-up"]
  H -->|"200 twoFactorRequired"| T["Second step"]
  H -->|"401 auth.handoff_invalid"| O["Open the link again in the other system"]
  S --> I["GET /me/identities"]
  I --> D["DELETE /me/identities/{provider}"]
```

## Journeys

### J1. Somebody presses "open the shop" in another system

**Where they are.** In the other system; its module made a code and put it into a link.

1. The storefront opens with the code. The page takes it out of the address at once, so that it stays in
   no history and no referrer, and sends `POST /auth/handoff` with `{ code }`.
2. 200 `{ user, isNewUser: false }` and cookies, or tokens for a token client. `isNewUser` is always
   false, even when the module has just made the account.
3. With a second step: `twoFactorRequired` and [second-step.md](second-step.md).

**Result.** Signed in. The step-up window is **not** open: a module vouched, the person proved nothing.

**If, and else.**

| What is different                                                    | Answer                                  | What the person sees                            | Next                                                            |
| -------------------------------------------------------------------- | --------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------- |
| Used, older than its time (120 seconds by default), made up          | 401 `auth.handoff_invalid`              | "Open it again from where you came"             | The other system makes a new one                                |
| Account disabled or erased, or it got a role after the code was made | the same 401, and the code is spent     | The same                                        | **Dead end** by design; a role holder signs in by another door  |
| A link preview or scanner opened the page                            | depends on the page: the POST spends it | "Not valid"                                     | The page should wait for a press, or at least for script to run |
| Second click, reload, back button                                    | 401                                     | Must not be shown if `GET /auth/me` answers 200 | Nothing                                                         |
| Lost network after the server spent it                               | 401 on the repeat                       | "Not valid"                                     | `GET /auth/me`, else a new link                                 |
| Somebody else is signed in on this browser                           | 200, the cookies are replaced           | Suddenly another account                        | The page should name who is signed in now                       |
| The link was forwarded to a friend                                   | 200 for whoever is first                | The friend is in: the code is the whole proof   | End the session in [sessions.md](sessions.md)                   |
| More than ten in ten minutes from one address                        | 429 `RATE_LIMITED`                      | Wait                                            | Wait; the code may run out meanwhile                            |
| No code in the body                                                  | 400 `REQUEST_VALIDATION`                | "Not valid"                                     | New link                                                        |
| Documents became due                                                 | 200: asked by later calls, not here     | Asked at the next guarded step                  | Accept (15-data-support, documents)                             |

**What else changes.** Audit `identity.handoff_issued` when made and `identity.handoff_used` when spent;
a session. No login attempt, so it is in no history; the reactions to a sign-in (a guest's visit) run.

**Order and time.** The code is spent first, in one conditional write, and only then is the account
looked at. Two at once: one wins.

**Can it be taken back.** Sign out, or end the session.

### J2. Somebody disconnects an outside system

**Where they are.** My account, connected systems.

1. `GET /me/identities`: provider, its name in their language, when it was linked, when it last spoke for
   them. Not the id the provider has for them. Empty: "nothing is connected".
2. "Disconnect": `DELETE /me/identities/{provider}`. 200, and the row goes.

**Result.** The next time, that system does not open this account.

**If, and else.**

| What is different                                                                                                            | Answer                                                              | What the person sees                     | Next                                     |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------- |
| No other way in: no other identity, and no email or phone whose door is on (a code door, or a password door with a password) | 409 `identity.last_identifier`                                      | "Add an email first"                     | Add one (02-people), then again          |
| Not linked, already disconnected, somebody else's                                                                            | 404 `identity.not_linked`                                           | The row goes                             | Read again                               |
| Its module was removed from the instance                                                                                     | 200                                                                 | It can still be disconnected             | Nothing                                  |
| It stays signed in                                                                                                           | 200                                                                 | Sessions opened by it go on              | End them                                 |
| They press Google at the sign-in page again, same address                                                                    | linked again                                                        | It is back                               | By design: the address finds the account |
| Another system speaks for them again                                                                                         | a new account, if it may make one                                   | An empty account: "where are my orders?" | Absorb one into the other (02-people)    |
| In a support visit, ordinary or read-only                                                                                    | 403 `auth.a_support_session_may_not_do_this`                        | "Not during a visit"                     | Leave                                    |
| Session ran out                                                                                                              | 401 `auth.access_expired` or `auth.missing_or_invalid_access_token` | One refresh                              | Repeat                                   |

**What else changes.** Audit `identity.unlinked`; Google's mirror row goes too. No notice.

**Order and time.** The last-identifier rule is checked under a lock on the account, so two disconnects at
once cannot remove both last ones.

**Can it be taken back.** By signing in through that system again, where it finds the account.

## Seen as a product

1. **Fixed (F-010):** `/me/identities` is in `DENIED_PREFIXES` of `src/plugins/impersonation-denylist.ts`, so an ordinary visit may not remove an identity.
2. Disconnecting sends no notice and asks no proof, while "safe direction" (the route's own words) holds
   for the account and not for the owner: a thief in an open session can take the owner's only familiar
   door away when an unread email address is also on the account. (checked in code)
3. **Fixed (F-271):** `unlinkIdentityIfNotLast` counts an email or phone as a way in only where its code
   door is on, or its password door is on and the account has a password, so a person cannot disconnect
   into an account they cannot open (`src/repositories/identity/external-identity.repository.ts`).
4. The hand-off is in no login history and sends no notice of a new device. (checked in code)
5. Open question: should the page confirm "sign in as …?" before spending the code, against forwarded
   links?

## Operations told here

| Operation                          | Journey | Scenario document                                                              |
| ---------------------------------- | ------- | ------------------------------------------------------------------------------ |
| `POST /auth/handoff`               | J1      | [scenario](../../endpoints/scenarios/auth/POST_auth_handoff.md)                |
| `GET /me/identities`               | J2      | [scenario](../../endpoints/scenarios/profile/GET_me_identities.md)             |
| `DELETE /me/identities/{provider}` | J2      | [scenario](../../endpoints/scenarios/profile/DELETE_me_identities_provider.md) |
