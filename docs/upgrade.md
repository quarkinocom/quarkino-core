# Upgrading an instance

An upgrade moves an instance installed from the compose bundle ([`install.md`](install.md)) to a
newer release: the image changes, the migrations apply, and the reference data syncs. The data an
instance holds stays as it is, the settings an operator edited included. Every command below is
run on the host, in the directory that holds the bundle.

## The rules

These come from [D-005](decisions/D-005-versions-and-upgrades.md), sections 4 and 6.

- **Within a major, any release upgrades directly to the newest.** From 1.2.0 to 1.7.3 is one
  upgrade.
- **Crossing a major, stop at the last minor of the previous major.** From 1.2.0 to 2.1.0 is two
  upgrades: to the newest 1.9, then to 2.1.0. The new release's image carries the rule
  (`release-policy.json`), and the upgrade refuses a path it does not allow, naming the release to
  stop at.
- **No downgrade.** The upgrade refuses a release older than the one installed, and a database
  holding a migration the image does not know. Going back is one of two things, both below:
  running the previous release on the newer database, or restoring the backup.
- **Before 1.0 there are no upgrade paths to keep.** A squash of the migration history recreates
  the databases that hold the old one ([D-004](decisions/D-004-data-layer.md), rules 9
  and 10), so an instance from before a squash is installed again, not upgraded.

**A project's build** carries the core release it is built on, with its own build as metadata:
`2.0.0+trial.7` is the core's 2.0.0, built by the project `trial` for the seventh time
([D-009](decisions/D-009-starting-a-project.md), D82.6). The rules above read the core part alone
(SemVer §10 ignores build metadata for precedence): the stops and the downgrade hold for a project
as for the core, and a newer build of the same core release upgrades in place, applying the
project's new migrations. `GET /admin/system/info` answers the whole version, the `core` it carries
and the `build`. Its image is tagged `2.0.0_trial.7`, because an image tag may not hold `+`. A
version whose metadata is not SemVer's (`2.0.0+trial_7`) is a development build, judged by its
migration history alone, as `0.0.0-development` is.

Read the release notes first: the GitLab release of every version between yours and the new one.
A release that needs something from you says so in an upgrade note.

## From 1.x to 2.0

Straight from any 1.x: there is no stop on the way (`release-policy.json`). The steps are the ones
below. What is different from a minor:

1. **Read every upgrade note of 2.0.0**, in its release notes; the ones marked `Action required`
   come first. They are for an instance that has payment messages in a locales directory, a gateway
   calling the generic payment webhook, a Stripe webhook endpoint, or custom roles that confirm
   payments. An instance with none of these has nothing to do beforehand.
2. **Check the clients.** 2.0 breaks parts of the API that 1.x promised:
   [`api-versioning.md`](api-versioning.md) lists each with what replaces it. A front end built
   against 1.x is updated with the instance, not after it.
3. **Modules.** Payments and the wallet are modules of their own. The shop needs both and takes them
   with it. An instance that names its modules, without the shop, names them too if it takes
   payments.
4. **The media volume** becomes the `node` user's on the first start. With a very large one the
   first start takes as long as a listing of its files.

A 2.0.0 release candidate upgrades to the next one and to 2.0.0. It is for trying: a candidate may
still change what the one before it did, and a client's instance waits for 2.0.0.

## 1. The new release

In `.env`, set `QUARKINO_IMAGE` to the new release, by version or by digest, then pull it:

```bash
docker compose pull
```

`pull` also fetches the newest Postgres 17 and Redis 7 patch releases, and step 5 restarts them on
it. Take the bundle's files from the new release's tag as well, if they changed: the release notes
say so.

## 2. A backup

```bash
docker compose run --rm backup
```

It prints the archive's path, for example `/backups/quarkino-20261001T120000Z.dump`. The upgrade
asks for it whenever it has a migration to apply.

## 3. A check, if you want one first

```bash
docker compose run --rm --entrypoint node upgrade dist/cli.js preflight upgrade --backup-file /backups/quarkino-20261001T120000Z.dump
```

It runs the upgrade's checks and writes nothing: the environment, the secrets, the modules, the
database and Redis, the path from your version to the new one, the migrations to apply, and the
backup. Each check that fails prints its fix. The upgrade runs the same checks itself, so this
step only tells you sooner.

## 4. The upgrade

```bash
docker compose run --rm upgrade --backup-file /backups/quarkino-20261001T120000Z.dump
```

In order, it:

