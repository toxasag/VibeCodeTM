'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const { handleProjectFileUploadRoutes } = require('../vtm-project-upload.js');

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function httpRequest(port, { method = 'GET', reqPath, headers = {}, body = null, abortAfterBytes = 0 }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers }, (res) => {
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
    if (abortAfterBytes > 0 && Buffer.isBuffer(body)) {
      req.write(body.subarray(0, abortAfterBytes));
      setTimeout(() => req.destroy(), 20);
      return;
    }
    if (body !== null) req.end(body);
    else req.end();
  });
}

function postJson(port, reqPath, obj) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  return httpRequest(port, {
    method: 'POST',
    reqPath,
    headers: { 'content-type': 'application/json', 'content-length': buf.length },
    body: buf,
  });
}

function postChunk(port, uploadId, offset, buf, abortAfterBytes = 0) {
  return httpRequest(port, {
    method: 'POST',
    reqPath: `/api/projects/files/chunk?uploadId=${encodeURIComponent(uploadId)}&offset=${offset}`,
    headers: { 'content-type': 'application/octet-stream', 'content-length': buf.length },
    body: buf,
    abortAfterBytes,
  });
}

async function run() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vtm-proj-upload-test-'));
  const projectsRoot = path.join(tmpRoot, 'projects');
  const partialDir = path.join(tmpRoot, 'partials');
  const projDir = path.join(projectsRoot, 'GETVOXLY');
  fs.mkdirSync(projDir, { recursive: true });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const handled = await handleProjectFileUploadRoutes(req, res, url, {
      projectsRoot,
      partialDir,
      chunkSize: 64 * 1024,
      maxChunkBytes: 256 * 1024,
    });
    if (!handled) {
      res.writeHead(404);
      res.end('not found');
    }
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  try {
    // 1. Full 3-chunk upload
    {
      const payload = Buffer.concat([Buffer.from('PK\x03\x04'), crypto.randomBytes(150 * 1024)]);
      const init = await postJson(port, '/api/projects/files/init', {
        project: 'GETVOXLY',
        subdir: 'apk',
        filename: 'app.apk',
        size: payload.length,
        lastModified: 1700000000000,
      });
      assert.strictEqual(init.status, 200, init.text);
      assert.strictEqual(init.json.ok, true);
      assert.strictEqual(init.json.resumed, false);
      assert.strictEqual(init.json.offset, 0);

      const id = init.json.uploadId;
      const c1 = payload.subarray(0, 64 * 1024);
      const c2 = payload.subarray(64 * 1024, 128 * 1024);
      const c3 = payload.subarray(128 * 1024);

      const r1 = await postChunk(port, id, 0, c1);
      assert.strictEqual(r1.status, 200, r1.text);
      assert.strictEqual(r1.json.offset, c1.length);

      const r2 = await postChunk(port, id, c1.length, c2);
      assert.strictEqual(r2.status, 200, r2.text);
      assert.strictEqual(r2.json.offset, c1.length + c2.length);

      const r3 = await postChunk(port, id, c1.length + c2.length, c3);
      assert.strictEqual(r3.status, 200, r3.text);
      assert.strictEqual(r3.json.done, true);

      const done = await postJson(port, '/api/projects/files/complete', { uploadId: id });
      assert.strictEqual(done.status, 200, done.text);
      assert.strictEqual(done.json.relPath, 'apk/app.apk');
      const finalPath = path.join(projDir, 'apk', 'app.apk');
      assert.strictEqual(sha256(fs.readFileSync(finalPath)), sha256(payload));
      assert.strictEqual(fs.existsSync(path.join(partialDir, `${id}.part`)), false);
      assert.strictEqual(fs.existsSync(path.join(partialDir, `${id}.meta.json`)), false);
      console.log('PASS 1: full 3-chunk upload');
    }

    // 2. True resume after interruption
    {
      const payload = crypto.randomBytes(140 * 1024);
      const meta = {
        project: 'GETVOXLY',
        subdir: 'resumed',
        filename: 'big.bin',
        size: payload.length,
        lastModified: 1700000001234,
      };
      const init1 = await postJson(port, '/api/projects/files/init', meta);
      assert.strictEqual(init1.status, 200);
      const id = init1.json.uploadId;
      const split = 64 * 1024;
      const r1 = await postChunk(port, id, 0, payload.subarray(0, split));
      assert.strictEqual(r1.status, 200);

      // Simulate browser refresh: call init again
      const init2 = await postJson(port, '/api/projects/files/init', meta);
      assert.strictEqual(init2.status, 200);
      assert.strictEqual(init2.json.uploadId, id);
      assert.strictEqual(init2.json.resumed, true);
      assert.strictEqual(init2.json.offset, split);

      const r2 = await postChunk(port, id, split, payload.subarray(split));
      assert.strictEqual(r2.status, 200);
      assert.strictEqual(r2.json.done, true);

      const done = await postJson(port, '/api/projects/files/complete', { uploadId: id });
      assert.strictEqual(done.status, 200);
      assert.strictEqual(sha256(fs.readFileSync(done.json.fullPath)), sha256(payload));
      console.log('PASS 2: true resume after interruption');
    }

    // 3. Offset mismatch recovery (409)
    {
      const payload = crypto.randomBytes(50 * 1024);
      const init = await postJson(port, '/api/projects/files/init', {
        project: 'GETVOXLY',
        filename: 'mismatch.bin',
        size: payload.length,
        lastModified: 1700000005000,
      });
      const id = init.json.uploadId;
      await postChunk(port, id, 0, payload.subarray(0, 10000));
      const bad = await postChunk(port, id, 0, payload.subarray(0, 10000));
      assert.strictEqual(bad.status, 409, bad.text);
      assert.strictEqual(bad.json.expectedOffset, 10000);
      const ok = await postChunk(port, id, bad.json.expectedOffset, payload.subarray(10000));
      assert.strictEqual(ok.status, 200);
      const done = await postJson(port, '/api/projects/files/complete', { uploadId: id });
      assert.strictEqual(done.status, 200);
      assert.strictEqual(sha256(fs.readFileSync(done.json.fullPath)), sha256(payload));
      console.log('PASS 3: offset mismatch 409 recovery');
    }

    // 4. Mid-chunk abort rolls back cleanly to previous chunk offset
    {
      const payload = crypto.randomBytes(128 * 1024);
      const init = await postJson(port, '/api/projects/files/init', {
        project: 'GETVOXLY',
        filename: 'abort.bin',
        size: payload.length,
        lastModified: 1700000009000,
      });
      const id = init.json.uploadId;
      const firstEnd = 40000;
      await postChunk(port, id, 0, payload.subarray(0, firstEnd));

      const aborted = await postChunk(port, id, firstEnd, payload.subarray(firstEnd), 12345);
      assert.ok(aborted.aborted || aborted.status >= 400);
      await new Promise((r) => setTimeout(r, 150));

      const partPath = path.join(partialDir, `${id}.part`);
      assert.strictEqual(fs.statSync(partPath).size, firstEnd);

      const retry = await postChunk(port, id, firstEnd, payload.subarray(firstEnd));
      assert.strictEqual(retry.status, 200, retry.text);
      const done = await postJson(port, '/api/projects/files/complete', { uploadId: id });
      assert.strictEqual(done.status, 200);
      assert.strictEqual(sha256(fs.readFileSync(done.json.fullPath)), sha256(payload));
      console.log('PASS 4: mid-chunk abort rollback + retry');
    }

    // 5. Path traversal blocked & filename sanitized
    {
      const t1 = await postJson(port, '/api/projects/files/init', {
        project: '../etc',
        filename: 'a.apk',
        size: 100,
      });
      assert.strictEqual(t1.status, 400);

      const t2 = await postJson(port, '/api/projects/files/init', {
        project: 'GETVOXLY',
        subdir: '../../tmp',
        filename: 'a.apk',
        size: 100,
      });
      assert.strictEqual(t2.status, 400);

      const t3 = await postJson(port, '/api/projects/files/init', {
        project: 'GETVOXLY',
        filename: '../../evil.apk',
        size: 100,
      });
      assert.strictEqual(t3.status, 200);
      assert.strictEqual(t3.json.filename, 'evil.apk');
      assert.strictEqual(t3.json.finalRelPath, 'evil.apk');
      await postJson(port, '/api/projects/files/cancel', { uploadId: t3.json.uploadId });
      console.log('PASS 5: path traversal blocked & filename sanitized');
    }

    // 6. Cancel cleans up partial + meta
    {
      const init = await postJson(port, '/api/projects/files/init', {
        project: 'GETVOXLY',
        filename: 'cancel-me.bin',
        size: 2048,
        lastModified: 1700000012000,
      });
      const id = init.json.uploadId;
      await postChunk(port, id, 0, crypto.randomBytes(512));
      const cancel = await postJson(port, '/api/projects/files/cancel', { uploadId: id });
      assert.strictEqual(cancel.status, 200);
      assert.strictEqual(fs.existsSync(path.join(partialDir, `${id}.part`)), false);
      assert.strictEqual(fs.existsSync(path.join(partialDir, `${id}.meta.json`)), false);
      console.log('PASS 6: cancel cleans up .part and .meta.json');
    }

    // 7. rsync-info endpoint
    {
      const res = await httpRequest(port, {
        method: 'GET',
        reqPath: '/api/projects/files/rsync-info?project=GETVOXLY&subdir=apk',
      });
      assert.strictEqual(res.status, 200, res.text);
      assert.strictEqual(res.json.ok, true);
      assert.strictEqual(res.json.remoteDir, path.join(projDir, 'apk'));
      assert.ok(res.json.commands.alias.includes('rsync -avhP --partial --append-verify'));
      assert.ok(res.json.commands.alias.includes('svodkapress-vps:'));
      console.log('PASS 7: rsync-info endpoint');
    }

    console.log('\nALL 7 PROJECT UPLOAD TESTS PASSED');
  } finally {
    server.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
