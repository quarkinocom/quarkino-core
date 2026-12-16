#!/bin/sh
# Every process of the image runs as `node`, never as root (B5 of #1467).
#
# The container starts as root for one reason: a media volume an older release
# wrote is root's, and this is where it changes hands. Then the privileges are
# dropped for good and the command takes this script's place, so it is PID 1 and
# signals reach it. Started as another user (`user: node`, a cluster that
# forbids root), it changes nothing and runs the command.
set -eu

if [ "$(id -u)" = "0" ]; then
  export HOME=/home/node
  media="${MEDIA_LOCAL_ROOT:-/app/var/media}"
  mkdir -p "$media" 2>/dev/null || true
  if [ -d "$media" ]; then
    find "$media" ! -user node -exec chown -h node:node {} + ||
      echo "entrypoint: some files under $media are not node's and could not be made so" >&2
  fi
  exec setpriv --reuid=node --regid=node --init-groups -- "$@"
fi

exec "$@"
