---
name: vtm-verify-graph
description: >-
  Граф знаний проекта (memory_graph_query / memory_graph_record) и двухэтапный
  автономный верификатор (verify_changes / vtm-verify). Используй перед правкой
  файлов (blast radius и прошлые баги), после сложных фиксов и перед сдачей задачи.
  Triggers: verify_changes, vtm-verify, memory_graph_query, memory_graph_record, проверь изменения, граф знаний.
---

# Knowledge Graph и Verifier в VibeCodeTM

Этот скилл соединяет два механизма из `vibecodetm-memory` MCP (v1.1.0) и CLI `vtm-verify`:

## 1. Перед правкой нетривиальных узлов — смотри граф

Вызови `memory_graph_query` по имени файла, модуля или ошибки:
- Покажет **blast radius**: какие файлы импортируют целевой модуль (`imports`).
- Покажет **прошлые ошибки и фиксы** по этому файлу (`failed_with`, `affects_file`, `fixed_by`, `caused_by`).
- Покажет **контракты и историю верификаций** (`defines_contract`, `verified_by`).

Пример:
```text
memory_graph_query(query="companion.js", depth=2)
```

## 2. После починки неочевидного бага — фиксируй причину и решение

Когда нашёл неочевидную причину или важное архитектурное правило — свяжи сущности в графе через `memory_graph_record`:
```text
memory_graph_record(
  src_type="error",
  src_label="Deadlock on sys.stdin.buffer.read without --stdin",
  relation="fixed_by",
  dst_type="fix",
  dst_label="Read stdin only when --stdin or @- is passed",
  evidence="scripts/gemini-api-wrapper.py"
)
```
Записи с `origin=manual` и `origin=verifier` сохраняются при всех последующих пересборках графа.

## 3. Перед сдачей задачи — прогоняй `verify_changes` / `vtm-verify`

Перед тем как сказать пользователю «готово», запусти:
- Либо MCP-инструмент `verify_changes(cwd=...)`
- Либо в терминале `vtm-verify --cwd .` (флаг `--no-llm` — только быстрые детерминированные чеки без вызова `gemini-api`)

Что проверяет `vtm-verify`:
1. **Слой 1 (0 токенов, всегда):**
   - Синтаксис изменённых файлов (`.js`/`.mjs`/`.cjs`, `.py`, `.sh`, `.json`).
   - Утечки секретов (`AIzaSy...`, `AQ.Ab8...`, `sk-...`, `ghp_...`, `PRIVATE KEY`) в добавленных строках.
   - Маркеры конфликтов Git (`<<<<<<<`, `>>>>>>>`).
   - Предупреждение об ослаблении тестов (если в тестах удалено `assert`/`expect` больше, чем добавлено).
   - Blast radius и прошлые баги по изменённым файлам из `memory.db`.
2. **Слой 2 (Agentic Eval через `gemini-api` на `gemini-3.5-flash-lite`):**
   - Независимое ревью `git diff` с учётом blast radius и прошлых ошибок графа.
   - Возвращает `pass | warn | fail` и записывает узел `verify:<ts>` в Knowledge Graph проекта.
