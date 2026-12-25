# Merge two accounts

One person signed in with an email on one day and with a messenger on another, and has two accounts,
two carts, perhaps two balances. An operator makes one of the two. It cannot be undone, so
there is a look before.

## Who, and what must be true first

- `user_merges.create`: the capability `users:merge`, of its own, not reached by `users:manage`; among the
  system roles only the super-admin has it. And a fresh step-up.
- Both accounts are living customers, active, without a role, not the operator's own, and their
  organisation memberships are the same.
- Nothing is in the way on the absorbed side: no active hold on its balance, no frozen wallet, no two
  active memberships in one plan category between the two.
- **Only for an operator who speaks for the instance** (acting in its own organisation, or holding the permission
  for every organisation): an account is not one organisation's. Anyone else is 403 `user.instance_only`, whatever
  their role grants, and finds their customers at [the people of an organisation](people-of-an-organisation.md) ([D-013](../../decisions/D-013-whose-people-an-operator-sees.md)).

## The map

```mermaid
flowchart TD
  T["Two accounts of one person"] --> C{"Which survives?"}
  C --> A["POST /admin/users/{id}/absorb, id survives"]
  A -->|"403 step-up"| SU["Prove, repeat"] --> A
  A -->|"403 merge_refused"| NO["Never: own, operator, closed, other organisation"]
  A -->|"409 merge_blocked"| BL["Clear the hold, the freeze or the membership"] --> A
  A -->|"200 absorbed true"| OK["One account, one ledger, one tombstone"]
  A -->|"200 absorbed false"| DONE["It was already done"]
  OK --> TOLD["The survivor is told"]
```

## Journeys

### J1. An operator makes one account of two

**Where they are.** Two pages of the same person, side by side: identifiers, orders, balances,
memberships. The operator decides which stays: the one whose email and sign-in the person wants to keep.

1. On the one that stays, "Absorb another", pick the other, write the reason →
   `POST /admin/users/{id}/absorb` `{ fromUserId, reason, dryRun: true }`; `{id}` survives. The merge is run and
   rolled back → 200 `{ absorbed, moved, steps, dryRun: true }`: how many rows of each kind would change hands, and in `steps` what a merge step moves itself, the addresses among them. What would
   stand in the way answers as it would for the merge itself. Nothing is written, and nobody is told.
2. They confirm → the same without `dryRun`.
3. 403 `STEP_UP_REQUIRED` → the proof → again, with the same body.
4. 200 `{ fromUserId, intoUserId, absorbed: true, moved }` → the panel opens the survivor and reads it fresh.

