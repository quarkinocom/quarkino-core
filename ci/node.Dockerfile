# The image the test jobs run in (#1306): `node:24` with the two system
# packages the suite needs, installed once here instead of from the internet at
# the start of every job.
#
#   poppler-utils  pdftotext, the invoice renderer tests' extraction instrument
#   unzip          unpacks the renderer's pinned font archive
#
# Debian-based (not alpine) so the native deps (argon2, sharp) load from
# prebuilt binaries. Changing this file means a new version in `ci/images.txt`.
FROM node:24

RUN apt-get update -qq \
 && apt-get install -y -qq --no-install-recommends poppler-utils unzip \
 && rm -rf /var/lib/apt/lists/*
