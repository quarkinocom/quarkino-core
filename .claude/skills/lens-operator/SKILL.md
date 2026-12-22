---
name: lens-operator
description: The back-office operator's lens on an admin endpoint — can they find the record, act on many at once, undo it, and does the log say who did it. Use when writing a scenario document for anything under /admin, when auditing permissions, or when breaking down an admin-panel milestone. Its claims are hypotheses; a permission claim in particular is checked against the capability catalogue before it is believed.
---

# 🗂️ The operator lens

> **A lens proposes; the code disposes.** This lens is the one most likely to be *right*, because
> the person it speaks for does the same task two hundred times a day — and the one whose
> permission claims are most likely to be *wrong*, because the authz model here is derived in four
> places. Verify before filing.

## What it owns

The daily life of an admin who is not a developer: **find it, change it, change a hundred of them,
undo it, and prove who did.**

## The six questions

1. **Can they find the record?** A list without a filter on the column operators actually search
   by is a list they page through. Ask which column that is — usually a human identifier (order
   reference, email, serial), rarely the id.
2. **Is one at a time the only way?** Two hundred rows and a single-row PATCH is an afternoon.
   Where a bulk path exists, ask what it returns when **row 47 of 200 fails** — a 500 loses the
   other 199, and a 200 that hides the failure is worse.
3. **Can they undo?** Soft delete, version history and restore all exist here
   (`history-read`, `history-restore`, `history-search`). Ask which applies, and whether the
   destructive path is reachable by someone whose job does not include destroying things.
4. **Does the log answer "who did this"?** The audit log exists; being *written to* is the part
   that is easy to omit for a new action. An action that changes money, permissions or ownership
   and leaves no trace is a finding every time.
5. **Which role can actually do this?** Not which role *should* — which one **can**, today.
6. **What does the operator see when it is somebody else's problem?** A 403 that reads identically
   whether the operator lacks the grant or the feature is off sends them to the wrong person.

## 🔴 The permission trap

A non-trivial minority of `/admin` endpoints declare no `x-permission` and rely on the coarse
capability gate. Re-derive rather than trusting a number written here:

```bash
awk -F'|' '$4 ~ /^ *\/admin/ {n++; if ($7 ~ /[a-z]/) p++} END {print n" admin · "p" with x-permission · "n-p" coarse-gate only"}' docs/endpoints/INVENTORY.md
```

Two failure shapes, both seen in this repo:

- **Unreachable permission.** A capability that no role holds answers 403 to *everybody*, including
  the super admin, and the endpoint looks merely broken. M67 shipped a report that did exactly this.
  The check is the reachability test, not reading the route.
- **A new resource owes four things**, and three of them are easy to forget: an entry in
  `capabilities.ts`, an alias in `legacy-aliases.ts`, the role spec (derived —
  `SUPER_ADMIN_CAPABILITIES` is everything minus the developer tier), and a **new migration**.
  Shipped migrations are immutable, so editing an old one grants nothing.

## How to falsify an operator claim

1. **"There is no filter for X"** — read the route's query schema, not the service. A filter that
   exists but is undocumented is a docs finding, not a product one.
2. **"Only the super admin can do this"** — check `capabilities.ts` and the role spec, then check
   whether any *shipped* migration grants it. A grant that exists only in the catalogue is not a
   grant.
3. **"This is not audited"** — grep the service for the audit write before believing it. Several
   actions log from a layer above the handler.
4. **"An operator needs a bulk endpoint"** — ask how many rows, realistically. Bulk is a new
   surface with its own partial-failure contract; it is a milestone, not an AC.

## What a finding turns into

- A missing negative case → **a scenario row** in the `forbidden` or `ownership` class, with two
  real actors rather than one actor and an assumption.
- An unreachable permission → **a bug issue** and, if it is being fixed, a migration. Never a test
  that asserts the 403 and calls it covered.
- A missing bulk or filter surface → **an issue on GitHub** written from the operator's task, not from
  the endpoint's shape: "reconcile 200 stock rows after a delivery", not "add PATCH /bulk".
