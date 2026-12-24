---
id: GET /admin/dashboard/widgets
auth: admin
feature: "—"
test: test/endpoint/admin/dashboard-and-navigation.test.ts
dependsOn:
  - GET /admin/me
settings: []
i18n: per-locale
notes: "Filters by capability AND by feature — unlike the single-widget read, which filters only by capability (#807)."
---

# GET /admin/dashboard/widgets — scenarios

- **Auth:** admin, any · **Test:** `test/endpoint/admin/dashboard-and-navigation.test.ts`

## Two filters, and only this endpoint applies both

The catalogue drops a widget the caller lacks the capability for, **and** one whose feature is
disabled. `GET /admin/dashboard/widgets/{key}` applies only the first. That asymmetry is **#807** and
is documented one file over.

The capability half is cross-checked against `GET /admin/me`'s list, the same way the sidebar is: a
tile the list does not grant must not be offered.

## 🔴 The feature flag map is cached, and only the service busts it

Writing `featureFlag` directly leaves the cached map in place for up to **30 seconds**, so the next
read still sees the old value. The scenario below was written that way first and the widget stayed
in the catalogue after its feature was turned off — which reads exactly like the defect AC 2 is
looking for, and was not.

Worth knowing before diagnosing a flag that "did not take": there are three caches under this
surface — the nav badge cache, this one, and the widget data cache behind `refresh=soft`.

## Not applicable

`validation`, `conflict`, `round-trip` (a read), `list` in the pagination sense, `ratelimit`.

## The picker in the reader's language (#20 D14, D-012 G)

Each widget names its title and description as messages of the unit that contributes it
(`titleKey`, `descriptionKey`), and the answer now carries `categories`, the picker's headings for
the widgets it offers, each with its `labelKey`. A widget that names no message (a module from
outside the core may) answers its literal with a null key. The rows below are in
`test/endpoint/admin/dashboard-labels.test.ts`.

| #   | Given / When                                             | Then                                                                                                                                           | Class        |
| --- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| S2  | a role's catalogue against its own capability list       | nothing offered that the list does not grant                                                                                                   | happy        |
| S6  | 🔴 a widget's feature turned off                         | it leaves the catalogue — and the direct read still answers 200 (**#807**)                                                                     | feature-gate |
| S7  | a widget key that does not exist                         | 404 in the standard envelope                                                                                                                   | notfound     |
| S8  | no cookie, then a garbage token                          | 401 both times                                                                                                                                 | unauth       |
| L1  | 🔴 the picker read with `Accept-Language: fa`, then `en` | titles, descriptions and every heading Persian, then English; `titleKey`, `descriptionKey`, `labelKey` named; one heading per category offered | locale       |
| L2  | a widget that names no message                           | its literal title and description, `titleKey` and `descriptionKey` null                                                                        | locale       |
