#!/bin/bash
# Usage: scripts/publish-images.sh --namespace <ns> [--push] [--latest] [--force]
#
# Tags the local image carapa-board:latest (built by ./build.sh) as
# <ns>/carapa-board:<version> and, only with --push, pushes it. <version> comes
# from package.json. It builds nothing, never logs in and never writes inside
# the repository. Without --push it is a dry run.
set -euo pipefail
export LC_ALL=C

SOURCE_IMAGE="carapa-board:latest"
REPO_NAME="carapa-board"
VERSION_LABEL="org.opencontainers.image.version"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

usage() {
    cat >&2 <<USAGE
Usage: scripts/publish-images.sh --namespace <ns> [--push] [--latest] [--force]
  --namespace <ns>  Registry namespace, e.g. acme (required, [a-z0-9][a-z0-9_-]*)
  --push            Tag and push; without it the script is a dry run
  --latest          Also tag and push <ns>/$REPO_NAME:latest
  --force           Push even if <ns>/$REPO_NAME:<version> already exists
USAGE
    exit 2
}

fail() {
    echo "publish-images: $*" >&2
    exit 1
}

NAMESPACE=""
PUSH=0
LATEST=0
FORCE=0
while [[ $# -gt 0 ]]; do
    case "$1" in
        --namespace)
            [[ $# -ge 2 ]] || usage
            NAMESPACE="$2"
            shift 2
            ;;
        --push) PUSH=1; shift ;;
        --latest) LATEST=1; shift ;;
        --force) FORCE=1; shift ;;
        *) usage ;;
    esac
done

[[ "$NAMESPACE" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || usage

VERSION="$(sed -n 's/^  "version": *"\([^"]*\)".*/\1/p' "$ROOT_DIR/package.json" | head -n 1)"
[[ -n "$VERSION" ]] || fail "cannot read version from package.json"

TARGET="$NAMESPACE/$REPO_NAME:$VERSION"
TARGET_LATEST="$NAMESPACE/$REPO_NAME:latest"

if ! docker image inspect "$SOURCE_IMAGE" >/dev/null 2>&1; then
    fail "local image $SOURCE_IMAGE not found. Run ./build.sh first."
fi

IMAGE_VERSION="$(docker image inspect --format "{{ index .Config.Labels \"$VERSION_LABEL\" }}" "$SOURCE_IMAGE")"
if [[ "$IMAGE_VERSION" != "$VERSION" ]]; then
    fail "image label $VERSION_LABEL is '$IMAGE_VERSION' but package.json version is '$VERSION'. Run ./build.sh again from the release tag."
fi

ARCH="$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$SOURCE_IMAGE")"

echo "Local image:  $SOURCE_IMAGE"
echo "Target:       $TARGET"
if [[ "$LATEST" -eq 1 ]]; then echo "Target:       $TARGET_LATEST"; fi
echo "Architecture: $ARCH"

if [[ "$PUSH" -ne 1 ]]; then
    echo "Dry run: nothing tagged or pushed. Add --push to publish."
    exit 0
fi

# Guard against re-pushing a release by accident. A failing probe (missing tag,
# no network, not logged in) counts as "tag does not exist".
if [[ "$FORCE" -ne 1 ]] && docker manifest inspect "$TARGET" >/dev/null 2>&1; then
    fail "$TARGET already exists in the registry. Use --force to push anyway."
fi

push_ref() {
    local ref="$1" output digest
    docker tag "$SOURCE_IMAGE" "$ref"
    output="$(docker push "$ref" 2>&1)" || {
        echo "$output" >&2
        fail "push of $ref failed"
    }
    digest="$(printf '%s\n' "$output" | sed -n 's/.*digest: \(sha256:[0-9a-f]*\).*/\1/p' | tail -n 1)"
    echo "Pushed $ref${digest:+ @ $digest}"
}

push_ref "$TARGET"
if [[ "$LATEST" -eq 1 ]]; then
    push_ref "$TARGET_LATEST"
fi
