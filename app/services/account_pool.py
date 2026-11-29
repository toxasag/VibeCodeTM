import os
import time
import logging
from pathlib import Path
from typing import List, Dict, Any, Optional, Tuple

logger = logging.getLogger("AccountRotator")

class QuotaWindow:
    """Модель скользящего окна квот (5-часовое или недельное)."""
    def __init__(self, name: str, total_units: float = 100.0, used_units: float = 0.0, window_seconds: int = 18000):
        self.name = name
        self.total_units = total_units
        self.used_units = used_units
        self.window_seconds = window_seconds # 5 часов = 18000 сек; 1 неделя = 604800 сек
        self.cooldown_until = 0.0
        self.reset_at = time.time() + window_seconds

    def is_available(self) -> bool:
        now = time.time()
        if now >= self.reset_at:
            # Сброс окна по истечении времени
            self.used_units = 0.0
            self.reset_at = now + self.window_seconds
            self.cooldown_until = 0.0
            return True
        if now < self.cooldown_until:
            return False
        return self.used_units < self.total_units

    def remaining_percent(self) -> float:
        now = time.time()
        if now >= self.reset_at:
            return 100.0
        rem = max(0.0, self.total_units - self.used_units)
        return round((rem / self.total_units) * 100.0, 1)

    def consume(self, units: float = 1.0):
        self.used_units = min(self.total_units, self.used_units + units)

    def trigger_cooldown(self, seconds: int = 2700):
        self.cooldown_until = time.time() + seconds

    def to_dict(self) -> Dict[str, Any]:
        now = time.time()
        cooldown_remaining = max(0, int(self.cooldown_until - now))
        reset_remaining = max(0, int(self.reset_at - now))
        return {
            "name": self.name,
            "remaining_percent": self.remaining_percent(),
            "is_available": self.is_available(),
            "cooldown_remaining_seconds": cooldown_remaining,
            "reset_remaining_seconds": reset_remaining
        }


class AccountQuotaProfile:
    """
    Профиль аккаунта с двумя независимыми пулами:
    1. gemini_quota: 5-часовое скользящее окно + недельное окно
    2. claude_gpt_quota: 5-часовое скользящее окно + недельное окно
    """
    def __init__(self, account_id: int, name: str, home_dir: Path):
        self.id = account_id
        self.name = name
        self.home_dir = home_dir

        # 1. Пул Gemini (5h окно: 18000 сек, недельное: 604800 сек)
        self.gemini_5h = QuotaWindow("gemini_5h", total_units=100.0, used_units=0.0, window_seconds=18000)
        self.gemini_weekly = QuotaWindow("gemini_weekly", total_units=100.0, used_units=0.0, window_seconds=604800)

        # 2. Пул Claude & GPT (5h окно, недельное окно)
        self.claude_5h = QuotaWindow("claude_5h", total_units=100.0, used_units=0.0, window_seconds=18000)
        self.claude_weekly = QuotaWindow("claude_weekly", total_units=100.0, used_units=0.0, window_seconds=604800)

        self.last_used = 0.0
        self.total_requests = 0

    def is_pool_available(self, pool_type: str) -> bool:
        if pool_type == "gemini":
            return self.gemini_5h.is_available() and self.gemini_weekly.is_available()
        elif pool_type in ["claude", "gpt", "claude_gpt"]:
            return self.claude_5h.is_available() and self.claude_weekly.is_available()
        return False

    def mark_rate_limited(self, pool_type: str, cooldown_seconds: int = 2700):
        if pool_type == "gemini":
            self.gemini_5h.trigger_cooldown(cooldown_seconds)
            logger.warning(f"[{self.name}] Пул Gemini ушел в кулдаун на {cooldown_seconds // 60} мин.")
        elif pool_type in ["claude", "gpt", "claude_gpt"]:
            self.claude_5h.trigger_cooldown(cooldown_seconds)
            logger.warning(f"[{self.name}] Пул Claude/GPT ушел в кулдаун на {cooldown_seconds // 60} мин.")
        else:
            self.gemini_5h.trigger_cooldown(cooldown_seconds)
            self.claude_5h.trigger_cooldown(cooldown_seconds)

    def consume(self, pool_type: str, units: float = 1.0):
        self.last_used = time.time()
        self.total_requests += 1
        if pool_type == "gemini":
            self.gemini_5h.consume(units)
            self.gemini_weekly.consume(units * 0.2)
        elif pool_type in ["claude", "gpt", "claude_gpt"]:
            self.claude_5h.consume(units)
            self.claude_weekly.consume(units * 0.2)

    def to_status_dict(self) -> Dict[str, Any]:
        gemini_ok = self.is_pool_available("gemini")
        claude_ok = self.is_pool_available("claude_gpt")
        status = "ready" if (gemini_ok or claude_ok) else "cooldown"

        now = time.time()
        rem_seconds = min(
            max(0, int(self.gemini_5h.cooldown_until - now)),
            max(0, int(self.claude_5h.cooldown_until - now))
        ) if status == "cooldown" else 0

        return {
            "id": self.id,
            "name": self.name,
            "status": status,
            "remaining_seconds": rem_seconds,
            "home_dir": str(self.home_dir),
            "quotas": {
                "gemini": {
                    "five_hour": round(self.gemini_5h.remaining_percent()),
                    "weekly": round(self.gemini_weekly.remaining_percent()),
                    "is_available": gemini_ok
                },
                "claude": {
                    "five_hour": round(self.claude_5h.remaining_percent()),
                    "weekly": round(self.claude_weekly.remaining_percent()),
                    "is_available": claude_ok
                }
            },
            "gemini_quota": {
                "available": gemini_ok,
                "five_hour": self.gemini_5h.to_dict(),
                "weekly": self.gemini_weekly.to_dict()
            },
            "claude_gpt_quota": {
                "available": claude_ok,
                "five_hour": self.claude_5h.to_dict(),
                "weekly": self.claude_weekly.to_dict()
            },
            "total_requests": self.total_requests,
            "last_used": self.last_used
        }


