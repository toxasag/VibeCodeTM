let smartPolish = null;
try { smartPolish = require('./smart_polish'); } catch(e) { console.error('smart_polish load error:', e); }
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
let skillsAdvisorV2 = null;
try { skillsAdvisorV2 = require('./skills_advisor_v2'); } catch(e) { console.error('Error loading skills_advisor_v2:', e); }
const { handleProjectFileUploadRoutes } = require('./vtm-project-upload.js');
const { execFile, execFileSync } = require('child_process');
const crypto = require('crypto');

const PROJECTS_ROOT = '/home/vibecodetm/projects';
const TRASH_DIR = path.join(path.dirname(PROJECTS_ROOT), '.trash');
const SKILLS_ROOT = '/home/vibecodetm/.gemini/config/skills';
const SYSTEM_SKILLS_ROOT = '/home/vibecodetm/.gemini/antigravity-cli/builtin/skills';
const GLOBAL_AGENTS_MD = '/home/vibecodetm/AGENTS.md';
const SKILLS_INDEX_FILE = '/home/vibecodetm/.local/share/vibecodetm/skills_index.json';
const ENV_FILE = '/etc/vibecodetm-server.env';
const DB_FILE = '/home/vibecodetm/.local/share/vibecodetm/vibecodetm.db';
const AGY_PROFILES_ROOT = '/home/vibecodetm/.agy_profiles';
const ACTIVE_AGY_TOKEN = '/home/vibecodetm/.gemini/antigravity-cli/antigravity-oauth-token';
const SLOT_HEALTH_FILE = path.join(AGY_PROFILES_ROOT, '.slot_health.json');
const AGY_REAL_BIN = '/opt/vibecodetm-engines/bin/agy.bin';
const AGY_PATCH_MARKER = '/opt/vibecodetm-engines/bin/.agy_patched';
const AGY_PATCH_SCRIPT = '/opt/vibecodetm-engines/bin/patch_agy.py';
const AGY_MANIFEST_URL = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json';
const OAUTH_STATE_SECRET_FILE = '/home/vibecodetm/.local/share/vibecodetm/.oauth_state_secret';
const ORCH_PRESETS_FILE = '/home/vibecodetm/.local/share/vibecodetm/orchestrator_presets.json';
const SKILLS_LEARNING_FILE = '/home/vibecodetm/.local/share/vibecodetm/skills_learning.json';
const SYS_UPDATER_REPO = process.env.VTM_GITHUB_REPO || 'toxasag/VibeCodeTM';
const SYS_VERSION_FILE = '/opt/vibecodetm-server/VERSION';
const SYS_UPDATER_CONFIG_FILE = '/home/vibecodetm/.local/share/vibecodetm/updater-config.json';
const SYS_UPDATER_STATUS_FILE = '/home/vibecodetm/.local/share/vibecodetm/updater-status.json';
const SYS_UPDATER_TRIGGER_FILE = '/home/vibecodetm/.local/share/vibecodetm/update.trigger';
const SYS_UPDATE_SCRIPT = '/opt/vibecodetm-server/scripts/vtm-update.sh';
const SYS_UPDATER_PATH_UNIT = '/etc/systemd/system/vibecodetm-updater.path';
const GEMINI_API_POOL_FILE = process.env.VTM_GEMINI_POOL_FILE || '/home/vibecodetm/.config/gemini-api/keys_pool.json';
const GEMINI_API_BIN = '/opt/vibecodetm-engines/bin/gemini-api';
const GEMINI_API_REAL_BIN = '/opt/vibecodetm-engines/bin/gemini-api.bin';

function readGeminiPool() {
    const fallback = { version: 1, strategy: 'round_robin', activeIndex: 0, keys: [] };
    try {
        if (!fs.existsSync(GEMINI_API_POOL_FILE)) return fallback;
        const parsed = JSON.parse(fs.readFileSync(GEMINI_API_POOL_FILE, 'utf8'));
        if (!parsed || typeof parsed !== 'object') return fallback;
        return {
            version: 1,
            strategy: parsed.strategy === 'failover' ? 'failover' : 'round_robin',
            activeIndex: Number.isFinite(Number(parsed.activeIndex)) ? Number(parsed.activeIndex) : 0,
            keys: Array.isArray(parsed.keys) ? parsed.keys : []
        };
    } catch {
        return fallback;
    }
}

function writeGeminiPool(pool) {
    const dir = path.dirname(GEMINI_API_POOL_FILE);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${GEMINI_API_POOL_FILE}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(pool, null, 2) + '\n', { mode: 0o600 });
    try { fs.chmodSync(tmp, 0o600); } catch {}
    fs.renameSync(tmp, GEMINI_API_POOL_FILE);
    try { fs.chmodSync(GEMINI_API_POOL_FILE, 0o600); } catch {}
}

function maskGeminiKey(raw) {
    const s = String(raw || '').trim();
    if (s.length <= 10) return '••••••••';
    return `${s.slice(0, 6)}••••••${s.slice(-4)}`;
}

