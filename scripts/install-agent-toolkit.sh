#!/usr/bin/env bash
set -euo pipefail

# Idempotent installer for VibeCodeTM Agent Toolkit:
#   1) gitleaks (v8.30.1) — secret scanning binary
#   2) markitdown         — office/PDF -> Markdown converter (isolated uv venv)
#   3) crawl4ai (crwl)    — JS-rendered web scraper -> Markdown/JSON (isolated uv venv + Chromium)

GITLEAKS_VERSION="${GITLEAKS_VERSION:-8.30.1}"
ENGINES_DIR="${VTM_ENGINES_DIR:-/opt/vibecodetm-engines/bin}"
ENGINES_ROOT="$(dirname "$ENGINES_DIR")"
VENVS_DIR="${VTM_VENVS_DIR:-$ENGINES_ROOT/venvs}"
PW_BROWSERS_DIR="${VTM_PW_BROWSERS_DIR:-$ENGINES_ROOT/ms-playwright}"
VTM_USER="${VTM_USER:-vibecodetm}"
CRAWL4AI_HOME="${VTM_CRAWL4AI_HOME:-/home/$VTM_USER/.crawl4ai}"

ONLY=""
FORCE=0

while [ $# -gt 0 ]; do
  case "$1" in
    --only) shift; ONLY="${1:-}" ;;
    --force) FORCE=1 ;;
  esac
  shift || true
done

should_run() {
  [ -z "$ONLY" ] || [ "$ONLY" = "$1" ]
}

mkdir -p "$ENGINES_DIR" "$VENVS_DIR" "$PW_BROWSERS_DIR"

# ---------------------------------------------------------------------------
# 1. gitleaks
# ---------------------------------------------------------------------------
install_gitleaks() {
  local bin_path="$ENGINES_DIR/gitleaks"
  if [ "$FORCE" -ne 1 ] && [ -x "$bin_path" ]; then
    local cur_ver
    cur_ver="$("$bin_path" version 2>/dev/null | head -n 1 || true)"
    if echo "$cur_ver" | grep -qF "$GITLEAKS_VERSION"; then
      [ "$(id -u)" -eq 0 ] && [ -d /usr/local/bin ] && ln -sfn "$bin_path" /usr/local/bin/gitleaks
      echo "gitleaks $GITLEAKS_VERSION already installed at $bin_path"
      return 0
    fi
  fi

  local os_name raw_arch arch asset base_url expected_sha actual_sha tmp_dir
  os_name="$(uname -s)"
  if [ "$os_name" != "Linux" ]; then
    echo "Unsupported OS for gitleaks: $os_name" >&2
    return 1
  fi
  raw_arch="$(uname -m)"
  case "$raw_arch" in
    x86_64|amd64) arch="x64" ;;
    aarch64|arm64) arch="arm64" ;;
    *) echo "Unsupported arch for gitleaks: $raw_arch" >&2; return 1 ;;
  esac

  asset="gitleaks_${GITLEAKS_VERSION}_linux_${arch}.tar.gz"
  base_url="https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}"
  expected_sha=""
  if [ "$GITLEAKS_VERSION" = "8.30.1" ]; then
    case "$arch" in
      x64)   expected_sha="551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb" ;;
      arm64) expected_sha="e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080" ;;
    esac
  fi

  tmp_dir="$(mktemp -d /tmp/vtm-gitleaks-XXXXXX)"
  trap 'rm -rf "$tmp_dir" 2>/dev/null || true' RETURN

  echo "Downloading ${base_url}/${asset}..."
  curl -fsSL --retry 3 --connect-timeout 15 "${base_url}/${asset}" -o "$tmp_dir/$asset"
  if [ -z "$expected_sha" ]; then
    curl -fsSL --retry 3 --connect-timeout 15 "${base_url}/gitleaks_${GITLEAKS_VERSION}_checksums.txt" -o "$tmp_dir/checksums.txt"
    expected_sha="$(awk -v name="$asset" '$2 == name { print $1 }' "$tmp_dir/checksums.txt" | head -n 1)"
  fi
  [ -n "$expected_sha" ] || { echo "Missing SHA256 for $asset" >&2; return 1; }

  actual_sha="$(sha256sum "$tmp_dir/$asset" | awk '{print $1}')"
  if [ "$actual_sha" != "$expected_sha" ]; then
    echo "SHA256 mismatch for $asset: expected $expected_sha, got $actual_sha" >&2
    return 1
  fi

  tar -xzf "$tmp_dir/$asset" -C "$tmp_dir"
  local found
  found="$(find "$tmp_dir" -type f -name 'gitleaks' | head -n 1)"
  [ -n "$found" ] || { echo "gitleaks binary missing from archive" >&2; return 1; }

  install -m 0755 "$found" "${bin_path}.tmp.$$"
  mv -f "${bin_path}.tmp.$$" "$bin_path"
  [ "$(id -u)" -eq 0 ] && [ -d /usr/local/bin ] && ln -sfn "$bin_path" /usr/local/bin/gitleaks
  echo "Installed gitleaks $("$bin_path" version 2>/dev/null | head -n 1) to $bin_path"
}

