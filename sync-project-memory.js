#!/usr/bin/env node
/**
 * sync-project-memory.js
 * Auto-syncs VibeCodeTM SQLite session history into per-project isolated
 * .vibecodetm-memory/ directories (excluded from git via .git/info/exclude)
 * and symlinks them into active worktrees.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const { openMemoryDb, rebuildProjectKnowledgeGraph } = require('./memory-db.js');

const DB_FILE = '/home/vibecodetm/.local/share/vibecodetm/vibecodetm.db';
const PROJECTS_ROOT = '/home/vibecodetm/projects';
const WORKTREES_ROOT = '/home/vibecodetm/.local/share/vibecodetm/worktrees';

let lastWatermark = '';
const { execFileSync } = require('child_process');
const gitFilesCache = new Map();

function gitFilesForCommit(projectPath, sha) {
  if (!sha) return [];
  const key = projectPath + ':' + sha;
  if (gitFilesCache.has(key)) return gitFilesCache.get(key);
  let files = [];
  const run = args => execFileSync('git', ['-C', projectPath, ...args], { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 8 * 1024 * 1024 });
  try {
    files = run(['diff', '--name-only', sha + '^1', sha]).split('\n').map(x => x.trim()).filter(Boolean);
  } catch (e) {
    try { files = run(['show', '--name-only', '--pretty=format:', sha]).split('\n').map(x => x.trim()).filter(Boolean); } catch (e2) { files = []; }
  }
  gitFilesCache.set(key, files);
  return files;
}



const EDIT_TOOLS = ['edit_file', 'write_file', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'replace_file_content', 'multi_replace_file_content'];

function normalizeProjectFile(projectPath, raw) {
  if (!raw || typeof raw !== 'string') return null;
  let f = raw.trim();
  const sessionIdx = f.indexOf('/worktrees/');
  if (sessionIdx !== -1) {
    const m = f.slice(sessionIdx).match(/^\/worktrees\/[^/]+\/session\/(.+)$/);
    if (!m) return null;
    f = m[1];
  } else if (f.startsWith(projectPath + '/')) {
    f = f.slice(projectPath.length + 1);
  } else if (path.isAbsolute(f)) {
    return null;
  }
  f = f.replace(/^\.\//, '');
  if (!f || f.startsWith('..') || /(^|\/)(node_modules|\.git|\.next|\.vibecodetm-memory)(\/|$)/.test(f)) return null;
  return f;
}

const JS_EXT = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const PY_EXT = /\.py$/;
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.next', 'dist', 'build', 'coverage',
  '.vibecodetm-memory', '.playwright-mcp', '.codegraph', '.cursor', '.zcode',
  '.turbo', '.cache', 'out', '.venv', 'venv', 'env', '__pycache__',
  '.pytest_cache', '.mypy_cache', '.scratch', 'logs', 'tmp', '.local',
  '.agy_profiles', '.agy_ineligible_accounts', '.gemini_sessions', '.gemini'
]);

function walkSources(root) {
  const jsFiles = [];
  const pyFiles = [];
  const stack = [''];
  while (stack.length && (jsFiles.length + pyFiles.length) < 25000) {
    const rel = stack.pop();
    let entries;
    try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch (e) { continue; }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        stack.push(rel ? rel + '/' + e.name : e.name);
      } else if (e.isFile()) {
        const fullRel = rel ? rel + '/' + e.name : e.name;
        if (JS_EXT.test(e.name) && !/\.d\.ts$/.test(e.name)) {
          jsFiles.push(fullRel);
        } else if (PY_EXT.test(e.name)) {
          pyFiles.push(fullRel);
        }
      }
    }
  }
  return { jsFiles, pyFiles };
}

function addImportEdge(importedBy, target, importer) {
  if (!target || target === importer) return;
  if (!importedBy.has(target)) importedBy.set(target, new Set());
  importedBy.get(target).add(importer);
}

function stripPythonNoise(src) {
  return src
    .replace(/"""[\s\S]*?"""/g, '""')
    .replace(/'''[\s\S]*?'''/g, "''")
    .replace(/#.*$/gm, '');
}

function parsePythonImports(projectPath, pyFiles, importedBy) {
  if (!pyFiles.length) return;
  const pySet = new Set(pyFiles);

  // Detect candidate Python source roots (repo root + subdirs like backend/, src/, server/, api/)
  const rootSet = new Set(['']);
  for (const f of pyFiles) {
    const parts = f.split('/');
    if (parts.length >= 2 && !['tests', 'test', 'scripts', 'deploy', 'alembic'].includes(parts[0])) {
      rootSet.add(parts[0]);
    }
  }
  const pyRoots = [...rootSet];

  const tryPyMod = (baseDir, modRelPath) => {
    const clean = path.posix.normalize(baseDir ? (modRelPath ? baseDir + '/' + modRelPath : baseDir) : modRelPath);
    if (!clean || clean === '.' || clean.startsWith('..')) return null;
    for (const cand of [clean + '.py', clean + '/__init__.py']) {
      if (pySet.has(cand)) return cand;
    }
    return null;
  };

  const tryFromRoot = (modRelPath) => {
    for (const r of pyRoots) {
      const hit = tryPyMod(r, modRelPath);
      if (hit) return hit;
    }
    return null;
  };

  for (const rel of pyFiles) {
    let src;
    try { src = fs.readFileSync(path.join(projectPath, rel), 'utf8'); } catch { continue; }
    if (src.length > 500000) continue;

    let clean = stripPythonNoise(src);
    clean = clean.replace(/from\s+([.\w]+)\s+import\s*\(([\s\S]*?)\)/g, (_, mod, inner) => {
      return `from ${mod} import ${inner.replace(/\s+/g, ' ')}`;
    });

    // 1. from X import a, b
    const reFrom = /^[\t ]*from\s+([.\w]+)\s+import\s+([^\n;\\]+)/gm;
    let m;
    while ((m = reFrom.exec(clean)) !== null) {
      const modSpec = m[1];
      const items = m[2].split(',').map(x => x.trim().split(/\s+as\s+/)[0].trim()).filter(Boolean);
      const dotMatch = modSpec.match(/^(\.+)(.*)$/);
      if (dotMatch) {
        const dots = dotMatch[1].length;
        const restMod = (dotMatch[2] || '').replace(/\./g, '/');
        let baseDir = path.posix.dirname(rel);
        if (baseDir === '.') baseDir = '';
        for (let d = 1; d < dots; d++) {
          baseDir = baseDir.includes('/') ? path.posix.dirname(baseDir) : '';
        }
        let matchedItem = false;
        for (const it of items) {
          if (it === '*' || !/^\w+$/.test(it)) continue;
          const sub = restMod ? `${restMod}/${it}` : it;
          const hit = tryPyMod(baseDir, sub);
          if (hit) { addImportEdge(importedBy, hit, rel); matchedItem = true; }
        }
        if (!matchedItem && restMod) {
          const hit = tryPyMod(baseDir, restMod);
          if (hit) addImportEdge(importedBy, hit, rel);
        }
      } else {
        const modPath = modSpec.replace(/\./g, '/');
        let matchedItem = false;
        for (const it of items) {
          if (it === '*' || !/^\w+$/.test(it)) continue;
          const hit = tryFromRoot(`${modPath}/${it}`);
          if (hit) { addImportEdge(importedBy, hit, rel); matchedItem = true; }
        }
        if (!matchedItem) {
          const hit = tryFromRoot(modPath);
          if (hit) addImportEdge(importedBy, hit, rel);
        }
      }
    }

    // 2. import a.b, c.d as e
    const reImp = /^[\t ]*import\s+([^\n;\\]+)/gm;
    while ((m = reImp.exec(clean)) !== null) {
      const parts = m[1].split(',').map(x => x.trim().split(/\s+as\s+/)[0].trim()).filter(Boolean);
      for (const modName of parts) {
        if (!/^[.\w]+$/.test(modName)) continue;
        const hit = tryFromRoot(modName.replace(/\./g, '/'));
        if (hit) addImportEdge(importedBy, hit, rel);
      }
    }
  }
}

function buildImportedBy(projectPath) {
  const { jsFiles, pyFiles } = walkSources(projectPath);
  const fileSet = new Set(jsFiles);
  const aliasRootCache = new Map();
  const aliasRootFor = (rel) => {
    let dir = path.posix.dirname(rel);
    const chain = [];
    while (true) {
      if (aliasRootCache.has(dir)) { const v = aliasRootCache.get(dir); chain.forEach(d => aliasRootCache.set(d, v)); return v; }
      chain.push(dir);
      if (fs.existsSync(path.join(projectPath, dir === '.' ? '' : dir, 'tsconfig.json'))) {
        const v = dir === '.' ? 'src' : dir + '/src';
        chain.forEach(d => aliasRootCache.set(d, v));
        return v;
      }
      if (dir === '.' || dir === '') { chain.forEach(d => aliasRootCache.set(d, null)); return null; }
      dir = path.posix.dirname(dir);
    }
  };
  const tryResolve = (base) => {
    const cands = [base];
    const noJs = base.replace(/\.(js|jsx|mjs|cjs)$/, '');
    if (noJs !== base) cands.push(noJs + '.ts', noJs + '.tsx');
    cands.push(base + '.ts', base + '.tsx', base + '.js', base + '.jsx', base + '/index.ts', base + '/index.tsx', base + '/index.js');
    for (const c of cands) if (fileSet.has(c)) return c;
    return null;
  };
  const re = /(?:import|export)\s[^'";]*?from\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)|import\(\s*['"]([^'"]+)['"]\s*\)/g;
  const importedBy = new Map();
  for (const rel of jsFiles) {
    let src;
    try { src = fs.readFileSync(path.join(projectPath, rel), 'utf8'); } catch (e) { continue; }
    if (src.length > 800000) continue;
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(src)) !== null) {
      const spec = m[1] || m[2] || m[3] || m[4];
      if (!spec) continue;
      let target = null;
      if (spec.startsWith('.')) {
        target = tryResolve(path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec)));
      } else if (spec.startsWith('@/') || spec.startsWith('~/')) {
        const root = aliasRootFor(rel);
        if (root) target = tryResolve(root + '/' + spec.slice(2));
      }
      if (target && target !== rel) addImportEdge(importedBy, target, rel);
    }
  }
  parsePythonImports(projectPath, pyFiles, importedBy);
  return { importedBy, total: jsFiles.length + pyFiles.length, jsCount: jsFiles.length, pyCount: pyFiles.length, jsFiles, pyFiles };
}

function buildCapabilitiesManifest(projectPath, jsFiles = [], pyFiles = []) {
  const cap = { services: [], hooks: [], tables: [], routes: [], components: [] };
  const allFiles = [...jsFiles, ...pyFiles];
  for (const rel of allFiles) {
    let src;
    try { src = fs.readFileSync(path.join(projectPath, rel), 'utf8'); } catch (e) { continue; }
    if (src.length > 1000000) continue;

    const isTestFile = /\.(test|spec)\.[a-z0-9]+$/i.test(rel) || /(^|\/)(__tests__|tests|mocks)(\/|$)/i.test(rel);
    if (isTestFile) continue;

    const isReference = /(^|\/)(references|reference|fixtures|examples|vendor)(\/|$)/i.test(rel);
    if (isReference) continue;

    // 1. Services / Classes
    const clsRegex = /(?:export\s+(?:default\s+)?)?class\s+([A-Za-z0-9_]+)/g;
    let cm;
    while ((cm = clsRegex.exec(src)) !== null) {
      const name = cm[1];
      if (!name.endsWith('Test') && !name.endsWith('Spec') && !name.startsWith('Mock') && !/^(for|should|is|if|case|default)$/i.test(name)) {
        cap.services.push({ name, file: rel });
      }
    }

    // 2. React Hooks
    const hookRegex = /export\s+(?:const|function)\s+(use[A-Z][A-Za-z0-9_]+)/g;
    let hm;
    while ((hm = hookRegex.exec(src)) !== null) {
      cap.hooks.push({ name: hm[1], file: rel });
    }

    // 3. React / Vue / UI Components (Anti-Reinvention)
    const isUiFile = /\.(tsx|jsx|vue|svelte)$/i.test(rel) || /(^|\/)(components|modals|dialogs|views|tables|tabs)(\/|$)/i.test(rel);
    if (isUiFile) {
      const compRegex = /(?:export\s+(?:default\s+)?)?(?:function|const)\s+([A-Z][A-Za-z0-9_]+)/g;
      let compM;
      const seenCompsInFile = new Set();
      while ((compM = compRegex.exec(src)) !== null) {
        const cName = compM[1];
        if (cName.length < 3 || seenCompsInFile.has(cName)) continue;
        if (cName.endsWith('Props') || cName.endsWith('State') || cName.endsWith('DTO') || cName.endsWith('Schema') || cName.endsWith('Context')) continue;
        seenCompsInFile.add(cName);

        // Domain classification
        let domain = 'shared';
        const lowRel = rel.toLowerCase();
        if (lowRel.includes('warehouse')) domain = 'Склад';
        else if (lowRel.includes('repair')) domain = 'Ремонты (СЦ)';
        else if (lowRel.includes('crm') || lowRel.includes('deal') || lowRel.includes('contact') || lowRel.includes('lead')) domain = 'CRM';
        else if (lowRel.includes('finance') || lowRel.includes('cashbox') || lowRel.includes('transaction')) domain = 'Финансы';
        else if (lowRel.includes('integration') || lowRel.includes('whatsapp') || lowRel.includes('telegram') || lowRel.includes('max')) domain = 'Интеграции';
        else if (lowRel.includes('setting') || lowRel.includes('admin')) domain = 'Настройки';

        // Extract cyrillic text & dialog titles
        const cyrMatches = src.match(/["'>]([А-Яа-яЁё\s\-]{3,40})["'<]/g) || [];
        const labels = [...new Set(cyrMatches.map(m => m.replace(/["'><]/g, '').trim()).filter(t => t.length >= 3 && !/^(true|false|null|undefined)$/i.test(t)))].slice(0, 6);

        let titleMatch = src.match(/<DialogTitle[^>]*>([^<]+)<\/DialogTitle>/i) ||
                         src.match(/<SheetTitle[^>]*>([^<]+)<\/SheetTitle>/i) ||
                         src.match(/title=["']([^"']{3,50})["']/i);
        let compTitle = titleMatch ? titleMatch[1].trim() : (labels[0] || '');

        cap.components.push({
          name: cName,
          file: rel,
          domain: domain,
          title: compTitle,
          labels: labels
        });
      }
    }

    // 4. DB Tables (Drizzle & Prisma)
    const drizzleRegex = /pgTable\s*\(\s*['"]([a-z0-9_]+)['"]/g;
    let tm;
    while ((tm = drizzleRegex.exec(src)) !== null) {
      cap.tables.push({ name: tm[1], file: rel, orm: 'drizzle' });
    }

    const prismaRegex = /model\s+([A-Za-z0-9_]+)\s*\{/g;
    while ((tm = prismaRegex.exec(src)) !== null) {
      cap.tables.push({ name: tm[1], file: rel, orm: 'prisma' });
    }

    // 5. API Routes
    const routeRegex = /(?:router|app)\.(get|post|put|delete|patch)\(\s*['"]([^'"]+)['"]/g;
    let rm;
    while ((rm = routeRegex.exec(src)) !== null) {
      cap.routes.push({ method: rm[1].toUpperCase(), path: rm[2], file: rel });
    }
  }

  const schemaCandidates = [
    'backend/src/db/schema.sql',
    'backend/db/schema.sql',
    'src/db/schema.sql',
    'db/schema.sql',
    'schema.sql'
  ];
  for (const sc of schemaCandidates) {
    const fullSc = path.join(projectPath, sc);
    if (fs.existsSync(fullSc)) {
      try {
        const sql = fs.readFileSync(fullSc, 'utf8');
        const sqlTableRegex = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?([a-z0-9_"]+)/gi;
        let stm;
        while ((stm = sqlTableRegex.exec(sql)) !== null) {
          const tName = stm[1].replace(/"/g, '');
          if (!cap.tables.some(t => t.name === tName)) {
            cap.tables.push({ name: tName, file: sc, orm: 'sql' });
          }
        }
      } catch (e) {}
    }
  }

  const dedup = (arr) => {
    const seen = new Set();
    return arr.filter(item => {
      const k = item.name ? `${item.name}:${item.file}` : `${item.method}:${item.path}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };

  return {
    services: dedup(cap.services).slice(0, 300),
    hooks: dedup(cap.hooks).slice(0, 300),
    components: dedup(cap.components).slice(0, 400),
    tables: dedup(cap.tables).slice(0, 150),
    routes: dedup(cap.routes).slice(0, 200),
    updatedAt: Date.now()
  };
}

const importCache = new Map();
function getImportedByCached(projectPath) {
  let head = '';
  try { head = execFileSync('git', ['-C', projectPath, 'rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch (e) {}
  const cached = importCache.get(projectPath);
  if (cached && cached.head === head && Date.now() - cached.at < 10 * 60 * 1000) return cached.value;
  const value = buildImportedBy(projectPath);
  importCache.set(projectPath, { head, at: Date.now(), value, headShort: head.slice(0, 7) });
  return value;
}

function redactSecrets(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/\b(sk-[a-zA-Z0-9_\-]{12,}|ghp_[a-zA-Z0-9]{20,}|gho_[a-zA-Z0-9]{20,}|AIza[0-9A-Za-z\-_]{25,}|xox[baprs]-[0-9A-Za-z\-]{10,})\b/g, '[REDACTED_KEY]')
    .replace(/(Bearer\s+)[a-zA-Z0-9._\-]{16,}/gi, '$1[REDACTED_TOKEN]')
    .replace(/((?:API_KEY|AUTH_TOKEN|SECRET|PASSWORD|BOT_TOKEN|DATABASE_URL|REDIS_URL)\s*[:=]\s*['"]?)([^\s'"\n]{6,})/gi, '$1[REDACTED]')
    .replace(/((?:postgres|postgresql|mysql|redis|mongodb):\/\/[^:\s]+:)([^@\s]+)(@)/gi, '$1[REDACTED]$3');
}

function cleanText(text) {
  if (!text || typeof text !== 'string') return '';
  const s = text
    .replace(/\[\[vibecodetm:steps[^\]]*\]\]/g, '')
    .replace(/\r\n/g, '\n')
    .trim();
  return redactSecrets(s);
}

function truncate(text, maxLen) {
  if (!text) return '';
  if (text.length <= maxLen) return text;
  return text.slice(0, maxLen).trimEnd() + '\n... [обрезано]';
}

function fmtDate(ts) {
  if (!ts) return '—';
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return '—';
  const pad = n => String(n).padStart(2, '0');
  const msk = new Date(d.getTime() + 3 * 3600 * 1000);
  return `${msk.getUTCFullYear()}-${pad(msk.getUTCMonth() + 1)}-${pad(msk.getUTCDate())} ${pad(msk.getUTCHours())}:${pad(msk.getUTCMinutes())}`;
}

function oneLine(text, maxLen = 140) {
  const s = cleanText(text).replace(/\s+/g, ' ').trim();
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen - 1).trimEnd() + '…';
}

function isNoiseAssistantMessage(txt) {
  if (!txt || txt.length < 12) return true;
  if (/^API Error:\s*\d{3}/i.test(txt)) return true;
  if (/There's an issue with the selected model/i.test(txt)) return true;
  if (/^Ошибка агента:/i.test(txt)) return true;
  return false;
}

function ensureGitExclude(projectPath) {
  try {
    const excludeFile = path.join(projectPath, '.git', 'info', 'exclude');
    const infoDir = path.dirname(excludeFile);
    if (!fs.existsSync(path.join(projectPath, '.git'))) return;
    if (!fs.existsSync(infoDir)) fs.mkdirSync(infoDir, { recursive: true });
    const content = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, 'utf8') : '';
    const lines = content.split(/\r?\n/).map(l => l.trim());
    if (!lines.includes('.vibecodetm-memory/') && !lines.includes('.vibecodetm-memory')) {
      const prefix = content.length > 0 && !content.endsWith('\n') ? '\n' : '';
      fs.appendFileSync(excludeFile, `${prefix}# VibeCodeTM local auto-memory (never commit)\n.vibecodetm-memory/\n`, 'utf8');
    }
  } catch (e) {
    // Non-fatal
  }
}

function ensureWorktreeSymlink(workDir, memoryDir) {
  if (!workDir || typeof workDir !== 'string') return;
  const resolvedWork = path.resolve(workDir);
  if (!resolvedWork.startsWith(WORKTREES_ROOT + path.sep)) return;
  if (!fs.existsSync(resolvedWork)) return;
  const linkPath = path.join(resolvedWork, '.vibecodetm-memory');
  try {
    const st = fs.lstatSync(linkPath);
    if (st.isSymbolicLink()) {
      if (fs.readlinkSync(linkPath) === memoryDir) return;
      fs.unlinkSync(linkPath);
    } else {
      return;
    }
  } catch (e) {
    // Not present yet
  }
  try {
    fs.symlinkSync(memoryDir, linkPath);
  } catch (e) {
    // Non-fatal
  }
}

function safeJson(str, fallback) {
  try { return str ? JSON.parse(str) : fallback; } catch { return fallback; }
}

function freshnessLabel(freshness, note) {
  if (freshness === 'has_newer_edits') return note ? `🟡 устарело (${note})` : '🟡 есть более свежие правки';
  if (freshness === 'partial') return '⚪ частично/не завершено';
  if (freshness === 'active') return '🟢 актуально';
  return '';
}

function syncAllProjectsMemory({ force = false, projectFilter = null } = {}) {
  if (!fs.existsSync(DB_FILE)) {
    return { ok: false, error: 'vibecodetm.db not found' };
  }

  let db;
  let memDb;
  try {
    db = new Database(DB_FILE, { readonly: true, fileMustExist: true });
    memDb = openMemoryDb();

    const wmRow = db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM sessions) AS scnt,
        (SELECT COALESCE(MAX(updated_at), 0) FROM sessions) AS smax,
        (SELECT COALESCE(MAX(created_at), 0) FROM logs WHERE kind IN ('message', 'applied', 'file_change')) AS lmax
    `).get();
    const watermark = `${wmRow.scnt}:${wmRow.smax}:${wmRow.lmax}`;
    if (!force && !projectFilter && watermark === lastWatermark) {
      return { ok: true, skipped: true, watermark };
    }

    const sessions = db.prepare(`
      SELECT id, name, mode, status, project_path, work_dir, work_branch, engine, model_worker, created_at, updated_at
      FROM sessions
      WHERE project_path IS NOT NULL AND project_path != ''
      ORDER BY updated_at DESC
    `).all();

    const byProject = new Map();
    for (const s of sessions) {
      const resolvedProj = path.resolve(s.project_path);
      if (!resolvedProj.startsWith(PROJECTS_ROOT + path.sep)) continue;
      if (projectFilter && path.basename(resolvedProj).toLowerCase() !== String(projectFilter).toLowerCase()) continue;
      if (!fs.existsSync(resolvedProj) || !fs.statSync(resolvedProj).isDirectory()) continue;
      if (!byProject.has(resolvedProj)) byProject.set(resolvedProj, []);
      byProject.get(resolvedProj).push(s);
    }

    const stmtLogs = db.prepare(`
      SELECT kind, level, payload, created_at
      FROM logs
      WHERE session_id = ? AND kind IN ('message', 'file_change', 'applied', 'system')
      ORDER BY created_at ASC
    `);

    const stmtFileChanges = db.prepare(`
      SELECT DISTINCT fc.file_path, fc.change_type
      FROM file_changes fc
      JOIN agents a ON a.id = fc.agent_id
      WHERE a.session_id = ?
      ORDER BY fc.created_at ASC
    `);

    const stmtEdits = db.prepare(`
      SELECT COALESCE(
               json_extract(payload, '$.input.path'),
               json_extract(payload, '$.input.file_path'),
               json_extract(payload, '$.input.Path'),
               json_extract(payload, '$.input.TargetFile'),
               json_extract(payload, '$.input.AbsolutePath')
             ) AS fp,
             json_extract(payload, '$.name') AS tool
      FROM logs
      WHERE session_id = ? AND kind = 'tool_use'
        AND json_extract(payload, '$.name') IN (${EDIT_TOOLS.map(() => '?').join(',')})
    `);

    const memStmtGetMeta = memDb.prepare(`SELECT source_hash, msg_count FROM sessions_meta WHERE session_id = ?`);
    const memStmtUpsertMeta = memDb.prepare(`
      INSERT INTO sessions_meta(
        session_id, short_id, project_path, project_name, name, mode, status,
        work_branch, engine, model_worker, created_at, updated_at,
        msg_count, files_count, files_json, applied_json, errors_json, source_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        name = excluded.name,
        mode = excluded.mode,
        status = excluded.status,
        work_branch = excluded.work_branch,
        engine = excluded.engine,
        model_worker = excluded.model_worker,
        updated_at = excluded.updated_at,
        msg_count = excluded.msg_count,
        files_count = excluded.files_count,
        files_json = excluded.files_json,
        applied_json = excluded.applied_json,
        errors_json = excluded.errors_json,
        source_hash = excluded.source_hash
    `);
    const memStmtDelMsgs = memDb.prepare(`DELETE FROM session_messages WHERE session_id = ?`);
    const memStmtDelFtsMsg = memDb.prepare(`DELETE FROM fts_messages WHERE session_id = ?`);
    const memStmtInsMsg = memDb.prepare(`INSERT INTO session_messages(session_id, project_path, short_id, seq, role, ts, text) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    const memStmtInsFtsMsg = memDb.prepare(`INSERT INTO fts_messages(session_id, project_path, short_id, seq, role, text) VALUES (?, ?, ?, ?, ?, ?)`);
    const memStmtDelObs = memDb.prepare(`DELETE FROM fts_observations WHERE session_id = ?`);
    const memStmtInsObs = memDb.prepare(`
      INSERT INTO fts_observations(session_id, project_path, short_id, title, summary, changes, contracts, fixes_and_risks, entities, files)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const memStmtLoadSummaries = memDb.prepare(`SELECT * FROM session_summaries WHERE project_path = ?`);
    const memStmtDelHist = memDb.prepare(`DELETE FROM file_history WHERE project_path = ?`);
    const memStmtInsHist = memDb.prepare(`INSERT INTO file_history(project_path, file_path, session_count, sessions_json) VALUES (?, ?, ?, ?)`);
    const memStmtDelImp = memDb.prepare(`DELETE FROM imported_by WHERE project_path = ?`);
    const memStmtInsImp = memDb.prepare(`INSERT INTO imported_by(project_path, target_file, importers_count, importers_json) VALUES (?, ?, ?, ?)`);

    const summary = [];

    for (const [projectPath, projSessions] of byProject.entries()) {
      const projectName = path.basename(projectPath);
      const memoryDir = path.join(projectPath, '.vibecodetm-memory');
      try {
        if (fs.lstatSync(memoryDir).isSymbolicLink()) fs.unlinkSync(memoryDir);
      } catch (e) {}
      const sessionsDir = path.join(memoryDir, 'sessions');
      fs.mkdirSync(sessionsDir, { recursive: true });
      ensureGitExclude(projectPath);

      const summariesMap = new Map();
      for (const sr of memStmtLoadSummaries.all(projectPath)) {
        summariesMap.set(sr.session_id, sr);
      }

      const indexLines = [
        `# ${projectName} — Индекс всех сессий (автопамять VibeCodeTM)`,
        ``,
        `> Обновлено автоматически: **${fmtDate(Date.now())} MSK** | Всего сессий: **${projSessions.length}** | AI-карточек: **${summariesMap.size}**`,
        `> Как пользоваться:`,
        `> 1. Предпочтительно вызывай MCP \`vibecodetm-memory\` (\`memory_search\` → \`memory_timeline\` → \`memory_details\`) — быстрее и точнее чтения больших файлов.`,
        `> 2. Либо открой детали конкретной сессии в \`.vibecodetm-memory/sessions/<ID>.md\` и дайджест \`.vibecodetm-memory/SESSIONS_DIGEST.md\`.`,
        `> 3. Перед правкой файла проверь \`.vibecodetm-memory/FILE_HISTORY.md\` и \`.vibecodetm-memory/IMPORTED_BY.md\`.`,
        ``,
        `| # | Дата (обн.) | ID | Статус / Актуальность | Ветка / Слияние | Название / Суть | Файлов | Детали |`,
        `|---:|---|---|---|---|---|---:|---|`
      ];

      const digestParts = [
        `# ${projectName} — Сводный дайджест всех сессий (${projSessions.length})`,
        ``,
        `> Обновлено: **${fmtDate(Date.now())} MSK**. AI-карточки (${summariesMap.size}/${projSessions.length}) + применённые файлы из базы vibecodetm.`,
        `> Детальные переписки по каждой сессии лежат в \`.vibecodetm-memory/sessions/<ID>.md\`.`,
        ``
      ];

      const fileToSessions = new Map();
      const dbBatchSessions = [];
      let idxNum = 0;
      for (const s of projSessions) {
        idxNum++;
        const shortId = s.id.slice(0, 8);
        const rows = stmtLogs.all(s.id);
        const fcRows = stmtFileChanges.all(s.id);
        const aiSum = summariesMap.get(s.id) || null;

        const userMsgs = [];
        const assistantMsgs = [];
        const appliedEvents = [];
        const errorNotes = [];
        const filesMap = new Map();

        for (const fc of fcRows) {
          if (fc.file_path) filesMap.set(fc.file_path, fc.change_type || 'edit');
        }

        for (const r of rows) {
          let p = null;
          try { p = JSON.parse(r.payload); } catch { p = { text: String(r.payload || '') }; }
          if (!p) continue;

          if (r.kind === 'message') {
            const txt = cleanText(p.text || '');
            if (!txt) continue;
            if (p.role === 'user') {
              userMsgs.push({ ts: r.created_at, text: txt });
            } else if (p.role === 'assistant') {
              if (!isNoiseAssistantMessage(txt)) {
                assistantMsgs.push({ ts: r.created_at, text: txt });
              }
            }
          } else if (r.kind === 'file_change') {
            if (p.path) filesMap.set(p.path, p.changeType || p.change_type || 'edit');
          } else if (r.kind === 'applied') {
            appliedEvents.push({
              ts: r.created_at,
              base: p.baseBranch || 'main',
              commit: (p.mergeCommit || '').slice(0, 7),
              sha: p.mergeCommit || '',
              files: p.files || 0,
              title: oneLine(p.title || '', 100)
            });
          } else if (r.kind === 'system' && r.level === 'error') {
            const errTxt = oneLine(p.text || '', 160);
            if (errTxt && !errorNotes.includes(errTxt)) errorNotes.push(errTxt);
          }
        }

        try {
          for (const e of stmtEdits.all(s.id, ...EDIT_TOOLS)) {
            const nf = normalizeProjectFile(projectPath, e.fp);
            if (nf && !filesMap.has(nf)) filesMap.set(nf, /write|Write/.test(e.tool || '') ? 'write' : 'edit');
          }
        } catch (e) { /* tool_use payloads may be malformed */ }
        for (const a of appliedEvents) {
          for (const f of gitFilesForCommit(projectPath, a.sha)) {
            if (!filesMap.has(f)) filesMap.set(f, 'merged');
          }
        }
        const changedFiles = [...filesMap.keys()];
        for (const f of changedFiles) {
          if (!fileToSessions.has(f)) fileToSessions.set(f, []);
          fileToSessions.get(f).push({ id: shortId, title: oneLine((aiSum && aiSum.title_short) || s.name || '', 50).replace(/\|/g, '/'), ts: s.updated_at });
        }

        const timeline = [
          ...userMsgs.map(m => ({ ...m, role: 'USER' })),
          ...assistantMsgs.map(m => ({ ...m, role: 'ASSISTANT' }))
        ].sort((a, b) => a.ts - b.ts);

        const sourceHash = crypto.createHash('md5')
          .update(`${s.updated_at || 0}:${timeline.length}:${changedFiles.length}:${appliedEvents.length}:${s.status || ''}:${s.name || ''}`)
          .digest('hex');

        dbBatchSessions.push({
          s, shortId, changedFiles, appliedEvents, errorNotes, timeline, sourceHash, aiSum
        });

        const mergeBadge = appliedEvents.length > 0
          ? `✅ влито (${appliedEvents.length}x, последн. \`${appliedEvents[appliedEvents.length - 1].commit || '?'}\`)`
          : (s.work_branch ? `\`${s.work_branch}\`` : '—');
        const displayTitle = oneLine((aiSum && aiSum.title_short) || s.name || (userMsgs[0] && userMsgs[0].text) || 'Без названия', 75).replace(/\|/g, '/');
        const freshText = aiSum ? freshnessLabel(aiSum.freshness, '') : '';
        const statusCell = freshText ? `${s.status || '?'} / ${freshText}` : (s.status || '?');

        indexLines.push(
          `| ${idxNum} | ${fmtDate(s.updated_at)} | \`${shortId}\` | ${statusCell} | ${mergeBadge} | ${displayTitle} | ${changedFiles.length} | \`sessions/${shortId}.md\` |`
        );

        digestParts.push(`---`);
        digestParts.push(`## ${idxNum}. [${shortId}] ${oneLine((aiSum && aiSum.title_short) || s.name || 'Без названия', 110)}`);
        digestParts.push(`- **Статус:** \`${s.status}\`${freshText ? ` (${freshnessLabel(aiSum.freshness, aiSum.superseded_note)})` : ''} | **Режим:** \`${s.mode || 'solo'}\` | **Движок:** \`${s.engine || '?'}\` (${s.model_worker || 'default'}) | **Создана:** ${fmtDate(s.created_at)} | **Обновлена:** ${fmtDate(s.updated_at)}`);
        if (s.work_branch) digestParts.push(`- **Ветка:** \`${s.work_branch}\``);
        if (appliedEvents.length > 0) {
          const lastApp = appliedEvents[appliedEvents.length - 1];
          digestParts.push(`- **Применено в ${lastApp.base}:** ${appliedEvents.length} раз(а), последний коммит \`${lastApp.commit}\` (${lastApp.files} файлов, ${fmtDate(lastApp.ts)})`);
        }
        if (changedFiles.length > 0) {
          const preview = changedFiles.slice(0, 15).map(f => `\`${f}\``).join(', ');
          const more = changedFiles.length > 15 ? ` … (+${changedFiles.length - 15})` : '';
          digestParts.push(`- **Затронутые файлы (${changedFiles.length}):** ${preview}${more}`);
        }

        if (aiSum && aiSum.summary) {
          const changes = safeJson(aiSum.changes_json, []);
          const contracts = safeJson(aiSum.contracts_json, []);
          const fixes = safeJson(aiSum.fixes_and_risks_json, []);
          digestParts.push(`- **AI-резюме:** ${aiSum.summary}`);
          if (changes.length) digestParts.push(`- **Изменения:** ${changes.join('; ')}`);
          if (contracts.length) digestParts.push(`- **Контракты/API/БД:** ${contracts.join('; ')}`);
          if (fixes.length) digestParts.push(`- **Фиксы/риски:** ${fixes.join('; ')}`);
        } else {
          if (userMsgs.length > 0) {
            digestParts.push(`- **Запросы пользователя (${userMsgs.length}):**`);
            for (const um of userMsgs.slice(0, 4)) {
              digestParts.push(`  - [${fmtDate(um.ts)}] ${oneLine(um.text, 220)}`);
            }
          }
          if (assistantMsgs.length > 0) {
            const finalAns = assistantMsgs[assistantMsgs.length - 1];
            digestParts.push(`- **Последний итог агента (${fmtDate(finalAns.ts)}):** ${oneLine(finalAns.text, 500)}`);
          } else if (errorNotes.length > 0) {
            digestParts.push(`- **Ошибки:** ${errorNotes.slice(-2).join(' | ')}`);
          }
        }
        digestParts.push('');

        const detail = [
          `# Сессия ${shortId} — ${oneLine((aiSum && aiSum.title_short) || s.name || 'Без названия', 120)}`,
          ``,
          `- **Полный ID:** \`${s.id}\``,
          `- **Проект:** \`${projectName}\``,
          `- **Статус:** \`${s.status}\`${freshText ? ` (${freshnessLabel(aiSum.freshness, aiSum.superseded_note)})` : ''} | **Режим:** \`${s.mode || 'solo'}\` | **Движок:** \`${s.engine || '?'}\` / \`${s.model_worker || 'default'}\``,
          `- **Ветка:** \`${s.work_branch || '—'}\``,
          `- **Создана:** ${fmtDate(s.created_at)} MSK | **Обновлена:** ${fmtDate(s.updated_at)} MSK`,
          ``
        ];

        if (aiSum && aiSum.summary) {
          const changes = safeJson(aiSum.changes_json, []);
          const contracts = safeJson(aiSum.contracts_json, []);
          const fixes = safeJson(aiSum.fixes_and_risks_json, []);
          detail.push(`## AI-карточка сессии (${aiSum.model_used || 'llm'})`);
          detail.push(aiSum.summary);
          if (changes.length) {
            detail.push('', '**Что изменено:**');
            changes.forEach(c => detail.push(`- ${c}`));
          }
          if (contracts.length) {
            detail.push('', '**Контракты / API / БД:**');
            contracts.forEach(c => detail.push(`- ${c}`));
          }
          if (fixes.length) {
            detail.push('', '**Фиксы и риски:**');
            fixes.forEach(c => detail.push(`- ${c}`));
          }
          detail.push('');
        }

        if (appliedEvents.length > 0) {
          detail.push(`## Применённые слияния (Merge → ${appliedEvents[0].base})`);
          for (const a of appliedEvents) {
            detail.push(`- [${fmtDate(a.ts)}] коммит \`${a.commit}\` (${a.files} файлов) — ${a.title}`);
          }
          detail.push('');
        }

        if (changedFiles.length > 0) {
          detail.push(`## Изменённые файлы (${changedFiles.length})`);
          for (const f of changedFiles) {
            detail.push(`- \`${f}\` (${filesMap.get(f)})`);
          }
          detail.push('');
        }

        if (errorNotes.length > 0) {
          detail.push(`## Зафиксированные сбои (${errorNotes.length})`);
          for (const e of errorNotes.slice(-6)) {
            detail.push(`- ${e}`);
          }
          detail.push('');
        }

        detail.push(`## Хронология диалога (запросов: ${userMsgs.length}, содержательных ответов: ${assistantMsgs.length})`);
        detail.push('');

        const maxEntries = 40;
        const selected = timeline.length > maxEntries
          ? [...timeline.slice(0, 12), { role: 'GAP', count: timeline.length - maxEntries }, ...timeline.slice(-(maxEntries - 12))]
          : timeline;

        for (const item of selected) {
          if (item.role === 'GAP') {
            detail.push(`> ... пропущено ${item.count} промежуточных реплик ...`);
            detail.push('');
            continue;
          }
          detail.push(`### ${item.role === 'USER' ? '👤 Пользователь' : '🤖 Агент'} (${fmtDate(item.ts)})`);
          detail.push(truncate(item.text, item.role === 'USER' ? 1600 : 2400));
          detail.push('');
        }

        fs.writeFileSync(path.join(sessionsDir, `${shortId}.md`), detail.join('\n'), 'utf8');

        if (s.work_dir) {
          ensureWorktreeSymlink(s.work_dir, memoryDir);
        }
      }

      const hist = [...fileToSessions.entries()]
        .filter(([f]) => !/(^|\/)(node_modules|\.next|dist|package-lock\.json|pnpm-lock\.yaml)(\/|$)/.test(f))
        .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
        .slice(0, 400);
      const histLines = [
        `# ${projectName} — История правок по файлам (кто и когда трогал)`,
        ``,
        `> Обновлено: **${fmtDate(Date.now())} MSK**. Файлы отсортированы по числу сессий, которые их меняли: сверху — «горячие точки», где чаще всего чинят и ломают.`,
        `> Это история изменений, а НЕ карта использования. Где функция вызывается — смотри grep / codegraph по коду.`,
        ``,
        `| Файл | Сессий | Какие сессии (ID — название) |`,
        `|---|---:|---|`
      ];
      for (const [f, arr] of hist) {
        const list = arr.slice(0, 8).map(x => `\`${x.id}\` ${x.title}`).join('; ') + (arr.length > 8 ? ` … +${arr.length - 8}` : '');
        histLines.push(`| \`${f}\` | ${arr.length} | ${list} |`);
      }

      let impRows = [];
      try {
        const { importedBy, total, jsCount, pyCount } = getImportedByCached(projectPath);
        impRows = [...importedBy.entries()].sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0])).slice(0, 700);
        const ib = [
          `# ${projectName} — Карта импортов: кто подключает файл (reverse imports)`,
          ``,
          `> Обновлено: **${fmtDate(Date.now())} MSK**, состояние основной ветки проекта. Просканировано исходников: **${total}** (JS/TS: ${jsCount}, Python: ${pyCount}).`,
          `> Использование: перед правкой файла найди его здесь — это список файлов, которые его импортируют и могут сломаться.`,
          `> Ограничение: это связи на уровне файлов (статические import/require/from-import). Вызовы конкретной функции, роуты, SQL и динамические обращения ищи через grep / codegraph.`,
          ``,
          `| Файл | Импортируют (шт.) | Кто импортирует |`,
          `|---|---:|---|`
        ];
        for (const [f, set] of impRows) {
          const arr = [...set].sort();
          ib.push(`| \`${f}\` | ${arr.length} | ${arr.slice(0, 12).map(x => `\`${x}\``).join(', ')}${arr.length > 12 ? ` … +${arr.length - 12}` : ''} |`);
        }
        fs.writeFileSync(path.join(memoryDir, 'IMPORTED_BY.md'), ib.join('\n') + '\n', 'utf8');

        // Build deterministic capabilities manifest (services, hooks, DB tables)
        let projectCaps = null;
        try {
          const { jsFiles, pyFiles } = getImportedByCached(projectPath);
          const caps = buildCapabilitiesManifest(projectPath, jsFiles, pyFiles);
          projectCaps = caps;
          fs.writeFileSync(path.join(memoryDir, 'CAPABILITIES.json'), JSON.stringify(caps, null, 2) + '\n', 'utf8');

          // Generate human & agent readable COMPONENTS_MAP.md
          if (caps && caps.components && caps.components.length > 0) {
            const byDomain = new Map();
            for (const c of caps.components) {
              const dom = c.domain || 'Общие';
              if (!byDomain.has(dom)) byDomain.set(dom, []);
              byDomain.get(dom).push(c);
            }
            const mapLines = [
              `# ${projectName} — Карта готовых компонентов проекта (Anti-Reinvention Map)`,
              ``,
              `> Обновлено: **${fmtDate(Date.now())} MSK**. Всего найдено готовых UI-компонентов: **${caps.components.length}**, сервисов: **${caps.services.length}**, хуков: **${caps.hooks.length}**.`,
              `> **ПРАВИЛО ПЕРЕИСПОЛЬЗОВАНИЯ:** Перед написанием новой модалки, таблицы, формы или селектора проверь этот список. КАТЕГОРИЧЕСКИ ЗАПРЕЩЕНО писать дубликаты! Импортируй и переиспользуй существующие компоненты.`,
              ``
            ];
            for (const [dom, list] of byDomain.entries()) {
              mapLines.push(`## Домен: ${dom}`);
              mapLines.push(`| Компонент | Файл | Описание / Ключевые слова |`);
              mapLines.push(`|---|---|---|`);
              for (const c of list.slice(0, 35)) {
                const desc = [c.title, (c.labels || []).slice(0, 3).join(', ')].filter(Boolean).join(' — ');
                mapLines.push(`| \`${c.name}\` | \`${c.file}\` | ${desc.replace(/\|/g, '/')} |`);
              }
              mapLines.push(``);
            }
            fs.writeFileSync(path.join(memoryDir, 'COMPONENTS_MAP.md'), mapLines.join('\n') + '\n', 'utf8');
          }
        } catch (capErr) {
          console.error('[ProjectMemory] capabilities manifest failed for', projectName, capErr.message);
        }
      } catch (e) {
        console.error('[ProjectMemory] imported-by failed for', projectName, e.message);
      }

      // Sync project slice into memory.db inside one atomic transaction
      const writeMemTx = memDb.transaction(() => {
        for (const item of dbBatchSessions) {
          const { s, shortId, changedFiles, appliedEvents, errorNotes, timeline, sourceHash, aiSum } = item;
          const prev = memStmtGetMeta.get(s.id);
          const needMsgs = !prev || prev.source_hash !== sourceHash || prev.msg_count !== timeline.length;

          memStmtUpsertMeta.run(
            s.id, shortId, projectPath, projectName, s.name || '', s.mode || '', s.status || '',
            s.work_branch || '', s.engine || '', s.model_worker || '',
            s.created_at || 0, s.updated_at || 0,
            timeline.length, changedFiles.length,
            JSON.stringify(changedFiles), JSON.stringify(appliedEvents), JSON.stringify(errorNotes),
            sourceHash
          );

          if (needMsgs) {
            memStmtDelMsgs.run(s.id);
            memStmtDelFtsMsg.run(s.id);
            for (let seq = 0; seq < timeline.length; seq++) {
              const m = timeline[seq];
              memStmtInsMsg.run(s.id, projectPath, shortId, seq, m.role, m.ts || 0, m.text);
              memStmtInsFtsMsg.run(s.id, projectPath, shortId, seq, m.role, m.text);
            }
          }

          memStmtDelObs.run(s.id);
          if (aiSum && aiSum.summary) {
            memStmtInsObs.run(
              s.id, projectPath, shortId,
              [aiSum.title_short, s.name].filter(Boolean).join(' | '),
              aiSum.summary,
              safeJson(aiSum.changes_json, []).join('\n'),
              safeJson(aiSum.contracts_json, []).join('\n'),
              safeJson(aiSum.fixes_and_risks_json, []).join('\n'),
              safeJson(aiSum.entities_json, []).join(' '),
              changedFiles.join(' ')
            );
          } else {
            const firstUser = timeline.find(m => m.role === 'USER');
            const lastAns = [...timeline].reverse().find(m => m.role === 'ASSISTANT');
            memStmtInsObs.run(
              s.id, projectPath, shortId,
              s.name || shortId,
              oneLine((lastAns && lastAns.text) || (firstUser && firstUser.text) || '', 400),
              '', '', errorNotes.join('\n'), '',
              changedFiles.join(' ')
            );
          }
        }

        memStmtDelHist.run(projectPath);
        for (const [f, arr] of hist) {
          memStmtInsHist.run(projectPath, f, arr.length, JSON.stringify(arr.slice(0, 20)));
        }

        memStmtDelImp.run(projectPath);
        for (const [f, set] of impRows) {
          const arr = [...set].sort();
          memStmtInsImp.run(projectPath, f, arr.length, JSON.stringify(arr));
        }

        rebuildProjectKnowledgeGraph(memDb, projectPath);
      });
      writeMemTx();

      fs.writeFileSync(path.join(memoryDir, 'FILE_HISTORY.md'), histLines.join('\n') + '\n', 'utf8');
      fs.writeFileSync(path.join(memoryDir, 'SESSIONS_INDEX.md'), indexLines.join('\n') + '\n', 'utf8');
      fs.writeFileSync(path.join(memoryDir, 'SESSIONS_DIGEST.md'), digestParts.join('\n') + '\n', 'utf8');
      try {
        let capsForState = null;
        try {
          const capFile = path.join(memoryDir, 'CAPABILITIES.json');
          if (fs.existsSync(capFile)) capsForState = JSON.parse(fs.readFileSync(capFile, 'utf8'));
        } catch (e) {}
        const currentStateMd = buildCurrentStateMarkdown({
          projectName,
          projectPath,
          projSessions,
          summariesMap,
          hist,
          caps: capsForState,
          fmtDateFn: fmtDate,
        });
        fs.writeFileSync(path.join(memoryDir, 'CURRENT_STATE.md'), currentStateMd, 'utf8');
      } catch (csErr) {
        console.error('[ProjectMemory] CURRENT_STATE.md failed for', projectName, csErr.message);
      }

      summary.push({ project: projectName, sessions: projSessions.length, summaries: summariesMap.size, memoryDir });
    }

    if (!projectFilter) lastWatermark = watermark;
    return { ok: true, skipped: false, watermark, projects: summary };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    if (memDb) {
      try { memDb.close(); } catch {}
    }
    if (db) {
      try { db.close(); } catch {}
    }
  }
}

