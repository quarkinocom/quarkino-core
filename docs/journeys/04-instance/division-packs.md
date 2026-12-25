# Division packs

The places below a country's provinces, a country at a time: its cities, and for some its
neighbourhoods. The image carries each pack as a file with its source, the day it was read and its
licence; an instance installs the ones it needs, and an upgrade keeps them current without undoing
what an operator changed. The places themselves are then ordinary places of the tree
([places](places.md)), and the address form walks down to them ([site bootstrap](site-bootstrap.md)).

## Who, and what must be true first

- **Installing or taking out a pack is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
- **Operator**: `division_packs.list`, `.view`, `.create` (install and update), `.destroy`
  (uninstall), inside `settings:manage`. Reached under System, Places, on the Packs tab.
- The country's node and its provinces are in the tree: the installation plants them. A province
  with an ISO code is the kernel's; a pack binds it by that code and adds only its names in other
  languages.
- The worker is running: the routes queue a job, and the worker applies it. At the command line
  (J5) and in a recipe (J6) the work is done in the caller's own process, and no worker is needed.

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
  CLI["quarkino division-pack install | uninstall {key}"] --> NOW["Applied in that process, and done"]
  RCP["quarkino recipe apply divisions-ir"] --> NOW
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

1. "Install" → `POST /admin/division-packs/{key}/install` (or `?adopt=true`, below) → 202, the pack with `install.status:
INSTALLING`. A job is queued, and the audit log records who asked.
2. They poll → `GET /admin/division-packs/{key}` → `INSTALLING`, then `INSTALLED` at the image's
   version, with its place count.
3. The places are in the tree, each marked with the pack's key: `GET /admin/divisions/?packKey={key}`.

**Result.** The country's cities (or neighbourhoods) are places of the tree, named in every language
the pack carries. The provinces are the kernel's rows, never duplicated, now with their Persian
names. An address can name a city, a zone can list one.

**If, and else.**

| What is different                                                              | Answer                                                                                                                                                                                                                                            | What next                                                                        |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| A job for this pack is already running                                         | 409 `division_packs.busy`                                                                                                                                                                                                                         | Keep polling                                                                     |
| The pack requires one not installed                                            | 409 `division_packs.requires`, naming it                                                                                                                                                                                                          | Install that one first                                                           |
| The operator already made a city of the same name there                        | Adopted: it gains the pack's key, keeps its own names, and a later version never overwrites it                                                                                                                                                    | —                                                                                |
| Places of those names there are another source's (an import's, another pack's) | `FAILED`; `install.conflicts` lists every one (the pack's row, the place's name and level, the key holding it), `error` says how many; nothing written                                                                                            | Rename or delete them, or install again with `?adopt=true` ([places](places.md)) |
| `?adopt=true`, over an import's places                                         | Each is taken over: the pack's key, the operator's names kept, only a missing name or coordinates filled; a later version never overwrites it; a re-import skips it (`transfer.import.division.skip.adopted`) and still finds the places under it | —                                                                                |
| `?adopt=true`, over another pack's place                                       | Still refused, listed in `install.conflicts`: a place is never cut from the pack that wrote it                                                                                                                                                    | Uninstall that pack, or rename the place                                         |
| A province of the pack is not in the tree                                      | The pack creates it                                                                                                                                                                                                                               | —                                                                                |
| The job fails (the database goes away)                                         | `FAILED`, `error` says why                                                                                                                                                                                                                        | Nothing was written: the pack is one transaction. Install again                  |
| Installed already, same version                                                | 202; the job writes nothing                                                                                                                                                                                                                       | —                                                                                |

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
   names them, or an operator's own place sits under them), and `namesKept`: how many of the
   country's existing provinces the pack named. Nothing changes.
2. They confirm → the same without `dryRun` → 202, `UNINSTALLING`.
3. The job deletes what nothing needs, retires the rest with the pack's places above them, and
   removes the install: `GET …/{key}` answers `install: null`.

**Result.** The pack's places that nothing named are gone; the rest are retired, so every address,
zone and promotion keeps its place. The names this pack gave the country's existing provinces are
kept: those provinces were the kernel's before the pack, so they stay, with the Persian names it gave
them (`namesKept`, in the dry run and in the audit entry). Every place the pack itself created that
nothing names is deleted.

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

### J5. An operator installs and uninstalls a pack at the command line

**Where they are.** A shell on the instance, with no browser: an install script, or an operator over
SSH. `quarkino division-pack` reads `DATABASE_URL` and `REDIS_URL` as every command does.

1. `quarkino division-pack list` → each pack the image carries, its version, and its state: `not
installed`, `installed`, `installed <old>; <new> available`, `installing`, `uninstalling`, or
   `failed: <why>`. With `--json`, `result.packs` is what `GET /admin/division-packs/` answers.
2. `quarkino division-pack install ir` → the job runs in that process: the same checks, the same
   claim and the same audit entries as the panel's Install, then the apply. It returns when the
   places are written, with what it created, updated, kept and found dropped. Exit 0.
