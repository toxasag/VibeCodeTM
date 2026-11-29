<p align="center">
  <img src="docs/images/vibecode-white.svg" alt="VibeCode Logo" width="140" height="140" />
</p>

<h1 align="center">VibeCode Studio</h1>

<p align="center">
  <b>Автономная Server-Native студия ИИ-разработки полного цикла на вашем VPS</b><br>
  Не плагин для редактора и не веб-чат. 24/7 оркестрация агентов, ротация пула квот, изолированные Git Worktrees и мультимодальный AI-эдвайзер.
</p>

<p align="center">
  <a href="README.md"><b>🇷🇺 Русский</b></a> •
  <a href="README.en.md"><b>🇬🇧 English</b></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Python-3.11+-3776AB?style=flat&logo=python&logoColor=white" alt="Python 3.11+" />
  <img src="https://img.shields.io/badge/Node.js-20+-339933?style=flat&logo=nodedotjs&logoColor=white" alt="Node.js 20+" />
  <img src="https://img.shields.io/badge/FastAPI-Production-009688?style=flat&logo=fastapi&logoColor=white" alt="FastAPI" />
  <img src="https://img.shields.io/badge/Nginx-Reverse%20Proxy-009639?style=flat&logo=nginx&logoColor=white" alt="Nginx" />
  <img src="https://img.shields.io/badge/Git-Worktrees%20Isolation-F05032?style=flat&logo=git&logoColor=white" alt="Git Worktrees" />
  <img src="https://img.shields.io/badge/Status-Production%20Active-brightgreen?style=flat" alt="Production" />
</p>

---

## 📸 Интерфейс студии

[![VibeCode Studio UI](docs/images/vibecode-main-ui.png)](docs/images/vibecode-main-ui.png)

---

## ⚡ В чём проблема типовых ИИ-инструментов?

| Типовой инструмент | Как работает в реальности | С чем сталкивается инженер |
|---|---|---|
| **Cursor / Copilot** | Локальный плагин в открытом окне VS Code на ноутбуке | Закрыл крышку ноутбука — задача оборвалась. Лимиты одного личного ключа сгорают за пару часов. Правки пишутся прямо в рабочую копию, ломая текущие изменения. |
| **Claude Code / OpenCode CLI** | Одиночная утилита в терминале | Нет наглядного UI для сравнения версий, нет параллельного управления несколькими проектами, сложная интеграция с сервером и веб-предпросмотром. |
| **ChatGPT / Claude Web** | Текстовый диалог в браузере | ИИ не имеет доступа к окружению, не может сам запустить тесты, не видит реальные порты и требует бесконечного ручного копирования кода. |

**VibeCode решает это фундаментально:** это выделенный серверный сервис на вашем личном VPS, который держит сессии круглосуточно, параллелит агентов в изолированных деревьях Git и сам верифицирует результат живыми прогонами.

---

## 🥊 Сравнение: VibeCode vs Популярные решения

| Возможность / Критерий | VibeCode Studio | Cursor IDE | GitHub Copilot | Claude Code CLI |
|---|:---:|:---:|:---:|:---:|
| **24/7 Автономность на VPS** | ✅ **Да** (фоновый процесс) | ❌ Нет (только локально) | ❌ Нет (только локально) | ❌ Нет (падает при закрытии SSH) |
| **Пул квот без Rate Limit (429)** | ✅ **Да** (ротатор 5 аккаунтов) | ❌ Нет (лимит $20/мес) | ❌ Нет (жесткие квоты) | ❌ Нет (один API токен) |
| **Изоляция веток (Git Worktrees)** | ✅ **Да** (zero collision) | ❌ Нет (правит текущий git) | ❌ Нет (только автодополнение) | ⚠️ Частично |
| **Мультимодальный AI Advisor** | ✅ **Да** (скриншот → ТЗ) | ❌ Нет | ❌ Нет | ❌ Нет |
| **Встроенный Live Preview Proxy** | ✅ **Да** (с WebSocket sub_filter) | ⚠️ Нужен порт-форвардинг | ❌ Нет | ❌ Нет |
| **Импорт/Экспорт проектов в .zip** | ✅ **Да** (в 1 клик в UI) | ❌ Нет | ❌ Нет | ❌ Нет |
| **Автономное тестирование & Live Proof**| ✅ **Да** (curl, pytest, systemd) | ⚠️ Ручной запуск | ❌ Нет | ⚠️ Ручной вызов |
| **Полный контроль над кодом & Данными**| ✅ **Да** (собственный сервер) | ❌ Облачные телеметрии | ❌ Облако Microsoft | ⚠️ Зависит от API |

---

## 🏗️ Архитектура системы

```mermaid
flowchart TD
    Client["🌐 Браузер пользователя (Desktop / Mobile)"] -->|HTTPS / WSS / Basic Auth| Nginx["🛡️ Nginx Web Server (150.241.98.133)"]
    
    subgraph Frontend["🖥️ VibeCode Frontend SPA"]
        SPA["Vite + React SPA Engine"]
        Advisor["✨ AI Skills Advisor (Twenty CRM UI)"]
        PreviewIframe["🖥️ Live Preview Iframe Container"]
    end
    
    subgraph Backend["⚙️ VPS Server Runtime"]
        CoreAPI["🚀 VibeCodeTM Core (Python/FastAPI :4820)"]
        CompanionAPI["🤝 Extended Companion (Node.js :4825)"]
        Rotator["🔄 Antigravity Account Pool (5 Profiles)"]
    end
    
    subgraph Storage["💾 Хранилище и Изоляция"]
        GitTrees["🌿 Изолированные Git Worktrees (/data/worktrees)"]
        SkillsDB["🧠 База инженерных скиллов & MCP"]
        StaticRoot["📦 Версионированная статика (/static)"]
    end

    Nginx --> SPA
    SPA --> CoreAPI
    SPA --> CompanionAPI
    CompanionAPI --> Rotator
    CompanionAPI --> GitTrees
    CompanionAPI --> SkillsDB
    CoreAPI --> GitTrees
    Nginx -->|/preview/:port/ proxy| PreviewIframe
```

