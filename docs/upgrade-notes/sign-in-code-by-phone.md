---
kind: migration
action: none
---

One migration, `20261011145225_otp_tokens_by_identifier`, adds `phone`, `challenge_id` and
`code_length` to `otp_tokens`, drops the `NOT NULL` from its `email`, and builds two indexes. The
table holds sign-in codes that live for minutes and are purged by retention, so the indexes are
built in place. No row is rewritten. Nothing is asked of an instance that upgrades.

Left alone, an instance behaves as it did: a code goes to an email address, has six digits, lives
ten minutes and allows five tries. Each of those is now a setting in the `auth` group, and a value
outside its bounds is refused when it is saved:

| Setting                         | Values                         | Default |
| ------------------------------- | ------------------------------ | ------- |
| `auth_otp_identifiers`          | `email`, `phone`, or both      | `email` |
| `auth_otp_code_length`          | 4 to 8                         | 6       |
| `auth_otp_code_ttl_seconds`     | 60 to 900                      | 600     |
| `auth_otp_resend_after_seconds` | 0, or 30 to 300                | 0       |
| `auth_otp_max_attempts`         | 3 to 10                        | 5       |
| `auth_default_calling_code`     | a country calling code, digits | none    |

To sign people in by phone: configure an SMS channel, set `auth_otp_identifiers` to `phone` (or
`email,phone`), and set `auth_required_identifiers` to what an account must have
(`docs/upgrade-notes/accounts-without-an-email.md`). A number typed without its country code is
accepted only once `auth_default_calling_code` is set. The code is sent by the new event
`auth.otp_code_sms`, whose English and Persian templates are seeded; on a gateway that sends
approved patterns, that is the event a pattern is bound to.

Three things change for every instance:

- `POST /auth/otp/request` answers a challenge beside its `message`, and `POST /auth/otp/verify`
  accepts `{ challengeId, code }`. `{ email }` and `{ email, code }` work as before.
- `auth_registration_open`, which `GET /auth/config` has described since 1.0, is now enforced by
  the code door: turned off, a first sign-in makes no account, and a request for an identifier
  with no account is answered as any other and sent nothing. It is on by default.
- The development-only log line that printed a sign-in code is removed. In development the code
  is read from the message, as in production.