3. `quarkino division-pack uninstall ir --dry-run` → the counts J4's dry run answers: places that
   would be deleted, retired, and why. Nothing changes.
4. `quarkino division-pack uninstall ir` → the uninstall runs in that process. Exit 0 with what it
   deleted and retired, and that the names this pack gave the country's existing provinces are kept.

**Result.** As J2 and J4, without the worker and without polling. `--locale fa` answers in Persian;
the default is `en`. Every line is the message catalogue's (`division_packs.cli.*`).

**If, and else.** Each refusal is the API's, in its words, exit 1; `--json` carries its key in
`result.refused`.

| What is different                                     | Answer                               | What next                                             |
| ----------------------------------------------------- | ------------------------------------ | ----------------------------------------------------- |
| A key the image does not carry                        | `division_packs.not_found`           | `list`                                                |
| The pack requires one not installed                   | `division_packs.requires`, naming it | Install that one first                                |
| An installed pack requires it (the dry run too)       | `division_packs.required_by`         | Uninstall that one first                              |
| Not installed                                         | `division_packs.not_installed`       | —                                                     |
| A job for it is running (the panel's, or another run) | `division_packs.busy`                | Wait, then run again                                  |
| The apply fails                                       | Exit 1; the install is `FAILED`, why | Nothing was written: run again. It is never left busy |
| `--dry-run` on `install`, a second key, no action     | Exit 3, `division_packs.cli.usage`   | —                                                     |

**What else changes.** Audit `division_pack.requested` and `division_pack.finished`, with no actor.
**Order and time.** About two seconds for `ir`. **Can it be taken back.** `uninstall`, or `install`.

### J6. An installation starts from a recipe that installs a pack

**Where they are.** `quarkino install --recipe divisions-ir`, or `quarkino recipe apply
divisions-ir-tehran-neighbourhoods` on an installed instance.

1. The plan reads each `divisionPack` step: `create` for a pack not installed; `skipped` for one
   somebody installed already (the first-party recipes say `onConflict: skip`, so it stays theirs);
   `invalid` for a key the image does not carry or a pack whose job is running.
2. Apply installs each pack in that process, as J5 does, and records its install row in the
   recipe's ledger. `divisions-ir-tehran-neighbourhoods` requires `divisions-ir`, which is applied
   first when it is not yet.
3. Applied again, the recipe writes nothing: each step `exists`.
4. `quarkino recipe remove divisions-ir` uninstalls the pack it installed, as J4 does: a place an
   address, a zone or a promotion names is retired, not deleted.

**Result.** The packs are installed with the instance, by the recipe that names them, and removing
the recipe takes back only what it installed.

**If, and else.**

| What is different                                        | Answer                                                             | What next                           |
| -------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------- |
| A step's pack requires one neither installed nor earlier | The apply fails at that step, in `division_packs.requires`'s words | Add the step, or require the recipe |
| Removing a recipe another applied recipe requires        | Refused, naming it                                                 | Remove that one first               |
| A pack it installed is required by one installed by hand | Kept, `in use`, in `division_packs.required_by`'s words            | Uninstall that one, remove again    |
| The apply fails                                          | The install is `FAILED`; the recipe resumes at the step            | Run the recipe again                |

**What else changes.** The recipe's application and its audit entries, beside the packs'. **Order
and time.** Seconds. **Can it be taken back.** `quarkino recipe remove`.

## Seen as a product

1. A place a newer version drops is only counted, in the job's audit entry; nothing lists which. The
   panel can find them as the pack's places the file no longer names, but no route answers that yet.
2. A dry run of an install (what an update would create, move and keep) is not offered: the engine
   decides inside the job's transaction. The proposal's `GET …/{key}` with a plan is not built.
3. Uninstalling `ir` leaves the Persian names it gave the kernel's 31 provinces, and their search
   text: the provinces are the kernel's rows, and the uninstall leaves them as they are. A recipe's
   round trip declares it (`test/contract/recipe-kind-slots.test.ts`).
4. A recipe whose pack requires another that no earlier step installs is refused only when that step
   runs: the planner reads every step before any applies. The steps before it stay applied.
5. A place an uninstall retired stays retired when the pack is installed again (checked
   [src/services/geo/packs/apply.ts]: `isActive` is not one of the pack's fields).

## Operations told here

| Operation                                    | Journey | Scenario document                                                                                     |
| -------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------- |
| `GET /admin/division-packs/`                 | J1      | [scenario](../../endpoints/scenarios/admin-division-packs/GET_admin_division-packs.md)                |
| `GET /admin/division-packs/{key}`            | J1, J2  | [scenario](../../endpoints/scenarios/admin-division-packs/GET_admin_division-packs_key.md)            |
| `POST /admin/division-packs/{key}/install`   | J2, J3  | [scenario](../../endpoints/scenarios/admin-division-packs/POST_admin_division-packs_key_install.md)   |
| `POST /admin/division-packs/{key}/uninstall` | J4      | [scenario](../../endpoints/scenarios/admin-division-packs/POST_admin_division-packs_key_uninstall.md) |
