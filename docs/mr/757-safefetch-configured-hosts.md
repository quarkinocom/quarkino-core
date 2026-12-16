# #757 — Route the four operator-configured `fetch` call sites through `safeFetch`

**Branch:** `fix/757-safefetch-configured-hosts` · **Base:** `6a3f2b68`
**Issue:** #757, filed by M65 T65.5 (#503) rather than fixed inside it.

## Summary

M65 built the outbound boundary and found that the milestone's own premise was wrong: there were ten
raw `fetch` call sites, **four of them to a host an operator configures**. Those four are the ones an
operator could point at the cloud metadata service — from inside the network perimeter, with the
instance's own credentials as the ceiling. They now go through `safeFetch`, and
`RAW_FETCH_EXEMPTIONS` holds only compiled-in hosts.

## The decision this turned on

The revalidation webhook is why this was filed rather than done in M65: **a storefront that lives
beside this server is a normal deployment** — a sibling container, a compose service name, a box on
the LAN — and the boundary refuses private addresses. Converting it unchanged would have silently
stopped revalidation on those instances.

The answer is a named setting, not an exemption:

|                                    |                                                                                               |
| ---------------------------------- | --------------------------------------------------------------------------------------------- |
| `revalidate_allow_private_network` | `BOOLEAN`, group `frontend`, **default off**                                                  |
| what it widens                     | private **and loopback**, and nothing else                                                    |
| 🔴 what it never widens            | **the cloud metadata service**, the rest of link-local, reserved, multicast, broadcast, NAT64 |

A storefront is never at `169.254.169.254`, so there is no legitimate use to weigh against the risk —
which is why no setting reaches it. The opt-out is not "turn the boundary off"; it is "this
deployment has an internal storefront", which is a much smaller claim and the only one an operator
needs to make. The three automation providers get **no opt-out at all**: an automation endpoint on a
private network is not a supported deployment, so their boundary is unconditional.

## What the boundary gained

All four callers `POST` JSON and read the answer, and `safeFetch` was GET/HEAD-only with the body
deliberately discarded. Three additions, each bounded:

- **`POST` with a body.** 🔴 **Redirects are not followed on a POST**, and that is a security
  decision rather than an omission: following a 3xx means sending the _same body_ to a host the
  target chose, and the webhook's body carries an HMAC. A 3xx is returned as the status it is.
- **`readBody`, opt-in and off by default.** The default is the interesting half — the link checker
  relies on the content not being available to store (M65 AC 10). A caller that genuinely needs the
  vendor's JSON asks, visibly, one call site at a time. The response is capped and **truncated**
  rather than streamed.
- **`allowPrivateNetwork`**, the named widening above. Kept separate from `deniedRanges` — that one
  is this module's test seam and `src/` may not pass it — because a bounded permission and an
  arbitrary table are different things.

## 🔴 Two findings, both from sabotages that PASSED

**1. `Boolean(value)` is not `value === true`, and a setting is stored JSON.** Swapping the opt-out's
strict check for a truthiness test broke no test. They differ exactly where it matters: a `BOOLEAN`
setting's stored value is whatever last wrote it, and a form posting its checkboxes as strings stores
the **string `"false"`** — which is truthy. That instance silently switches the opt-out **on**, having
been told it was off, and nothing anywhere reports a difference. The rule now has a name, a module
and a test: `readSecurityOptIn` in `services/settings/security-opt-in.ts`, where only a literal `true`
counts and every other value — including `"true"` — means the boundary stands.

**2. A vendor that is merely DOWN was being reported as "refused by policy".** Adding
`allowPrivateNetwork: true` to a provider broke no test either. It should have: `10.0.0.5` then
reached the socket and failed with `outbound.network_error` — which is **also** an
`OutboundRefusedError`, so the catch classified an unreachable vendor as a policy refusal _and_ as
permanent, stopping the job from retrying something that would have worked next time.

