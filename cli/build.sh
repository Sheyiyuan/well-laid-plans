#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

VERSION="${VERSION:-0.1.1}"
COMMIT="${COMMIT:-$(git rev-parse --short HEAD 2>/dev/null || echo dev)}"
BUILD_DATE="${BUILD_DATE:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"
MODULE="well-laid-plans/cli"
LDFLAGS="-s -w -X ${MODULE}/internal/commands.Version=${VERSION} -X ${MODULE}/internal/commands.Commit=${COMMIT} -X ${MODULE}/internal/commands.BuildDate=${BUILD_DATE}"

DIST_DIR="${DIST_DIR:-dist}"
mkdir -p "$DIST_DIR"

PLATFORMS=(
  "linux/amd64"
  "linux/arm64"
  "darwin/amd64"
  "darwin/arm64"
  "windows/amd64"
  "windows/arm64"
)

for target in "${PLATFORMS[@]}"; do
  os="${target%/*}"
  arch="${target#*/}"
  ext=""
  if [[ "$os" == "windows" ]]; then
    ext=".exe"
  fi
  out="${DIST_DIR}/wlp-${os}-${arch}${ext}"
  echo "Building ${out} ..."
  CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" go build -trimpath -ldflags "$LDFLAGS" -o "$out" ./cmd/wlp
done

echo "Done. Artifacts in ${SCRIPT_DIR}/${DIST_DIR}"
