#!/usr/bin/env bash
set -euo pipefail

# VibeCode Team-Big — Clean Client VPS Installer & Updater Setup
# Safe to re-run: preserves existing tokens, DBs, MCP configs, and passwords.

APP_DIR="${VTM_APP_DIR:-/opt/vibecodetm-server}"
DATA_DIR="${VTM_DATA_DIR:-/home/vibecodetm/.local/share/vibecodetm}"
PROJECTS_DIR="${VTM_PROJECTS_DIR:-/home/vibecodetm/projects}"
ENGINES_DIR="${VTM_ENGINES_DIR:-/opt/vibecodetm-engines/bin}"
ENV_FILE="/etc/vibecodetm-server.env"
HTPASSWD_FILE="/etc/nginx/.vibecode_htpasswd"

if [ "$(id -u)" -ne 0 ]; then
  echo "Запустите от root: sudo bash install.sh"
  exit 1
fi

if ! id -u vibecodetm >/dev/null 2>&1; then
  useradd -m -s /bin/bash vibecodetm
fi

mkdir -p "$APP_DIR" "$DATA_DIR" "$PROJECTS_DIR" "$ENGINES_DIR" \
  /home/vibecodetm/.gemini/config /home/vibecodetm/.claude /home/vibecodetm/.codex

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ "$SCRIPT_DIR" != "$APP_DIR" ]; then
  echo "-> Копирую проект из $SCRIPT_DIR в $APP_DIR..."
  rsync -a --exclude='.git' --exclude='node_modules' --exclude='data/' "$SCRIPT_DIR/" "$APP_DIR/"
fi

# Generate local API token on first install, preserve on re-runs
if [ ! -f "$ENV_FILE" ]; then
  GEN_TOKEN="$(openssl rand -hex 32)"
  cat > "$ENV_FILE" <<EOF
NODE_ENV=production
VIBECODETM_SERVER_MODE=1
VIBECODETM_PORT=4820
VIBECODETM_BIND_HOST=127.0.0.1
VIBECODETM_DATA_DIR=$DATA_DIR
VIBECODETM_PROJECTS_DIR=$PROJECTS_DIR
VIBECODETM_ACCESS_TOKEN=$GEN_TOKEN
AGY_CLI_DISABLE_AUTO_UPDATE=true
EOF
  chmod 600 "$ENV_FILE"
  echo "-> Создан $ENV_FILE с новым токеном доступа."
fi

# Sync token from ENV_FILE into static/index.html and any Nginx configs with placeholder/empty token
CUR_TOKEN="$(grep -E '^VIBECODETM_ACCESS_TOKEN=' "$ENV_FILE" | head -n 1 | cut -d= -f2- | tr -d ' \r\n')"
if [ -n "$CUR_TOKEN" ]; then
  if [ -f "$APP_DIR/static/index.html" ]; then
    sed -i -E "s/var token = '[a-zA-Z0-9_-]+'/var token = '$CUR_TOKEN'/" "$APP_DIR/static/index.html"
  fi
  NGX_UPDATED=0
  for ngx_f in /etc/nginx/sites-available/* /etc/nginx/conf.d/*.conf /etc/nginx/fastpanel2-sites/*/*.conf; do
    [ -f "$ngx_f" ] || continue
    if grep -qE "REPLACE_ON_INSTALL_WITH_VIBECODETM_ACCESS_TOKEN|proxy_set_header x-vtm-token \"\";" "$ngx_f" 2>/dev/null; then
      sed -i -E "s|REPLACE_ON_INSTALL_WITH_VIBECODETM_ACCESS_TOKEN|$CUR_TOKEN|g; s|proxy_set_header x-vtm-token \"\";|proxy_set_header x-vtm-token \"$CUR_TOKEN\";|g" "$ngx_f"
      NGX_UPDATED=1
      echo "-> Обновлён токен x-vtm-token в $ngx_f"
    fi
  done
  if [ "$NGX_UPDATED" -eq 1 ] && command -v nginx >/dev/null 2>&1; then
    nginx -t && systemctl reload nginx || true
  fi
fi

