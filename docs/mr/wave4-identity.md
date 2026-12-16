## Summary

Wave **A — Identity**: auth, second factors, sessions, account takeover and guest-order access.
Twenty-one issues, nineteen tasks, one branch. Four of the five highest-consequence items needed a
product decision before any code could be written; those decisions are taken, argued and recorded in
`docs/milestones/wave4-identity.md` §9 — twelve of them, each with the option that lost and why.

Three doors, two gates: before this, `POST /auth/google` called neither the eligibility check nor the
second-factor composer, and `POST /auth/otp/verify` called one of the two. A banned account signed in
through Google with a full session; an account with a passkey enrolled signed in through Google with
no second factor at all. Both are closed, behind one shared gate that a registry now holds to five
call sites by `file::function::symbol`.

The wave also carries two entirely separate repairs that are the reason the takeover family exists:
a **guest order was addressable by its id alone**, and its id was `count + 1`.

## Scope

W4.1 – W4.19, breakdown in `docs/milestones/wave4-identity.md`, close-out map in its §10. Twenty-five
commits, each repair in its own. The `_meta` registries added here are three: the token-mint sites,
the nested-path parent check, and the catalogue-refusal census.

## Key changes

### The sign-in doors

| Surface                                      | Before                                 | After                                       |
| -------------------------------------------- | -------------------------------------- | ------------------------------------------- |
| `POST /auth/google`                          | no eligibility, no second factor       | both, through the shared gate               |
| `POST /auth/otp/verify`                      | no eligibility check                   | refused with the answer a wrong code gives  |
| `POST /auth/password` (customer)             | could not answer its own challenge     | the anti-automation proof rides in the body |
| a second-factor challenge                    | reusable                               | spent once, recorded                        |
| the `email_verified` claim on a Google token | asserted by a test that could not fail | asserted, with the test sabotage-verified   |

### Sessions, credentials and recovery

- **Revoking a session ends it on the next request**, not when the access token expires. The access
  token carries `sid`; both guards check it — and the check landing in only one of them is recorded
  below, because it was the wave's worst near-miss.
- **The admin's login email is a credential**: moving it needs the current password or a step-up.
- **A password change ends every other session**, and raises an event the account owner receives.
- **An administrator can recover their own password** — a new two-route flow, its own token column
  set, a conditional `updateMany` consume, and bespoke ceilings.
- **A passkey-only account has a way back.** Five guards were keyed on one field; the recovery path
  no longer depends on the factor that is missing.
- **The 2FA status and the login flow give one answer**, verified against the flow rather than copied.

### Account takeover, from the outside

- **A guest order needs its cart token**, not just its id. `Order.guestTokenHash` plus a single
  `mayActOnOrder` that both payment paths ask.
- **The order number carries its own entropy** — `<prefix><year>-<ordinal>-<5 random>` over a
  30-symbol alphabet with no character a person can misread. The ordinal stays, because operators
  read these as a sequence; the invoice sequence is separate and untouched, which is what made this
  option available at all.
- **Moving a customer's email is visible from both ends**: the old address is told, before the column
  moves.
- **Demotion and the grants agree with the words** — the response carries the resolved grants, and a
  demotion applies the same outranking rule a deletion does.
- **A path that names a case checks the case.** The `{id}` segment was in the type and used nowhere.

### One rule over the refusal-shape family

Three issues on three services reported the same property, and one of them sits on the route next
door to a route whose own comment already names the pattern an oracle. So the deliverable is a
census, not three patches: `test/endpoint/_meta/catalogue-refusals.test.ts` derives every place a
caller is refused by comparing their grants against a definition's own `permission`, and requires
each to be declared `hide` or `exempt` with a reason.

It found **two surfaces the issues did not**: the report annotations (reachable with a GET, the
cheapest probe of the four) and the direct export request path — whose own sibling callers had
already worked around the problem locally, one of them catching the refusal to rethrow a 404 with the
comment _"so the surface does not confirm what the catalogue withheld"_. Three places agreeing
pairwise and disagreeing globally is what per-issue fixes produce.

