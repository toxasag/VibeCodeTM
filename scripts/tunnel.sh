#!/usr/bin/env bash
# tunnel.sh - Secure SSH tunnel to remote VPS pipeline backend
set -euo pipefail

REMOTE_HOST="pipeline-vps"
LOCAL_PORT="4820"
REMOTE_PORT="4820"

echo "[*] Starting SSH tunnel to $REMOTE_HOST ($LOCAL_PORT -> 127.0.0.1:$REMOTE_PORT)..."
echo "[*] Press Ctrl+C to disconnect."

exec ssh -N -L "${LOCAL_PORT}:127.0.0.1:${REMOTE_PORT}" "${REMOTE_HOST}"
