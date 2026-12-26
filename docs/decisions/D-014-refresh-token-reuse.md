# D-014 — A refresh token presented twice

- **Status:** accepted on 2026-12-26.
- **Author:** Quarkino Core maintainers
- **Date:** 2026-12-26
- **Issue:** quarkinocom/quarkino-core#205

## The question

A refresh token is exchanged once: `POST /auth/refresh` revokes it and issues its successor. When the
old one is presented again, either somebody else holds a copy, or its owner never received the answer.
The server cannot tell which. What does it end, how long does it give the owner to ask again, and who
is told?

Until now a replay ended **every** session of the person, at once and in silence. One answer lost to a
proxy's 502 signed an operator out on all their devices, several times an hour, and nothing said why.

## How a session is stored

A session is a chain of `RefreshToken` rows. A sign-in writes the first; each rotation writes the next,
copies the session's start (`familyStartedAt`) and names it on the old row (`replacedByTokenId`). At most
the last row is live. An access token names the row it was issued with (`sid`), and is refused once that
row is revoked, so ending the chain's last row ends the session on its next request.

## What others do

- **RFC 9700** (OAuth 2.0 Security Best Current Practice), [§4.14.2](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.14.2):
  the server keeps the relationship between a rotated token and its successor; when an invalidated one is
  presented it cannot determine which party did it, and revokes the **active refresh token**, so the
  client must obtain a new grant. The unit is the grant, not the person.
- **Okta**, [refresh token rotation](https://developer.okta.com/docs/guides/refresh-tokens/refresh-token-rotation/):
  a grace period of **30 seconds by default, 0 to 60**, because a new token may not reach the client on a poor
  network. After it, reuse invalidates the most recently issued refresh token and the access tokens issued since
  the person authenticated, and is written to the System Log.
- **Supabase Auth**, [sessions](https://supabase.com/docs/guides/auth/sessions): a reuse interval of 10
  seconds by default; a replay inside it, or of the parent of the active token, is given the **active token**.
  Any other reuse ends the whole session, that session only.
- **Auth0**, [rotation](https://auth0.com/docs/secure/tokens/refresh-tokens/configure-refresh-token-rotation): the
  overlap (`leeway`) is disabled by default.

## The decision

1. **A reuse ends its own session, and no other.** The chain is followed forward from the token presented and its
   live end is revoked. The person's other sessions were signed in by themselves and share no token with it:
   ending them protects nothing the replay put at risk, and made one lost answer cost every device.
2. **The window is 30 seconds by default** (`auth_refresh_reuse_seconds`, 0 to 60, 0 is off). It has to outlast a
   client that sees its request fail and asks again, and a second tab that woke at the same moment. Ten seconds
   does not cover a timed-out request and its retry; sixty doubles what a thief may use for no case we have seen.
   It is Okta's default, in the range Okta allows.
3. **Inside the window the answer is the successor already issued, never a new one.** Two answers cannot become
   two living chains: whoever replayed holds the same token as whoever rotated, and the next of them to
   present it after the other moved on, outside the window, ends the session for both. Only the token
   just rotated is answered; an older one is a reuse whatever the clock says.
4. **Two refreshes of one live token at the same moment are one rotation.** The claim, the successor and the link
   between them are one transaction; the loser waits for it and is answered as a replay inside the window. With the
   window off it is refused `auth.refresh_invalid` and nothing is ended.
5. **Both are in the audit log.** `account.session.reuse_ended`, once for the session it ended, and
   `account.session.reuse_answered` for each replay answered inside the window, with the session's id, the address, the
   user agent and when the token was rotated. No actor: whoever presented it proved nothing. Never a
   token or its hash. The first is also in the person's own activity.
6. **The session that was ended says why.** Its row keeps `endReason: reuse`, and its next refresh is 401
   `auth.refresh_reused`, not `auth.refresh_invalid`: the key means "this session was ended because a token of it was
   used twice", whichever of the two is asking.

## What it costs

A thief who presents a stolen token within 30 seconds of its rotation is answered, and holds the owner's
session until one of them presents a token the other has already exchanged, more than 30 seconds later. That is
the next refresh in nearly every case, about fifteen minutes on. Before, with the window off, the theft was found at
the replay. The trace in the log is what is left in between, and an instance that wants the strict rule sets
the window to 0. The better answer, tokens bound to a key the client holds (RFC 9449, DPoP), is not built.

A successor is kept for the window in Redis, encrypted with the instance's secret box, because the database holds
only its hash. With Redis away a replay is read as a reuse: the session ends, and only that one.

## Not done

- A session's rows are found by walking the chain, in one recursive query, not by a family id. An id would need a
  backfill and answers nothing the chain does not.
- The person is not sent a notice. They see it in their activity and at the sign-in page.
