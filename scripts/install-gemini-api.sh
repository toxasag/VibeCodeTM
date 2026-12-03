#!/usr/bin/env bash
set -euo pipefail

# Idempotent installer for Google's gemini-api CLI (pinned v0.5.1) + key-pool rotator wrapper.
# Real Go binary is placed at /opt/vibecodetm-engines/bin/gemini-api.bin
# Rotator wrapper is placed at /opt/vibecodetm-engines/bin/gemini-api (+ /usr/local/bin/gemini-api).

GEMINI_API_VERSION="${GEMINI_API_VERSION:-v0.5.1}"
ENGINES_DIR="${VTM_ENGINES_DIR:-/opt/vibecodetm-engines/bin}"
VTM_USER="${VTM_USER:-vibecodetm}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
WRAPPER_SRC="${SCRIPT_DIR}/gemini-api-wrapper.py"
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
REAL_BIN_PATH="$ENGINES_DIR/gemini-api.bin"

mkdir -p "$ENGINES_DIR"

is_elf_binary() {
  local f="$1"
  [ -f "$f" ] || return 1
  local magic
  magic="$(od -An -tx1 -N4 "$f" 2>/dev/null | tr -d ' \n' || true)"
  [ "$magic" = "7f454c46" ]
}

# Migrate legacy single-binary install (ELF at gemini-api -> gemini-api.bin) without re-downloading.
if [ ! -x "$REAL_BIN_PATH" ] && is_elf_binary "$BIN_PATH"; then
  VER_CUR="$("$BIN_PATH" version 2>/dev/null | head -n 1 || true)"
  if echo "$VER_CUR" | grep -qF "$TARGET_VER"; then
    mv -f "$BIN_PATH" "$REAL_BIN_PATH"
    chmod 0755 "$REAL_BIN_PATH"
  fi
fi

NEED_DOWNLOAD=1
if [ "$FORCE" -ne 1 ] && [ -x "$REAL_BIN_PATH" ] && is_elf_binary "$REAL_BIN_PATH"; then
  INSTALLED_VER="$("$REAL_BIN_PATH" version 2>/dev/null | head -n 1 || true)"
  if echo "$INSTALLED_VER" | grep -qF "$TARGET_VER"; then
    NEED_DOWNLOAD=0
  fi
fi

if [ "$NEED_DOWNLOAD" -eq 1 ]; then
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

  install -m 0755 "$FOUND_BIN" "${REAL_BIN_PATH}.tmp.$$"
  mv -f "${REAL_BIN_PATH}.tmp.$$" "$REAL_BIN_PATH"
fi

# Install or refresh Python key-pool rotator wrapper at $BIN_PATH.
if [ -f "$WRAPPER_SRC" ]; then
  install -m 0755 "$WRAPPER_SRC" "${BIN_PATH}.tmp.$$"
  mv -f "${BIN_PATH}.tmp.$$" "$BIN_PATH"
elif [ ! -x "$BIN_PATH" ] && [ -x "$REAL_BIN_PATH" ]; then
  ln -sfn "$REAL_BIN_PATH" "$BIN_PATH"
fi

if id -u "$VTM_USER" >/dev/null 2>&1; then
  chown "$VTM_USER:$VTM_USER" "$REAL_BIN_PATH" "$BIN_PATH" 2>/dev/null || true
fi

if [ "$(id -u)" -eq 0 ] && [ -d /usr/local/bin ]; then
  ln -sfn "$BIN_PATH" /usr/local/bin/gemini-api
fi

echo "Ready: $("$BIN_PATH" version 2>/dev/null | head -n 1) (bin: $REAL_BIN_PATH)"
