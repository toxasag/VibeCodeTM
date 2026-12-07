'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const advisor = require('../skills_advisor_v2');

const ROOT = path.resolve(__dirname, '..');
const SKILLS_DIR = path.join(ROOT, '.agents', 'skills');

const TIER2_SLUGS = [
  'systematic-debugging',
  'verification-before-completion',
  'writing-plans',
  'subagent-driven-development',
  'product-capability',
  'module-regression',
  'agent-introspection-debugging',
  'security-review',
  'frontend-patterns',
  'backend-patterns',
  'e2e-testing',
  'documentation-lookup',
  'mcp-builder',
  'pdf',
  'xlsx',
  'docx',
  'ui-demo',
];

const TIER3_SLUGS = [
  'product-marketing',
  'cro',
  'onboarding',
  'copy-editing',
  'site-architecture',
  'programmatic-seo',
  'seo-ai-visibility',
  'analytics',
];

const GOOGLE_DESIGN_SLUGS = [
  'gemini-frontend-design',
  'extract-design-md',
  'modern-web-guidance',
  'a11y-debugging',
  'gemini-api-cli',
];

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
}

// 1. Disk presence & ontology registration
check('All 17 Tier 2, 8 Tier 3, and 5 Google design/visual skills exist on disk and in SKILLS_ONTOLOGY', () => {
  assert.strictEqual(TIER2_SLUGS.length, 17);
  assert.strictEqual(TIER3_SLUGS.length, 8);
  assert.strictEqual(GOOGLE_DESIGN_SLUGS.length, 5);
  for (const slug of [...TIER2_SLUGS, ...TIER3_SLUGS, ...GOOGLE_DESIGN_SLUGS]) {
    const mdPath = path.join(SKILLS_DIR, slug, 'SKILL.md');
    assert.ok(fs.existsSync(mdPath), `Missing SKILL.md for ${slug}`);
    assert.ok(fs.statSync(mdPath).size > 100, `Empty SKILL.md for ${slug}`);
    assert.ok(advisor.SKILLS_ONTOLOGY[slug], `Missing SKILLS_ONTOLOGY entry for ${slug}`);
  }
  const nanoRef = path.join(SKILLS_DIR, 'gemini-api-cli', 'references', 'nano-banana-prompting.md');
  assert.ok(fs.existsSync(nanoRef) && fs.statSync(nanoRef).size > 500, 'Missing Nano Banana prompting guide reference');
  const glassEx = path.join(SKILLS_DIR, 'extract-design-md', 'examples', 'atmospheric-glass-DESIGN.md');
  assert.ok(fs.existsSync(glassEx) && fs.statSync(glassEx).size > 500, 'Missing atmospheric-glass DESIGN.md example');
  for (const slug of TIER3_SLUGS) {
    assert.ok(advisor.MARKETING_ONLY_SLUGS.has(slug), `${slug} must be in MARKETING_ONLY_SLUGS`);
  }
});

// 2. Intent classification (positive & negative)
check('Intent classifier detects new engineering & marketing intents cleanly', () => {
  assert.ok(advisor.analyzeTaskIntent('Почини 500 traceback в app/main.py').includes('BUG_FIX'));
  assert.ok(advisor.analyzeTaskIntent('Добавь миграцию postgres с RLS policy для tenant_id').includes('DB_RLS_MIGRATION'));
  assert.ok(advisor.analyzeTaskIntent('Сделай security аудит авторизации и защиты от XSS').includes('SECURITY_VAULT'));
  assert.ok(advisor.analyzeTaskIntent('Спроектируй спецификацию PRD и инварианты биллинга').includes('PLANNING_SPEC'));
  assert.ok(advisor.analyzeTaskIntent('Воркер зациклился и тупит на повторных ретраях').includes('AGENT_DEBUG'));
  assert.ok(advisor.analyzeTaskIntent('Создай новый MCP сервер на FastMCP с инструментом поиска').includes('MCP_DEV'));
  assert.ok(advisor.analyzeTaskIntent('Сделай выгрузку отчета в Excel .xlsx с формулами').includes('DOC_EXPORT'));
  assert.ok(advisor.analyzeTaskIntent('Запиши демо видео работы интерфейса через Playwright').includes('UI_DEMO'));
  assert.ok(advisor.analyzeTaskIntent('Оптимизируй CRO и конверсию лид-формы').includes('MARKETING_GROWTH'));

  // Negative checks: normal dev words like "сайт", "лендинг", "форма" must NOT trigger MARKETING_GROWTH
  const devIntents1 = advisor.analyzeTaskIntent('Сделай адаптивную форму обратной связи на лендинге сайта');
  assert.ok(!devIntents1.includes('MARKETING_GROWTH'), `Unexpected MARKETING_GROWTH for dev UI prompt: ${devIntents1}`);
  const devIntents2 = advisor.analyzeTaskIntent('Почини баг верстки хедера на сайте vc.team-big.ru', 'seofactory');
  assert.ok(!devIntents2.includes('MARKETING_GROWTH'), `Unexpected MARKETING_GROWTH for seofactory bugfix: ${devIntents2}`);
});

