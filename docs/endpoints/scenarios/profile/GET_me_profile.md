---
id: GET /me/profile
auth: user
feature: "—"
test: test/endpoint/account/profile.test.ts
dependsOn:
  - POST /auth/otp/verify
settings: []
i18n: per-locale
notes: "🔴 Unlike /profiles/{handle}, this response HAS a serialisation net — so a leak test can pass for the wrong reason."
---

# GET /me/profile — scenarios

- **Auth:** user
- **Depends on:** `POST /auth/otp/verify`
- **Test:** `test/endpoint/account/profile.test.ts`

## 🔴 There is a serialisation net here, and that changes what a leak test proves

`profileResponseSchema` declares its properties and does **not** open `additionalProperties`, so
fast-json-stringify removes anything the mapper grows that the schema does not name. That is the
opposite of `GET /profiles/{handle}` in the same bundle, which declares `additionalProperties: true`
and strips nothing.

The consequence is the trap the `do-bundle` brief describes, and it was measured here rather than
reasoned about. Three sabotages, three different answers:

| What was broken                                   | What caught it                                                                                |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `toProfileDTO` returns `passwordHash`             | **the compiler** — `TS2353`, excess property on `ProfileDTO`. Every test stayed green: 17/17. |
| the same, **and** the schema declares the key     | the tests — 4 red, including the exact-key-set assertions and `expectNoPii`                   |
| the E.164 pattern removed from the request schema | the tests — 1 red, naming `phone`                                                             |

So on this endpoint **no response-level test can see a mapper-only leak**, because the leak never
reaches the wire. Its guard is the return type; the schema's job is to make the mistake harmless,
and the tests' job is to catch the schema. The exact-key-set assertion is what does that — a `pii`
check over forbidden words would not, because the next field somebody adds will not be called
`passwordHash`.

🔴 **And the type guard has a hole the realistic regression fits through.** A spread —
`return { ...user, id: user.id, … }` — is not an excess-property error in TypeScript, so it compiles.
Here the schema still strips it. On `GET /profiles/{handle}`, which has no schema net, the same
spread compiles **and** ships, and the endpoint test is the only thing standing between it and an
anonymous caller. That is why the public profile's document asks for the whole serialised body and
this one asks for the key set: the two endpoints are guarded by different layers, and a scenario
copied from one to the other proves nothing.

`twoFactor` is the field that would carry a secret if any did: it is derived from the row that holds
`twoFactorSecret` and the recovery codes. The schema gives it two keys and S3 asserts it has two.

## `preferredLocale` and `effectiveLocale` are different questions

One is what the account chose and is stored; the other is what **this request** was negotiated in,
which `?locale=` or a header can change without writing anything. A single "locale" field would make
the language toggle look like a saved preference. S5 asks with `?locale=fa` and asserts the two
disagree — the only arrangement in which the pair can be told apart.

## The pending identifier is beside the current one, never instead of it

The half of the two-phase changes that this endpoint owns, and it is now a pair: `email` is the
address that signs the account in **today** and `phone` is the number that does, while a requested
change to either appears as `pendingEmail` / `pendingPhone` with its expiry (M34 T34.6b, #1086).
The proof that the old identifier still works for sign-in belongs to the flow suites in
`test/endpoint/account/email-change.test.ts` and `phone-change.test.ts`; what is asserted here is
the shape a client renders, because a UI reading `pendingPhone` into the `phone` slot is the same
bug one layer up — and on the phone it is the worse one, since the number in that slot is what a
person would type to sign in.

| #   | Given / When                                                 | Then                                                                        | Class  |
| --- | ------------------------------------------------------------ | --------------------------------------------------------------------------- | ------ |
| S1  | an account with names, phone, consent and metadata           | 200; the values, and the exact key set                                      | happy  |
| S2  | a **different** input: an account that has answered nothing  | 200; nulls rather than omissions — a form still binds                       | happy  |
| S3  | 🔴 an account holding a 2FA seed and a password hash         | neither appears in the body; `twoFactor` has exactly `enabled` and `policy` | pii    |
| S4  | no credentials, then a garbage bearer token                  | 401 both times                                                              | unauth |
| S5  | `?locale=fa` on an account whose stored preference is not fa | `effectiveLocale: fa`, `direction: rtl`, `preferredLocale` unchanged        | locale |
| S6  | 🔴 a change pending (AC 5)                                   | `email` is still the CURRENT address; the requested one is `pendingEmail`   | happy  |

**Not applicable:** `validation` (no body, no query beyond the shared `?locale`), `forbidden` (any
signed-in account may read its own; there is no capability above it), `notfound` (the route
addresses the caller — a deleted account is a 401, not a 404), `round-trip` (read-only), `conflict`,
`ownership` (no id to substitute; the PATCH's uniqueness case is where two actors matter),
`feature-gate`, `list`, `ratelimit` (app default).
