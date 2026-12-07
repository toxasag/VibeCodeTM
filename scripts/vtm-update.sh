#!/usr/bin/env bash
set -euo pipefail

# VibeCode Team-Big safe self-updater for client & production VPS.
# Guarantees: idle-session gate, SQLite+code backup, token preservation,
# syntax check, healthcheck verification, and automatic rollback on failure.

APP_DIR="${VTM_APP_DIR:-/opt/vibecodetm-server}"
ENGINES_BIN="${VTM_ENGINES_BIN:-/opt/vibecodetm-engines/bin}"
DATA_DIR="${VTM_DATA_DIR:-/home/vibecodetm/.local/share/vibecodetm}"
BACKUP_ROOT="${VTM_BACKUP_ROOT:-/opt/vibecodetm-backups}"
REPO="${VTM_GITHUB_REPO:-toxasag/VibeCodeTM}"
CONFIG_FILE="$DATA_DIR/updater-config.json"
STATUS_FILE="$DATA_DIR/updater-status.json"
TRIGGER_FILE="$DATA_DIR/update.trigger"
LOCK_FILE="/tmp/vtm-update.lock"

MODE="apply"
FORCE=0
OVERRIDE_CHANNEL=""
OVERRIDE_REF=""

while [ $# -gt 0 ]; do
  case "$1" in
    --check) MODE="check" ;;
    --force) FORCE=1 ;;
    --channel) shift; OVERRIDE_CHANNEL="${1:-}" ;;
    --ref) shift; OVERRIDE_REF="${1:-}" ;;
    --from-trigger) ;;
  esac
  shift || true
done

mkdir -p "$DATA_DIR" "$BACKUP_ROOT"

write_status() {
  local state="$1"
  local message="$2"
  local target_ver="${3:-}"
  node -e '
    const fs = require("fs");
    const out = {
      state: process.argv[1],
      message: process.argv[2],
      targetVersion: process.argv[3] || null,
      updatedAt: Date.now()
    };
    fs.writeFileSync(process.argv[4], JSON.stringify(out, null, 2));
  ' "$state" "$message" "$target_ver" "$STATUS_FILE" || true
  chown vibecodetm:vibecodetm "$STATUS_FILE" 2>/dev/null || true
}

cleanup() {
  rm -f "$TRIGGER_FILE" 2>/dev/null || true
  [ -n "${TMP_WORK:-}" ] && rm -rf "$TMP_WORK" 2>/dev/null || true
}
trap cleanup EXIT

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo '{"ok":false,"error":"Update already in progress"}'
  exit 0
fi

if [ -f "$TRIGGER_FILE" ] && [ -z "$OVERRIDE_REF" ]; then
  if grep -q '"force":true' "$TRIGGER_FILE" 2>/dev/null; then
    FORCE=1
  fi
fi

CURRENT_VERSION="0.0.0"
if [ -f "$APP_DIR/VERSION" ]; then
  CURRENT_VERSION="$(tr -d ' \r\n' < "$APP_DIR/VERSION")"
fi

CHANNEL="stable"
GITHUB_TOKEN="${VTM_GITHUB_TOKEN:-}"
if [ -f "$CONFIG_FILE" ]; then
  chmod 600 "$CONFIG_FILE" 2>/dev/null || true
  CFG_CH="$(node -e 'try{const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(c.channel) console.log(c.channel);}catch{}' "$CONFIG_FILE" 2>/dev/null || true)"
  [ -n "$CFG_CH" ] && CHANNEL="$CFG_CH"
  if [ -z "$GITHUB_TOKEN" ]; then
    GITHUB_TOKEN="$(node -e 'try{const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(c.githubToken) process.stdout.write(String(c.githubToken));}catch{}' "$CONFIG_FILE" 2>/dev/null || true)"
  fi
fi
[ -n "$OVERRIDE_CHANNEL" ] && CHANNEL="$OVERRIDE_CHANNEL"

