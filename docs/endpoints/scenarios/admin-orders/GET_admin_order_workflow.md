---
id: GET /admin/order-workflow/
auth: admin
feature: "—"
test: test/endpoint/admin/orders-and-workflow.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "Read needs only `order_workflow.view`, which `orders:manage` grants read-only — the desk must see the graph it moves orders through. Editing needs `order_workflow.config`."
---

# GET /admin/order-workflow/ — the graph the whole order surface obeys

- **Tier:** 3 · **Auth:** admin (`order_workflow.view`)
- **Test:** `test/endpoint/admin/orders-and-workflow.test.ts`

## Reading and editing are deliberately different rights

`orders:manage` declares `readOnlyResources: ["order_workflow", "inventory"]`. An order desk has to
see which moves exist to do its job, and must not be able to invent one. So this endpoint is the
read half of a pair whose write half needs a different capability, and S4 asserts the split from
both sides rather than only checking that a super-admin can read it.

`test/integration/order-workflow.test.ts` already proves the split at the service layer under
_🔒 editing needs settings:manage; reading needs only orders:manage_. What the scenario here adds is
the route: the two verbs are registered with different guards in the same file, and a guard attached
to the wrong one is a one-word mistake no service test would see.

## The response is the whole graph, unpaginated

`{ version, states, transitions, effects }` at the top level — no envelope, no pagination. The
`effects` array is the code registry, bounded by the build, and it is what the panel's effect picker
is populated from. S2 asserts it is present and non-empty on a freshly seeded shop, because an empty
registry would leave every transition form unfillable while the endpoint still answered 200.

| #   | Given / When                                      | Then                                                                                 | Class              |
| --- | ------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| S1  | a seeded workflow                                 | 200; `version`, and the seeded states and transitions, each with its keys            | happy              |
| S2  | the same read                                     | `effects` is present and non-empty — the registry the panel's pickers are built from | happy              |
| S3  | a state and a transition added, then re-read      | both appear, and `version` has moved                                                 | round-trip         |
| S4  | no cookie; an admin without `order_workflow.view` | 401, 403                                                                             | unauth + forbidden |
| S5  | an admin with `orders:manage` only                | 200 — read is granted read-only by the desk's own capability                         | forbidden          |

**Not applicable:** `validation` (no input), `conflict`, `notfound`, `ownership` (instance-wide),
`feature-gate`, `locale`, `pii`, `list` (unpaginated by design), `ratelimit`.

## In the reader's language (#221)

Each of `problems` carries `messageKey` (`order_workflow.<code>`) and `message`, the problem told in the reader's language; `code` and `detail` are unchanged, bar `no_initial_state`, whose `detail` is now empty (`test/integration/order-workflow.test.ts`).