class CCSwitchAdapter:
    """
    Адаптер интеграции движка Claude Code (cc-switch).
    Позволяет подменять API ключи и эндпоинты для Claude Code с дешевыми токенами.
    """
    def __init__(self, base_url: Optional[str] = None, api_key: Optional[str] = None):
        self.base_url = base_url or os.getenv("CC_SWITCH_BASE_URL", "https://api.anthropic.com/v1")
        self.api_key = api_key or os.getenv("CC_SWITCH_API_KEY", "dummy-cc-key")
        self.enabled = bool(os.getenv("CC_SWITCH_ENABLED", "1"))

    def get_env_override(self, account_home: Path) -> Dict[str, str]:
        env = os.environ.copy()
        env["ANTHROPIC_BASE_URL"] = self.base_url
        env["ANTHROPIC_API_KEY"] = self.api_key
        env["CLAUDE_CONFIG_DIR"] = str(account_home / ".claude")
        env["HOME"] = str(account_home)
        return env

    def build_exec_cmd(self, prompt: str, model: str = "claude-3-5-sonnet") -> str:
        # Эмуляция или реальный вызов cli claude code
        return f'claude -p "{prompt}" --model {model} --dangerously-skip-permissions'


class AntigravityAccountPool:
    """
    Двухпуловый ротатор квот на 5 аккаунтов (~/.agy_acc1 .. ~/.agy_acc5).
    Поддерживает:
    - Двухпуловую модель: gemini_quota и claude_gpt_quota.
    - Fallback: если Gemini ловит 429 -> переключение на Claude/GPT в том же аккаунте
      или ротация на следующий свободный аккаунт.
    - Интеграцию с Claude Code (CCSwitchAdapter).
    """
    def __init__(
        self,
        accounts_count: int = 5,
        base_dir: Optional[Path] = None,
        cooldown_seconds: int = 2700
    ):
        self.cooldown_seconds = cooldown_seconds
        # Если передан base_dir — используем его, иначе стандартные ~/.agy_acc1 .. ~/.agy_acc5
        self.base_dir = base_dir
        self.accounts: List[AccountQuotaProfile] = []

        home_root = Path.home()
        for i in range(1, accounts_count + 1):
            if base_dir:
                acc_home = (base_dir / f"acc_{i}").resolve()
            else:
                acc_home = (home_root / f".agy_acc{i}").resolve()
            
            acc_home.mkdir(parents=True, exist_ok=True)
            self.accounts.append(AccountQuotaProfile(i, f"acc_{i}", acc_home))

        self.current_idx = 0
        self.cc_switch = CCSwitchAdapter()

    def get_active_account(
        self,
        preferred_pool: str = "gemini",
        engine: str = "auto",
        allow_fallback: bool = True
    ) -> Dict[str, Any]:
        """
        Возвращает активный аккаунт и выбранный пул/движок с учетом двух пулов и fallback.
        
        Логика:
        1. Проверяем preferred_pool в аккаунтах начиная с текущего.
        2. Если preferred_pool исчерпан (429/лимит), срабатывает fallback:
           - Проверяем альтернативный пул (например, Claude/GPT) в ТОМ ЖЕ текущем аккаунте.
           - Если он доступен, возвращаем его.
           - Если нет, перебираем следующие аккаунты.
        3. Если все аккаунты исчерпаны, возвращаем тот, у которого быстрее всего спадет кулдаун.
        """
        alt_pool = "claude_gpt" if preferred_pool == "gemini" else "gemini"

        # 1. Поиск аккаунта с preferred_pool
        for _ in range(len(self.accounts)):
            acc = self.accounts[self.current_idx]
            if acc.is_pool_available(preferred_pool):
                return {
                    "account": acc,
                    "id": acc.id,
                    "account_id": acc.id,
                    "name": acc.name,
                    "home_dir": acc.home_dir,
                    "selected_pool": preferred_pool,
                    "engine": "claude-code" if (engine == "claude-code" or preferred_pool == "claude_gpt") else "antigravity",
                    "fallback_used": False
                }
            self.current_idx = (self.current_idx + 1) % len(self.accounts)

        # 2. Fallback: если preferred_pool исчерпан по всем аккаунтам, пробуем alt_pool
        if allow_fallback:
            logger.info(f"Пул {preferred_pool} исчерпан во всех аккаунтах. Включаем fallback на {alt_pool}!")
            for _ in range(len(self.accounts)):
                acc = self.accounts[self.current_idx]
                if acc.is_pool_available(alt_pool):
                    return {
                        "account": acc,
                        "id": acc.id,
                        "account_id": acc.id,
                        "name": acc.name,
                        "home_dir": acc.home_dir,
                        "selected_pool": alt_pool,
                        "engine": "claude-code" if alt_pool == "claude_gpt" else "antigravity",
                        "fallback_used": True
                    }
                self.current_idx = (self.current_idx + 1) % len(self.accounts)

        # 3. Если все аккаунты и все пулы в кулдауне — берем тот, который остынет раньше всех
        earliest_acc = min(
            self.accounts,
            key=lambda a: min(a.gemini_5h.cooldown_until, a.claude_5h.cooldown_until)
        )
        return {
            "account": earliest_acc,
            "id": earliest_acc.id,
            "account_id": earliest_acc.id,
            "name": earliest_acc.name,
            "home_dir": earliest_acc.home_dir,
            "selected_pool": preferred_pool,
            "engine": "antigravity",
            "fallback_used": True,
            "all_cooldown": True
        }

    def mark_rate_limited(self, account_id: int, pool: str = "gemini"):
        """Помечает конкретный пул аккаунта как исчерпанный (429)."""
        for acc in self.accounts:
            if acc.id == account_id:
                acc.mark_rate_limited(pool, self.cooldown_seconds)
                break
        self.rotate_next()

    def consume_quota(self, account_id: int, pool: str = "gemini", units: float = 1.0):
        for acc in self.accounts:
            if acc.id == account_id:
                acc.consume(pool, units)
                break

    def rotate_next(self):
        self.current_idx = (self.current_idx + 1) % len(self.accounts)

    def get_status_list(self) -> List[Dict[str, Any]]:
        return [acc.to_status_dict() for acc in self.accounts]
