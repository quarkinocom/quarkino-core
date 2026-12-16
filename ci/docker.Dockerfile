# The image the Docker-driving jobs run in (#1306): the Docker CLI with what
# their scripts run on, installed once here instead of from the internet at the
# start of every job, and again in every `after_script`.
#
#   nodejs          runs scripts/ci/*.ts and scripts/release/image.ts (it strips the types itself)
#   git             reads the release tags
#   openssh-client  the stage deploy's ssh and scp
#   curl            the stage deploy's health probe
#
# Changing this file means a new version in `ci/images.txt`.
FROM docker:28-cli

RUN apk add --no-cache nodejs git openssh-client curl
