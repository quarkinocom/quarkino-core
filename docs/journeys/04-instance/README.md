# The shell, settings, languages and the instance

Everything that is true of the whole installation rather than of one record in it: what a client
reads before it can draw anything, the frame of the admin panel (menu, search, home page), the
settings and the feature switches that decide how every other folder behaves, the tree of places
addresses are written in, the second and third language of everything, the live connections, and the
developer's view of the running system. Almost nothing here is sold or published. Nearly everything
here changes what somebody else sees.

## Who takes part

| Actor                     | What they do here                                                                                            | Held by                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| The site or app           | Reads its configuration, settings, countries; opens live connections                                         | Nobody signed in, or a customer                                                                                   |
| Any operator              | Sees the menu, arranges it, searches, arranges the home page                                                 | Every account that may enter the panel                                                                            |
| Settings operator         | Settings, feature switches, places                                                                           | `settings:manage`, `features:manage` (or the finer `settings.*`, `features.*`, `divisions.*`, `division_packs.*`) |
| Content operator          | Translates records and entries, keeps the glossary, runs assist actions                                      | `content:manage` / `content.*.view`, `.create`, `.edit`                                                           |
| Media operator            | Runs the two alt-text assist actions                                                                         | `media:manage`                                                                                                    |
| Reviewer                  | Approves or rejects machine translations                                                                     | `translation_review.process`                                                                                      |
| Developer (install level) | Languages, the gated settings groups, build and queues                                                       | `instance:manage`, `locales:manage`; `realtime.view` is also the super-admin's                                    |
| The platform              | Probes, metrics scraper, proxy check                                                                         | Nothing, or the metrics token                                                                                     |
| The system                | The translation worker, the queues, the caches, the live-connection hub                                      | —                                                                                                                 |
| Outside parties           | A translation or model provider: receives text, and for one action an image; the mail channel for ops alerts | Configured outside the panel: no operation here writes a provider ([assist](assist.md), Found 1)                  |

## The map

```mermaid
flowchart TD
  P["Probes and metrics"] --> RUN["Running the instance: build, queues"]
  SITE["Site bootstrap: config, settings, countries"]
  SET["Settings"] -->|"public keys"| SITE
  SET -->|"group locales"| LANG["Languages: enabled, default"]
  FEAT["Feature switches"] -->|"404 feature.not_found on gated routes"| ALL["Every other folder"]
  FEAT --> SITE
  FEAT --> SHELL["Panel shell: menu, search"]
  FEAT --> DASH["Dashboard"]
  SHELL --- DASH
  PLACES["Places"] -->|"provinces, addresses, shipping zones, promotions"| SITE
  PACKS["Division packs"] -->|"a country's cities"| PLACES
  LANG --> TR["Translating records and entries"]
  LANG -->|"each language's sentences"| MSG["System messages, overridden"]
  GL["Glossary and memory"] --> TR
  TR --> REV["Review of machine translations"]
  REV -->|"approved pairs"| GL
  ASSIST["Assist actions"] -->|"machine-assisted fields"| REV
  RT["Live connections"] --- RUN
  SET --> RT
```

## The states records move through

A **translation job** (one entry, one run) is the only record here with a status column; a bulk run
has none and is worked out from its jobs every time it is read
[src/services/content/bulk-translate.service.ts].

```mermaid
stateDiagram-v2
  [*] --> QUEUED: bulk start, or one entry's translate
  QUEUED --> RUNNING: the worker claims it
  RUNNING --> COMPLETED: every language written
  RUNNING --> PARTIAL: some written
  RUNNING --> FAILED: none written
  RUNNING --> RUNNING: the worker died or a save was refused, stuck for good
```

A **machine-written field** exists or does not: the row beside the field is the mark. A person's edit
or a reviewer's approval deletes it; a rejection leaves it
[src/services/content/machine-origin.service.ts].

A **feature** is on or off; a **setting** exists, is overridden by an organisation, or falls back to
the shipped default; a **ticket** for a live connection is unused, spent or lapsed.

## Files

| File                                               | What it tells                                                                 |
| -------------------------------------------------- | ----------------------------------------------------------------------------- |
| [probes-and-metrics.md](probes-and-metrics.md)     | Is it up, is it ready, what is it doing: the platform's four addresses        |
| [site-bootstrap.md](site-bootstrap.md)             | What a site or app reads before its first screen, and the address form        |
| [panel-shell.md](panel-shell.md)                   | The menu, its badges, arranging it, and one search over everything            |
| [dashboard.md](dashboard.md)                       | The operator's home page: reading it, adding and moving tiles                 |
| [settings.md](settings.md)                         | Finding, changing, overriding, defining and deleting a setting                |
| [features.md](features.md)                         | Switching parts of the product on and off                                     |
| [languages.md](languages.md)                       | Which languages are offered, the default, and what a new default leaves       |
| [messages.md](messages.md)                         | The system's sentences, overridden by an operator, and what an upgrade leaves |
| [places.md](places.md)                             | Countries, provinces, cities: building, moving, deleting, naming              |
| [division-packs.md](division-packs.md)             | A country's cities, installed, updated and uninstalled a pack at a time       |
| [translating-records.md](translating-records.md)   | Copy in a second language, coverage, and translating fifty entries            |
| [glossary-and-memory.md](glossary-and-memory.md)   | Words that must not be translated, and translations already paid for          |
| [translation-review.md](translation-review.md)     | A person between the machine's text and the public                            |
| [assist.md](assist.md)                             | Asking for a draft, a summary, alt text, search strings, terms                |
| [realtime.md](realtime.md)                         | Holding a live connection, losing it, and resuming; watching them             |
| [running-the-instance.md](running-the-instance.md) | What build is this, what is stuck on the queues, what plugs in where          |

## Neighbouring folders

Named here, told there ([the manifest](../manifest.json) says which operation is whose):
sign-in, step-up and blocked addresses are **01-access**; the address book is **02-people**; roles, audit rows, change history and organisations are **03-governance**; entries, publishing and one entry's translation are
**06-editorial**; media, upload rules and the menus of the site are **07-site**; currencies are **09-catalogue**; money is **13-money**; notification templates and the in-app inbox are **14-messaging**;
spend alerts, reports and exports are **15-data-support**. Screens:
[screens](../../admin-panel/screens.md), [foundation](../../admin-panel/foundation.md).
