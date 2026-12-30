'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const Module = require('module');
const path = require('path');

try {
  require.resolve('better-sqlite3');
} catch (_) {
  const origLoad = Module._load;
  Module._load = function (req, parent, isMain) {
    if (req === 'better-sqlite3') return class MockDb {};
    return origLoad.apply(this, arguments);
  };
}

const { extractJsonObject, buildTranscriptSnippet } = require('../session-summarizer.js');
const { buildCurrentStateMarkdown } = require('../sync-project-memory.js');

// 1. extractJsonObject handles raw, fenced, and prose-wrapped JSON
{
  const r1 = extractJsonObject('{"title_short":"A","outcome":"done"}');
  assert.strictEqual(r1.title_short, 'A');

  const r2 = extractJsonObject('Вот карточка:\n```json\n{"title_short":"B","outcome":"partial"}\n```\nГотово.');
  assert.strictEqual(r2.title_short, 'B');
  assert.strictEqual(r2.outcome, 'partial');

  const r3 = extractJsonObject('Ответ модели: {"title_short":"C","summary":"ok"} (конец)');
  assert.strictEqual(r3.title_short, 'C');
  console.log('PASS 1: extractJsonObject handles raw, fenced, and prose JSON');
}

// 2. buildTranscriptSnippet preserves head and tail of huge transcripts
{
  const msgs = [];
  for (let i = 0; i < 40; i++) {
    msgs.push({ seq: i, role: i % 2 === 0 ? 'USER' : 'ASSISTANT', ts: 1700000000000 + i * 1000, text: `MSG_${i}_` + 'X'.repeat(800) });
  }
  const snip = buildTranscriptSnippet(msgs);
  assert.ok(snip.includes('MSG_0_'));
  assert.ok(snip.includes('MSG_39_'));
  assert.ok(snip.includes('пропущена середина диалога'));
  assert.ok(snip.length <= 17000);
  console.log('PASS 2: buildTranscriptSnippet keeps head + tail cleanly');
}

// 3. buildCurrentStateMarkdown caps size <= 14 KB and includes tail of 650 KB PROJECT_MEMORY.md
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vtm-mem-state-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({
      name: 'demo-app',
      dependencies: { fastify: '^5.0.0', next: '^15.0.0', pg: '^8.0.0' },
    }));
    const hugePm = 'VERY_OLD_TOP_LINE\n' + ('old log line 1234567890\n'.repeat(28000)) + '\n### 2026-12-30\nFRESH_TAIL_MARKER_XYZ\n';
    assert.ok(hugePm.length > 600000);
    fs.writeFileSync(path.join(tmpDir, 'docs', 'PROJECT_MEMORY.md'), hugePm);

    const projSessions = [
      { id: '2cdedd49-aaaa-bbbb-cccc-1234567890ab', name: 'Stories audit', status: 'completed', updated_at: 1798557000000 },
    ];
    const summariesMap = new Map([
      ['2cdedd49-aaaa-bbbb-cccc-1234567890ab', {
        title_short: 'Аудит сторис MAX и планировщик',
        summary: 'Проверен модуль сторис, схема БД story_posts с RLS и интеграция MAX.',
        changes_json: JSON.stringify(['stories.service.ts: добавлены поля TTL']),
        contracts_json: JSON.stringify(['Таблица story_posts с tenant_id RLS']),
        fixes_and_risks_json: JSON.stringify(['Не хватало external_story_id']),
      }],
    ]);
    const hist = [['backend/src/stories.service.ts', ['2cdedd49', '01d23053', '9c9c3046']]];
    const caps = { components: [{ name: 'A' }, { name: 'B' }], services: [{ name: 'S' }], hooks: [] };

    const md = buildCurrentStateMarkdown({
      projectName: 'GETVOXLY',
      projectPath: tmpDir,
      projSessions,
      summariesMap,
      hist,
      caps,
    });
    assert.ok(Buffer.byteLength(md, 'utf8') <= 14000, `Expected <= 14000 bytes, got ${Buffer.byteLength(md, 'utf8')}`);
    assert.ok(md.includes('fastify') && md.includes('next'));
    assert.ok(md.includes('2cdedd49'));
    assert.ok(md.includes('Аудит сторис MAX'));
    assert.ok(md.includes('backend/src/stories.service.ts'));
    assert.ok(md.includes('FRESH_TAIL_MARKER_XYZ'), 'Tail marker from 650 KB PROJECT_MEMORY.md must be preserved!');
    assert.ok(!md.includes('VERY_OLD_TOP_LINE'), 'Should show tail, not obsolete head');
    console.log(`PASS 3: buildCurrentStateMarkdown size=${Buffer.byteLength(md, 'utf8')}B <= 14KB with fresh tail preserved`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

console.log('\nALL 3 PROJECT MEMORY TESTS PASSED');
