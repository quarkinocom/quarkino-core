# Running a Quarkino Core instance with Docker Compose

This directory runs one instance: the API, the worker, Postgres 17 and Redis 7, plus the commands
that install, upgrade and back it up. You need a host with Docker Engine 28 or newer and the Compose
plugin. Nothing else is installed on the host, and nothing is built there: the image comes from the
registry, `ghcr.io/quarkinocom/quarkino-core` (mirrored on Docker Hub as `quarkino/quarkino-core`).

Copy this directory to the host, `cd` into it, and run every command below from there.

## Before the first command

```bash
cp .env.example .env
```

In `.env`, set `QUARKINO_IMAGE` to the release to run (a tag such as `…/quarkino-core:1.2.3`, or a
digest), and `ADMIN_EMAIL` to the first owner's address. Set the addresses (`PUBLIC_APP_URL`,
`PUBLIC_WEB_URL`, `CORS_ORIGIN`, `COOKIE_DOMAIN`) and the mail relay (`SMTP_*`) for your domain.
Leave the secret lines empty; the next command fills them in.

## The five commands

**1. Generate the instance's secrets**, once:

```bash
docker compose run --rm secrets
```

It writes `JWT_SECRET`, `COOKIE_SECRET`, `OTP_PEPPER`, `ENCRYPTION_KEY` and `POSTGRES_PASSWORD`
into `.env`, and leaves the file at mode 0600. It never replaces a value that is set, and it prints
names, never values. It has no network, and nothing is left in a container. Back up `.env`: without
`ENCRYPTION_KEY`, the secrets the instance stores cannot be read.

**2. Install**, once:

```bash
docker compose run --rm install
```

It checks what it needs first (preflight), then applies the migrations, creates the owner and the
reference data, and exits. A password you did not set is generated and printed once, to your
terminal. Keep it: nothing else holds it, and the container is removed with its log when the
command exits. To start from a recipe, name it: `docker compose run --rm install --recipe
corporate-site --recipe shop`. `docker compose run --rm install --help` lists the options.

**3. Start**, and after any change to `.env`:

```bash
docker compose up -d
```

`upgrade` runs first on every start. With nothing to upgrade it syncs the reference data and exits.
`api` and `worker` start only when it exits 0. The API answers on `127.0.0.1:4000`:

```bash
curl -fsS http://127.0.0.1:4000/health/ready   # {"status":"ok","db":true,"redis":true}
```

Put a reverse proxy with TLS in front of it. Postgres and Redis are published nowhere.

**4. Back up:**

```bash
docker compose run --rm backup
```

It writes a `pg_dump` archive into the `backups` volume and prints its path, for example
`/backups/quarkino-20261001T120000Z.dump`. Media in the `media` volume, and `.env`, are backed up
separately.

**5. Upgrade** to a new release:

```bash
docker compose run --rm upgrade --backup-file /backups/<the file step 4 printed>
```

First set `QUARKINO_IMAGE` in `.env` to the new release, run `docker compose pull`, and take a
backup (step 4). The command above takes an upgrade lock, checks the path from your version to the
new one, applies the migrations, syncs the reference data, and tells the ops inbox
(`ops_notification_emails`) how it went. Then start the new release with step 3.

`docker compose up -d` alone also upgrades, but it asks for a backup when there is a migration to
apply: `upgrade` exits 2, naming what it needs, and `api` and `worker` stay stopped. Run step 5
first.

## When something goes wrong

- `docker compose logs upgrade` says why `upgrade` exited. Exit 2 is a refusal, and each check
  prints its fix. Exit 1 is a failure: the migration that failed and the database's error, which
  the notice to ops repeats. `/admin/system/info` shows the phase and the migration.
- To go back to the release you left, restore the backup taken before the upgrade, then set
  `QUARKINO_IMAGE` back and start:

  ```bash
  docker compose stop api worker
  docker compose run --rm backup sh -c 'dropdb --force "$PGDATABASE" && createdb "$PGDATABASE" &&
    pg_restore --exit-on-error --dbname="$PGDATABASE" /backups/<file>'
  docker compose up -d
  ```

  The database is recreated first on purpose: `pg_restore --clean` drops only what the archive
  holds, so a table the upgrade created would survive the restore without the migration that made
  it, and the next upgrade would fail on it.

- The previous release also runs on the newer database without a restore, as long as the newer
  release's migrations only added. `upgrade` refuses a downgrade, so start the API and the worker
  without it: set `QUARKINO_IMAGE` back, then

  ```bash
  docker compose up -d --no-deps api worker
  ```

  They log `schema ahead of code by N (rollback mode)`. Go forward again with step 5.

More: [`docs/install.md`](../../docs/install.md) and [`docs/upgrade.md`](../../docs/upgrade.md),
the full pages this one summarises; [`docs/data-lifecycle.md`](../../docs/data-lifecycle.md) for
what install and upgrade do; and [`docs/migrations.md`](../../docs/migrations.md) for recovering a
failed migration.
