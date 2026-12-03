---
name: vtm-agent-toolkit
description: >-
  Встроенный набор CLI-утилит VibeCodeTM на сервере vc.team-big.ru:
  gitleaks (поиск секретов), markitdown (конвертация docx/xlsx/pptx/pdf/html в Markdown без токенов)
  и crwl / crawl4ai (парсинг JS/SPA-сайтов в чистый Markdown/JSON).
  Triggers: markitdown, docx, xlsx, pptx, crawl4ai, crwl, спарси сайт, прочитай ворд, прочитай эксель, gitleaks, проверка секретов.
---

# Agent Toolkit в VibeCodeTM (`vc.team-big.ru`)

Все три утилиты предустановлены в `/opt/vibecodetm-engines/bin` и доступны в `PATH` (в простое потребляют 0 МБ RAM).

## 1. `markitdown` — чтение офисных документов и PDF (0 токенов)

Используй для быстрого извлечения текста и таблиц из `.docx`, `.xlsx`, `.pptx`, текстовых `.pdf`, `.html`, `.zip`:

```sh
mkdir -p ./.scratch
markitdown brief.docx > ./.scratch/brief.md
markitdown pricing.xlsx > ./.scratch/pricing.md
```

- Для отсканированных PDF (где текст — изображение), фото, аудио и видео используй `gemini-api analyze` / `gemini-api transcribe` (скилл `gemini-api-cli`).

## 2. `crwl` (`crawl4ai`) — парсинг JS/SPA-сайтов и документации

Используй вместо `fetch`, когда сайт рендерится через React/Next/Vue или нужно вычистить меню/рекламу в чистый Markdown:

```sh
mkdir -p ./.scratch
crwl https://example.com -o markdown-fit > ./.scratch/page.md
```

- Не запускай больше 2 экземпляров `crwl` одновременно (каждый поднимает headless Chromium ~300–500 МБ RAM на время запроса).
- Сохраняй промежуточные файлы строго в `./.scratch/` внутри папки текущего проекта.

## 3. `gitleaks` — сканер секретов

- Встроен в `vtm-verify` / `verify_changes` и срабатывает автоматически при проверке изменений.
- Для ручного скана папки или репо:
  ```sh
  gitleaks dir . --no-banner --redact=80
  ```
- Если сработал на заведомо фиктивном тестовом токене в коде/тестах, можно пометить строку комментарием `# gitleaks:allow` или `// gitleaks:allow`.
