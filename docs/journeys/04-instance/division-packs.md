# Division packs

The places below a country's provinces, a country at a time: its cities, and for some its
neighbourhoods. The image carries each pack as a file with its source, the day it was read and its
licence; an instance installs the ones it needs, and an upgrade keeps them current without undoing
what an operator changed. The places themselves are then ordinary places of the tree
([places](places.md)), and the address form walks down to them ([site bootstrap](site-bootstrap.md)).

## Who, and what must be true first

- **Operator**: `division_packs.list`, `.view`, `.create` (install and update), `.destroy`
  (uninstall), inside `settings:manage`. Reached under System, Places, on the Packs tab.
- The country's node and its provinces are in the tree: the installation plants them. A province
  with an ISO code is the kernel's; a pack binds it by that code and adds only its names in other
  languages.
- The worker is running: the routes queue a job, and the worker applies it.

The image carries two packs today, both from Wikidata (CC0):

| Pack                       | Places                                                               | Requires |
| -------------------------- | -------------------------------------------------------------------- | -------- |
| `ir`                       | Iran's 31 provinces (bound) and 1,274 cities, in English and Persian | —        |
| `ir-tehran-neighbourhoods` | 138 neighbourhoods of the city of Tehran                             | `ir`     |

## The map

```mermaid
flowchart TD
  LIST["GET /admin/division-packs"] --> ONE["GET /admin/division-packs/{key}"]
  ONE -->|"not installed, or an update"| INS["POST …/{key}/install: 202"]
  INS --> JOB["The worker applies it"]
  JOB --> POLL["GET …/{key}: INSTALLED, or FAILED with why"]
  ONE -->|"installed"| DRY["POST …/{key}/uninstall?dryRun=true: 200, the counts"]
  DRY --> UN["POST …/{key}/uninstall: 202"]
  UN --> JOB2["The worker deletes what nothing needs, retires the rest"]
  UPG["quarkino upgrade, a newer image"] -->|"an installed pack at another version"| JOB
```

## Journeys

### J1. An operator sees the packs

**Where they are.** System, Places, the Packs tab.

1. → `GET /admin/division-packs/` → one item per pack the image carries: its title in the panel's
   language, country, levels, the packs it requires, licence, attribution, sources with the day each
   was read, version and place count, and `install`, null when nobody asked for it.
2. They open one → `GET /admin/division-packs/{key}` → the same, with `inTree`: how many of its
   places the tree holds now, and how many are retired.

**Result.** They know what each pack would add, where it came from, and whether it is installed.

**If, and else.**

| What is different                 | Answer                         | What next                          |
| --------------------------------- | ------------------------------ | ---------------------------------- |
| A key the image does not carry    | 404 `division_packs.not_found` | Read the list                      |
| `install.updateAvailable` is true | —                              | Offer Update (J3)                  |
| `install.status` is `FAILED`      | `install.error` says why       | Install again; nothing was written |

**What else changes.** Nothing. **Order and time.** At once. **Can it be taken back.** Not
applicable.

### J2. An operator installs a pack and watches it

**Where they are.** A pack's card, with Install.

1. "Install" → `POST /admin/division-packs/{key}/install` → 202, the pack with `install.status:
INSTALLING`. A job is queued, and the audit log records who asked.
2. They poll → `GET /admin/division-packs/{key}` → `INSTALLING`, then `INSTALLED` at the image's
   version, with its place count.
3. The places are in the tree, each marked with the pack's key: `GET /admin/divisions/?packKey={key}`.

**Result.** The country's cities (or neighbourhoods) are places of the tree, named in every language
the pack carries. The provinces are the kernel's rows, never duplicated, now with their Persian
names. An address can name a city, a zone can list one.

**If, and else.**

| What is different                                       | Answer                                                                                             | What next                                                                                              |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| A job for this pack is already running                  | 409 `division_packs.busy`                                                                          | Keep polling                                                                                           |
| The pack requires one not installed                     | 409 `division_packs.requires`, naming it                                                           | Install that one first                                                                                 |
| The operator already made a city of the same name there | Adopted: it gains the pack's key, keeps its own names                                              | —                                                                                                      |
| A spreadsheet already loaded a place of that name there | `FAILED`: the tree's one-name-per-parent rule; the pack does not adopt a place a spreadsheet keyed | Rename or delete that place, or keep the spreadsheet's and leave the pack out ([places](places.md) J8) |
| A province of the pack is not in the tree               | The pack creates it                                                                                | —                                                                                                      |
| The job fails (the database goes away)                  | `FAILED`, `error` says why                                                                         | Nothing was written: the pack is one transaction. Install again                                        |
| Installed already, same version                         | 202; the job writes nothing                                                                        | —                                                                                                      |

