# Signing in and account security

How a person gets into the instance, stays in, proves it again for something sensitive, sees who else
is in, and gets out. It covers three sides at once: the sign-in page anybody can open, the "security"
pages of a person's own account, and the back office's own sign-in and its abuse screens.

## Who takes part

| Who                      | What they do here                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| **Visitor**              | Opens the sign-in page, asks for a code, uses a password, Google or a hand-off link                              |
| **Account holder**       | Manages password, second step, passkeys, sessions, trusted browsers, outside identities, contact numbers         |
| **Administrator**        | Signs in to the panel with email and password, changes own email, password and panel language, resets a password |
| **Security operator**    | Holds `security.list` (reads) or `security.edit` (block, lift): attempts, abuse policies, address blocks         |
| **Operator on a visit**  | Acts as a customer for at most ten minutes and is refused every security write; leaves with "stop"               |
| **A module**             | Issues hand-off codes for people it verified in another system                                                   |
| **The instance's owner** | Chooses, in the instance-only settings group `auth` and the security settings, which doors exist and how strict  |

One account table serves customers and administrators (`role` is `CUSTOMER` or `ADMIN`). A customer
door does not refuse an administrator; the administrator door refuses everybody else.

## The features, and how they meet

```mermaid
flowchart TD
  V["Visitor"] --> SI["Signing in: code, password, Google"]
  V --> HO["Hand-off link"]
  A["Administrator"] --> AD["Administrator access"]
  SI --> S2["Second step and trusted browsers"]
  HO --> S2
  AD --> S2
  SI --> SE["Sessions"]
  HO --> SE
  AD --> SE
  S2 --> SE
  SE --> PW["Password and step-up"]
  SE --> TF["Authenticator and recovery codes"]
  SE --> PK["Passkeys"]
  SE --> ID["Outside identities"]
  SE --> PH["Contact numbers"]
  SE --> HI["Account history"]
  TF -. "makes the next sign-in ask" .-> S2
  PK -. "makes the next sign-in ask" .-> S2
  SI -. "failures are counted" .-> AB["Abuse control"]
  AD -. "failures are counted" .-> AB
  AB -. "blocks an address" .-> V
```

## Records and the states they move through

### A session

A session is not a row of its own: it is a chain of refresh tokens. The access token names the row it
was issued with, and is refused the moment that row is revoked or expired
[src/plugins/auth.plugin.ts, src/services/auth/token.service.ts].

```mermaid
stateDiagram-v2
  [*] --> Live: a door opened it
  Live --> Live: refresh (old row revoked, new row linked)
  Live --> Revoked: sign out, ended by the owner, by support, by a password change
  Live --> Expired: idle or maximum lifetime passed
  Revoked --> AllRevoked: an exchanged token is presented again
  Expired --> [*]
  Revoked --> [*]
  AllRevoked --> [*]
```

A token that was ended rather than exchanged (signed out, ended by the owner) is only refused when it
is presented; the account's other sessions stay. A refresh for an account that is disabled or erased
revokes all its chains.

The default lifetimes are 15 minutes for the access token and 30 days for the refresh token.
`auth_session_idle_days` replaces the second; `auth_session_max_days` (0 is none) ends a session a
number of days after it began, however busy it was, and applies to sessions already open.

### A one-time code

`issued` → `consumed` (right code), `locked` (wrong `auth_otp_max_attempts` times, default 5) or
`expired` (`auth_otp_code_ttl_seconds`, default 600). Codes do not replace one another: each challenge
stands until its own end.

### A second step

```mermaid
stateDiagram-v2
  [*] --> None
  None --> Pending: setup
  Pending --> Pending: setup again (new secret)
  Pending --> Authenticator: enable with a right code
  None --> PasskeyOnly: first passkey (recovery codes shown)
  Authenticator --> Both: passkey added
  PasskeyOnly --> Both: setup and enable
  Both --> PasskeyOnly: disable
  Authenticator --> None: disable
  PasskeyOnly --> None: last passkey removed
  Both --> Authenticator: passkeys removed
  Authenticator --> None: an operator removes it
  PasskeyOnly --> None: an operator removes it
  Both --> None: an operator removes it
```

### An address block

`live` → `lifted` (an operator) or `expired` (its time passed). The row is kept either way, because
the next automatic block of the same address is longer for it. A first automatic block covers the
action that tripped it; a second within 24 hours, or a trip of the sum across actions, covers every
action (`*`). Lifting a block resets the counters it was earned from.

## Rules that hold in every file here

