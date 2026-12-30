#!/bin/sh
# Makes sure the registry holds every CI image this commit's jobs name (#1306).
#
# For each line of ci/images.txt: an image the registry does not hold is built
# from its Dockerfile and pushed; one it holds is left alone, after checking
# that it was built from the Dockerfile this commit has. So the packages are
# fetched from the internet once per version, not once per job, and an
# upstream outage can stop a pipeline only while an image is being changed.
#
# With names (`sh scripts/ci/images.sh docker`), only those images: a project
# built as a fork runs this script from its own pipeline (M82 T82.7,
# `ci/project.gitlab-ci.yml`) and needs the Docker-driving image alone, not the
# signing image a core release needs, whose build reaches the internet. A name
# ci/images.txt does not record fails, rather than building nothing in silence.
#
# POSIX sh and the Docker CLI alone: this is the one job that cannot run in
# the image it makes.
set -eu

for wanted in "$@"; do
  if ! awk -v name="$wanted" '$1 == name && $1 !~ /^#/ { found = 1 } END { exit !found }' ci/images.txt; then
    echo "ci/images.txt records no image called $wanted." >&2
    exit 1
  fi
done

LABEL="org.quarkino.ci.dockerfile-sha256"
status=0

while read -r name version recorded; do
  case "$name" in "" | "#"*) continue ;; esac
  if [ "$#" -gt 0 ]; then
    case " $* " in *" $name "*) ;; *) continue ;; esac
  fi
  file="ci/$name.Dockerfile"
  ref="$CI_REGISTRY_IMAGE/ci-$name:$version"

  actual="$(sha256sum "$file" | cut -d" " -f1)"
  if [ "$actual" != "$recorded" ]; then
    echo "ci/images.txt records $recorded for $file, which is $actual." >&2
    echo "A changed Dockerfile is a new version: raise it there and in ci/project.gitlab-ci.yml." >&2
    status=1
    continue
  fi

  if docker manifest inspect "$ref" >/dev/null 2>&1; then
    docker pull -q "$ref" >/dev/null
    built="$(docker image inspect --format "{{ index .Config.Labels \"$LABEL\" }}" "$ref")"
    if [ "$built" != "$recorded" ]; then
      echo "$ref was built from another Dockerfile ($built)." >&2
      echo "A version is never rebuilt: raise it in ci/images.txt and in ci/project.gitlab-ci.yml." >&2
      status=1
      continue
    fi
    echo "$ref is in the registry."
    continue
  fi

  echo "$ref is not in the registry: building it."
  # `--provenance=false`: Docker 23+ wraps a build in an OCI index to carry a
  # provenance attestation, and this registry refuses the index ("blob unknown
  # to registry", pipeline 7968). The release image is built the same way
  # (scripts/release/image.ts).
  docker build --pull --provenance=false --label "$LABEL=$recorded" -f "$file" -t "$ref" ci
  docker push "$ref"
done <ci/images.txt

exit "$status"