resolve_remote() {
  VTM_RESOLVED_TOKEN="$GITHUB_TOKEN" VTM_LOCAL_VER="$CURRENT_VERSION" node -e '
    const https = require("https");
    const { execFileSync } = require("child_process");
    const fs = require("fs");
    const repo = process.argv[1];
    const channel = process.argv[2];
    const overrideRef = process.argv[3];
    const tarballOverride = process.argv[4];
    const token = (process.env.VTM_RESOLVED_TOKEN || "").trim();

    if (tarballOverride && fs.existsSync(tarballOverride)) {
      console.log(JSON.stringify({
        ref: overrideRef || "local-tarball",
        version: overrideRef ? overrideRef.replace(/^v/i, "") : (process.env.VTM_LOCAL_VER || "0.0.0"),
        tarball: tarballOverride,
        method: "override",
        source: "override"
      }));
      process.exit(0);
    }

    const baseHeaders = {
      "User-Agent": "VibeCode-Updater/1.0",
      "Accept": "application/vnd.github+json"
    };
    if (token) baseHeaders["Authorization"] = `Bearer ${token}`;

    const get = (url, extraHeaders = {}) => new Promise((res, rej) => {
      const headers = { ...baseHeaders, ...extraHeaders };
      // Do not forward GitHub Bearer token to unrelated CDN hosts on redirect
      if (!url.startsWith("https://api.github.com/") && !url.startsWith("https://github.com/")) {
        delete headers["Authorization"];
      }
      https.get(url, { headers, timeout: 12000 }, r => {
        if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
          return get(r.headers.location, extraHeaders).then(res, rej);
        }
        let d = ""; r.on("data", c => d += c);
        r.on("end", () => res({ status: r.statusCode, body: d }));
      }).on("error", rej);
    });

    const parseSemver = (v) => String(v || "").replace(/^v/i, "").split(".").map(x => parseInt(x, 10) || 0);
    const cmpSemver = (a, b) => {
      const pa = parseSemver(a), pb = parseSemver(b);
      for (let i = 0; i < 3; i++) {
        if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
      }
      return 0;
    };

    const sshFallbackTags = () => {
      try {
        const out = execFileSync("git", ["ls-remote", "--tags", "--refs", `git@github.com:${repo}.git`], {
          encoding: "utf8",
          timeout: 12000,
          stdio: ["ignore", "pipe", "pipe"]
        });
        const tags = out.split(/\r?\n/)
          .map(l => (l.match(/refs\/tags\/([^\s]+)$/) || [])[1])
          .filter(t => t && /^v?\d+\.\d+\.\d+/.test(t));
        tags.sort((a, b) => cmpSemver(b, a));
        return tags;
      } catch { return null; }
    };

    const sshCanReadMain = () => {
      try {
        const out = execFileSync("git", ["ls-remote", "--heads", `git@github.com:${repo}.git`, "main"], {
          encoding: "utf8",
          timeout: 12000,
          stdio: ["ignore", "pipe", "pipe"]
        });
        return Boolean(out && out.trim());
      } catch { return false; }
    };

    (async () => {
      if (overrideRef) {
        const ver = overrideRef.replace(/^v/i, "");
        const tarball = token
          ? `https://api.github.com/repos/${repo}/tarball/${encodeURIComponent(overrideRef)}`
          : `https://github.com/${repo}/archive/${overrideRef.startsWith("v") ? "refs/tags/" + overrideRef : "refs/heads/" + overrideRef}.tar.gz`;
        console.log(JSON.stringify({ ref: overrideRef, version: ver, tarball, method: token ? "https_token" : "https_public", source: "override" }));
        return;
      }

      if (channel === "stable") {
        const tagsResp = await get(`https://api.github.com/repos/${repo}/tags?per_page=15`);
        if (tagsResp.status === 200) {
          const tags = JSON.parse(tagsResp.body || "[]").filter(t => /^v?\d+\.\d+\.\d+/.test(t.name));
          if (tags.length > 0) {
            tags.sort((a, b) => cmpSemver(b.name, a.name));
            const top = tags[0];
            const tarball = token
              ? `https://api.github.com/repos/${repo}/tarball/${encodeURIComponent(top.name)}`
              : `https://github.com/${repo}/archive/refs/tags/${top.name}.tar.gz`;
            console.log(JSON.stringify({ ref: top.name, version: top.name.replace(/^v/i, ""), tarball, method: token ? "https_token" : "https_public", source: "tag" }));
            return;
          }
        } else if (tagsResp.status === 401 || tagsResp.status === 403 || tagsResp.status === 404) {
          const sshTags = sshFallbackTags();
          if (sshTags && sshTags.length > 0) {
            const top = sshTags[0];
            console.log(JSON.stringify({ ref: top, version: top.replace(/^v/i, ""), tarball: "", method: "ssh", source: "tag" }));
            return;
          }
          if (sshTags !== null && sshCanReadMain()) {
            console.log(JSON.stringify({ ref: "main", version: "main", tarball: "", method: "ssh", source: "main" }));
            return;
          }
          throw new Error(`Доступ к GitHub закрыт (HTTP ${tagsResp.status}). Задайте GitHub Token в Настройках или настройте SSH Deploy Key.`);
        } else {
          throw new Error(`Ошибка GitHub API при поиске релизов: HTTP ${tagsResp.status}`);
        }
      }

      const rawVer = await get(`https://api.github.com/repos/${repo}/contents/VERSION?ref=main`, { "Accept": "application/vnd.github.raw" });
      if (rawVer.status === 200) {
        const ver = rawVer.body.trim();
        const tarball = token
          ? `https://api.github.com/repos/${repo}/tarball/main`
          : `https://github.com/${repo}/archive/refs/heads/main.tar.gz`;
        console.log(JSON.stringify({ ref: "main", version: ver, tarball, method: token ? "https_token" : "https_public", source: "main" }));
        return;
      }
      if (rawVer.status === 401 || rawVer.status === 403 || rawVer.status === 404) {
        if (sshCanReadMain()) {
          console.log(JSON.stringify({ ref: "main", version: "main", tarball: "", method: "ssh", source: "main" }));
          return;
        }
        throw new Error(`Доступ к ветке main закрыт (HTTP ${rawVer.status}). Задайте GitHub Token или SSH Deploy Key.`);
      }
      throw new Error(`Ошибка GitHub API при проверке VERSION: HTTP ${rawVer.status}`);
    })().catch(e => { console.error(e.message); process.exit(1); });
  ' "$REPO" "$CHANNEL" "$OVERRIDE_REF" "${VTM_TARBALL_OVERRIDE:-}"
}

