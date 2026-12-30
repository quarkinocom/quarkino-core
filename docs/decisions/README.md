# Decisions

One document per decision that outlives the milestone that took it. A breakdown
(`docs/milestones/`) keeps the options and the evidence; a decision keeps what was decided, why, and
the task that implements it.

| #                                                             | Decision                                                                                                        | Milestone |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------- |
| [D-001](D-001-sparse-fieldsets.md)                            | Sparse fieldsets: named views, bounded                                                                          | M49       |
| [D-002](D-002-extension-model.md)                             | The extension model: modules, the kernel, and how a project changes behaviour                                   | M70       |
| [D-003](D-003-data-lifecycle.md)                              | The data lifecycle: reference data, bootstrap, recipes and fixtures                                             | M71       |
| [D-004](D-004-data-layer.md)                                  | The data layer: who owns a table, which way a key points, and how migrations change                             | M73       |
| [D-005](D-005-versions-and-upgrades.md)                       | Versions, releases and upgrades: what a version promises, and how an instance moves                             | M74       |
| D-006                                                         | Packaging. Reserved for M77 T77.1 (#1248); not yet written                                                      | M77       |
| [D-007](D-007-services-for-app-back-ends.md)                  | Services for app back ends: the wallet as a module, sign-in by code, token sessions, error keys                 | M80       |
| [D-008](D-008-real-time-and-services-for-a-second-product.md) | Real-time delivery, payments as a module, outside identities, service clients, channel providers                | M81       |
| [D-009](D-009-starting-a-project.md)                          | Starting a project on the core: one project file, its own API document and client, its CI and its version       | M82       |
| [D-010](D-010-storage-locations.md)                           | Storage locations: where a file lives, who may read it, and how it moves between stores                         | #158      |
| [D-011](D-011-helpdesk.md)                                    | The helpdesk: tickets and live chat on one conversation, departments in the kernel                              | helpdesk  |
| [D-012](D-012-locales-and-message-overrides.md)               | Locales and messages: base catalogues in files, overrides in the database, language management, registry labels | #20 D14   |
| [D-013](D-013-whose-people-an-operator-sees.md)               | Whose people an operator sees: what ties a person to an organisation, and what stays the instance's             | #222      |
| [D-014](D-014-refresh-token-reuse.md)                         | A refresh token presented twice: which session it ends, the thirty-second window, and what is recorded          | #205      |
| [D-015](D-015-guest-reviews-are-not-counted-by-person.md)     | A guest's review is not held to one per entry                                                                   | #262      |
| [D-016](D-016-events-no-write-states.md)                      | Events for what no single write states: a campaign's start and end, and what a unit offers                      | #295      |