# Install Node dependencies
if [ -f "$APP_DIR/package.json" ]; then
  echo "-> Устанавливаю Node.js зависимости..."
  (cd "$APP_DIR" && npm ci --omit=dev --no-audit --no-fund)
fi

# Install CLI engines into /opt/vibecodetm-engines
ENGINES_ROOT="$(dirname "$ENGINES_DIR")"
if command -v npm >/dev/null 2>&1; then
  echo "-> Проверяю и устанавливаю CLI-движки (claude-code, codex, grok) в $ENGINES_ROOT..."
  for pkg_bin in "@anthropic-ai/claude-code:claude" "@openai/codex:codex" "@xai-official/grok:grok" "@playwright/mcp:playwright-mcp"; do
    PKG="${pkg_bin%%:*}"
    BIN="${pkg_bin##*:}"
    if [ ! -e "$ENGINES_DIR/$BIN" ] && [ ! -d "$ENGINES_ROOT/lib/node_modules/$PKG" ]; then
      NPM_CONFIG_PREFIX="$ENGINES_ROOT" npm install -g "$PKG" --no-audit --no-fund --silent || echo "WARN: не удалось установить $PKG"
    fi
  done
fi

# Setup Claude wrapper preserving claude.orig_symlink
if [ -f "$APP_DIR/claude" ] && [ -e "$ENGINES_ROOT/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe" ]; then
  ln -sfn ../lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe "$ENGINES_DIR/claude.orig_symlink"
  rm -f "$ENGINES_DIR/claude"
  cp -f "$APP_DIR/claude" "$ENGINES_DIR/claude"
  chmod +x "$ENGINES_DIR/claude"
fi

# Install Antigravity CLI binary (agy.bin) + patch_agy.py + agy rotator wrapper
[ -f "$APP_DIR/patch_agy.py" ] && cp -f "$APP_DIR/patch_agy.py" "$ENGINES_DIR/patch_agy.py" && chmod +x "$ENGINES_DIR/patch_agy.py"
if [ ! -x "$ENGINES_DIR/agy.bin" ]; then
  echo "-> Скачиваю Antigravity CLI (agy.bin)..."
  AGY_URL="$(node -e '
    const https = require("https");
    https.get("https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json", r => {
      let d = ""; r.on("data", c => d += c);
      r.on("end", () => { try { console.log(JSON.parse(d).url || ""); } catch {} });
    }).on("error", () => {});
  ' 2>/dev/null || true)"
  if [ -n "$AGY_URL" ]; then
    TMP_AGY="$(mktemp -d /tmp/vtm-agy-XXXXXX)"
    TMP_AGY_TGZ="${TMP_AGY}.tar.gz"
    if curl -fsSL "$AGY_URL" -o "$TMP_AGY_TGZ" && tar -xzf "$TMP_AGY_TGZ" -C "$TMP_AGY"; then
      FOUND_AGY="$(find "$TMP_AGY" -type f \( -name 'agy' -o -name 'antigravity' \) | head -n 1)"
      [ -z "$FOUND_AGY" ] && FOUND_AGY="$(find "$TMP_AGY" -type f -executable | head -n 1)"
      if [ -n "$FOUND_AGY" ]; then
        cp -f "$FOUND_AGY" "$ENGINES_DIR/agy.bin"
        chmod +x "$ENGINES_DIR/agy.bin"
        if [ -f "$ENGINES_DIR/patch_agy.py" ] && command -v python3 >/dev/null 2>&1; then
          python3 "$ENGINES_DIR/patch_agy.py" "$ENGINES_DIR/agy.bin" || true
          touch "$ENGINES_DIR/.agy_patched"
        fi
      fi
    fi
    rm -rf "$TMP_AGY" "$TMP_AGY_TGZ"
  fi
fi
if [ -f "$APP_DIR/agy" ]; then
  cp -f "$APP_DIR/agy" "$ENGINES_DIR/agy"
  chmod +x "$ENGINES_DIR/agy"
fi
for cli_name in agy claude codex grok playwright-mcp; do
  [ -e "$ENGINES_DIR/$cli_name" ] && ln -sfn "$ENGINES_DIR/$cli_name" "/usr/local/bin/$cli_name"
