#!/usr/bin/env bash
# Безопасный бэкап живой SQLite-базы vibecodetm: online .backup, проверка копии, ротация. Без REINDEX на живой базе.
set -uo pipefail
DB="/home/vibecodetm/.local/share/vibecodetm/vibecodetm.db"
DIR="/home/vibecodetm/db-backups"
KEEP=8
ts() { date "+%F %T"; }
mkdir -p "$DIR"
[ -f "$DB" ] || { echo "$(ts) FAIL: нет файла $DB"; exit 1; }
OUT="$DIR/vibecodetm-$(date +%Y%m%d-%H%M).db"
if ! sqlite3 -cmd ".timeout 20000" "$DB" ".backup \"$OUT\""; then
  echo "$(ts) FAIL: .backup не удался"; rm -f "$OUT"; exit 1
fi
RES=$(sqlite3 "$OUT" "PRAGMA integrity_check;" 2>&1 | head -3 | tr "\n" " ")
if [ "$RES" != "ok " ]; then
  mv "$OUT" "$OUT.CORRUPT"
  chown -R vibecodetm:vibecodetm "$DIR"
  ls -1t "$DIR"/vibecodetm-*.db.CORRUPT 2>/dev/null | tail -n +3 | xargs -r rm -f
  echo "$(ts) CORRUPT: база битая: $RES (копия: $OUT.CORRUPT)"; exit 2
fi
chown -R vibecodetm:vibecodetm "$DIR"
ls -1t "$DIR"/vibecodetm-*.db 2>/dev/null | tail -n +$((KEEP+1)) | xargs -r rm -f
echo "$(ts) OK: $OUT ($(du -h "$OUT" | cut -f1)), всего копий: $(ls -1 "$DIR"/vibecodetm-*.db | wc -l)"
