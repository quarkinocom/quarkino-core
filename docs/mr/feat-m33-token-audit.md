## Summary

T33.4d — prove, mechanically and permanently, that no authorisation data enters a token.

The precedent platform packed roles into its JWT payload until the token could no longer be parsed.
The size was how they found out, not what was wrong: **a token that carries what a caller MAY DO
keeps saying so after the answer changes**, so revoking a role would mean waiting out an expiry.
T33.4b resolves capabilities and memberships from rows on every request precisely so a suspension
lands on the _next_ one — and that property holds only while the token stays a name.

## Scope

One commit. Closes #144. No production code changes: this task adds the guard that keeps a property
the code already has.

## Two guards, because either alone is weak

**What the tokens ARE.** Minted for real against a user in twenty organisations, decoded, and
checked against an **allow-list** — not a denylist, which misses the claim nobody thought of.

| Token                              | Claims                                                | Why                                                     |
| ---------------------------------- | ----------------------------------------------------- | ------------------------------------------------------- |
| Access                             | `userId`, `iat`, `exp`                                | a name and a lifetime                                   |
| Refresh                            | none — an opaque random string                        | its meaning lives in a row; no payload to leak into     |
| Challenge (2FA, WebAuthn, step-up) | `userId`, `purpose`, `ctx`, `challenge`, `iat`, `exp` | names the surface it is for, never the powers behind it |

The refresh-token assertion is deliberate rather than incidental: the day it becomes a JWT is the
day it needs this audit too, and the test says so.

**Where tokens are MADE.** A runtime test covers the five `jwt.sign` calls that exist today and says
nothing about the sixth. So the file also reads every call site out of `src/` and fails on a claim
outside the declared set — **walking the tree** rather than trusting a hand-kept list, so a sign site
added in a NEW file is caught too. That is what makes this permanent rather than a snapshot, which
is what the goal asked for.

## The size assertion is relative, not just absolute

A token for a user in twenty organisations is **byte-identical in length** to one for a user in none.
A payload that grew even slightly with memberships fails there long before it grew enough to break a
header limit. An absolute bound (400 bytes, against ~230 actual) sits underneath so the check still
means something if the relative one is ever weakened, and a two-user test proves the comparison is
not between constants.

## Two mistakes the guard found in itself

`jwt.decode` **throws** on a non-JWT rather than returning null, so the refresh assertion had to
expect the refusal.

And the first call-site regex matched `name:` only — missing ES6 shorthand, which is exactly how
`{ userId }` is written, so it reported that the access token signs nothing at all. A guard that
cannot see the claim that matters most is worse than no guard.

Both surfaced by running the thing against a deliberate regression instead of reading it.

## Verified against three regressions

| Regression                                     | Fails                          |
| ---------------------------------------------- | ------------------------------ |
| `{ userId, roles: [...] }` in the access token | 3 tests (AC1, AC2, call sites) |
| A payload that grows with memberships          | 4 tests (AC1, AC2, both sizes) |
| A new sign site in a new file                  | the tree walk, naming the file |

## One DoD clause missed, recorded rather than ticked

> the test lands in the same MR as memberships, not later

T33.4c merged as `!74` before this was written, so the audit is one MR later. The intent of that
clause was that memberships must not ship with the token unaudited; the gap was one MR and no
release, and the audit shows the token never carried any of it. The milestone doc records it as
**missed**, not done — a DoD ticked because it was inconvenient is a DoD that stops meaning
anything.

## Docs

`docs/authorization.md` gains "A token is a name, not an answer" — the claim table, why it is a
security rule before a size rule, and a row in the enforcement table.

## Verification

`377 files / 2922 tests green at TEST_WORKERS=4` (+1 file, +11 tests — this audit). Typecheck, lint
and prettier clean.