// 3. Clarification / Audit / Continuation detection
check('detectUserIntent distinguishes vague, concrete, audit, and continuation prompts', () => {
  const vague = advisor.detectUserIntent('сделай оплату');
  assert.strictEqual(vague.isNewTask, true);
  assert.strictEqual(vague.isAuditOnly, false);
  assert.strictEqual(vague.needsClarification, true);

  const concrete = advisor.detectUserIntent('исправь 500 в app/main.py при upload zip');
  assert.strictEqual(concrete.isNewTask, true);
  assert.strictEqual(concrete.needsClarification, false);

  const audit = advisor.detectUserIntent('только аудит, код не пиши');
  assert.strictEqual(audit.isAuditOnly, true);
  assert.strictEqual(audit.needsClarification, false);

  const cont = advisor.detectUserIntent('давай по плану, делай');
  assert.strictEqual(cont.isContinuation, true);
  assert.strictEqual(cont.needsClarification, false);
});

// 4. Strict marketing isolation across 8 engineering prompts
check('Marketing skills never leak into engineering recommendations or pre-filtered summary', () => {
  const engineeringPrompts = [
    { prompt: 'Добавь миграцию PostgreSQL с RLS policy для tenant_id в таблице invoices', project: 'GETVOXLY' },
    { prompt: 'Почини бесконечный ререндер в React компоненте src/App.tsx из-за useEffect', project: 'GETVOXLY' },
    { prompt: 'Сделай JWT авторизацию и middleware валидации на Node.js Express', project: 'TEAM-BIG' },
    { prompt: 'Напиши E2E тест на Playwright для формы входа и проверь flaky ожидания', project: 'GETVOXLY' },
    { prompt: 'Устрани дублирование сделок при вебхуках из Telegram и MAX чата', project: 'GETVOXLY' },
    { prompt: 'Почини печатную форму счета на оплату А4 с ИНН и НДС', project: 'GETVOXLY' },
    { prompt: 'Задеплой сервис на прод, проверь systemctl и healthcheck', project: 'seofactory' },
    { prompt: 'Почисти мёртвый код и дубли хелперов в модуле авторизации', project: 'noovkus' },
  ];

  for (const tc of engineeringPrompts) {
    const rec = advisor.recommendSkills(tc);
    const recSlugs = new Set();
    for (const r of rec.recommendations) {
      for (const s of r.skillsList || []) recSlugs.add(s);
    }
    const filtered = advisor.getFilteredSkillsSummary({ rawPrompt: tc.prompt, project: tc.project, maxSkills: 30 });
    assert.strictEqual(filtered.marketingIncluded, false, `marketingIncluded should be false for: ${tc.prompt}`);

    for (const mSlug of advisor.MARKETING_ONLY_SLUGS) {
      assert.ok(!recSlugs.has(mSlug), `Marketing skill ${mSlug} leaked into recommendSkills for: ${tc.prompt}`);
      assert.ok(
        !filtered.text.includes(`"${mSlug}":`),
        `Marketing skill ${mSlug} leaked into getFilteredSkillsSummary for: ${tc.prompt}`
      );
    }
  }
});