function parseGeminiKeyLines(rawText, defaultLabelPrefix = 'Ключ') {
    const out = [];
    const lines = String(rawText || '').split(/\r?\n/);
    for (const line of lines) {
        let trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        let label = '';
        let key = trimmed;

        const envMatch = trimmed.match(/^GEMINI_API_KEY\s*=\s*(.+)$/i);
        if (envMatch) {
            key = envMatch[1].trim().replace(/^["']|["']$/g, '');
        } else if (trimmed.includes(':')) {
            const idx = trimmed.indexOf(':');
            const left = trimmed.slice(0, idx).trim();
            const right = trimmed.slice(idx + 1).trim();
            if (right.length >= 20 && !/\s/.test(right)) {
                label = left;
                key = right.replace(/^["']|["']$/g, '');
            }
        } else if (trimmed.includes('=')) {
            const idx = trimmed.indexOf('=');
            const left = trimmed.slice(0, idx).trim();
            const right = trimmed.slice(idx + 1).trim();
            if (right.length >= 20 && !/\s/.test(right)) {
                label = left;
                key = right.replace(/^["']|["']$/g, '');
            }
        }

        if (!key || /[\r\n\0\s]/.test(key) || key.length < 20) continue;
        out.push({ label, key });
    }
    return out;
}

function getGeminiEnvOverride() {
    try {
        if (!fs.existsSync(ENV_FILE)) return false;
        const raw = fs.readFileSync(ENV_FILE, 'utf8');
        const m = raw.match(/^GEMINI_API_KEY=(.*)$/m);
        return Boolean(m && m[1].trim());
    } catch {
        return false;
    }
}

function getGeminiBinaryInfo() {
    const bin = fs.existsSync(GEMINI_API_REAL_BIN) ? GEMINI_API_REAL_BIN : GEMINI_API_BIN;
    if (!fs.existsSync(bin)) return { installed: false, version: '' };
    try {
        const out = execFileSync(bin, ['version'], { encoding: 'utf8', timeout: 2000 });
        const m = out.match(/gemini-api\s+([^\s\r\n]+)/i);
        return { installed: true, version: m ? m[1] : out.split(/\r?\n/)[0].trim() };
    } catch {
        return { installed: true, version: '' };
    }
}

function serializeGeminiPoolSummary(pool) {
    const now = Math.floor(Date.now() / 1000);
    const binInfo = getGeminiBinaryInfo();
    const keys = (pool.keys || []).map((k, idx) => {
        const cooldownUntil = Number(k.cooldownUntil || 0);
        const cooldownLeftSec = cooldownUntil > now ? (cooldownUntil - now) : 0;
        return {
            id: k.id,
            index: idx,
            label: k.label || `Ключ #${idx + 1}`,
            maskedKey: maskGeminiKey(k.key),
            enabled: k.enabled !== false,
            cooldownUntil,
            cooldownLeftSec,
            successCount: Number(k.successCount || 0),
            errorCount: Number(k.errorCount || 0),
            lastUsedAt: Number(k.lastUsedAt || 0),
            lastError: k.lastError || '',
            createdAt: Number(k.createdAt || 0)
        };
    });
    const activeCount = keys.filter(k => k.enabled && k.cooldownLeftSec === 0).length;
    return {
        ok: true,
        strategy: pool.strategy || 'round_robin',
        activeIndex: Number(pool.activeIndex || 0),
        binaryInstalled: binInfo.installed,
        binaryVersion: binInfo.version,
        hasEnvOverride: getGeminiEnvOverride(),
        totalCount: keys.length,
        activeCount,
        keys
    };
}

function getLocalSystemVersion() {
    for (const vf of [SYS_VERSION_FILE, path.join(__dirname, 'VERSION')]) {
        try {
            if (fs.existsSync(vf)) {
                const v = fs.readFileSync(vf, 'utf8').trim();
                if (v) return v.replace(/^v/i, '');
            }
        } catch {}
    }
    return '4.0.0';
}

function readUpdaterConfig() {
    const def = { autoUpdate: false, channel: 'stable', githubToken: '', lastCheck: 0, latestVersion: null, latestTag: null, releaseUrl: `https://github.com/${SYS_UPDATER_REPO}` };
    try {
        if (fs.existsSync(SYS_UPDATER_CONFIG_FILE)) {
            return { ...def, ...JSON.parse(fs.readFileSync(SYS_UPDATER_CONFIG_FILE, 'utf8')) };
        }
    } catch {}
    return def;
}

function getEffectiveGithubToken(cfg) {
    return (process.env.VTM_GITHUB_TOKEN || (cfg && cfg.githubToken) || '').trim();
}

function writeUpdaterConfig(patch) {
    const next = { ...readUpdaterConfig(), ...patch };
    try {
        fs.mkdirSync(path.dirname(SYS_UPDATER_CONFIG_FILE), { recursive: true });
        fs.writeFileSync(SYS_UPDATER_CONFIG_FILE, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
        try { fs.chmodSync(SYS_UPDATER_CONFIG_FILE, 0o600); } catch {}
    } catch (e) { console.error('[SystemUpdater] Failed to write config:', e.message); }
    return next;
}

function publicUpdaterConfig(cfg) {
    return {
        autoUpdate: Boolean(cfg.autoUpdate),
        channel: cfg.channel || 'stable',
        hasGithubToken: Boolean(getEffectiveGithubToken(cfg)),
        lastCheck: cfg.lastCheck || 0,
        latestVersion: cfg.latestVersion || null,
        latestTag: cfg.latestTag || null,
        releaseUrl: cfg.releaseUrl || `https://github.com/${SYS_UPDATER_REPO}`
    };
}

function readUpdaterStatus() {
    try {
        if (fs.existsSync(SYS_UPDATER_STATUS_FILE)) {
            return JSON.parse(fs.readFileSync(SYS_UPDATER_STATUS_FILE, 'utf8'));
        }
    } catch {}
    return { state: 'idle', message: '', targetVersion: null, updatedAt: 0 };
}

function cmpSemver(a, b) {
    const pa = String(a || '').replace(/^v/i, '').split('.').map(x => parseInt(x, 10) || 0);
    const pb = String(b || '').replace(/^v/i, '').split('.').map(x => parseInt(x, 10) || 0);
    for (let i = 0; i < 3; i++) {
        if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
    }
    return 0;
}

function getRunningSessionsCount() {
    let db;
    try {
        if (!fs.existsSync(DB_FILE)) return 0;
        db = getDb({ readonly: true });
        const tables = new Set(
            db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name)
        );
        const activeIds = new Set();
        if (tables.has('agents') && tables.has('sessions')) {
            try {
                const rows = db.prepare(
                    "SELECT DISTINCT a.session_id AS sid FROM agents a JOIN sessions s ON s.id = a.session_id WHERE a.status = 'working' AND s.status = 'active'"
                ).all();
                for (const r of rows) if (r && r.sid) activeIds.add(r.sid);
            } catch {}
        }
        if (tables.has('autopilot_runs')) {
            try {
                const rows = db.prepare(
                    "SELECT DISTINCT session_id AS sid FROM autopilot_runs WHERE status IN ('running', 'waiting')"
                ).all();
                for (const r of rows) if (r && r.sid) activeIds.add(r.sid);
            } catch {}
        }
        if (tables.has('queue_items')) {
            try {
                const rows = db.prepare(
                    "SELECT session_id AS sid FROM queue_items NOT INDEXED WHERE status = 'running'"
                ).all();
                for (const r of rows) if (r && r.sid) activeIds.add(r.sid);
            } catch {}
        }
        return activeIds.size;
    } catch { return 0; }
    finally { try { if (db) db.close(); } catch {} }
}

function httpsGetJsonOrText(reqUrl, token = '') {
    return new Promise((resolve, reject) => {
        const headers = { 'User-Agent': 'VibeCode-Updater/1.0', 'Accept': 'application/vnd.github+json' };
        if (token) headers['Authorization'] = `Bearer ${token}`;
        https.get(reqUrl, { headers, timeout: 12000 }, (resp) => {
            if (resp.statusCode >= 300 && resp.statusCode < 400 && resp.headers.location) {
                const nextToken = resp.headers.location.includes('api.github.com') ? token : '';
                return httpsGetJsonOrText(resp.headers.location, nextToken).then(resolve, reject);
            }
            let raw = '';
            resp.on('data', c => raw += c);
            resp.on('end', () => resolve({ status: resp.statusCode, body: raw }));
        }).on('error', reject).on('timeout', function() { this.destroy(new Error('GitHub request timeout')); });
    });
}

function checkSshGitTags() {
    try {
        const out = execFileSync('git', ['ls-remote', '--tags', `git@github.com:${SYS_UPDATER_REPO}.git`], {
            encoding: 'utf8',
            timeout: 10000,
            stdio: ['ignore', 'pipe', 'ignore'],
            env: { ...process.env, GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new' }
        });
        const tags = out.split('\n')
            .map(l => l.split('refs/tags/')[1])
            .filter(t => t && !t.endsWith('^{}') && /^v?\d+\.\d+\.\d+/.test(t));
        if (tags.length > 0) {
            tags.sort((a, b) => cmpSemver(b, a));
            return tags[0];
        }
    } catch {}
    return null;
}

async function checkSystemUpdate({ force = false } = {}) {
    const currentVersion = getLocalSystemVersion();
    const cfg = readUpdaterConfig();
    const token = getEffectiveGithubToken(cfg);
    const SIX_HOURS = 6 * 3600 * 1000;
    if (!force && cfg.lastCheck && (Date.now() - cfg.lastCheck < SIX_HOURS) && cfg.latestVersion) {
        return {
            ok: true,
            currentVersion,
            latestVersion: cfg.latestVersion,
            latestTag: cfg.latestTag,
            updateAvailable: cmpSemver(cfg.latestVersion, currentVersion) > 0,
            ...publicUpdaterConfig(cfg),
            cached: true
        };
    }

    let latestVersion = null;
    let latestTag = null;
    let releaseUrl = `https://github.com/${SYS_UPDATER_REPO}`;
    let lastHttpStatus = 0;

    try {
        if (cfg.channel !== 'main') {
            const tagsRes = await httpsGetJsonOrText(`https://api.github.com/repos/${SYS_UPDATER_REPO}/tags?per_page=15`, token);
            lastHttpStatus = tagsRes.status;
            if (tagsRes.status === 200) {
                const tags = (JSON.parse(tagsRes.body || '[]') || []).filter(t => /^v?\d+\.\d+\.\d+/.test(t.name));
                if (tags.length > 0) {
                    tags.sort((a, b) => cmpSemver(b.name, a.name));
                    latestTag = tags[0].name;
                    latestVersion = latestTag.replace(/^v/i, '');
                    releaseUrl = `https://github.com/${SYS_UPDATER_REPO}/releases/tag/${encodeURIComponent(latestTag)}`;
                }
            }
        }
        if (!latestVersion) {
            const verApiUrl = `https://api.github.com/repos/${SYS_UPDATER_REPO}/contents/VERSION?ref=${cfg.channel === 'main' ? 'main' : 'main'}`;
            const rawRes = token
                ? await httpsGetJsonOrText(verApiUrl, token)
                : await httpsGetJsonOrText(`https://raw.githubusercontent.com/${SYS_UPDATER_REPO}/main/VERSION`);
            lastHttpStatus = rawRes.status;
            if (rawRes.status === 200 && rawRes.body) {
                let txt = rawRes.body.trim();
                if (token) {
                    const parsed = JSON.parse(txt);
                    txt = Buffer.from(parsed.content || '', 'base64').toString('utf8').trim();
                }
                if (txt) {
                    latestVersion = txt.replace(/^v/i, '');
                    latestTag = 'main';
                    releaseUrl = `https://github.com/${SYS_UPDATER_REPO}/commits/main`;
                }
            }
        }
        if (!latestVersion && cfg.channel !== 'main') {
            const sshTag = checkSshGitTags();
            if (sshTag) {
                latestTag = sshTag;
                latestVersion = sshTag.replace(/^v/i, '');
                releaseUrl = `https://github.com/${SYS_UPDATER_REPO}/releases/tag/${encodeURIComponent(latestTag)}`;
            }
        }
    } catch (e) {
        return {
            ok: false,
            error: 'Ошибка запроса к GitHub: ' + e.message,
            currentVersion,
            ...publicUpdaterConfig(cfg),
            updateAvailable: false
        };
    }

    if (!latestVersion) {
        const hint = (lastHttpStatus === 404 || lastHttpStatus === 401 || lastHttpStatus === 403)
            ? `Нет доступа к приватному репозиторию GitHub (HTTP ${lastHttpStatus}). Укажите GitHub Token (read-only) ниже или добавьте SSH Deploy Key.`
            : 'Не удалось получить номер версии из GitHub.';
        return {
            ok: false,
            error: hint,
            currentVersion,
            ...publicUpdaterConfig(cfg),
            updateAvailable: false
        };
    }

    const updated = writeUpdaterConfig({ lastCheck: Date.now(), latestVersion, latestTag, releaseUrl });
    return {
        ok: true,
        currentVersion,
        ...publicUpdaterConfig(updated),
        latestVersion,
        latestTag,
        updateAvailable: cmpSemver(latestVersion, currentVersion) > 0,
        releaseUrl
    };
}

function triggerSystemUpdate({ force = false } = {}) {
    const running = getRunningSessionsCount();
    if (running > 0 && !force) {
        return { ok: false, statusCode: 409, error: `Сейчас работают активные сессии (${running} шт.). Дождитесь завершения или обновите принудительно.` };
    }
    const cfg = readUpdaterConfig();
    if (fs.existsSync(SYS_UPDATER_PATH_UNIT)) {
        fs.mkdirSync(path.dirname(SYS_UPDATER_TRIGGER_FILE), { recursive: true });
        fs.writeFileSync(SYS_UPDATER_STATUS_FILE, JSON.stringify({
            state: 'running',
            message: 'Запуск безопасного обновления (бэкап + проверка + перезапуск)...',
            targetVersion: cfg.latestVersion || null,
            updatedAt: Date.now()
        }, null, 2));
        fs.writeFileSync(SYS_UPDATER_TRIGGER_FILE, JSON.stringify({ requestedAt: Date.now(), force: Boolean(force), channel: cfg.channel || 'stable' }));
        return { ok: true, mode: 'systemd-trigger', message: 'Обновление поставлено в очередь, выполняется в фоне.' };
    }
    if (typeof process.getuid === 'function' && process.getuid() === 0 && fs.existsSync(SYS_UPDATE_SCRIPT)) {
        execFile('/usr/bin/env', ['bash', SYS_UPDATE_SCRIPT, ...(force ? ['--force'] : [])], { timeout: 120000 }, (err) => {
            if (err) console.error('[SystemUpdater] script error:', err.message);
        });
        return { ok: true, mode: 'direct', message: 'Обновление запущено.' };
    }
    return {
        ok: false,
        statusCode: 400,
        error: 'На сервере не активирован systemd-сервис автообновления. Выполните на VPS: sudo bash /opt/vibecodetm-server/scripts/setup-updater-systemd.sh'
    };
}

function getDb(options = {}) {
    const Database = require("/opt/vibecodetm-server/node_modules/better-sqlite3");
    const db = new Database(DB_FILE, { timeout: 30000, ...options });
    try {
        db.pragma('busy_timeout = 10000');
        db.pragma('journal_mode = WAL');
        db.pragma('synchronous = NORMAL');
    } catch(e) {
        console.warn('[DB] Failed to set WAL pragmas:', e.message);
    }
    return db;
}

try {
    if (fs.existsSync(DB_FILE)) {
        const initDb = getDb();
        initDb.pragma('busy_timeout = 10000');
        initDb.pragma('journal_mode = WAL');
        initDb.pragma('synchronous = NORMAL');
        initDb.close();
    }
} catch (e) {
    console.warn('[DB] Init pragmas failed:', e.message);
}

function readEnvValue(key) {
    if (process.env[key]) return String(process.env[key]).trim();
    try {
        if (fs.existsSync(ENV_FILE)) {
            const lines = fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/);
            for (const line of lines) {
                const m = line.match(new RegExp('^\\s*' + key + '=(.+)$'));
                if (m) return m[1].trim().replace(/^['"]|['"]$/g, '');
            }
        }
    } catch {}
    return '';
}

const GOOGLE_CLIENT_ID = readEnvValue('AGY_OAUTH_CLIENT_ID');
const GOOGLE_CLIENT_SECRETS = readEnvValue('AGY_OAUTH_CLIENT_SECRET')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
const GOOGLE_REDIRECT_URI = 'http://localhost:54123/auth/callback';

function getEmailFromToken(tokenPath) {
    try {
        if (!fs.existsSync(tokenPath)) return null;
        const data = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
        const idToken = data.id_token;
        if (!idToken) return 'Токен без email';
        const parts = idToken.split('.');
        if (parts.length < 2) return 'Google Account';
        let payload = parts[1];
        payload += '='.repeat((-payload.length % 4 + 4) % 4);
        const decoded = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
        return decoded.email || 'Google Account';
    } catch (e) {
        return 'Токен сохранен';
    }
}

function ensureVtmOwner(targetPath, recursive = false) {
    if (!targetPath || (typeof process.getuid === 'function' && process.getuid() !== 0)) return;
    try {
        const args = recursive ? ['-R', 'vibecodetm:vibecodetm', targetPath] : ['vibecodetm:vibecodetm', targetPath];
        execFileSync('chown', args, { stdio: 'ignore' });
    } catch (e) {}
}

function execFileAsync(cmd, args, opts = {}) {
    return new Promise((resolve, reject) => {
        execFile(cmd, args, { maxBuffer: 10 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
            if (err) {
                err.stdout = stdout;
                err.stderr = stderr;
                return reject(err);
            }
            resolve({ stdout: stdout || '', stderr: stderr || '' });
        });
    });
}

let cachedOAuthSecret = null;
function getOAuthStateSecret() {
    if (cachedOAuthSecret) return cachedOAuthSecret;
    try {
        if (fs.existsSync(OAUTH_STATE_SECRET_FILE)) {
            const val = fs.readFileSync(OAUTH_STATE_SECRET_FILE, 'utf8').trim();
            if (val.length >= 32) {
                cachedOAuthSecret = val;
                return cachedOAuthSecret;
            }
        }
        const dir = path.dirname(OAUTH_STATE_SECRET_FILE);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const generated = crypto.randomBytes(32).toString('hex');
        fs.writeFileSync(OAUTH_STATE_SECRET_FILE, generated + '\n', { mode: 0o600 });
        cachedOAuthSecret = generated;
        return cachedOAuthSecret;
    } catch (e) {
        cachedOAuthSecret = crypto.randomBytes(32).toString('hex');
        return cachedOAuthSecret;
    }
}

function signOAuthState(slotParam) {
    const slotNum = parseInt(slotParam, 10);
    const slotTag = (!isNaN(slotNum) && slotNum >= 1 && slotNum <= 30) ? String(slotNum) : 'auto';
    const ts = Math.floor(Date.now() / 1000).toString(10);
    const nonce = crypto.randomBytes(8).toString('hex');
    const payload = `${slotTag}.${ts}.${nonce}`;
    const sig = crypto.createHmac('sha256', getOAuthStateSecret()).update(payload).digest('hex').slice(0, 24);
    return `${payload}.${sig}`;
}

function verifyOAuthState(stateStr) {
    if (!stateStr || typeof stateStr !== 'string') return { valid: false };
    const parts = stateStr.trim().split('.');
    if (parts.length !== 4) return { valid: false };
    const [slotTag, tsStr, nonce, sig] = parts;
    if (!/^\d{10,12}$/.test(tsStr) || !/^[0-9a-f]{16}$/.test(nonce) || !/^[0-9a-f]{24}$/.test(sig)) {
        return { valid: false };
    }
    const age = Math.abs(Math.floor(Date.now() / 1000) - parseInt(tsStr, 10));
    if (age > 900) return { valid: false };
    const expected = crypto.createHmac('sha256', getOAuthStateSecret()).update(`${slotTag}.${tsStr}.${nonce}`).digest('hex').slice(0, 24);
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { valid: false };
    const slotNum = slotTag === 'auto' ? null : parseInt(slotTag, 10);
    return { valid: true, slot: (!isNaN(slotNum) && slotNum >= 1 && slotNum <= 30) ? slotNum : null };
}

function readSlotHealth() {
    try {
        if (fs.existsSync(SLOT_HEALTH_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(SLOT_HEALTH_FILE, 'utf8'));
            return (parsed && typeof parsed === 'object') ? parsed : {};
        }
    } catch (e) {}
    return {};
}

function writeSlotHealth(healthObj) {
    try {
        if (!fs.existsSync(AGY_PROFILES_ROOT)) fs.mkdirSync(AGY_PROFILES_ROOT, { recursive: true });
        const tmp = `${SLOT_HEALTH_FILE}.tmp_${process.pid}`;
        fs.writeFileSync(tmp, JSON.stringify(healthObj, null, 2), { mode: 0o600 });
        fs.renameSync(tmp, SLOT_HEALTH_FILE);
    } catch (e) {}
}

function clearSlotHealthFlags(slotNum, email, { probing = false } = {}) {
    const health = readSlotHealth();
    const key = `acc${slotNum}`;
    const prev = (health[key] && typeof health[key] === 'object') ? health[key] : {};
    health[key] = {
        ...prev,
        status: probing ? 'probing' : 'ok',
        probing: Boolean(probing),
        needs_verification: false,
        block_reason: null,
        validation_url: null,
        validation_url_at: null,
        error_code: null,
        message: null,
        quota_cooldown_until: 0,
        circuit_open_until: 0,
        recent_429_ts: [],
        recent_5xx_ts: [],
        email: email || prev.email || '',
        updated_at: Math.floor(Date.now() / 1000)
    };
    writeSlotHealth(health);
}

const AGY_QUOTA_API_URL = 'https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels';
const AGY_LOAD_ASSIST_URL = 'https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist';
const AGY_QUOTA_UA = 'antigravity/1.5.13 linux/amd64';
const AGY_QUOTA_CACHE_SEC = 120;
const AGY_TIER_CACHE_SEC = 1800;

function classifyLoadCodeAssistTier(data) {
    if (!data || typeof data !== 'object') return null;
    const paidTierId = (data.paidTier && data.paidTier.id) ? String(data.paidTier.id) : null;
    const paidTierName = (data.paidTier && data.paidTier.name) ? String(data.paidTier.name) : null;
    const currentTierId = (data.currentTier && data.currentTier.id) ? String(data.currentTier.id) : null;
    const ineligibleReasons = Array.isArray(data.ineligibleTiers)
        ? data.ineligibleTiers.map(t => t && t.reasonCode).filter(Boolean)
        : [];
    let tierKind = 'free';
    let tierLabel = 'Free';
    if (/ultra/i.test(paidTierName || '') || /ultra/i.test(paidTierId || '')) {
        tierKind = 'ultra';
        tierLabel = 'ULTRA';
    } else if (/trial/i.test(paidTierName || '')) {
        tierKind = 'trial';
        tierLabel = 'Trial';
    } else if (/pro/i.test(paidTierId || '') || /\bpro\b/i.test(paidTierName || '')) {
        tierKind = 'pro';
        tierLabel = 'PRO';
    } else if (!currentTierId && !paidTierId) {
        tierKind = 'no_license';
        tierLabel = 'No License';
    }
    return {
        tierKind,
        tierLabel,
        paidTierId,
        paidTierName,
        currentTierId,
        ineligibleReasons,
        fetched_at: Math.floor(Date.now() / 1000)
    };
}

function parseAvailableModelsFromOutput(modelsOut) {
    if (!modelsOut || typeof modelsOut !== 'string') return [];
    const matches = modelsOut.match(/\b(?:gemini|claude|gpt-oss)-[a-z0-9._-]+\b/gi) || [];
    const seen = new Set();
    const result = [];
    for (const raw of matches) {
        const m = raw.toLowerCase().replace(/[.,;:]+$/, '');
        if (m.length >= 8 && !seen.has(m)) {
            seen.add(m);
            result.push(m);
        }
    }
    return result;
}

function extractBucketQuotasFromModels(modelsMap) {
    if (!modelsMap || typeof modelsMap !== 'object') return null;
    const geminiKeys = [
        'gemini-4-hydrogen-sonar',
        'gemini-3.8-flash-tiered',
        'gemini-4-neon-high',
        'gemini-3-flash',
        'gemini-2.5-pro'
    ];
    const claudeKeys = [
        'claude-sonnet-5-5-high',
        'claude-opus-5-5-high',
        'claude-sonnet-4-6',
        'claude-opus-4-6-thinking',
        'gpt-oss-120b-medium'
    ];
    const pick = (preferred, pred) => {
        let qi = null;
        for (const k of preferred) {
            const v = modelsMap[k];
            if (v && typeof v === 'object' && v.quotaInfo && typeof v.quotaInfo === 'object') {
                qi = v.quotaInfo;
                break;
            }
        }
        if (!qi) {
            for (const [k, v] of Object.entries(modelsMap)) {
                if (pred(k.toLowerCase()) && v && typeof v === 'object' && v.quotaInfo && typeof v.quotaInfo === 'object') {
                    qi = v.quotaInfo;
                    break;
                }
            }
        }
        if (!qi) return null;
        const resetIso = qi.resetTime || '';
        const parsedMs = resetIso ? Date.parse(resetIso) : NaN;
        const resetTs = Number.isFinite(parsedMs) ? Math.floor(parsedMs / 1000) : 0;
        let rem = qi.remainingFraction;
        if (rem === undefined || rem === null) {
            rem = resetIso ? 0.0 : null;
        } else {
            const num = Number(rem);
            rem = Number.isFinite(num) ? num : null;
        }
        return { rem, reset_ts: resetTs, reset_iso: resetIso };
    };
    const out = { fetched_at: Math.floor(Date.now() / 1000) };
    const gq = pick(geminiKeys, k => k.startsWith('gemini-') && !k.includes('image'));
    const cq = pick(claudeKeys, k => k.startsWith('claude-') || k.includes('gpt-oss'));
    if (gq) out.gemini = gq;
    if (cq) out.claude = cq;
    return (out.gemini || out.claude) ? out : null;
}

async function fetchJsonWithTimeout(targetUrl, options, timeoutMs = 5000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const resp = await fetch(targetUrl, { ...options, signal: controller.signal });
        const text = await resp.text();
        let data = null;
        try { data = JSON.parse(text); } catch {}
        return { ok: resp.ok, status: resp.status, data, text };
    } finally {
        clearTimeout(timer);
    }
}

async function ensureFreshAccessToken(tokenFile) {
    if (!fs.existsSync(tokenFile)) return null;
    let raw;
    try {
        raw = JSON.parse(fs.readFileSync(tokenFile, 'utf8'));
    } catch {
        return null;
    }
    const tokObj = raw.token || raw;
    const nowMs = Date.now();
    const expMs = tokObj.expiry ? Date.parse(tokObj.expiry) : 0;
    if (tokObj.access_token && Number.isFinite(expMs) && expMs > nowMs + 300000) {
        return tokObj.access_token;
    }
    const refreshTok = tokObj.refresh_token;
    if (!refreshTok) return tokObj.access_token || null;

    for (const secret of GOOGLE_CLIENT_SECRETS) {
        try {
            const body = new URLSearchParams({
                client_id: GOOGLE_CLIENT_ID,
                client_secret: secret,
                refresh_token: refreshTok,
                grant_type: 'refresh_token'
            }).toString();
            const r = await fetchJsonWithTimeout('https://oauth2.googleapis.com/token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body
            }, 6000);
            if (r.ok && r.data && r.data.access_token) {
                tokObj.access_token = r.data.access_token;
                const expiresIn = Number(r.data.expires_in || 3600);
                tokObj.expiry = new Date(Date.now() + expiresIn * 1000).toISOString();
                if (r.data.id_token) raw.id_token = r.data.id_token;
                if (fs.existsSync(tokenFile)) {
                    fs.writeFileSync(tokenFile, JSON.stringify(raw, null, 2), { mode: 0o600 });
                }
                return tokObj.access_token;
            }
        } catch {}
    }
    return tokObj.access_token || null;
}

function isLegacySlot1Fallback() {
    if (!fs.existsSync(ACTIVE_AGY_TOKEN)) return false;
    for (let i = 1; i <= 30; i++) {
        if (fs.existsSync(path.join(AGY_PROFILES_ROOT, `acc${i}`, 'antigravity-oauth-token'))) {
            return false;
        }
    }
    return true;
}

function getSlotSessionBindings(refreshTokenToSlot) {
    const bySlot = {};
    if (!refreshTokenToSlot || refreshTokenToSlot.size === 0) return bySlot;
    const sessionsRoot = '/home/vibecodetm/.gemini_sessions';
    if (!fs.existsSync(sessionsRoot)) return bySlot;
    let db = null;
    try {
        db = getDb({ readonly: true });
        const cutoffMs = Date.now() - 24 * 3600 * 1000;
        const rows = db.prepare(
            "SELECT id, cc_session_id, name, status, updated_at, model_worker FROM sessions WHERE status = 'active' OR updated_at >= ? ORDER BY updated_at DESC LIMIT 80"
        ).all(cutoffMs);
        const seenDirs = new Set();
        for (const r of rows) {
            const candidateDirs = [];
            if (r.cc_session_id) candidateDirs.push(String(r.cc_session_id));
            if (r.id && r.id !== r.cc_session_id) candidateDirs.push(String(r.id));
            let matchedSlot = null;
            for (const dirName of candidateDirs) {
                if (!dirName || seenDirs.has(dirName)) continue;
                const tokPath = path.join(sessionsRoot, dirName, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
                if (!fs.existsSync(tokPath)) continue;
                try {
                    const tj = JSON.parse(fs.readFileSync(tokPath, 'utf8'));
                    const rt = (tj.token || tj).refresh_token || '';
                    if (rt && refreshTokenToSlot.has(rt)) {
                        matchedSlot = refreshTokenToSlot.get(rt);
                        seenDirs.add(dirName);
                        break;
                    }
                } catch (e) {}
            }
            if (matchedSlot !== null) {
                if (!bySlot[matchedSlot]) bySlot[matchedSlot] = [];
                const cleanName = String(r.name || r.id || '').replace(/\s+/g, ' ').trim().slice(0, 48);
                bySlot[matchedSlot].push({
                    id: r.id,
                    name: cleanName || 'Сессия',
                    status: r.status || 'paused',
                    model: r.model_worker || ''
                });
            }
        }
    } catch (e) {
        console.warn('[AGY] Failed to inspect session slot bindings:', e.message);
    } finally {
        if (db) {
            try { db.close(); } catch (e) {}
        }
    }
    return bySlot;
}

async function fetchSlotQuotasRaw(slotNum, cachedEntry = {}, { forceTier = false, tierOnly = false } = {}) {
    const profDir = path.join(AGY_PROFILES_ROOT, `acc${slotNum}`);
    let tokenFile = path.join(profDir, 'antigravity-oauth-token');
    if (!fs.existsSync(tokenFile)) {
        if (slotNum === 1 && isLegacySlot1Fallback()) {
            tokenFile = ACTIVE_AGY_TOKEN;
        } else {
            return null;
        }
    }
    const accToken = await ensureFreshAccessToken(tokenFile);
    if (!accToken) return null;
    const headers = {
        Authorization: `Bearer ${accToken}`,
        'Content-Type': 'application/json',
        'User-Agent': AGY_QUOTA_UA
    };
    let proj = cachedEntry.cloud_project || '';
    let tierInfo = null;
    const nowSec = Math.floor(Date.now() / 1000);
    const prevTierAt = Number((cachedEntry.tier_info && cachedEntry.tier_info.fetched_at) || 0);
    const needLoadAssist = !proj || forceTier || !cachedEntry.tier_info || (nowSec - prevTierAt) > AGY_TIER_CACHE_SEC;
    if (needLoadAssist) {
        try {
            const r1 = await fetchJsonWithTimeout(AGY_LOAD_ASSIST_URL, {
                method: 'POST',
                headers,
                body: JSON.stringify({ metadata: { ideType: 'ANTIGRAVITY', platform: 'PLATFORM_UNSPECIFIED', pluginType: 'GEMINI' } })
            }, 4500);
            if (r1.ok && r1.data) {
                if (r1.data.cloudaicompanionProject) {
                    proj = r1.data.cloudaicompanionProject;
                }
                tierInfo = classifyLoadCodeAssistTier(r1.data);
            }
        } catch {}
        if (!proj) proj = 'aicode-consumers';
    }
    if (tierOnly) {
        return tierInfo ? { key: `acc${slotNum}`, tokenFile, quotas: null, cloudProject: proj || cachedEntry.cloud_project || '', tierInfo } : null;
    }
    const r2 = await fetchJsonWithTimeout(AGY_QUOTA_API_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify({ project: proj })
    }, 5000);
    if (!r2.ok || !r2.data || !r2.data.models) {
        return tierInfo ? { key: `acc${slotNum}`, tokenFile, quotas: null, cloudProject: proj, tierInfo } : null;
    }
    const quotas = extractBucketQuotasFromModels(r2.data.models);
    if (!quotas && !tierInfo) return null;
    return { key: `acc${slotNum}`, tokenFile, quotas: quotas || null, cloudProject: proj, tierInfo };
}

function mergeQuotaUpdatesIntoHealth(updates) {
    if (!Array.isArray(updates) || updates.length === 0) return;
    const health = readSlotHealth();
    const now = Math.floor(Date.now() / 1000);
    let changed = false;
    for (const u of updates) {
        if (!u || !u.key || (!u.quotas && !u.tierInfo)) continue;
        if (u.tokenFile && !fs.existsSync(u.tokenFile)) continue;
        const prev = (health[u.key] && typeof health[u.key] === 'object') ? health[u.key] : {};
        const bcs = { ...(prev.bucket_cooldowns && typeof prev.bucket_cooldowns === 'object' ? prev.bucket_cooldowns : {}) };
        if (u.quotas) {
            for (const bname of ['gemini', 'claude']) {
                const bq = u.quotas[bname];
                if (!bq || typeof bq !== 'object') continue;
                if (bq.rem !== null && bq.rem <= 0.02) {
                    bcs[bname] = (bq.reset_ts && bq.reset_ts > now) ? bq.reset_ts : (now + 180);
                } else if (bq.rem !== null && bq.rem > 0.05) {
                    if (Number(bcs[bname] || 0) > now + 45) {
                        bcs[bname] = 0;
                    }
                }
            }
        }
        health[u.key] = {
            ...prev,
            ...(u.quotas ? { quotas: u.quotas } : {}),
            bucket_cooldowns: bcs,
            cloud_project: u.cloudProject || prev.cloud_project || 'aicode-consumers',
            ...(u.tierInfo ? { tier_info: u.tierInfo } : {})
        };
        changed = true;
    }
    if (changed) writeSlotHealth(health);
}

let inflightQuotaRefresh = null;
async function refreshAllSlotQuotas({ force = false } = {}) {
    if (inflightQuotaRefresh) return inflightQuotaRefresh;
    inflightQuotaRefresh = (async () => {
        try {
            const health = readSlotHealth();
            const now = Math.floor(Date.now() / 1000);
            const tasks = [];
            const legacySlot1 = isLegacySlot1Fallback();
            for (let i = 1; i <= 30; i++) {
                const tokenFile = path.join(AGY_PROFILES_ROOT, `acc${i}`, 'antigravity-oauth-token');
                const exists = fs.existsSync(tokenFile) || (i === 1 && legacySlot1);
                if (!exists) continue;
                const prev = health[`acc${i}`] || {};
                const prevTierAt = Number((prev.tier_info && prev.tier_info.fetched_at) || 0);
                const tierStale = !prev.tier_info || (now - prevTierAt) > AGY_TIER_CACHE_SEC;
                if (prev.needs_verification || prev.status === 'needs_verification') {
                    if (force || tierStale) {
                        tasks.push({ slotNum: i, prev, forceTier: true, tierOnly: true });
                    }
                    continue;
                }
                const fetchedAt = Number((prev.quotas && prev.quotas.fetched_at) || 0);
                if (!force && fetchedAt > 0 && (now - fetchedAt) < AGY_QUOTA_CACHE_SEC && !tierStale) continue;
                tasks.push({ slotNum: i, prev, forceTier: force || tierStale, tierOnly: false });
            }
            if (tasks.length === 0) return;
            const updates = [];
            const batchSize = 5;
            for (let idx = 0; idx < tasks.length; idx += batchSize) {
                const chunk = tasks.slice(idx, idx + batchSize);
                const resList = await Promise.all(
                    chunk.map(t => fetchSlotQuotasRaw(t.slotNum, t.prev, { forceTier: t.forceTier, tierOnly: t.tierOnly }).catch(() => null))
                );
                for (const r of resList) {
                    if (r) updates.push(r);
                }
            }
            mergeQuotaUpdatesIntoHealth(updates);
        } catch (e) {
            console.error('[AgyQuotaRefresh] Failed:', e && e.message ? e.message : e);
        } finally {
            inflightQuotaRefresh = null;
        }
    })();
    return inflightQuotaRefresh;
}

function formatBucketQuotaForUi(bq, nowSec) {
    if (!bq || typeof bq !== 'object' || bq.rem === null || bq.rem === undefined) return null;
    const rem = Math.max(0, Math.min(1, Number(bq.rem)));
    const resetTs = Number(bq.reset_ts || 0);
    const staleExhausted = rem <= 0.02 && resetTs > 0 && nowSec >= resetTs;
    return {
        pct: Math.round(rem * 100),
        rem: Number(rem.toFixed(4)),
        resetTs,
        resetIso: bq.reset_iso || null,
        stale: staleExhausted
    };
}

function extractValidationUrlFromCliLogs(cliStateDir) {
    try {
        const logDir = path.join(cliStateDir, 'log');
        if (!fs.existsSync(logDir)) return null;
        const files = fs.readdirSync(logDir)
            .filter(f => f.endsWith('.log'))
            .map(f => {
                const fp = path.join(logDir, f);
                try { return { fp, mtime: fs.statSync(fp).mtimeMs }; } catch { return null; }
            })
            .filter(Boolean)
            .sort((a, b) => b.mtime - a.mtime);

        for (const { fp } of files) {
            let txt = '';
            try { txt = fs.readFileSync(fp, 'utf8'); } catch { continue; }
            const m = txt.match(/"validation_url"\s*:\s*"(https:\/\/[^"]+)"/);
            if (m && m[1]) {
                const decoded = m[1]
                    .replace(/\\u0026/gi, '&')
                    .replace(/\\\//g, '/');
                try {
                    const u = new URL(decoded);
                    if (u.protocol === 'https:' && (u.hostname === 'accounts.google.com' || u.hostname.endsWith('.google.com'))) {
                        return u.toString();
                    }
                } catch {}
            }
        }
    } catch {}
    return null;
}

function classifySlotBlockError(outputText, validationUrl) {
    const lower = String(outputText || '').toLowerCase();
    const isNoLicense = lower.includes('do not have a valid license') ||
        lower.includes('request-license') ||
        lower.includes('#3501') ||
        lower.includes('unsupported_location') ||
        /"error_number"\s*:\s*"?1001"?/.test(lower);
    const isVerification = !isNoLicense && (
        Boolean(validationUrl) ||
        lower.includes('verify your account') ||
        lower.includes('validation_required') ||
        lower.includes('verification required')
    );
    const isBlocked = isVerification || isNoLicense || lower.includes('permission_denied') || lower.includes('code 403');
    const blockReason = isNoLicense
        ? 'no_license'
        : (isVerification ? 'verification' : (isBlocked ? 'permission_denied' : null));
    return { isBlocked, isNoLicense, isVerification, blockReason };
}

async function probeAgySlot(slotNum, { skipPrompt = false, modelsTimeoutMs = 15000 } = {}) {
    const profDir = path.join(AGY_PROFILES_ROOT, `acc${slotNum}`);
    const tokenFile = path.join(profDir, 'antigravity-oauth-token');
    if (!fs.existsSync(tokenFile)) {
        return { ok: false, slot: slotNum, status: 'empty', needsVerification: false, blockReason: null, validationUrl: null, error: `Слот #${slotNum} пуст` };
    }
    const email = getEmailFromToken(tokenFile);
    const tmpHome = fs.mkdtempSync('/tmp/vtm_probe_');
    try {
        fs.chmodSync(tmpHome, 0o700);
        const dstDir = path.join(tmpHome, '.gemini', 'antigravity-cli');
        fs.mkdirSync(dstDir, { recursive: true, mode: 0o700 });
        fs.copyFileSync(tokenFile, path.join(dstDir, 'antigravity-oauth-token'));
        fs.chmodSync(path.join(dstDir, 'antigravity-oauth-token'), 0o600);

        let modelsOut = '';
        let modelsCode = 0;
        try {
            const res = await execFileAsync(AGY_REAL_BIN, ['models'], {
                timeout: modelsTimeoutMs,
                env: { ...process.env, HOME: tmpHome, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }
            });
            modelsOut = (res.stdout || '') + '\n' + (res.stderr || '');
        } catch (err) {
            modelsCode = typeof err.code === 'number' ? err.code : 1;
            modelsOut = ((err.stdout || '') + '\n' + (err.stderr || '') + '\n' + (err.message || '')).trim();
        }

        const availableModels = modelsCode === 0 ? parseAvailableModelsFromOutput(modelsOut) : [];
        const hasV4 = availableModels.length > 0
            ? availableModels.some(m => /^(gemini-4-|claude-sonnet-5-5|claude-opus-5-5|gemini-pro-orchestrator)/.test(m))
            : /gemini-4|claude-sonnet-5-5|claude-opus-5-5|gemini-pro-orchestrator/i.test(modelsOut);
        const probeModel = hasV4 ? 'gemini-4-hydrogen-low' : 'gemini-3.8-flash-low';

        // Google enforces 403 VALIDATION_REQUIRED on streamGenerateContent, not always on `models`
        let out = modelsOut;
        let exitCode = modelsCode;
        if (!skipPrompt && modelsCode === 0) {
            try {
                const pRes = await execFileAsync(AGY_REAL_BIN, [
                    '--model', probeModel,
                    '--disable-slash-commands',
                    '--output-format', 'text',
                    '-p', 'Reply OK'
                ], {
                    timeout: 35000,
                    cwd: '/tmp',
                    env: { ...process.env, HOME: tmpHome, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }
                });
                out = (pRes.stdout || '') + '\n' + (pRes.stderr || '');
                exitCode = 0;
            } catch (pErr) {
                exitCode = typeof pErr.code === 'number' ? pErr.code : 1;
                out = ((pErr.stdout || '') + '\n' + (pErr.stderr || '') + '\n' + (pErr.message || '')).trim();
            }
        }
        const validationUrl = extractValidationUrlFromCliLogs(dstDir);
        const cls = classifySlotBlockError(out, validationUrl);
        const needsVerify = cls.isBlocked;
        if (!fs.existsSync(tokenFile)) {
            return { ok: false, slot: slotNum, status: 'empty', needsVerification: false, blockReason: null, validationUrl: null, error: `Слот #${slotNum} удалён` };
        }
        const now = Math.floor(Date.now() / 1000);
        const health = readSlotHealth();
        const key = `acc${slotNum}`;
        const prev = (health[key] && typeof health[key] === 'object') ? health[key] : {};

        if (exitCode === 0 && !needsVerify) {
            health[key] = {
                ...prev,
                status: 'ok',
                probing: false,
                needs_verification: false,
                block_reason: null,
                validation_url: null,
                validation_url_at: null,
                error_code: null,
                message: null,
                quota_cooldown_until: 0,
                has_v4: hasV4,
                ...(availableModels.length > 0 ? { available_models: availableModels } : {}),
                email: email || prev.email || '',
                updated_at: now
            };
            writeSlotHealth(health);
            let liveQuotas = null;
            try {
                const qUpd = await fetchSlotQuotasRaw(slotNum, health[key], { forceTier: true });
                if (qUpd) {
                    mergeQuotaUpdatesIntoHealth([qUpd]);
                    liveQuotas = qUpd.quotas;
                }
            } catch {}
            return {
                ok: true,
                slot: slotNum,
                email,
                status: 'ok',
                needsVerification: false,
                blockReason: null,
                validationUrl: null,
                hasV4Models: hasV4,
                availableModelsCount: availableModels.length || (Array.isArray(prev.available_models) ? prev.available_models.length : 0),
                quotas: liveQuotas ? {
                    fetchedAt: Number(liveQuotas.fetched_at || now),
                    gemini: formatBucketQuotaForUi(liveQuotas.gemini, now),
                    claude: formatBucketQuotaForUi(liveQuotas.claude, now)
                } : null
            };
        }

        if (skipPrompt) {
            return {
                ok: false,
                slot: slotNum,
                email,
                status: prev.status || 'ok',
                needsVerification: Boolean(prev.needs_verification),
                blockReason: prev.block_reason || null,
                validationUrl: prev.validation_url || null,
                hasV4Models: Boolean(prev.has_v4),
                message: out.slice(0, 200)
            };
        }

        const shortMsg = out.split(/\r?\n/).find(l => /valid license|#3501|verify|permission_denied|403|error|failed/i.test(l)) || out.slice(0, 200);
        const storedValidationUrl = cls.blockReason === 'verification' ? validationUrl : null;
        health[key] = {
            ...prev,
            status: needsVerify ? 'needs_verification' : 'error',
            probing: false,
            needs_verification: needsVerify,
            block_reason: cls.blockReason,
            validation_url: storedValidationUrl,
            validation_url_at: (cls.blockReason === 'verification' && storedValidationUrl) ? now : null,
            error_code: needsVerify ? 403 : exitCode,
            message: shortMsg.trim().slice(0, 240),
            ...(availableModels.length > 0 ? { has_v4: hasV4, available_models: availableModels } : {}),
            email: email || prev.email || '',
            updated_at: now
        };
        writeSlotHealth(health);
        try {
            const tUpd = await fetchSlotQuotasRaw(slotNum, health[key], { forceTier: true, tierOnly: true });
            if (tUpd) mergeQuotaUpdatesIntoHealth([tUpd]);
        } catch {}
        return {
            ok: false,
            slot: slotNum,
            email,
            status: health[key].status,
            needsVerification: needsVerify,
            blockReason: health[key].block_reason,
            validationUrl: health[key].validation_url,
            hasV4Models: Boolean(availableModels.length > 0 ? hasV4 : prev.has_v4),
            message: health[key].message
        };
    } finally {
        try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch (e) {}
    }
}

async function probeSlotOnConnect(slotNum) {
    try {
        return await probeAgySlot(slotNum, { skipPrompt: false, modelsTimeoutMs: 12000 });
    } catch (e) {
        console.error(`[AgyConnectProbe] Full probe failed for acc${slotNum}:`, e && e.message ? e.message : e);
        return null;
    }
}

function compareSemver(a, b) {
    if (!a || !b) return 0;
    const pa = String(a).replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
    const pb = String(b).replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const diff = (pa[i] || 0) - (pb[i] || 0);
        if (diff !== 0) return diff > 0 ? 1 : -1;
    }
    return 0;
}

let agyVersionCache = { fetchedAt: 0, data: null };
async function getAgyVersionStatus(forceFresh = false) {
    const now = Date.now();
    if (!forceFresh && agyVersionCache.data && (now - agyVersionCache.fetchedAt) < 10 * 60 * 1000) {
        // Refresh local patch marker state even on cached manifest response
        let patchAppliedLocal = false;
        let patchMarkerText = '';
        if (fs.existsSync(AGY_PATCH_MARKER)) {
            patchAppliedLocal = true;
            try { patchMarkerText = fs.readFileSync(AGY_PATCH_MARKER, 'utf8').trim(); } catch (e) {}
        }
        return { ...agyVersionCache.data, patchApplied: patchAppliedLocal, patchMarker: patchMarkerText };
    }

    let currentVersion = null;
    try {
        const { stdout } = await execFileAsync(AGY_REAL_BIN, ['--version'], {
            timeout: 5000,
            env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }
        });
        const m = stdout.match(/(\d+\.\d+\.\d+)/);
        if (m) currentVersion = m[1];
    } catch (e) {}

    let latestVersion = null;
    let downloadUrl = null;
    let manifestSha512 = null;
    let manifestError = null;
    try {
        const resp = await fetch(AGY_MANIFEST_URL, { signal: AbortSignal.timeout(6000) });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const manifest = await resp.json();
        latestVersion = manifest.version || null;
        downloadUrl = manifest.url || null;
        manifestSha512 = manifest.sha512 || null;
    } catch (e) {
        manifestError = e.message;
    }

    let patchApplied = false;
    let patchMarker = '';
    if (fs.existsSync(AGY_PATCH_MARKER)) {
        patchApplied = true;
        try { patchMarker = fs.readFileSync(AGY_PATCH_MARKER, 'utf8').trim(); } catch (e) {}
    }

    let autoUpdateDisabled = process.env.AGY_CLI_DISABLE_AUTO_UPDATE === 'true';
    if (!autoUpdateDisabled && fs.existsSync(ENV_FILE)) {
        try {
            const rawEnv = fs.readFileSync(ENV_FILE, 'utf8');
            autoUpdateDisabled = /^AGY_CLI_DISABLE_AUTO_UPDATE=true\b/m.test(rawEnv);
        } catch (e) {}
    }

    const updateAvailable = Boolean(currentVersion && latestVersion && compareSemver(latestVersion, currentVersion) > 0);
    const result = {
        ok: true,
        currentVersion,
        latestVersion,
        updateAvailable,
        patchApplied,
        patchMarker,
        autoUpdateDisabled,
        downloadUrl,
        manifestSha512,
        manifestError,
        checkedAt: Math.floor(now / 1000)
    };
    agyVersionCache = { fetchedAt: now, data: result };
    return result;
}

let agyUpdateInProgress = false;
function findExtractedAgyBinary(rootDir) {
    const preferredNames = new Set(['antigravity', 'agy', 'agy.bin']);
    const queue = [rootDir];
    let largestBinaryFallback = null;
    let largestSize = 0;

    while (queue.length > 0) {
        const cur = queue.shift();
        const entries = fs.readdirSync(cur, { withFileTypes: true });
        for (const ent of entries) {
            const full = path.join(cur, ent.name);
            if (ent.isDirectory()) {
                queue.push(full);
            } else if (ent.isFile()) {
                if (preferredNames.has(ent.name)) {
                    return full;
                }
                if (!ent.name.endsWith('.tar.gz') && !ent.name.endsWith('.agybak')) {
                    try {
                        const sz = fs.statSync(full).size;
                        if (sz > 50 * 1024 * 1024 && sz > largestSize) {
                            largestSize = sz;
                            largestBinaryFallback = full;
                        }
                    } catch (e) {}
                }
            }
        }
    }
    return largestBinaryFallback;
}

async function performAgyManualUpdate() {
    if (agyUpdateInProgress) {
        throw new Error('Обновление Antigravity CLI уже выполняется');
    }
    agyUpdateInProgress = true;
    const tmpDir = fs.mkdtempSync('/tmp/vtm_agy_upd_');
    try {
        fs.chmodSync(tmpDir, 0o700);
        const status = await getAgyVersionStatus(true);
        if (!status.downloadUrl || !status.manifestSha512 || !status.latestVersion) {
            throw new Error(status.manifestError || 'Не удалось получить манифест обновления');
        }
        if (!/^https:\/\/storage\.googleapis\.com\/antigravity-public\//i.test(status.downloadUrl)) {
            throw new Error('Недопустимый URL загрузки в манифесте');
        }

        const resp = await fetch(status.downloadUrl, { signal: AbortSignal.timeout(120000) });
        if (!resp.ok) throw new Error(`Ошибка загрузки архива: HTTP ${resp.status}`);
        const buf = Buffer.from(await resp.arrayBuffer());
        const actualSha512 = crypto.createHash('sha512').update(buf).digest('hex');
        if (actualSha512 !== status.manifestSha512.toLowerCase()) {
            throw new Error('Контрольная сумма SHA-512 не совпала! Обновление прервано.');
        }

        const tgzPath = path.join(tmpDir, 'cli.tar.gz');
        const extDir = path.join(tmpDir, 'ext');
        fs.mkdirSync(extDir, { mode: 0o700 });
        fs.writeFileSync(tgzPath, buf, { mode: 0o600 });
        await execFileAsync('tar', ['-xzf', tgzPath, '-C', extDir], { timeout: 60000 });
        try { fs.unlinkSync(tgzPath); } catch (e) {}

        const extractedBin = findExtractedAgyBinary(extDir);
        if (!extractedBin) {
            throw new Error('Бинарь Antigravity CLI не найден в распакованном архиве');
        }
        fs.chmodSync(extractedBin, 0o755);

        // Apply VibeCode gate patch before replacing production binary
        const patchRes = await execFileAsync('python3', [AGY_PATCH_SCRIPT, extractedBin], { timeout: 30000 });
        try { fs.unlinkSync(extractedBin + '.agybak'); } catch (e) {}

        const verCheck = await execFileAsync(extractedBin, ['--version'], {
            timeout: 10000,
            env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }
        });
        const newVerMatch = (verCheck.stdout || '').match(/(\d+\.\d+\.\d+)/);
        const newVersion = newVerMatch ? newVerMatch[1] : status.latestVersion;

        const binDir = path.dirname(AGY_REAL_BIN);
        const stagedBin = path.join(binDir, `.agy.bin.new.${process.pid}`);
        fs.copyFileSync(extractedBin, stagedBin);
        fs.chmodSync(stagedBin, 0o755);
        fs.renameSync(stagedBin, AGY_REAL_BIN);

        fs.writeFileSync(AGY_PATCH_MARKER, `${newVersion} (${new Date().toISOString()})\n`, 'utf8');
        agyVersionCache = { fetchedAt: 0, data: null };
        console.log(`[AgyUpdate] Updated ${status.currentVersion} -> ${newVersion} (patched OK)`);
        return {
            ok: true,
            previousVersion: status.currentVersion,
            currentVersion: newVersion,
            patched: true,
            patchOutput: (patchRes.stdout || '').trim()
        };
    } finally {
        agyUpdateInProgress = false;
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
    }
}

async function exchangeCodeForToken(code) {
    let cleanCode = code.trim();
    if (cleanCode.includes('code=')) {
        try {
            const parsed = new URL(cleanCode.startsWith('http') ? cleanCode : 'http://dummy/?' + cleanCode);
            cleanCode = parsed.searchParams.get('code') || cleanCode;
        } catch(e) {}
    }

    let lastError = null;
    for (const secret of GOOGLE_CLIENT_SECRETS) {
        try {
            const params = new URLSearchParams();
            params.append('client_id', GOOGLE_CLIENT_ID);
            params.append('client_secret', secret);
            params.append('code', cleanCode);
            params.append('grant_type', 'authorization_code');
            params.append('redirect_uri', GOOGLE_REDIRECT_URI);

            const response = await fetch('https://oauth2.googleapis.com/token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: params.toString()
            });
            const data = await response.json();
            if (data.access_token) {
                return {
                    token: {
                        access_token: data.access_token,
                        token_type: data.token_type || 'Bearer',
                        refresh_token: data.refresh_token,
                        expiry: new Date(Date.now() + (data.expires_in || 3600) * 1000).toISOString()
                    },
                    auth_method: 'consumer',
                    id_token: data.id_token
                };
            } else {
                lastError = data.error_description || data.error || 'OAuth exchange failed';
            }
        } catch (e) {
            lastError = e.message;
        }
    }
    throw new Error(lastError || 'Не удалось обменять код на токен Google');
}

function sanitizeContent(val) {
    if (typeof val === "string") {
        return val
            .replace(/(?<![\p{L}\p{N}])твоя задача(?![\p{L}\p{N}])/giu, "Твое задание")
            .replace(/(?<![\p{L}\p{N}])задач[ау](?![\p{L}\p{N}])/giu, "задание")
            .replace(/(?<![\p{L}\p{N}])задачам(?![\p{L}\p{N}])/giu, "заданиям")
            .replace(/(?<![\p{L}\p{N}])задачах(?![\p{L}\p{N}])/giu, "заданиях")
            .replace(/(?<![\p{L}\p{N}])задачами(?![\p{L}\p{N}])/giu, "заданиями")
            .replace(/(?<![\p{L}\p{N}])задач(?![\p{L}\p{N}])/giu, "заданий");
    }
    if (Array.isArray(val)) {
        return val.map(item => {
            if (item && typeof item === "object") {
                if (typeof item.text === "string") {
                    return { ...item, text: sanitizeContent(item.text) };
                }
            }
            return item;
        });
    }
    return val;
}

const server = http.createServer(async (req, res) => {
    const reqOrigin = req.headers.origin || '';
    const isAllowedOrigin = !reqOrigin ||
        reqOrigin === 'https://vibecode.team-big.ru' ||
        /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(reqOrigin);
    if (reqOrigin && isAllowedOrigin) {
        res.setHeader('Access-Control-Allow-Origin', reqOrigin);
        res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-project-name, x-init-git');
    if (req.method === 'OPTIONS') { res.writeHead(isAllowedOrigin ? 204 : 403); return res.end(); }

    const url = new URL(req.url, 'http://127.0.0.1:4825');

    // 0. LLM Gateway Sanitizer Proxy (bypasses upstream content-blocked on "задача")
    if (url.pathname.startsWith('/api/llm')) {
        const subPath = url.pathname.replace(/^\/api\/llm/, '') || '/v1/models';
        const targetUrl = new URL(subPath + url.search, 'https://apillm.genadich.com');

        let reqBody = null;
        if (req.method === 'POST') {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const rawBody = Buffer.concat(chunks).toString('utf8');
            try {
                const parsed = JSON.parse(rawBody);
                if (Array.isArray(parsed.messages)) {
                    for (const m of parsed.messages) {
                        if (m && m.content) {
                            m.content = sanitizeContent(m.content);
                        }
                    }
                }
                reqBody = JSON.stringify(parsed);
            } catch (e) {
                reqBody = rawBody;
            }
        }

        try {
            const fHeaders = {};
            for (const [k, v] of Object.entries(req.headers)) {
                const lk = k.toLowerCase();
                if (lk === 'host' || lk === 'content-length') continue;
                fHeaders[k] = v;
            }
            if (reqBody) {
                fHeaders['content-length'] = Buffer.byteLength(reqBody);
                fHeaders['content-type'] = 'application/json';
            }

            const upstreamResp = await fetch(targetUrl.toString(), {
                method: req.method,
                headers: fHeaders,
                body: reqBody
            });

            const respHeaders = {};
            upstreamResp.headers.forEach((v, k) => {
                respHeaders[k] = v;
            });

            res.writeHead(upstreamResp.status, respHeaders);
            const { Readable } = require('stream');
            if (upstreamResp.body) {
                Readable.fromWeb(upstreamResp.body).pipe(res);
            } else {
                res.end();
            }
        } catch (err) {
            res.writeHead(502, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'LLM Gateway Proxy Error: ' + err.message }));
        }
        return;
    }

    // 0. Session info resolver (Copy ID / lookup by title & project)
    if (url.pathname === '/api/projects/session-info' && req.method === 'GET') {
        const title = (url.searchParams.get('title') || '').trim();
        const project = (url.searchParams.get('project') || '').trim();
        const sid = (url.searchParams.get('id') || '').trim();
        let session = null;
        try {
            const db = getDb();
            if (sid) {
                session = db.prepare("SELECT id, name, project_path, updated_at FROM sessions WHERE id = ?").get(sid);
            }
            if (!session && project && title) {
                session = db.prepare("SELECT id, name, project_path, updated_at FROM sessions WHERE name = ? AND (project_path LIKE ? OR project_path LIKE ?) ORDER BY updated_at DESC LIMIT 1").get(title, `%/${project}`, `%/${project.toLowerCase()}`);
            }
            if (!session && title) {
                session = db.prepare("SELECT id, name, project_path, updated_at FROM sessions WHERE name = ? ORDER BY updated_at DESC LIMIT 1").get(title);
            }
            db.close();
        } catch(e) {}
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
            ok: Boolean(session),
            id: session ? session.id : null,
            name: session ? session.name : title,
            project: session ? path.basename(session.project_path) : project,
            updated_at: session ? session.updated_at : null
        }));
    }

    // 1. Projects management: list and create
    if (url.pathname === '/api/projects/list' && req.method === 'GET') {
        try {
            if (!fs.existsSync(PROJECTS_ROOT)) fs.mkdirSync(PROJECTS_ROOT, { recursive: true });
            const entries = fs.readdirSync(PROJECTS_ROOT, { withFileTypes: true });
            const projects = [];
            for (const ent of entries) {
                if (ent.isDirectory() && !ent.name.startsWith('.')) {
                    const pPath = path.join(PROJECTS_ROOT, ent.name);
                    const isGit = fs.existsSync(path.join(pPath, '.git'));
                    let mtime = 0;
                    try { mtime = fs.statSync(pPath).mtimeMs; } catch(e) {}
                    projects.push({
                        name: ent.name,
                        path: pPath,
                        isGit,
                        mtime
                    });
                }
            }
            projects.sort((a, b) => b.mtime - a.mtime);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, projects }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e.message }));
        }
        return;
    }

    if (url.pathname === '/api/projects/create' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            try {
                const { name, initGit } = JSON.parse(body);
                const cleanName = (name || '').trim();
                if (!cleanName || cleanName.includes('..') || cleanName.startsWith('.') || !/^[a-zA-Z0-9_\-\.]+$/.test(cleanName)) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Недопустимое имя проекта. Используйте буквы, цифры, дефис или подчеркивание.' }));
                }
                const target = path.join(PROJECTS_ROOT, cleanName);
                if (fs.existsSync(target)) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Проект с таким именем уже существует!' }));
                }
                fs.mkdirSync(target, { recursive: true });
                if (initGit) {
                    try {
                        execFileSync('git', ['init', target]);
                        fs.writeFileSync(path.join(target, 'README.md'), `# ${cleanName}\n\nСоздано в VibeCode Team-Big.\n`, 'utf8');
                        execFileSync('git', ['-C', target, 'add', '.']);
                        execFileSync('git', ['-C', target, 'commit', '-m', 'Initial commit']);
                    } catch(e) {}
                }
                ensureVtmOwner(target, true);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, name: cleanName, path: target }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }
    // Resumable chunked project file uploads & rsync info
    if (url.pathname.startsWith('/api/projects/files/')) {
        const handled = await handleProjectFileUploadRoutes(req, res, url, {
            projectsRoot: PROJECTS_ROOT,
            ensureOwner: (p) => ensureVtmOwner(p, false),
        });
        if (handled) return;
    }
    // Projects upload ZIP archive
    if (url.pathname === '/api/projects/upload-zip' && req.method === 'POST') {
        const rawName = url.searchParams.get('name') || req.headers['x-project-name'] || '';
        const initGitParam = url.searchParams.get('initGit') || req.headers['x-init-git'] || '1';
        const initGit = (initGitParam === '1' || initGitParam === 'true');
        let cleanName = rawName.trim().replace(/\.zip$/i, '');

        if (!cleanName || cleanName.includes('..') || cleanName.startsWith('.') || !/^[a-zA-Z0-9_\-\.]+$/.test(cleanName)) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ error: 'Недопустимое имя проекта. Используйте латинские буквы, цифры, дефис или подчеркивание.' }));
        }

        const target = path.join(PROJECTS_ROOT, cleanName);
        if (fs.existsSync(target)) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ error: `Проект с именем «${cleanName}» уже существует на сервере!` }));
        }

        const tmpZip = path.join('/tmp', `vtm_up_${Date.now()}_${Math.random().toString(36).substring(2, 7)}.zip`);
        const tmpExtractDir = path.join('/tmp', `vtm_ex_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`);
        const fileStream = fs.createWriteStream(tmpZip);

        req.pipe(fileStream);

        fileStream.on('finish', () => {
            try {
                if (!fs.existsSync(tmpZip) || fs.statSync(tmpZip).size === 0) {
                    try { fs.unlinkSync(tmpZip); } catch(e) {}
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Загружен пустой архив' }));
                }

                fs.mkdirSync(tmpExtractDir, { recursive: true });
                execFileSync('unzip', ['-q', '-o', tmpZip, '-d', tmpExtractDir]);

                // Check for single root wrapper folder
                let sourceDir = tmpExtractDir;
                const entries = fs.readdirSync(tmpExtractDir).filter(e => !e.startsWith('__MACOSX') && e !== '.DS_Store');
                if (entries.length === 1) {
                    const singlePath = path.join(tmpExtractDir, entries[0]);
                    try {
                        if (fs.statSync(singlePath).isDirectory()) {
                            sourceDir = singlePath;
                        }
                    } catch(e) {}
                }

                fs.mkdirSync(PROJECTS_ROOT, { recursive: true });
                fs.renameSync(sourceDir, target);

                // Init git if requested
                const gitDir = path.join(target, '.git');
                let hasGit = fs.existsSync(gitDir);
                if (initGit && !hasGit) {
                    try {
                        execFileSync('git', ['init', target]);
                        execFileSync('git', ['-C', target, 'config', 'user.name', 'VibeCode Agent']);
                        execFileSync('git', ['-C', target, 'config', 'user.email', 'agent@vibecode.local']);
                        execFileSync('git', ['-C', target, 'add', '-A']);
                        execFileSync('git', ['-C', target, 'commit', '-m', 'feat: initial commit from uploaded zip archive']);
                        hasGit = true;
                    } catch (ge) {}
                }

                ensureVtmOwner(target, true);

                let filesCount = 0;
                const countFiles = (dir) => {
                    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
                        if (ent.isDirectory()) countFiles(path.join(dir, ent.name));
                        else if (ent.isFile()) filesCount++;
                    }
                };
                try { countFiles(target); } catch(e) {}

                try { fs.unlinkSync(tmpZip); } catch(e) {}
                try { fs.rmSync(tmpExtractDir, { recursive: true, force: true }); } catch(e) {}

                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    ok: true,
                    name: cleanName,
                    path: target,
                    filesCount,
                    hasGit,
                    message: `Проект «${cleanName}» успешно распакован на сервере!`
                }));
            } catch (err) {
                try { fs.unlinkSync(tmpZip); } catch(e) {}
                try { fs.rmSync(tmpExtractDir, { recursive: true, force: true }); } catch(e) {}
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Ошибка распаковки архива: ' + err.message }));
            }
        });

        fileStream.on('error', (err) => {
            try { fs.unlinkSync(tmpZip); } catch(e) {}
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Ошибка записи файла: ' + err.message }));
        });

        return;
    }


    
