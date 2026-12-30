'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  analyzeImpact,
  verifyImpact,
  parseImportedByMd,
  parseFileHistoryMd,
} = require('../vtm-impact.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vtm-impact-test-'));
try {
  // Setup sample repo + .vibecodetm-memory markdown fallback
  fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'tests'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, '.vibecodetm-memory'), { recursive: true });

  fs.writeFileSync(path.join(tmpDir, 'src', 'deals.js'), 'module.exports = { deal: () => 42 };\n');
  fs.writeFileSync(path.join(tmpDir, 'src', 'routes.js'), 'const { deal } = require("./deals");\nmodule.exports = deal;\n');
  fs.writeFileSync(path.join(tmpDir, 'src', 'app.js'), 'const r = require("./routes");\nmodule.exports = r;\n');
  fs.writeFileSync(path.join(tmpDir, 'tests', 'test_deals.js'), 'const assert = require("assert"); const { deal } = require("../src/deals"); assert.strictEqual(deal(), 42);\n');

  fs.writeFileSync(
    path.join(tmpDir, '.vibecodetm-memory', 'IMPORTED_BY.md'),
    [
      '# IMPORTED_BY',
      '| Файл | Импортёров | Список |',
      '|---|---:|---|',
      '| `src/deals.js` | 2 | `src/routes.js`, `tests/test_deals.js` |',
      '| `src/routes.js` | 1 | `src/app.js` |',
    ].join('\n')
  );

  fs.writeFileSync(
    path.join(tmpDir, '.vibecodetm-memory', 'FILE_HISTORY.md'),
    [
      '# FILE_HISTORY',
      '| Файл | Сессий | Список |',
      '|---|---:|---|',
      '| `src/deals.js` | 4 | `aaaa1111` Fix deal calc; `bbbb2222` Deal perms |',
    ].join('\n')
  );

  // 1. Parsers
  const ib = parseImportedByMd(fs.readFileSync(path.join(tmpDir, '.vibecodetm-memory', 'IMPORTED_BY.md'), 'utf8'));
  assert.deepStrictEqual(ib.get('src/deals.js'), ['src/routes.js', 'tests/test_deals.js']);
  const fh = parseFileHistoryMd(fs.readFileSync(path.join(tmpDir, '.vibecodetm-memory', 'FILE_HISTORY.md'), 'utf8'));
  assert.strictEqual(fh.get('src/deals.js').count, 4);
  console.log('PASS 1: markdown parsers');

  // 2. Impact analysis (Hop 1, Hop 2, Hotspot, Related Tests)
  const report = analyzeImpact(tmpDir, ['src/deals.js'], { memoryDbPath: '/nonexistent/memory.db' });
  assert.strictEqual(report.totalDirectImporters, 2);
  assert.strictEqual(report.totalHop2Importers, 1);
  assert.strictEqual(report.hotspots.length, 1);
  assert.strictEqual(report.hotspots[0].count, 4);
  assert.ok(report.relatedTests.includes('tests/test_deals.js'));
  console.log('PASS 2: Hop-1, Hop-2, hotspot, and related test detection');

  // 3. Verify PASS on clean codebase
  const vOk = verifyImpact(tmpDir, report);
  assert.strictEqual(vOk.ok, true);
  assert.ok(vOk.syntaxChecks.every((s) => s.ok));
  assert.ok(vOk.testRuns.some((t) => t.file === 'tests/test_deals.js' && t.ok && !t.skipped));
  console.log('PASS 3: verify gate passes cleanly');

  // 4. Verify FAIL when a direct importer has a syntax error
  fs.writeFileSync(path.join(tmpDir, 'src', 'routes.js'), 'function broken( { return ;');
  const vBad = verifyImpact(tmpDir, report);
  assert.strictEqual(vBad.ok, false);
  assert.ok(vBad.syntaxChecks.some((s) => s.file === 'src/routes.js' && !s.ok));
  console.log('PASS 4: verify gate catches broken direct importer syntax');

  console.log('\nALL 4 VTM-IMPACT TESTS PASSED');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
