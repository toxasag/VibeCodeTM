#!/usr/bin/env bash
set -euo pipefail

# Idempotent installer for Google's gemini-api CLI pinned to v0.5.1 by default.
# Installs into /opt/vibecodetm-engines/bin (first in vibecodetm-server PATH)
# and links into /usr/local/bin/gemini-api when running as root.

GEMINI_API_VERSION="${GEMINI_API_VERSION:-v0.5.1}"
ENGINES_DIR="${VTM_ENGINES_DIR:-/opt/vibecodetm-engines/bin}"
VTM_USER="${VTM_USER:-vibecodetm}"
FORCE=0

while [ $# -gt 0 ]; do
  case "$1" in
    --force) FORCE=1 ;;
    --version) shift; GEMINI_API_VERSION="${1:-v0.5.1}" ;;
  esac
  shift || true
done

TARGET_VER="${GEMINI_API_VERSION#v}"
BIN_PATH="$ENGINES_DIR/gemini-api"

mkdir -p "$ENGINES_DIR"

if [ "$FORCE" -ne 1 ] && [ -x "$BIN_PATH" ]; then
  INSTALLED_VER="$("$BIN_PATH" version 2>/dev/null | head -n 1 || true)"
  if echo "$INSTALLED_VER" | grep -qF "$TARGET_VER"; then
    if [ "$(id -u)" -eq 0 ] && [ -d /usr/local/bin ]; then
      ln -sfn "$BIN_PATH" /usr/local/bin/gemini-api
    fi
    echo "gemini-api $TARGET_VER already installed at $BIN_PATH"
    exit 0
  fi
fi

OS_NAME="$(uname -s)"
if [ "$OS_NAME" != "Linux" ]; then
  echo "Unsupported OS: $OS_NAME (expected Linux)" >&2
  exit 1
fi

RAW_ARCH="$(uname -m)"
case "$RAW_ARCH" in
  x86_64|amd64) ARCH="x86_64" ;;
  aarch64|arm64) ARCH="arm64" ;;
  *)
    echo "Unsupported architecture: $RAW_ARCH" >&2
    exit 1
    ;;
esac

ASSET_NAME="gemini-api_Linux_${ARCH}.tar.gz"
BASE_URL="https://github.com/google-gemini/gemini-api-cli/releases/download/${GEMINI_API_VERSION}"
ASSET_URL="${BASE_URL}/${ASSET_NAME}"

EXPECTED_SHA256=""
if [ "$GEMINI_API_VERSION" = "v0.5.1" ]; then
  case "$ARCH" in
    x86_64) EXPECTED_SHA256="2cde8794600d2e4abefe9f3cce51aa60c66af6fe68a1f7525cb33524f54c55d0" ;;
    arm64)  EXPECTED_SHA256="aa51d0a5c32c39bf62ac2189f63a515fd043d73da7704246dad00b7c36434475" ;;
  esac
fi

TMP_DIR="$(mktemp -d /tmp/vtm-gemini-api-XXXXXX)"
cleanup() {
  rm -rf "$TMP_DIR" 2>/dev/null || true
}
trap cleanup EXIT

echo "Downloading $ASSET_URL..."
curl -fsSL --retry 3 --connect-timeout 15 "$ASSET_URL" -o "$TMP_DIR/$ASSET_NAME"

if [ -z "$EXPECTED_SHA256" ]; then
  curl -fsSL --retry 3 --connect-timeout 15 "${BASE_URL}/checksums.txt" -o "$TMP_DIR/checksums.txt"
  EXPECTED_SHA256="$(awk -v name="$ASSET_NAME" '$2 == name { print $1 }' "$TMP_DIR/checksums.txt" | head -n 1)"
fi

if [ -z "$EXPECTED_SHA256" ]; then
  echo "Failed to resolve expected SHA256 for $ASSET_NAME ($GEMINI_API_VERSION)" >&2
  exit 1
fi

ACTUAL_SHA256="$(sha256sum "$TMP_DIR/$ASSET_NAME" | awk '{print $1}')"
if [ "$ACTUAL_SHA256" != "$EXPECTED_SHA256" ]; then
  echo "SHA256 mismatch for $ASSET_NAME: expected $EXPECTED_SHA256, got $ACTUAL_SHA256" >&2
  exit 1
fi

tar -xzf "$TMP_DIR/$ASSET_NAME" -C "$TMP_DIR"
FOUND_BIN="$(find "$TMP_DIR" -type f -name 'gemini-api' | head -n 1)"
if [ -z "$FOUND_BIN" ]; then
  echo "gemini-api binary not found inside $ASSET_NAME" >&2
  exit 1
fi

install -m 0755 "$FOUND_BIN" "${BIN_PATH}.tmp.$$"
mv -f "${BIN_PATH}.tmp.$$" "$BIN_PATH"

if id -u "$VTM_USER" >/dev/null 2>&1; then
  chown "$VTM_USER:$VTM_USER" "$BIN_PATH" 2>/dev/null || true
fi

if [ "$(id -u)" -eq 0 ] && [ -d /usr/local/bin ]; then
  ln -sfn "$BIN_PATH" /usr/local/bin/gemini-api
fi

echo "Installed $("$BIN_PATH" version 2>/dev/null | head -n 1) to $BIN_PATH"
