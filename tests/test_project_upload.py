import io
import zipfile
import unittest
from pathlib import Path
from fastapi.testclient import TestClient

from app.main import app, PROJECTS_DIR, pipeline_runner

class TestProjectUpload(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(app)

    def test_upload_zip_and_create_project(self):
        """Проверка загрузки zip-архива, безопасной распаковки и инициализации Git-проекта."""
        # Создаем тестовый zip в памяти
        zip_buf = io.BytesIO()
        with zipfile.ZipFile(zip_buf, "w") as zf:
            zf.writestr("index.js", "console.log('test saas app');")
            zf.writestr("package.json", '{"name": "test-saas", "version": "1.0.0"}')
            zf.writestr("src/utils.js", "module.exports = { add: (a, b) => a + b };")
        zip_buf.seek(0)

        project_name = "test_custom_saas"
        response = self.client.post(
            "/api/projects/upload",
            files={"file": ("test_custom_saas.zip", zip_buf.getvalue(), "application/zip")},
            data={"project_name": project_name, "init_git": "true"}
        )
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["status"], "ok")
        self.assertIn("test_custom_saas", data["project_name"])
        self.assertTrue(data["git_initialized"])
        self.assertEqual(data["files_count"], 3)

        target_dir = Path(data["path"])
        self.assertTrue((target_dir / "index.js").exists())
        self.assertTrue((target_dir / "package.json").exists())
        self.assertTrue((target_dir / ".git").exists())

    def test_list_and_select_projects(self):
        """Проверка получения списка проектов и выбора активного."""
        # Убеждаемся, что хотя бы один проект создан
        dummy_dir = PROJECTS_DIR / "sample_test_proj"
        dummy_dir.mkdir(parents=True, exist_ok=True)
        (dummy_dir / "app.py").write_text("print('test')")

        list_res = self.client.get("/api/projects")
        self.assertEqual(list_res.status_code, 200)
        projects = list_res.json()
        self.assertIsInstance(projects, list)
        self.assertTrue(len(projects) > 0)

        # Выбираем первый проект
        first_proj = projects[0]["name"]
        select_res = self.client.post(
            "/api/projects/select",
            json={"project_name": first_proj}
        )
        self.assertEqual(select_res.status_code, 200)
        self.assertEqual(select_res.json()["status"], "ok")
        self.assertEqual(pipeline_runner.repo_path.name, first_proj)

    def test_reject_non_zip(self):
        """Проверка отклонения не-zip файлов."""
        response = self.client.post(
            "/api/projects/upload",
            files={"file": ("malicious.exe", b"fake binary", "application/octet-stream")},
            data={"project_name": "bad"}
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn(".zip", response.json()["detail"])

if __name__ == "__main__":
    unittest.main()
