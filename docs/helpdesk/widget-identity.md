# A site's signed-in user at a chat widget (`jwt` identity mode)

- **Status:** built by #183 D9, within D-011 (shared-foundations §6 and the D2 security review's rule 5).
- **Code:** `src/services/helpdesk/chat/site-token.ts` (the token),
  `src/services/helpdesk/chat/visitor-identity.service.ts` (the visitor it names).
- **What a page does:** [`widget-example/README.md`](widget-example/README.md).

## The question

A widget embedded in a site with its own sign-in should know the person the site knows, so that
they see one history on every browser and device, without the site handing the core a credential
that never expires. Three things had to be chosen: what the site sends, what visitor it maps to, and
how long it lives.

## What mature products do **[cited]**

- **Intercom** first used `user_hash = HMAC-SHA256(secret, user_id)`, a value that never expires.
  It now recommends a **JWT signed HS256** with the workspace's secret, carrying the user's id and an
  `exp`, passed to the messenger on boot; rotating the secret revokes every token, and once it is
  enforced an unsigned user is refused (1, 2).
- **Zendesk messaging** has the site sign a JWT with a key it issued, carrying `external_id`
  (stable, unique, at most 255 characters). The person is recognised as the same user across
  devices and browsers by that `external_id`; the widget asks the site for a fresh token through a
  callback, and a refused token makes the widget fall back to an anonymous visitor (3, 4).
- **Crisp** verifies a user's email with an HMAC-SHA256 signature of it that the site computes (5):
  like Intercom's legacy hash, it has no expiry. **Chatwoot** uses an HMAC of an identifier with no
  timestamp, and its own tracker records the replay gap that leaves (6).

The common shape: the site's backend vouches for its user with a secret only it and the chat
provider hold; the user's stable id on the site is the key; a timestamp bounds the vouching.

## The decision

1. **A JWT, HS256 only, signed with the widget's secret.** The secret is the one D2's
   `rotate-secret` makes, sealed on the widget's row. The verifier is an established library
   (`fast-jwt`, already in the tree beneath `@fastify/jwt`) pinned to `HS256`; `none`, other HMAC
   sizes and public-key algorithms are refused, and the header is checked again after.
2. **Required claims.** `exp`, at most **ten minutes** ahead (30 s clock tolerance), as
   shared-foundations §6 proposed; `aud`, exactly the widget's public key, so a token for one widget
   is refused at another even under the same secret; `sub`, the site's id for its user, 1 to 255
   characters (Zendesk's bound). `iat`, when given, may not be in the future nor more than ten
   minutes before `exp`; `nbf`, when given, must have passed. Every refusal is the same 401 an
   unknown visitor token gets.
3. **One visitor per (widget, site user id).** `HelpdeskVisitor` is unique on
   `(organizationId, widgetId, externalId)`. The same person on two browsers is one visitor, so one
   history; two `jwt` widgets of one organisation, each with its own secret and so its own namespace
   of user ids, never share one. This is Zendesk's `external_id` model, scoped to the widget because
   the secret is.
4. **Presented on every call, in `X-Helpdesk-Visitor`.** The page sends the signed token where an
   anonymous visitor sends its visitor token, on every call, and asks the site for a fresh one when
   it nears its expiry (Intercom's and Zendesk's pattern). No visitor token is minted for a site
   user: there is no long-lived bearer credential for the cross-device identity, and rotating the
   secret ends every browser's access from the next call.
5. **Never an account of this instance.** The token names the site's user. Nothing in it is
   matched against `users`: an id or an email equal to an account's opens none of that account's
   conversations, and no session is read beside it (linking is `instance_session`'s alone).

## The trade-offs

- **Cross-device history means a stolen token opens it.** One visitor per site user is what makes
  the second browser see the first one's chats; a token copied from either opens both, for at most
  its ten minutes. The site's own session is what protects the token; the lifetime bounds a leak.
- **No single-use `jti`.** Shared-foundations §6 proposed a replay guard on `jti`. A token presented
  on every call is replayed by design, so a single-use guard would refuse the second call; the bound
  lifetime replaces it. A per-call guard would need the exchange model (a token traded once for a
  per-browser credential), which brings back a long-lived bearer and outlives a rotation.
- **No overlap at rotation.** A site that rotates must switch before it signs again, as D2 decided
  for the secret. A key id (`kid`) and two live secrets would allow an overlap; not built.
- **The site's word is trusted for `name` and `email`.** They are kept on the visitor for the
  operator to read, as the site's latest word, and link nothing. A name typed at the pre-chat form
  is never kept on a site user's visitor, so its `name` is only ever the site's: the desk shows it,
  where the conversation holds none, as `requester.identity: "site"`. Its `email` is not: a
  transcript may keep a typed address there when the token gave none, so the desk does not show it.
- **An anonymous chat is not merged into the site user's** when the person signs in on the site: the
  two visitors stay apart. Merging on sign-in is what `instance_session` does for this instance's
  accounts; for a site's users it would need the site to vouch for the anonymous token too.

## Sources

1. Intercom, identity verification, https://developers.intercom.com/installing-intercom/web/identity-verification
2. Intercom, migrating to messenger security with JWTs,
   https://www.intercom.com/help/en/articles/10807823-migrating-from-identity-verification-to-messenger-security-with-jwts
3. Zendesk, enabling authenticated visitors in the Web Widget,
   https://developer.zendesk.com/documentation/zendesk-web-widget-sdks/sdks/web/enabling_auth_visitors/
4. Zendesk, setting up user authentication for messaging,
   https://support.zendesk.com/hc/en-us/articles/4411666638746-Setting-up-user-authentication-for-messaging
5. Crisp, identity verification, https://docs.crisp.chat/guides/chatbox-sdks/web-sdk/identity-verification/
6. Chatwoot, identity validation, https://www.chatwoot.com/docs/website-sdk/identity-validation ;
   the replay gap, https://github.com/chatwoot/chatwoot/issues/5479