if ! REMOTE_JSON="$(resolve_remote 2>"/tmp/vtm-upd-resolve.err")"; then
  ERR_MSG="$(cat /tmp/vtm-upd-resolve.err 2>/dev/null | head -n 1 || echo "Не удалось проверить обновления на GitHub")"
  rm -f /tmp/vtm-upd-resolve.err 2>/dev/null || true
  write_status "error" "$ERR_MSG" ""
  echo "$ERR_MSG" >&2
  exit 1
fi
rm -f /tmp/vtm-upd-resolve.err 2>/dev/null || true

TARGET_REF="$(node -e 'console.log(JSON.parse(process.argv[1]).ref)' "$REMOTE_JSON")"
TARGET_VER="$(node -e 'console.log(JSON.parse(process.argv[1]).version)' "$REMOTE_JSON")"
TARBALL_URL="$(node -e 'console.log(JSON.parse(process.argv[1]).tarball)' "$REMOTE_JSON")"
DOWNLOAD_METHOD="$(node -e 'console.log(JSON.parse(process.argv[1]).method)' "$REMOTE_JSON")"

HAS_UPDATE="$(node -e '
  const a = String(process.argv[1]).replace(/^v/i,"").split(".").map(n=>parseInt(n,10)||0);
  const b = String(process.argv[2]).replace(/^v/i,"").split(".").map(n=>parseInt(n,10)||0);
  let gt = 0;
  for (let i=0;i<3;i++){ if((b[i]||0)>(a[i]||0)){gt=1;break;} if((b[i]||0)<(a[i]||0)){gt=0;break;} }
  console.log(gt);