- **Two transports.** A browser gets `HttpOnly` cookies (`access_token` on `/`, `refresh_token` on
  `/auth`). A client that sends `X-Session-Transport: token` gets the pair in the answer and no cookie.
  A request carrying both an `Authorization` header and the access cookie is 400
  `auth.two_transports`, on every guarded route. The administrator's sign-in is always cookies.
- **Origin.** A write that carries a cookie from a browser origin that is not listed is 403
  `auth.origin_not_allowed` before anything else happens [src/plugins/cors.plugin.ts].
- **The four 401s of a session.** `auth.access_expired` (refresh once and repeat),
  `auth.missing_or_invalid_access_token` (missing, forged, ended session, disabled or deleted account),
  `auth.support_session_has_ended`, `auth.user_gone`. Any other 401 key is about what was typed, and
  must not be answered by a refresh. In a browser the access cookie ends with
  its token, so a lapsed session usually answers `auth.missing_or_invalid_access_token` there.
- **Support visits.** Inside one, every write under `/me/security`, `/me/identities` and `/me/profile`
  is 403 `auth.a_support_session_may_not_do_this`, whether the visit's token comes as a cookie or as
  `Authorization: Bearer`, and so are the sign-outs; a read-only visit is refused
  every write but the stop. Each refusal is recorded with both identities.
- **Limits.** Each door below names its own limit, counted per IP address (behind a proxy, the
  forwarded address only when `TRUST_PROXY` is `true` or lists the proxy; the lockout and the sign-in
  log see the same address). Beyond it: 429
  `RATE_LIMITED` with `Retry-After` and `details.retryAfterSeconds`. The rest use the ordinary tiers
  ([RATE-LIMITS.md](../../endpoints/RATE-LIMITS.md)). A blocked address gets the very same answer.
- **Language.** Messages follow the request's language; keys do not change. A right-to-left panel
  still shows codes, secrets, numbers and addresses left to right.

## The files

| File                                                           | What a person sets out to do                                                |
| -------------------------------------------------------------- | --------------------------------------------------------------------------- |
| [signing-in.md](signing-in.md)                                 | Get in, or make an account: code, password, Google; confirm an address      |
| [second-step.md](second-step.md)                               | Pass the second step, remember this browser and forget it again             |
| [authenticator-and-recovery.md](authenticator-and-recovery.md) | Turn the authenticator app on and off, keep recovery codes                  |
| [passkeys.md](passkeys.md)                                     | Add and remove passkeys                                                     |
| [sessions.md](sessions.md)                                     | Stay in, sign out, end a device, leave a support visit                      |
| [password-and-step-up.md](password-and-step-up.md)             | Have a password or none, prove it is you again                              |
| [account-history.md](account-history.md)                       | Read what happened to the account                                           |
| [identities-and-hand-off.md](identities-and-hand-off.md)       | Come in from another system, see and remove outside identities              |
| [contact-numbers.md](contact-numbers.md)                       | Keep the phone numbers others may use                                       |
| [administrator-access.md](administrator-access.md)             | Get into the back office, keep the own credentials, recover a lost password |
| [abuse-control.md](abuse-control.md)                           | See attacks, block an address, undo it                                      |

## Neighbours

- **02-people**: an operator's view of one person's sessions and activity, starting a support visit,
  absorbing one account into another, and the change of the sign-in email or phone
  (`/me/profile/email`, `/me/profile/phone`), whose confirmation link ends in
  [signing-in.md](signing-in.md).
- **03-governance**: roles and permissions, the audit log that records the acts named here.
- **04-instance**: the settings and features that switch these doors.
- **14-messaging**: channels and templates of every notice named here.
- **12-buying**: the guest's order history that is joined to an account once its address is verified.

All folders are listed in [../README.md](../README.md).

## What to know first

The five most serious points found when these files were written are fixed: a suspicious sign-in is
challenged until its code is answered ([signing-in.md](signing-in.md)); the support-visit rules read the
`Bearer` token too, and a device ended by its owner signs out nobody else ([sessions.md](sessions.md));
replacing the authenticator or adding and removing a passkey needs a step-up
([authenticator-and-recovery.md](authenticator-and-recovery.md), [passkeys.md](passkeys.md)); and
automatic blocks are enforced, while a made-up cookie lifts none ([abuse-control.md](abuse-control.md)).

What is still open is told in "Seen as a product" of each file, for example: disconnecting an outside
identity asks no proof and sends no notice ([identities-and-hand-off.md](identities-and-hand-off.md)),
a password reset keeps remembered browsers ([second-step.md](second-step.md)), and an administrator
may come in by the customer's code and Google doors
([administrator-access.md](administrator-access.md)).
