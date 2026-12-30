#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const DEFAULT_MEMORY_DB = process.env.VTM_MEMORY_DB || path.join(os.homedir(), '.local', 'share', 'vibecodetm', 'memory.db');
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.next', 'dist', 'build', 'coverage',
  '.vibecodetm-memory', '.venv', 'venv', '__pycache__', '.turbo', '.cache', 'out',
]);
const TEST_FILE_RE = /(?:^|\/)(?:tests?|__tests__)\/.*\.(?:[jt]sx?|mjs|cjs|py)$|\.(?:test|spec)\.[jt]sx?$|(?:^|\/)test_[^/]+\.py$/i;

function safeGit(cwd, args) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 2 * 1024 * 1024,
    }).trim();
  } catch (_) {
    return '';
  }
}

function resolveCanonicalProjectRoot(cwd) {
  const absCwd = path.resolve(cwd);
  const commonDir = safeGit(absCwd, ['rev-parse', '--git-common-dir']);
  if (commonDir) {
    const absCommon = path.isAbsolute(commonDir) ? commonDir : path.resolve(absCwd, commonDir);
    if (path.basename(absCommon) === '.git') {
      return path.dirname(absCommon);
    }
  }
  const top = safeGit(absCwd, ['rev-parse', '--show-toplevel']);
  return top ? path.resolve(top) : absCwd;
}