' "$CURRENT_VERSION" "$TARGET_VER")"

if [ "$MODE" = "check" ]; then
  node -e '
    console.log(JSON.stringify({
      ok: true,
      currentVersion: process.argv[1],
      latestVersion: process.argv[2],
      latestRef: process.argv[3],
      updateAvailable: process.argv[4] === "1",
      channel: process.argv[5],
      method: process.argv[6]
    }, null, 2));
  ' "$CURRENT_VERSION" "$TARGET_VER" "$TARGET_REF" "$HAS_UPDATE" "$CHANNEL" "$DOWNLOAD_METHOD"
  exit 0
fi

if [ "$HAS_UPDATE" != "1" ] && [ "$FORCE" -ne 1 ]; then
  write_status "idle" "Установлена актуальная версия $CURRENT_VERSION" "$TARGET_VER"
  exit 0
fi

# Idle gate: do not interrupt running agent sessions or Автоочередь runs unless --force
if [ "$FORCE" -ne 1 ] && [ -f "$DATA_DIR/vibecodetm.db" ]; then
  RUNNING_CNT="$(node -e '
    try {
      const DB = require(process.argv[1] + "/node_modules/better-sqlite3");
      const db = new DB(process.argv[2], { readonly: true });
      const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = ?").all("table").map(r => r.name));
      const activeIds = new Set();
      if (tables.has("agents") && tables.has("sessions")) {
        try {
          for (const r of db.prepare("SELECT DISTINCT a.session_id AS sid FROM agents a JOIN sessions s ON s.id = a.session_id WHERE a.status = ? AND s.status = ?").all("working", "active")) {
            if (r && r.sid) activeIds.add(r.sid);
          }
        } catch {}
      }
      if (tables.has("autopilot_runs")) {
        try {
          for (const r of db.prepare("SELECT DISTINCT session_id AS sid FROM autopilot_runs WHERE status IN (?, ?)").all("running", "waiting")) {
            if (r && r.sid) activeIds.add(r.sid);
          }
        } catch {}
      }
      if (tables.has("queue_items")) {
        try {
          for (const r of db.prepare("SELECT session_id AS sid FROM queue_items NOT INDEXED WHERE status = ?").all("running")) {
            if (r && r.sid) activeIds.add(r.sid);
          }
        } catch {}
      }
      db.close();
      console.log(activeIds.size);
    } catch { console.log(0); }
  ' "$APP_DIR" "$DATA_DIR/vibecodetm.db" 2>/dev/null || echo 0)"
  if [ "${RUNNING_CNT:-0}" -gt 0 ]; then
    write_status "deferred" "Обновление отложено: сейчас выполняются активные сессии ($RUNNING_CNT шт.)." "$TARGET_VER"
    exit 0
  fi
fi

write_status "running" "Скачиваю обновление $TARGET_VER ($TARGET_REF)..." "$TARGET_VER"

TMP_WORK="$(mktemp -d /tmp/vtm-upd-XXXXXX)"
SRC_DIR=""
if [ "$DOWNLOAD_METHOD" = "override" ]; then
  cp "$TARBALL_URL" "$TMP_WORK/release.tar.gz"
  tar -xzf "$TMP_WORK/release.tar.gz" -C "$TMP_WORK"
  SRC_DIR="$(find "$TMP_WORK" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
