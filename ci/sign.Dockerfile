# The image the release-signing job runs in (#1224): the Docker-driving image's
# base and Node, and cosign, which signs a release's image and attaches its SBOM.
#
#   nodejs  runs scripts/release/sign.ts (it strips the types itself)
#   cosign  v2.6.5, the release binary, checked against the sha256 in the
#           release's cosign_checksums.txt; Apache-2.0
#
# The same base as ci/docker.Dockerfile, so the runner holds its layers once.
# cosign 2.6.x signs in the tag-based format every OCI registry accepts; 3.x
# stores signatures as OCI 1.1 referrers by default (docs/supply-chain.md).
# Changing this file means a new version in `ci/images.txt`.
FROM docker:28-cli

ARG COSIGN_VERSION=v2.6.5
ARG COSIGN_SHA256=c3b4f5410e608af03a5eb0aaac84a4313d8da131248e08ff1759ac70c79d1644

RUN apk add --no-cache nodejs \
 && apk add --no-cache --virtual .fetch curl \
 && curl -fsSL -o /usr/local/bin/cosign \
      "https://github.com/sigstore/cosign/releases/download/${COSIGN_VERSION}/cosign-linux-amd64" \
 && echo "${COSIGN_SHA256}  /usr/local/bin/cosign" | sha256sum -c - \
 && chmod 755 /usr/local/bin/cosign \
 && apk del .fetch