The judgement is now `isPolicyRefusal` in `safe-fetch.ts`, used by **all five** callers including the
link checker, which had it right and had it written locally. A table test classifies every declared
refusal reason, and **a structural check fails if a new reason is added without being classified** —
otherwise it would fall silently onto the policy side and the first person to notice would be an
operator told their vendor refused them.

> A consequence worth stating: because the providers refuse loopback with no opt-out, **no local
> server can exercise them at all**. That is why the classification is tested on the predicate. It is
> a property of the design, not a gap in the tests.

## Testing & verification

**The gate is green — 10 of 10 commands.** `858` test files, `8,860` passed / `8` skipped
(`8,868`). `spec:diff` passes without `--allow-breaking`: the branch adds no endpoint and changes no
schema, so there is no `docs/api-versioning.md` row and no `breaking-change` label.

New: `test/unit/outbound-configured-hosts.test.ts`.

🔴 **A correction to my own earlier reading: both converted surfaces already had tests**, and after
the conversion they were worse than none — because both faked the vendor at `globalThis.fetch`, which
neither caller uses any more. The stubs were watching a function nobody executed, so the assertions
would have passed whatever the code did.

`automation-provider-seam.test.ts` states its own reasoning in its header — fake the vendor at the
HTTP boundary, not the adapter, because the adapter's request building and status classification are
what is under test. That reasoning survives intact; **the boundary moved**. The fake now sits at
`safeFetch`, which is one layer below the adapter and leaves every claim above it under test. A real
local server is not an option and that is by design: the providers refuse loopback with no opt-out.

`revalidation.test.ts` had the same problem and takes the other repair — `test/unit/revalidation.test.ts` spied on `globalThis.fetch` — which the worker no
longer calls — so after the conversion the spy was watching a path nothing executed, and its
assertions would have passed against a function nobody was calling. They now run against a real local
server, which also exercises the opt-out: `127.0.0.1` is refused unless the operator has said their
storefront is internal.

**The gate is what surfaced it**, and by the route the M64 lane already documented: `tsc -p
tsconfig.build.json` does not read test files, and `npm run typecheck` runs four tsconfigs of which
`tsconfig.test.json` is the strict one. Everything on this branch passed the first and failed the
fourth.

| sabotage                                          | result                                       |
| ------------------------------------------------- | -------------------------------------------- |
| the opt-out also widens the metadata range        | ✅ two tests fail                            |
| the opt-out read as truthy rather than `=== true` | ✅ fails (after the finding above)           |
| follow redirects on a POST                        | ✅ fails                                     |
| read the body by default                          | ✅ fails                                     |
| `network_error` classified as a policy refusal    | ✅ two tests fail                            |
| a refusal reason added but not classified         | ✅ the exhaustiveness check fails, naming it |
| a provider regains `allowPrivateNetwork`          | ✅ fails (after the finding above)           |

## Migrations & ops

No Prisma migration. One new seeded setting, `revalidate_allow_private_network`, default `false` —
the seed upserts, so existing instances gain it switched off and behave exactly as before **unless
their storefront is private**, in which case revalidation fails loudly with an error naming the
setting that fixes it. That is the intended and only behaviour change.

## Security 🔒

The point of the branch. Four SSRF surfaces closed; the one deployment that legitimately needs a
private address gets a bounded, named, default-off permission that still refuses the address the
whole boundary exists for.

## Reviewer guide

`src/lib/http/ip-range.ts` → `PRIVATE_NETWORK_ALLOWED` (what the opt-out does **not** widen), then
`services/settings/security-opt-in.ts` (four lines, and the reason they are those four), then the
webhook in `lib/queue/workers/content-revalidation.worker.ts`.

## Refs

Closes #757

## Checklist

- [x] All ACs met / DoD passed
- [x] Green gate: 10 of 10 — typecheck · lint · build · format · four generators · spec:diff · 8,860 tests
- [x] Sabotage run on every guard; the two that passed are written up above and both produced a fix
- [x] Docs updated (this report); no OpenAPI change — no endpoint added or altered
- [x] No AI trace