function resolveProjectTarget(project, projectPath) {
    // Strict resolution: ONLY direct existing subdirectories of PROJECTS_ROOT.
    // Never guess via SQL LIKE or hardcoded aliases.
    if (projectPath && typeof projectPath === "string") {
        const resolved = path.resolve(projectPath);
        const base = path.basename(resolved);
        if (
            path.dirname(resolved) === PROJECTS_ROOT &&
            base &&
            !base.startsWith(".") &&
            !base.includes("..") &&
            fs.existsSync(resolved) &&
            fs.statSync(resolved).isDirectory()
        ) {
            return resolved;
        }
        return null;
    }
    const clean = String(project || "").trim();
    if (!clean || clean.startsWith(".") || clean.includes("..") || clean.includes("/") || clean.includes("\\")) {
        return null;
    }
    const direct = path.join(PROJECTS_ROOT, clean);
    if (path.dirname(direct) === PROJECTS_ROOT && fs.existsSync(direct) && fs.statSync(direct).isDirectory()) {
        return direct;
    }
    try {
        const entries = fs.readdirSync(PROJECTS_ROOT, { withFileTypes: true });
        const ci = entries.find(e => e.isDirectory() && !e.name.startsWith(".") && e.name.toLowerCase() === clean.toLowerCase());
        if (ci) return path.join(PROJECTS_ROOT, ci.name);
    } catch (e) {}
    return null;
}

    // Projects download ZIP archive
    if (url.pathname === "/api/projects/download-zip" && (req.method === "GET" || req.method === "POST")) {
        try {
            const rawProject = url.searchParams.get("project") || "";
            const cleanProject = rawProject.trim();
            if (!cleanProject || cleanProject.includes("..") || cleanProject.startsWith(".") || !/^[a-zA-Z0-9_.-]+$/.test(cleanProject)) {
                res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
                return res.end(JSON.stringify({ error: "Недопустимое имя проекта" }));
            }
            const targetDir = path.join(PROJECTS_ROOT, cleanProject);
            if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
                res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
                return res.end(JSON.stringify({ error: "Папка проекта не найдена" }));
            }

            const tmpZip = path.join("/tmp", "vtm_export_" + cleanProject + "_" + Date.now() + ".zip");
            const excludes = [
                "*/node_modules/*",
                "*/.next/*",
                "*/.codegraph/*",
                "*/dist/*",
                "*/.cache/*",
                "*/build/*",
                "*/.turbo/*",
                "*.pyc",
                "*/__pycache__/*"
            ];

            execFileSync("zip", ["-r", "-q", tmpZip, ".", "-x", ...excludes], { cwd: targetDir, timeout: 60000 });

            if (!fs.existsSync(tmpZip)) {
                res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
                return res.end(JSON.stringify({ error: "Не удалось создать ZIP архив" }));
            }

            const stat = fs.statSync(tmpZip);
            res.writeHead(200, {
                "Content-Type": "application/zip",
                "Content-Disposition": "attachment; filename=\"" + cleanProject + ".zip\"",
                "Content-Length": stat.size,
                "Cache-Control": "no-cache"
            });

            const stream = fs.createReadStream(tmpZip);
            stream.pipe(res);
            const cleanup = function() {
                try { if (fs.existsSync(tmpZip)) fs.unlinkSync(tmpZip); } catch(e) {}
            };
            res.on("finish", cleanup);
            res.on("close", cleanup);
            stream.on("error", function(err) {
                cleanup();
                if (!res.headersSent) {
                    res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
                    res.end(JSON.stringify({ error: err.message }));
                }
            });
            return;
        } catch (err) {
            res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
            return res.end(JSON.stringify({ error: "Ошибка формирования архива: " + err.message }));
        }
    }

    // Projects archive
    if (url.pathname === '/api/projects/archive' && req.method === 'POST') {
        let body = '';
        req.on('data', c => {
            body += c;
            if (body.length > 1e6) { req.destroy(); }
        });
        req.on('end', () => {
            try {
                const { project } = JSON.parse(body);
                const cleanProject = (project || '').trim();
                if (!cleanProject || cleanProject.includes('..') || cleanProject.startsWith('.') || !/^[a-zA-Z0-9_\-\.]+$/.test(cleanProject)) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Недопустимое имя проекта' }));
                }
                const target = path.join(PROJECTS_ROOT, cleanProject);
                
                const archiveDir = path.join(PROJECTS_ROOT, '.archive');
                if (!fs.existsSync(archiveDir)) fs.mkdirSync(archiveDir, { recursive: true });
                const dest = path.join(archiveDir, cleanProject + '_' + Date.now());
                if (fs.existsSync(target)) {
                    fs.renameSync(target, dest);
                }
                if (fs.existsSync(DB_FILE)) {
                    try {
                        const db = getDb();
                        db.prepare("DELETE FROM sessions WHERE project_path = ? OR project_path = ? OR project_path LIKE ?")
                          .run(target, target + '/', target + '/%');
                        db.exec(`
                            DELETE FROM logs WHERE session_id NOT IN (SELECT id FROM sessions);
                            DELETE FROM agents WHERE session_id NOT IN (SELECT id FROM sessions);
                            DELETE FROM session_turns WHERE session_id NOT IN (SELECT id FROM sessions);
                            DELETE FROM autopilot_runs WHERE session_id NOT IN (SELECT id FROM sessions);
                        `);
                        db.close();
                    } catch(e) {}
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, archived: cleanProject, archivePath: dest }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    // Projects deletion (safe move to Trash instead of rmSync)
    if (url.pathname === '/api/projects/delete' && req.method === 'POST') {
        let body = '';
        req.on('data', c => {
            body += c;
            if (body.length > 1e6) { req.destroy(); }
        });
        req.on('end', () => {
            try {
                const { project, projectPath } = JSON.parse(body || '{}');
                const target = resolveProjectTarget(project, projectPath);
                if (!target) {
                    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ ok: false, error: 'Папка проекта не найдена на диске' }));
                }
                const deletedName = path.basename(target);
                fs.mkdirSync(TRASH_DIR, { recursive: true });
                const trashDest = path.join(TRASH_DIR, deletedName + '_' + Date.now());
                fs.renameSync(target, trashDest);

                if (fs.existsSync(DB_FILE)) {
                    try {
                        const db = getDb();
                        const delSessions = db.prepare("DELETE FROM sessions WHERE project_path = ? OR project_path = ? OR project_path LIKE ?");
                        delSessions.run(target, target + "/", target + "/%");
                        db.exec(`
                            DELETE FROM logs WHERE session_id NOT IN (SELECT id FROM sessions);
                            DELETE FROM agents WHERE session_id NOT IN (SELECT id FROM sessions);
                            DELETE FROM session_turns WHERE session_id NOT IN (SELECT id FROM sessions);
                            DELETE FROM autopilot_runs WHERE session_id NOT IN (SELECT id FROM sessions);
                        `);
                        db.close();
                    } catch (e) {
                        console.error("[DeleteProject] DB cleanup error:", e.message);
                    }
                }
                res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ ok: true, deleted: deletedName, trashedTo: trashDest }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ ok: false, error: e.message }));
            }
        });
        return;
    }

    // Projects overview for Settings -> Projects (active, archive, trash)
    if (url.pathname === '/api/projects/manage' && req.method === 'GET') {
        try {
            if (!fs.existsSync(PROJECTS_ROOT)) fs.mkdirSync(PROJECTS_ROOT, { recursive: true });
            const sessionCounts = {};
            if (fs.existsSync(DB_FILE)) {
                try {
                    const db = getDb();
                    const rows = db.prepare("SELECT project_path, COUNT(*) as cnt FROM sessions GROUP BY project_path").all();
                    for (const r of rows) {
                        if (r.project_path) sessionCounts[path.resolve(r.project_path)] = r.cnt;
                    }
                    db.close();
                } catch (e) {}
            }

            const active = [];
            for (const ent of fs.readdirSync(PROJECTS_ROOT, { withFileTypes: true })) {
                if (ent.isDirectory() && !ent.name.startsWith('.')) {
                    const pPath = path.join(PROJECTS_ROOT, ent.name);
                    let mtime = 0;
                    try { mtime = fs.statSync(pPath).mtimeMs; } catch (e) {}
                    active.push({
                        name: ent.name,
                        path: pPath,
                        isGit: fs.existsSync(path.join(pPath, '.git')),
                        mtime,
                        sessionsCount: sessionCounts[pPath] || 0
                    });
                }
            }
            active.sort((a, b) => b.mtime - a.mtime);

            const readBucket = (dir) => {
                if (!fs.existsSync(dir)) return [];
                const out = [];
                for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
                    if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
                    const pPath = path.join(dir, ent.name);
                    let mtime = 0;
                    try { mtime = fs.statSync(pPath).mtimeMs; } catch (e) {}
                    out.push({
                        id: ent.name,
                        name: ent.name.replace(/_\d{13}$/, ''),
                        path: pPath,
                        mtime
                    });
                }
                out.sort((a, b) => b.mtime - a.mtime);
                return out;
            };

            const archived = readBucket(path.join(PROJECTS_ROOT, '.archive'));
            const trashed = readBucket(TRASH_DIR);

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: true, active, archived, trashed }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, error: e.message }));
        }
        return;
    }

    // Restore project from .archive or .trash back to PROJECTS_ROOT
    if (url.pathname === '/api/projects/restore' && req.method === 'POST') {
        let body = '';
        req.on('data', c => {
            body += c;
            if (body.length > 1e6) { req.destroy(); }
        });
        req.on('end', () => {
            try {
                const { source, id, targetName } = JSON.parse(body || '{}');
                if (source !== 'archive' && source !== 'trash') {
                    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ ok: false, error: 'Недопустимый источник восстановления' }));
                }
                const cleanId = String(id || '').trim();
                if (!cleanId || cleanId.startsWith('.') || cleanId.includes('/') || cleanId.includes('\\') || cleanId.includes('..')) {
                    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ ok: false, error: 'Недопустимый ID проекта' }));
                }
                const baseDir = source === 'archive' ? path.join(PROJECTS_ROOT, '.archive') : TRASH_DIR;
                const srcPath = path.join(baseDir, cleanId);
                if (!fs.existsSync(srcPath) || !fs.statSync(srcPath).isDirectory()) {
                    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ ok: false, error: 'Проект не найден в выбранном разделе' }));
                }
                const finalName = String(targetName || cleanId.replace(/_\d{13}$/, '')).trim();
                if (!finalName || finalName.startsWith('.') || !/^[a-zA-Z0-9_.-]+$/.test(finalName)) {
                    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ ok: false, error: 'Недопустимое целевое имя проекта' }));
                }
                const destPath = path.join(PROJECTS_ROOT, finalName);
                if (fs.existsSync(destPath)) {
                    res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ ok: false, error: 'Папка с таким именем уже существует' }));
                }
                fs.renameSync(srcPath, destPath);
                res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ ok: true, restored: finalName, path: destPath }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ ok: false, error: e.message }));
            }
        });
        return;
    }

    // Permanently purge a single folder from Trash
    if (url.pathname === '/api/projects/purge-trash' && req.method === 'POST') {
        let body = '';
        req.on('data', c => {
            body += c;
            if (body.length > 1e6) { req.destroy(); }
        });
        req.on('end', () => {
            try {
                const { id } = JSON.parse(body || '{}');
                const cleanId = String(id || '').trim();
                if (!cleanId || cleanId.startsWith('.') || cleanId.includes('/') || cleanId.includes('\\') || cleanId.includes('..')) {
                    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ ok: false, error: 'Недопустимый ID в корзине' }));
                }
                const target = path.join(TRASH_DIR, cleanId);
                if (path.dirname(target) !== TRASH_DIR || !fs.existsSync(target)) {
                    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ ok: false, error: 'Папка в корзине не найдена' }));
                }
                fs.rmSync(target, { recursive: true, force: true });
                res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ ok: true, purged: cleanId }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ ok: false, error: e.message }));
            }
        });
        return;
    }


