#!/usr/bin/env bash
set -euo pipefail

# Installs systemd path watcher so unprivileged VibeCode Companion (user: vibecodetm)
# can trigger safe root-level updates with atomic service restart & rollback.

APP_DIR="${VTM_APP_DIR:-/opt/vibecodetm-server}"
DATA_DIR="${VTM_DATA_DIR:-/home/vibecodetm/.local/share/vibecodetm}"

mkdir -p "$DATA_DIR"
chown vibecodetm:vibecodetm "$DATA_DIR"
chmod +x "$APP_DIR/scripts/vtm-update.sh"

cat > /etc/systemd/system/vibecodetm-updater.service <<EOF
[Unit]
Description=VibeCode Team-Big Safe Auto-Updater
After=network.target

[Service]
Type=oneshot
Nice=10
ExecStart=$APP_DIR/scripts/vtm-update.sh --from-trigger
EOF

cat > /etc/systemd/system/vibecodetm-updater.path <<EOF
[Unit]
Description=Watch for VibeCode Team-Big update trigger from UI/scheduler

[Path]
PathExists=$DATA_DIR/update.trigger

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now vibecodetm-updater.path
echo "vibecodetm-updater.path: $(systemctl is-active vibecodetm-updater.path)"
