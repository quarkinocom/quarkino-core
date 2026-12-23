---
kind: migration
action: none
---

One migration, `20270111100000_departments`, creates two empty tables, `departments` and
`department_members`, for the teams of an organisation (#181, D-011). No existing row is read or
rewritten, and nothing is asked of an instance that upgrades: no department exists until an operator
makes one.
