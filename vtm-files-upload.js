'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const MAX_UPLOAD_MB = Math.max(25, Number(process.env.VIBECODETM_MAX_UPLOAD_MB) || 500);
const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;
const MAX_REQUEST_BYTES = MAX_UPLOAD_BYTES * 4 + 4 * 1024 * 1024;
const MAX_HEADER_BYTES = 16 * 1024;
const MAX_FIELD_BYTES = 64 * 1024;
const REQUEST_TIMEOUT_MS = 30 * 60 * 1000;

const DATA_DIR = process.env.VIBECODETM_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'vibecodetm');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');

const MIME_BY_EXT = {
  '.apk': 'application/vnd.android.package-archive',
  '.xapk': 'application/zip',
  '.apkm': 'application/zip',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tgz': 'application/gzip',
  '.tar': 'application/x-tar',
  '.7z': 'application/x-7z-compressed',
  '.rar': 'application/vnd.rar',
  '.ipa': 'application/octet-stream',
  '.aab': 'application/octet-stream',
  '.dex': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.json': 'application/json',
  '.har': 'application/json',
  '.csv': 'text/csv',
  '.txt': 'text/plain',
  '.log': 'text/plain',
  '.md': 'text/plain',
};

class UploadError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'UploadError';
    this.statusCode = statusCode;
  }
}

function sendJson(res, statusCode, payload) {
  if (res.headersSent || res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function getExpectedToken() {
  return String(process.env.VIBECODETM_ACCESS_TOKEN || process.env.VIBEFORGE_ACCESS_TOKEN || '');
}

function extractProvidedToken(req) {
  const hdrs = (req && req.headers) || {};
  if (typeof hdrs['x-vtm-token'] === 'string' && hdrs['x-vtm-token']) {
    return hdrs['x-vtm-token'];
  }
  if (typeof hdrs['x-vibeforge-token'] === 'string' && hdrs['x-vibeforge-token']) {
    return hdrs['x-vibeforge-token'];
  }
  const auth = hdrs['authorization'];
  if (typeof auth === 'string') {
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (m && m[1]) return m[1].trim();
  }
  return '';
}

function tokensMatch(expected, provided) {
  const a = Buffer.from(String(expected), 'utf8');
  const b = Buffer.from(String(provided), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function extractBoundary(contentType) {
  if (typeof contentType !== 'string') return null;
  if (!/^multipart\/form-data\b/i.test(contentType.trim())) return null;
  const m = contentType.match(/;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!m) return null;
  const boundary = (m[1] || m[2] || '').trim();
  if (!boundary || boundary.length > 200) return null;
  return boundary;
}

function parseHeadersBlock(headerBuf) {
  const raw = headerBuf.toString('utf8');
  const headers = {};
  for (const line of raw.split(/\r\n/)) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    headers[key] = val;
  }
  return headers;
}

function parseContentDispositionFilename(disposition) {
  if (typeof disposition !== 'string') return null;
  // Prefer RFC 5987 filename*=UTF-8''...
  const starMatch = disposition.match(/;\s*filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;]+)/i);
  if (starMatch && starMatch[1]) {
    const raw = starMatch[1].trim().replace(/^"(.*)"$/, '$1');
    try {
      return decodeURIComponent(raw);
    } catch (_) {
      return raw;
    }
  }
  const match = disposition.match(/;\s*filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\s]+))/i);
  if (!match) return null;
  const val = match[1] !== undefined ? match[1].replace(/\\(.)/g, '$1') : match[2];
  return val;
}

