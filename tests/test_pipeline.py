import unittest
import shutil
import subprocess
import tempfile
from pathlib import Path
from fastapi.testclient import TestClient

import app.core.db as db_module
from app.services.orchestrator import Orchestrator
from app.services.account_pool import AntigravityAccountPool, CCSwitchAdapter
from app.services.worktree import WorktreeManager
from app.services.runner import PipelineRunner
from app.core.db import (
    init_db,
    create_task,
    get_all_tasks,
    get_task_by_id,
    approve_task_plan,
    replan_task,
    update_task_status
)
from app.main import app

class TestPipelineComprehensive(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp_db_dir = tempfile.TemporaryDirectory()
        cls._orig_db_path = db_module.DB_PATH
        db_module.DB_PATH = Path(cls._tmp_db_dir.name) / "pipeline_test.db"
        init_db()

    @classmethod
    def tearDownClass(cls):
        db_module.DB_PATH = cls._orig_db_path
        cls._tmp_db_dir.cleanup()

    @staticmethod
    def _init_temp_git_repo(base_dir: Path) -> Path:
        repo_root = base_dir / "repo"
        repo_root.mkdir(parents=True, exist_ok=True)
        for cmd in (
            ["git", "init", "-b", "main"],
            ["git", "config", "user.name", "Test Bot"],
            ["git", "config", "user.email", "test@example.com"],
        ):
            subprocess.run(cmd, cwd=repo_root, check=True, capture_output=True)
        (repo_root / "README.md").write_text("isolated test repo\n", encoding="utf-8")
        subprocess.run(["git", "add", "README.md"], cwd=repo_root, check=True, capture_output=True)
        subprocess.run(["git", "commit", "-m", "init main"], cwd=repo_root, check=True, capture_output=True)
        return repo_root

    def test_orchestrator_routing_and_grillme(self):
        orc = Orchestrator()
        
        # 1. Frontend routing with Grill-me
        p_front, r_front, plan_front, cmd_front, spec_front = orc.analyze_and_route("Сделать адаптивный UI хиро секции с кнопками")
        self.assertEqual(p_front, "AGENTS-FRONTEND")
        self.assertIn("SPECIFICATION", spec_front)
        self.assertIn("Grill-Me", spec_front)
        
        # 2. Bugfix routing
        p_fix, r_fix, plan_fix, cmd_fix, spec_fix = orc.analyze_and_route("Почини баг с падением теста вебхука")
        self.assertEqual(p_fix, "AGENTS-BUGFIX")
        self.assertIn("Grill-Me", spec_fix)
        
        # 3. Backend routing
        p_back, r_back, plan_back, cmd_back, spec_back = orc.analyze_and_route("Реализовать эндпоинт проверки оплаты CryptoPay")
        self.assertEqual(p_back, "AGENTS-BACKEND")
        self.assertIn("Grill-Me", spec_back)

    def test_dual_pool_account_rotator_and_fallback(self):
        with tempfile.TemporaryDirectory() as tmp_dir:
            base_path = Path(tmp_dir)
            pool = AntigravityAccountPool(accounts_count=5, base_dir=base_path, cooldown_seconds=60)
            self.assertEqual(len(pool.accounts), 5)
            
            # 1. Первичное получение: Gemini пул
            acc1 = pool.get_active_account(preferred_pool="gemini")
            self.assertEqual(acc1["name"], "acc_1")
            self.assertEqual(acc1["selected_pool"], "gemini")
            self.assertFalse(acc1["fallback_used"])
            
            # 2. Имитируем 429 Rate Limit на Gemini в acc_1
            pool.mark_rate_limited(acc1["account_id"], pool="gemini")
            
            # 3. Запрос для acc_2: Gemini доступен
            acc2 = pool.get_active_account(preferred_pool="gemini")
            self.assertEqual(acc2["name"], "acc_2")
            
            # 4. Помечаем все 5 аккаунтов как исчерпавшие Gemini
            for i in range(1, 6):
                pool.mark_rate_limited(i, pool="gemini")
                
            # 5. Fallback тест: Gemini исчерпан на всех аккаунтах -> fallback на Claude/GPT пул!
            acc_fallback = pool.get_active_account(preferred_pool="gemini", allow_fallback=True)
            self.assertEqual(acc_fallback["selected_pool"], "claude_gpt")
            self.assertTrue(acc_fallback["fallback_used"])
            self.assertEqual(acc_fallback["engine"], "claude-code")
            
            # 6. Проверка статуса для фронтенда
            status_list = pool.get_status_list()
            self.assertEqual(len(status_list), 5)
            first = status_list[0]
            self.assertIn("quotas", first)
            self.assertIn("gemini_quota", first)
            self.assertIn("claude_gpt_quota", first)
            self.assertFalse(first["quotas"]["gemini"]["is_available"])
            self.assertTrue(first["quotas"]["claude"]["is_available"])

    def test_cc_switch_adapter(self):
        adapter = CCSwitchAdapter(base_url="https://custom-proxy.internal/v1", api_key="sk-test-key")
        dummy_home = Path("/tmp/dummy_acc")
        env = adapter.get_env_override(dummy_home)
        self.assertEqual(env["ANTHROPIC_BASE_URL"], "https://custom-proxy.internal/v1")
        self.assertEqual(env["ANTHROPIC_API_KEY"], "sk-test-key")
        cmd = adapter.build_exec_cmd("Write a unit test")
        self.assertIn("claude", cmd)

    def test_worktree_isolation_and_merge(self):
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp_path = Path(tmp_dir)
            repo_root = self._init_temp_git_repo(tmp_path)
            wt_manager = WorktreeManager(repo_path=repo_root, worktrees_dir=tmp_path / "worktrees")
            test_task_id = 9999
            
            # 1. Создание Worktree с веткой feature/task-<id>
            ok, wt_path, branch = wt_manager.create_worktree(test_task_id)
            self.assertTrue(ok)
            self.assertEqual(branch, f"feature/task-{test_task_id}")
            self.assertTrue(wt_path.exists())
            
            # 2. Создание файла и коммит изменений в ветке
            dummy_file = wt_path / "scratch_worktree_test.txt"
            dummy_file.write_text("Hello from isolated worktree", encoding="utf-8")
            
            commit_ok, diff_stat = wt_manager.commit_changes(wt_path, test_task_id, "test worktree feature")
            self.assertTrue(commit_ok)
            
            # 3. Авто-мердж ветки в main
            merge_ok, merge_msg = wt_manager.merge_to_main(test_task_id)
            self.assertTrue(merge_ok)
            
            # Проверяем, что файл теперь есть в корневом репозитории (main)
            merged_file = repo_root / "scratch_worktree_test.txt"
            self.assertTrue(merged_file.exists())
            
            # Очищаем созданный файл в main
            merged_file.unlink(missing_ok=True)
            wt_manager.run_cmd('git commit -am "chore: clean test artifact"')
            
            # 4. Удаление Worktree
            wt_manager.remove_worktree(test_task_id)
            self.assertFalse(wt_path.exists())

    def test_two_phase_pipeline_lifecycle(self):
        import asyncio
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp_path = Path(tmp_dir)
            repo_root = self._init_temp_git_repo(tmp_path)
            wt_dir = tmp_path / "worktrees"
            acc_dir = tmp_path / "accounts"
            acc_dir.mkdir(parents=True, exist_ok=True)
            pool = AntigravityAccountPool(accounts_count=2, base_dir=acc_dir)
            runner = PipelineRunner(repo_path=repo_root, worktrees_dir=wt_dir, account_pool=pool)
                
            # Создаем задачу в режиме 'plan'
            t_id = create_task("Сделать модуль кэширования для backend", mode="plan", model_name="sonnet-3.5")
            t = get_task_by_id(t_id)
            self.assertEqual(t["status"], "planning")

            # Фаза 1: Planning
            asyncio.run(runner.handle_planning(t))
            t_planned = get_task_by_id(t_id)
            self.assertEqual(t_planned["status"], "awaiting_approval")
            self.assertIsNotNone(t_planned["plan_summary"])
            self.assertIn("SPECIFICATION", t_planned["spec_content"])

            # Для надежного изолированного прогона фазы 2 устанавливаем детерминированную проверочную команду
            update_task_status(t_id, "awaiting_approval", test_command='python3 -c "print(\'verification ok\')"')

            # Сигнал Approve от пользователя
            approve_task_plan(t_id)
            t_approved = get_task_by_id(t_id)
            self.assertEqual(t_approved["status"], "approved")

            # Фаза 2: Execution
            asyncio.run(runner.handle_execution(t_approved))
            t_finished = get_task_by_id(t_id)
            self.assertEqual(t_finished["status"], "success")
            self.assertIn("acc_", t_finished["account_used"])

    def test_fastapi_rest_endpoints(self):
        client = TestClient(app)
        
        # 1. GET /api/accounts
        res_acc = client.get("/api/accounts")
        self.assertEqual(res_acc.status_code, 200)
        accs = res_acc.json()
        self.assertEqual(len(accs), 5)
        self.assertIn("gemini_quota", accs[0])
        self.assertIn("claude_gpt_quota", accs[0])
        
        # 2. POST /api/tasks
        res_create = client.post("/api/tasks", json={
            "prompt": "Проверка REST API создания задачи",
            "mode": "plan",
            "model_name": "auto"
        })
        self.assertEqual(res_create.status_code, 200)
        data = res_create.json()
        self.assertIn("task_id", data)
        task_id = data["task_id"]
        
        # 3. GET /api/tasks/{id}
        res_task = client.get(f"/api/tasks/{task_id}")
        self.assertEqual(res_task.status_code, 200)
        self.assertEqual(res_task.json()["id"], task_id)
        
        # 4. POST /api/tasks/{id}/approve
        res_appr = client.post(f"/api/tasks/{task_id}/approve", json={"updated_plan": "Утвержденный план"})
        self.assertEqual(res_appr.status_code, 200)
        
        # 5. POST /api/tasks/{id}/replan
        res_replan = client.post(f"/api/tasks/{task_id}/replan", json={"feedback": "Добавить валидацию email"})
        self.assertEqual(res_replan.status_code, 200)
        task_replanned = client.get(f"/api/tasks/{task_id}").json()
        self.assertEqual(task_replanned["status"], "planning")
        self.assertIn("Добавить валидацию email", task_replanned["prompt"])
        
        # 6. POST /api/accounts/{id}/rate-limit simulation
        res_rl = client.post(f"/api/accounts/1/rate-limit", json={"pool": "gemini"})
        self.assertEqual(res_rl.status_code, 200)
        updated_accs = client.get("/api/accounts").json()
        self.assertFalse(updated_accs[0]["gemini_quota"]["available"])

if __name__ == "__main__":
    unittest.main()
