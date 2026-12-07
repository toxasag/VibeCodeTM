---
name: gemini-api-cli
description: >-
  Вызов Gemini API из shell через предустановленный CLI gemini-api (v0.5.1).
  Используй для генерации и правки изображений, озвучки (TTS), музыки, видео,
  анализа PDF/скриншотов/YouTube, транскрибации аудио/видео и фонового Deep Research.
  Triggers: gemini-api, generate image, tts, transcribe, deep research, video generation, analyze pdf.
---

# `gemini-api` CLI в среде VibeCodeTM (`vc.team-big.ru`)

Бинарник `gemini-api` (зафиксирован на `v0.5.1`) уже установлен в `/opt/vibecodetm-engines/bin/gemini-api` (и `/usr/local/bin/gemini-api`) и доступен в `PATH`. Не пытайся устанавливать его заново и не используй его вместо основного кодинг-агента для правки кода — используй его как инструмент для медиа, мультимодального анализа, транскрибации и Deep Research.

## 1. Аутентификация и пул ключей на headless VPS

На сервере нет GUI-keychain, поэтому используется **пул ключей** или переменная окружения:

1. На `vc.team-big.ru` пул ключей настраивается в веб-интерфейсе: **Настройки → Подключение → Gemini API** (хранится в `/home/vibecodetm/.config/gemini-api/keys_pool.json`). Обёртка `/opt/vibecodetm-engines/bin/gemini-api` сама подставляет ключ из пула и автоматически переключается на следующий при `429` / исчерпании квоты / невалидном ключе.
2. Перед вызовом можно проверить активный источник без вывода секрета:
   ```sh
   gemini-api whoami --no-interactive
   ```
3. Если ключ задан напрямую через `GEMINI_API_KEY` (в `/etc/vibecodetm-server.env` или окружении проекта) — он перекрывает пул.
4. **Если ключи отсутствуют:** не ретрай в цикле. Проверь валидность флагов и запроса через `--dry-run` и прямо сообщи пользователю, что нужно добавить хотя бы один `GEMINI_API_KEY` в **Настройки → Подключение → Gemini API**.
5. Никогда не логируй, не печатай и не коммить `GEMINI_API_KEY`.

> Помни: экспортированный `GEMINI_API_KEY` в окружении всегда перекрывает пул и `config.yaml`. Проверяй источник через `gemini-api whoami`.
> Если в пуле загружены Free Tier ключи (где на `gemini-4-neon` стоит лимит `0`), для `generate` и `analyze` явно передавай `-m gemini-3-flash-preview` или `-m gemini-3.5-flash-lite`.

## 2. Изоляция файлов (правила VibeCodeTM)

- Все сгенерированные медиафайлы и транскрипты (`--out`) сохраняй **строго внутри рабочей директории текущего проекта** (например `./assets/`, `./public/images/`, `./.scratch/`), а не в `/home/vibecodetm`, `/tmp` (если это финальный ассет) или директории других проектов.
- Перед сохранением убедись, что целевая папка существует или передай путь вроде `--out ./assets/hero.jpg`. Учти, что `--out` корректирует расширение под реальный MIME-тип ответа (по умолчанию `image` возвращает `.png`, для JPEG передай `--body '{"response_format": {"mime_type": "image/jpeg"}}'`).

## 3. Быстрый справочник команд (v0.5.1)

| Команда | Основные флаги | Дефолтная модель и поведение |
|---|---|---|
| `image [prompt]` | `-m`, `-i`, `--aspect-ratio`, `--image-size` (`512`..`4K`), `--out`, `--body` | `gemini-nano-banana-2.1`; пишет файл на диск, в `stdout` печатает путь |
| `tts [text]` | `-m`, `-f`, `--stdin`, `-v`/`--voice` (`Kore`), `--multi-speaker`, `--language`, `--out` | `gemini-3.8-flash-tts`; пишет WAV 24 kHz, печатает путь |
| `music [prompt]` | `-m`, `-f`, `--stdin`, `--out`, `--body` | `lyria-3.5`; пишет аудиотрек, печатает путь |
| `video [prompt]` | `-m gemini-omni-1.2-flash`, `-i`, `--aspect-ratio`, `--resolution` (`360p`..`4k`), `--async`, `--resume`, `--out` | Обязательно указывай `-m gemini-omni-1.2-flash`; при `--async` отдаёт ID для `--resume` |
| `analyze [question]` | `-i` (обязательный, повторяемый), `--stdin`, `--system`, `-m` | `gemini-4-neon`; отвечает по PDF, картинкам, аудио, видео и YouTube URL |
| `transcribe` | `-m`, `-i` (обязательный, повторяемый), `--format` (`md`, `text`, `json`, `srt`), `--out` | `gemini-3.5-transcribe` (аудио) / `gemini-4-neon` (видео); пишет транскрипт, печатает путь |
| `generate [prompt]` | `-m`, `-i`, `--stdin`, `--system`, `--previous-interaction-id`, `--stream=false`, `--body` | `gemini-4-neon`; стримит текст в `stdout` |
| `agent` | `run --background`, `status`, `cancel`, `delete-interaction`, `create`, `list`, `get`, `delete` | Запуск и опрос управляемых агентов (в т.ч. `deep-research-preview-04-2026`) |
| `files` | `upload <path> --wait`, `list`, `get`, `delete` | Загрузка файлов >14 МБ (лимит 2 ГБ / PDF до 50 МБ, TTL 48 ч) → `files/<id>` |
| `models` | *(без подкоманд)*, `list [--all]`, `get <id>` | Офлайн-каталог и список доступных моделей для текущего ключа |