The timeline case is **exempted**, with the reasoning written at the lookup it is about: its ids are
cuids and its vocabulary is public to every admin, so there is no withheld set to recover.

### Two oracles narrowed, with the limit stated

- **OTP verify** no longer says whether a code is in flight for an address. Both refusals are now
  byte-identical; the precise reason moved to the log.
- **`PATCH /me/profile`** meters phone-number changes, six per account per hour, fail-closed. This
  **narrows** the enumeration and does not close it, and the route description, the milestone doc and
  the versioning entry all say so: closing it needs the two-phase shape the email change uses, and
  that verification flow does not exist. Filed separately during this work: the same endpoint writes
  a sign-in identifier with no verification at all.

## Testing & verification

`npm run gate` — **10 of 10**, `14 097` tests passing, 104 skipped, on the final commit.

Every repair was sabotage-verified: the code is broken, the guard is watched to fail, and the file is
restored with `git checkout --`. Where a scenario pinned the old behaviour it was **inverted rather
than deleted**, and each inversion carries its own premise — a positive control proving that two
identical refusals do not match merely because nothing works.

## Behaviour / compatibility

**Breaking, and labelled.** Ten entries were added to `docs/api-versioning.md`, each with its
before/after table and its argument. The versioning gate is green, which is not the same thing — it
reports shape changes, and several of these change an answer a caller can observe without changing a
schema. That is exactly the case the file exists for.

## Migrations & ops

Two, both additive:

- `20260916110000_admin_password_reset` — three nullable columns on `User`.
- `20260916120000_order_guest_credential` — one nullable column on `Order`.

No backfill, no one-off script, no new environment variable. Orders numbered before this keep their
old format and keep the old property; the space closes as they age out of usefulness.

## Security

The whole wave. Named plainly, the four worst things it repairs: a banned or GDPR-erased account
could sign in through Google and have its profile served back; a revoked session kept working until
its token expired; anybody holding one order number held the range, and a guess returned a named
buyer's delivery address; and an administrator's login email — the thing a password reset is sent to
— could be moved without presenting anything.

## Reviewer guide

Start with `docs/milestones/wave4-identity.md` §9: the twelve decisions, each with the option that
lost. Then `src/services/auth/sign-in-gate.ts` and its registry, then
`src/services/checkout/order-access.ts`, then `test/endpoint/_meta/catalogue-refusals.test.ts` — the
first is the shape of the sign-in half, the second of the takeover half, the third of the rule half.

## 🔴 Three findings worth the reviewer's attention

1. **A repair that landed in one guard and not the other.** The session check went into
   `authenticate` and not `authenticateAdmin`, so a revoked ADMIN session kept full panel access
   after the fix that was meant to end it. Every scenario on that issue is a customer one, which is
   why its own tests were green. It was found by the NEXT task's test.
2. **A data literal that looks like a spread and is a whitelist.** The guest credential was added to
   `CreateOrderInput`, typechecked cleanly, and was silently dropped — so every guest order refused
   its own guest. The write next to it carries a comment warning about precisely this.
3. **Most first-attempt test failures measured something other than the property they claimed** — a
   permission gate standing in for a rank guard, a schema bound standing in for a password policy,
   `expect(NaN).toBe(NaN + 1)` passing because `Object.is(NaN, NaN)` is true. Each is written up in
   §10, and the general shapes have gone to `docs/milestones/lane-contract.md`.

## Checklist

- [x] All ACs met
- [x] Green gate: 10 of 10, 14 097 tests
- [x] Docs, OpenAPI and the endpoint artefacts regenerated
- [x] Every break argued in `docs/api-versioning.md` before the label was applied
- [x] Each repair sabotage-verified

## Refs

Every one of these is also carried by its own commit, which is the vector that has been observed to
execute a list longer than four. This list is the reader's map and the belt to that brace.

Closes #803
Closes #804
Closes #805
Closes #816
Closes #817
Closes #834
Closes #835
Closes #836
Closes #838
Closes #841
Closes #853
Closes #856
Closes #857
Closes #862
Closes #864
Closes #870
Closes #875
Closes #946
Closes #998
Closes #1004
Closes #1050