function detectProjectStackLines(projectPath) {
  const lines = [];
  const pkgCandidates = ['package.json', 'backend/package.json', 'frontend/package.json', 'web/package.json'];
  const keyLibs = ['next', 'react', 'vue', 'nuxt', 'svelte', 'fastify', 'express', 'nestjs', '@nestjs/core', 'drizzle-orm', 'prisma', '@prisma/client', 'pg', 'ioredis', 'redis', 'tailwindcss', 'better-sqlite3', 'playwright'];
  for (const rel of pkgCandidates) {
    const fp = path.join(projectPath, rel);
    if (!fs.existsSync(fp)) continue;
    try {
      const pkg = JSON.parse(fs.readFileSync(fp, 'utf8'));
      const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      const picked = keyLibs.filter((k) => allDeps[k]);
      const label = rel === 'package.json' ? (pkg.name || 'root') : rel.replace('/package.json', '');
      if (picked.length > 0 || pkg.name) {
        lines.push(`- **${label}** (\`${rel}\`): ${picked.length ? picked.join(', ') : (pkg.name || 'Node.js')}`);
      }
    } catch (e) {}
  }
  if (fs.existsSync(path.join(projectPath, 'pyproject.toml')) || fs.existsSync(path.join(projectPath, 'requirements.txt'))) {
    lines.push('- **Python**: обнаружен `pyproject.toml`/`requirements.txt`');
  }
  if (fs.existsSync(path.join(projectPath, 'Cargo.toml'))) lines.push('- **Rust**: обнаружен `Cargo.toml`');
  if (fs.existsSync(path.join(projectPath, 'go.mod'))) lines.push('- **Go**: обнаружен `go.mod`');
  const compose = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml'].find((f) => fs.existsSync(path.join(projectPath, f)));
  if (compose) lines.push(`- **Docker**: \`${compose}\``);
  return lines;
}

