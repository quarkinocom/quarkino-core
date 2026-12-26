# Installing an instance

An instance is the compose bundle in [`deploy/compose/`](../deploy/compose/README.md): the API, the
worker, Postgres 17 and Redis 7, run from a release image, with the commands that install, upgrade
and back it up. This page takes a clean host to a running instance and its owner's first sign-in.
[`upgrade.md`](upgrade.md) moves an instance to a newer release, and
[`support-policy.md`](support-policy.md) says which releases receive fixes.

Every command below is run on the host, in the directory that holds the bundle.

## What the host needs

- **Linux with Docker Engine 28 or newer and the Compose plugin.** Nothing else is installed on
  the host, and nothing is built there: the image comes from the registry,
  `ghcr.io/quarkinocom/quarkino-core`, public, with no sign-in. Docker Hub carries the same images
  as a mirror, `docker.io/quarkino/quarkino-core`, with the same digests.
- **Memory:** the four containers use about 700 MiB between them when idle: the API about 400,
  the worker 240, Postgres 60 and Redis 6 (measured 2026-09-29, with the `corporate-site` and
  `shop` recipes installed). Leave room for the reverse proxy and for peaks.
- **A DNS name for the API**, pointing at the host, and a reverse proxy with TLS in front of the
  API (see _The reverse proxy_ below).