# ---------------------------------------------------------------------------
# 2. markitdown
# ---------------------------------------------------------------------------
install_markitdown() {
  local venv="$VENVS_DIR/markitdown"
  local link_path="$ENGINES_DIR/markitdown"

  if [ "$FORCE" -ne 1 ] && [ -x "$venv/bin/markitdown" ]; then
    ln -sfn "$venv/bin/markitdown" "$link_path"
    [ "$(id -u)" -eq 0 ] && [ -d /usr/local/bin ] && ln -sfn "$link_path" /usr/local/bin/markitdown
    echo "markitdown already installed at $venv/bin/markitdown"
    return 0
  fi

  command -v uv >/dev/null 2>&1 || { echo "uv is required to install markitdown" >&2; return 1; }
  echo "Installing markitdown[pdf,docx,pptx,xlsx] into $venv..."
  uv venv "$venv" --python python3 --clear >/dev/null
  uv pip install --python "$venv/bin/python" --quiet "markitdown[pdf,docx,pptx,xlsx]"
  ln -sfn "$venv/bin/markitdown" "$link_path"
  [ "$(id -u)" -eq 0 ] && [ -d /usr/local/bin ] && ln -sfn "$link_path" /usr/local/bin/markitdown
  echo "Installed markitdown to $venv"
}

# ---------------------------------------------------------------------------
# 3. crawl4ai (crwl)
# ---------------------------------------------------------------------------
write_crwl_wrapper() {
  local venv="$1"
  local wrapper="$ENGINES_DIR/crwl"
  cat > "${wrapper}.tmp.$$" <<EOF
#!/usr/bin/env bash
export PLAYWRIGHT_BROWSERS_PATH="\${PLAYWRIGHT_BROWSERS_PATH:-$PW_BROWSERS_DIR}"
export CRAWL4_AI_BASE_DIRECTORY="\${CRAWL4_AI_BASE_DIRECTORY:-$CRAWL4AI_HOME}"
export CRAWL4AI_NO_CLOUD_NOTICE="\${CRAWL4AI_NO_CLOUD_NOTICE:-1}"
mkdir -p "\$CRAWL4_AI_BASE_DIRECTORY" 2>/dev/null || true
exec "$venv/bin/crwl" "\$@"
EOF
  chmod 0755 "${wrapper}.tmp.$$"
  mv -f "${wrapper}.tmp.$$" "$wrapper"
  [ "$(id -u)" -eq 0 ] && [ -d /usr/local/bin ] && ln -sfn "$wrapper" /usr/local/bin/crwl
}

install_crawl4ai() {
  local venv="$VENVS_DIR/crawl4ai"
  mkdir -p "$CRAWL4AI_HOME"

  local has_chromium=0
  if ls -d "$PW_BROWSERS_DIR"/chromium* >/dev/null 2>&1; then
    has_chromium=1
  fi

  if [ "$FORCE" -ne 1 ] && [ -x "$venv/bin/crwl" ] && [ "$has_chromium" -eq 1 ]; then
    write_crwl_wrapper "$venv"
    echo "crawl4ai already installed at $venv (browsers: $PW_BROWSERS_DIR)"
    return 0
  fi

  command -v uv >/dev/null 2>&1 || { echo "uv is required to install crawl4ai" >&2; return 1; }
  echo "Installing crawl4ai into $venv..."
  uv venv "$venv" --python python3 --clear >/dev/null
  uv pip install --python "$venv/bin/python" --quiet crawl4ai

  echo "Installing Playwright Chromium into $PW_BROWSERS_DIR..."
  PLAYWRIGHT_BROWSERS_PATH="$PW_BROWSERS_DIR" "$venv/bin/playwright" install chromium
  if [ "$(id -u)" -eq 0 ] && command -v apt-get >/dev/null 2>&1; then
    PLAYWRIGHT_BROWSERS_PATH="$PW_BROWSERS_DIR" "$venv/bin/playwright" install-deps chromium >/dev/null 2>&1 || true
  fi

  write_crwl_wrapper "$venv"
  echo "Installed crawl4ai (crwl) to $venv"
}

if should_run "gitleaks"; then install_gitleaks; fi
if should_run "markitdown"; then install_markitdown; fi
if should_run "crawl4ai"; then install_crawl4ai; fi

if id -u "$VTM_USER" >/dev/null 2>&1; then
  chown -R "$VTM_USER:$VTM_USER" "$VENVS_DIR" "$PW_BROWSERS_DIR" 2>/dev/null || true
  [ -d "$CRAWL4AI_HOME" ] && chown -R "$VTM_USER:$VTM_USER" "$CRAWL4AI_HOME" 2>/dev/null || true
  for p in "$ENGINES_DIR/gitleaks" "$ENGINES_DIR/markitdown" "$ENGINES_DIR/crwl"; do
    [ -e "$p" ] || [ -L "$p" ] && chown -h "$VTM_USER:$VTM_USER" "$p" 2>/dev/null || true
  done
fi

echo "Agent toolkit installation complete."