function sanitizeFilename(rawName) {
  const fallback = 'upload.bin';
  if (typeof rawName !== 'string') return fallback;
  // Strip any Unix or Windows directory components first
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

function inferMimeType(filename, rawContentType) {
  const normalizedPartType = typeof rawContentType === 'string'
    ? rawContentType.split(';')[0].trim().toLowerCase()
    : '';
  const ext = path.extname(String(filename || '')).toLowerCase();
  const mapped = MIME_BY_EXT[ext];

  if (!normalizedPartType || normalizedPartType === 'application/octet-stream' || normalizedPartType === 'binary/octet-stream') {
    return mapped || 'application/octet-stream';
  }
  // If browser sent text/plain or empty for known archive/binary extensions, prefer the extension mapping
  if (mapped && (ext === '.apk' || ext === '.xapk' || ext === '.apkm' || ext === '.har')) {
    return mapped;
  }
  return normalizedPartType;
}

function closeStream(ws) {
  return new Promise((resolve) => {
    if (!ws) return resolve();
    if (ws.closed || ws.destroyed) return resolve();
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    ws.once('finish', done);
    ws.once('close', done);
    ws.once('error', done);
    try {
      ws.end();
    } catch (_) {
      done();
    }
  });
}

function destroyStream(ws) {
  return new Promise((resolve) => {
    if (!ws) return resolve();
    if (ws.closed || ws.destroyed) return resolve();
    ws.once('close', () => resolve());
    try {
      ws.destroy();
    } catch (_) {
      resolve();
    }
  });
}

async function cleanupFiles(files, activeStream) {
  if (activeStream) {
    await destroyStream(activeStream);
  }
  for (const f of files) {
    if (f && f.path) {
      try {
        fs.unlinkSync(f.path);
      } catch (_) {}
    }
  }
}

function writeWithBackpressure(ws, buf, req) {
  if (!buf || buf.length === 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let settled = false;
    const onErr = (err) => {
      if (settled) return;
      settled = true;
      ws.removeListener('drain', onDrain);
      reject(err);
    };
    const onDrain = () => {
      if (settled) return;
      settled = true;
      ws.removeListener('error', onErr);
      try {
        req.resume();
      } catch (_) {}
      resolve();
    };
    ws.once('error', onErr);
    let ok = true;
    try {
      ok = ws.write(buf);
    } catch (err) {
      ws.removeListener('error', onErr);
      return reject(err);
    }
    if (ok) {
      ws.removeListener('error', onErr);
      resolve();
    } else {
      try {
        req.pause();
      } catch (_) {}
      ws.once('drain', onDrain);
    }
  });
}

/**
 * Streams a multipart/form-data request directly to disk with bounded memory.
 * Splits safely across arbitrary chunk boundaries.
 */
