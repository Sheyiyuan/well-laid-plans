#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 2 || $# -gt 3 ]]; then
  echo "Usage: $0 <version> <sha256sums-file> [output-pkgbuild]" >&2
  exit 2
fi

VERSION="${1#v}"
SUMS_FILE="$2"
OUT_FILE="${3:-packaging/aur/well-laid-plans-cli-bin/PKGBUILD}"

extract_hash() {
  local target="$1"
  local hash
  hash="$(awk -v f="$target" '$2 == f || $2 == "*" f { print $1; exit }' "$SUMS_FILE" | tr 'A-F' 'a-f')"
  if [[ -z "$hash" ]]; then
    echo "Error: checksum for ${target} not found in ${SUMS_FILE}" >&2
    exit 1
  fi
  printf '%s' "$hash"
}

SKILL_ARCHIVE="well-laid-plans-skill_${VERSION}.tar.gz"
AMD64_ARCHIVE="wlp_${VERSION}_linux_amd64.tar.gz"
ARM64_ARCHIVE="wlp_${VERSION}_linux_arm64.tar.gz"

SKILL_SHA="$(extract_hash "$SKILL_ARCHIVE")"
AMD64_SHA="$(extract_hash "$AMD64_ARCHIVE")"
ARM64_SHA="$(extract_hash "$ARM64_ARCHIVE")"

mkdir -p "$(dirname "$OUT_FILE")"

cat > "$OUT_FILE" <<EOF
# Maintainer: Sheyiyuan <sheyiyuantan90@qq.com>
pkgname=well-laid-plans-cli-bin
pkgver=${VERSION}
pkgrel=1
pkgdesc="Agent-native Go CLI (wlp) and companion Agent Skill for Well-Laid Plans"
arch=('x86_64' 'aarch64')
url="https://github.com/Sheyiyuan/well-laid-plans"
license=('MIT')
depends=('libwebp-utils')
provides=('well-laid-plans-cli' 'wlp')
conflicts=('well-laid-plans-cli' 'wlp')
options=('!strip' '!debug')
install="\${pkgname}.install"
source=(
  "well-laid-plans-skill_\${pkgver}.tar.gz::\${url}/releases/download/v\${pkgver}/well-laid-plans-skill_\${pkgver}.tar.gz"
)
source_x86_64=(
  "wlp_\${pkgver}_linux_amd64.tar.gz::\${url}/releases/download/v\${pkgver}/wlp_\${pkgver}_linux_amd64.tar.gz"
)
source_aarch64=(
  "wlp_\${pkgver}_linux_arm64.tar.gz::\${url}/releases/download/v\${pkgver}/wlp_\${pkgver}_linux_arm64.tar.gz"
)
sha256sums=(
  '${SKILL_SHA}'
)
sha256sums_x86_64=(
  '${AMD64_SHA}'
)
sha256sums_aarch64=(
  '${ARM64_SHA}'
)

package() {
  install -Dm755 "\${srcdir}/wlp" "\${pkgdir}/usr/bin/wlp"
  install -Dm644 "\${srcdir}/skills/well-laid-plans/SKILL.md" \\
    "\${pkgdir}/usr/share/well-laid-plans/skills/well-laid-plans/SKILL.md"
  install -Dm644 "\${srcdir}/LICENSE" \\
    "\${pkgdir}/usr/share/licenses/\${pkgname}/LICENSE"
}
EOF

echo "Generated ${OUT_FILE} for v${VERSION}"