**Result.** One account. What moved [src/services/account/merge/plan.ts]: orders and what belongs to
them, addresses, contact phones, the cart (the survivor's wins where both have one), engagement, saved
things, inbox, outside identities (the survivor's wins per provider), and the whole balance, through a pair
of ledger entries per currency. In the helpdesk (#182 C12): the conversations it opened and what it wrote
in them as the requester. A reply it wrote **as an operator** stays its own, the act of the person who
answered, and so do its operator read places and followings. The survivor gains the other's email or phone only where it has none
and the other's was proved. What ended: every session of the absorbed account, its passkeys, recovery
codes, trusted devices and password history. What stayed on the tombstone's id: audit, history,
deliveries, data copies, postponed erasures, the emptied wallet. What is **lost**: the absorbed
account's names, its profile answers, its consent and its language.

**If, and else.**

| What is different                                  | The answer                                                                                   | What the operator sees       | What next                                             |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------- | ----------------------------------------------------- |
| No reason, or spaces                               | 400 (schema), or 400 `account.merge_reason_required` after trimming                          | By the field                 | —                                                     |
| More than 500 characters                           | 400                                                                                          | —                            | —                                                     |
| The same id twice                                  | 403 `account.merge_refused`, reason `same_account`                                           | —                            | —                                                     |
| The operator's own account on either side          | 403, reason `own_account`                                                                    | —                            | A colleague                                           |
| Either holds a role, also with a lapsed panel door | 403, reason `administrator`                                                                  | —                            | Take the roles away first; a decision of its own      |
| Either is disabled, erased or absorbed elsewhere   | 403, reason `account_closed`                                                                 | —                            | Reopen, if it is only disabled                        |
| Their organisations differ                         | 403, reason `organizations_differ`                                                           | —                            | `03-governance`                                       |
| An unknown id                                      | 404 `user.not_found`                                                                         | —                            | —                                                     |
| A hold on the absorbed balance                     | 409 `account.merge_blocked`, reason `wallet_hold`                                            | "Money is reserved"          | Finish or release the purchase, then again            |
| A frozen wallet there                              | 409, reason `wallet_frozen`                                                                  | —                            | Unfreeze                                              |
| Two active memberships of one category             | 409, reason `membership_conflict`                                                            | —                            | End one                                               |
| Only a look (`dryRun`)                             | 200, or the refusal the merge would meet; it asks for the same step-up                       | What would move              | Confirm, or clear the way                             |
| The answer is lost, pressed again                  | 200 `absorbed: false`, no money moves twice                                                  | "Already done"               | Read the survivor                                     |
| The wrong one survived                             | There is no way back                                                                         | —                            | **Dead end**                                          |
| The other direction afterwards                     | 403 `account_closed`                                                                         | —                            | —                                                     |
| The person is signed in to the absorbed account    | Their next request is 401                                                                    | A signed-out page, no reason | They sign in with any identifier that moved           |
| They sign in with an email that did **not** move   | A new, empty account is opened, or sign-in is refused, by the instance's rules (`01-access`) | "Where are my orders?"       | The panel should show which identifiers will not work |
| A very large account                               | One transaction, sixty seconds; past it, everything is rolled back with 500                  | Failure, nothing changed     | Off-peak; else the developers                         |

**What else changes.** One audit row `user.absorbed` on the survivor, inside the transaction, with the
reason, the counts per table and what each step did; an event for other modules; a notice
`account.absorbed_another` on the survivor's account, naming the ways in it gained. A second factor on
the survivor does not stop an operator (it does stop a merge made on a provider's word, `01-access`).
Nothing is sent to the absorbed account's own address.

**Order and time.** Both accounts are locked, the lower id first, so two merges cannot hold each other.
Earlier absorptions into the absorbed account are re-pointed to the survivor. An order placed on the
absorbed account at that instant is either before the lock and moves, or after it and meets a closed
account (_unverified_ for a checkout already past its guard). A payment webhook that names the old
account's order finds the moved order by its own id.

**Can it be taken back.** No. Erasing the survivor erases the absorbed too.

## Seen as a product

1. **Partly fixed (#222):** `dryRun` answers what moves and what blocks. What is lost, and which identifiers stop
   working, it does not say: the panel tells it in words.
2. Names, profile answers and consent of the absorbed account vanish, also where the survivor has none.
   Checked: no step takes them, and the tombstone is scrubbed. Losing a **refusal** of marketing on the
   absorbed side is a question of law as well.
3. **Partly fixed (F-069):** `updateUserProfile` (`src/repositories/user/user.repository.ts`) clears `phoneVerifiedAt` whenever the number is written, so a number changed in the profile leaves no stale proof for the merge to read. A number changed by the customer import loses its mark in the same write (#253).
4. The absorbed id, opened in the panel, answers `410 user.merged` and names its survivor (F-284, see
   [find-and-open-a-person.md](find-and-open-a-person.md)); writes on it are still a plain 404.
5. `merge_blocked` names the first thing in the way. Three things cost three tries, each perhaps with a
   new step-up.
6. The reason is stored in the audit and shown nowhere else.
7. The panel has nothing that suggests duplicates (same phone in two books, same name and address).

## Operations told here

| Operation                       | Journey | Scenario document                                                               |
| ------------------------------- | ------- | ------------------------------------------------------------------------------- |
| `POST /admin/users/{id}/absorb` | J1      | [scenario](../../endpoints/scenarios/admin-users/POST_admin_users_id_absorb.md) |
