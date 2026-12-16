---
kind: env
action: none
---

The API and the worker run as the image's `node` user (uid 1000) and no longer as root. The
container still starts as root: `docker/entrypoint.sh` hands a media volume an older release wrote to
`node`, then gives the privileges up. With the Compose bundle and the Dokploy stack there is nothing
to do. Two kinds of deployment are worth a look:

- **Media in a bind mount** (a directory of the host): its files become uid 1000's on the first start. For a new
  one, `chown 1000:1000` the directory before `install`, which does not start around the entrypoint.
- **A platform that forbids root** (`runAsNonRoot`, `cap_drop: ALL`): start the container with
  `user: node`. Nothing is changed then, so the media directory must already be uid 1000's.

Going back to the previous release needs nothing: root reads and writes what `node` owns.

`QUARKINO_RUN_AS` is the image's own (`node`): `quarkino install` and `quarkino recipe apply` started
as root change to it, since they write media. Do not set it.