// 5. Marketing activation on marketing prompts
check('Marketing prompts activate MARKETING_GROWTH and surface expected Tier 3 skills', () => {
  const marketingCases = [
    { prompt: 'Аудит CRO лендинга: почему не конвертит лид-форма и как поднять конверсию', expected: 'cro' },
    { prompt: 'Улучши онбординг и активацию новых пользователей в SaaS, сократи time-to-value', expected: 'onboarding' },
    { prompt: 'Спроектируй site-architecture, перелинковку и programmatic SEO страницы услуг', expected: 'site-architecture' },
    { prompt: 'Составь tracking plan в GA4 и PostHog с UTM для воронки регистрации', expected: 'analytics' },
    { prompt: 'Сделай аудит SEO и AI visibility для ChatGPT поиска и проверь llms.txt', expected: 'seo-ai-visibility' },
  ];

  for (const tc of marketingCases) {
    const intents = advisor.analyzeTaskIntent(tc.prompt);
    assert.ok(intents.includes('MARKETING_GROWTH'), `Expected MARKETING_GROWTH for: ${tc.prompt}`);

    const rec = advisor.recommendSkills({ prompt: tc.prompt });
    const recSlugs = new Set();
    for (const r of rec.recommendations) {
      for (const s of r.skillsList || []) recSlugs.add(s);
    }
    assert.ok(
      recSlugs.has(tc.expected),
      `Expected ${tc.expected} in recommendations for "${tc.prompt}", got [${[...recSlugs].join(', ')}]`
    );

    const filtered = advisor.getFilteredSkillsSummary({ rawPrompt: tc.prompt, intents, maxSkills: 30 });
    assert.strictEqual(filtered.marketingIncluded, true);
    assert.ok(
      filtered.text.includes(`"${tc.expected}":`),
      `Expected "${tc.expected}": in filtered summary for "${tc.prompt}"`
    );
  }
});

// 6. 2-Stage Pre-Filter cap & totalCount
check('getFilteredSkillsSummary caps output at <= 30 while totalCount >= 120', () => {
  const res = advisor.getFilteredSkillsSummary({
    rawPrompt: 'Почини ошибку 500 traceback в Node.js Express при обработке вебхука и проверь регрессии',
    project: 'GETVOXLY',
    maxSkills: 30,
  });
  assert.ok(res.count <= 30 && res.count >= 20, `Unexpected filtered count: ${res.count}`);
  assert.ok(res.totalCount >= 120, `Expected totalCount >= 120, got ${res.totalCount}`);
  assert.ok(res.text.includes('"systematic-debugging":'), 'Expected systematic-debugging anchor in BUG_FIX pre-filter');
  assert.ok(res.text.includes('"verification-before-completion":'), 'Expected verification-before-completion anchor');
  assert.ok(res.text.includes('"module-regression":'), 'Expected module-regression anchor');
});

// 7. Tier 2 skill discovery across representative prompts
check('Every Tier 2 skill surfaces on its representative engineering prompt', () => {
  const cases = [
    ['Почини ошибку 500 и разбери traceback в контроллере', 'systematic-debugging'],
    ['Перед мерджем проверь все тесты и верифицируй готовность задачи', 'verification-before-completion'],
    ['Напиши пошаговый план реализации и спецификацию модуля оплаты', 'writing-plans'],
    ['Запусти разработку волнами сабагентов в swarm с ревью каждого шага', 'subagent-driven-development'],
    ['Зафиксируй инварианты и контракт фичи по PRD до начала кода', 'product-capability'],
    ['Проверь регрессии downstream модулей и обнови REGRESSION.md', 'module-regression'],
    ['Агент зациклился на повторных ретраях, нужна интроспекция сбоя', 'agent-introspection-debugging'],
    ['Проведи security аудит авторизации, защиты от SQLi и утечек секретов', 'security-review'],
    ['Оптимизируй ререндеры и хуки состояния в React Next.js компоненте', 'frontend-patterns'],
    ['Вынеси бизнес-логику Node.js Express API route в сервисный слой и репозиторий', 'backend-patterns'],
    ['Напиши стабильный E2E автотест Playwright через Page Object для формы входа', 'e2e-testing'],
    ['Посмотри через Context7 актуальную документацию новой версии библиотеки', 'documentation-lookup'],
    ['Создай новый MCP сервер на FastMCP с инструментами работы с БД', 'mcp-builder'],
    ['Сделай парсинг таблиц из PDF файла и слей два PDF в один', 'pdf'],
    ['Собери выгрузку финансового отчета в Excel .xlsx с формулами', 'xlsx'],
    ['Сгенерируй договор в Word .docx по шаблону с таблицами', 'docx'],
    ['Запиши демо видео работы виджета в WebM через Playwright', 'ui-demo'],
  ];

  for (const [prompt, expected] of cases) {
    const rec = advisor.recommendSkills({ prompt });
    const recSlugs = new Set();
    for (const r of rec.recommendations) {
      for (const s of r.skillsList || []) recSlugs.add(s);
    }
    assert.ok(
      recSlugs.has(expected),
      `Expected Tier 2 skill "${expected}" for prompt "${prompt}", got [${[...recSlugs].join(', ')}]`
    );
  }
});