done
[ -x /opt/citrolabs/ego-lite/ego ] && ln -sfn /opt/citrolabs/ego-lite/ego /usr/local/bin/ego
[ -x /opt/citrolabs/ego-lite/ego-browser ] && ln -sfn /opt/citrolabs/ego-lite/ego-browser /usr/local/bin/ego-browser
[ -e "$ENGINES_DIR/patch_agy.py" ] && ln -sfn "$ENGINES_DIR/patch_agy.py" /usr/local/bin/patch-agy

# Copy global AGENTS.md & unify skills symlink if missing
if [ -f "$APP_DIR/AGENTS.md" ]; then
  [ ! -f /home/vibecodetm/AGENTS.md ] && cp -f "$APP_DIR/AGENTS.md" /home/vibecodetm/AGENTS.md
  [ ! -f /home/vibecodetm/.codex/AGENTS.md ] && cp -f "$APP_DIR/AGENTS.md" /home/vibecodetm/.codex/AGENTS.md
  [ ! -f /home/vibecodetm/.claude/CLAUDE.md ] && cp -f "$APP_DIR/AGENTS.md" /home/vibecodetm/.claude/CLAUDE.md
fi
mkdir -p /home/vibecodetm/.gemini/config/skills
if [ -f "$APP_DIR/default-skills.tar.gz" ]; then
  echo "-> Распаковываю базовые скиллы в /home/vibecodetm/.gemini/config/skills..."
  tar -xzf "$APP_DIR/default-skills.tar.gz" -C /home/vibecodetm/.gemini/config/skills --skip-old-files 2>/dev/null || true
  rm -f "$DATA_DIR/skills_index.json"
fi
ln -sfn /home/vibecodetm/.gemini/config/skills /home/vibecodetm/.claude/skills
rm -rf /home/vibecodetm/.codex/skills
ln -sfn /home/vibecodetm/.gemini/config/skills /home/vibecodetm/.codex/skills