function buildCurrentStateMarkdown({ projectName, projectPath, projSessions = [], summariesMap = new Map(), hist = [], caps = null, fmtDateFn = fmtDate }) {
  const safeParseArr = (val) => {
    if (Array.isArray(val)) return val;
    try {
      const parsed = JSON.parse(val || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };
  const clip = (str, n) => {
    const s = String(str || '').replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  };

  const out = [
    `# ${projectName} — Актуальное состояние проекта (CURRENT_STATE)`,
    ``,
    `> Обновлено: **${fmtDateFn(Date.now())} MSK** | Сессий: **${projSessions.length}** | AI-карточек: **${summariesMap.size}**`,
    `> Читай этот файл **первым** на старте любой новой сессии. Для глубокого поиска используй MCP \`vibecodetm-memory\` (\`memory_search\` → \`memory_timeline\` → \`memory_details\`).`,
    ``,
  ];

  // 1. Stack & Git
  const stackLines = detectProjectStackLines(projectPath);
  if (stackLines.length > 0) {
    out.push('## 1. Стек', ...stackLines, '');
  }
  try {
    const branch = execFileSync('git', ['-C', projectPath, 'branch', '--show-current'], { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const logRaw = execFileSync('git', ['-C', projectPath, 'log', '-n', '6', '--date=short', '--pretty=format:%h %ad %s'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (branch || logRaw) {
      out.push(`## 2. Git (${branch || 'detached'})`);
      if (logRaw) {
        for (const l of logRaw.split('\n').filter(Boolean)) out.push(`- \`${l}\``);
      }
      out.push('');
    }
  } catch (e) {}

  // 2. Last 6 AI session cards (newest first)
  const ordered = [...projSessions].sort((a, b) => Number(b.updated_at || 0) - Number(a.updated_at || 0));
  const withSum = ordered.filter((s) => summariesMap.has(s.id));
  const picked = (withSum.length > 0 ? withSum : ordered).slice(0, 6);
  if (picked.length > 0) {
    out.push('## 3. Последние сессии и AI-карточки');
    for (const s of picked) {
      const shortId = String(s.id || '').slice(0, 8);
      const ai = summariesMap.get(s.id) || null;
      const title = clip((ai && ai.title_short) || s.name || shortId, 110);
      const dt = fmtDateFn(s.updated_at);
      out.push(`### [\`${shortId}\`] ${title} (${dt}, ${s.status || '—'})`);
      if (ai) {
        if (ai.summary) out.push(clip(ai.summary, 320));
        const changes = safeParseArr(ai.changes_json).slice(0, 4);
        if (changes.length) {
          out.push('**Изменения:** ' + changes.map((x) => clip(x, 120)).join('; '));
        }
        const contracts = safeParseArr(ai.contracts_json).slice(0, 3);
        if (contracts.length) {
          out.push('**Контракты/API/БД:** ' + contracts.map((x) => clip(x, 120)).join('; '));
        }
        const risks = safeParseArr(ai.fixes_and_risks_json).slice(0, 2);
        if (risks.length) {
          out.push('**Фиксы/риски:** ' + risks.map((x) => clip(x, 130)).join('; '));
        }
      } else {
        out.push('*(AI-карточка ещё в очереди суммаризации — детали в `sessions/' + shortId + '.md`)*');
      }
      out.push('');
    }
  }

  // 3. Hotspots & Capabilities counts
  if (Array.isArray(hist) && hist.length > 0) {
    out.push('## 4. Горячие файлы (чаще всего правились)');
    for (const [file, arr] of hist.slice(0, 10)) {
      const cnt = Array.isArray(arr) ? arr.length : 0;
      out.push(`- \`${file}\` (${cnt} сессий)`);
    }
    out.push('');
  }
  if (caps && (caps.components || caps.services || caps.hooks)) {
    const compCnt = Array.isArray(caps.components) ? caps.components.length : 0;
    const svcCnt = Array.isArray(caps.services) ? caps.services.length : 0;
    const hookCnt = Array.isArray(caps.hooks) ? caps.hooks.length : 0;
    out.push(`**Карта кода:** UI-компоненты: **${compCnt}**, сервисы: **${svcCnt}**, хуки: **${hookCnt}**. Перед написанием нового проверяй \`.vibecodetm-memory/COMPONENTS_MAP.md\` и \`.vibecodetm-memory/IMPORTED_BY.md\`.`, '');
  }

  // 4. Fresh tail of docs/PROJECT_MEMORY.md (never head-truncated!)
  const pmCandidates = [
    path.join(projectPath, 'docs', 'PROJECT_MEMORY.md'),
    path.join(projectPath, 'PROJECT_MEMORY.md'),
  ];
  for (const pmPath of pmCandidates) {
    if (!fs.existsSync(pmPath)) continue;
    try {
      const raw = fs.readFileSync(pmPath, 'utf8').trim();
      if (!raw) continue;
      const kb = Math.max(1, Math.round(Buffer.byteLength(raw, 'utf8') / 1024));
      let tail = raw;
      if (raw.length > 3200) {
        const sliced = raw.slice(-3200);
        const nl = sliced.indexOf('\n');
        tail = nl !== -1 && nl < 400 ? sliced.slice(nl + 1) : sliced;
      }
      const relPm = path.relative(projectPath, pmPath);
      out.push(`## 5. Свежий хвост \`${relPm}\` (всего ${kb} КБ)`);
      out.push(tail, '');
      break;
    } catch (e) {}
  }

  let md = out.join('\n') + '\n';
  if (Buffer.byteLength(md, 'utf8') > 14000) {
    while (Buffer.byteLength(md, 'utf8') > 13800) {
      md = md.slice(0, Math.floor(md.length * 0.92));
    }
    md += '\n\n*(обрезано до 14 КБ — полная история в `SESSIONS_DIGEST.md` и MCP `vibecodetm-memory`)*\n';
  }
  return md;
}

module.exports = { syncAllProjectsMemory, buildCurrentStateMarkdown };

if (require.main === module) {
  const force = process.argv.includes('--force');
  const pIdx = process.argv.indexOf('--project');
  const projectFilter = pIdx !== -1 && process.argv[pIdx + 1] ? process.argv[pIdx + 1] : null;
  const res = syncAllProjectsMemory({ force, projectFilter });
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}
