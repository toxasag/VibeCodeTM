'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const DATA_DIR = process.env.VIBECODETM_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'vibecodetm');
const DEFAULT_PROJECTS_ROOT = process.env.VIBECODETM_PROJECTS_DIR || '/home/vibecodetm/projects';
const DEFAULT_PARTIAL_DIR = path.join(DATA_DIR, 'partial-uploads');

const MAX_PROJECT_FILE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB
const DEFAULT_CHUNK_SIZE = 2 * 1024 * 1024; // 2 MB
const MAX_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB hard cap per single chunk request
const MAX_JSON_BYTES = 64 * 1024;
const STALE_PARTIAL_MS = 48 * 60 * 60 * 1000; // 48 hours
const UPLOAD_ID_RE = /^[a-f0-9]{32}$/;

const SERVER_IP = '144.31.141.17';
const SSH_ALIAS = 'svodkapress-vps';

let _cachedRsyncAvailable = null;

function sendJson(res, statusCode, payload) {
  if (res.headersSent || res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_JSON_BYTES) {
        req.destroy();
        reject(new Error('JSON payload too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(new Error('Некорректный JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sanitizeFilename(rawName) {
  const fallback = 'upload.bin';
  if (typeof rawName !== 'string') return fallback;
  const unixBase = rawName.replace(/\\/g, '/').split('/').pop() || '';
  const cleaned = unixBase
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[\/\\:*?"<>|]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/^\.+/, '')
    .replace(/_+/g, '_')
    .trim();

  if (!cleaned) return fallback;
  if (cleaned.length <= 180) return cleaned;

  const ext = path.extname(cleaned);
  if (ext && ext.length < 30) {
    const stem = cleaned.slice(0, 180 - ext.length);
    return (stem || 'upload') + ext;
  }
  return cleaned.slice(0, 180);
}

function resolveProjectDir(projectsRoot, rawProject) {
  const root = path.resolve(projectsRoot || DEFAULT_PROJECTS_ROOT);
  const name = typeof rawProject === 'string' ? rawProject.trim() : '';
  if (!name || name.startsWith('.') || name.includes('..') || name.includes('/') || name.includes('\\') || /[\x00-\x1f\x7f]/.test(name)) {
    return null;
  }

  const direct = path.resolve(root, name);
  if (path.dirname(direct) === root && fs.existsSync(direct) && fs.statSync(direct).isDirectory()) {
    return { project: path.basename(direct), projectDir: direct };
  }

  if (!fs.existsSync(root)) return null;
  const entries = fs.readdirSync(root, { withFileTypes: true });
  const match = entries.find((e) => e.isDirectory() && !e.name.startsWith('.') && e.name.toLowerCase() === name.toLowerCase());
  if (!match) return null;
  const resolved = path.resolve(root, match.name);
  if (path.dirname(resolved) !== root) return null;
  return { project: match.name, projectDir: resolved };
}

function resolveTargetSubdir(projectDir, rawSubdir) {
  const base = path.resolve(projectDir);
  if (rawSubdir === undefined || rawSubdir === null || String(rawSubdir).trim() === '') {
    return { subdir: '', targetDir: base };
  }
  const normalized = String(rawSubdir)
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .trim();
  if (!normalized) {
    return { subdir: '', targetDir: base };
  }
  if (/[\x00-\x1f\x7f]/.test(normalized)) {
    return null;
  }
  const segments = normalized.split('/').filter(Boolean);
  for (const seg of segments) {
    if (seg === '.' || seg === '..' || seg.includes('..')) return null;
  }
  const rel = segments.join('/');
  const resolved = path.resolve(base, rel);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) {
    return null;
  }
  return { subdir: rel, targetDir: resolved };
}

function computeUploadId(project, subdir, filename, size, lastModified) {
  const input = `${project}|${subdir}|${filename}|${size}|${Number(lastModified) || 0}`;
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, 32);
}

function getPartialPaths(partialDir, uploadId) {
  return {
    partPath: path.join(partialDir, `${uploadId}.part`),
    metaPath: path.join(partialDir, `${uploadId}.meta.json`),
  };
}

function safeUnlink(filePath) {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (_) {}
}

function sweepStalePartials(partialDir) {
  try {
    if (!fs.existsSync(partialDir)) return;
    const now = Date.now();
    for (const entry of fs.readdirSync(partialDir)) {
      if (!entry.endsWith('.part') && !entry.endsWith('.meta.json')) continue;
      const fp = path.join(partialDir, entry);
      try {
        const st = fs.statSync(fp);
        if (now - st.mtimeMs > STALE_PARTIAL_MS) {
          fs.unlinkSync(fp);
        }
      } catch (_) {}
    }
  } catch (_) {}
}

function isRsyncAvailable() {
  if (_cachedRsyncAvailable !== null) return _cachedRsyncAvailable;
  try {
    execFileSync('which', ['rsync'], { stdio: 'ignore' });
    _cachedRsyncAvailable = true;
  } catch (_) {
    _cachedRsyncAvailable = false;
  }
  return _cachedRsyncAvailable;
}

function moveFileSync(src, dst) {
  try {
    fs.renameSync(src, dst);
  } catch (err) {
    if (err && err.code === 'EXDEV') {
      fs.copyFileSync(src, dst);
      fs.unlinkSync(src);
      return;
    }
    throw err;
  }
}

function safeTruncate(filePath, targetSize) {
  try {
    if (!fs.existsSync(filePath)) return;
    if (targetSize === 0) {
      fs.unlinkSync(filePath);
    } else {
      fs.truncateSync(filePath, targetSize);
    }
  } catch (_) {}
}

function streamChunkToPart(req, partPath, currentSize, totalSize, maxChunkBytes) {
  return new Promise((resolve, reject) => {
    let written = 0;
    let settled = false;
    let streamEnded = false;

    const ws = fs.createWriteStream(partPath, { flags: 'a' });

    const fail = (statusCode, message, extra = {}) => {
      if (settled) return;
      settled = true;
      try { ws.destroy(); } catch (_) {}
      safeTruncate(partPath, currentSize);
      try {
        if (!req.readableEnded && !req.destroyed) req.resume();
      } catch (_) {}
      const err = new Error(message);
      err.statusCode = statusCode;
      err.extra = extra;
      reject(err);
    };

    ws.on('error', (err) => {
      fail(500, `Ошибка записи чанка: ${err.message}`);
    });

    req.on('data', (chunk) => {
      if (settled) return;
      written += chunk.length;
      if (written > maxChunkBytes) {
        return fail(413, `Чанк превышает лимит ${Math.round(maxChunkBytes / (1024 * 1024))} МБ`);
      }
      if (currentSize + written > totalSize) {
        return fail(400, 'Размер загружаемых данных превышает заявленный размер файла');
      }
      const ok = ws.write(chunk);
      if (!ok) {
        req.pause();
        ws.once('drain', () => {
          if (!settled) req.resume();
        });
      }
    });

    req.on('end', () => {
      if (settled) return;
      streamEnded = true;
      ws.end();
    });

    ws.on('finish', () => {
      if (settled) return;
      settled = true;
      resolve(written);
    });

    req.on('aborted', () => {
      if (!settled && !streamEnded) {
        fail(400, 'Загрузка чанка прервана клиентом');
      }
    });

    req.on('error', (err) => {
      if (!settled) {
        fail(500, `Ошибка чтения потока чанка: ${err.message}`);
      }
    });

    req.on('close', () => {
      if (!settled && !streamEnded) {
        fail(400, 'Соединение закрыто до завершения чанка');
      }
    });
  });
}

async function handleProjectFileUploadRoutes(req, res, url, opts = {}) {
  const pathname = url.pathname;
  if (!pathname.startsWith('/api/projects/files/')) {
    return false;
  }

  const projectsRoot = path.resolve(opts.projectsRoot || DEFAULT_PROJECTS_ROOT);
  const partialDir = path.resolve(opts.partialDir || DEFAULT_PARTIAL_DIR);
  const maxFileBytes = Number(opts.maxFileBytes) || MAX_PROJECT_FILE_BYTES;
  const chunkSize = Number(opts.chunkSize) || DEFAULT_CHUNK_SIZE;
  const maxChunkBytes = Number(opts.maxChunkBytes) || MAX_CHUNK_BYTES;
  const ensureOwner = typeof opts.ensureOwner === 'function' ? opts.ensureOwner : null;

  // 1. POST /api/projects/files/init
  if (pathname === '/api/projects/files/init' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
      return true;
    }

    const proj = resolveProjectDir(projectsRoot, body.project);
    if (!proj) {
      sendJson(res, 400, { ok: false, error: 'Проект не найден или недопустимое имя проекта' });
      return true;
    }

    const sub = resolveTargetSubdir(proj.projectDir, body.subdir);
    if (!sub) {
      sendJson(res, 400, { ok: false, error: 'Недопустимая подпапка назначения' });
      return true;
    }

    const filename = sanitizeFilename(body.filename);
    const totalSize = Number(body.size);
    const lastModified = Number(body.lastModified) || 0;

    if (!Number.isFinite(totalSize) || totalSize <= 0 || !Number.isInteger(totalSize)) {
      sendJson(res, 400, { ok: false, error: 'Некорректный размер файла' });
      return true;
    }
    if (totalSize > maxFileBytes) {
      sendJson(res, 413, { ok: false, error: `Файл больше лимита ${Math.round(maxFileBytes / (1024 * 1024))} МБ` });
      return true;
    }

    fs.mkdirSync(partialDir, { recursive: true });
    sweepStalePartials(partialDir);

    const uploadId = computeUploadId(proj.project, sub.subdir, filename, totalSize, lastModified);
    const { partPath, metaPath } = getPartialPaths(partialDir, uploadId);
    const finalRelPath = sub.subdir ? `${sub.subdir}/${filename}` : filename;
    const fullPath = path.join(sub.targetDir, filename);

    let offset = 0;
    let resumed = false;

    if (fs.existsSync(metaPath)) {
      try {
        const existingMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        const matches =
          existingMeta.project === proj.project &&
          existingMeta.subdir === sub.subdir &&
          existingMeta.filename === filename &&
          existingMeta.totalSize === totalSize;
        if (matches && fs.existsSync(partPath)) {
          const st = fs.statSync(partPath);
          if (st.size > 0 && st.size <= totalSize) {
            offset = st.size;
            resumed = true;
          } else if (st.size > totalSize) {
            safeUnlink(partPath);
            offset = 0;
          }
        }
      } catch (_) {
        safeUnlink(partPath);
        offset = 0;
      }
    } else if (fs.existsSync(partPath)) {
      safeUnlink(partPath);
    }

    const meta = {
      uploadId,
      project: proj.project,
      subdir: sub.subdir,
      filename,
      totalSize,
      lastModified,
      finalRelPath,
      targetDir: sub.targetDir,
      fullPath,
      createdAt: Date.now(),
    };
    fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf8');

    sendJson(res, 200, {
      ok: true,
      uploadId,
      project: proj.project,
      subdir: sub.subdir,
      filename,
      offset,
      totalSize,
      chunkSize,
      resumed,
      finalRelPath,
      fullPath,
    });
    return true;
  }

  // 2. POST /api/projects/files/chunk?uploadId=...&offset=...
  if (pathname === '/api/projects/files/chunk' && req.method === 'POST') {
    const uploadId = String(url.searchParams.get('uploadId') || '').trim();
    const offsetRaw = url.searchParams.get('offset');
    const offset = Number(offsetRaw);

    if (!UPLOAD_ID_RE.test(uploadId) || offsetRaw === null || !Number.isInteger(offset) || offset < 0) {
      req.resume();
      sendJson(res, 400, { ok: false, error: 'Некорректные параметры uploadId или offset' });
      return true;
    }

    const { partPath, metaPath } = getPartialPaths(partialDir, uploadId);
    if (!fs.existsSync(metaPath)) {
      req.resume();
      sendJson(res, 404, { ok: false, error: 'Сессия загрузки не найдена или истекла' });
      return true;
    }

    let meta;
    try {
      meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    } catch (_) {
      req.resume();
      sendJson(res, 500, { ok: false, error: 'Повреждены метаданные загрузки' });
      return true;
    }

    const currentSize = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
    if (offset !== currentSize) {
      req.resume();
      sendJson(res, 409, {
        ok: false,
        error: 'Offset mismatch',
        expectedOffset: currentSize,
        totalSize: meta.totalSize,
      });
      return true;
    }

    const clRaw = req.headers && req.headers['content-length'];
    if (clRaw !== undefined) {
      const cl = Number(clRaw);
      if (Number.isFinite(cl) && cl > maxChunkBytes) {
        req.resume();
        sendJson(res, 413, { ok: false, error: `Чанк превышает лимит ${Math.round(maxChunkBytes / (1024 * 1024))} МБ` });
        return true;
      }
      if (Number.isFinite(cl) && currentSize + cl > meta.totalSize) {
        req.resume();
        sendJson(res, 400, { ok: false, error: 'Размер загружаемых данных превышает заявленный размер файла' });
        return true;
      }
    }

    try {
      fs.mkdirSync(partialDir, { recursive: true });
      const written = await streamChunkToPart(req, partPath, currentSize, meta.totalSize, maxChunkBytes);
      const newOffset = currentSize + written;
      sendJson(res, 200, {
        ok: true,
        uploadId,
        offset: newOffset,
        totalSize: meta.totalSize,
        done: newOffset === meta.totalSize,
      });
    } catch (err) {
      sendJson(res, err.statusCode || 500, {
        ok: false,
        error: err.message || 'Ошибка сохранения чанка',
        expectedOffset: fs.existsSync(partPath) ? fs.statSync(partPath).size : 0,
      });
    }
    return true;
  }

  // 3. POST /api/projects/files/complete
  if (pathname === '/api/projects/files/complete' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
      return true;
    }

    const uploadId = String(body.uploadId || '').trim();
    if (!UPLOAD_ID_RE.test(uploadId)) {
      sendJson(res, 400, { ok: false, error: 'Некорректный uploadId' });
      return true;
    }

    const { partPath, metaPath } = getPartialPaths(partialDir, uploadId);
    if (!fs.existsSync(metaPath)) {
      sendJson(res, 404, { ok: false, error: 'Сессия загрузки не найдена' });
      return true;
    }

    let meta;
    try {
      meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    } catch (_) {
      sendJson(res, 500, { ok: false, error: 'Повреждены метаданные загрузки' });
      return true;
    }

    const currentSize = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
    if (currentSize !== meta.totalSize) {
      sendJson(res, 400, {
        ok: false,
        error: 'Файл загружен не полностью',
        offset: currentSize,
        totalSize: meta.totalSize,
      });
      return true;
    }

    const proj = resolveProjectDir(projectsRoot, meta.project);
    if (!proj) {
      sendJson(res, 400, { ok: false, error: 'Проект больше не существует' });
      return true;
    }
    const sub = resolveTargetSubdir(proj.projectDir, meta.subdir);
    if (!sub) {
      sendJson(res, 400, { ok: false, error: 'Недопустимая подпапка назначения' });
      return true;
    }

    const safeName = sanitizeFilename(meta.filename);
    const finalPath = path.join(sub.targetDir, safeName);
    const finalRelPath = sub.subdir ? `${sub.subdir}/${safeName}` : safeName;

    try {
      fs.mkdirSync(sub.targetDir, { recursive: true });
      moveFileSync(partPath, finalPath);
      safeUnlink(metaPath);
      if (ensureOwner) {
        try { ensureOwner(finalPath); } catch (_) {}
      }
      sendJson(res, 200, {
        ok: true,
        project: proj.project,
        relPath: finalRelPath,
        fullPath: finalPath,
        filename: safeName,
        size: meta.totalSize,
      });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: `Не удалось финализировать файл: ${err.message}` });
    }
    return true;
  }

  // 4. POST /api/projects/files/cancel
  if (pathname === '/api/projects/files/cancel' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
      return true;
    }

    const uploadId = String(body.uploadId || '').trim();
    if (!UPLOAD_ID_RE.test(uploadId)) {
      sendJson(res, 400, { ok: false, error: 'Некорректный uploadId' });
      return true;
    }

    const { partPath, metaPath } = getPartialPaths(partialDir, uploadId);
    safeUnlink(partPath);
    safeUnlink(metaPath);
    sendJson(res, 200, { ok: true });
    return true;
  }

  // 5. GET /api/projects/files/rsync-info?project=...&subdir=...
  if (pathname === '/api/projects/files/rsync-info' && req.method === 'GET') {
    const proj = resolveProjectDir(projectsRoot, url.searchParams.get('project') || '');
    if (!proj) {
      sendJson(res, 400, { ok: false, error: 'Проект не найден или недопустимое имя проекта' });
      return true;
    }
    const sub = resolveTargetSubdir(proj.projectDir, url.searchParams.get('subdir') || '');
    if (!sub) {
      sendJson(res, 400, { ok: false, error: 'Недопустимая подпапка назначения' });
      return true;
    }

    const remoteDir = sub.targetDir;
    sendJson(res, 200, {
      ok: true,
      project: proj.project,
      subdir: sub.subdir,
      remoteDir,
      serverIp: SERVER_IP,
      sshAlias: SSH_ALIAS,
      rsyncAvailable: isRsyncAvailable(),
      commands: {
        alias: `rsync -avhP --partial --append-verify '<LOCAL_PATH>' ${SSH_ALIAS}:'${remoteDir}/'`,
        directRoot: `rsync -avhP --partial --append-verify '<LOCAL_PATH>' root@${SERVER_IP}:'${remoteDir}/'`,
        directUser: `rsync -avhP --partial --append-verify '<LOCAL_PATH>' vibecodetm@${SERVER_IP}:'${remoteDir}/'`,
      },
    });
    return true;
  }

  sendJson(res, 404, { ok: false, error: 'Unknown project file upload endpoint' });
  return true;
}

module.exports = {
  handleProjectFileUploadRoutes,
  resolveProjectDir,
  resolveTargetSubdir,
  sanitizeFilename,
  computeUploadId,
  DEFAULT_CHUNK_SIZE,
  MAX_PROJECT_FILE_BYTES,
};
