# T30.44 — tax classes, zones, rates & the resolver

Endpoint QA for the ten endpoints over the tax configuration the commerce engine computes from.
Closes #613.

34 scenarios, 33 green, 1 skipped. Ten scenario documents under
`docs/endpoints/scenarios/admin-tax/`; tests in `test/endpoint/admin/tax.test.ts`.

## Acceptance criteria

- **AC1 — effective dating is honoured and overlapping windows are rejected at write time.** Holds,
  and is proved in `test/integration/admin-tax.test.ts`: an overlapping window refused _naming the
  rate it clashes with_, a successor accepted once the previous rate is closed, an inactive rate
  allowed to overlap with its reason, inverted windows rejected, the rate in force at a moment
  applied rather than today's, and a staged future rate ignored until its date. Referenced, not
  repeated.
- **AC2 — `GET /admin/tax/resolve` returns the same rate and treatment the engine would apply; the
  two must not be able to disagree.** The **rate** half holds by construction — both callers use
  `resolveTaxRate` — and is asserted anyway. The **treatment** half does not: #953.
- **AC3 — editing a rate leaves every placed order's `taxBreakdown` unchanged.** Holds. A rate edited
  22% → 25% leaves the order's breakdown and `vatCents` byte-identical.
- **AC4 — reverse-charge and zero-rated treatments surface with their reason code.** Holds, and is
  proved in `test/integration/tax-place-of-supply.test.ts`, whose cross-border matrix covers reverse
  charge, export, exemption certificates, digital supply and disagreeing evidence, each with its
  reason. Referenced, not repeated.

## Defect filed

| issue                                                                         | severity | what                                                                                                                  |
| ----------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------- |
| [#953](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/953) | medium   | `GET /admin/tax/resolve` reports a rate the engine will not charge, because it cannot express or return the treatment |

Measured — Italian shop, German business customer with a confirmed VAT id, same destination, class
and moment:

```
ENGINE  treatment: reverse_charge, taxMinor 0, reason reverse_charge
ADMIN   → 200 {"zoneKey":"de","rate":{"name":"DE 19%","components":[{"vat":19}]}}
```

It is not a handler that forgets the buyer — the querystring is `additionalProperties: false` over
`classKey`, `country`, `region`, `postcode`, `at`, so passing a `userId` is a 400, and the response
has nowhere to report a treatment. The affected set is every treatment that overrides the rate:
reverse charge, export, exemption certificate, digital supply. The endpoint is right for the plain
domestic-consumer case and wrong for the cases an operator opens it to check.

Two acceptable fixes are on the issue: widen it to accept the buyer and return the treatment, or say
in the response that this is the rate _before_ treatment and amend AC2, which currently asks for
something the schema cannot express.

## What the guard sweep proves, and what it does not

Before this bundle, **eight of the ten endpoints had no test asserting they were guarded at all** —
the existing suite checks `GET` and `POST /classes` and nothing else. All ten now assert three
refusals each.

🔴 **That is the whole of what it establishes, and the sabotage is how I found out.** I re-guarded
`PATCH /admin/tax/rates/{id}` with the read-only `can_list` — the exact shape of a one-word mistake
that reads correctly in review — and **both suites stayed green**, mine included. The reason is that
the three permissions the routes name (`tax.list`, `tax.create`, `tax.edit`) all resolve to one
capability: `settings:manage` grants MANAGE over the whole `tax` resource. No actor holds one and not
another, so nothing written against actors can tell them apart.

The general form, which I have put in the scenario documents rather than leaving implied: **a
permission test can only distinguish permissions that some actor distinguishes.** Sweeping more
endpoints does not help. Catching that swap needs a different instrument — reading the route table —
and it is out of scope here. My first draft of the test file's preamble claimed the sweep guarded
against a misattached permission; it does not, and the claim has been corrected.

## Sabotage

| broken                                                                    | result                           |
| ------------------------------------------------------------------------- | -------------------------------- |
| the resolver looks rates up at the epoch rather than the asked-for moment | **red**, four resolver scenarios |
| `PATCH /admin/tax/rates/{id}` re-guarded with the read permission         | **green** — see above            |

AC3 was not sabotaged, and that is recorded rather than glossed. An order's `taxBreakdown` is a frozen
column with no relation to `TaxRate`, so the immutability holds by construction and a sabotage would
mean _adding_ a write to orders — which tests my imagination rather than the code. The scenario is a
regression guard against someone adding that path later, which is worth having for the same reason
the equivalent assertion is worth having on the order status endpoint.

## Fast check

| step                                  | result                          |
| ------------------------------------- | ------------------------------- |
| `npm run typecheck`                   | clean                           |
| `npx vitest run test/endpoint/admin`  | 57 files, 925 passed, 1 skipped |
| `npx vitest run test/endpoint/_meta/` | 21 files, 146 passed            |

Verified from the run's own JSON that `tax.test.ts` was among the 57 files and contributed 34
scenarios, 33 passed and 1 skipped.

## Skipped scenario

| scenario                                                                        | issue |
| ------------------------------------------------------------------------------- | ----- |
| `GET /admin/tax/resolve` S6 — returns the same treatment the engine would apply | #953  |

The scenarios that pin today's behaviour are **not** skipped, so the day #953 is fixed they fail and
say so.
