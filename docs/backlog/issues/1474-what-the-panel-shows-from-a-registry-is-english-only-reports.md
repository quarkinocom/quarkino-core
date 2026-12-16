# What the panel shows from a registry is English only: reports, settings, widgets, features, capabilities

> Carried over from the previous tracker: issue 1474, opened 2026-12-01. Labels: area::admin-panel, area::i18n, effort::L, type::feature.

Part of #1465. The sidebar's labels are messages of the unit that owns them since A2; the other registries an operator reads from are not.

## Current state

Literal English, answered as it is: dashboard widgets and their categories, reports with their columns and filters, exporters and importers with their columns, settings and their groups, features, capabilities, notification events, audit actions, bulk actions.

Each entry has a stable key, so a panel can translate by `key` meanwhile.

## Target state

The same mechanism as the sidebar's (`labelKey`, resolved at the edge in the language of the request, `label` as the fallback), one registry at a time, with a test per registry that no core entry lacks a Persian message.

## Acceptance criteria

- [ ] Each registry above answers in the language of the request.
- [ ] A module's own entry may do the same from its own catalogue.
- [ ] A cached answer is not shared between languages.
