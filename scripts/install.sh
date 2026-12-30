#!/bin/sh
set -eu

WLP_REPO="${WLP_REPO:-Sheyiyuan/well-laid-plans}"
WLP_VERSION="${WLP_VERSION:-latest}"
WLP_INSTALL_DIR="${WLP_INSTALL_DIR:-}"
WLP_GITHUB_URL="${WLP_GITHUB_URL:-https://github.com}"

log() {
  printf '%s\n' "$*"
}

fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

detect_os() {
  raw_os="$(uname -s 2>/dev/null || echo unknown)"
  case "$raw_os" in
    Linux*) echo "linux" ;;
    Darwin*) echo "darwin" ;;
    MINGW* | MSYS* | CYGWIN*)
      fail "Detected Windows environment (${raw_os}). Use scripts/install.ps1 in PowerShell instead."
      ;;
    *)
      fail "Unsupported operating system: ${raw_os} (supported: linux, darwin)"
      ;;
  esac
}

detect_arch() {
  raw_arch="$(uname -m 2>/dev/null || echo unknown)"
  case "$raw_arch" in
    x86_64 | amd64) echo "amd64" ;;
    aarch64 | arm64) echo "arm64" ;;
    *)
      fail "Unsupported CPU architecture: ${raw_arch} (supported: amd64, arm64)"
      ;;
  esac
}

detect_install_dir() {
  if [ -n "$WLP_INSTALL_DIR" ]; then
    echo "$WLP_INSTALL_DIR"
    return
  fi

  if [ "$(id -u)" -eq 0 ] || { [ -d /usr/local/bin ] && [ -w /usr/local/bin ]; }; then
    echo "/usr/local/bin"
  else
    if [ -z "${HOME:-}" ]; then
      fail "HOME is not set; specify WLP_INSTALL_DIR explicitly."
    fi
    echo "${HOME}/.local/bin"
  fi
}

download_file() {
  url="$1"
  dest="$2"
  timeout_sec="${3:-}"
  set --
  if command -v curl >/dev/null 2>&1; then
    if [ -n "$timeout_sec" ]; then
      set -- --connect-timeout "$timeout_sec" --speed-limit 1 --speed-time "$timeout_sec"
    fi
    curl -fsSL "$url" -o "$dest" "$@"
  elif command -v wget >/dev/null 2>&1; then
    if [ -n "$timeout_sec" ]; then set -- -T "$timeout_sec" -t 1; fi
    wget -qO "$dest" "$@" "$url"
  else
    fail "Neither curl nor wget is installed."
  fi
}

resolve_latest_tag() {
  latest_url="${WLP_GITHUB_URL}/${WLP_REPO}/releases/latest"
  if command -v curl >/dev/null 2>&1; then
    effective_url="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "$latest_url")" ||
      fail "Failed to resolve latest release from ${latest_url}"
    tag="${effective_url##*/}"
  elif command -v wget >/dev/null 2>&1; then
    redirect_line="$(wget --max-redirect=5 -S --spider "$latest_url" 2>&1 | awk '/^[[:space:]]*[Ll]ocation:/ { loc=$2 } END { print loc }' | tr -d '\r')"
    [ -n "$redirect_line" ] || fail "Failed to resolve latest release from ${latest_url}"
    tag="${redirect_line##*/}"
  else
    fail "Neither curl nor wget is installed."
  fi

  case "$tag" in
    "" | "latest" | "releases")
      fail "No published release found for ${WLP_REPO}. Set WLP_VERSION explicitly or build from source."
      ;;
  esac
  printf '%s\n' "$tag"
}

compute_sha256() {
  file_path="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file_path" | awk '{print $1}' | tr 'A-F' 'a-f'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file_path" | awk '{print $1}' | tr 'A-F' 'a-f'
  else
    fail "Neither sha256sum nor shasum is installed; cannot verify archive checksum."
  fi
}