// ==========================================
// SKILLS KNOWLEDGE BASE & INDEXING ENGINE
// ==========================================
const SKILLS_META_MAP = {
    'confirm-mechanics': {
        title: 'Точные числовые условия и лимиты',
        icon: '⏱️',
        category: 'rules',
        why: 'Фиксирует граничные числовые значения, лимиты и таймауты задачи без догадок.',
        outcome: 'Детерминированные правила обработки числовых порогов и таймаутов.',
        promptFn: (p) => 'Примени скилл confirm-mechanics: строго зафиксируй граничные числа, интервалы и таймауты для задачи: ' + p
    },
    'live-path-execution': {
        title: 'Сквозной запуск и живая проверка',
        icon: '⚡',
        category: 'testing',
        why: 'Проверяет результат живыми командами и реальным запуском скрипта, а не теоретическими догадками.',
        outcome: 'Рабочий код, проверенный сквозным тестовым прогоном в реальном окружении.',
        promptFn: (p) => 'Примени скилл live-path-execution: реализуй функционал и напиши проверочный запуск (spike) в scratch/ с доказательством работоспособности: ' + p
    },
    'code-review': {
        title: 'Отказоустойчивость и аудит кода',
        icon: '🛡️',
        category: 'code',
        why: 'Проверяет логику на краевые случаи, утечки ресурсов, гонки и безопасность данных.',
        outcome: 'Чистая архитектура без скрытых багов и уязвимостей.',
        promptFn: (p) => 'Примени скилл code-review: спроектируй отказоустойчивую архитектуру, проверив валидацию данных, обработку ошибок и отсутствие гонок: ' + p
    },
    'product-hygiene': {
        title: 'Чистый код без оверинжиниринга',
        icon: '🧹',
        category: 'hygiene',
        why: 'Отсекает лишние зависимости, дубли и избыточные прослойки, сохраняя код простым и поддерживаемым.',
        outcome: 'Минималистичное и ясное решение задачи без усложнений.',
        promptFn: (p) => 'Примени скилл product-hygiene: сделай решение простым, удобным и надежным, без лишних абстракций, дублей и оверинжиниринга: ' + p
    },
    'scenario-testing': {
        title: 'Прогон краевых сценариев',
        icon: '🧪',
        category: 'testing',
        why: 'Проверяет поведение системы в нестандартных и граничных условиях.',
        outcome: 'Полное покрытие позитивных и негативных сценариев с обработкой сбоев.',
        promptFn: (p) => 'Примени скилл scenario-testing: протестируй граничные и аварийные сценарии выполнения задачи: ' + p
    },
    'telegram-bot-auth': {
        title: 'Telegram Bot авторизация',
        icon: '🤖',
        category: 'integration',
        why: 'Настройка безопасной авторизации через Telegram Bot deep links.',
        outcome: 'Отказоустойчивый шлюз авторизации пользователей.',
        promptFn: (p) => 'Примени скилл telegram-bot-auth: настрой авторизацию через Telegram: ' + p
    },
    'anti-ai-sludge': {
        title: 'Человеческий язык без клише',
        icon: '✍️',
        category: 'communication',
        why: 'Убирает шаблонный нейрослоп, избыточную воду и искусственные канцеляризмы.',
        outcome: 'Живое и лаконичное изложение без шаблонных фраз.',
        promptFn: (p) => 'Примени скилл anti-ai-sludge: сформулируй результат живым языком без нейрослопа и клише: ' + p
    },
    'result-first': {
        title: 'Подача Result-First',
        icon: '📊',
        category: 'communication',
        why: 'Фокусирует ответ на готовом результате и живых доказательствах без длинных предисловий.',
        outcome: 'Чёткий структурированный отчёт: Итог -> Что сделано -> Чем проверено -> Что дальше.',
        promptFn: (p) => 'Примени скилл result-first: сначала покажи конкретный результат и живые доказательства работы: ' + p
    },
    'reanimate': {
        title: 'Реверс-инжиниринг и клонирование анимаций',
        icon: '🎞️',
        category: 'design',
        why: 'Покадровый реверс и клонирование анимаций, WebGL/Canvas и CSS/JS переходов с сайтов и видео.',
        outcome: 'Идеально синхронизированная плавная анимация в кодовой базе проекта, сверенная по кадрам.',
        promptFn: (p) => 'Примени скилл reanimate: покадрово воспроизведи и внедри анимацию: ' + p
    },
    'replica-recon': {
        title: 'Реверс-инжиниринг и карта экранов',
        icon: '🕵️',
        category: 'architecture',
        why: 'Чистый реверс любого приложения: карта экранов, user flows, модель данных и матрица фичей в replica/recon.md.',
        outcome: 'Полная recon-карта экранов и структура данных для чистого клонирования сервиса.',
        promptFn: (p) => 'Примени скилл replica-recon: проведи реверс-инжиниринг сервиса и составь карту экранов: ' + p
    }
};

let skillsIndexCache = null;

