# Running a Quarkino Core instance as a Dokploy Stack

`stack.yml` runs one instance on a Dokploy server: the API, the worker, Postgres 17 and Redis 7, on
Dokploy's own network, with Dokploy's Traefik in front. It is the Compose bundle
([`../compose`](../compose)) rewritten for Docker Swarm, which is what a Dokploy Stack deploys.

Use it for a stage box. For an instance that holds real data, read "Before real data" below first.

## The first deploy

1. **Let Dokploy pull the image.** Releases are public on Docker Hub
   (`docker.io/quarkino/quarkino-core`) and on GHCR (`ghcr.io/quarkinocom/quarkino-core`), the same
   digest on both, so no credential is needed. Use whichever registry the server reaches. An image in a private registry (a project's
   own build) needs a registry credential in Dokploy, so the Swarm node can pull.
2. **Create a Stack** and paste `stack.yml` as its compose file.
3. **Fill in the Environment tab** from `.env.example`. Set the image, the five secrets (each its
   own value; the file has the commands), `ADMIN_EMAIL`, and the four addresses. `CORS_ORIGIN` lists
   real origins: the instance does not start with `*`.
4. **Add the domain**: Domains → service `api`, port `4000`, the host `PUBLIC_APP_URL` names, HTTPS
   on.
5. **Deploy.** The `api` service installs the instance, then starts. The worker waits for it.
6. **Read the owner's password** in the `api` service's log, once, sign in and change it. With
   `--allow-demo` the demonstration accounts' passwords are printed there too. Then clear the
   log's retention or redeploy, and remove `ADMIN_PASSWORD` if you set one.

`GET /health` on the domain answers 200 when the API is up.

## What each start does

The `api` container runs three commands in order, and stops at the first that fails:

```
quarkino install …        an empty database: creates the schema, the owner and the reference data
                          an installed one: changes nothing
quarkino upgrade          applies the migrations and reference data a new image brings
node dist/server.js       listens
```

So a redeploy with a newer image **is** the upgrade. The worker starts once `quarkino doctor` says
the instance is installed with nothing pending, and prints what it is waiting for until then.

A step that fails exits the container and Swarm starts it again after five seconds. That is how the
stack waits for Postgres on a cold start, and it is also what a real failure looks like: a
restarting `api` service. Its log names the check that refused and the fix.

## Day to day

- **A new release**: set `QUARKINO_IMAGE` to it and redeploy the Stack. (`…:edge`, `main`'s head,
  is not published on GitHub yet: until it is, a stage box follows the release candidates.)
- **Another module, or fewer**: set `QUARKINO_MODULES` in the Environment tab and redeploy. Unset, the
  instance runs every module but the opt-in ones, `helpdesk` and `chat_bots`. The list replaces that default:
  `content,wallet,payments,commerce,engagement,helpdesk` is the default and the helpdesk. The API and the
  worker both get it, and the `quarkino upgrade` of each start brings what a newly named module needs. The
  `stack.yml` of 1.0.0-rc.6 and before does not hand the variable on: paste this one first.
- **Health**: open a terminal on the `api` service and run `node dist/cli.js doctor`.
- **Backups**: the `backups` service writes one a day and keeps fourteen, on this server only.
  [`backups.md`](../../docs/runbooks/backups.md) has the copy off it and the restore to try. One taken by
  hand: Dokploy's own database backups do not see this Postgres, which is a service of the
  stack. From a terminal on the `quarkino-postgres` service:
  `pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB" > /tmp/quarkino.dump`, and copy it off the box.
- **Starting over** (a stage box only): remove the Stack **and its volumes** (`pgdata`,
  `redisdata`, `media`, `backups`), then deploy again. `POSTGRES_PASSWORD` is read only when `pgdata` is
  created, so changing it without removing the volume locks the API out.

## What the first deploy taught

- **`NOAUTH` from Redis.** `dokploy-network` is shared by every project on the server, and Docker
  answers a service name from every network a container is on: a stack that calls its Redis
  `redis` there reaches someone else's part of the time. So Postgres and Redis are on this
  stack's own network, under names of their own.
- **A 502 on most requests.** Dokploy writes the domain's Traefik labels into the service's
  `deploy` map. With one YAML anchor shared by all four services the labels reached all four, and
  Traefik balanced the domain over Postgres, Redis and the worker too. The API's `deploy` map is
  its own.
- **A 404 from Traefik with everything healthy.** Dokploy labels the service itself, in the
  `traefik.swarm.*` spelling. A `traefik.docker.*` label of ours beside it and Traefik 3 skips the
  service: its log says `both Docker and Swarm labels are defined`. The stack carries no Traefik
  label. `docker logs dokploy-traefik` is where to look when a domain answers 404.
- **Coming from the first version of this file**, whose services were `postgres` and `redis`: after
  the redeploy, remove those two services if Dokploy has left them running. The volumes keep
  their names, so no data moves.

- **`Memory overcommit must be enabled!` from Redis.** A setting of the server, not of the stack: with
  it off, a Redis short of memory cannot fork to save, and refuses writes. Once, on the node:

  ```sh
  echo 'vm.overcommit_memory = 1' | sudo tee /etc/sysctl.d/99-quarkino-redis.conf
  sudo sysctl --system
  ```

  Then restart `quarkino-redis`; the line is gone from its log.

- **The demonstration passwords, missed in the log.** From a terminal on the `api` service,
  `node dist/cli.js account reset-password support@example.test` prints a new one, once. It works for
  any back-office account, the owner's too.

## Before real data

This stack trades two safeguards of the Compose bundle for a deploy that needs no terminal:

- **No backup before a migration.** `upgrade` runs with `--backup-confirmed`, so a new image's
  migrations apply without asking. The Compose bundle refuses until a backup is named.
- **One-time passwords in a kept log.** The Compose bundle prints them in a container that is
  removed when it exits.

For a client's instance, use [`../compose`](../compose), or take a backup before every redeploy that
brings a migration and set `ADMIN_PASSWORD` yourself for the first deploy.

Postgres, Redis and the media files live in volumes on one node. The services are pinned to the
manager node, one replica each; the API must stay at one replica, because every start runs the
install.
