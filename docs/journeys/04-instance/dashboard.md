# The operator's home page

A page of tiles each operator arranges for themselves: sign-ups, revenue, unread messages, what the
system is missing. It exists so the first thing seen in the morning is the work that waits. Tiles
come from the modules; which ones an operator may place is decided by the same capabilities as the
screens behind them.

## Who, and what must be true first

- **Any operator.** Which tiles: by each tile's capability and feature.
- Feature `dashboard_widgets` (on by default). Off: every address here is 404 `feature.not_found`
  before anybody is identified.
- A layout belongs to the **operator**, not to the organisation; the figures belong to the
  organisation they act in, and a tile marked as personal to the operator.
- `reports_timezone` decides where a day begins in the figures.

## The map

```mermaid
flowchart TD
  OPEN["Opens the panel"] --> D["GET /admin/dashboard/"]
  D -->|"nothing saved"| DEF["Every tile they may see, default size"]
  D -->|"saved"| MINE["Their tiles"]
  MINE --> OKT["Tile with data"]
  MINE --> ERR["Tile with error: true"]
  MINE --> STALE["Tile from the cache, stale: true"]
  MINE --> GONE["unavailable: module not installed"]
  D --> EDIT["Edit mode: GET /admin/dashboard/widgets"]
  EDIT --> ONE["Preview: GET /admin/dashboard/widgets/{key}"]
  EDIT --> SAVE["PUT /admin/dashboard/layout"]
  SAVE -->|"empty list"| DEF
  SAVE --> MINE
```

## Journeys

### J1. An operator starts the day

**Where they are.** The first screen after signing in.

1. → `GET /admin/dashboard/?range=30` → the tiles in order, each with its kind (a number, a line over
   time, a list, a table, a gauge, a status, a feed), its title, size, colour, `data`, `cachedAt`,
   `stale`, `error`.
2. They choose "7 days" → the same with `range=7`. They press refresh → `refresh=soft` (may use the
   cache) or `refresh=hard` (asks the database again).
3. A tile shows four unread messages; its link goes to the inbox of 08-engagement.

**Result.** They know where to start.

**If, and else.**