---

## 🌟 Ключевые возможности

### 1. 🔄 Ротатор квот и аккаунтов (Zero-Downtime Rate Limits)
Забудьте об ошибке `429 Too Many Requests`. Оркестратор VibeCode управляет пулом независимых Google / Antigravity профилей:
- При исчерпании лимитов одной учетной записи задача автоматически перехватывается следующим свободным профилем.
- Контекст выполнения, история диалога и состояние сессии сохраняются без прерывания генерации.

### 2. 🌿 Изоляция задач через Git Worktrees
Каждая сессия и каждый воркер получают персональное изолированное дерево рабочей директории (`git worktree add data/worktrees/<task-id>`):
- Никаких конфликтов между параллельными задачами.
- Основная ветка `main` защищена от незавершенных или сломанных правок.
- Слияние происходит только после успешной проверки работоспособности.

### 3. ✨ Мультимодальный AI Advisor (Twenty CRM Style)
Прямо над полем ввода задач встроен интеллектуальный ассистент формирования инженерных требований:

[![AI Advisor Widget](docs/images/ai-advisor-widget.png)](docs/images/ai-advisor-widget.png)

- **Drag-and-drop скриншотов:** перетащите картинку макета или скриншот бага прямо в поле ввода.
- **GAP-анализ стека:** модуль автоматически определяет, каких инструментов или MCP-серверов не хватает для решения задачи.
- **Meta-Prompt синтез:** превращает сырой черновик в структурированное 7-блочное ТЗ по стандарту *Result-First*.

### 4. 🌐 Живой предпросмотр веб-приложений (Live Preview Proxy)
Встроенный reverse proxy в Nginx транслирует локальные порты воркеров в защищенный URL:
```
https://vibecode.team-big.ru/preview/<port>/
```
- Автоматическая подмена ссылок на статику и маршруты.
- Бесшовная поддержка WebSockets (HMR в Vite/Next.js/React работает без разрывов).

### 5. 📦 Загрузка и выгрузка проектов в 1 клик
- В сайдбаре расположена кнопка **«Загрузить .zip»** — распакует проект в новую ветку на сервере без необходимости открывать терминал.
- Экспорт готового результата обратно в чистый zip-архив одной кнопкой.

---

## 🚀 Быстрый старт на собственном VPS

### Требования
- Ubuntu 22.04 LTS / Debian 12
- Python 3.10+ и Node.js 18+
- Nginx с установленным SSL-сертификатом
- Git

### 1. Клонирование и установка на VPS (в 1 шаг)
```bash
git clone https://github.com/toxasag/VibeCodeTM.git /opt/vibecodetm-server
cd /opt/vibecodetm-server
sudo bash install.sh
```

Скрипт `install.sh` автоматически:
- установит Node.js зависимости (`npm ci --omit=dev`) и поднимет сервисы `vibecodetm-server`, `vibecodetm-companion`;
- сгенерирует уникальный токен доступа в `/etc/vibecodetm-server.env`;
- подключит изолированную автопамять и 3-шаговый MCP `vibecodetm-memory` для агентов;
- активирует безопасный сервис автообновлений `vibecodetm-updater.path`.

### 2. Безопасное автообновление на VPS клиентов
Обновлять сервер можно прямо из веб-интерфейса (**Настройки → О программе → Проверить / Обновить сейчас** или переключатель **Обновлять автоматически**) либо вручную командой:
```bash
sudo bash /opt/vibecodetm-server/scripts/vtm-update.sh --check
sudo bash /opt/vibecodetm-server/scripts/vtm-update.sh
```
Апдейтер перед обновлением проверяет, нет ли активных сессий, делает горячий бэкап SQLite (`vibecodetm.db`, `memory.db`) и кода, сохраняет ваши токены и пароли, перезапускает сервисы и проверяет healthcheck — при любом сбое выполняется автоматический откат на предыдущую версию.

Если репозиторий закрыт (приватный), вставьте read-only **GitHub Token (PAT)** в **Настройки → О программе → Доступ к приватному репо** (либо добавьте SSH Deploy Key на сервер в `~/.ssh/` для `root`).

### 3. Конфигурация Nginx и пароль входа (Basic Auth)
Скопируйте шаблон из `configs/vibecode.team-big.ru.conf` в `/etc/nginx/sites-available/`, подставьте свой домен и SSL-сертификат. Сменить логин и пароль администратора можно в UI: **Настройки → Доступ и пароль**.

Проверьте статус служб:
```bash
systemctl is-active vibecodetm-server vibecodetm-companion vibecodetm-updater.path
# Должно вернуть: active / active / active
```

---

## 🔒 Безопасность и надежность

- **Никаких открытых API-ключей на клиенте:** все обращения к LLM и внешним сервисам происходят исключительно на стороне бэкенда.
- **Изоляция прав:** демоны запускаются от выделенного пользователя `vibecodetm` с ограниченным доступом к системным директориям.
- **Result-First верификация:** код не считается готовым, пока сервис автоматически не выполнит проверку (`curl`, тесты эндпоинтов, `systemctl status`).

---

## 📄 Лицензия

Проект распространяется под лицензией MIT. Подробности в файле [LICENSE](LICENSE).

<p align="center">
  <b>Сделано для автономной, быстрой и надежной разработки софта нового поколения.</b>
</p>