elif [ "$DOWNLOAD_METHOD" = "ssh" ]; then
  if ! git clone --depth 1 --branch "$TARGET_REF" "git@github.com:${REPO}.git" "$TMP_WORK/repo" >/dev/null 2>&1; then
    write_status "error" "Не удалось клонировать $TARGET_REF по SSH (git@github.com:${REPO}.git)" "$TARGET_VER"
    exit 1
  fi
  SRC_DIR="$TMP_WORK/repo"
elif [ -n "$GITHUB_TOKEN" ]; then
  if ! curl -fsSL -H "Authorization: Bearer $GITHUB_TOKEN" -H "Accept: application/vnd.github+json" -H "User-Agent: VibeCode-Updater/1.0" "$TARBALL_URL" -o "$TMP_WORK/release.tar.gz"; then
    write_status "error" "Не удалось скачать релиз $TARGET_REF с GitHub API (проверьте права GitHub Token)" "$TARGET_VER"
    exit 1
  fi
  tar -xzf "$TMP_WORK/release.tar.gz" -C "$TMP_WORK"
  SRC_DIR="$(find "$TMP_WORK" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
else
  if ! curl -fsSL "$TARBALL_URL" -o "$TMP_WORK/release.tar.gz"; then
    write_status "error" "Не удалось скачать релиз $TARGET_REF ($TARBALL_URL)" "$TARGET_VER"
    exit 1
  fi
  tar -xzf "$TMP_WORK/release.tar.gz" -C "$TMP_WORK"
  SRC_DIR="$(find "$TMP_WORK" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
fi

if [ -z "$SRC_DIR" ] || [ ! -f "$SRC_DIR/companion.js" ] || [ ! -f "$SRC_DIR/static/index.html" ]; then
  write_status "error" "Архив обновления неполный: отсутствуют companion.js или static/index.html" "$TARGET_VER"
  exit 1
fi

# Verify syntax before touching production files
write_status "running" "Проверка целостности и синтаксиса $TARGET_VER..." "$TARGET_VER"
for f in companion.js skills_advisor_v2.js memory-db.js memory-mcp.js session-summarizer.js sync-project-memory.js vtm-verify.js; do
  [ -f "$SRC_DIR/$f" ] && node -c "$SRC_DIR/$f"
done
[ -f "$SRC_DIR/static/assets/app-bundle-v200.js" ] && node -c "$SRC_DIR/static/assets/app-bundle-v200.js"
[ -f "$SRC_DIR/scripts/vtm-update.sh" ] && bash -n "$SRC_DIR/scripts/vtm-update.sh"

# Backup current runtime & databases
TS="$(date +%Y%m%d_%H%M%S)"
BKP_DIR="$BACKUP_ROOT/$TS"
mkdir -p "$BKP_DIR/app"
write_status "running" "Создаю резервную копию базы и кода ($TS)..." "$TARGET_VER"

for item in VERSION companion.js skills_advisor_v2.js smart_polish.js memory-db.js memory-mcp.js session-summarizer.js sync-project-memory.js vtm-verify.js server-bundle.cjs package.json package-lock.json static drizzle scripts .agents; do
  if [ -e "$APP_DIR/$item" ]; then
    cp -a "$APP_DIR/$item" "$BKP_DIR/app/"
  fi
done
[ -f "$ENGINES_BIN/agy" ] && cp -a "$ENGINES_BIN/agy" "$BKP_DIR/agy.bak"

# Hot SQLite backup
node -e '
  const fs = require("fs");
  const DB = require(process.argv[1] + "/node_modules/better-sqlite3");
  (async () => {
    for (const name of ["vibecodetm.db", "memory.db"]) {
      const src = process.argv[2] + "/" + name;
      if (fs.existsSync(src)) {
        const db = new DB(src, { readonly: true });
        await db.backup(process.argv[3] + "/" + name);
        db.close();
      }
    }
  })().catch(e => { console.error(e); process.exit(1); });
' "$APP_DIR" "$DATA_DIR" "$BKP_DIR"

