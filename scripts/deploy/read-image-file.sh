#!/usr/bin/env bash
# Copy one file out of an OCI image (linux/arm64) without running it.
# Usage: read-image-file.sh <image-reference> <path-in-image> <local-target>
set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo "usage: $0 <image-reference> <path-in-image> <local-target>" >&2
  exit 2
fi

reference="$1"
source_path="$2"
target="$3"

docker pull --platform linux/arm64 "$reference" >&2
container="$(docker create "$reference" "$source_path")"
trap 'docker rm -f "$container" >/dev/null 2>&1 || true' EXIT
docker cp "${container}:${source_path}" "$target"