## 4. Флаги для автоматизации и агентов

- `--no-interactive` — отключает любые TUI/интерактивные запросы (всегда безопасно добавлять в скриптах).
- `--dry-run` — валидирует аргументы и печатает HTTP-запрос с замаскированным ключом **без сети и без keychain**. Для машиночитаемого JSON: `--dry-run -o json`.
- `-o json` / `--output-format json` + `-q` / `--jq '<expr>'` — встроенный парсинг JSON без системного `jq` (raw-строки по умолчанию).
- `--agent-mode` — компактный формат TOON на `stdout` и структурированные JSON-ошибки на `stderr`.
- Для полных нестриминговых ответов `generate` и `agent run` передавай `--stream=false -o json` (иначе придут NDJSON SSE-события).
- При передаче текста через pipe в `generate`, `image`, `music`, `video`, `analyze`, `tts` обязательно добавляй `--stdin` (иначе stdin в `generate`/`image`/`music`/`video` читается как JSON `--body`).
- **Экономь контекст:** не выводи сырой `--schema` (~92 КБ) и `--usage` (~45 КБ) в `stdout` целиком — используй `<subcommand> --help` или фильтруй схему через `jq`:
  ```sh
  gemini-api generate --schema | jq '."$defs".ModelInteraction.properties | keys'
  ```

## 5. Генерация визуала для сайтов (Nano Banana Prompting)

Для кастомных hero-баннеров, продуктовых мокапов и иллюстраций на сайты **всегда** читай выжимку правил из `references/nano-banana-prompting.md` перед вызовом `gemini-api image`:
- **Только позитивные формулировки:** описывай то, что должно быть в кадре (`"empty sunlit street"`), а не запреты (`"no cars"`).
- **Формула генерации:** `[Subject] + [Action] + [Location/context] + [Composition/Camera] + [Lighting & Materiality & Style]`.
- **Референсы и итерации:** передавай до 14 референсных картинок через `-i` (`[References] + [Relationship] + [New scenario]`); при правке явно фиксируй, что должно остаться неизменным.
- **Текст на изображении:** точные слова бери в кавычки (`"..."`), задавай шрифт/вес, а сам текст формулируй до генерации.
- **Для UI/лендингов:** задавай формат (`--aspect-ratio 16:9` / `21:9` / `4:3`), `--image-size 2K` и проси спокойное негативное пространство под заголовок в тон `DESIGN.md` проекта.

## 6. Рабочие рецепты

### Генерация и правка ассета для веб-проекта
```sh
mkdir -p ./assets
HERO=$(gemini-api image "Minimalist isometric SaaS dashboard illustration, clean lighting" \
  --aspect-ratio 16:9 --image-size 2K \
  --body '{"response_format": {"mime_type": "image/jpeg"}}' \
  --no-interactive --out ./assets/hero.jpg)

# Точечная правка существующей картинки
gemini-api image "Make background slightly warmer and add subtle rim light" \
  -i "$HERO" --body '{"response_format": {"mime_type": "image/jpeg"}}' \
  --no-interactive --out ./assets/hero-v2.jpg
```

### Анализ PDF / скриншотов / записи экрана с багом
```sh
gemini-api analyze -i ./screenshot-before.png -i ./screenshot-after.png \
  "Compare layout differences, alignment issues, and contrast regressions." --no-interactive

# Для файлов больше ~14 МБ сначала загрузи в Files API
FILE_URI=$(gemini-api files upload ./bug-screencast.mp4 --wait --no-interactive)
gemini-api analyze -i "$FILE_URI" "Describe the exact steps that trigger the UI bug with timestamps."
gemini-api transcribe -i "$FILE_URI" --format srt --out ./.scratch/bug-call.srt
```

### Фоновый Deep Research (без блокировки контекста)
```sh
RUN_ID=$(gemini-api agent run "Research WebRTC TURN scaling options with pricing and limits" \
  --agent deep-research-preview-04-2026 --background --no-interactive --jq '.id')

gemini-api agent status "$RUN_ID" --no-interactive --jq '.status'
gemini-api agent status "$RUN_ID" --no-interactive \
  --jq '[.steps[]? | select(.type=="model_output") | .content[]? | select(.type=="text") | .text] | join("")'
```

### Структурированный JSON-вывод без сохранения истории на сервере
```sh
cat build.log | gemini-api generate "Extract unique compiler errors." --stdin --no-interactive --body '{
  "response_format": {
    "type": "text",
    "mime_type": "application/json",
    "schema": {
      "type": "object",
      "properties": {"errors": {"type": "array", "items": {"type": "string"}}},
      "required": ["errors"]
    }
  },
  "store": false
}'
```

Коды возврата: `0` успех, `1` ошибка API/рантайма, `2` неверные флаги/валидация, `3` ошибка авторизации.
