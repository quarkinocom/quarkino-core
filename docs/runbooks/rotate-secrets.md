# Runbook — rotating an instance's env secrets (M69 T69.5)

**What it is for:** replacing a secret that has been shared, leaked, or copied from another
instance, and knowing beforehand what the replacement breaks. Every instance owns its own secrets
(M23). One that shares a value with anything else is already compromised, whatever else is true.

**The tool:** `npm run bootstrap:secrets -- --rotate <KEY>` replaces one key in `.env` in place,
leaves every other line alone, makes the file owner-only (0600), and prints what the rotation ends.
It never prints a value. It rotates `JWT_SECRET`, `COOKIE_SECRET` and `OTP_PEPPER`. It **refuses**
`ENCRYPTION_KEY` (see below). It also refuses a key that is not in the file: the live value is
then set somewhere else (the host, a secret store), and a second copy here would change nothing
that runs.

After any rotation, **restart the API and the worker**. Both read the environment once, at start.

---

## What each rotation ends

Measured against the code (T69.5), not assumed.

| Key              | What stops working                                                                                                                                                                                                                                                                                                                                                      | Who notices                                                      |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `OTP_PEPPER`     | Every one-time code already sent. They are stored as HMACs under this pepper.                                                                                                                                                                                                                                                                                           | Anyone mid-sign-in or mid-phone-change: they ask for a new code. |
| `COOKIE_SECRET`  | Nothing today. No cookie is signed with it: the access token is a JWT and the refresh token is opaque.                                                                                                                                                                                                                                                                  | Nobody.                                                          |
| `JWT_SECRET`     | Every access token (15 minutes). **Sessions survive**: refresh tokens are opaque rows hashed with plain SHA-256, so each client's next request refreshes. IP blocks and abuse counters are **not** affected: addresses are hashed with an instance key of their own (`address_hash_key`, #1277). Proof-of-work challenges and local-storage upload URLs in flight fail. | Nobody signed in.                                                |
| `ENCRYPTION_KEY` | **Not rotatable here.** Every secret stored in the database (channel credentials, provider keys, the instance's own DB secrets) is sealed with it. A new key cannot open them.                                                                                                                                                                                          | —                                                                |

### Why `JWT_SECRET` no longer touches IP blocks

Until #1277 every IP-address hash was an HMAC under `JWT_SECRET`, so this rotation silently lifted
every single-address block. Addresses now have a key of their own, `address_hash_key`: a DB-stored
secret the instance mints for itself, sealed with `ENCRYPTION_KEY`, and never rotated by this tool.

---

## Rotating several keys (the shared-development-secrets case)

This is the order when every key must change, for example because this repository's development
`.env` and a client's delivery carried the same values. Least disruptive first:

1. `npm run bootstrap:secrets -- --rotate OTP_PEPPER`
2. `npm run bootstrap:secrets -- --rotate COOKIE_SECRET`
3. `npm run bootstrap:secrets -- --rotate JWT_SECRET`
4. **`ADMIN_PASSWORD`**: this is not a generated secret, and nothing reads it after the first
   install. Bootstrap never touches an account that exists (M71 T71.6), so a new value in `.env`
   followed by an install changes nothing: the install reports the instance as already
   bootstrapped. Change the password through the account instead. Signed in as that
   administrator, `PATCH /admin/auth/me` with the current and the new password, which also ends
   every other session. Without the current password, `POST /admin/auth/password-reset` mails a
   single-use link. Then delete `ADMIN_PASSWORD` from `.env`.
5. Restart the API and the worker.
6. **`ENCRYPTION_KEY`**: see the next section.

## `ENCRYPTION_KEY`

`--rotate ENCRYPTION_KEY` and `--force-encryption-key` both refuse, with the same message, and leave
the file untouched. There is no re-encryption path yet. On a database that holds **no** encrypted
rows (a database about to be recreated), the rotation is: delete the `ENCRYPTION_KEY` line from
`.env` and run `npm run bootstrap:secrets`, which generates it because it is absent. For this
repository's development database that happens at the M73 rebuild (T73.6).

On a database that holds data, do not. Every sealed setting becomes unreadable, and
`ensureDbSecret` refuses to re-provision over a blob that will not open, by design (#811).

---

## CI/CD

None of these keys lives in CI. Checked 2026-09-28 by variable **names** only (`glab api
projects/689/variables`): the project holds `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID` and
`S3_SECRET_ACCESS_KEY`, and the groups `quarkino/themes` and `quarkino` hold none. The stage deploy
(`.gitlab-ci.yml`) is built so that application secrets are generated on the box and never pass
through the pipeline. Keep it that way: a rotation should never need a CI edit.
