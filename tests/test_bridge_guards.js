'use strict';

const assert = require('assert');
const {
  compactOldToolResults,
  detectLazyStubs,
  getCompactionConfig,
} = require('../vtm-bridge-guards.js');

// 1. Keep recent 4 tool results untouched even if > 32 KB
{
  const big = 'A'.repeat(40000);
  const msgs = [
    { role: 'system', content: 'sys' },
    { role: 'tool', tool_call_id: 'c1', content: big },
    { role: 'tool', tool_call_id: 'c2', content: big },
    { role: 'tool', tool_call_id: 'c3', content: big },
    { role: 'tool', tool_call_id: 'c4', content: big },
  ];
  const r = compactOldToolResults(msgs);
  assert.strictEqual(r.compactedCount, 0);
  assert.strictEqual(r.savedChars, 0);
  assert.strictEqual(r.messages[1].content.length, 40000);
  console.log('PASS 1: recent 4 tool results protected');
}

// 2. Compact old >= 32 KB tool results, preserve head/tail/tool_call_id/order and <32 KB
{
  const headMark = 'HEAD_MARKER_123\n';
  const tailMark = '\nTAIL_MARKER_999';
  const hugeOld = headMark + 'X'.repeat(50000) + tailMark;
  const smallOld = 'S'.repeat(10000);
  const hugeRecent = 'R'.repeat(45000);
  const msgs = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'U'.repeat(45000) },
    { role: 'tool', tool_call_id: 'old_big', content: hugeOld },
    { role: 'tool', tool_call_id: 'old_small', content: smallOld },
    { role: 'assistant', content: 'A'.repeat(45000) },
    { role: 'tool', tool_call_id: 'r1', content: hugeRecent },
    { role: 'tool', tool_call_id: 'r2', content: 'ok2' },
    { role: 'tool', tool_call_id: 'r3', content: 'ok3' },
    { role: 'tool', tool_call_id: 'r4', content: 'ok4' },
  ];

  const r = compactOldToolResults(msgs);
  assert.strictEqual(r.compactedCount, 1);
  assert.ok(r.savedChars > 40000);
  assert.strictEqual(r.messages.length, msgs.length);

  // User/assistant/system untouched even though > 32 KB
  assert.strictEqual(r.messages[1].content.length, 45000);
  assert.strictEqual(r.messages[4].content.length, 45000);

  // Old big compacted cleanly with head, tail, and tool_call_id preserved
  const cOld = r.messages[2];
  assert.strictEqual(cOld.role, 'tool');
  assert.strictEqual(cOld.tool_call_id, 'old_big');
  assert.ok(cOld.content.startsWith(headMark));
  assert.ok(cOld.content.endsWith(tailMark));
  assert.ok(cOld.content.includes('сжато VibeCodeTM'));
  assert.ok(cOld.content.length < 5000);

  // Old small (< 32 KB) untouched
  assert.strictEqual(r.messages[3].content.length, 10000);

  // Recent big untouched
  assert.strictEqual(r.messages[5].content.length, 45000);
  console.log('PASS 2: old >=32KB compacted, small & recent & non-tool untouched');
}

// 3. Kill-switch env var disables compaction
{
  const prev = process.env.VTM_TOOL_COMPACT_DISABLED;
  process.env.VTM_TOOL_COMPACT_DISABLED = '1';
  try {
    assert.strictEqual(getCompactionConfig().enabled, false);
    const msgs = [
      { role: 'tool', tool_call_id: 't1', content: 'Z'.repeat(50000) },
      { role: 'tool', tool_call_id: 't2', content: '2' },
      { role: 'tool', tool_call_id: 't3', content: '3' },
      { role: 'tool', tool_call_id: 't4', content: '4' },
      { role: 'tool', tool_call_id: 't5', content: '5' },
    ];
    const r = compactOldToolResults(msgs);
    assert.strictEqual(r.compactedCount, 0);
    assert.strictEqual(r.messages[0].content.length, 50000);
  } finally {
    if (prev === undefined) delete process.env.VTM_TOOL_COMPACT_DISABLED;
    else process.env.VTM_TOOL_COMPACT_DISABLED = prev;
  }
  console.log('PASS 3: kill-switch env var works');
}

// 4. detectLazyStubs positive cases
{
  const samples = [
    'function foo() {\n  // ... existing code ...\n  return 1;\n}',
    'function bar() {\n  // ... остальной код без изменений\n}',
    '/* ... unchanged ... */',
    'def run():\n    # ... rest of the implementation\n    pass',
    'function x() {\n  // TODO: implement auth logic\n}',
    'def y():\n    # TODO: реализовать проверку\n    return None',
    'def z():\n    pass # TODO',
  ];
  for (const s of samples) {
    const res = detectLazyStubs(s);
    assert.strictEqual(res.found, true, `Expected stub detection on: ${s}`);
  }
  console.log('PASS 4: detectLazyStubs catches all lazy stub patterns');
}

// 5. detectLazyStubs zero false positives on normal code
{
  const clean = [
    'export function add(a, b) { return a + b; }',
    'const copy = { ...existingObj, id: 2 };',
    '// TODO: refactor naming later in v2',
    'def parse(items):\n    return [x.strip() for x in items if x]',
    'const url = "https://example.com/api/v1/todos";',
  ];
  for (const c of clean) {
    const res = detectLazyStubs(c);
    assert.strictEqual(res.found, false, `Unexpected false positive on: ${c} -> ${JSON.stringify(res.matches)}`);
  }
  console.log('PASS 5: detectLazyStubs has zero false positives on normal code');
}

console.log('\nALL 5 BRIDGE GUARDS TESTS PASSED');
