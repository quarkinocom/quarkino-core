---
kind: env
action: required
---

The core now runs on **Node.js 26** (26.13 or later), and its image is `node:26-trixie-slim`
(Debian 13, OpenSSL 3.5). An instance that runs the core's image has nothing to do: the runtime
comes with it, and no migration is involved.

A project built on the core must act before it upgrades:

- **A developer machine:** `nvm install 26 && nvm use` in the checkout. `engines` refuses an older
  Node.
- **The project's own CI file**, if it was copied from `ci/project.gitlab-ci.yml` before this
  release: its node jobs name `image: node:24`. Change each to `node:26`, or the gate runs on 24
  while the image runs 26.
- **A native dependency of the project's own** (one with a `node-gyp` build): run `npm ci` again on
  26 so it is rebuilt for the new ABI.
- **npm 12** skips install scripts a project has not approved. The core's `package.json` approves
  the five it needs under `allowScripts`; a project that adds a dependency with an install script
  approves it the same way (`npm approve-scripts <package>`).