function findMemoryDir(cwd, projectRoot) {
  const candidates = [
    path.join(cwd, '.vibecodetm-memory'),
    path.join(projectRoot, '.vibecodetm-memory'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  return null;
}

function normalizeRel(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').trim();
}

function parseImportedByMd(mdText) {
  const map = new Map();
  if (!mdText) return map;
  for (const line of mdText.split(/\r?\n/)) {
    if (!line.startsWith('| `')) continue;
    const cols = line.split('|').map((s) => s.trim());
    if (cols.length < 4) continue;
    const target = normalizeRel(cols[1].replace(/^`|`$/g, ''));
    if (!target) continue;
    const imps = [];
    const re = /`([^`]+)`/g;
    let m;
    while ((m = re.exec(cols[3])) !== null) {
      const imp = normalizeRel(m[1]);
      if (imp) imps.push(imp);
    }
    map.set(target, imps);
  }
  return map;
}

function parseFileHistoryMd(mdText) {
  const map = new Map();
  if (!mdText) return map;
  for (const line of mdText.split(/\r?\n/)) {
    if (!line.startsWith('| `')) continue;
    const cols = line.split('|').map((s) => s.trim());
    if (cols.length < 4) continue;
    const file = normalizeRel(cols[1].replace(/^`|`$/g, ''));
    const count = parseInt(cols[2], 10) || 0;
    if (!file || count <= 0) continue;
    const sessions = [];
    const rawParts = cols[3].split(';').map((s) => s.trim()).filter(Boolean);
    for (const part of rawParts.slice(0, 6)) {
      const m = part.match(/`([^`]+)`\s*(.*)/);
      if (m) sessions.push({ id: m[1], title: m[2].trim() });
      else sessions.push({ id: '', title: part });
    }
    map.set(file, { count, sessions });
  }
  return map;
}

function loadMapsFromMemoryDb(projectRoot, memoryDbPath) {
  if (!memoryDbPath || !fs.existsSync(memoryDbPath)) return null;
  let Database;
  try {
    Database = require('better-sqlite3');
  } catch (_) {
    try {
      Database = require('/opt/vibecodetm-server/node_modules/better-sqlite3');
    } catch (__) {
      return null;
    }
  }
  let db;
  try {
    db = new Database(memoryDbPath, { readonly: true });
    const impRows = db.prepare('SELECT target_file, importers_json FROM imported_by WHERE project_path = ?').all(projectRoot);
    const histRows = db.prepare('SELECT file_path, session_count, sessions_json FROM file_history WHERE project_path = ?').all(projectRoot);
    if (!impRows.length && !histRows.length) return null;

    const importedByMap = new Map();
    for (const r of impRows) {
      try {
        const arr = JSON.parse(r.importers_json || '[]');
        importedByMap.set(normalizeRel(r.target_file), Array.isArray(arr) ? arr.map(normalizeRel) : []);
      } catch (_) {}
    }

    const historyMap = new Map();
    for (const r of histRows) {
      try {
        const arr = JSON.parse(r.sessions_json || '[]');
        historyMap.set(normalizeRel(r.file_path), {
          count: Number(r.session_count || 0),
          sessions: Array.isArray(arr) ? arr : [],
        });
      } catch (_) {}
    }
    return { importedByMap, historyMap, source: 'memory.db' };
  } catch (_) {
    return null;
  } finally {
    if (db) {
      try { db.close(); } catch (_) {}
    }
  }
}

function loadProjectMaps(cwd, projectRoot, opts = {}) {
  const memDbPath = opts.memoryDbPath !== undefined ? opts.memoryDbPath : DEFAULT_MEMORY_DB;
  const fromDb = loadMapsFromMemoryDb(projectRoot, memDbPath);
  if (fromDb) return fromDb;

  const memDir = findMemoryDir(cwd, projectRoot);
  const importedByMap = new Map();
  const historyMap = new Map();
  if (memDir) {
    const ibPath = path.join(memDir, 'IMPORTED_BY.md');
    if (fs.existsSync(ibPath)) {
      try {
        for (const [k, v] of parseImportedByMd(fs.readFileSync(ibPath, 'utf8'))) {
          importedByMap.set(k, v);
        }
      } catch (_) {}
    }
    const fhPath = path.join(memDir, 'FILE_HISTORY.md');
    if (fs.existsSync(fhPath)) {
      try {
        for (const [k, v] of parseFileHistoryMd(fs.readFileSync(fhPath, 'utf8'))) {
          historyMap.set(k, v);
        }
      } catch (_) {}
    }
  }
  return { importedByMap, historyMap, source: memDir ? 'markdown' : 'none' };
}

function walkTestFiles(root) {
  const found = [];
  const stack = [''];
  let visited = 0;
  while (stack.length && visited < 8000) {
    const rel = stack.pop();
    const abs = rel ? path.join(root, rel) : root;
    let entries;
    try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch (_) { continue; }
    for (const ent of entries) {
      visited++;
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name)) stack.push(rel ? `${rel}/${ent.name}` : ent.name);
      } else if (ent.isFile()) {
        const fileRel = normalizeRel(rel ? `${rel}/${ent.name}` : ent.name);
        if (TEST_FILE_RE.test(fileRel)) found.push(fileRel);
      }
    }
  }
  return found;
}

function resolveInputFile(cwd, raw, knownKeys) {
  const cleaned = normalizeRel(raw);
  if (!cleaned) return '';
  if (path.isAbsolute(raw)) {
    const rel = normalizeRel(path.relative(cwd, raw));
    if (!rel.startsWith('..')) return rel;
  }
  if (knownKeys.has(cleaned)) return cleaned;
  if (fs.existsSync(path.join(cwd, cleaned))) return cleaned;

  const base = path.basename(cleaned).toLowerCase();
  const matches = [...knownKeys].filter((k) => path.basename(k).toLowerCase() === base || k.toLowerCase().endsWith('/' + cleaned.toLowerCase()));
  if (matches.length === 1) return matches[0];
  return cleaned;
}

function getStem(filePath) {
  let base = path.basename(filePath).toLowerCase();
  base = base.replace(/\.(?:test|spec)\.[jt]sx?$/i, '');
  base = base.replace(/\.(?:[jt]sx?|mjs|cjs|py|go|rs)$/i, '');
  base = base.replace(/\.(?:service|routes|controller|module|types|schema|utils|helper|hook)$/i, '');
  return base;
}

function collectGitModifiedFiles(cwd) {
  const files = new Set();
  for (const args of [
    ['diff', '--name-only'],
    ['diff', '--cached', '--name-only'],
    ['ls-files', '--others', '--exclude-standard'],
  ]) {
    const out = safeGit(cwd, args);
    for (const ln of out.split(/\r?\n/)) {
      const f = normalizeRel(ln);
      if (f && !f.startsWith('.vibecodetm-memory/') && !f.includes('node_modules/')) {
        files.add(f);
      }
    }
  }
  return [...files];
}

function analyzeImpact(cwd, rawTargets, opts = {}) {
  const absCwd = path.resolve(cwd);
  const projectRoot = resolveCanonicalProjectRoot(absCwd);
  const { importedByMap, historyMap, source } = loadProjectMaps(absCwd, projectRoot, opts);

  const knownKeys = new Set([...importedByMap.keys(), ...historyMap.keys()]);
  const targets = [...new Set((rawTargets || []).map((t) => resolveInputFile(absCwd, t, knownKeys)).filter(Boolean))];

  const allDirect = new Set();
  const allHop2 = new Set();
  const hotspots = [];
  const relatedTestsSet = new Set();
  const targetStems = new Set();
  const perTarget = [];

  for (const t of targets) {
    const direct = [...(importedByMap.get(t) || [])];
    const hop2Set = new Set();
    for (const d of direct) {
      allDirect.add(d);
      if (TEST_FILE_RE.test(d)) relatedTestsSet.add(d);
      const s = getStem(d);
      if (s.length >= 4) targetStems.add(s);
      for (const h2 of (importedByMap.get(d) || [])) {
        if (h2 !== t && !direct.includes(h2)) {
          hop2Set.add(h2);
          allHop2.add(h2);
          if (TEST_FILE_RE.test(h2)) relatedTestsSet.add(h2);
        }
      }
    }
    const stem = getStem(t);
    if (stem.length >= 4) targetStems.add(stem);
    if (TEST_FILE_RE.test(t)) relatedTestsSet.add(t);

    const hist = historyMap.get(t) || null;
    if (hist && hist.count >= 3) {
      hotspots.push({ file: t, count: hist.count, sessions: hist.sessions.slice(0, 4) });
    }
    perTarget.push({
      file: t,
      directImporters: direct,
      hop2Importers: [...hop2Set].slice(0, 25),
      hop2Total: hop2Set.size,
      history: hist,
    });
  }

  // Stem-based related test discovery across repo
  const repoTests = walkTestFiles(absCwd);
  for (const tf of repoTests) {
    const lowerBase = path.basename(tf).toLowerCase();
    for (const st of targetStems) {
      if (st.length >= 4 && lowerBase.includes(st)) {
        relatedTestsSet.add(tf);
        break;
      }
    }
  }

  return {
    cwd: absCwd,
    projectRoot,
    source,
    targets,
    totalDirectImporters: allDirect.size,
    totalHop2Importers: allHop2.size,
    directImporters: [...allDirect],
    hotspots,
    relatedTests: [...relatedTestsSet].slice(0, 20),
    perTarget,
  };
}

function findNearestTsConfig(cwd, relFile) {
  const absCwd = path.resolve(cwd);
  let dir = path.dirname(path.resolve(absCwd, relFile));
  while (dir.startsWith(absCwd)) {
    const cfg = path.join(dir, 'tsconfig.json');
    if (fs.existsSync(cfg)) return dir;
    if (dir === absCwd) break;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function verifyImpact(cwd, report, opts = {}) {
  const absCwd = path.resolve(cwd);
  const syntaxChecks = [];
  const typeChecks = [];
  const testRuns = [];
  let ok = true;

  // 1. Syntax check targets + direct importers (max 40)
  const filesToCheck = [...new Set([...report.targets, ...report.directImporters])].slice(0, 40);
  for (const rel of filesToCheck) {
    const full = path.join(absCwd, rel);
    if (!fs.existsSync(full)) continue;
    const ext = path.extname(rel).toLowerCase();
    if (['.js', '.cjs', '.mjs'].includes(ext)) {
      const r = spawnSync(process.execPath, ['--check', full], { encoding: 'utf8', timeout: 8000 });
      const pass = r.status === 0;
      if (!pass) ok = false;
      syntaxChecks.push({ file: rel, ok: pass, error: pass ? null : (r.stderr || r.stdout || `exit ${r.status}`).trim().slice(0, 300) });
    } else if (ext === '.py') {
      const r = spawnSync('python3', ['-m', 'py_compile', full], { encoding: 'utf8', timeout: 8000 });
      const pass = r.status === 0;
      if (!pass) ok = false;
      syntaxChecks.push({ file: rel, ok: pass, error: pass ? null : (r.stderr || r.stdout || `exit ${r.status}`).trim().slice(0, 300) });
    } else if (ext === '.json') {
      try {
        JSON.parse(fs.readFileSync(full, 'utf8'));
        syntaxChecks.push({ file: rel, ok: true, error: null });
      } catch (e) {
        ok = false;
        syntaxChecks.push({ file: rel, ok: false, error: e.message });
      }
    }
  }

  // 2. TypeScript cross-module check (tsc --noEmit) on affected TS workspaces
  const tsWorkspaces = new Set();
  for (const rel of filesToCheck) {
    if (!/\.tsx?$/i.test(rel)) continue;
    const ws = findNearestTsConfig(absCwd, rel);
    if (ws) tsWorkspaces.add(ws);
  }
  for (const ws of tsWorkspaces) {
    const tscBin = path.join(ws, 'node_modules', '.bin', 'tsc');
    if (!fs.existsSync(tscBin)) {
      typeChecks.push({ workspace: path.relative(absCwd, ws) || '.', ok: true, skipped: true, reason: 'tsc not installed' });
      continue;
    }
    const r = spawnSync(tscBin, ['--noEmit', '--pretty', 'false'], { cwd: ws, encoding: 'utf8', timeout: 90000 });
    const pass = r.status === 0;
    if (!pass) ok = false;
    const errLines = ((r.stdout || '') + '\n' + (r.stderr || '')).trim().split(/\r?\n/).filter(Boolean).slice(0, 20).join('\n');
    typeChecks.push({ workspace: path.relative(absCwd, ws) || '.', ok: pass, skipped: false, error: pass ? null : errLines });
  }

  // 3. Runnable standalone related tests (node plain test_*.js or python3 test_*.py)
  const shouldRunTests = opts.runTests !== false && (opts.forceTests || report.relatedTests.length <= 8);
  if (shouldRunTests) {
    for (const tf of report.relatedTests.slice(0, 8)) {
      const full = path.join(absCwd, tf);
      if (!fs.existsSync(full)) continue;
      let content = '';
      try { content = fs.readFileSync(full, 'utf8'); } catch (_) { continue; }
      if (/\.py$/i.test(tf)) {
        if (/import\s+pytest|from\s+pytest/.test(content)) {
          testRuns.push({ file: tf, ok: true, skipped: true, reason: 'requires pytest' });
          continue;
        }
        const r = spawnSync('python3', [full], { cwd: absCwd, encoding: 'utf8', timeout: 20000 });
        const pass = r.status === 0;
        if (!pass) ok = false;
        testRuns.push({ file: tf, ok: pass, skipped: false, error: pass ? null : (r.stderr || r.stdout || '').trim().slice(0, 300) });
      } else if (/(?:^|\/)tests?\/test_[^/]+\.(?:js|cjs|mjs)$/i.test(tf)) {
        if (/from\s+['"](?:vitest|jest)|require\(['"](?:vitest|jest)/.test(content)) {
          testRuns.push({ file: tf, ok: true, skipped: true, reason: 'requires vitest/jest runner' });
          continue;
        }
        const r = spawnSync(process.execPath, [full], { cwd: absCwd, encoding: 'utf8', timeout: 20000 });
        const pass = r.status === 0;
        if (!pass) ok = false;
        testRuns.push({ file: tf, ok: pass, skipped: false, error: pass ? null : (r.stderr || r.stdout || '').trim().slice(0, 300) });
      } else {
        testRuns.push({ file: tf, ok: true, skipped: true, reason: 'run via project test runner' });
      }
    }
  }

  return { ok, syntaxChecks, typeChecks, testRuns };
}

function formatTextReport(report, verifyResult) {
  const lines = [];
  lines.push(`=== VTM IMPACT ANALYSIS (${report.source}) ===`);
  lines.push(`Проект: ${report.projectRoot}`);
  lines.push(`Целевых файлов: ${report.targets.length} | Прямых импортёров (Hop 1): ${report.totalDirectImporters} | Транзитивных (Hop 2): ${report.totalHop2Importers}`);

  for (const t of report.perTarget) {
    lines.push('');
    const histLabel = t.history && t.history.count > 0 ? ` [история: ${t.history.count} сессий]` : '';
    const hotFlag = t.history && t.history.count >= 3 ? ' 🔥 HOTSPOT' : '';
    lines.push(`▸ ${t.file}${histLabel}${hotFlag}`);
    if (t.directImporters.length) {
      lines.push(`  Импортируется напрямую (${t.directImporters.length}):`);
      for (const imp of t.directImporters.slice(0, 20)) lines.push(`    - ${imp}`);
      if (t.directImporters.length > 20) lines.push(`    ... и ещё ${t.directImporters.length - 20}`);
    } else {
      lines.push('  Прямых статических импортёров нет (проверь роуты/SQL/динамические вызовы вручную).');
    }
    if (t.hop2Total > 0) {
      lines.push(`  Косвенные потребители Hop 2 (${t.hop2Total}): ${t.hop2Importers.slice(0, 8).join(', ')}${t.hop2Total > 8 ? ' …' : ''}`);
    }
    if (t.history && t.history.count >= 3 && t.history.sessions.length) {
      lines.push('  Последние сессии, правившие этот файл:');
      for (const s of t.history.sessions.slice(0, 4)) {
        lines.push(`    * [${s.id || '?'}] ${s.title || ''}`);
      }
    }
  }

  if (report.relatedTests.length) {
    lines.push('');
    lines.push(`Связанные тесты (${report.relatedTests.length}):`);
    for (const tf of report.relatedTests.slice(0, 12)) lines.push(`  - ${tf}`);
  }

  if (verifyResult) {
    lines.push('');
    lines.push(`=== VERIFY GATE: ${verifyResult.ok ? 'PASS' : 'FAIL'} ===`);
    const badSyntax = verifyResult.syntaxChecks.filter((x) => !x.ok);
    lines.push(`Syntax: ${verifyResult.syntaxChecks.length - badSyntax.length}/${verifyResult.syntaxChecks.length} ok`);
    for (const b of badSyntax) lines.push(`  FAIL syntax ${b.file}: ${b.error}`);
    for (const tc of verifyResult.typeChecks) {
      if (tc.skipped) lines.push(`TypeCheck (${tc.workspace}): SKIP (${tc.reason})`);
      else if (tc.ok) lines.push(`TypeCheck (${tc.workspace}): PASS`);
      else lines.push(`TypeCheck (${tc.workspace}): FAIL\n${tc.error}`);
    }
    for (const tr of verifyResult.testRuns) {
      if (tr.skipped) lines.push(`Test (${tr.file}): SKIP (${tr.reason})`);
      else if (tr.ok) lines.push(`Test (${tr.file}): PASS`);
      else lines.push(`Test (${tr.file}): FAIL ${tr.error}`);
    }
  }

  return lines.join('\n');
}

function main() {
  const args = process.argv.slice(2);
  const useGit = args.includes('--git');
  const doVerify = args.includes('--verify');
  const asJson = args.includes('--json');
  const noTests = args.includes('--no-tests');
  const fileArgs = args.filter((a) => !a.startsWith('-'));

  const cwd = process.cwd();
  const targets = useGit ? [...new Set([...fileArgs, ...collectGitModifiedFiles(cwd)])] : fileArgs;

  if (!targets.length) {
    if (asJson) console.log(JSON.stringify({ ok: true, targets: [], message: 'No target files' }));
    else console.log('Нет изменённых или указанных файлов. Использование: vtm-impact <file...> | vtm-impact --git [--verify] [--json]');
    process.exit(0);
  }

  const report = analyzeImpact(cwd, targets);
  const verifyResult = doVerify ? verifyImpact(cwd, report, { runTests: !noTests }) : null;

  if (asJson) {
    console.log(JSON.stringify({ ...report, ...(verifyResult ? { verify: verifyResult } : {}) }, null, 2));
  } else {
    console.log(formatTextReport(report, verifyResult));
  }

  if (verifyResult && !verifyResult.ok) process.exit(1);
}

module.exports = {
  analyzeImpact,
  verifyImpact,
  parseImportedByMd,
  parseFileHistoryMd,
};

if (require.main === module) {
  main();
}
