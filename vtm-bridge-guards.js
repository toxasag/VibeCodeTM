'use strict';

const DEFAULT_MIN_CHARS = Math.max(4096, Number(process.env.VTM_TOOL_COMPACT_MIN_CHARS) || 32768);
const DEFAULT_KEEP_RECENT = Math.max(1, Number(process.env.VTM_TOOL_COMPACT_KEEP_RECENT) || 4);
const DEFAULT_HEAD_CHARS = 3000;
const DEFAULT_TAIL_CHARS = 1500;

const LAZY_STUB_PATTERNS = [
  {
    id: 'ellipsis_existing_line',
    re: /\/\/\s*(?:\.\.\.|…)\s*(?:existing|rest of|unchanged|same as|remaining|more code|остальной код|код без изменений|далее аналогично|остальная часть)/i,
  },
  {
    id: 'ellipsis_existing_block',
    re: /\/\*\s*(?:\.\.\.|…)\s*(?:existing|rest of|unchanged|остальной код|без изменений)/i,
  },
  {
    id: 'ellipsis_existing_hash',
    re: /#\s*(?:\.\.\.|…)\s*(?:existing|rest of|unchanged|остальной код|без изменений)/i,
  },
  {
    id: 'todo_implement',
    re: /(?:\/\/|#)\s*TODO\s*:\s*(?:implement|add logic|fill in|complete this|реализовать|дописать|добавить логику)/i,
  },
  {
    id: 'pass_todo',
    re: /\bpass\s*#\s*TODO\b/i,
  },
];

function getCompactionConfig(opts = {}) {
  const disabled = opts.disabled === true || process.env.VTM_TOOL_COMPACT_DISABLED === '1';
  const minChars = Number.isFinite(Number(opts.minChars)) && Number(opts.minChars) > 0
    ? Number(opts.minChars)
    : DEFAULT_MIN_CHARS;
  const keepRecent = Number.isFinite(Number(opts.keepRecent)) && Number(opts.keepRecent) >= 1
    ? Math.floor(Number(opts.keepRecent))
    : DEFAULT_KEEP_RECENT;
  const headChars = Number.isFinite(Number(opts.headChars)) && Number(opts.headChars) > 0
    ? Math.floor(Number(opts.headChars))
    : DEFAULT_HEAD_CHARS;
  const tailChars = Number.isFinite(Number(opts.tailChars)) && Number(opts.tailChars) > 0
    ? Math.floor(Number(opts.tailChars))
    : DEFAULT_TAIL_CHARS;
  return { enabled: !disabled, minChars, keepRecent, headChars, tailChars };
}

/**
 * Compacts oversized historical `role === "tool"` outputs while keeping the
 * most recent tool outputs and all message ordering / tool_call_id fields intact.
 */
function compactOldToolResults(openAiMessages, opts = {}) {
  if (!Array.isArray(openAiMessages)) {
    return { messages: openAiMessages, compactedCount: 0, savedChars: 0 };
  }
  const cfg = getCompactionConfig(opts);
  if (!cfg.enabled) {
    return { messages: openAiMessages, compactedCount: 0, savedChars: 0 };
  }

  const toolIndices = [];
  for (let i = 0; i < openAiMessages.length; i++) {
    const m = openAiMessages[i];
    if (m && m.role === 'tool') toolIndices.push(i);
  }
  if (toolIndices.length <= cfg.keepRecent) {
    return { messages: openAiMessages, compactedCount: 0, savedChars: 0 };
  }

  const protectedSet = new Set(toolIndices.slice(-cfg.keepRecent));
  let compactedCount = 0;
  let savedChars = 0;

  const messages = openAiMessages.map((m, idx) => {
    if (!m || m.role !== 'tool' || protectedSet.has(idx)) return m;
    if (typeof m.content !== 'string' || m.content.length < cfg.minChars) return m;
    if (m.content.length <= cfg.headChars + cfg.tailChars + 200) return m;

    const head = m.content.slice(0, cfg.headChars);
    const tail = m.content.slice(-cfg.tailChars);
    const omittedChars = m.content.length - head.length - tail.length;
    const omittedKb = Math.max(1, Math.round(omittedChars / 1024));
    const marker = `\n\n[... сжато VibeCodeTM: скрыто ${omittedKb} КБ старого вывода инструмента; если нужны детали — перечитай файл или повтори команду ...]\n\n`;
    const compacted = head + marker + tail;

    if (compacted.length >= m.content.length) return m;
    compactedCount++;
    savedChars += m.content.length - compacted.length;
    return { ...m, content: compacted };
  });

  return { messages, compactedCount, savedChars };
}

/**
 * High-precision detector for truncated/placeholder code stubs.
 */
function detectLazyStubs(codeText) {
  if (typeof codeText !== 'string' || codeText.length < 10) {
    return { found: false, matches: [] };
  }
  const matches = [];
  for (const pat of LAZY_STUB_PATTERNS) {
    const m = codeText.match(pat.re);
    if (m && m[0]) {
      matches.push({ id: pat.id, snippet: m[0].trim().slice(0, 80) });
    }
  }
  return { found: matches.length > 0, matches };
}

module.exports = {
  compactOldToolResults,
  getCompactionConfig,
  detectLazyStubs,
  LAZY_STUB_PATTERNS,
  DEFAULT_MIN_CHARS,
  DEFAULT_KEEP_RECENT,
};