# Register vibecodetm-memory and playwright MCP in supported engines without wiping custom entries
mkdir -p /home/vibecodetm/.config/playwright-profile /home/vibecodetm/.config/CitroLabs/ego-lite
node -e '
  const fs = require("fs");
  const ensureJson = (file, patchFn) => {
    let cfg = {};
    try { if (fs.existsSync(file)) cfg = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
    patchFn(cfg);
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n");
  };
  const pwArgs = fs.existsSync("/opt/citrolabs/ego-lite/ego")
    ? ["--executable-path", "/opt/citrolabs/ego-lite/ego", "--headless", "--no-sandbox", "--user-data-dir", "/home/vibecodetm/.config/playwright-profile"]
    : ["--headless", "--no-sandbox", "--user-data-dir", "/home/vibecodetm/.config/playwright-profile"];
  const hasPw = fs.existsSync("/usr/local/bin/playwright-mcp");
  ensureJson("/home/vibecodetm/.gemini/config/mcp_config.json", cfg => {
    cfg.mcpServers = cfg.mcpServers || {};
    cfg.mcpServers["vibecodetm-memory"] = cfg.mcpServers["vibecodetm-memory"] || { command: "node", args: ["/opt/vibecodetm-server/memory-mcp.js"] };
    if (hasPw && !cfg.mcpServers.playwright) cfg.mcpServers.playwright = { command: "playwright-mcp", args: pwArgs };
  });
  ensureJson("/home/vibecodetm/.claude.json", cfg => {
    cfg.mcpServers = cfg.mcpServers || {};
    cfg.mcpServers["vibecodetm-memory"] = cfg.mcpServers["vibecodetm-memory"] || { type: "stdio", command: "node", args: ["/opt/vibecodetm-server/memory-mcp.js"], env: {} };
    if (hasPw && !cfg.mcpServers.playwright) cfg.mcpServers.playwright = { type: "stdio", command: "playwright-mcp", args: pwArgs, env: {} };
  });
  const codex = "/home/vibecodetm/.codex/config.toml";
  let toml = fs.existsSync(codex) ? fs.readFileSync(codex, "utf8") : "";
  if (!toml.includes("[mcp_servers.vibecodetm-memory]")) {
    toml += (toml && !toml.endsWith("\n") ? "\n" : "") + "\n[mcp_servers.vibecodetm-memory]\ncommand = \"node\"\nargs = [\"/opt/vibecodetm-server/memory-mcp.js\"]\n";
  }
  if (hasPw && !toml.includes("[mcp_servers.playwright]")) {
    toml += (toml && !toml.endsWith("\n") ? "\n" : "") + "\n[mcp_servers.playwright]\ncommand = \"playwright-mcp\"\nargs = " + JSON.stringify(pwArgs) + "\n";
  }
  fs.writeFileSync(codex, toml);
'

chown -R vibecodetm:vibecodetm "$APP_DIR" /home/vibecodetm /opt/vibecodetm-engines
chmod +x "$APP_DIR/scripts/"*.sh "$APP_DIR/memory-mcp.js" "$APP_DIR/session-summarizer.js" "$APP_DIR/sync-project-memory.js" 2>/dev/null || true

# Allow vibecodetm user to safely restart backend when needed
cat > /etc/sudoers.d/vibecodetm <<'EOF'
vibecodetm ALL=(ALL) NOPASSWD: /bin/systemctl restart vibecodetm-server, /bin/systemctl reload vibecodetm-server
EOF
chmod 440 /etc/sudoers.d/vibecodetm

# Install systemd units (backend, companion, claude-bridge, cloud-browser, safe auto-updater watcher)
cp -f "$APP_DIR/configs/vibecodetm-server.service" /etc/systemd/system/vibecodetm-server.service
cp -f "$APP_DIR/configs/vibecodetm-companion.service" /etc/systemd/system/vibecodetm-companion.service
[ -f "$APP_DIR/configs/claude-bridge.service" ] && cp -f "$APP_DIR/configs/claude-bridge.service" /etc/systemd/system/claude-bridge.service
[ -f "$APP_DIR/configs/vibecodetm-cloud-browser.service" ] && cp -f "$APP_DIR/configs/vibecodetm-cloud-browser.service" /etc/systemd/system/vibecodetm-cloud-browser.service
[ -f "$APP_DIR/configs/ego-headless.service" ] && cp -f "$APP_DIR/configs/ego-headless.service" /etc/systemd/system/ego-headless.service
bash "$APP_DIR/scripts/setup-updater-systemd.sh"

systemctl daemon-reload
systemctl enable --now vibecodetm-server vibecodetm-companion
[ -f /etc/systemd/system/claude-bridge.service ] && systemctl enable --now claude-bridge || true
if [ -x /opt/citrolabs/ego-lite/ego ] && [ -f /etc/systemd/system/vibecodetm-cloud-browser.service ]; then
  systemctl enable --now vibecodetm-cloud-browser || true
fi
if [ -x /opt/citrolabs/ego-lite/ego ] && [ -f /etc/systemd/system/ego-headless.service ]; then
  systemctl enable --now ego-headless || true
fi

if [ ! -f "$HTPASSWD_FILE" ] && command -v htpasswd >/dev/null 2>&1; then
  mkdir -p "$(dirname "$HTPASSWD_FILE")"
  RAND_PASS="$(openssl rand -hex 8)"
  htpasswd -bc "$HTPASSWD_FILE" admin "$RAND_PASS" >/dev/null 2>&1 || true
  chown vibecodetm:www-data "$HTPASSWD_FILE" 2>/dev/null || true
  chmod 664 "$HTPASSWD_FILE" 2>/dev/null || true
  echo "-> Создан вход Nginx Basic Auth: логин admin / пароль $RAND_PASS (сменить можно в Настройки -> Доступ и пароль)"
fi

echo "=== Установка VibeCode Team-Big завершена ==="
echo "vibecodetm-server:    $(systemctl is-active vibecodetm-server)"
echo "vibecodetm-companion: $(systemctl is-active vibecodetm-companion)"
echo "vibecodetm-updater:   $(systemctl is-active vibecodetm-updater.path)"
[ -f /etc/systemd/system/claude-bridge.service ] && echo "claude-bridge:        $(systemctl is-active claude-bridge)" || true