1. takes the upgrade lock, so a second upgrade started meanwhile does nothing;
2. runs the checks of step 3, and stops at the first refusal, with exit 2, having written nothing;
3. records the run, applies the migrations, and syncs the reference data;
4. records how the run ended, and tells the ops inbox (`ops_notification_emails`, set at the first
   sign-in: [`install.md`](install.md#6-the-first-sign-in)).

| Exit | Meaning                                                                                      |
| ---- | -------------------------------------------------------------------------------------------- |
| 0    | Upgraded. The last lines say from which version to which, and whether ops were told.         |
| 1    | Failed. It names the phase, the migration when a migration failed, and the database's error. |
| 2    | Refused by a check. Nothing was written; each failed check printed its fix.                  |

## 5. Start the new release

```bash
docker compose up -d
```

`upgrade` runs again first, finds nothing to do, and exits 0; then `api` and `worker` start on the
new image. Check the API:

```bash
curl -fsS http://127.0.0.1:4000/health/ready
```

`docker compose up -d` on its own also upgrades, but it cannot take a backup: when there is a
migration to apply, `upgrade` exits 2 asking for one, and `api` and `worker` stay stopped. Steps 2
and 4 come first.

## The history

- **The run's own output**, in your terminal; `docker compose logs upgrade` for the one `up -d`
  ran.
- **`GET /admin/system/info`** (the developer tier) answers `lastUpgrade`: the versions, the
  status, when it started and ended, the phase and the migration where a failed run stopped, and
  whether ops were told.
- **The ops notice**: `system.upgrade_completed` or `system.upgrade_failed`, to
  `ops_notification_emails`. It is sent by the upgrade itself, with no worker running, so a failed
  upgrade is reported while the instance is down.

A start with nothing to upgrade records nothing and tells nobody. A run that was killed is marked
interrupted by the next one, which says so.

## The scheduled jobs of a module that is gone

A module schedules its recurring jobs (a sweep, a reminder) in Redis, where they outlive the
process that installed them. The worker records each one it installs from a module. When a
release no longer contains a module, or renames one of its schedules, the upgrade removes every
scheduler the record holds and no enabled module declares, from Redis and from the record, and
names each one: `✓ removed the job scheduler <queue>/<key>, which <module> declared and this build
does not`. Otherwise it would keep adding jobs to a queue nothing reads.

- **The worker does the same when it starts.** If the upgrade cannot reach Redis for this, it
  warns and still succeeds, and the worker removes them at its next start.
- **A module switched off** with `QUARKINO_MODULES` loses its schedules at the worker's start, and
  gets them back when it is switched on again.
- **A schedule created at runtime**, such as a scheduled report or export, is not in the record,
  and nothing here removes it.
- **The record starts with the release that brought it.** A module removed before that release
  has no record, and its schedulers are not removed this way.

## When an upgrade fails

- **Exit 2** is a refusal: nothing was written. Do what the failed check says, and run step 4
  again.
- **Exit 1 in the `migrate` phase:** the migrations before the failed one are applied, and the
  reference data was not synced. The API and the worker refuse to start on a database behind their
  image, and say which migration is missing. Fix the cause and run step 4 again, or restore the
  backup. [`migrations.md`](migrations.md) says how a failed migration is recovered.
- **Exit 1 in a later phase:** the migrations are applied. Fix the cause and run step 4 again.
- **"Another upgrade is running":** one holds the lock. This one did nothing. If none is running,
  the lock went with its process, and the next run takes it.

## Going back

### The previous release on the newer database

The release you left runs on the upgraded database, without a restore, as long as the new
release's migrations only added. Within a major they do: a migration that removes something ships
a release after the code stopped using it ([`migrations.md`](migrations.md), "Expand and
contract"), and CI checks it on every release (`rollback_test`). The upgrade refuses a downgrade,
so start the two processes without it. Set `QUARKINO_IMAGE` back to the release you left, then:

```bash
docker compose up -d --no-deps api worker
```

Both log `schema ahead of code by N (rollback mode)`. Go forward again with steps 1 to 5.

### Restore the backup

To return to the database as it was before the upgrade, restore the archive of step 2, then set
`QUARKINO_IMAGE` back and start:

```bash
docker compose stop api worker
docker compose run --rm backup sh -c 'dropdb --force "$PGDATABASE" && createdb "$PGDATABASE" && pg_restore --exit-on-error --dbname="$PGDATABASE" /backups/quarkino-20261001T120000Z.dump'
docker compose up -d
```

The database is recreated first on purpose. `pg_restore --clean` drops only what the archive
holds, so a table the upgrade created would survive the restore without the migration that made
it, and the next upgrade would fail on it. Whatever was written after the backup is lost.
