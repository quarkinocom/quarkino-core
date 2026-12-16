---
kind: migration
action: none
---

`20261011000910_session_transport` adds two columns to `refresh_tokens`: `transport`, not null
with the default `cookie`, and `device_id`, nullable. Every existing session is a cookie session
and stays one. On PostgreSQL 11 and later a column added with a constant default does not rewrite
the table, so the migration is quick whatever the number of sessions.

Nothing is asked of an instance that upgrades, and nothing changes for a browser. A client that is
not a browser can now ask for its session as tokens with the `X-Session-Transport: token` header
(`docs/api-contract-standards.md` §9).

Two answers change for every client, and a front end that matches on them should know:

- A request whose access token has **expired** is answered `401 auth.access_expired`. It used to be
  answered `auth.missing_or_invalid_access_token`, like a missing one. The status and the `code`
  (`UNAUTHORIZED`) are the same.
- A request that carries **both** an `Authorization` header and an `access_token` cookie is
  answered `400 auth.two_transports`. It used to be authenticated by the header, and the cookie
  was ignored.
