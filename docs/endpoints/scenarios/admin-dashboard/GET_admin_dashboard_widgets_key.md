---
id: GET /admin/dashboard/widgets/{key}
auth: admin
feature: "—"
test: test/endpoint/admin/dashboard-and-navigation.test.ts
dependsOn:
  - GET /admin/dashboard/widgets
settings: []
i18n: per-locale
notes: "🔴 Checks existence and capability, never the widget's FEATURE — #807."
---

# GET /admin/dashboard/widgets/{key} — scenarios

- **Auth:** admin, any · **Test:** `test/endpoint/admin/dashboard-and-navigation.test.ts`

## Whose entries

`activity.audit_feed` answers with the audit entries of the acting organisation, by the rule of
`GET /admin/audit-logs/`: the root organisation, and `audit.list` held across organisations, read every
entry. The reach is part of the cache key, so a wider answer is never served to a narrower reader. Proved in
`test/endpoint/admin/dashboard-activity-reach.test.ts`.

## What this endpoint is

The card's refresh button. The route's own summary says so, and it matters: a dashboard tile calls
this on demand, from a **saved layout**, long after the layout was composed.

## 🔴 The feature gate stops at the catalogue (#807)

`resolveSingleWidget` checks two things — that the widget exists, and that the caller holds its
capability. It never looks at `def.feature`:

```ts
const def = getWidget(key);
if (!def) throw new NotFoundError({ … });
if (def.capability !== null && !hasCapability(admin.capabilities, def.capability)) throw new ForbiddenError({ … });
// no feature check
```

So a widget whose feature is switched off vanishes from the catalogue and keeps serving on request.
The two halves of a gate fail differently and both are wanted: a catalogue that still lists it sends
an operator to a tile that cannot load; a direct read that still answers serves data the instance has
turned off. For a white-label deployment that is usually a feature the customer has not bought.

The same gap sits one layer over, in `validateItem` — a layout naming a disabled feature's widget
still **saves**. Both are in #807.

Recorded as behaviour rather than fixed: this is a QA bundle. The scenario asserts the 200, so the
day it becomes a 404 the failing line is the one naming the issue.

## Not applicable

`validation` beyond the key, `conflict`, `round-trip` (a read), `list`, `ratelimit`.

The tile's title and fixed row labels are in the reader's language, resolved after the cache as on
the dashboard (#20 D14); the row below is in `test/endpoint/admin/dashboard-labels.test.ts`.

| #   | Given / When                                                                                        | Then                                                                                                                                                            | Class        |
| --- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| S6  | 🔴 the widget's feature is turned off                                                               | **200**, not the 404 the criterion asks for — **#807**                                                                                                          | feature-gate |
| S7  | a key no widget declares                                                                            | 404 in the standard envelope                                                                                                                                    | notfound     |
| S8  | no cookie, then a garbage token                                                                     | 401 both times                                                                                                                                                  | unauth       |
| S9  | 🔴 `orders.recent`, `sales.timeseries`, `sales.revenue` on a shop with EUR (default) and USD orders | `orders.recent` items carry `currency`; the timeseries and the stat carry `unit: "minor_units"` and `currency: "EUR"` and add up the EUR orders only — **#134** | money        |
| L1  | the card refresh read in `fa`                                                                       | the title in Persian, with its `titleKey`                                                                                                                       | locale       |

## The helpdesk's tiles (#182 C13)

Where the opt-in `helpdesk` module runs: `helpdesk.open`, `helpdesk.unassigned` and `helpdesk.mine`,
each a `stat`, under the module's own heading `helpdesk.desk`, for `helpdesk:work`. Each is the desk's
badge of the same name (`all`, `unassigned`, `mine` of `GET /admin/helpdesk/conversations/counts`)
for the operator reading it, built from `operatorScopeIn` with the account and the acting
organisation. What an operator sees in the helpdesk is theirs, so the tiles answer for `self` and are
cached per operator (`selfScoped`, 30 s). Test: `test/endpoint/admin/helpdesk/dashboard-tiles.test.ts`.

| #   | Given / When                                                                     | Then                                                                                               | Class     |
| --- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------- |
| T1  | 🔴 two operators of one organisation, in two teams, read back to back, cache hot | each reads their own figures, equal to their own badges; an organisation-keyed cache would fail    | ownership |
| T2  | an overseer of A, an overseer of B                                               | each counts their own organisation; B's never in A's                                               | ownership |
| T3  | the catalogue in `fa`; an operator without `helpdesk:work`                       | the three tiles, titled in Persian, under `پشتیبانی`; none for the other, and a direct read is 403 | forbidden |