- **A mail relay** (SMTP) for sign-in codes, notifications and the upgrade notices to ops. It
  must meet three requirements, and a relay that fails any of them cannot send ([step 2](#2-the-settings)):
  1. `SMTP_USER` is set: the relay accepts a login.
  2. `SMTP_PASS` is set, and is not empty: the login has a password.
  3. The relay offers STARTTLS on its port, or speaks TLS from the start on port 465.

  A local test sink with no login or no TLS fails them. Each refusal names its setting in the
  worker's log (`SMTP_USER`, `SMTP_PASS`, or "the relay must offer STARTTLS"), and the install logs
  a warning when either variable is empty.

## 1. The bundle

Copy the `deploy/compose/` directory of the release you install to the host, for example into
`/opt/quarkino`. Take it from the release's tag (`v<version>`), so the bundle and the image are the same
release. The public line starts at `1.0.0`; until it is stable, the releases are candidates
(`v1.0.0-rc.N`, [the releases page](https://github.com/quarkinocom/quarkino-core/releases)).
You need `docker-compose.yml` and `.env.example`; `README.md` is a one-page summary of this page.
`docker-compose.stage.yml` is the stage's override, and a client's instance never uses it.

To check that the image is the one the release built, its signature and its SBOM: see
[`supply-chain.md`](supply-chain.md), _For anyone: checking a release's image_. Every release
published on GitHub is signed.

## 2. The settings

```bash
cp .env.example .env
```

Edit `.env`. The lines marked "set" in it are yours to fill in:

| Setting                                                            | What to put there                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `QUARKINO_IMAGE`                                                   | The release, by version (`ghcr.io/quarkinocom/quarkino-core:<version>`, the release you install) or by digest. Never `latest` or `edge`, which move to another release (D-005).                                                                       |
| `ADMIN_EMAIL`                                                      | The first owner's address.                                                                                                                                                                                                                            |
| `PUBLIC_APP_URL`, `PUBLIC_WEB_URL`, `CORS_ORIGIN`, `COOKIE_DOMAIN` | The API's public address, the front end's, the origins allowed to call the API, and the cookie domain.                                                                                                                                                |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`   | The mail relay. The install makes it the default email channel. It needs the three things listed under the prerequisites: `SMTP_USER` set, `SMTP_PASS` set, and STARTTLS (or port 465). A send that lacks one is refused with an error that names it. |

Leave the secret lines empty; the next step fills them in. Before real traffic, go through
[`production-checklist.md`](production-checklist.md): an explicit `CORS_ORIGIN` list,
`COOKIE_SAMESITE`, and the rest of what production needs.

## 3. The secrets

```bash
docker compose run --rm secrets
```

It writes `JWT_SECRET`, `COOKIE_SECRET`, `OTP_PEPPER`, `ENCRYPTION_KEY` and `POSTGRES_PASSWORD`
into `.env`, and leaves the file at mode 0600. It prints their names, never their values; it never
replaces a value that is set; and it runs with no network. Every instance generates its own: never
copy them from another instance.

**Back up `.env` now, off the host.** Without `ENCRYPTION_KEY`, the secrets the instance stores in
its database (channel passwords, API keys) cannot be read, and nothing can regenerate it.

The instance also mints keys of its own into the database, sealed with `ENCRYPTION_KEY`, the first
time each is needed: the preview and revalidation secrets, the address-hash key, and the key that
signs links to private files (`media_link_key`, #158). None is set by hand; none has a default.

## 4. The install

```bash
docker compose run --rm install
```

The install checks what it needs first (preflight), then creates the schema, the owner, the
reference data and the instance's own secrets, and exits. A check that fails exits 2, writes
nothing, and prints its fix.

The owner's password is generated and printed once, to your terminal. **Keep it**: the container is
removed with its log when the command exits, and nothing else holds it. The owner chooses their own
at the first sign-in.
It is printed on the first install only. A second `install` on the same database finds the
instance already installed and prints nothing: it neither makes a password nor changes the owner's.
So do not pipe the output through `tail` or `head`. If it is lost on an instance with nothing in it
yet, `docker compose down -v` removes its volumes, data included, and `install` can run again; on
one with data, an operator's password is reset by mail, which needs the relay above. Without a relay,
`docker compose run --rm api node dist/cli.js account reset-password <email>` prints a new one, once, for any
back-office account, the owner's included: it must be changed at the first sign-in, and every session ends.

To start from a recipe, name it, once per recipe:

```bash
docker compose run --rm install --recipe corporate-site --recipe shop
```

| Recipe                               | What it sets up                                                                                                                                                                | Needs                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------- |
| `corporate-site`                     | A company site: pages composed of blocks, a blog with categories and tags, a header and a footer with their menus, and a contact form. Every word is a placeholder to replace. | the `content` module                    |
| `shop`                               | A small shop on top of the site: brands, collections, six sample products (four physical, two digital), delivery and a tax rate, priced in the base currency the install chose | the `commerce` module, `corporate-site` |
| `showcase`                           | Sample content that exercises the engine, with two demonstration accounts. A demo recipe: a production install refuses it without `--allow-demo`                               | not for a client's instance             |
| `demo-users`                         | Four demonstration accounts at `example.test`, which receive no mail. A demo recipe, like `showcase`; `--profile dev` applies all four recipes                                 | not for a client's instance             |
| `divisions-ir`                       | Iran's 1,274 cities under the kernel's 31 provinces, named in Persian and English: the division pack `ir`                                                                      | —                                       |
| `divisions-ir-tehran-neighbourhoods` | The 138 neighbourhoods of the city of Tehran: the division pack `ir-tehran-neighbourhoods`                                                                                     | `divisions-ir`, applied first           |

`corporate-site`, `shop` and `showcase` name placeholder images, and their files are stored when the recipe
is applied, so the media storage has to work by then: `MEDIA_LOCAL_ROOT` a directory this container can
write (the `media` volume of this file), or `MEDIA_STORAGE_MODE=direct` with real `S3_*` values. They are
stored before the recipe's first step. If storage refuses, nothing of the recipe is applied and the command
names the image and the reason: fix the storage and run it again. The instance itself is installed either way.

A division pack can also be installed later, from the panel or the command line, without a recipe:
`quarkino division-pack list`, then `quarkino division-pack install ir` (it runs in that process, and
needs no worker). `quarkino division-pack uninstall ir --dry-run` says what removing it would delete
and retire; the names the pack gave the country's existing provinces are kept. A pack installed that way is not the recipe's: a recipe naming it skips it, and removing
the recipe leaves it installed.

A command that answers from the message catalogue (such as `division-pack`) speaks English unless
`--locale <l>` is given: operator tools default to English, and the next such command follows this.

`docker compose run --rm install --help` lists every option, and
[`data-lifecycle.md`](data-lifecycle.md) says what install, recipes and reference data are.

After the install, remove `ADMIN_EMAIL` (and `ADMIN_PASSWORD` or `DEVELOPER_EMAIL`, if you set
them) from `.env`. The install says so: it reads them once, and a second install touches no account.

## 5. Start

```bash
docker compose up -d
```

`upgrade` runs first, on every start. On a fresh install it has nothing to upgrade, and exits 0.
`api` and `worker` start only then. The API answers on `127.0.0.1:4000`:

```bash
curl -fsS http://127.0.0.1:4000/health/ready
```

The answer is `{"status":"ok","db":true,"redis":true}` once the API reaches both the database and
Redis. `docker compose ps --all` shows the containers: `api`, `worker`, `postgres` and `redis`
running, and `upgrade` exited with 0. Postgres and Redis are published nowhere.

## 6. The first sign-in

The owner signs in, from the admin panel or with `POST /admin/auth/login`, with `ADMIN_EMAIL` and
the password the install printed. The first sign-in answers with `passwordChangeRequired: true`:
the owner sets a new password (`PATCH /admin/auth/me`). That ends every other session of the account
and keeps the one that made the change, so the owner carries on signed in.

No relay yet, or no way to read its mail? A person's own sign-in code goes by mail, so the owner
can still reach a person's routes without it: step up (`POST /me/security/step-up`), create a
customer (`POST /admin/users/`), and act as them (`POST /admin/users/:id/impersonate`).

Then set where operations mail goes: the setting `ops_notification_emails` (in the panel's
notification settings, or `PATCH /admin/settings/ops_notification_emails`). Upgrade notices,
failed or not, go to that address through the mail relay of step 2. With no address, or no relay,
an upgrade tells nobody, and its log says which.

## The reverse proxy

The API is published on `127.0.0.1:4000` only, for a proxy on the same host. With Nginx, a server
block for the API's name passes every request to `http://127.0.0.1:4000` with the `Host`,
`X-Forwarded-For` and `X-Forwarded-Proto` headers; `TRUST_PROXY=loopback,uniquelocal` in `.env`
(the default) makes the API read the client's address from them, believed only from a peer on this
host or the private network, which is where the proxy reaches it from through Docker's bridge. `certbot --nginx -d <api-domain>` issues the
certificate and installs its renewal; the domain's A record must point at the host first.

`TRUST_PROXY` also takes a comma-separated list of addresses or CIDRs (`TRUST_PROXY=10.0.0.5,172.16.0.0/12`):
`X-Forwarded-For` is then believed only from a peer in the list, which is what an API called by the
admin panel's own server needs, so that the per-IP limits, the lockout and the sign-in log see the
operator's address and not the panel server's. `false` trusts none. A count of hops (`1`) is
refused at boot: Fastify cannot check the peer against a count, believes no hop at all, and every
client would share the proxy's address.

`true` trusts every hop, which means the left-most `X-Forwarded-For` address, and the caller writes
that. Unless the edge proxy overwrites the header, anybody then chooses the address the API sees:
their own rate-limit bucket, the address in the audit log, every guard keyed on it (#241). Use it
only behind an edge that overwrites `X-Forwarded-For`.

The admin password-reset link lands on the panel. It is built from `ADMIN_APP_URL` when that is set
(the panel's public address, for a panel served from another origin) and from `PUBLIC_APP_URL`
otherwise. The link that confirms an operator's new email address lands on the panel too, at
`{ADMIN_APP_URL}/account`; without `ADMIN_APP_URL` it lands on the storefront.

To publish the API without a proxy, set `QUARKINO_BIND_ADDRESS` and `QUARKINO_HTTP_PORT`, and set
`TRUST_PROXY=false`.

### Post-quantum key exchange

Traffic recorded today can be decrypted later, once a large enough quantum computer exists ("harvest
now, decrypt later"). The hybrid key exchange `X25519MLKEM768` (X25519 together with ML-KEM-768,
FIPS 203) closes that for TLS 1.3, and current Chrome, Firefox, Edge and Safari offer it.

TLS ends at the proxy, not in the API, so the proxy decides. Nginx offers the hybrid group when all
three hold:

1. **It is linked against OpenSSL 3.5 or later.** `nginx -V` names the version it was built with.
   Debian 12 and Ubuntu 24.04 ship OpenSSL 3.0, which has no ML-KEM; Debian 13 ships 3.5.
2. **`ssl_ecdh_curve` is either absent or lists `X25519MLKEM768` first.** Absent, OpenSSL's default
   list applies, and on 3.5 it starts with the hybrid group. A list that names only classical
   curves (`X25519:prime256v1:secp384r1`) replaces that default and silently removes it; `nginx -t`
   still passes. To be explicit:

   ```nginx
   ssl_protocols TLSv1.2 TLSv1.3;
   ssl_ecdh_curve X25519MLKEM768:X25519:prime256v1;
   ```

3. **TLS 1.3 is enabled.** The hybrid group does not exist in TLS 1.2.

To check, add `$ssl_curve` to the access log format and read a browser's request: it says
`X25519MLKEM768`. From a shell with OpenSSL 3.5:
`openssl s_client -connect <api-domain>:443 -groups X25519MLKEM768 </dev/null` connects only if the
proxy offers it.

Behind a CDN that terminates TLS, the visitor's leg is the CDN's; the CDN-to-origin leg is this
proxy's, under the same three conditions.

The rest needs nothing. The API's own outbound calls (payment gateways, object storage, push, the
mail relay) already offer the hybrid group: Node.js 26 carries OpenSSL 3.5. What the instance
stores is encrypted or hashed with AES-256-GCM (the secret box), HMAC-SHA-256, HS256 tokens and
argon2id, which a quantum computer does not break at these sizes.

## What to back up

| What         | How                                                                                                                                                                     |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.env`       | Copy it off the host once, and again whenever you change it. It holds the secrets.                                                                                      |
| The database | `docker compose run --rm backup` writes a `pg_dump` archive into the `backups` volume and prints its path. On a schedule: [`runbooks/backups.md`](runbooks/backups.md). |
| The media    | The `media` volume, when media are stored on the host (`MEDIA_STORAGE_MODE=in_process`; the default is `direct`, a bucket).                                             |

To copy a database archive off the host, stream it out of the volume:

```bash
docker compose run --rm -T backup cat /backups/quarkino-20261001T120000Z.dump > quarkino-20261001T120000Z.dump
```

and the media:

```bash
docker compose exec -T api tar -C /var/lib/quarkino/media -cf - . > media.tar
```

Restoring an archive is in [`upgrade.md`](upgrade.md#restore-the-backup).

## Logs and status

```bash
docker compose ps
docker compose logs -f api worker
docker compose logs upgrade
```

The last one says why the latest `upgrade` exited as it did. Each container's log rotates at
10 MB, five files kept.

## The stage instance

This repository's own stage box runs the same bundle with one override,
`deploy/compose/docker-compose.stage.yml`, whose install takes every first-party recipe and the
demonstration accounts (`--profile dev --allow-demo`).

> **The stage instance runs on Dokploy** ([`deploy/dokploy`](../deploy/dokploy/README.md)), redeployed
> from the default branch's image. The SSH route below is the other way to run one: `deploy_stage`
> does not run until `STAGE_HOST` is set, and it is not set today. Why there is a stage, and its
> shape, is in [`milestones/stage-environment-decision.md`](milestones/stage-environment-decision.md). **The client's stage host is not ours**: it belongs to the client's repository,
> which is permanently separate, and nothing here may name it or deploy to it
> (`test/unit/no-client-infrastructure.test.ts`).

**Every merge to `main` deploys.** `build_and_push_job` pushes `edge`, and `deploy_stage`:

1. resolves the digest that build pushed, never the name `edge` (D-005 §3);
2. copies `docker-compose.yml` and `docker-compose.stage.yml` into `STAGE_PATH` on the box;
3. pulls the image, takes a backup, and runs `upgrade --backup-file` with it;
4. runs `up -d`, and stays red unless `/health/ready` answers with the database and Redis.

To go back to a release, run the manual `deploy_stage_tag` job with `TAG` set to its version
(`1.2.3`). It deploys that tag's digest, and only when the GitLab release records the same digest.

CI holds an SSH key and the registry credentials, and nothing else. Every secret of the instance is
generated on the box and never leaves it. One backup per deploy stays in the `backups` volume;
prune old ones by hand.

On a Dokploy server, [`deploy/dokploy`](../deploy/dokploy/README.md) is the same instance as a
Stack (Docker Swarm), with no command to run on the box: the API installs and upgrades itself on
each start.

**The first bring-up is by hand**, on the box, in the directory `STAGE_PATH` names, after copying
`docker-compose.yml`, `docker-compose.stage.yml` and `.env.example` there:

```bash
cp .env.example .env
docker compose run --rm secrets
docker compose -f docker-compose.yml -f docker-compose.stage.yml run --rm install
docker compose -f docker-compose.yml -f docker-compose.stage.yml up -d
```

For the stage, `.env` sets `PUBLIC_APP_URL=https://<api-domain>`, `COOKIE_DOMAIN`, `CORS_ORIGIN`
and `PUBLIC_WEB_URL` for the front end, and the mail relay. After that, CI keeps the two compose
files current.

**Test phone numbers.** `SMS_TEST_NUMBERS` lists numbers with a fixed sign-in code
(`+15550100001=123456,+15550100002=654321`): no text is sent to them, the fixed code is the code,
and each code issued, each sign-in and each step-up code by one is in the audit log
(`auth.otp.test_number`). It is the form of Firebase Authentication's phone numbers for testing.
A process with `NODE_ENV=production`
and the variable set refuses to start, the API and the worker alike, and **both compose bundles run
`NODE_ENV=production`, the stage too**: as things stand the variable cannot be used on a stage built
from them. It serves a stage that runs another `NODE_ENV`, which is the maintainer's choice to make.
