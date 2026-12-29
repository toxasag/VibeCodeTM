'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const { handleFileUpload, sanitizeFilename, inferMimeType } = require('../vtm-files-upload.js');

const TEST_TOKEN = 'test-secret-token-12345';

function createMockDb() {
  const rows = [];
  return {
    rows,
    prepare(sql) {
      assert.ok(sql.includes('INSERT INTO files'), `unexpected SQL: ${sql}`);
      return {
        run(id, filename, mimetype, size, filePath, createdAt) {
          rows.push({ id, filename, mimetype, size, path: filePath, created_at: createdAt });
        },
      };
    },
    transaction(fn) {
      return (items) => fn(items);
    },
  };
}

function buildMultipart(parts, boundary = '----VtmTestBoundary999') {
  const chunks = [];
  for (const p of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`, 'utf8'));
    if (p.filename !== undefined) {
      const disp = p.useRfc5987
        ? `Content-Disposition: form-data; name="${p.name || 'files'}"; filename*=UTF-8''${encodeURIComponent(p.filename)}\r\n`
        : `Content-Disposition: form-data; name="${p.name || 'files'}"; filename="${p.filename}"\r\n`;
      chunks.push(Buffer.from(disp, 'utf8'));
      chunks.push(Buffer.from(`Content-Type: ${p.contentType || 'application/octet-stream'}\r\n\r\n`, 'utf8'));
    } else {
      chunks.push(Buffer.from(`Content-Disposition: form-data; name="${p.name}"\r\n\r\n`, 'utf8'));
    }
    chunks.push(Buffer.isBuffer(p.body) ? p.body : Buffer.from(p.body, 'utf8'));
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return { boundary, body: Buffer.concat(chunks) };
}

function sendRaw(port, { body, boundary, token, chunkSize = 0, abortAfterBytes = 0 }) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/api/files',
      method: 'POST',
      headers: {
        ...(token !== undefined ? { 'x-vtm-token': token } : {}),
        'content-type': `multipart/form-data; boundary=${boundary}`,
        'content-length': body.length,
      },
    }, (res) => {
      const out = [];
      res.on('data', (c) => out.push(c));
      res.on('end', () => {
        const text = Buffer.concat(out).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (_) {}
        resolve({ status: res.statusCode, text, json });
      });
    });

    req.on('error', (err) => {
      if (abortAfterBytes > 0) return resolve({ aborted: true, err: err.message });
      reject(err);
    });

    if (abortAfterBytes > 0) {
      req.write(body.subarray(0, abortAfterBytes));
      setTimeout(() => {
        req.destroy();
      }, 20);
      return;
    }

    if (chunkSize > 0) {
      let off = 0;
      const push = () => {
        if (off >= body.length) {
          req.end();
          return;
        }
        const slice = body.subarray(off, off + chunkSize);
        off += chunkSize;
        req.write(slice);
        setImmediate(push);
      };
      push();
    } else {
      req.end(body);
    }
  });
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function run() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vtm-upload-test-'));
  const uploadsDir = path.join(tmpRoot, 'uploads');
  const db = createMockDb();
  let currentMaxBytes = 2 * 1024 * 1024;

  const server = http.createServer((req, res) => {
    handleFileUpload(req, res, {
      uploadsDir,
      db,
      expectedToken: TEST_TOKEN,
      maxUploadBytes: currentMaxBytes,
    });
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  const cleanupDir = () => {
    if (!fs.existsSync(uploadsDir)) return;
    for (const name of fs.readdirSync(uploadsDir)) {
      fs.unlinkSync(path.join(uploadsDir, name));
    }
  };

  try {
    // Unit helpers
    assert.strictEqual(sanitizeFilename('../../etc/passwd.apk'), 'passwd.apk');
    assert.strictEqual(sanitizeFilename('..\\..\\Windows\\app name?.xapk'), 'app_name_.xapk');
    assert.strictEqual(inferMimeType('max.apk', 'application/octet-stream'), 'application/vnd.android.package-archive');
    assert.strictEqual(inferMimeType('max.xapk', ''), 'application/zip');
    assert.strictEqual(inferMimeType('trace.har', 'application/octet-stream'), 'application/json');

    // 1. Single APK upload
    {
      const apkData = Buffer.concat([Buffer.from('PK\x03\x04'), crypto.randomBytes(64 * 1024)]);
      const mp = buildMultipart([{ name: 'files', filename: 'test-app.apk', contentType: 'application/octet-stream', body: apkData }]);
      const res = await sendRaw(port, { ...mp, token: TEST_TOKEN });
      assert.strictEqual(res.status, 201, res.text);
      assert.ok(res.json && res.json.file && Array.isArray(res.json.files));
      assert.strictEqual(res.json.files.length, 1);
      assert.strictEqual(res.json.file.id, res.json.files[0].id);
      assert.strictEqual(res.json.file.filename, 'test-app.apk');
      assert.strictEqual(res.json.file.mimetype, 'application/vnd.android.package-archive');
      assert.strictEqual(res.json.file.size, apkData.length);
      assert.strictEqual(res.json.file.url, `/api/files/${res.json.file.id}`);
      assert.ok(!Number.isNaN(Date.parse(res.json.file.createdAt)));
      const row = db.rows[db.rows.length - 1];
      assert.strictEqual(row.id, res.json.file.id);
      assert.strictEqual(sha256(fs.readFileSync(row.path)), sha256(apkData));
      cleanupDir();
      console.log('PASS 1: single .apk upload');
    }

    // 2. Multi-file upload (.xapk + Cyrillic PNG + ignored text field)
    {
      const xapk = crypto.randomBytes(12345);
      const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(4000)]);
      const mp = buildMultipart([
        { name: 'note', body: 'hello world' },
        { name: 'files', filename: 'max-bundle.xapk', contentType: 'application/octet-stream', body: xapk },
        { name: 'files', filename: 'скриншот тест.png', contentType: 'image/png', body: png, useRfc5987: true },
      ]);
      const res = await sendRaw(port, { ...mp, token: TEST_TOKEN });
      assert.strictEqual(res.status, 201, res.text);
      assert.strictEqual(res.json.files.length, 2);
      assert.strictEqual(res.json.files[0].mimetype, 'application/zip');
      assert.strictEqual(res.json.files[1].filename, 'скриншот_тест.png');
      assert.strictEqual(res.json.files[1].mimetype, 'image/png');
      assert.strictEqual(sha256(fs.readFileSync(db.rows[db.rows.length - 2].path)), sha256(xapk));
      assert.strictEqual(sha256(fs.readFileSync(db.rows[db.rows.length - 1].path)), sha256(png));
      cleanupDir();
      console.log('PASS 2: multi-file .xapk + Cyrillic .png upload');
    }

    // 3. Path traversal sanitization
    {
      const data = Buffer.from('PK\x03\x04safe');
      const mp = buildMultipart([{ name: 'files', filename: '../../etc/passwd.apk', body: data }]);
      const res = await sendRaw(port, { ...mp, token: TEST_TOKEN });
      assert.strictEqual(res.status, 201, res.text);
      assert.strictEqual(res.json.file.filename, 'passwd.apk');
      const savedPath = db.rows[db.rows.length - 1].path;
      assert.strictEqual(path.dirname(savedPath), uploadsDir);
      assert.strictEqual(sha256(fs.readFileSync(savedPath)), sha256(data));
      cleanupDir();
      console.log('PASS 3: path traversal sanitized');
    }

    // 4. Unauthorized
    {
      const rowsBefore = db.rows.length;
      const mp = buildMultipart([{ name: 'files', filename: 'x.apk', body: Buffer.from('abc') }]);
      const r1 = await sendRaw(port, { ...mp, token: 'wrong-token' });
      const r2 = await sendRaw(port, { ...mp, token: undefined });
      assert.strictEqual(r1.status, 401);
      assert.strictEqual(r2.status, 401);
      assert.strictEqual(db.rows.length, rowsBefore);
      assert.strictEqual(fs.readdirSync(uploadsDir).length, 0);
      console.log('PASS 4: unauthorized rejected with 401');
    }

    // 5. Oversized file (64 KB limit, 100 KB payload)
    {
      currentMaxBytes = 64 * 1024;
      const rowsBefore = db.rows.length;
      const big = crypto.randomBytes(100 * 1024);
      const mp = buildMultipart([{ name: 'files', filename: 'huge.apk', body: big }]);
      const res = await sendRaw(port, { ...mp, token: TEST_TOKEN });
      assert.strictEqual(res.status, 413, res.text);
      assert.strictEqual(db.rows.length, rowsBefore);
      assert.strictEqual(fs.readdirSync(uploadsDir).length, 0);
      currentMaxBytes = 2 * 1024 * 1024;
      console.log('PASS 5: oversized file rejected with 413 and cleaned up');
    }

    // 6. Empty file
    {
      const rowsBefore = db.rows.length;
      const mp = buildMultipart([{ name: 'files', filename: 'empty.apk', body: Buffer.alloc(0) }]);
      const res = await sendRaw(port, { ...mp, token: TEST_TOKEN });
      assert.strictEqual(res.status, 400, res.text);
      assert.strictEqual(db.rows.length, rowsBefore);
      assert.strictEqual(fs.readdirSync(uploadsDir).length, 0);
      console.log('PASS 6: empty file rejected with 400 and cleaned up');
    }

    // 7. Mid-stream client abort
    {
      const rowsBefore = db.rows.length;
      const payload = crypto.randomBytes(128 * 1024);
      const mp = buildMultipart([{ name: 'files', filename: 'aborted.apk', body: payload }]);
      await sendRaw(port, { ...mp, token: TEST_TOKEN, abortAfterBytes: 1024 });
      await new Promise((r) => setTimeout(r, 150));
      assert.strictEqual(db.rows.length, rowsBefore);
      assert.strictEqual(fs.readdirSync(uploadsDir).length, 0);
      console.log('PASS 7: mid-stream abort leaves zero orphan files');
    }

    // 8. Chunked boundary-split stress test (7-byte and 13-byte chunks)
    {
      const tricky = Buffer.concat([
        Buffer.from('PK\x03\x04'),
        Buffer.from('\r\n--not-a-boundary\r\n'),
        Buffer.from('\r\n----VtmTestBoundary999Xnot-end\r\n'),
        crypto.randomBytes(17777),
      ]);
      const mp = buildMultipart([
        { name: 'files', filename: 'split-test-1.apk', body: tricky },
        { name: 'files', filename: 'split-test-2.bin', body: crypto.randomBytes(3333) },
      ]);
      for (const sz of [7, 13]) {
        const res = await sendRaw(port, { ...mp, token: TEST_TOKEN, chunkSize: sz });
        assert.strictEqual(res.status, 201, `chunkSize=${sz}: ${res.text}`);
        assert.strictEqual(res.json.files.length, 2);
        const r1 = db.rows[db.rows.length - 2];
        const r2 = db.rows[db.rows.length - 1];
        assert.strictEqual(sha256(fs.readFileSync(r1.path)), sha256(tricky));
        assert.strictEqual(r2.size, 3333);
        cleanupDir();
      }
      console.log('PASS 8: chunked boundary-split stress test (7B & 13B chunks)');
    }

    console.log('\nALL 8 TESTS PASSED');
  } finally {
    server.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
