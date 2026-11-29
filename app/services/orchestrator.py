import re
from pathlib import Path
from typing import Tuple

AGENTS_DIR = Path(__file__).resolve().parent.parent / "agents"

class Orchestrator:
    def __init__(self):
        self.profiles = {
            "AGENTS-FRONTEND": AGENTS_DIR / "AGENTS-FRONTEND.md",
            "AGENTS-BACKEND": AGENTS_DIR / "AGENTS-BACKEND.md",
            "AGENTS-BUGFIX": AGENTS_DIR / "AGENTS-BUGFIX.md",
            "AGENTS-REFACTOR": AGENTS_DIR / "AGENTS-BUGFIX.md"
        }

    def analyze_and_route(self, prompt: str) -> Tuple[str, str, str, str, str]:
        """
        Анализирует промпт задачи, выбирает специализированный профиль,
        проводит Grill-me опрос/анализ и генерирует SPEC.md + план.
        Возвращает (profile_name, reason, plan_summary, test_command, spec_content).
        """
        p_lower = prompt.lower()

        # Эвристика и правила маршрутизации
        if any(w in p_lower for w in ["баг", "bug", "ошибк", "упал", "почини", "fix", "failed", "crash"]):
            profile = "AGENTS-BUGFIX"
            reason = "Задача содержит явные признаки исправления бага, сбоя или падающего теста."
            test_cmd = "python3 -m unittest discover tests"
            plan = (
                "1. [Input]: Анализ логов ошибки и воспроизведение проблемы в scratch-тесте.\n"
                "2. [Transform]: Точечное исправление бага без раздувания кодовой базы.\n"
                "3. [Verification]: Живой прогон проверочных тестов для закрытия регрессии."
            )
            grill_me = (
                "- Вопрос 1: В каком сценарии падает ошибка (граничные данные/таймауты)? -> Локализуем стек вызовов.\n"
                "- Вопрос 2: Требуется ли миграция данных или обратная совместимость? -> Нет, только багфикс логики.\n"
                "- Риск: Не сломать соседние модули при правке -> Изолированный прогон regression tests."
            )
        elif any(w in p_lower for w in ["ui", "кнопк", "стил", "верстк", "страниц", "экра", "css", "tailwind", "react", "html", "фронт", "компонент", "анимаци", "дизайн"]):
            profile = "AGENTS-FRONTEND"
            reason = "Задача сфокусирована на пользовательском интерфейсе, компонентах, верстке и стилях."
            test_cmd = "python3 -m unittest discover tests"
            plan = (
                "1. [Design]: Определение UI-компонентов, контрастности и состояний (hover, empty, loading).\n"
                "2. [Code]: Верстка компонентов с соблюдением дизайн-системы без нейрослопа.\n"
                "3. [Verification]: Проверка синтаксиса шаблонов и корректности рендеринга."
            )
            grill_me = (
                "- Вопрос 1: Какова сетка и адаптивность (Mobile/Tablet/Desktop)? -> Tailwind mobile-first.\n"
                "- Вопрос 2: Как обрабатываются пустые состояния? -> Skeleton/Placeholder без залипания.\n"
                "- Риск: AI-слоп и размытые стили -> Чистый высококонтрастный темный интерфейс."
            )
        elif any(w in p_lower for w in ["рефактор", "оптимиз", "очист", "удали лишн", "упрост"]):
            profile = "AGENTS-REFACTOR"
            reason = "Задача направлена на очистку мертвого кода, реструктуризацию или повышение читаемости."
            test_cmd = "python3 -m unittest discover tests"
            plan = (
                "1. [Audit]: Анализ дерева вызовов и выявление мертвого/дублирующегося кода.\n"
                "2. [Transform]: Упрощение логики и безопасное удаление неиспользуемых элементов.\n"
                "3. [Verification]: Прогон тестов для подтверждения обратной совместимости."
            )
            grill_me = (
                "- Вопрос 1: Есть ли внешние потребители удаляемых функций? -> Проверка grep по проекту.\n"
                "- Вопрос 2: Изменяется ли публичный API? -> Нет, интерфейс сохраняется 1 в 1."
            )
        else:
            profile = "AGENTS-BACKEND"
            reason = "Задача касается серверной логики, ротатора квот, воркдерева или REST API."
            test_cmd = "python3 -m unittest discover tests"
            plan = (
                "1. [Schema]: Определение контрактов данных и валидация входов.\n"
                "2. [Logic]: Реализация изолированной бизнес-логики и ротатора.\n"
                "3. [Verification]: Запуск проверочных тестов для подтверждения работоспособности."
            )
            grill_me = (
                "- Вопрос 1: Как обрабатывать 429 Rate Limit? -> Fallback на второй пул или следующий аккаунт.\n"
                "- Вопрос 2: Как изолировать изменения в Git? -> Отдельный git worktree feature/task-<id>.\n"
                "- Риск: Засорение репозитория незавершенными ветками -> Safe cleanup & merge to main."
            )

        spec = (
            f"# SPECIFICATION: Task #{prompt[:40]}\n\n"
            f"## 1. Назначение и цель\n{prompt}\n\n"
            f"## 2. Grill-Me Анализ (Опрос и выявление подводных камней)\n{grill_me}\n\n"
            f"## 3. Профиль исполнителя: {profile}\n{reason}\n\n"
            f"## 4. План реализации (Node-Driven):\n{plan}\n\n"
            f"## 5. Критерий приемки (Acceptance Criteria):\nКоманда проверки: `{test_cmd}` возвращает код 0."
        )

        return profile, reason, plan, test_cmd, spec

    def get_contract_content(self, profile: str) -> str:
        contract_file = self.profiles.get(profile, AGENTS_DIR / "AGENTS-BACKEND.md")
        if contract_file.exists():
            return contract_file.read_text(encoding="utf-8")
        return ""
