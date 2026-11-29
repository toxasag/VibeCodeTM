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

# Sync token from ENV_FILE into static/index.html if present
CUR_TOKEN="$(grep -E '^VIBECODETM_ACCESS_TOKEN=' "$ENV_FILE" | head -n 1 | cut -d= -f2- | tr -d ' \r\n')"
if [ -n "$CUR_TOKEN" ] && [ -f "$APP_DIR/static/index.html" ]; then
  sed -i -E "s/var token = '[a-zA-Z0-9_-]+'/var token = '$CUR_TOKEN'/" "$APP_DIR/static/index.html"
fi

# Install Node dependencies
if [ -f "$APP_DIR/package.json" ]; then
  echo "-> Устанавливаю Node.js зависимости..."
  (cd "$APP_DIR" && npm ci --omit=dev --no-audit --no-fund)
fi

# Copy agy wrapper if available and not overriding customized binary
if [ -f "$APP_DIR/agy" ] && [ ! -f "$ENGINES_DIR/agy" ]; then
  cp -f "$APP_DIR/agy" "$ENGINES_DIR/agy"
  chmod +x "$ENGINES_DIR/agy"
fi

# Register vibecodetm-memory MCP in supported engines without wiping custom entries
node -e '
  const fs = require("fs");
  const ensureJson = (file, patchFn) => {
    let cfg = {};
    try { if (fs.existsSync(file)) cfg = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
    patchFn(cfg);
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n");
  };
  ensureJson("/home/vibecodetm/.gemini/config/mcp_config.json", cfg => {
    cfg.mcpServers = cfg.mcpServers || {};
    cfg.mcpServers["vibecodetm-memory"] = cfg.mcpServers["vibecodetm-memory"] || { command: "node", args: ["/opt/vibecodetm-server/memory-mcp.js"] };
  });
  ensureJson("/home/vibecodetm/.claude.json", cfg => {
    cfg.mcpServers = cfg.mcpServers || {};
    cfg.mcpServers["vibecodetm-memory"] = cfg.mcpServers["vibecodetm-memory"] || { type: "stdio", command: "node", args: ["/opt/vibecodetm-server/memory-mcp.js"], env: {} };
  });
  const codex = "/home/vibecodetm/.codex/config.toml";
  let toml = fs.existsSync(codex) ? fs.readFileSync(codex, "utf8") : "";
  if (!toml.includes("[mcp_servers.vibecodetm-memory]")) {
    toml += (toml && !toml.endsWith("\n") ? "\n" : "") + "\n[mcp_servers.vibecodetm-memory]\ncommand = \"node\"\nargs = [\"/opt/vibecodetm-server/memory-mcp.js\"]\n";
    fs.writeFileSync(codex, toml);
  }
'

chown -R vibecodetm:vibecodetm "$APP_DIR" /home/vibecodetm /opt/vibecodetm-engines
chmod +x "$APP_DIR/scripts/"*.sh "$APP_DIR/memory-mcp.js" "$APP_DIR/session-summarizer.js" "$APP_DIR/sync-project-memory.js" 2>/dev/null || true

# Install systemd units (backend, companion, safe auto-updater watcher)
cp -f "$APP_DIR/configs/vibecodetm-server.service" /etc/systemd/system/vibecodetm-server.service
cp -f "$APP_DIR/configs/vibecodetm-companion.service" /etc/systemd/system/vibecodetm-companion.service
bash "$APP_DIR/scripts/setup-updater-systemd.sh"

systemctl enable --now vibecodetm-server vibecodetm-companion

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
