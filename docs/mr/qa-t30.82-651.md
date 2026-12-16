# T30.82 — The stock vocabulary

Closes #651.

Ten endpoints across two surfaces that only look unrelated: the vocabulary a stock movement is filed
under, and the public serial page a customer reaches from a product they are holding. The bundle's own
framing is one distinction held to its word — **kinds are code, reasons are data** — and the public half
adds a second: an endpoint that answers "is this real" is an enumeration oracle unless it is built not
to be.

## What was already there

The issue's generated line says ten endpoints are reached only from elsewhere in the suite. That is
accurate. `test/integration/inventory-*.test.ts` exercises the movement flows and touches the reason
vocabulary on the way past, and no file under `test/endpoint/` named any of the ten. All three test
files here are new, and nothing was duplicated out of the integration suite — the flow invariants stay
where they are.

## Ten scenario documents

95 scenarios: 11 / 10 / 7 / 11 on the public side, 9 / 6 / 8 / 10 / 10 / 8 on the admin side.

## The tests

| File                                               | Tests | Describes |
| -------------------------------------------------- | ----- | --------- |
| `test/endpoint/inventory/verification.test.ts`     | 22    | 2         |
| `test/endpoint/inventory/waitlist.test.ts`         | 17    | 2         |
| `test/endpoint/admin/inventory-vocabulary.test.ts` | 51    | 6         |

## The acceptance criteria

| AC                                                           | Verified by              | Holds                |
| ------------------------------------------------------------ | ------------------------ | -------------------- |
| 1 — no seventh kind without a deploy                         | kinds S5, S2, S4         | yes                  |
| 2 — a reason under an undeclared kind is 422                 | reasons POST S2          | yes                  |
| 3 — kind and key immutable once written                      | reasons PATCH S2         | yes                  |
| 4 — delete refused 409, deactivation the answer              | reasons DELETE S2, S3    | yes                  |
| 5 — a system reason renamed, never deleted or switched off   | PATCH S4, S5 · DELETE S4 | yes                  |
| 6 — gated on `inventory.config`, not `settings.manage`       | reasons POST S9          | **no — #1033**       |
| 7 — one byte-identical 404 from one branch                   | verify S5 · warranty S6  | yes                  |
| 8 — closed by default, each field opted into                 | verify S1, S3            | yes                  |
| 9 — the cost is never disclosable                            | verify S7                | yes, on three layers |
| 10 — operator lookup and verification are separate functions | items S6                 | yes                  |

AC6 is asserted as the code behaves, in a test named after the issue, and the issue carries the
expansion that proves it. Nothing was changed to make it pass.

## Defects found

| Issue | Sev    | What                                                                                                                                                                                                                                                                                                                                                                               |
| ----- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #1032 | medium | `lookupSerialForAdmin` queries `inventoryItem` on `{ serial }` with no organisation. An operator acting for one tenant is shown another tenant's piece **and its `acquisitionCostMinor`** — the buying price the public endpoint spends three layers keeping private. Serials are unique per organisation, so two tenants legitimately collide and the first row wins.             |
| #1033 | medium | AC6 asks for `inventory.config` as its own capability. Expanding **every** capability through `permissionsForCapabilities` finds `settings:manage` is the only one that reaches the reason endpoints, so the reason list is gated behind the capability that also grants the whole settings surface. The AC is a real requirement and the grant does not exist.                    |
| #1035 | low    | A path parameter over 100 characters escapes the error envelope. Fastify's `maxParamLength` is unconfigured, so its default of 100 refuses **during routing**, before `setErrorHandler` — the caller gets a 414 in Fastify's raw shape. Three schemas in this bundle declare `maxLength: 128`, which is unreachable. Filed first as a 400; corrected on the issue after measuring. |
| #1039 | low    | A signed-in customer joining a waitlist or registering a warranty is recorded as anonymous. Neither route registers `authenticateOptional`, so `request.user` is always undefined and `userId` is always null — the rows exist but cannot be joined to the account that made them.                                                                                                 |

All four are asserted as the code behaves, in scenarios named after the issue. Nothing is skipped and
no product behaviour was changed.

## Sabotage

Eleven sabotages, each at an anchor asserted unique and restored with `git checkout -- <path>`.

| Sabotage                                             | Scenario          | Result    |
| ---------------------------------------------------- | ----------------- | --------- |
| verification stops being closed by default           | verify S1         | red       |
| the public lookup stops narrowing to root            | verify S6         | red       |
| one warranty refusal carries a different key         | warranty S6       | red       |
| the prefix budget is consulted after the lookup      | warranty S10      | red       |
| the join says whether a row was created              | waitlist S4       | red       |
| unsubscribe stops bounding itself to the token       | unsubscribe S2    | red       |
| `isSystem` admitted to the create body schema        | reasons POST S6   | red       |
| the system-reason deactivation guard removed         | reasons PATCH S5  | red       |
| the usage check moved ahead of the system check      | reasons DELETE S4 | red       |
| deactivation writes `true` instead of the input      | reasons PATCH S3  | red       |
| `acquisitionCostMinor` added to `DISCLOSABLE_FIELDS` | verify S7         | **green** |

### The one that stayed green

The last row is the interesting one, and chasing it found a third layer nobody had written down.

`verifySerial` does not map over `disclosedFields()`. It asks `fields.includes(…)` in four hard-coded
`if` blocks, one per field, and its Prisma `select` does not request the cost. **A fifth name in the
allow-list has no branch to reach**, so the sabotage was inert rather than compensated. Two further
stages settled which layer the scenario is actually standing on:

| Stage                                                               | verify S7 |
| ------------------------------------------------------------------- | --------- |
| the handler selects and assigns the cost, response schema untouched | green     |
| the same handler, plus the schema declaring the field               | **red**   |

So the guard that fails first is `serialVerificationResponseSchema` being `additionalProperties: false`,
the guard the AC is about is the four `if` blocks, and the allow-list the comment credits is the one
layer the test cannot reach at all. Not a defect — the field is unreachable three ways over. Written
into the scenario document because a refactor turning those four blocks into a loop would move the whole
weight onto the response schema silently.

## Notes for the coordinator

- `npm run gen:inventory` was blocked twice by documents merged from other lanes, both recorded on
  **#1016**. The second is in this branch as a one-character cross-lane fix:
  `docs/endpoints/scenarios/admin-content/GET_admin_entries_filters.md` names `GET /admin/entries`
  where the endpoint id carries a trailing slash. One character refuses all 749 endpoints, and no lane's
  fast check can catch it.
- The three YAML flow-sequence fixes I made in `admin-orders` were dropped: `198b824f` landed the
  identical change first.