**What else changes.** Audit `division_pack.requested` and `division_pack.finished`, with the counts.
The search finds the new places by any of their names. **Order and time.** About two seconds for
`ir` once the worker takes the job. **Can it be taken back.** Uninstall it (J4).

### J3. A newer image brings an update

**Where they are.** `quarkino upgrade` to an image that carries an installed pack at a newer version,
or a card that shows Update.

1. The upgrade, after the reference data, queues an update for each installed pack whose version
   differs, and says so (`divisionPacksQueued` in its result). A pack nobody installed is not
   touched.
2. Or the operator presses "Update" → `POST /admin/division-packs/{key}/install` → 202.
3. The job applies the new version.

**Result.** New places are added. A place nobody touched follows the new data: a new name, a new
Persian name, a new parent with everything below it. A place an operator renamed, translated, moved
or deleted is left as they left it. A place the new version no longer lists stays, and the job's
audit entry counts it (`dropped`); retire it by hand if it should go.

**If, and else.**

| What is different                       | Answer                                          | What next                            |
| --------------------------------------- | ----------------------------------------------- | ------------------------------------ |
| Redis is down during the upgrade        | The upgrade passes, and warns                   | Update from the panel                |
| The update fails                        | `FAILED` with the version that was there before | The old version stands; update again |
| The operator deleted a city of the pack | It stays deleted                                | Add it by hand to have it back       |

**What else changes.** Audit `division_pack.finished`. **Order and time.** After the upgrade, as the
worker takes each job. **Can it be taken back.** Not to the older version: the image carries one.

### J4. An operator uninstalls a pack

**Where they are.** An installed pack's card, with Uninstall.

1. "Uninstall" first asks → `POST /admin/division-packs/{key}/uninstall?dryRun=true` → 200: how many
   places would be deleted, how many retired, and why (an address, a shipping zone or a promotion
   names them, or an operator's own place sits under them). Nothing changes.
2. They confirm → the same without `dryRun` → 202, `UNINSTALLING`.
3. The job deletes what nothing needs, retires the rest with the pack's places above them, and
   removes the install: `GET …/{key}` answers `install: null`.

**Result.** The pack's places that nothing named are gone; the rest are retired, so every address,
zone and promotion keeps its place. The kernel's provinces stay, with the Persian names the pack gave
them.

**If, and else.**

| What is different             | Answer                                            | What next                                                  |
| ----------------------------- | ------------------------------------------------- | ---------------------------------------------------------- |
| Not installed                 | 409 `division_packs.not_installed`                | —                                                          |
| An installed pack requires it | 409 `division_packs.required_by`, the dry run too | Uninstall that one first                                   |
| A job for it is running       | 409 `division_packs.busy`                         | Wait                                                       |
| Installed again later         | Its places are created again                      | The ones it retired stay retired: restore them in the tree |

**What else changes.** Audit `division_pack.requested` and `division_pack.finished`, with the counts.
**Order and time.** Seconds once the worker takes the job. **Can it be taken back.** Install it again
(J2).

## Seen as a product

1. A place a newer version drops is only counted, in the job's audit entry; nothing lists which. The
   panel can find them as the pack's places the file no longer names, but no route answers that yet.
2. A dry run of an install (what an update would create, move and keep) is not offered: the engine
   decides inside the job's transaction. The proposal's `GET …/{key}` with a plan is not built.
3. A place an uninstall retired stays retired when the pack is installed again (checked
   [src/services/geo/packs/apply.ts]: `isActive` is not one of the pack's fields).

## Operations told here

| Operation                                    | Journey | Scenario document                                                                                     |
| -------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------- |
| `GET /admin/division-packs/`                 | J1      | [scenario](../../endpoints/scenarios/admin-division-packs/GET_admin_division-packs.md)                |
| `GET /admin/division-packs/{key}`            | J1, J2  | [scenario](../../endpoints/scenarios/admin-division-packs/GET_admin_division-packs_key.md)            |
| `POST /admin/division-packs/{key}/install`   | J2, J3  | [scenario](../../endpoints/scenarios/admin-division-packs/POST_admin_division-packs_key_install.md)   |
| `POST /admin/division-packs/{key}/uninstall` | J4      | [scenario](../../endpoints/scenarios/admin-division-packs/POST_admin_division-packs_key_uninstall.md) |
