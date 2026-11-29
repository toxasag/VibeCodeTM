import unittest
import asyncio
from pathlib import Path
from fastapi.testclient import TestClient

from app.main import app, BASE_DIR
from app.services.account_pool import AntigravityAccountPool
from app.services.runner import PipelineRunner

class TestCursorFeatures(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(app)

    def test_pipeline_dag_endpoint(self):
        """Проверка эндпоинта /api/pipeline/dag (Cursor Canvas DAG Layout)."""
        response = self.client.get("/api/pipeline/dag")
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertIn("nodes", data)
        self.assertIn("edges", data)
        self.assertIn("active_step", data)
        self.assertEqual(len(data["nodes"]), 5)
        # Проверяем наличие ребра обратной связи для Shadow Auto-Fix
        back_edges = [e for e in data["edges"] if e.get("label") == "Shadow Auto-Fix"]
        self.assertTrue(len(back_edges) > 0)
        self.assertEqual(back_edges[0]["from"], "testing")
        self.assertEqual(back_edges[0]["to"], "codegen")

    def test_static_files_available(self):
        """Проверка доступности статических файлов dag_layout.js и usage_bar.js через HTTP."""
        dag_res = self.client.get("/static/dag_layout.js")
        self.assertEqual(dag_res.status_code, 200)
        self.assertIn("computeDAGLayout", dag_res.text)
        self.assertIn("findBackEdges", dag_res.text)

        usage_res = self.client.get("/static/usage_bar.js")
        self.assertEqual(usage_res.status_code, 200)
        self.assertIn("renderUsageBar", usage_res.text)

    def test_agent_pool_retry_logic(self):
        """Проверка Cursor-style ретрая и ротации пулов при сетевых сбоях."""
        pool = AntigravityAccountPool(accounts_count=2)
        runner = PipelineRunner(
            repo_path=BASE_DIR,
            worktrees_dir=BASE_DIR / "data" / "worktrees",
            account_pool=pool
        )
        # Запускаем ретрай генерации в цикле asyncio
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        try:
            ok, acc_info, err = loop.run_until_complete(
                runner.execute_agent_with_pool_retry(
                    task_id=999,
                    preferred_pool="gemini",
                    engine_pref="antigravity",
                    max_retries=2
                )
            )
            self.assertTrue(ok)
            self.assertIn("account_id", acc_info)
        finally:
            loop.close()

if __name__ == "__main__":
    unittest.main()