# Keep only last 5 backups
ls -1dt "$BACKUP_ROOT"/* 2>/dev/null | tail -n +6 | xargs -r rm -rf

rollback() {
  local reason="$1"
  write_status "running" "Сбой проверки: откатываю предыдущую версию..." "$TARGET_VER"
  cp -a "$BKP_DIR/app/." "$APP_DIR/" 2>/dev/null || true
  [ -f "$BKP_DIR/agy.bak" ] && cp -a "$BKP_DIR/agy.bak" "$ENGINES_BIN/agy" 2>/dev/null || true
  chown -R vibecodetm:vibecodetm "$APP_DIR" "$ENGINES_BIN/agy" 2>/dev/null || true
  systemctl restart vibecodetm-companion || true
  systemctl restart vibecodetm-server || true
  write_status "rolled_back" "$reason — выполнен автооткат на прежнюю версию $CURRENT_VERSION" "$CURRENT_VERSION"
}

write_status "running" "Устанавливаю файлы версии $TARGET_VER..." "$TARGET_VER"

OLD_LOCK_HASH=""
NEW_LOCK_HASH=""
OLD_CORE_HASH=""
NEW_CORE_HASH=""
[ -f "$APP_DIR/package-lock.json" ] && OLD_LOCK_HASH="$(sha256sum "$APP_DIR/package-lock.json" | awk '{print $1}')"
[ -f "$SRC_DIR/package-lock.json" ] && NEW_LOCK_HASH="$(sha256sum "$SRC_DIR/package-lock.json" | awk '{print $1}')"
[ -f "$APP_DIR/server-bundle.cjs" ] && OLD_CORE_HASH="$(sha256sum "$APP_DIR/server-bundle.cjs" | awk '{print $1}')"
[ -f "$SRC_DIR/server-bundle.cjs" ] && NEW_CORE_HASH="$(sha256sum "$SRC_DIR/server-bundle.cjs" | awk '{print $1}')"

# Preserve existing client local backend token from static/index.html
EXISTING_TOKEN=""
if [ -f "$APP_DIR/static/index.html" ]; then
  EXISTING_TOKEN="$(grep -oE "var token = '[a-zA-Z0-9_-]+'" "$APP_DIR/static/index.html" | head -n 1 | sed -E "s/.*'([a-zA-Z0-9_-]+)'.*/\1/" || true)"
fi

for f in VERSION companion.js skills_advisor_v2.js smart_polish.js memory-db.js memory-mcp.js session-summarizer.js sync-project-memory.js vtm-verify.js package.json package-lock.json server-bundle.cjs; do
  if [ -f "$SRC_DIR/$f" ]; then
    cp -f "$SRC_DIR/$f" "$APP_DIR/$f"
  fi
done
[ -f "$APP_DIR/vtm-verify.js" ] && chmod +x "$APP_DIR/vtm-verify.js"

if [ -d "$SRC_DIR/drizzle" ]; then
  rm -rf "$APP_DIR/drizzle"
  cp -a "$SRC_DIR/drizzle" "$APP_DIR/drizzle"
fi
if [ -d "$SRC_DIR/scripts" ]; then
  mkdir -p "$APP_DIR/scripts"
  cp -a "$SRC_DIR/scripts/." "$APP_DIR/scripts/"
  chmod +x "$APP_DIR/scripts/"*.sh 2>/dev/null || true
