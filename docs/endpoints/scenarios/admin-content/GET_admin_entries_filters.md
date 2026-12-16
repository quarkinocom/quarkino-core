---
id: GET /admin/entries/filters
auth: admin
feature: "—"
test: test/endpoint/admin/entry-structure.test.ts
dependsOn:
  - GET /admin/entries/
i18n: n/a
notes: "🔴 #1012, repaired in W7.21: the registry has no `admin_entries` filter and the list does not compile through it, so the document reports the list's OWN query parameters in `parameters` beside an empty `filters`."
---

# GET /admin/entries/filters — scenarios

- **Auth:** admin · **Permission:** `content.*.list` · **Feature:** none
- **Depends on:** `GET /admin/entries`
- **Test:** `test/endpoint/admin/entry-structure.test.ts`

## A discovery endpoint, gated on the list it describes

Knowing what a list can be filtered by is knowing something about the list, so this is gated on
`content.*.list` rather than being open. Each filter comes back with its key, its label, whether it
is **public**, its value schema, and whether the query it produces is served by an index or bounded
by a row cap.

That last pair is the interesting one. A filter declares how it will be answered — `index` with a
name, or `scan` with a `maxRows` — and there is no default and no third option, because a filter that
says nothing about how it will be answered is a filter nobody has thought about.

The `public` flag is what the panel renders the distinction from rather than inferring it, which is
the endpoint's stated reason for existing.

## 🔴 #1012 — the surface it defaults to has no filters in it

```
GET /admin/entries/filters
→ 200 {"surface":"admin_entries","resource":"admin_entries","filters":[]}
```

The controller defaults to `admin_entries`. `filtersFor` keeps a filter only when its own `surfaces`
list includes the asked-for surface. Every filter in the registry declares `content_list` or
`catalog_list`, and **none declares `admin_entries`** — the string appears in exactly two places in
`src/`: the list that defines the surface, and the controller line that defaults to it. Nothing
compiles a query against it either.

So the endpoint is not broken, it is **disconnected**: the registry was built for the two public
surfaces and the admin entry list was never enrolled in it. A panel calling this to render filter
chips renders none, and an empty array is indistinguishable from "this list supports no filtering" —
which is not true in spirit, since the admin list takes `status`, `type`, `q` and the rest as
ordinary query parameters outside the registry.

It also means the `public` flag has no examples: every declared filter is `public: true`, so the
distinction the endpoint exists to expose cannot be seen through it today.

The scenarios pin all three answers as they behave — the empty default, the populated
`content_list`, and the 400 for an undeclared surface — so a repair has something to change rather
than something to break.

## 🔴 And the flag it exists to carry cannot be tested

Sabotage found this rather than reading did. Forcing `describeFilters` to emit `public: true` for
every filter left the scenario green — and the first version of that scenario deserved it, because
it asserted `typeof f.public === "boolean"`, which a constant satisfies.

The scenario now compares each filter's `public` against the **registry's own declaration**. It is
still green under the same sabotage, and cannot be otherwise: every declared filter is
`public: true`, so a mapper returning a constant agrees with the registry by coincidence. There is no
test that can tell a working flag from a hard-coded one, and there cannot be until an admin-only
filter exists.

The strong form is kept anyway, with a comment saying it cannot fail today and why, so it starts
working the day the first admin-only filter is declared rather than needing to be rewritten then.

That is the same gap as #1012 from the other side: the surface is empty **and** the marking it was
built to carry has never had a false value. Both point at a registry populated for the two public
surfaces and never extended to the admin one.

## The refusals are the half that works

`compileFilters` throws on a filter that does not exist, does not apply to the surface or the content
type, or is admin-only and used publicly. Never ignored — ignoring an unknown filter is how a caller
believes they narrowed a list that they did not, which on an admin-only filter used publicly would
mean serving the unfiltered set. `test/unit/filter-registry.test.ts` owns those and they are not
restated here.

## Scenarios

| #   | Given / When                                   | Then                                                                                                                    | Class        |
| --- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------ |
| 1   | 🔴 No query at all                             | 200 with `surface: "admin_entries"`, an empty `filters` and a `parameters` list of the four the list narrows by (#1012) | `happy`      |
| 2   | `?surface=content_list`                        | 200 with filters, each carrying `public` and a value schema                                                             | `happy`      |
| 3   | `?surface=nope`                                | 400 `BAD_REQUEST` naming the surface — not a silent fall back to the default                                            | `validation` |
| 4   | An undeclared query parameter                  | 400 `REQUEST_VALIDATION` naming it                                                                                      | `validation` |
| 5   | No cookie, then a garbage token                | 401 both times                                                                                                          | `unauth`     |
| 6   | An admin holding every capability but this one | 403 `FORBIDDEN`                                                                                                         | `forbidden`  |
| 7   | 🔴 Every parameter the document names          | is sent to `GET /admin/entries` and narrows it — derived from the document, not listed in the test (#1012)              | `happy`      |
| 9   | 🔴 A public discovery caller                   | gets no `parameters` at all — the field is gated on the audience, not on the surface                                    | `pii`        |
| 8   | The response body                              | carries no credential material                                                                                          | `pii`        |

**Not applicable.** `notfound` — the only addressable thing is the surface, and an unknown one is a
400 rather than a 404 because it names a vocabulary rather than a row. `round-trip` — a read that
writes nothing. `conflict`, `ownership` — the catalogue is the instance's. `list` — it describes a
list rather than being one; it is not paginated for the same reason the assist catalogue is not, and
the whole point is that a reader sees all of it at once. `locale` — the labels are English in code
today. `feature-gate`, `ratelimit` — no flag, and the ordinary admin read tier.

## 🔴 Why `filters` is still empty, and what replaced the silence (#1012)

The endpoint answered `{"filters":[]}` for every input, and an empty array is indistinguishable from
"this list supports no filtering" — which for the admin entry list is not true. No filter in the
registry declares `admin_entries`: the registry was built for the two public surfaces and this list
was never enrolled in it.

§6.12 recommended enrolling the list's filters. Measuring the list first changed the answer:

1. **The compilation channel does not match.** A `FilterDefinition` produces a `Prisma.Sql` fragment
   that `compileFilters` ANDs into a raw query; `listEntriesForAdmin` narrows through Prisma's query
   builder. Enrolling the four would mean a `toSql` nothing executes.
2. **The keys cannot match the parameters.** A filter key must be snake_case; the list's parameters
   are `contentTypeId` and `isTemplate`.
3. **A registry filter carries an INDEX declaration** checked at boot against the indexes that exist.
   These four have no such guarantee, so enrolling them means inventing an index claim for each —
   the one thing that field exists to prevent.

So the document reports them as what they are, in `parameters`, taken from
`ADMIN_ENTRY_FILTER_PROPERTIES` — the same object `listEntriesQuerySchema` spreads, so the document
and the endpoint cannot drift. Scenario 7 sends each one to the list and requires it to narrow,
because otherwise `parameters` would just be a second place to write the truth.