install_cwebp() (
  if [ -x "${install_dir}/cwebp" ] || command -v cwebp >/dev/null 2>&1; then
    return 0
  fi

  case "${os}/${arch}" in
    darwin/arm64)
      archive="libwebp-1.6.0-mac-arm64.tar.gz"
      expected_hash="bc6bf84cc70f3f8574fba797d1e4a7dea4feebe9fa4be919f202413ea2b3b8f2"
      ;;
    darwin/amd64)
      archive="libwebp-1.6.0-mac-x86-64.tar.gz"
      expected_hash="f112dd83b420ab2a4b27d46610d9827ddf4200216023281de378647ecca31c2a"
      ;;
    linux/amd64)
      archive="libwebp-1.6.0-linux-x86-64.tar.gz"
      expected_hash="1c5ffab71efecefa0e3c23516c3a3a1dccb45cc310ae1095c6f14ae268e38067"
      ;;
    linux/arm64)
      archive="libwebp-1.6.0-linux-aarch64.tar.gz"
      expected_hash="69f5eebe203e0f3942fe37986209a1725741be19c152950a4283b376c95ec798"
      ;;
    *) return 1 ;;
  esac
  log "Downloading optional cwebp from ${archive} ..."
  archive_path="${tmp_dir}/${archive}"
  download_file "https://storage.googleapis.com/downloads.webmproject.org/releases/webp/${archive}" "$archive_path" 60 || return 1
  actual_hash="$(compute_sha256 "$archive_path")" || return 1
  if [ "$actual_hash" != "$expected_hash" ]; then
    printf 'SHA-256 mismatch for %s. Skipping cwebp.\n' "$archive" >&2
    return 1
  fi

  member="$(tar -tzf "$archive_path" | awk '/^[^/]+\/bin\/cwebp$/ { print; exit }')"
  [ -n "$member" ] || return 1
  tmp_bin="$(mktemp "${install_dir}/.cwebp.XXXXXXXX")" || return 1
  trap 'rm -f "$tmp_bin"' EXIT
  tar -xOzf "$archive_path" "$member" > "$tmp_bin" || return 1
  [ -s "$tmp_bin" ] || return 1
  chmod 755 "$tmp_bin" || return 1
  mv -f "$tmp_bin" "${install_dir}/cwebp" || return 1
  log "Installed verified cwebp to ${install_dir}/cwebp"
)

main() {
  os="$(detect_os)"
  arch="$(detect_arch)"
  install_dir="$(detect_install_dir)"

  if [ "$WLP_VERSION" = "latest" ]; then
    tag="$(resolve_latest_tag)"
  else
    case "$WLP_VERSION" in
      v*) tag="$WLP_VERSION" ;;
      *) tag="v${WLP_VERSION}" ;;
    esac
  fi
  version="${tag#v}"

  archive="wlp_${version}_${os}_${arch}.tar.gz"
  base_url="${WLP_GITHUB_URL}/${WLP_REPO}/releases/download/${tag}"

  tmp_dir="$(mktemp -d)"
  cleanup() {
    rm -rf "$tmp_dir"
  }
  trap cleanup EXIT INT TERM

  log "Downloading wlp ${tag} (${os}/${arch}) ..."
  download_file "${base_url}/${archive}" "${tmp_dir}/${archive}" ||
    fail "Failed to download ${base_url}/${archive}"
  download_file "${base_url}/SHA256SUMS.txt" "${tmp_dir}/SHA256SUMS.txt" ||
    fail "Failed to download ${base_url}/SHA256SUMS.txt"

  expected_hash="$(awk -v target="$archive" '$2 == target || $2 == "*" target { print $1; exit }' "${tmp_dir}/SHA256SUMS.txt" | tr 'A-F' 'a-f')"
  if [ -z "$expected_hash" ]; then
    fail "Checksum entry for ${archive} not found in SHA256SUMS.txt"
  fi

  actual_hash="$(compute_sha256 "${tmp_dir}/${archive}")"
  if [ "$actual_hash" != "$expected_hash" ]; then
    fail "SHA-256 mismatch for ${archive}: expected ${expected_hash}, got ${actual_hash}"
  fi
  log "SHA-256 verified: ${actual_hash}"

  tar -xzf "${tmp_dir}/${archive}" -C "$tmp_dir"
  if [ ! -f "${tmp_dir}/wlp" ]; then
    fail "Extracted archive does not contain wlp binary."
  fi

  mkdir -p "$install_dir"
  tmp_bin="${install_dir}/.wlp.tmp.$$"
  cp "${tmp_dir}/wlp" "$tmp_bin"
  chmod 755 "$tmp_bin"
  mv -f "$tmp_bin" "${install_dir}/wlp"

  log "Installed wlp to ${install_dir}/wlp"
  "${install_dir}/wlp" version

  if [ "${WLP_SKIP_CWEBP:-0}" != "1" ]; then
    install_cwebp || printf '%s\n' "Warning: Could not install cwebp. wlp will use built-in image compression." >&2
  fi

  case ":${PATH:-}:" in
    *":${install_dir}:"*) ;;
    *)
      printf '\nNote: %s is not in your PATH. Add it to your shell profile:\n' "$install_dir"
      printf '  export PATH="%s:$PATH"\n' "$install_dir"
      ;;
  esac
}

main "$@"