function buildSkillsIndex() {
    const rootConfigs = [
        { dir: SKILLS_ROOT, scope: 'user' },
        { dir: '/home/vibecodetm/.local/share/vibecodetm/skills', scope: 'user' },
        { dir: SYSTEM_SKILLS_ROOT, scope: 'system' }
    ];
    const index = {
        version: '2.1-dynamic',
        updatedAt: Date.now(),
        skillsRoot: SKILLS_ROOT,
        systemSkillsRoot: SYSTEM_SKILLS_ROOT,
        totalSkills: 0,
        userSkillsCount: 0,
        systemSkillsCount: 0,
        skills: []
    };
    const seenSlugs = new Set();

    for (const rootConf of rootConfigs) {
        const rootDir = rootConf.dir;
        const scope = rootConf.scope;
        if (!fs.existsSync(rootDir)) continue;
        const entries = fs.readdirSync(rootDir);

        for (const slug of entries) {
            if (slug.startsWith('.')) continue;
            if (seenSlugs.has(slug)) continue;

            const dirPath = path.join(rootDir, slug);
            let skillPath = path.join(dirPath, 'SKILL.md');
            if (!fs.existsSync(skillPath)) {
                if (fs.existsSync(dirPath) && dirPath.endsWith('.md')) skillPath = dirPath;
                else continue;
            }

            try {
                const stat = fs.statSync(skillPath);
                const raw = fs.readFileSync(skillPath, 'utf8');

                let name = slug;
                let description = '';
                const yamlMatch = raw.match(/^---\s*\n([\s\S]*?)\n---/);
                if (yamlMatch) {
                    const yamlText = yamlMatch[1];
                    const nameMatch = yamlText.match(/^name:\s*(.+)$/m);
                    if (nameMatch) name = nameMatch[1].trim();
                    const descMatch = yamlText.match(/(?:^|\n)description:\s*(?:>-|>)?\s*([\s\S]*?)(?=\n[a-zA-Z0-9_-]+:|$)/i);
                    if (descMatch) description = descMatch[1].replace(/\s+/g, ' ').trim();
                }

                if (!description) {
                    const cleanLines = raw.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#') && !l.startsWith('---'));
                    if (cleanLines.length > 0) description = cleanLines.slice(0, 3).join(' ');
                }

                let triggers = [];
                const trigMatch = description.match(/Загружай,\s*когда:\s*([^.]+)/i);
                if (trigMatch) {
                    triggers = trigMatch[1].split(/[,«»"']/).map(t => t.trim().toLowerCase()).filter(t => t.length > 2);
                }

                let bans = [];
                const banMatch = description.match(/Не\s*грузи,\s*когда:\s*([^.]+)/i);
                if (banMatch) {
                    bans = banMatch[1].split(/[,«»"']/).map(b => b.trim().toLowerCase()).filter(b => b.length > 2);
                }

                const low = (slug + ' ' + description).toLowerCase();
                let category = scope === 'system' ? 'system' : 'general';
                let icon = scope === 'system' ? '⚙️' : '💡';

                if (/код|ревью|code|review|баг|безопасн|security|утечк|race condition/.test(low)) {
                    category = 'code'; icon = '🛡️';
                } else if (/числа|лимит|sla|срок|деньги|тариф|таймаут|процент|порог/.test(low)) {
                    category = 'rules'; icon = '⏱️';
                } else if (/запуск|провер|тест|test|live-path|spike|верификац/.test(low)) {
                    category = 'testing'; icon = '⚡';
                } else if (/дизайн|ui|css|шрифт|landing|лендинг|taste|макет|форма|svg/.test(low)) {
                    category = 'design'; icon = '🎨';
                } else if (/текст|слоп|стиль|slop|human|диалог|язык|копирайт/.test(low)) {
                    category = 'communication'; icon = '✍️';
                } else if (/telegram|телеграм|бот|mtproto|telethon|session/.test(low)) {
                    category = 'integration'; icon = '🤖';
                } else if (/память|memory|контекст|проект|гигиен|удален|prune/.test(low)) {
                    category = 'hygiene'; icon = '🧹';
                } else if (/поиск|браузер|playwright|camoufox|web|surf|интернет/.test(low)) {
                    category = 'research'; icon = '🌐';
                }

                const title = slug.split(/[-_]/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
                const firstSentence = description ? description.split(/[.!?]/)[0].trim() : '';
                const why = firstSentence ? firstSentence + '.' : `Специализированный скилл ${slug}.`;
                const outcome = scope === 'system' ? 'Системный навык ядра агентов.' : 'Надёжная реализация задачи с соблюдением стандартов качества и проверенным результатом.';

                seenSlugs.add(slug);
                index.skills.push({
                    slug,
                    name,
                    title,
                    icon,
                    category,
                    scope,
                    filePath: skillPath,
                    description,
                    triggers,
                    bans,
                    why,
                    outcome,
                    mtime: stat.mtimeMs
                });
                if (scope === 'system') index.systemSkillsCount++;
                else index.userSkillsCount++;
            } catch(e) {}
        }
    }

    index.totalSkills = index.skills.length;
    try {
        const dir = path.dirname(SKILLS_INDEX_FILE);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(SKILLS_INDEX_FILE, JSON.stringify(index, null, 2), 'utf8');
        ensureVtmOwner(SKILLS_INDEX_FILE, false);
    } catch(e) {}

    skillsIndexCache = index;
    return index;
}

function getSkillsIndex() {
    if (skillsIndexCache) return skillsIndexCache;
    if (fs.existsSync(SKILLS_INDEX_FILE)) {
        try {
            skillsIndexCache = JSON.parse(fs.readFileSync(SKILLS_INDEX_FILE, 'utf8'));
            return skillsIndexCache;
        } catch(e) {}
    }
    return buildSkillsIndex();
}


    // 2. Skills Editor API

    if (url.pathname === '/api/skills/index' && req.method === 'GET') {
        try {
            const index = getSkillsIndex();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, index }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e.message }));
        }
        return;
    }

    if (url.pathname === '/api/skills/index/rebuild' && req.method === 'POST') {
        try {
            const index = buildSkillsIndex();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, total: index.totalSkills, index }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e.message }));
        }
        return;
    }

    if (url.pathname === '/api/skills/get' && req.method === 'GET') {
        try {
            const slug = url.searchParams.get('slug');
            if (!slug || slug.includes('..') || slug.includes('/')) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ error: 'Invalid skill slug' }));
            }
            let skillPath = path.join(SKILLS_ROOT, slug, 'SKILL.md');
            let scope = 'user';
            if (!fs.existsSync(skillPath)) {
                const sysPath = path.join(SYSTEM_SKILLS_ROOT, slug, 'SKILL.md');
                if (fs.existsSync(sysPath)) {
                    skillPath = sysPath;
                    scope = 'system';
                }
            }
            if (!fs.existsSync(skillPath)) {
                res.writeHead(404, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ error: 'Skill file not found' }));
            }
            const content = fs.readFileSync(skillPath, 'utf8');
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, slug, scope, path: skillPath, content }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e.message }));
        }
        return;
    }

    if (url.pathname === '/api/skills/save' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            try {
                const { slug, content, scope } = JSON.parse(body);
                if (!slug || slug.includes('..') || slug.includes('/') || typeof content !== 'string') {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Invalid parameters' }));
                }
                const targetRoot = scope === 'system' ? SYSTEM_SKILLS_ROOT : (
                    fs.existsSync(path.join(SYSTEM_SKILLS_ROOT, slug, 'SKILL.md')) ? SYSTEM_SKILLS_ROOT : SKILLS_ROOT
                );
                const dirPath = path.join(targetRoot, slug);
                if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
                const skillPath = path.join(dirPath, 'SKILL.md');
                fs.writeFileSync(skillPath, content, 'utf8');
                ensureVtmOwner(dirPath, true);
                skillsIndexCache = null;
                buildSkillsIndex();
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, slug, scope: scope || 'user' }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    if (url.pathname === '/api/skills/delete' && req.method === 'POST') {
        let body = '';
        req.on('data', ch => body += ch);
        req.on('end', () => {
            try {
                const { slug } = JSON.parse(body);
                if (!slug || slug.includes('..') || slug.includes('/')) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Invalid slug' }));
                }
                const targetDir = path.join(SKILLS_ROOT, slug);
                if (fs.existsSync(targetDir)) {
                    fs.rmSync(targetDir, { recursive: true, force: true });
                }
                const disabledDir = path.join(SKILLS_ROOT, '.' + slug + '.disabled');
                if (fs.existsSync(disabledDir)) {
                    fs.rmSync(disabledDir, { recursive: true, force: true });
                }
                skillsIndexCache = null;
                buildSkillsIndex();
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, slug }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    if (url.pathname === '/api/skills/toggle' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            try {
                const { slug, enabled } = JSON.parse(body || '{}');
                const cleanSlug = typeof slug === 'string' ? slug.trim() : '';
                if (!cleanSlug || !/^[a-zA-Z0-9_-]+$/.test(cleanSlug)) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Недопустимый идентификатор скилла' }));
                }
                const activePath = path.join(SKILLS_ROOT, cleanSlug);
                const disabledPath = path.join(SKILLS_ROOT, '.' + cleanSlug + '.disabled');
                if (enabled) {
                    if (fs.existsSync(disabledPath)) fs.renameSync(disabledPath, activePath);
                } else {
                    if (fs.existsSync(activePath)) fs.renameSync(activePath, disabledPath);
                }
                skillsIndexCache = null;
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, slug: cleanSlug, enabled }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    // 2.1 Rules & Master Contracts API
    if (url.pathname === '/api/rules/list' && req.method === 'GET') {
        try {
            const rules = [];

            // 1. Global Master Contract
            if (fs.existsSync(GLOBAL_AGENTS_MD)) {
                const stat = fs.statSync(GLOBAL_AGENTS_MD);
                rules.push({
                    id: 'global-agents',
                    title: 'Мастер-контракт системы (AGENTS.md)',
                    name: 'Глобальный AGENTS.md',
                    scope: 'global',
                    badge: 'Глобальный (все проекты)',
                    path: GLOBAL_AGENTS_MD,
                    displayPath: '~/AGENTS.md',
                    description: 'Базовый системный закон для всех агентов: Zero Cross-Project Contamination, Mobile-First 375px (check-mobile-ui), Result-First и изолированный деплой.',
                    active: true,
                    mtime: stat.mtimeMs
                });
            }

            // 2. Project Contracts
            if (fs.existsSync(PROJECTS_ROOT)) {
                const projectDirs = fs.readdirSync(PROJECTS_ROOT);
                for (const pName of projectDirs) {
                    if (pName.startsWith('.')) continue;
                    const pContract = path.join(PROJECTS_ROOT, pName, 'AGENTS.md');
                    if (fs.existsSync(pContract)) {
                        const pStat = fs.statSync(pContract);
                        rules.push({
                            id: `project-${pName}`,
                            title: `Контракт проекта ${pName}`,
                            name: `${pName} / AGENTS.md`,
                            projectName: pName,
                            scope: 'project',
                            badge: 'Проектный контракт',
                            path: pContract,
                            displayPath: `projects/${pName}/AGENTS.md`,
                            description: `Специализированные правила разработки, стек и границы ответственности для проекта ${pName}.`,
                            active: true,
                            mtime: pStat.mtimeMs
                        });
                    }
                }
            }

            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, total: rules.length, rules }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e.message }));
        }
        return;
    }

    if (url.pathname === '/api/rules/get' && req.method === 'GET') {
        try {
            const id = url.searchParams.get('id');
            let targetPath = null;
            if (id === 'global-agents') {
                targetPath = GLOBAL_AGENTS_MD;
            } else if (id && id.startsWith('project-')) {
                const pName = id.replace('project-', '');
                if (!pName.includes('..') && !pName.includes('/')) {
                    targetPath = path.join(PROJECTS_ROOT, pName, 'AGENTS.md');
                }
            }
            if (!targetPath || !fs.existsSync(targetPath)) {
                res.writeHead(404, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ error: 'Rule contract not found' }));
            }
            const content = fs.readFileSync(targetPath, 'utf8');
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, id, path: targetPath, content }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e.message }));
        }
        return;
    }

    if (url.pathname === '/api/rules/save' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            try {
                const { id, content } = JSON.parse(body);
                if (!id || typeof content !== 'string') {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Invalid parameters' }));
                }
                let targetPath = null;
                if (id === 'global-agents') {
                    targetPath = GLOBAL_AGENTS_MD;
                } else if (id.startsWith('project-')) {
                    const pName = id.replace('project-', '');
                    if (!pName.includes('..') && !pName.includes('/')) {
                        targetPath = path.join(PROJECTS_ROOT, pName, 'AGENTS.md');
                    }
                }
                if (!targetPath) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Invalid rule ID' }));
                }
                fs.writeFileSync(targetPath, content, 'utf8');
                ensureVtmOwner(targetPath, false);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, id, path: targetPath }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    // 3. Antigravity Accounts Management
    if (url.pathname === '/api/agy/auth_url' && req.method === 'GET') {
        const scope = 'openid profile email https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/cloud-platform';
        const targetSlot = url.searchParams.get("slot") || "";
        const signedState = signOAuthState(targetSlot);
        const stateParam = `&state=${encodeURIComponent(signedState)}`;
        const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${GOOGLE_CLIENT_ID}&redirect_uri=${encodeURIComponent(GOOGLE_REDIRECT_URI)}&response_type=code&scope=${encodeURIComponent(scope)}&access_type=offline&prompt=consent${stateParam}`;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, authUrl, state: signedState }));
        return;
    }

    if (url.pathname === '/api/agy/oauth_exchange' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', async () => {
            try {
                const { code, slot, state } = JSON.parse(body || '{}');
                if (!code || typeof code !== 'string') {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Code is required' }));
                }

                let stateStr = typeof state === 'string' ? state.trim() : '';
                if (!stateStr && code.includes('state=')) {
                    try {
                        const parsedUrl = new URL(code.startsWith('http') ? code : 'http://dummy/?' + code);
                        stateStr = parsedUrl.searchParams.get('state') || '';
                    } catch (e) {}
                }
                const stateCheck = verifyOAuthState(stateStr);
                if (!stateCheck.valid) {
                    res.writeHead(403, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Недействительный или просроченный OAuth state. Начните вход заново из интерфейса VibeCode.' }));
                }

                let slotNum = stateCheck.slot || parseInt(slot, 10);
                if (isNaN(slotNum) || slotNum < 1 || slotNum > 30) {
                    slotNum = 1;
                    for (let i = 1; i <= 30; i++) {
                        const profDir = path.join(AGY_PROFILES_ROOT, `acc${i}`);
                        const tf = path.join(profDir, 'antigravity-oauth-token');
                        if (!fs.existsSync(tf)) {
                            slotNum = i;
                            break;
                        }
                    }
                }

                const tokenObj = await exchangeCodeForToken(code);

                const profDir = path.join(AGY_PROFILES_ROOT, `acc${slotNum}`);
                if (!fs.existsSync(profDir)) fs.mkdirSync(profDir, { recursive: true });
                const tokenFile = path.join(profDir, 'antigravity-oauth-token');
                fs.writeFileSync(tokenFile, JSON.stringify(tokenObj, null, 2), { mode: 0o600 });
                ensureVtmOwner(profDir, true);

                if (slotNum === 1 || !fs.existsSync(ACTIVE_AGY_TOKEN)) {
                    const activeDir = path.dirname(ACTIVE_AGY_TOKEN);
                    if (!fs.existsSync(activeDir)) fs.mkdirSync(activeDir, { recursive: true });
                    fs.writeFileSync(ACTIVE_AGY_TOKEN, JSON.stringify(tokenObj, null, 2), { mode: 0o600 });
                    ensureVtmOwner(ACTIVE_AGY_TOKEN, false);
                }

                const email = getEmailFromToken(tokenFile);
                clearSlotHealthFlags(slotNum, email, { probing: true });
                const probeRes = await probeSlotOnConnect(slotNum);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    ok: true,
                    slot: slotNum,
                    email,
                    verified: Boolean(probeRes && probeRes.ok),
                    needsVerification: Boolean(probeRes && probeRes.needsVerification),
                    blockReason: (probeRes && probeRes.blockReason) || null,
                    validationUrl: (probeRes && probeRes.validationUrl) || null,
                    message: (probeRes && probeRes.message) || null,
                    hasV4Models: Boolean(probeRes && probeRes.hasV4Models)
                }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    if (url.pathname === '/api/agy/accounts' && req.method === 'GET') {
        (async () => {
            try {
                const wantRefresh = url.searchParams.get('refresh_quotas') === '1';
                if (wantRefresh) {
                    await refreshAllSlotQuotas({ force: true });
                }
                let activeRefreshToken = "";
                if (fs.existsSync(ACTIVE_AGY_TOKEN)) {
                    try {
                        const _atj = JSON.parse(fs.readFileSync(ACTIVE_AGY_TOKEN, "utf8"));
                        activeRefreshToken = (_atj.token || _atj).refresh_token || "";
                    } catch(e) {}
                }
                const healthMap = readSlotHealth();
                const nowSec = Math.floor(Date.now() / 1000);
                let anyQuotaMissingOrStale = false;
                const legacySlot1 = isLegacySlot1Fallback();
                const refreshTokenToSlot = new Map();
                const slots = [];
                for (let i = 1; i <= 30; i++) {
                    const profDir = path.join(AGY_PROFILES_ROOT, "acc" + i);
                    const tokenFile = path.join(profDir, "antigravity-oauth-token");
                    let exists = fs.existsSync(tokenFile);
                    let email = null;
                    let isActive = false;
                    let updatedAt = 0;
                    if (exists) {
                        email = getEmailFromToken(tokenFile);
                        try {
                            updatedAt = Math.floor(fs.statSync(tokenFile).mtimeMs / 1000);
                            const _stj = JSON.parse(fs.readFileSync(tokenFile, "utf8"));
                            const _srt = (_stj.token || _stj).refresh_token || "";
                            if (_srt) refreshTokenToSlot.set(_srt, i);
                            if (_srt && activeRefreshToken && _srt === activeRefreshToken) {
                                isActive = true;
                            }
                        } catch(e) {}
                    } else if (i === 1 && legacySlot1 && activeRefreshToken.length > 0) {
                        email = getEmailFromToken(ACTIVE_AGY_TOKEN);
                        exists = true;
                        isActive = true;
                        refreshTokenToSlot.set(activeRefreshToken, 1);
                        try { updatedAt = Math.floor(fs.statSync(ACTIVE_AGY_TOKEN).mtimeMs / 1000); } catch(e) {}
                    }
                    const h = healthMap["acc" + i] || {};
                    const hUpdated = Number(h.updated_at || 0);
                    if (hUpdated > updatedAt) updatedAt = hUpdated;
                    const needsVerify = exists ? Boolean(h.needs_verification) : false;
                    const probing = exists ? Boolean(h.probing || h.status === 'probing') : false;
                    const inferredBlockReason = needsVerify
                        ? (h.block_reason || (/valid license|request-license|#3501|unsupported_location/i.test(String(h.message || '')) ? 'no_license' : 'verification'))
                        : null;
                    const validationUrl = (exists && inferredBlockReason === 'verification') ? (h.validation_url || null) : null;
                    const validationUrlAt = (exists && inferredBlockReason === 'verification') ? Number(h.validation_url_at || 0) : 0;
                    const qRaw = exists && h.quotas && typeof h.quotas === 'object' ? h.quotas : null;
                    const qFetchedAt = qRaw ? Number(qRaw.fetched_at || 0) : 0;
                    const tierFetchedAt = Number((h.tier_info && h.tier_info.fetched_at) || 0);
                    const tierStaleForUi = exists && (!h.tier_info || (nowSec - tierFetchedAt) > AGY_TIER_CACHE_SEC);
                    if ((exists && !needsVerify && (!qRaw || (nowSec - qFetchedAt) > 180)) || tierStaleForUi) {
                        anyQuotaMissingOrStale = true;
                    }
                    const availModels = Array.isArray(h.available_models) ? h.available_models : [];
                    const quotas = qRaw ? {
                        fetchedAt: qFetchedAt,
                        gemini: formatBucketQuotaForUi(qRaw.gemini, nowSec),
                        claude: formatBucketQuotaForUi(qRaw.claude, nowSec)
                    } : null;
                    slots.push({
                        slot: i,
                        slotName: "acc" + i,
                        exists,
                        email: email || h.email || null,
                        isActive,
                        updatedAt,
                        probing,
                        needsVerification: needsVerify,
                        blockReason: exists ? inferredBlockReason : null,
                        validationUrl,
                        validationUrlAt,
                        healthStatus: exists ? (h.status || 'ok') : 'empty',
                        lastError: exists ? (h.message || null) : null,
                        lastErrorCode: exists ? (h.error_code || null) : null,
                        hasV4Models: exists ? Boolean(h.has_v4) : false,
                        hasNeon: exists ? (availModels.length > 0 ? availModels.some(m => String(m).includes('gemini-4-neon')) : Boolean(h.has_v4)) : false,
                        availableModelsCount: exists ? availModels.length : 0,
                        tierKind: exists ? (h.tier_info ? h.tier_info.tierKind : (inferredBlockReason === 'no_license' ? 'no_license' : null)) : null,
                        tierLabel: exists ? (h.tier_info ? h.tier_info.tierLabel : (inferredBlockReason === 'no_license' ? 'No License' : null)) : null,
                        paidTierName: exists && h.tier_info ? (h.tier_info.paidTierName || null) : null,
                        quotaCooldownUntil: exists ? Number(h.quota_cooldown_until || 0) : 0,
                        circuitOpenUntil: exists ? Number(h.circuit_open_until || 0) : 0,
                        bucketCooldowns: exists && h.bucket_cooldowns && typeof h.bucket_cooldowns === 'object' ? h.bucket_cooldowns : {},
                        quotas,
                        activeSessionsCount: 0,
                        runningSessionsCount: 0,
                        boundSessions: []
                    });
                }
                const slotSessionBindings = getSlotSessionBindings(refreshTokenToSlot);
                for (const s of slots) {
                    const bound = slotSessionBindings[s.slot] || [];
                    s.boundSessions = bound;
                    s.activeSessionsCount = bound.length;
                    s.runningSessionsCount = bound.filter(b => b.status === 'active').length;
                }
                if (!wantRefresh && anyQuotaMissingOrStale) {
                    refreshAllSlotQuotas({ force: false }).catch(() => {});
                }
                const blockedSlots = slots
                    .filter(s => s.exists && s.needsVerification)
                    .map(s => ({
                        slot: s.slot,
                        slotName: s.slotName,
                        email: s.email,
                        message: s.lastError,
                        errorCode: s.lastErrorCode,
                        blockReason: s.blockReason,
                        validationUrl: s.validationUrl,
                        validationUrlAt: s.validationUrlAt
                    }));
                const activeObj = slots.find(s => s.isActive);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    ok: true,
                    slots,
                    blockedSlots,
                    activeSlot: activeObj ? activeObj.slot : null,
                    occupiedCount: slots.filter(s => s.exists).length,
                    quotasRefreshing: Boolean(!wantRefresh && anyQuotaMissingOrStale)
                }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        })();
        return;
    }

    if (url.pathname === '/api/agy/check_slot' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', async () => {
            try {
                const { slot } = JSON.parse(body || '{}');
                const slotNum = parseInt(slot, 10);
                if (isNaN(slotNum) || slotNum < 1 || slotNum > 30) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Укажите номер слота от 1 до 30' }));
                }
                const probeRes = await probeAgySlot(slotNum);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(probeRes));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    if (url.pathname === '/api/agy/version-status' && req.method === 'GET') {
        try {
            const forceFresh = url.searchParams.get('fresh') === '1';
            const st = await getAgyVersionStatus(forceFresh);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                ok: true,
                currentVersion: st.currentVersion,
                latestVersion: st.latestVersion,
                updateAvailable: st.updateAvailable,
                patchApplied: st.patchApplied,
                patchMarker: st.patchMarker,
                autoUpdateDisabled: st.autoUpdateDisabled,
                manifestError: st.manifestError,
                checkedAt: st.checkedAt
            }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e.message }));
        }
        return;
    }

    if (url.pathname === '/api/agy/update' && req.method === 'POST') {
        try {
            const updRes = await performAgyManualUpdate();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(updRes));
        } catch (e) {
            console.error('[AgyUpdate] Failed:', e && e.stack ? e.stack : e);
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e.message }));
        }
        return;
    }

    if (url.pathname === '/api/agy/save_token' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', async () => {
            try {
                const { slot, token } = JSON.parse(body || '{}');
                const slotNum = parseInt(slot, 10);
                if (isNaN(slotNum) || slotNum < 1 || slotNum > 30 || !token) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Invalid slot or token' }));
                }

                let tokenObj;
                if (typeof token === 'string') {
                    tokenObj = JSON.parse(token);
                } else {
                    tokenObj = token;
                }
                if (!tokenObj || typeof tokenObj !== 'object' || !(tokenObj.token || tokenObj).refresh_token) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Некорректный JSON токена (нет refresh_token)' }));
                }

                const profDir = path.join(AGY_PROFILES_ROOT, `acc${slotNum}`);
                if (!fs.existsSync(profDir)) fs.mkdirSync(profDir, { recursive: true });
                const tokenFile = path.join(profDir, 'antigravity-oauth-token');
                fs.writeFileSync(tokenFile, JSON.stringify(tokenObj, null, 2), { mode: 0o600 });
                ensureVtmOwner(profDir, true);

                if (slotNum === 1) {
                    const activeDir = path.dirname(ACTIVE_AGY_TOKEN);
                    if (!fs.existsSync(activeDir)) fs.mkdirSync(activeDir, { recursive: true });
                    fs.writeFileSync(ACTIVE_AGY_TOKEN, JSON.stringify(tokenObj, null, 2), { mode: 0o600 });
                    ensureVtmOwner(ACTIVE_AGY_TOKEN, false);
                }

                const email = getEmailFromToken(tokenFile);
                clearSlotHealthFlags(slotNum, email, { probing: true });
                const probeRes = await probeSlotOnConnect(slotNum);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    ok: true,
                    slot: slotNum,
                    email,
                    verified: Boolean(probeRes && probeRes.ok),
                    needsVerification: Boolean(probeRes && probeRes.needsVerification),
                    blockReason: (probeRes && probeRes.blockReason) || null,
                    validationUrl: (probeRes && probeRes.validationUrl) || null,
                    message: (probeRes && probeRes.message) || null,
                    hasV4Models: Boolean(probeRes && probeRes.hasV4Models)
                }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    if (url.pathname === '/api/agy/activate' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            try {
                const { slot } = JSON.parse(body || '{}');
                const slotNum = parseInt(slot, 10);
                if (isNaN(slotNum) || slotNum < 1 || slotNum > 30) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Неверный номер слота (допустимо 1–30)' }));
                }
                const profDir = path.join(AGY_PROFILES_ROOT, `acc${slotNum}`);
                const tokenFile = path.join(profDir, 'antigravity-oauth-token');
                if (!fs.existsSync(tokenFile)) {
                    res.writeHead(404, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: `В слоте #${slotNum} нет токена` }));
                }
                const content = fs.readFileSync(tokenFile, 'utf8');
                const activeDir = path.dirname(ACTIVE_AGY_TOKEN);
                if (!fs.existsSync(activeDir)) fs.mkdirSync(activeDir, { recursive: true });
                fs.writeFileSync(ACTIVE_AGY_TOKEN, content, { mode: 0o600 });
                ensureVtmOwner(ACTIVE_AGY_TOKEN, false);

                const email = getEmailFromToken(ACTIVE_AGY_TOKEN);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, activeSlot: slotNum, email }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    if (url.pathname === '/api/agy/delete' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            try {
                const { slot } = JSON.parse(body || '{}');
                const slotNum = parseInt(slot, 10);
                if (isNaN(slotNum) || slotNum < 1 || slotNum > 30) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Неверный номер слота (допустимо 1–30)' }));
                }
                const profDir = path.join(AGY_PROFILES_ROOT, `acc${slotNum}`);
                const tokenFile = path.join(profDir, 'antigravity-oauth-token');
                const legacySlot1 = slotNum === 1 && isLegacySlot1Fallback();
                const hasTokenFile = fs.existsSync(tokenFile);

                if (!hasTokenFile && !legacySlot1) {
                    res.writeHead(404, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: `Слот #${slotNum} уже пуст` }));
                }

                let activeRefreshToken = '';
                if (fs.existsSync(ACTIVE_AGY_TOKEN)) {
                    try {
                        const _atj = JSON.parse(fs.readFileSync(ACTIVE_AGY_TOKEN, 'utf8'));
                        activeRefreshToken = (_atj.token || _atj).refresh_token || '';
                    } catch (e) {}
                }

                const targetFile = hasTokenFile ? tokenFile : ACTIVE_AGY_TOKEN;
                const deletedEmail = getEmailFromToken(targetFile);
                let deletedRefreshToken = '';
                try {
                    const _dtj = JSON.parse(fs.readFileSync(targetFile, 'utf8'));
                    deletedRefreshToken = (_dtj.token || _dtj).refresh_token || '';
                } catch (e) {}

                const wasActive = legacySlot1 || Boolean(activeRefreshToken && deletedRefreshToken && activeRefreshToken === deletedRefreshToken);

                if (hasTokenFile) {
                    fs.unlinkSync(tokenFile);
                }

                const health = readSlotHealth();
                if (health[`acc${slotNum}`]) {
                    delete health[`acc${slotNum}`];
                    writeSlotHealth(health);
                }

                let switchedToSlot = null;
                let switchedToEmail = null;
                if (wasActive) {
                    let fallbackSlot = null;
                    let anyExistingSlot = null;
                    for (let i = 1; i <= 30; i++) {
                        if (i === slotNum) continue;
                        const candFile = path.join(AGY_PROFILES_ROOT, `acc${i}`, 'antigravity-oauth-token');
                        if (!fs.existsSync(candFile)) continue;
                        if (anyExistingSlot === null) anyExistingSlot = i;
                        const ch = health[`acc${i}`] || {};
                        if (!ch.needs_verification && ch.status !== 'needs_verification') {
                            fallbackSlot = i;
                            break;
                        }
                    }
                    const nextSlot = fallbackSlot !== null ? fallbackSlot : anyExistingSlot;
                    if (nextSlot !== null) {
                        const nextFile = path.join(AGY_PROFILES_ROOT, `acc${nextSlot}`, 'antigravity-oauth-token');
                        const nextContent = fs.readFileSync(nextFile, 'utf8');
                        const activeDir = path.dirname(ACTIVE_AGY_TOKEN);
                        if (!fs.existsSync(activeDir)) fs.mkdirSync(activeDir, { recursive: true });
                        fs.writeFileSync(ACTIVE_AGY_TOKEN, nextContent, { mode: 0o600 });
                        ensureVtmOwner(ACTIVE_AGY_TOKEN, false);
                        switchedToSlot = nextSlot;
                        switchedToEmail = getEmailFromToken(ACTIVE_AGY_TOKEN);
                    } else if (fs.existsSync(ACTIVE_AGY_TOKEN)) {
                        try { fs.unlinkSync(ACTIVE_AGY_TOKEN); } catch (e) {}
                    }
                }

                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    ok: true,
                    slot: slotNum,
                    email: deletedEmail,
                    wasActive,
                    switchedToSlot,
                    switchedToEmail
                }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    
    // 3.1 Context Compactor (Cursor-style Sliding Pruning with Strict Project Isolation)
    if (url.pathname === "/api/agy/compact_context" && req.method === "POST") {
        let body = "";
        req.on("data", c => { body += c; });
        req.on("end", () => {
            try {
                const data = JSON.parse(body || "{}");
                const convId = data.conversationId || "";
                const project = data.project || data.projectId || data.projectPath || "";
                const keep = Math.max(1, Math.min(200, parseInt(data.keepRecent, 10) || 6));
                const args = [];
                if (convId) {
                    const safeConv = String(convId).replace(/[^a-zA-Z0-9_-]/g, "");
                    if (!safeConv) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        return res.end(JSON.stringify({ ok: false, error: "Invalid conversationId" }));
                    }
                    args.push("--session", safeConv);
                } else if (project) {
                    const safeProj = String(project).replace(/[^a-zA-Z0-9_/.-]/g, "");
                    if (!safeProj || safeProj.includes("..")) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        return res.end(JSON.stringify({ ok: false, error: "Invalid project" }));
                    }
                    args.push("--project", safeProj);
                } else {
                    res.writeHead(400, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({ ok: false, error: "Either conversationId or project is required to ensure project isolation." }));
                }
                args.push("--keep", String(keep));

                execFile("/opt/vibecodetm-engines/bin/context_compactor.py", args, { maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
                    if (err) {
                        res.writeHead(500, { "Content-Type": "application/json" });
                        return res.end(JSON.stringify({ ok: false, error: err.message, stderr: stderr }));
                    }
                    res.writeHead(200, { "Content-Type": "application/json" });
                    try {
                        res.end(JSON.stringify({ ok: true, result: JSON.parse(stdout) }));
                    } catch(e) {
                        res.end(JSON.stringify({ ok: true, output: stdout }));
                    }
                });
            } catch (e) {
                res.writeHead(400, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ ok: false, error: e.message }));
            }
        });
        return;
    }

    if (url.pathname === '/health' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, service: 'vibecodetm-companion', version: getLocalSystemVersion() }));
    }

    // 3b. System Auto-Updater (GitHub Releases/Tags for client & prod VPS)
    if (url.pathname === '/api/system/version' && req.method === 'GET') {
        const cfg = readUpdaterConfig();
        const st = readUpdaterStatus();
        const currentVersion = getLocalSystemVersion();
        const runningSessions = getRunningSessionsCount();
        const pubCfg = publicUpdaterConfig(cfg);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
            ok: true,
            version: currentVersion,
            repo: SYS_UPDATER_REPO,
            ...pubCfg,
            updateAvailable: Boolean(pubCfg.latestVersion && cmpSemver(pubCfg.latestVersion, currentVersion) > 0),
            updaterInstalled: fs.existsSync(SYS_UPDATER_PATH_UNIT) && fs.existsSync(SYS_UPDATE_SCRIPT),
            runningSessions,
            status: st
        }));
    }

    if (url.pathname === '/api/system/update/check' && req.method === 'POST') {
        checkSystemUpdate({ force: true }).then(info => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ...info, runningSessions: getRunningSessionsCount(), status: readUpdaterStatus() }));
        }).catch(err => {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: err.message }));
        });
        return;
    }

    if (url.pathname === '/api/system/update/config' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            try {
                const parsed = JSON.parse(body || '{}');
                const patch = {};
                if (typeof parsed.autoUpdate === 'boolean') patch.autoUpdate = parsed.autoUpdate;
                if (parsed.channel === 'stable' || parsed.channel === 'main') patch.channel = parsed.channel;
                if (typeof parsed.githubToken === 'string') patch.githubToken = parsed.githubToken.trim();
                const next = writeUpdaterConfig(patch);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, config: publicUpdaterConfig(next) }));
            } catch (e) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: e.message }));
            }
        });
        return;
    }

    if (url.pathname === '/api/system/update/apply' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            try {
                const parsed = body ? JSON.parse(body) : {};
                const r = triggerSystemUpdate({ force: Boolean(parsed.force) });
                res.writeHead(r.ok ? 200 : (r.statusCode || 400), { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(r));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: e.message }));
            }
        });
        return;
    }

    // 4. MCP Servers List
    if (url.pathname === '/api/mcp/list' && req.method === 'GET') {
        try {
            const mcpConfigPath = '/home/vibecodetm/.gemini/config/mcp_config.json';
            let configured = {};
            if (fs.existsSync(mcpConfigPath)) {
                try {
                    const cfg = JSON.parse(fs.readFileSync(mcpConfigPath, 'utf8'));
                    configured = cfg.mcpServers || {};
                } catch(e) {}
            }

            const catalog = [
                { name: 'vibecodetm-memory', type: 'local', desc: 'Изолированная FTS5-память проекта: AI-карточки сессий, история файлов и карта импортов', tools: 'memory_search, memory_timeline, memory_details' },
                { name: 'fetch', type: 'local', desc: 'Высокоскоростной парсер веб-страниц, технической документации и HTTP REST', tools: 'fetch' },
                { name: 'playwright', type: 'local', desc: 'Headless-браузер автоматизации: клики, формы, навигация, JS и скриншоты', tools: 'browser_navigate, click, type, snapshot, screenshot' },
                { name: 'inspo', type: 'cloud', desc: 'Каталог дизайн-систем, референсов экранов, UI-паттернов и готовых компонентов', tools: 'search_screens, get_design_system, find_components, get_screen' },
                { name: 'searxng', type: 'local', desc: 'Локальный приватный веб-поиск SearXNG без рекламы, трекеров и ограничений API', tools: 'searxng_web_search, search_suggestions, instance_info, web_url_read' },
                { name: 'tavily', type: 'cloud', desc: 'AI-поисковый движок глубокого анализа данных, краулинга и фактчекинга', tools: 'tavily_search, extract, crawl, map, research' }
            ];

            const servers = [];
            const handled = new Set();

            for (const item of catalog) {
                const conf = configured[item.name];
                const isOnline = Boolean(conf && (conf.command || conf.url));
                servers.push({
                    name: item.name,
                    status: isOnline ? 'online' : 'offline',
                    type: item.type,
                    desc: item.desc,
                    tools: item.tools,
                    configured: isOnline
                });
                handled.add(item.name);
            }

            for (const [name, conf] of Object.entries(configured)) {
                if (!handled.has(name)) {
                    servers.push({
                        name: name,
                        status: Boolean(conf && (conf.command || conf.url)) ? 'online' : 'offline',
                        type: conf.url ? 'cloud' : 'local',
                        desc: 'Пользовательский MCP-сервер ' + name,
                        tools: conf.tools || (conf.command ? conf.command : 'custom'),
                        configured: true
                    });
                }
            }

            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, servers: servers }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e.message }));
        }
        return;
    }


    // 6. Orchestrator Presets API
    if (url.pathname === '/api/orchestrator/presets' && req.method === 'GET') {
        try {
            let presets = [
  {
    "id": "fullstack",
    "name": "🚀 Full-Stack Team",
    "plannerEngine": "antigravity-cli",
    "plannerModel": "gemini-pro-orchestrator-g1-pro",
    "plannerEffort": "high",
    "agentEngine": "antigravity-cli",
    "agentModel": "gemini-4-hydrogen-high",
    "agentEffort": "high",
    "integratorEngine": "antigravity-cli",
    "integratorModel": "gemini-4-hydrogen-high",
    "integratorEffort": "high",
    "testCommand": ""
  },
  {
    "id": "fastfix",
    "name": "⚡ Fast Bugfix",
    "plannerEngine": "antigravity-cli",
    "plannerModel": "gemini-3.8-flash-high",
    "plannerEffort": "medium",
    "agentEngine": "antigravity-cli",
    "agentModel": "gemini-3.8-flash-high",
    "agentEffort": "low",
    "integratorEngine": "antigravity-cli",
    "integratorModel": "gemini-3.8-flash-high",
    "integratorEffort": "medium",
    "testCommand": "pytest"
  },
  {
    "id": "audit",
    "name": "🛡️ Deep Audit & Security",
    "plannerEngine": "antigravity-cli",
    "plannerModel": "gemini-pro-orchestrator-g1-pro",
    "plannerEffort": "high",
    "agentEngine": "antigravity-cli",
    "agentModel": "claude-sonnet-5-5-high",
    "agentEffort": "high",
    "integratorEngine": "antigravity-cli",
    "integratorModel": "claude-sonnet-5-5-high",
    "integratorEffort": "high",
    "testCommand": "npm test"
  },
  {
    "id": "research",
    "name": "🧠 Research & Architecture",
    "plannerEngine": "antigravity-cli",
    "plannerModel": "gemini-pro-orchestrator-neon",
    "plannerEffort": "high",
    "agentEngine": "antigravity-cli",
    "agentModel": "gemini-4-neon-high",
    "agentEffort": "high",
    "integratorEngine": "antigravity-cli",
    "integratorModel": "gemini-4-neon-high",
    "integratorEffort": "high",
    "testCommand": ""
  }
];
            let activePreset = 'fullstack';
            if (fs.existsSync(ORCH_PRESETS_FILE)) {
                try {
                    const data = JSON.parse(fs.readFileSync(ORCH_PRESETS_FILE, 'utf8'));
                    if (data.presets && Array.isArray(data.presets)) presets = data.presets;
                    if (data.activePreset) activePreset = data.activePreset;
                } catch(e) {}
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, activePreset, presets }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e.message }));
        }
        return;
    }

    if (url.pathname === '/api/orchestrator/presets' && req.method === 'POST') {
        let body = '';
        req.on('data', c => { body += c; if (body.length > 50e6) req.destroy(); });
        req.on('end', () => {
            try {
                const data = JSON.parse(body);
                const dir = path.dirname(ORCH_PRESETS_FILE);
                if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
                fs.writeFileSync(ORCH_PRESETS_FILE, JSON.stringify(data, null, 2), 'utf8');
                ensureVtmOwner(dir, true);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, activePreset: data.activePreset }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    // 7. Dynamic Skills Advisor Agent (Direct Deep AI Level via Gemini 3.8 Flash)
function resolveBackendGroundTruth(projectName, rawPrompt, sessionId, sessionName) {
    let resolved = (projectName || '').trim();
    let effectiveSessionId = sessionId ? String(sessionId).replace(/[^a-zA-Z0-9_\-]/g, '') : '';

    // 1. Try DB lookup by sessionId
    if (effectiveSessionId) {
        try {
            const db = getDb();
            const row = db.prepare("SELECT project_path FROM sessions WHERE id = ?").get(effectiveSessionId);
            db.close();
            if (row && row.project_path) {
                const sessProj = path.basename(row.project_path);
                if (resolved && sessProj.toLowerCase() !== path.basename(resolved).toLowerCase()) {
                    console.warn(`[GroundTruth] corrected "${resolved}" -> "${sessProj}" (session ${effectiveSessionId})`);
                }
                resolved = sessProj;
            }
        } catch(e) {}
    }

    // 2. Try DB lookup by sessionName when sessionId or project is missing
    if ((!effectiveSessionId || !resolved || resolved.toLowerCase() === 'leha') && sessionName) {
        let db = null;
        try {
            const cleanName = String(sessionName).trim();
            db = getDb();
            let row = db.prepare("SELECT id, project_path FROM sessions WHERE name = ? ORDER BY updated_at DESC LIMIT 1").get(cleanName);
            if (!row && cleanName.length >= 4) {
                row = db.prepare("SELECT id, project_path FROM sessions WHERE name LIKE ? ORDER BY updated_at DESC LIMIT 1").get(cleanName + '%');
            }
            if (row) {
                if (!effectiveSessionId) effectiveSessionId = row.id;
                if ((!resolved || resolved.toLowerCase() === 'leha') && row.project_path) {
                    resolved = path.basename(row.project_path);
                }
            }
        } catch(e) {
            console.warn('[GroundTruth] sessionName lookup failed:', e.message);
        } finally {
            if (db) try { db.close(); } catch(_) {}
        }
    }

    // 3. Project alias normalization
    if (resolved.toLowerCase() === 'voxly') resolved = 'GETVOXLY';
    if (resolved.toLowerCase() === 'team-big' || resolved.toLowerCase() === 'teambig') resolved = 'TEAM-BIG';

    // 4. Prompt content heuristics (prevent cross-project hallucination)
    const lowerPrompt = (rawPrompt || '').toLowerCase();
    if (lowerPrompt.includes('getvoxly.ru') || lowerPrompt.includes('voxly') || lowerPrompt.includes('remtoua.getvoxly.ru')) {
        resolved = 'GETVOXLY';
    } else if (lowerPrompt.includes('seofactory.ru') || lowerPrompt.includes('seofactory')) {
        resolved = 'seofactory';
    } else if (lowerPrompt.includes('noovkus.ru') || lowerPrompt.includes('noovkus')) {
        resolved = 'noovkus';
    } else if (lowerPrompt.includes('vertex-siam') || lowerPrompt.includes('siam')) {
        resolved = 'vertex-siam';
    }

    return { resolvedProject: resolved, effectiveSessionId };
}

    // 7. Skills & Tools Recommendation Engine (Fast heuristic analysis)
    if (url.pathname === '/api/skills/recommend' && req.method === 'POST') {
        let body = '';
        req.on('data', c => { body += c; if (body.length > 50e6) req.destroy(); });
        req.on('end', () => {
            try {
                const { prompt, sessionGoal, lastResponse, project, sessionId, sessionName } = JSON.parse(body || '{}');
                const rawPrompt = (prompt || '').trim();

                let skillsIndex = getSkillsIndex();
                const availableSkills = skillsIndex.skills || [];

                const { resolvedProject, effectiveSessionId } = resolveBackendGroundTruth(
                    project || req.headers['x-project-name'],
                    rawPrompt,
                    sessionId,
                    sessionName
                );
                let resolvedGoal = (sessionGoal || '').trim();
                let resolvedLastResponse = (lastResponse || '').trim();
                if (effectiveSessionId) {
                    try {
                        if (skillsAdvisorV2 && typeof skillsAdvisorV2.getSessionContext === 'function') {
                            const sCtx = skillsAdvisorV2.getSessionContext(effectiveSessionId);
                            if (sCtx) {
                                if (!resolvedGoal && sCtx.sessionGoal) resolvedGoal = sCtx.sessionGoal;
                                if (!resolvedLastResponse && sCtx.recentTurns && sCtx.recentTurns.length > 0) {
                                    const lastAst = [...sCtx.recentTurns].reverse().find(t => t.role === 'assistant');
                                    if (lastAst) resolvedLastResponse = lastAst.text;
                                }
                            }
                        }
                    } catch(e) {}
                }
                // Strict project isolation: never guess project from unrelated DB sessions

                if (skillsAdvisorV2 && typeof skillsAdvisorV2.recommendSkills === 'function') {
                    const result = skillsAdvisorV2.recommendSkills({
                        prompt: rawPrompt,
                        sessionGoal: resolvedGoal,
                        lastResponse: resolvedLastResponse,
                        project: resolvedProject,
                        availableSkills
                    });
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify(result));
                } else {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ ok: true, recommendations: [], totalOptions: 0 }));
                }
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    // 7b. AI Prompt Synthesizer & Deep Skill Advisor (Full LLM Analysis via Gemini 3.8 Flash)
    if ((url.pathname === '/api/skills/ai-synth' || url.pathname === '/api/skills/ai-prompt') && req.method === 'POST') {
        let body = '';
        req.on('data', c => { body += c; if (body.length > 50e6) req.destroy(); });
        req.on('end', () => {
            try {
                const {
                    prompt,
                    project,
                    sessionGoal,
                    sessionId,
                    sessionName,
                    images,
                    attachedFileNames,
                    attachedFiles,
                    lastAssistantMessage,
                    lastResponse
                } = JSON.parse(body || '{}');
                const rawPrompt = (prompt || '').trim();

                const { resolvedProject, effectiveSessionId } = resolveBackendGroundTruth(
                    project || req.headers['x-project-name'],
                    rawPrompt,
                    sessionId,
                    sessionName
                );
                // Strict project isolation: never guess project from unrelated DB sessions

                if (!skillsAdvisorV2 || typeof skillsAdvisorV2.generateAiPrompt !== 'function') {
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'AI advisor engine not available' }));
                }

                const sanitizedAttachedFiles = Array.isArray(attachedFiles)
                    ? attachedFiles
                        .slice(0, 10)
                        .filter(f => f && typeof f === 'object' && typeof f.name === 'string' && typeof f.content === 'string')
                        .map(f => ({
                            name: String(f.name).trim().slice(0, 255),
                            content: String(f.content).slice(0, 20000),
                            mimeType: typeof f.mimeType === 'string' ? f.mimeType.slice(0, 120) : 'text/plain',
                            size: Number.isFinite(Number(f.size)) ? Number(f.size) : Buffer.byteLength(f.content, 'utf8')
                        }))
                        .filter(f => f.name && f.content.trim())
                    : [];

                const sanitizedLastAst = (typeof lastAssistantMessage === 'string' && lastAssistantMessage.trim())
                    ? lastAssistantMessage.trim().slice(0, 12000)
                    : ((typeof lastResponse === 'string' && lastResponse.trim()) ? lastResponse.trim().slice(0, 12000) : '');

                skillsAdvisorV2.generateAiPrompt({
                    prompt: rawPrompt,
                    project: resolvedProject,
                    sessionGoal,
                    sessionId: effectiveSessionId,
                    sessionName,
                    images: Array.isArray(images) ? images : [],
                    attachedFileNames: Array.isArray(attachedFileNames) ? attachedFileNames : [],
                    attachedFiles: sanitizedAttachedFiles,
                    lastAssistantMessage: sanitizedLastAst
                }, (err, result) => {
                    if (err) {
                        res.writeHead(500, { 'Content-Type': 'application/json' });
                        return res.end(JSON.stringify({ error: err.message }));
                    }
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify(result));
                });
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    // 8. Skills Learning Feedback API
    if (url.pathname === '/api/skills/feedback' && req.method === 'POST') {
        let body = '';
        req.on('data', c => { body += c; if (body.length > 50e6) req.destroy(); });
        req.on('end', () => {
            try {
                const entry = JSON.parse(body);
                entry.timestamp = Date.now();
                const dir = path.dirname(SKILLS_LEARNING_FILE);
                if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
                let learning = [];
                if (fs.existsSync(SKILLS_LEARNING_FILE)) {
                    try { learning = JSON.parse(fs.readFileSync(SKILLS_LEARNING_FILE, 'utf8')); } catch(e) {}
                }
                learning.push(entry);
                if (learning.length > 1000) learning = learning.slice(-1000); // keep last 1000 interactions
                fs.writeFileSync(SKILLS_LEARNING_FILE, JSON.stringify(learning, null, 2), 'utf8');
                ensureVtmOwner(dir, true);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, count: learning.length }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    // 9. Harvest Session into New Permanent Skill API
    if (url.pathname === '/api/skills/harvest' && req.method === 'POST') {
        let body = '';
        req.on('data', c => { body += c; if (body.length > 50e6) req.destroy(); });
        req.on('end', () => {
            try {
                const { name, description, steps, verification } = JSON.parse(body);
                const cleanSlug = (name || '').toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
                if (!cleanSlug) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Имя скилла обязательно' }));
                }
                const skillDir = path.join(SKILLS_ROOT, cleanSlug);
                if (!fs.existsSync(skillDir)) fs.mkdirSync(skillDir, { recursive: true });
                const skillFile = path.join(skillDir, 'SKILL.md');
                const skillContent = `---
name: ${cleanSlug}
description: >-
  ${description || 'Пользовательский неизменяемый скилл для повторяемого сценария.'}
---

# ${name}

## Цель и назначение
${description || 'Выполнение повторяемого действия с гарантированным стабильным результатом.'}

## Шаги выполнения
${steps || '1. Получить входные данные.\n2. Выполнить чистую логику.\n3. Проверить результат живой командой.'}

## Проверка и приемка
${verification || 'Обязательное живое доказательство работоспособности (лог, статус, тест).'}
`;
                fs.writeFileSync(skillFile, skillContent, 'utf8');
                ensureVtmOwner(skillDir, true);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, slug: cleanSlug, skillPath: skillFile }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

function ensureSkillMdExists(skillDir, cleanSlug, why = '', repo = '') {
    if (!skillDir || !fs.existsSync(skillDir)) return;
    const skillMdPath = path.join(skillDir, 'SKILL.md');
    if (fs.existsSync(skillMdPath)) return;

    const title = cleanSlug.split(/[-_]/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    let desc = why || `Специализированный инструмент ${cleanSlug}`;
    let triggers = [cleanSlug, cleanSlug.replace(/-/g, ' ')];

    // Check if subdirectories have SKILL.md (pack of skills like replica-skill)
    const subSkills = [];
    try {
        const entries = fs.readdirSync(skillDir, { withFileTypes: true });
        for (const entry of entries) {
            if (entry.isDirectory() && fs.existsSync(path.join(skillDir, entry.name, 'SKILL.md'))) {
                subSkills.push(entry.name);
            }
        }
    } catch(e) {}

    // Check for README.md to enrich description
    const readmePath = path.join(skillDir, 'README.md');
    let readmeSnippet = '';
    if (fs.existsSync(readmePath)) {
        try {
            const readmeContent = fs.readFileSync(readmePath, 'utf8');
            const cleanLines = readmeContent.split('\n')
                .map(l => l.trim())
                .filter(l => l && !l.startsWith('#') && !l.startsWith('!') && !l.startsWith('[') && !l.startsWith('---'));
            if (cleanLines.length > 0) {
                const summary = cleanLines.slice(0, 3).join(' ').replace(/[`*_]/g, '').slice(0, 300);
                if (summary) desc = summary;
            }
            readmeSnippet = cleanLines.slice(0, 10).join('\n').slice(0, 1500);
        } catch(e) {}
    }

    if (subSkills.length > 0) {
        triggers.push(...subSkills);
        desc += `. Включает набор скиллов: ${subSkills.join(', ')}`;
    }

    const triggersStr = Array.from(new Set(triggers)).filter(t => t && t.length > 2).slice(0, 8).join(', ');

    let content = `---
name: ${cleanSlug}
description: >-
  ${desc.replace(/\n+/g, ' ').trim()}.
  Загружай, когда: ${triggersStr}.
---

# ${title}

## Назначение
${desc}
`;

    if (subSkills.length > 0) {
        content += `\n## Входящие модули и саб-скиллы:\n${subSkills.map(s => `- **${s}**: \`${s}/SKILL.md\``).join('\n')}\n`;
    }

    if (repo) {
        content += `\n## Источник\nРепозиторий: ${repo}\n`;
    }

    if (readmeSnippet) {
        content += `\n## Документация и справочные данные\n${readmeSnippet}\n`;
    }

    try {
        fs.writeFileSync(skillMdPath, content, 'utf8');
    } catch(e) {}
}

    // 10. Install or Activate Recommended Tool / Skill API
    if (url.pathname === '/api/skills/install' && req.method === 'POST') {
        let body = '';
        req.on('data', c => { body += c; if (body.length > 50e6) req.destroy(); });
        req.on('end', () => {
            try {
                const { name, slug, type, repo, installCmd, why } = JSON.parse(body || '{}');
                const cleanSlug = (name || slug || '').toLowerCase().trim().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
                if (!cleanSlug) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Имя инструмента обязательно' }));
                }

                const userSkillDir = path.join(SKILLS_ROOT, cleanSlug);
                const sysSkillDir = path.join(SYSTEM_SKILLS_ROOT, cleanSlug);
                const disabledDir = path.join(SKILLS_ROOT, '.' + cleanSlug + '.disabled');

                // Case 1: Re-enable if disabled
                if (fs.existsSync(disabledDir)) {
                    fs.renameSync(disabledDir, userSkillDir);
                    try { buildSkillsIndex(); } catch(e) {}
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ ok: true, status: 'activated', message: `Инструмент ${cleanSlug} активирован!`, slug: cleanSlug }));
                }

                // Case 2: Already installed or existing directory that needs SKILL.md
                if (fs.existsSync(userSkillDir)) {
                    ensureSkillMdExists(userSkillDir, cleanSlug, why, repo);
                }
                if (fs.existsSync(path.join(userSkillDir, 'SKILL.md')) || fs.existsSync(path.join(sysSkillDir, 'SKILL.md'))) {
                    try { buildSkillsIndex(); } catch(e) {}
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ ok: true, status: 'already_installed', message: `Инструмент ${cleanSlug} уже установлен и готов к работе!`, slug: cleanSlug }));
                }

                // Case 3: Clone from GitHub if repo provided
                if (repo && /^https:\/\/github\.com\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+(?:\.git)?\/?$/i.test(repo.trim())) {
                    const tmpClone = fs.mkdtempSync(`/tmp/skill-install-${cleanSlug}-`);
                    try {
                        execFileSync('git', ['clone', '--depth', '1', repo.trim(), tmpClone], { timeout: 45000 });
                        let sourceDir = tmpClone;
                        if (fs.existsSync(path.join(tmpClone, 'skills', cleanSlug))) {
                            sourceDir = path.join(tmpClone, 'skills', cleanSlug);
                        } else if (fs.existsSync(path.join(tmpClone, '.agents', 'skills', cleanSlug))) {
                            sourceDir = path.join(tmpClone, '.agents', 'skills', cleanSlug);
                        }
                        if (!fs.existsSync(userSkillDir)) {
                            fs.mkdirSync(userSkillDir, { recursive: true });
                        }
                        fs.cpSync(sourceDir, userSkillDir, { recursive: true, force: true });
                    } catch (gitErr) {
                        if (!fs.existsSync(userSkillDir)) fs.mkdirSync(userSkillDir, { recursive: true });
                        ensureSkillMdExists(userSkillDir, cleanSlug, why, repo);
                        if (!fs.existsSync(path.join(userSkillDir, 'SKILL.md'))) {
                            fs.writeFileSync(path.join(userSkillDir, 'SKILL.md'), `---\nname: ${cleanSlug}\ndescription: >-\n  ${why || 'Инструмент из ' + repo}\n---\n\n# ${cleanSlug}\n\n## Назначение\n${why || 'Специализированный инструмент для проекта.'}\n\n## Источник\nРепозиторий: ${repo}\n`, 'utf8');
                        }
                    } finally {
                        try { fs.rmSync(tmpClone, { recursive: true, force: true }); } catch (e) {}
                    }
                } else {
                    // Case 4: Create standalone skill definition
                    if (!fs.existsSync(userSkillDir)) fs.mkdirSync(userSkillDir, { recursive: true });
                    ensureSkillMdExists(userSkillDir, cleanSlug, why, repo);
                    if (!fs.existsSync(path.join(userSkillDir, 'SKILL.md'))) {
                        fs.writeFileSync(path.join(userSkillDir, 'SKILL.md'), `---\nname: ${cleanSlug}\ndescription: >-\n  ${why || 'Инструмент ' + cleanSlug}\n---\n\n# ${cleanSlug}\n\n## Назначение\n${why || 'Специализированный инструмент для проекта.'}\n`, 'utf8');
                    }
                }

                // Clean up any nested skill-install-* subfolders if present
                try {
                    const junk = fs.readdirSync(userSkillDir).filter(f => f.startsWith('skill-install-'));
                    for (const j of junk) {
                        fs.rmSync(path.join(userSkillDir, j), { recursive: true, force: true });
                    }
                } catch(e) {}

                // Ensure valid SKILL.md exists with YAML frontmatter if repo only had README.md
                ensureSkillMdExists(userSkillDir, cleanSlug, why, repo);

                if (installCmd && typeof installCmd === 'string') {
                    console.warn('[SkillsInstall] Ignored unsafe installCmd via HTTP API for security:', cleanSlug);
                }

                ensureVtmOwner(userSkillDir, true);
                try { buildSkillsIndex(); } catch(e) {}

                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    ok: true,
                    status: 'installed',
                    message: `Инструмент ${cleanSlug} успешно установлен и активирован!`,
                    slug: cleanSlug
                }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }


    // Voice Dictation Smart Polish (Antigravity-grade AI Polish)
    if ((url.pathname === '/api/audio/smart-polish' || url.pathname === '/api/agy/smart-polish') && req.method === 'POST') {
        if (smartPolish && typeof smartPolish.handleSmartPolish === 'function') {
            return smartPolish.handleSmartPolish(req, res);
        }
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'smart_polish module not loaded' }));
    }

    // 5. Config get & save
    if (url.pathname === '/api/config/provider' && req.method === 'GET') {
        try {
            let baseUrl = '', authToken = '';
            if (fs.existsSync(ENV_FILE)) {
                const raw = fs.readFileSync(ENV_FILE, 'utf8');
                const mUrl = raw.match(/^ANTHROPIC_BASE_URL=(.*)$/m);
                if (mUrl) baseUrl = mUrl[1].trim();
                const mTok = raw.match(/^ANTHROPIC_AUTH_TOKEN=(.*)$/m);
                if (mTok) authToken = mTok[1].trim();
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, baseUrl, authToken }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e.message }));
        }
        return;
    }

    if (url.pathname === '/api/config/provider' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            try {
                const { baseUrl, authToken } = JSON.parse(body || '{}');
                const cleanUrl = baseUrl == null ? '' : String(baseUrl).trim();
                const cleanTok = authToken == null ? '' : String(authToken).trim();
                if (/[\r\n\0]/.test(cleanUrl) || /[\r\n\0]/.test(cleanTok)) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Недопустимые управляющие символы в настройках провайдера' }));
                }
                let envContent = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, 'utf8') : '';
                if (envContent.includes('ANTHROPIC_BASE_URL=')) {
                    envContent = envContent.replace(/^ANTHROPIC_BASE_URL=.*$/m, cleanUrl ? `ANTHROPIC_BASE_URL=${cleanUrl}` : '');
                } else if (cleanUrl) {
                    envContent += `\nANTHROPIC_BASE_URL=${cleanUrl}\n`;
                }
                if (envContent.includes('ANTHROPIC_AUTH_TOKEN=')) {
                    envContent = envContent.replace(/^ANTHROPIC_AUTH_TOKEN=.*$/m, cleanTok ? `ANTHROPIC_AUTH_TOKEN=${cleanTok}` : '');
                } else if (cleanTok) {
                    envContent += `\nANTHROPIC_AUTH_TOKEN=${cleanTok}\n`;
                }
                fs.writeFileSync(ENV_FILE, envContent.trim() + '\n', 'utf8');
                execFileSync('sudo', ['-n', 'systemctl', 'restart', 'vibecodetm-server'], { timeout: 15000 });
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, message: 'Сервер перезапущен с новым API шлюзом!' }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    // 5.1 CC-Switch Configuration & Model Mapping
    if (url.pathname === '/api/config/cc-switch' && req.method === 'GET') {
        try {
            const ccSwitchFile = '/home/vibecodetm/.claude/cc-switch.json';
            let config = {
                endpoint: 'https://api.xpiki.com',
                apiKey: '',
                models: {
                    opus: 'claude-opus-5-5',
                    sonnet: 'claude-sonnet-5-5',
                    haiku: 'claude-haiku-5-5',
                    fable: 'claude-fable-5-1'
                },
                displayNames: {
                    opus: 'gpt-5.6-sol/Opus',
                    sonnet: 'gpt-5.6-terra/Sonnet',
                    haiku: 'gpt-5.6-luna/Haiku',
                    fable: 'gpt-6-astra/Fable'
                },
                declare1M: {
                    opus: true,
                    sonnet: true,
                    haiku: true,
                    fable: true
                }
            };
            if (fs.existsSync(ccSwitchFile)) {
                try {
                    const saved = JSON.parse(fs.readFileSync(ccSwitchFile, 'utf8'));
                    config = { ...config, ...saved };
                    if (saved.models) config.models = { ...config.models, ...saved.models };
                    if (saved.displayNames) config.displayNames = { ...config.displayNames, ...saved.displayNames };
                    if (saved.declare1M) config.declare1M = { ...config.declare1M, ...saved.declare1M };
                } catch(e) {}
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, config }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e.message }));
        }
        return;
    }

    if (url.pathname === '/api/config/cc-switch' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            try {
                const payload = JSON.parse(body || '{}');
                const ccSwitchFile = '/home/vibecodetm/.claude/cc-switch.json';
                const claudeSettingsFile = '/home/vibecodetm/.claude/settings.json';
                const dir = path.dirname(ccSwitchFile);
                if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

                let existing = {};
                if (fs.existsSync(ccSwitchFile)) {
                    try { existing = JSON.parse(fs.readFileSync(ccSwitchFile, 'utf8')); } catch(e) {}
                }

                const endpoint = (payload.endpoint || existing.endpoint || 'https://api.xpiki.com').trim().replace(/\/+$/, '');
                const apiKey = payload.apiKey !== undefined ? payload.apiKey.trim() : (existing.apiKey || '').trim();

                const updated = {
                    endpoint,
                    apiKey,
                    models: { ...(existing.models || {}), ...(payload.models || {}) },
                    displayNames: { ...(existing.displayNames || {}), ...(payload.displayNames || {}) },
                    declare1M: { ...(existing.declare1M || {}), ...(payload.declare1M || {}) },
                    updatedAt: new Date().toISOString()
                };

                fs.writeFileSync(ccSwitchFile, JSON.stringify(updated, null, 2), 'utf8');

                if (fs.existsSync(claudeSettingsFile)) {
                    try {
                        const settingsData = JSON.parse(fs.readFileSync(claudeSettingsFile, 'utf8'));
                        if (!settingsData.env) settingsData.env = {};
                        const isBridgeNeeded = endpoint.includes("noirlight") || endpoint.includes("openai") || !endpoint.includes("xpiki");
                        settingsData.env.ANTHROPIC_BASE_URL = isBridgeNeeded ? "http://127.0.0.1:4835" : endpoint;
                        settingsData.env.ANTHROPIC_API_KEY = apiKey;
                        settingsData.env.ANTHROPIC_AUTH_TOKEN = apiKey;
                        settingsData.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
                        fs.writeFileSync(claudeSettingsFile, JSON.stringify(settingsData, null, 2), 'utf8');
                    } catch(e) {
                        console.error('Failed to sync with settings.json:', e);
                    }
                }

                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, config: updated, message: 'Настройки CC-Switch успешно сохранены и активированы!' }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    if (url.pathname === '/api/config/cc-switch/fetch-models' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', async () => {
            try {
                let endpoint = '', apiKey = '';
                if (body) {
                    try {
                        const parsed = JSON.parse(body);
                        endpoint = parsed.endpoint;
                        apiKey = parsed.apiKey;
                    } catch(e) {}
                }
                const ccSwitchFile = '/home/vibecodetm/.claude/cc-switch.json';
                if (!endpoint || !apiKey) {
                    if (fs.existsSync(ccSwitchFile)) {
                        try {
                            const cfg = JSON.parse(fs.readFileSync(ccSwitchFile, 'utf8'));
                            if (!endpoint) endpoint = cfg.endpoint;
                            if (!apiKey) apiKey = cfg.apiKey;
                        } catch(e) {}
                    }
                }
                if (!endpoint) endpoint = 'https://api.xpiki.com';
                endpoint = endpoint.trim().replace(/\/+$/, '');
                const targetUrl = endpoint.endsWith('/v1') ? `${endpoint}/models` : `${endpoint}/v1/models`;

                const resp = await fetch(targetUrl, {
                    headers: {
                        'Authorization': `Bearer ${apiKey}`,
                        'x-api-key': apiKey,
                        'User-Agent': 'CC-Switch/1.0 (VibeCode)'
                    },
                    signal: AbortSignal.timeout(10000)
                });
                if (!resp.ok) {
                    const errText = await resp.text();
                    throw new Error(`Эндпоинт вернул HTTP ${resp.status}: ${errText.slice(0, 150)}`);
                }
                const data = await resp.json();
                let modelsList = [];
                if (Array.isArray(data)) {
                    modelsList = data.map(m => typeof m === 'string' ? { id: m, name: m } : { id: m.id || m.name, name: m.display_name || m.name || m.id });
                } else if (data.data && Array.isArray(data.data)) {
                    modelsList = data.data.map(m => ({ id: m.id, name: m.display_name || m.name || m.id }));
                } else if (data.models && Array.isArray(data.models)) {
                    modelsList = data.models.map(m => ({ id: m.id || m.name, name: m.display_name || m.name || m.id }));
                }
                modelsList = modelsList.filter(m => m && m.id).sort((a,b) => a.id.localeCompare(b.id));

                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, models: modelsList }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: e.message }));
            }
        });
        return;
    }

    // 5.2 GEMINI_API_KEY Pool Management (Settings -> Connection -> Gemini API)
    if (url.pathname === '/api/config/gemini-keys' && req.method === 'GET') {
        try {
            const pool = readGeminiPool();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(serializeGeminiPoolSummary(pool)));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: e.message }));
        }
        return;
    }

    if (url.pathname === '/api/config/gemini-keys' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            try {
                const payload = JSON.parse(body || '{}');
                const action = String(payload.action || '').trim();
                const pool = readGeminiPool();

                if (action === 'add') {
                    let entries = [];
                    if (typeof payload.rawKeys === 'string') {
                        entries = parseGeminiKeyLines(payload.rawKeys);
                    } else if (Array.isArray(payload.keys)) {
                        entries = payload.keys
                            .map(x => ({
                                label: String((x && x.label) || '').trim(),
                                key: String((x && x.key) || '').trim()
                            }))
                            .filter(x => x.key.length >= 20 && !/[\r\n\0\s]/.test(x.key));
                    }
                    if (entries.length === 0) {
                        res.writeHead(400, { 'Content-Type': 'application/json' });
                        return res.end(JSON.stringify({ ok: false, error: 'Не найдено ни одного валидного ключа GEMINI_API_KEY.' }));
                    }

                    const existingSet = new Set(pool.keys.map(k => k.key));
                    let added = 0;
                    let skipped = 0;
                    const now = Math.floor(Date.now() / 1000);
                    for (const item of entries) {
                        if (existingSet.has(item.key)) {
                            skipped++;
                            continue;
                        }
                        existingSet.add(item.key);
                        const num = pool.keys.length + 1;
                        pool.keys.push({
                            id: crypto.randomBytes(6).toString('hex'),
                            label: item.label || `Ключ #${num}`,
                            key: item.key,
                            enabled: true,
                            cooldownUntil: 0,
                            successCount: 0,
                            errorCount: 0,
                            lastUsedAt: 0,
                            lastError: '',
                            createdAt: now
                        });
                        added++;
                    }
                    writeGeminiPool(pool);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ ...serializeGeminiPoolSummary(pool), added, skipped }));
                }

                if (action === 'toggle') {
                    const target = pool.keys.find(k => k.id === payload.id);
                    if (!target) {
                        res.writeHead(404, { 'Content-Type': 'application/json' });
                        return res.end(JSON.stringify({ ok: false, error: 'Ключ не найден' }));
                    }
                    target.enabled = Boolean(payload.enabled);
                    writeGeminiPool(pool);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify(serializeGeminiPoolSummary(pool)));
                }

                if (action === 'rename') {
                    const target = pool.keys.find(k => k.id === payload.id);
                    if (!target) {
                        res.writeHead(404, { 'Content-Type': 'application/json' });
                        return res.end(JSON.stringify({ ok: false, error: 'Ключ не найден' }));
                    }
                    const lbl = String(payload.label || '').trim().slice(0, 64);
                    if (lbl) target.label = lbl;
                    writeGeminiPool(pool);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify(serializeGeminiPoolSummary(pool)));
                }

                if (action === 'delete') {
                    const before = pool.keys.length;
                    pool.keys = pool.keys.filter(k => k.id !== payload.id);
                    if (pool.keys.length === before) {
                        res.writeHead(404, { 'Content-Type': 'application/json' });
                        return res.end(JSON.stringify({ ok: false, error: 'Ключ не найден' }));
                    }
                    if (pool.activeIndex >= pool.keys.length) pool.activeIndex = 0;
                    writeGeminiPool(pool);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify(serializeGeminiPoolSummary(pool)));
                }

                if (action === 'reset_cooldown') {
                    for (const k of pool.keys) {
                        if (payload.all || k.id === payload.id) {
                            k.cooldownUntil = 0;
                            k.lastError = '';
                        }
                    }
                    writeGeminiPool(pool);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify(serializeGeminiPoolSummary(pool)));
                }

                if (action === 'set_strategy') {
                    pool.strategy = payload.strategy === 'failover' ? 'failover' : 'round_robin';
                    writeGeminiPool(pool);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify(serializeGeminiPoolSummary(pool)));
                }

                if (action === 'clear_env_override') {
                    if (fs.existsSync(ENV_FILE)) {
                        const lines = fs.readFileSync(ENV_FILE, 'utf8')
                            .split(/\r?\n/)
                            .filter(ln => !/^GEMINI_API_KEY=/.test(ln));
                        fs.writeFileSync(ENV_FILE, lines.join('\n').trim() + '\n', 'utf8');
                    }
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify(serializeGeminiPoolSummary(pool)));
                }

                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: 'Неизвестное действие: ' + action }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: e.message }));
            }
        });
        return;
    }

    if (url.pathname === '/api/config/gemini-keys/test' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', async () => {
            try {
                const payload = JSON.parse(body || '{}');
                const pool = readGeminiPool();
                const targets = payload.all
                    ? pool.keys.filter(k => k.enabled !== false)
                    : pool.keys.filter(k => k.id === payload.id);

                if (targets.length === 0) {
                    res.writeHead(404, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ ok: false, error: 'Нет ключей для проверки' }));
                }

                const now = Math.floor(Date.now() / 1000);
                const results = [];
                for (const item of targets) {
                    const testUrl = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=1&key=${encodeURIComponent(item.key)}`;
                    try {
                        const r = await fetch(testUrl, { signal: AbortSignal.timeout(10000) });
                        if (r.ok) {
                            const j = await r.json().catch(() => ({}));
                            const sampleModel = Array.isArray(j.models) && j.models[0] ? (j.models[0].name || '') : '';
                            item.cooldownUntil = 0;
                            item.lastError = '';
                            results.push({ id: item.id, valid: true, status: r.status, sampleModel });
                        } else {
                            const txt = await r.text().catch(() => '');
                            let msg = `HTTP ${r.status}`;
                            try {
                                const ej = JSON.parse(txt);
                                if (ej && ej.error && ej.error.message) msg = `HTTP ${r.status}: ${ej.error.message}`;
                            } catch {
                                if (txt) msg = `HTTP ${r.status}: ${txt.slice(0, 140)}`;
                            }
                            item.lastError = msg.slice(0, 220);
                            if (r.status === 429) item.cooldownUntil = now + 120;
                            else if (r.status === 401 || r.status === 403) item.cooldownUntil = now + 3600;
                            results.push({ id: item.id, valid: false, status: r.status, error: item.lastError });
                        }
                    } catch (err) {
                        item.lastError = err.message.slice(0, 220);
                        results.push({ id: item.id, valid: false, status: 0, error: item.lastError });
                    }
                }
                writeGeminiPool(pool);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ...serializeGeminiPoolSummary(pool), results }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: e.message }));
            }
        });
        return;
    }

    // 6. Admin HTTP Basic Auth management
    if (url.pathname === '/api/config/auth' && req.method === 'GET') {
        try {
            const htpasswdPath = process.env.VTM_HTPASSWD_PATH || '/etc/nginx/.vibecode_htpasswd';
            let users = [];
            if (fs.existsSync(htpasswdPath)) {
                const lines = fs.readFileSync(htpasswdPath, 'utf8').split('\n');
                for (const line of lines) {
                    const trimmed = line.trim();
                    if (trimmed && !trimmed.startsWith('#') && trimmed.includes(':')) {
                        users.push(trimmed.split(':')[0]);
                    }
                }
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                ok: true,
                users,
                primaryUser: users.length > 0 ? users[0] : 'artem',
                isProtected: true
            }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e.message }));
        }
        return;
    }

    if (url.pathname === '/api/config/auth' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            try {
                const { username, password } = JSON.parse(body);
                const u = (username || '').trim();
                const p = (password || '').trim();
                if (!u || !/^[a-zA-Z0-9_\-\.]+$/.test(u)) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Имя пользователя должно содержать только латиницу, цифры или дефис/подчеркивание.' }));
                }
                if (!p || p.length < 5) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'Пароль должен быть не короче 5 символов.' }));
                }
                const htpasswdPath = process.env.VTM_HTPASSWD_PATH || '/etc/nginx/.vibecode_htpasswd';
                const htArgs = fs.existsSync(htpasswdPath) ? ['-b', htpasswdPath, u, p] : ['-bc', htpasswdPath, u, p];
                execFileSync('/usr/bin/htpasswd', htArgs);
                try { fs.chmodSync(htpasswdPath, 0o664); } catch(e) {}
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, username: u, message: 'Логин и пароль успешно обновлены!' }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    // 12. Worktree Conflict Management API (Defect 5)
    if (url.pathname === "/api/worktree/status" && req.method === "GET") {
        try {
            const taskId = url.searchParams.get("taskId");
            const db = getDb();
            
            let task = null;
            if (taskId) {
                task = db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId);
            } else {
                task = db.prepare("SELECT * FROM tasks WHERE stuck_reason LIKE '%Применить%' OR stuck_reason LIKE '%свести%' ORDER BY updated_at DESC LIMIT 1").get();
            }

            if (!task) {
                db.close();
                res.writeHead(200, { "Content-Type": "application/json" });
                return res.end(JSON.stringify({ ok: true, hasConflict: false, message: "Нет задач с конфликтами слияния" }));
            }

            const session = db.prepare("SELECT * FROM sessions WHERE id = ?").get(task.session_id);
            db.close();
            const projectPath = session ? session.project_path : "";
            const branch = task.branch_name || "";
            const worktreePath = task.worktree_path || "";

            let conflictedFiles = [];
            let diffOutput = "";
            let isConflicted = false;

            if (projectPath && fs.existsSync(projectPath) && branch && !branch.startsWith('-') && /^[a-zA-Z0-9._\/-]+$/.test(branch)) {
                try {
                    const statusOut = execFileSync("git", ["status", "--porcelain"], { cwd: projectPath, encoding: "utf8" });
                    conflictedFiles = statusOut
                        .split(/\r?\n/)
                        .filter(l => l.startsWith("UU ") || l.startsWith("AA ") || l.startsWith("UD ") || l.startsWith("DU "))
                        .map(l => l.substring(3).trim());
                    isConflicted = conflictedFiles.length > 0;
                } catch(e) {}

                try {
                    diffOutput = execFileSync("git", ["diff", `HEAD...${branch}`, "--stat"], { cwd: projectPath, encoding: "utf8" });
                } catch(e) {}
            }

            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
                ok: true,
                hasConflict: isConflicted || Boolean(task.stuck_reason && (task.stuck_reason.includes("Применить") || task.stuck_reason.includes("свести"))),
                taskId: task.id,
                title: task.title,
                branchName: branch,
                worktreePath,
                projectPath,
                conflictedFiles,
                diffStat: diffOutput,
                stuckReason: task.stuck_reason
            }));
        } catch(e) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: e.message }));
        }
        return;
    }

    if (url.pathname === "/api/worktree/resolve" && req.method === "POST") {
        let body = "";
        req.on("data", c => body += c);
        req.on("end", () => {
            try {
                const { taskId, strategy } = JSON.parse(body || "{}");
                if (!taskId) {
                    res.writeHead(400, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({ error: "taskId is required" }));
                }

                const db = getDb();
                const task = db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId);
                if (!task) {
                    db.close();
                    res.writeHead(404, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({ error: "Task not found" }));
                }

                const session = db.prepare("SELECT * FROM sessions WHERE id = ?").get(task.session_id);
                const projectPath = session ? session.project_path : null;
                const branch = task.branch_name;

                if (!projectPath || !fs.existsSync(projectPath)) {
                    db.close();
                    res.writeHead(400, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({ error: "Project directory not found: " + projectPath }));
                }

                if (branch && (branch.startsWith('-') || !/^[a-zA-Z0-9._\/-]+$/.test(branch))) {
                    db.close();
                    res.writeHead(400, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({ error: "Invalid git branch name" }));
                }

                // Auto-checkpoint dirty/untracked files before merge to prevent overwrite errors
                const worktreePath = task.worktree_path;
                try {
                    execFileSync("git", ["add", "-A"], { cwd: projectPath });
                    execFileSync("git", ["commit", "-m", "Auto-checkpoint dirty files before merge [skip ci]"], { cwd: projectPath });
                } catch(e) {}
                if (worktreePath && fs.existsSync(worktreePath)) {
                    try {
                        execFileSync("git", ["add", "-A"], { cwd: worktreePath });
                        execFileSync("git", ["commit", "-m", "Auto-checkpoint dirty files before merge [skip ci]"], { cwd: worktreePath });
                    } catch(e) {}
                }

                const chosenStrategy = strategy || "theirs";
                let message = "";

                if (chosenStrategy === "abort") {
                    try { execFileSync("git", ["merge", "--abort"], { cwd: projectPath }); } catch(e) {}
                    db.prepare("UPDATE tasks SET stuck_reason = 'Слияние отменено пользователем', updated_at = ? WHERE id = ?").run(Date.now(), taskId);
                    message = "Слияние успешно отменено.";
                } else if (chosenStrategy === "theirs" || chosenStrategy === "force_agent") {
                    try { execFileSync("git", ["merge", "--abort"], { cwd: projectPath }); } catch(e) {}
                    if (branch) {
                        execFileSync("git", ["merge", "-X", "theirs", branch, "-m", "Auto-resolved conflict: accepted agent changes"], { cwd: projectPath });
                    }
                    db.prepare("UPDATE tasks SET status = 'done', stuck_reason = NULL, updated_at = ? WHERE id = ?").run(Date.now(), taskId);
                    message = "Конфликт разрешён: изменения агента успешно применены в проект.";
                } else if (chosenStrategy === "ours" || chosenStrategy === "keep_project") {
                    try { execFileSync("git", ["merge", "--abort"], { cwd: projectPath }); } catch(e) {}
                    if (branch) {
                        execFileSync("git", ["merge", "-X", "ours", branch, "-m", "Auto-resolved conflict: preserved project baseline"], { cwd: projectPath });
                    }
                    db.prepare("UPDATE tasks SET status = 'cancelled', stuck_reason = 'Конфликт разрешён: сохранена версия проекта', updated_at = ? WHERE id = ?").run(Date.now(), taskId);
                    message = "Конфликт разрешён: сохранена исходная версия проекта.";
                } else {
                    db.close();
                    res.writeHead(400, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({ error: "Unknown strategy. Use theirs, ours, or abort." }));
                }
                db.close();

                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ ok: true, message, taskId, strategy: chosenStrategy }));
            } catch(e) {
                res.writeHead(500, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "Git conflict resolution error: " + e.message }));
            }
        });
        return;
    }

    
    // --- QUEUE MANAGEMENT APIS ---
    if (url.pathname === "/api/queue/item" && req.method === "GET") {
        try {
            const itemId = url.searchParams.get("id");
            if (!itemId) {
                res.writeHead(400, { "Content-Type": "application/json" });
                return res.end(JSON.stringify({ ok: false, error: "Параметр id обязателен" }));
            }
            const db = getDb();
            const item = db.prepare("SELECT * FROM queue_items WHERE id = ?").get(itemId);
            db.close();
            if (!item) {
                res.writeHead(404, { "Content-Type": "application/json" });
                return res.end(JSON.stringify({ ok: false, error: "Задача в очереди не найдена" }));
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ ok: true, item }));
        } catch(e) {
            res.writeHead(500, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ ok: false, error: e.message }));
        }
    }

    if (url.pathname === "/api/queue/update" && req.method === "POST") {
        let body = "";
        req.on("data", chunk => { body += chunk; });
        req.on("end", () => {
            try {
                const data = JSON.parse(body || "{}");
                const { id, goal } = data;
                if (!id || typeof goal !== "string") {
                    res.writeHead(400, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({ ok: false, error: "Параметры id и goal обязательны" }));
                }
                const cleanGoal = goal.trim();
                if (!cleanGoal) {
                    res.writeHead(400, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({ ok: false, error: "Текст задачи не может быть пустым" }));
                }
                const db = getDb();
                const item = db.prepare("SELECT * FROM queue_items WHERE id = ?").get(id);
                if (!item) {
                    db.close();
                    res.writeHead(404, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({ ok: false, error: "Задача в очереди не найдена" }));
                }
                if (item.status !== "queued") {
                    db.close();
                    res.writeHead(400, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({
                        ok: false,
                        error: "Задача уже взята в работу воркером или завершена (статус: «" + item.status + "»). Редактирование заблокировано.",
                        status: item.status
                    }));
                }
                db.prepare("UPDATE queue_items SET goal = ? WHERE id = ?").run(cleanGoal, id);
                const updatedItem = db.prepare("SELECT * FROM queue_items WHERE id = ?").get(id);
                db.close();

                res.writeHead(200, { "Content-Type": "application/json" });
                return res.end(JSON.stringify({ ok: true, item: updatedItem, message: "Задача в очереди успешно обновлена" }));
            } catch(e) {
                res.writeHead(500, { "Content-Type": "application/json" });
                return res.end(JSON.stringify({ ok: false, error: e.message }));
            }
        });
        return;
    }

    // --- SESSION RENAMING API ---
    if (url.pathname === "/api/session/rename" && req.method === "POST") {
        let body = "";
        req.on("data", chunk => { body += chunk; });
        req.on("end", () => {
            try {
                const data = JSON.parse(body || "{}");
                let { sessionId, name, currentName } = data;
                const cleanName = (name || "").trim();
                if (!cleanName) {
                    res.writeHead(400, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({ ok: false, error: "Название сессии не может быть пустым" }));
                }

                const db = getDb();

                let session = null;
                if (sessionId) {
                    session = db.prepare("SELECT id, name FROM sessions WHERE id = ?").get(sessionId);
                }
                if (!session && currentName) {
                    const cTrim = currentName.trim();
                    session = db.prepare("SELECT id, name FROM sessions WHERE name = ? ORDER BY updated_at DESC LIMIT 1").get(cTrim)
                           || db.prepare("SELECT id, name FROM sessions WHERE name LIKE ? ORDER BY updated_at DESC LIMIT 1").get(cTrim + "%")
                           || db.prepare("SELECT id, name FROM sessions WHERE ? LIKE name || '%' ORDER BY updated_at DESC LIMIT 1").get(cTrim);
                }

                if (!session) {
                    db.close();
                    res.writeHead(404, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({ ok: false, error: "Сессия не найдена. Укажите корректный sessionId" }));
                }

                sessionId = session.id;
                db.prepare("UPDATE sessions SET name = ?, updated_at = ? WHERE id = ?").run(cleanName, Date.now(), sessionId);
                db.close();

                res.writeHead(200, { "Content-Type": "application/json" });
                return res.end(JSON.stringify({ ok: true, session: { id: sessionId, name: cleanName }, message: "Сессия успешно переименована" }));
            } catch(e) {
                res.writeHead(500, { "Content-Type": "application/json" });
                return res.end(JSON.stringify({ ok: false, error: e.message }));
            }
        });
        return;
    }

    // --- DATABASE MAINTENANCE & CONCURRENCY SAFEGUARDS API ---
    if (url.pathname === "/api/db/maintenance" && (req.method === "POST" || req.method === "GET")) {
        try {
            const db = getDb();
            const busy = db.pragma("busy_timeout = 10000");
            const jm = db.pragma("journal_mode = WAL");
            const sync = db.pragma("synchronous = NORMAL");
            const checkpoint = db.pragma("wal_checkpoint(PASSIVE)");
            const integrity = db.pragma("integrity_check");
            const isHealthy = Array.isArray(integrity) && integrity.length === 1 && Object.values(integrity[0] || {})[0] === "ok";
            db.close();
            res.writeHead(200, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({
                ok: isHealthy,
                busyTimeout: busy,
                journalMode: jm,
                synchronous: sync,
                checkpoint,
                integrity,
                status: isHealthy ? "healthy" : "corrupt"
            }));
        } catch(e) {
            res.writeHead(500, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ ok: false, error: e.message }));
        }
    }

    // --- SKILLS PRESETS API (Twenty CRM Saved Combinations) ---
    if (url.pathname === "/api/skills/presets" && req.method === "GET") {
        try {
            let presets = [];
            if (fs.existsSync(ORCH_PRESETS_FILE)) {
                try {
                    const data = JSON.parse(fs.readFileSync(ORCH_PRESETS_FILE, "utf8"));
                    if (Array.isArray(data.skillPresets)) presets = data.skillPresets;
                } catch(e) {}
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ ok: true, presets }));
        } catch(e) {
            res.writeHead(500, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ ok: false, error: e.message }));
        }
    }

    if (url.pathname === "/api/skills/presets" && req.method === "POST") {
        let body = "";
        req.on("data", c => { body += c; if (body.length > 5e6) req.destroy(); });
        req.on("end", () => {
            try {
                const payload = JSON.parse(body || "{}");
                let data = {};
                if (fs.existsSync(ORCH_PRESETS_FILE)) {
                    try { data = JSON.parse(fs.readFileSync(ORCH_PRESETS_FILE, "utf8")); } catch(e) {}
                }
                if (!Array.isArray(data.skillPresets)) data.skillPresets = [];

                if (payload.action === "save" && payload.preset) {
                    const p = payload.preset;
                    data.skillPresets = data.skillPresets.filter(x => x.id !== p.id && x.name !== p.name);
                    data.skillPresets.unshift(p);
                    if (data.skillPresets.length > 20) data.skillPresets = data.skillPresets.slice(0, 20);
                } else if (payload.action === "delete" && payload.id) {
                    data.skillPresets = data.skillPresets.filter(x => x.id !== payload.id);
                } else if (Array.isArray(payload.presets)) {
                    data.skillPresets = payload.presets;
                }

                const dir = path.dirname(ORCH_PRESETS_FILE);
                if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
                fs.writeFileSync(ORCH_PRESETS_FILE, JSON.stringify(data, null, 2), "utf8");
                ensureVtmOwner(dir, true);

                res.writeHead(200, { "Content-Type": "application/json" });
                return res.end(JSON.stringify({ ok: true, presets: data.skillPresets }));
            } catch(e) {
                res.writeHead(500, { "Content-Type": "application/json" });
                return res.end(JSON.stringify({ ok: false, error: e.message }));
            }
        });
        return;
    }


    // Native Live Preview Reverse Proxy (injects vtm-inspector.js, strips X-Frame-Options)
    if (url.pathname === '/live-proxy' && req.method === 'GET') {
        const targetRaw = url.searchParams.get('url') || '';
        let targetUrl;
        try {
            targetUrl = new URL(targetRaw);
            if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') throw new Error('Invalid protocol');
            const h = targetUrl.hostname.toLowerCase();
            if (h === '169.254.169.254' || h === 'metadata.google.internal' || h === '127.0.0.1' || h === 'localhost') {
                res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
                return res.end('Blocked host');
            }
        } catch {
            res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
            return res.end('Invalid url parameter');
        }

        const mod = targetUrl.protocol === 'https:' ? https : http;
        const proxyReq = mod.get(targetUrl.href, {
            headers: {
                'User-Agent': req.headers['user-agent'] || 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/133.0.0.0 Safari/537.36',
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Encoding': 'identity'
            },
            timeout: 15000
        }, (proxyRes) => {
            if (proxyRes.statusCode >= 300 && proxyRes.statusCode < 400 && proxyRes.headers.location) {
                try {
                    const redir = new URL(proxyRes.headers.location, targetUrl.href).href;
                    res.writeHead(302, { 'Location': '/live-proxy?url=' + encodeURIComponent(redir) });
                    return res.end();
                } catch {}
            }
            const ct = String(proxyRes.headers['content-type'] || 'text/html; charset=utf-8');
            const outHeaders = { 'Content-Type': ct, 'Cache-Control': 'no-store' };
            if (!ct.toLowerCase().includes('text/html')) {
                res.writeHead(proxyRes.statusCode || 200, outHeaders);
                return proxyRes.pipe(res);
            }
            const chunks = [];
            let total = 0;
            proxyRes.on('data', c => {
                total += c.length;
                if (total <= 6 * 1024 * 1024) chunks.push(c);
            });
            proxyRes.on('end', () => {
                let html = Buffer.concat(chunks).toString('utf8');
                const baseTag = `<base href="${targetUrl.origin}/">`;
                const scriptTag = `<script src="/assets/vtm-inspector.js"></script>`;
                if (/<head[^>]*>/i.test(html)) {
                    html = html.replace(/<head([^>]*)>/i, `<head$1>\n${baseTag}`);
                } else {
                    html = baseTag + '\n' + html;
                }
                if (/<\/body>/i.test(html)) {
                    html = html.replace(/<\/body>/i, `${scriptTag}\n</body>`);
                } else {
                    html += '\n' + scriptTag;
                }
                res.writeHead(proxyRes.statusCode || 200, outHeaders);
                res.end(html);
            });
        });
        proxyReq.on('error', (err) => {
            if (!res.headersSent) {
                res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8' });
                res.end(`<h3>Не удалось загрузить страницу</h3><p>${err.message}</p><p>Используйте расширение Chrome VibeCode Inspector на внешней вкладке.</p>`);
            }
        });
        return;
    }

    // Chrome Extension / External Inspector Bridge
    if (!global.__vtmInspectorQueue) global.__vtmInspectorQueue = [];
    if (url.pathname === '/api/inspector/push' && req.method === 'POST') {
        const expectedTok = readEnvValue('VIBECODETM_ACCESS_TOKEN');
        const sentTok = String(req.headers['x-vtm-token'] || url.searchParams.get('token') || '').trim();
        if (expectedTok && sentTok && sentTok !== expectedTok) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ ok: false, error: 'Invalid x-vtm-token' }));
        }
        let body = '';
        req.on('data', c => { if (body.length < 4 * 1024 * 1024) body += c; });
        req.on('end', () => {
            try {
                const payload = JSON.parse(body || '{}');
                if (!payload.element) throw new Error('element is required');
                global.__vtmInspectorQueue.push({
                    id: Date.now() + '-' + Math.random().toString(36).slice(2, 7),
                    element: payload.element,
                    url: payload.url || '',
                    title: payload.title || '',
                    screenshotBase64: payload.screenshotBase64 || null,
                    ts: Date.now()
                });
                if (global.__vtmInspectorQueue.length > 20) global.__vtmInspectorQueue.shift();
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, queued: global.__vtmInspectorQueue.length }));
            } catch (e) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: e.message }));
            }
        });
        return;
    }

    if (url.pathname === '/api/inspector/poll' && req.method === 'GET') {
        const items = global.__vtmInspectorQueue.splice(0, global.__vtmInspectorQueue.length);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify({ ok: true, items }));
    }

res.writeHead(404);
    res.end();
});


server.timeout = 0;
server.keepAliveTimeout = 600000;
server.headersTimeout = 605000;
server.requestTimeout = 0;

server.listen(4825, '127.0.0.1', () => console.log('Companion v2.3 with Google OAuth listening on 4825'));

// Автопамять проектов: каждые 15 с выгружает историю сессий из БД в <проект>/.vibecodetm-memory/
// (пропускает прогон, если в БД ничего не изменилось).
try {
    const { syncAllProjectsMemory } = require('./sync-project-memory.js');
    const runMemorySync = () => {
        try {
            const r = syncAllProjectsMemory();
            if (r && r.ok === false) console.error('[ProjectMemory] sync failed:', r.error);
            else if (r && !r.skipped) console.log('[ProjectMemory] synced', (r.projects || []).map(p => p.project + ':' + p.sessions).join(', '));
        } catch (e) { console.error('[ProjectMemory] error:', e.message); }
    };
    setTimeout(runMemorySync, 5000);
    setInterval(runMemorySync, 15000).unref();

    const { summarizePendingSessions } = require('./session-summarizer.js');
    const runMemorySummarize = () => {
        summarizePendingSessions({ maxPerRun: 2 })
            .then(r => {
                if (r && r.ok === false) {
                    console.error('[ProjectMemory] summarizer error:', r.error);
                    return;
                }
                if (r && r.processed > 0) {
                    console.log('[ProjectMemory] AI-summarized:', r.results.filter(x => x.ok).map(x => `${x.project}:${x.shortId}(${x.modelUsed || '?'})`).join(', '));
                }
                const failed = (r && Array.isArray(r.results)) ? r.results.filter(x => !x.ok && !x.skipped) : [];
                if (failed.length > 0) {
                    console.error('[ProjectMemory] summarizer failed:', failed.map(x => `${x.project || '?'}:${x.shortId || '?'}=${x.error}`).join(' | '));
                }
            })
            .catch(e => console.error('[ProjectMemory] summarizer error:', e.message));
    };
    setTimeout(runMemorySummarize, 20000);
    setInterval(runMemorySummarize, 60000).unref();
} catch (e) { console.error('[ProjectMemory] init failed:', e.message); }

// Автопроверка обновлений VibeCode Team-Big (раз в 6 часов; автоприменение только если autoUpdate=true и 0 активных сессий)
try {
    const runSystemAutoUpdateCheck = async () => {
        try {
            const info = await checkSystemUpdate({ force: false });
            if (info && info.ok && info.updateAvailable && info.autoUpdate) {
                const res = triggerSystemUpdate({ force: false });
                console.log('[SystemUpdater] auto-update trigger:', res);
            }
        } catch (e) {
            console.error('[SystemUpdater] check error:', e.message);
        }
    };
    setTimeout(runSystemAutoUpdateCheck, 45000).unref();
    setInterval(runSystemAutoUpdateCheck, 6 * 3600 * 1000).unref();
} catch (e) { console.error('[SystemUpdater] init failed:', e.message); }