function parseMultipartToDisk(req, boundary, opts = {}) {
  const uploadsDir = opts.uploadsDir || UPLOADS_DIR;
  const maxUploadBytes = Number(opts.maxUploadBytes) || MAX_UPLOAD_BYTES;
  const maxUploadMb = Math.max(1, Math.round((maxUploadBytes / (1024 * 1024)) * 10) / 10);

  fs.mkdirSync(uploadsDir, { recursive: true });

  const openDelim = Buffer.from(`--${boundary}`, 'utf8');
  const bodyDelim = Buffer.from(`\r\n--${boundary}`, 'utf8');
  const headerEnd = Buffer.from('\r\n\r\n', 'utf8');
  const keepTail = bodyDelim.length + 2; // reserve space for potential "\r\n--boundary--" or "\r\n--boundary\r\n"

  return new Promise((resolve, reject) => {
    let state = 'PREAMBLE'; // PREAMBLE | HEADERS | BODY | DONE
    let buf = Buffer.alloc(0);
    let finished = false;
    let failed = false;
    let processing = false;
    let queue = [];
    let streamEnded = false;

    const savedFiles = [];
    let currentPart = null; // { isFile, ws, id, filename, mimetype, size, path, fieldBytes }

    const fail = async (err) => {
      if (failed || finished) return;
      failed = true;
      queue = [];
      const wsToClose = currentPart && currentPart.ws;
      const filesToClean = savedFiles.slice();
      if (currentPart && currentPart.isFile && currentPart.path && !filesToClean.some((f) => f.path === currentPart.path)) {
        filesToClean.push(currentPart);
      }
      currentPart = null;
      await cleanupFiles(filesToClean, wsToClose);
      reject(err);
    };

    const startPart = (headers) => {
      const disp = headers['content-disposition'] || '';
      const rawFilename = parseContentDispositionFilename(disp);
      if (rawFilename === null || rawFilename === undefined) {
        currentPart = { isFile: false, fieldBytes: 0 };
        return;
      }
      const filename = sanitizeFilename(rawFilename);
      const mimetype = inferMimeType(filename, headers['content-type']);
      const id = crypto.randomUUID();
      const diskPath = path.join(uploadsDir, `${id}-${filename}`);
      const ws = fs.createWriteStream(diskPath, { flags: 'wx' });
      ws.on('error', (err) => {
        if (!failed && !finished) {
          fail(new UploadError(500, `Ошибка записи файла: ${err.message}`));
        }
      });
      currentPart = {
        isFile: true,
        ws,
        id,
        filename,
        mimetype,
        size: 0,
        path: diskPath,
        createdAt: Date.now(),
      };
      savedFiles.push(currentPart);
    };

    const writePartData = async (slice) => {
      if (!slice || slice.length === 0 || !currentPart) return;
      if (!currentPart.isFile) {
        currentPart.fieldBytes += slice.length;
        if (currentPart.fieldBytes > MAX_FIELD_BYTES) {
          throw new UploadError(400, 'Текстовое поле формы слишком большое');
        }
        return;
      }
      currentPart.size += slice.length;
      if (currentPart.size > maxUploadBytes) {
        throw new UploadError(413, `Файл слишком большой (максимум ${maxUploadMb} МБ)`);
      }
      await writeWithBackpressure(currentPart.ws, slice, req);
    };

    const finishPart = async () => {
      if (!currentPart) return;
      const part = currentPart;
      currentPart = null;
      if (!part.isFile) return;
      await closeStream(part.ws);
      if (part.size === 0) {
        throw new UploadError(400, `Файл «${part.filename}» пустой`);
      }
      part.ws = null;
    };

    const processBuffer = async () => {
      while (!failed && state !== 'DONE') {
        if (state === 'PREAMBLE') {
          const idx = buf.indexOf(openDelim);
          if (idx === -1) {
            if (buf.length > openDelim.length + 4) {
              // Discard preamble bytes that cannot match opening delimiter
              buf = buf.subarray(buf.length - (openDelim.length + 2));
            }
            return;
          }
          const after = idx + openDelim.length;
          if (buf.length < after + 2) return;
          const tail = buf.subarray(after, after + 2).toString('utf8');
          if (tail === '--') {
            state = 'DONE';
            buf = Buffer.alloc(0);
            return;
          }
          if (tail === '\r\n') {
            buf = buf.subarray(after + 2);
            state = 'HEADERS';
            continue;
          }
          // False match inside preamble; advance past it
          buf = buf.subarray(after);
          continue;
        }

        if (state === 'HEADERS') {
          const endIdx = buf.indexOf(headerEnd);
          if (endIdx === -1) {
            if (buf.length > MAX_HEADER_BYTES) {
              throw new UploadError(400, 'Заголовки части формы слишком большие');
            }
            return;
          }
          const hdrBuf = buf.subarray(0, endIdx);
          buf = buf.subarray(endIdx + headerEnd.length);
          const headers = parseHeadersBlock(hdrBuf);
          startPart(headers);
          state = 'BODY';
          continue;
        }

        if (state === 'BODY') {
          const delimIdx = buf.indexOf(bodyDelim);
          if (delimIdx === -1) {
            if (buf.length > keepTail) {
              const flushLen = buf.length - keepTail;
              const slice = buf.subarray(0, flushLen);
              buf = buf.subarray(flushLen);
              await writePartData(slice);
            }
            return;
          }
          const after = delimIdx + bodyDelim.length;
          if (buf.length < after + 2) {
            // Wait for the 2 bytes after the boundary ("--" or "\r\n")
            if (delimIdx > 0) {
              const slice = buf.subarray(0, delimIdx);
              buf = buf.subarray(delimIdx);
              await writePartData(slice);
            }
            return;
          }
          const tail = buf.subarray(after, after + 2).toString('utf8');
          if (tail === '\r\n' || tail === '--') {
            if (delimIdx > 0) {
              await writePartData(buf.subarray(0, delimIdx));
            }
            await finishPart();
            buf = buf.subarray(after + 2);
            state = tail === '--' ? 'DONE' : 'HEADERS';
            continue;
          }
          // Not a real boundary (boundary text appeared inside file payload)
          await writePartData(buf.subarray(0, after));
          buf = buf.subarray(after);
          continue;
        }
      }
    };

    const drainQueue = async () => {
      if (processing || failed || finished) return;
      processing = true;
      try {
        while (queue.length > 0 && !failed) {
          const chunk = queue.shift();
          if (state !== 'DONE') {
            buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
            await processBuffer();
          }
        }
        if (streamEnded && !failed && !finished) {
          if (state !== 'DONE') {
            throw new UploadError(400, 'Неполное тело multipart/form-data');
          }
          if (savedFiles.length === 0) {
            throw new UploadError(400, 'Файлы не переданы');
          }
          finished = true;
          resolve(savedFiles.map((f) => ({
            id: f.id,
            filename: f.filename,
            mimetype: f.mimetype,
            size: f.size,
            path: f.path,
            createdAt: f.createdAt,
          })));
        }
      } catch (err) {
        await fail(err);
      } finally {
        processing = false;
      }
    };

    req.on('data', (chunk) => {
      if (failed || finished) return;
      queue.push(chunk);
      drainQueue();
    });

    req.on('end', () => {
      if (failed || finished) return;
      streamEnded = true;
      drainQueue();
    });

    req.on('aborted', () => {
      if (!finished && !failed) {
        fail(new UploadError(400, 'Загрузка была прервана клиентом'));
      }
    });

    req.on('error', (err) => {
      if (!finished && !failed) {
        fail(new UploadError(500, `Ошибка потока загрузки: ${err.message}`));
      }
    });

    req.on('close', () => {
      if (!finished && !failed && !streamEnded) {
        fail(new UploadError(400, 'Соединение закрыто до завершения загрузки'));
      }
    });
  });
}

