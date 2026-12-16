# Backups: on a schedule, off the host, and a restore that was tried

An instance is three things: its `.env`, its database and its media. What each is, and how to copy it
by hand, is in [`install.md`](../install.md#what-to-back-up). This page is the schedule.

## On a schedule

- **Compose bundle**: `docker compose --profile backups up -d` starts the `backups` service.
- **Dokploy stack**: the service runs with the stack.

It writes a `pg_dump` archive when it starts and every `BACKUP_EVERY_HOURS` (24) after, into the
`backups` volume, as `scheduled-0.dump`, `scheduled-1.dump` and so on. After `BACKUP_KEEP` (14) of
them the oldest is written over. Nothing is deleted, and the archives the operator takes by hand
before an upgrade (`quarkino-<time>.dump`) are never touched.

The container is **unhealthy** when the last good archive is older than two rounds, and its log says
`backup FAILED`. Watch one of the two: a schedule that stopped looks exactly like one that runs.

## Off the host

An archive in a volume of the same host is lost with the host. Copy it somewhere else, from the
host's cron, with whatever the host already has. With [rclone](https://rclone.org), which speaks S3,
SFTP and most others:

```bash
rclone copy /var/lib/docker/volumes/<project>_backups/_data remote:quarkino/backups
```

and, where media are on the host (`MEDIA_STORAGE_MODE=in_process`):

```bash
rclone copy /var/lib/docker/volumes/<project>_media/_data remote:quarkino/media
```

`docker volume ls` prints the volumes' names. The archives hold people's data: encrypt the remote
(`rclone config`, type `crypt`) and keep its access apart from the server's. `.env` goes with them
once, and again when it changes: without `ENCRYPTION_KEY` the secrets inside a restored database
cannot be read.

## Try a restore

A backup nobody restored is a guess. Once after setting this up, and then every few months:

```bash
docker compose run --rm backup sh -c 'createdb restore_drill && pg_restore --exit-on-error --dbname=restore_drill /backups/scheduled-0.dump && psql -d restore_drill -c "select count(*) as migrations from _prisma_migrations" -c "select count(*) as people, max(created_at) as newest from users"; dropdb restore_drill'
```

It restores into a database of its own beside the live one, prints what is in it and removes it. The
newest person's date says how old the archive is. Under Dokploy, the part inside `sh -c '…'` runs in
a terminal of the `backups` service. The live restore is in
[`upgrade.md`](../upgrade.md#restore-the-backup).