fi
if [ -d "$SRC_DIR/.agents/skills" ]; then
  GLOBAL_SKILLS="/home/vibecodetm/.gemini/config/skills"
  mkdir -p "$GLOBAL_SKILLS"
  cp -a "$SRC_DIR/.agents/skills/." "$GLOBAL_SKILLS/" 2>/dev/null || true
  for target in "/home/vibecodetm/.local/share/vibecodetm/skills" "/home/vibecodetm/.claude/skills" "/home/vibecodetm/.agents/skills" "/home/vibecodetm/.config/opencode/skills"; do
    [ -L "$target" ] && continue
    mkdir -p "$target"
    for s in "$GLOBAL_SKILLS"/*; do
      [ -d "$s" ] || continue
      sname=$(basename "$s")
      [ ! -e "$target/$sname" ] && ln -s "$s" "$target/$sname" 2>/dev/null || true
    done
    chown -hR vibecodetm:vibecodetm "$target" 2>/dev/null || true
  done
  chown -R vibecodetm:vibecodetm "$GLOBAL_SKILLS" 2>/dev/null || true
  rm -f "$DATA_DIR/skills_index.json"
fi
if [ -d "$SRC_DIR/static" ]; then
  mkdir -p "$APP_DIR/static/assets"
  cp -f "$SRC_DIR/static/index.html" "$APP_DIR/static/index.html"
  cp -a "$SRC_DIR/static/assets/." "$APP_DIR/static/assets/"
  # Copy top-level static icons/favicons without overwriting assets again
  find "$SRC_DIR/static" -maxdepth 1 -type f -exec cp -f {} "$APP_DIR/static/" \;
fi
if [ -n "$EXISTING_TOKEN" ] && [ -f "$APP_DIR/static/index.html" ]; then
  sed -i -E "s/var token = '[a-zA-Z0-9_-]+'/var token = '$EXISTING_TOKEN'/" "$APP_DIR/static/index.html"
fi

if [ -f "$SRC_DIR/agy" ] && [ -d "$ENGINES_BIN" ]; then
  cp -f "$SRC_DIR/agy" "$ENGINES_BIN/agy"
  chmod +x "$ENGINES_BIN/agy"
fi
if [ -f "$APP_DIR/scripts/install-gemini-api.sh" ] && [ -d "$ENGINES_BIN" ]; then
  VTM_ENGINES_DIR="$ENGINES_BIN" bash "$APP_DIR/scripts/install-gemini-api.sh" || true
  chown vibecodetm:vibecodetm "$ENGINES_BIN/gemini-api" "$ENGINES_BIN/gemini-api.bin" 2>/dev/null || true
fi
if [ -f "$APP_DIR/scripts/install-agent-toolkit.sh" ] && [ -d "$ENGINES_BIN" ]; then
  VTM_ENGINES_DIR="$ENGINES_BIN" bash "$APP_DIR/scripts/install-agent-toolkit.sh" || true
fi
if [ -f "$APP_DIR/vtm-verify.js" ] && [ -d "$ENGINES_BIN" ]; then
  ln -sfn "$APP_DIR/vtm-verify.js" "$ENGINES_BIN/vtm-verify"
  [ -d /usr/local/bin ] && ln -sfn "$ENGINES_BIN/vtm-verify" /usr/local/bin/vtm-verify
fi

# Update npm deps only when lockfile changed
if [ -n "$NEW_LOCK_HASH" ] && [ "$NEW_LOCK_HASH" != "$OLD_LOCK_HASH" ]; then
  write_status "running" "Обновляю npm-зависимости..." "$TARGET_VER"
  if ! (cd "$APP_DIR" && npm ci --omit=dev --no-audit --no-fund); then
    rollback "Ошибка npm ci при установке зависимостей"
    exit 1
  fi
fi

# Idempotent MCP config merge (preserve any user-configured servers)
node -e '
  const fs = require("fs");
  const devtoolsArgs = ["--headless", "--isolated", "--no-usage-statistics", "--executablePath=/opt/citrolabs/ego-lite/ego", "--chromeArg=--no-sandbox"];
  try {
    const p = "/home/vibecodetm/.gemini/config/mcp_config.json";
    if (fs.existsSync(p)) {
      const cfg = JSON.parse(fs.readFileSync(p, "utf8"));
      cfg.mcpServers = cfg.mcpServers || {};
      let changed = false;
      if (!cfg.mcpServers["vibecodetm-memory"]) {
        cfg.mcpServers["vibecodetm-memory"] = { command: "node", args: ["/opt/vibecodetm-server/memory-mcp.js"] };
        changed = true;
      }
      if (!cfg.mcpServers["chrome-devtools"]) {
        cfg.mcpServers["chrome-devtools"] = { command: "chrome-devtools-mcp", args: devtoolsArgs };
        changed = true;
      }
      if (changed) fs.writeFileSync(p, JSON.stringify(cfg, null, 2) + "\n");
    }
  } catch {}
  try {
    const p = "/home/vibecodetm/.claude.json";
    if (fs.existsSync(p)) {
      const cfg = JSON.parse(fs.readFileSync(p, "utf8"));
      cfg.mcpServers = cfg.mcpServers || {};
      let changed = false;
      if (!cfg.mcpServers["vibecodetm-memory"]) {
        cfg.mcpServers["vibecodetm-memory"] = { type: "stdio", command: "node", args: ["/opt/vibecodetm-server/memory-mcp.js"], env: {} };
        changed = true;
      }
      if (!cfg.mcpServers["chrome-devtools"]) {
        cfg.mcpServers["chrome-devtools"] = { type: "stdio", command: "chrome-devtools-mcp", args: devtoolsArgs, env: {} };
        changed = true;
      }
      if (changed) fs.writeFileSync(p, JSON.stringify(cfg, null, 2) + "\n");
    }
  } catch {}
  try {
    const p = "/home/vibecodetm/.codex/config.toml";
    if (fs.existsSync(p)) {
      let txt = fs.readFileSync(p, "utf8");
      let changed = false;
      if (!txt.includes("[mcp_servers.vibecodetm-memory]")) {
        txt += (txt.endsWith("\n") ? "" : "\n") + "\n[mcp_servers.vibecodetm-memory]\ncommand = \"node\"\nargs = [\"/opt/vibecodetm-server/memory-mcp.js\"]\n";
        changed = true;
      }
      if (!txt.includes("[mcp_servers.chrome-devtools]")) {
        txt += (txt.endsWith("\n") ? "" : "\n") + "\n[mcp_servers.chrome-devtools]\ncommand = \"chrome-devtools-mcp\"\nargs = " + JSON.stringify(devtoolsArgs) + "\n";
        changed = true;
      }
      if (changed) fs.writeFileSync(p, txt);
    }
  } catch {}
' || true

chown -R vibecodetm:vibecodetm "$APP_DIR" "$DATA_DIR" "$ENGINES_BIN/agy" 2>/dev/null || true

write_status "running" "Перезапускаю службы и проверяю healthcheck..." "$TARGET_VER"
systemctl restart vibecodetm-companion
NEED_CORE_RESTART=0
if [ "$NEW_CORE_HASH" != "$OLD_CORE_HASH" ] || [ "$NEW_LOCK_HASH" != "$OLD_LOCK_HASH" ]; then
  NEED_CORE_RESTART=1
  systemctl restart vibecodetm-server
fi

# Smoke healthcheck loop (up to 15s)
OK_COMPANION=0
OK_CORE=0
for _ in $(seq 1 15); do
  if curl -fsS http://127.0.0.1:4825/api/mcp/list >/dev/null 2>&1; then
    OK_COMPANION=1
  fi
  if curl -fsS http://127.0.0.1:4820/health >/dev/null 2>&1; then
    OK_CORE=1
  fi
  if [ "$OK_COMPANION" -eq 1 ] && [ "$OK_CORE" -eq 1 ]; then
    break
  fi
  sleep 1
done

if [ "$OK_COMPANION" -ne 1 ] || [ "$OK_CORE" -ne 1 ]; then
  rollback "Сервисы не прошли healthcheck (companion=$OK_COMPANION, core=$OK_CORE)"
  exit 1
fi

write_status "success" "Обновление до v$TARGET_VER выполнено и проверено (health OK)." "$TARGET_VER"
echo "{\"ok\":true,\"version\":\"$TARGET_VER\",\"coreRestarted\":$NEED_CORE_RESTART}"
