---
kind: migration
action: none
---

One migration, `20261013023608_refresh_tokens_family_started_at`, adds a nullable
`family_started_at` to `refresh_tokens` and fills it, from the row's own `created_at`, for every
live token of a session that was never refreshed. That is one `UPDATE` over the live rows of the
table, found by one pass over all of it, followed by `ANALYZE`; no column an earlier release reads
changes, so the previous release runs on the upgraded database as it did.

Left alone, an instance behaves as it did: a session lasts `REFRESH_TOKEN_TTL` from its last
refresh, with no upper bound. How long a session lasts is now two settings in the `auth` group,
neither seeded, each refused at the save when it is outside its bounds:

| Setting                  | Values          | Unsaved                          |
| ------------------------ | --------------- | -------------------------------- |
| `auth_session_idle_days` | 1 to 365        | what `REFRESH_TOKEN_TTL` says    |
| `auth_session_max_days`  | 0, or 1 to 3650 | 0: a session has no absolute end |

`auth_session_idle_days` is how long an unused session stays good. `auth_session_max_days` is the
longest a session lasts whatever the activity, counted from the sign-in that began it. An idle
lifetime longer than a non-zero maximum is refused, at whichever of the two is being saved. Both
are the instance's and cannot be overridden by an organisation. They hold every session, an
operator's as a customer's. `ACCESS_TOKEN_TTL` is unchanged and stays in the environment.

What an operator should know before saving a maximum:

- **It applies to sessions that already exist**, from each session's own start and not from the
  moment it is saved. A session older than the maximum is signed out at its next refresh, which is
  within one access-token lifetime. Saving `auth_session_max_days = 30` on an instance whose people
  have been signed in for months signs those people out.
- **The save does not say how many.** Count them first, for the maximum you mean to save (here 30
  days); the answer is the sessions that end at their next refresh:

  ```sql
  SELECT count(*) AS sessions_it_ends
    FROM refresh_tokens
   WHERE revoked_at IS NULL
     AND expires_at > (now() AT TIME ZONE 'UTC')
     AND coalesce(family_started_at, created_at) <= (now() AT TIME ZONE 'UTC') - interval '30 days';
  ```

- A session refreshed before this upgrade has no recorded start. It is held to the maximum from
  the creation of the token it holds, which is no later than the upgrade and no earlier than the
  session's true start.
- **A shorter idle lifetime applies from each session's next refresh**: a token already issued
  keeps the expiry it was issued with.
- A session past its end answers 401 `auth.refresh_expired`, as an unused one does. The answer of
  a sign-in and of a refresh (`refreshExpiresInSeconds`, the cookie's `Max-Age`) now says the
  token's real remaining life, which near a session's end is shorter than the idle lifetime.