// 8. Tier 1 prompt mechanics in buildSeniorPrompt
check('buildSeniorPrompt embeds systematic-debugging and verification-before-completion gates', () => {
  const promptText = advisor.buildSeniorPrompt(
    'Почини 500 при сохранении заказа',
    [advisor.SKILLS_ONTOLOGY['systematic-debugging'], advisor.SKILLS_ONTOLOGY['verification-before-completion']],
    ['BUG_FIX'],
    'GETVOXLY'
  );
  assert.ok(promptText.includes('Systematic Debugging'), 'Missing Systematic Debugging Phase 1 step');
  assert.ok(promptText.includes('verification-before-completion'), 'Missing verification-before-completion gate');
  assert.ok(promptText.includes('повторного прогона исходного симптома'), 'Missing bug reproduction proof rule');
});

// 9. Google Design Stack + chrome-devtools MCP + Nano Banana surfacing
check('Google Design Stack skills and chrome-devtools MCP match on UI/a11y/visual prompts', () => {
  const designCases = [
    ['Сделай стильный лендинг без слопа с четким hero и типографикой', 'gemini-frontend-design'],
    ['Извлеки дизайн-систему в DESIGN.md из этого сайта и проверь токены', 'extract-design-md'],
    ['Переделай верстку на современный CSS с @container, clamp и :has без legacy-костылей', 'modern-web-guidance'],
    ['Проверь мобильный a11y в Lighthouse, accessibility tree и tap targets', 'a11y-debugging'],
    ['Сгенерируй hero картинку через Nano Banana для лендинга', 'gemini-api-cli'],
  ];

  for (const [prompt, expected] of designCases) {
    const rec = advisor.recommendSkills({ prompt });
    const recSlugs = new Set();
    for (const r of rec.recommendations) {
      for (const s of r.skillsList || []) recSlugs.add(s);
    }
    assert.ok(
      recSlugs.has(expected),
      `Expected Google Design skill "${expected}" for prompt "${prompt}", got [${[...recSlugs].join(', ')}]`
    );
  }

  assert.ok(advisor.MCP_CATALOG['chrome-devtools'], 'chrome-devtools must exist in MCP_CATALOG');
  const uiFiltered = advisor.getFilteredSkillsSummary({
    rawPrompt: 'Сделай стильный сайт с современной адаптивной версткой и проверь a11y в lighthouse на 390x844',
    maxSkills: 30,
  });
  assert.ok(uiFiltered.count <= 30, `Expected <=30 filtered skills, got ${uiFiltered.count}`);
  assert.strictEqual(uiFiltered.marketingIncluded, false, 'UI dev prompt must not include marketing skills');
  assert.ok(uiFiltered.text.includes('"gemini-frontend-design":'), 'Missing gemini-frontend-design anchor in UI pre-filter');
  assert.ok(uiFiltered.text.includes('"modern-web-guidance":'), 'Missing modern-web-guidance anchor in UI pre-filter');
  assert.ok(uiFiltered.text.includes('"a11y-debugging":'), 'Missing a11y-debugging anchor in UI pre-filter');
});

console.log(`ALL EVAL CHECKS PASSED (${passed}/${passed} groups, 25+5 skills + Google Design Stack + marketing gate + Tier 1 mechanics verified)`);
