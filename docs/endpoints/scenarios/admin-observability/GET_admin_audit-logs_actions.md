---
id: GET /admin/audit-logs/actions
auth: admin
feature: "—"
test: test/endpoint/admin/audit-log-entry.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The codes the audit list's action and targetType take on this instance: the kernel's and those of the modules it runs. Codes, not words: the panel owns the words. Experimental."
---

# GET /admin/audit-logs/actions — scenarios

- **Auth:** admin · **Permission:** `audit.list`
- **Test:** `test/endpoint/admin/audit-log-entry.test.ts`

## A vocabulary, not a count

The audit list filters by `action` and `targetType`, and a panel had to copy both lists out of the source. This
answers them from the registry an action must be declared in before it is written, so an action is never missing
here and present in the log, except the bulk actions' own family (`bulk.*`), whose names are made from the action
they ran. It reads no entry, so it says nothing about what happened, or where.

## Not applicable

- **validation**, **notfound**, **conflict**, **round-trip**, **ownership**, **ratelimit**,
  **feature-gate** — a constant of the running instance, with no parameter.

## Scenarios

| #   | Given / When                                                      | Then                                                                     | Class                  |
| --- | ----------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------- |
| S1  | An operator who may read the log                                  | 200: the actions, sorted and once each, a module's among them; the kinds | `happy`                |
| S2  | No cookie; a garbage token; an admin without the audit log        | 401, 401, 403                                                            | `unauth` · `forbidden` |
| S3  | The same in Persian, then English (`audit-action-labels.test.ts`) | `actionLabels`: every code, in order, named as a row of that action is   | `locale`               |