| What is different                                                                                                                                | Answer                                                                                                                                                                                                                                                       | What they see                                                                              | What next                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Never arranged                                                                                                                                   | 200, every tile they may see                                                                                                                                                                                                                                 | A long page                                                                                | Arrange it (J2). The very first owner was given six tiles by the installation      |
| A tile's query fails or takes over 4 s                                                                                                           | 200, that tile `error: true, data: null`                                                                                                                                                                                                                     | "Could not be read" in that tile only                                                      | Refresh hard. The slow query runs on in the database: pressing again adds another  |
| `stale: true`                                                                                                                                    | 200                                                                                                                                                                                                                                                          | Served from the cache, at most its lifetime old                                            | Not a warning; show "as of" `cachedAt`                                             |
| Nothing changed                                                                                                                                  | 304                                                                                                                                                                                                                                                          | The old `cachedAt` stays                                                                   | The "as of" time is then older than the truth: say "unchanged"                     |
| `range=60`                                                                                                                                       | 400 `REQUEST_VALIDATION`                                                                                                                                                                                                                                     | —                                                                                          | 7, 30 or 90, as the description says (Fixed, F-594)                                |
| A module was removed                                                                                                                             | The tile is listed in `unavailable`                                                                                                                                                                                                                          | A grey tile with its title                                                                 | It comes back with the module, unless they save first: a save drops it             |
| A feature was switched off, a right withdrawn                                                                                                    | The tile is left out, silently                                                                                                                                                                                                                               | One tile fewer                                                                             | A feature's tile comes back when it is on again, saves meanwhile included (F-316)  |
| They switch organisation                                                                                                                         | Same tiles, other figures                                                                                                                                                                                                                                    | —                                                                                          | Drop the kept answer                                                               |
| "Recent activity"                                                                                                                                | 200, the entries of the organisation they act in; at the root, or with `audit.list` across organisations, every entry                                                                                                                                        | What the audit list shows them, the newest twelve, each action by its name (`actionLabel`) | Open the audit log                                                                 |
| They act in one organisation, and a tile is about the instance (sign-ins, lockouts, failed deliveries, readiness, model spend, live connections) | The tile is left out of the answer and of the catalogue; by its key, 404 `dashboard.unknown_widget`; saving it, 422                                                                                                                                          | One tile fewer                                                                             | It stays on their saved board, and is back when they act for the instance          |
| Orders in more than one currency                                                                                                                 | 200; `sales.revenue` and `sales.timeseries` say `unit: "minor_units"`, `currency` (the default; with none set, the only one that settled) and `byCurrency`, a figure or a line for each. With several and no default, `currency` and the one figure are null | The tile names its currency; the others stand beside it                                    | Never add two together                                                             |
| The helpdesk runs, and they work its desk (#182 C13)                                                                                             | 200; `helpdesk.open`, `helpdesk.unassigned`, `helpdesk.mine` are offered under their own heading                                                                                                                                                             | Their own open, unassigned and assigned-to-them counts, the desk's badges                  | Two agents of one shop read two figures: the tiles are theirs, cached per operator |
| Persian panel                                                                                                                                    | 200, titles, fixed row labels, `deltaLabel` and check labels Persian                                                                                                                                                                                         | Tiles in the reader's language                                                             | `titleKey` says which title is translated; a tile's own title stays as typed       |
| Session ended                                                                                                                                    | 401                                                                                                                                                                                                                                                          | Sign-in                                                                                    | —                                                                                  |
| Feature off                                                                                                                                      | 404 `feature.not_found`                                                                                                                                                                                                                                      | No home page                                                                               | Open the first menu item instead                                                   |

**What else changes.** Cached answers are filed for later readers of the same organisation, reach and range.

**Order and time.** All tiles at once, the slowest (4 s at most) decides. Figures may be up to their
own lifetime old, 60 s by default. Days are counted in the shop's time zone.

**Can it be taken back.** Not applicable.

### J2. An operator chooses their tiles

**Where they are.** Edit mode: the page with handles, a side list of tiles to add.

1. → `GET /admin/dashboard/widgets` → every tile they may place: key, title, description, kind,
   allowed sizes, options with their defaults, how long its figures are kept; and `categories`, the
   headings to group them under, in order. Every word is in the request's language (#20 D14).
2. They drop "Revenue" on the page → `GET /admin/dashboard/widgets/{key}?config={"…"}` → that tile
   alone, with data, for a preview.
3. They set its size and options, give it a name ("Online only") and a colour, take two others away.
4. Save → `PUT /admin/dashboard/layout` with the **whole** list in order → 200 with the layout as
   stored.

**Result.** The page is theirs on every device.

**If, and else.**

| What is different                                    | Answer                                                                                                                                                                                                      | What they see              | What next                                                                                   |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------- |
| More than 40 tiles                                   | 400 (`REQUEST_VALIDATION`, or `dashboard.too_many_widgets`)                                                                                                                                                 | Nothing saved              | Take some away                                                                              |
| The same tile twice ("Revenue, Germany" and "Iran")  | 400 `dashboard.widget_duplicate`                                                                                                                                                                            | Nothing saved              | **Dead end**: one of each kind only                                                         |
| A tile that is not installed or whose feature is off | 422 `dashboard.unknown_widget`                                                                                                                                                                              | Nothing saved              | Remove it from what is sent                                                                 |
| A tile they may not see                              | 403 `dashboard.widget_forbidden`                                                                                                                                                                            | Nothing saved              | The same                                                                                    |
| A size the tile does not have                        | 400 `dashboard.widget_invalid_size`                                                                                                                                                                         | —                          | Take it from `sizes`                                                                        |
| A title over 80                                      | 400                                                                                                                                                                                                         | —                          | —                                                                                           |
| A colour that is neither a hex nor a name            | 400 `dashboard.widget_invalid_color`                                                                                                                                                                        | —                          | —                                                                                           |
| Options                                              | 400 `dashboard.widget_no_config`, `dashboard.widget_unknown_config_option`, `dashboard.widget_config_invalid`, `dashboard.widget_config_required`, the setting by its label and its key in `details.option` | —                          | The preview is lenient where the save is strict: a preview that worked can still be refused |
| Everything removed                                   | 200, an empty layout                                                                                                                                                                                        | An empty page              | Kept as empty (Fixed, F-315); add tiles again to leave it                                   |
| Two tabs                                             | 200, 200                                                                                                                                                                                                    | The last save stands whole | Writes wait for each other, they do not merge                                               |
| Pressed twice                                        | 200, 200                                                                                                                                                                                                    | The same                   | Safe                                                                                        |
| Network lost after the save                          | none                                                                                                                                                                                                        | Unknown                    | Read the page again: the save is whole or not at all                                        |

**What else changes.** No audit row, no event. **The save deletes what it does not name**, which
includes tiles listed as `unavailable` (their module is not installed); a tile hidden because its
feature is off keeps its stored row (F-316).

**Order and time.** The old list, less the rows of tiles whose feature is off, is deleted and the new
written in one transaction, under a lock per operator; an empty save writes a marker row that reads as
"saved empty" [src/repositories/dashboard/dashboard-widget.repository.ts].

**Can it be taken back.** No history. Saving an empty list keeps an empty page, not the default
(F-315); the default comes back only by placing its tiles again.

### J3. An operator reads one tile again

**Where they are.** The home page; one tile shows an error, or has its own refresh.

1. → `GET /admin/dashboard/widgets/{key}` with the tile's own options and range.
2. The panel replaces the **data** and keeps its own title, size and colour: the answer carries the
   definition's defaults, not the operator's.

**Result.** One tile is current.

**If, and else.**

| What is different            | Answer                                                | What they see                   | What next                                                         |
| ---------------------------- | ----------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------- |
| Unknown tile, or feature off | 404 `dashboard.unknown_widget`                        | The tile disappears             | —                                                                 |
| No right                     | 403 `dashboard.widget_forbidden`                      | "Not for you"                   | —                                                                 |
| `config` is not JSON         | 400 `dashboard.invalid_config_expected_a_json_object` | —                               | Encode it                                                         |
| Options forgotten            | 200 with the tile's default options                   | Other figures than a minute ago | Always send them                                                  |
| It fails again               | 200 `error: true`                                     | Still an error                  | The system page ([running the instance](running-the-instance.md)) |

**What else changes.** Nothing. **Order and time.** Same cache as J1. **Can it be taken back.** Not
applicable.

## Seen as a product

1. **Fixed (F-315):** an empty save writes a marker row (`EMPTY_LAYOUT_MARKER`), and `getLayout` reads it as an empty page instead of the role's default (`src/repositories/dashboard/dashboard-widget.repository.ts`, `src/services/dashboard/layout.service.ts`).
2. **Fixed (F-316):** `replaceLayoutForAdmin` leaves the stored row of a tile whose feature is off, asked inside the save's transaction, so switching the feature back on restores it (`src/repositories/dashboard/dashboard-widget.repository.ts`). A tile whose module is not installed (`unavailable`) is still dropped by the next save.
3. **Fixed (F-594):** the `range` description says 7, 30 or 90 days in the shop's time zone, any other value refused with 400 (`src/models/dashboard/dashboard.schemas.ts`).
4. One of each tile only (checked). An owner with two brands wants two revenue tiles.
5. A slow tile's query is abandoned, not cancelled (checked); ten impatient refreshes are ten queries.
6. ~~Titles and descriptions are English only.~~ Closed by #20 D14 (backlog 1474): titles,
   descriptions, the picker's headings and a tile's fixed row labels answer in the request's
   language, resolved after the cache. What a resolver reads from the data (a name, an action) is
   the data and is not translated.
7. Nothing lets an owner prepare a page for a role ("every shop assistant sees these four").
8. The helpdesk's tiles need `helpdesk:work`: a widget names one capability, so a custom role that
   only oversees the desk is offered none (both of the kernel's support roles hold it).

## Operations told here

| Operation                            | Journey | Scenario document                                                                        |
| ------------------------------------ | ------- | ---------------------------------------------------------------------------------------- |
| `GET /admin/dashboard/`              | J1      | [scenario](../../endpoints/scenarios/admin-dashboard/GET_admin_dashboard.md)             |
| `GET /admin/dashboard/widgets`       | J2      | [scenario](../../endpoints/scenarios/admin-dashboard/GET_admin_dashboard_widgets.md)     |
| `GET /admin/dashboard/widgets/{key}` | J2, J3  | [scenario](../../endpoints/scenarios/admin-dashboard/GET_admin_dashboard_widgets_key.md) |
| `PUT /admin/dashboard/layout`        | J2      | [scenario](../../endpoints/scenarios/admin-dashboard/PUT_admin_dashboard_layout.md)      |
