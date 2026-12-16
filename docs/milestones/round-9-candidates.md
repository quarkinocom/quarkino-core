# Round 9 — the queue, as it stands

**Owner-decided during round 8, 2026-09-05.** Each of these was found by a lane, raised rather than
ruled on, and deliberately **not** fixed in flight. The reason is the same in all three: each is a
contract or a cross-cutting guard, and a lane changing one mid-round is the collision the registry
protocol exists to stop — _a rule one lane adds while another writes what it forbids, invisible in a
diff_.

| issue                            | what                                                         | effort | why it waited                                                                                                   |
| -------------------------------- | ------------------------------------------------------------ | ------ | --------------------------------------------------------------------------------------------------------------- |
| [#730](../../../-/issues/730)    | Taxonomy tree reads are unbounded                            | S      | a paginated public tree is a contract decision                                                                  |
| [#734](../../../-/issues/734)    | An abandoned redirect payment leaves the order unpayable     | —      | shared checkout money logic; each answer is a product decision                                                  |
| [#735](../../../-/issues/735)    | 22 `purgeable` models have no purge job                      | —      | the reverse check turns 22 models red across every lane's gate at once                                          |
| 🔴 [#739](../../../-/issues/739) | Checksum dedupe hands a private upload a **public** asset    | L      | dropping `Asset.storageKey`'s uniqueness is a migration plus an object-lifetime rule plus all five upload paths |
| [#740](../../../-/issues/740)    | Concurrent identical uploads 500 on a unique-constraint race | S      | belongs in the same change as #739's dedupe rewrite                                                             |

## What each one already has decided

**#730 — build the cap, not the pagination.** `MAX_TERMS_PER_TAXONOMY`, a **constant** (a
configurable ceiling invites raising the number instead of confronting the design), enforced when a
term is **created**. The read stays whole: a taxonomy tree is consumed whole, and paginating it makes
every consumer worse to solve a problem no consumer has. Depth is already settled at **six levels**
and needs no change. The huge-tree case is answered by M54's `Division`, not by this.

**#734 — the first thing to schedule if the second gateway is meant to take real money.** Taking a
payment is half a gateway; the other half is what happens when the customer does not finish.

**🔴 #739 leads this queue on severity.** `Asset.isPrivate` is the gate on the public media route
(`media.controller.ts:24`), so this is not a column holding the wrong value — it is **the** column,
read where it decides whether anybody with an id receives the bytes. The two directions are not
symmetrical: **public first, then private** hands the private caller a public asset the public route
will serve; private-then-public merely 404s. Reachable by ordinary use rather than contrivance — one
user attaching the same logo, scanned form or template PDF publicly and to a private case.
Pre-existing on `main`, shared by all five upload paths.

**#740 is the same function's other defect** and belongs in the same change. `storeAccepted` is a
read-then-write, so two concurrent identical uploads both miss the lookup, both create, and the loser
reaches the caller as a **500**. The shape to copy is M60's own confirm path: **make a row the lock**
with a conditional `updateMany` before anything is written, rather than repeating a lookup.

**#735 — the reverse check must name the model and the missing job.** Twenty-two red models triaged
by whoever has least context is how a good guard gets weakened to make a gate green. `OtpToken` and
`RefreshToken` are the security half of it and should lead.

## The shape all four of tonight's findings share

**Declared, and never consulted.** #674 was a setting with no reader; #691 a permission resource no
capability reached; `supportsCurrency` a payment-port member with no caller anywhere in `src/`; #735
a retention window with no sweep. Four registries, four instances, four different lanes, one evening.

The machine that manufactures it is **a fail-closed registry that checks only one direction** — it
proves every entry has a home and never that every home has an entry. Worth a round-9 task of its
own: find the registries that check one way, and give each the other assertion.