function getMainDb(dataDir) {
  if (global.__vtmMainDb && typeof global.__vtmMainDb.prepare === 'function') {
    return { db: global.__vtmMainDb, shouldClose: false };
  }
  const Database = require('better-sqlite3');
  const dbPath = path.join(dataDir || DATA_DIR, 'vibecodetm.db');
  return { db: new Database(dbPath), shouldClose: true };
}

function insertFilesIntoDb(db, files) {
  const stmt = db.prepare(
    'INSERT INTO files (id, filename, mimetype, size, path, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const runAll = db.transaction((items) => {
    for (const f of items) {
      stmt.run(f.id, f.filename, f.mimetype, f.size, f.path, f.createdAt);
    }
  });
  runAll(files);
}

async function handleFileUpload(req, res, opts = {}) {
  const expectedToken = opts.expectedToken !== undefined ? opts.expectedToken : getExpectedToken();
  if (expectedToken) {
    const provided = extractProvidedToken(req);
    if (!provided || !tokensMatch(expectedToken, provided)) {
      req.resume();
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
  }

  try {
    if (typeof req.setTimeout === 'function') req.setTimeout(REQUEST_TIMEOUT_MS);
    if (typeof res.setTimeout === 'function') res.setTimeout(REQUEST_TIMEOUT_MS);
  } catch (_) {}

  const contentType = (req.headers && req.headers['content-type']) || '';
  const boundary = extractBoundary(contentType);
  if (!boundary) {
    req.resume();
    return sendJson(res, 400, { error: 'Ожидается multipart/form-data' });
  }

  const maxUploadBytes = Number(opts.maxUploadBytes) || MAX_UPLOAD_BYTES;
  const maxRequestBytes = opts.maxUploadBytes
    ? maxUploadBytes * 4 + 4 * 1024 * 1024
    : MAX_REQUEST_BYTES;
  const maxUploadMb = Math.max(1, Math.round((maxUploadBytes / (1024 * 1024)) * 10) / 10);

  const clRaw = req.headers && req.headers['content-length'];
  if (clRaw !== undefined) {
    const cl = Number(clRaw);
    if (Number.isFinite(cl) && cl > maxRequestBytes) {
      req.resume();
      return sendJson(res, 413, { error: `Файл слишком большой (максимум ${maxUploadMb} МБ)` });
    }
  }

  let savedFiles = [];
  try {
    savedFiles = await parseMultipartToDisk(req, boundary, {
      uploadsDir: opts.uploadsDir || UPLOADS_DIR,
      maxUploadBytes,
    });

    const dbHandle = opts.db
      ? { db: opts.db, shouldClose: false }
      : getMainDb(opts.dataDir || DATA_DIR);
    try {
      insertFilesIntoDb(dbHandle.db, savedFiles);
    } finally {
      if (dbHandle.shouldClose && typeof dbHandle.db.close === 'function') {
        try { dbHandle.db.close(); } catch (_) {}
      }
    }

    const records = savedFiles.map((f) => ({
      id: f.id,
      filename: f.filename,
      mimetype: f.mimetype,
      size: f.size,
      createdAt: new Date(f.createdAt).toISOString(),
      url: `/api/files/${f.id}`,
    }));

    return sendJson(res, 201, { file: records[0], files: records });
  } catch (err) {
    if (savedFiles.length > 0 && !(err instanceof UploadError)) {
      await cleanupFiles(savedFiles, null);
    }
    const statusCode = err && err.statusCode ? err.statusCode : 500;
    const message = (err && err.message) || 'Не удалось сохранить файл';
    try {
      if (!req.readableEnded && !req.destroyed) req.resume();
    } catch (_) {}
    return sendJson(res, statusCode, { error: message });
  }
}

module.exports = {
  handleFileUpload,
  parseMultipartToDisk,
  sanitizeFilename,
  inferMimeType,
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_MB,
};
