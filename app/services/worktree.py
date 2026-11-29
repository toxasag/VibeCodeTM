import os
import shutil
import subprocess
import logging
from pathlib import Path
from typing import Tuple, Optional

logger = logging.getLogger("WorktreeManager")

class WorktreeManager:
    def __init__(self, repo_path: Path, worktrees_dir: Path):
        self.repo_path = repo_path.resolve()
        self.worktrees_dir = worktrees_dir.resolve()
        self.worktrees_dir.mkdir(parents=True, exist_ok=True)

    def run_cmd(self, cmd: str, cwd: Optional[Path] = None, env: Optional[dict] = None, timeout: int = 300) -> Tuple[int, str, str]:
        import sys
        c_dir = cwd or self.repo_path
        run_env = (env or os.environ).copy()
        
        # Подставляем активное окружение Python (venv) и PYTHONPATH
        py_bin_dir = str(Path(sys.executable).parent)
        current_path = run_env.get("PATH", "")
        if py_bin_dir not in current_path:
            run_env["PATH"] = f"{py_bin_dir}:{current_path}"
        
        current_pypath = run_env.get("PYTHONPATH", "")
        run_env["PYTHONPATH"] = f"{c_dir}:{self.repo_path}:{current_pypath}"

        res = subprocess.run(
            cmd,
            shell=True,
            cwd=c_dir,
            capture_output=True,
            text=True,
            env=run_env,
            timeout=timeout
        )
        return res.returncode, res.stdout, res.stderr

    def create_worktree(self, task_id: int, base_branch: str = "main") -> Tuple[bool, Path, str]:
        """
        Создает изолированное Git Worktree под задачу с веткой feature/task-<id>.
        """
        branch_name = f"feature/task-{task_id}"
        wt_path = self.worktrees_dir / f"task-{task_id}"

        # 1. Проверяем, не занята ли ветка другим старым worktree на диске
        _, wt_list_out, _ = self.run_cmd("git worktree list --porcelain")
        current_wt = None
        for line in wt_list_out.splitlines():
            if line.startswith("worktree "):
                current_wt = line.split("worktree ", 1)[1].strip()
            elif line.startswith("branch ") and branch_name in line:
                if current_wt and current_wt != str(self.repo_path):
                    self.run_cmd(f"git worktree remove --force '{current_wt}'")
                    shutil.rmtree(current_wt, ignore_errors=True)

        # 2. Очищаем целевой wt_path если существует
        self.remove_worktree(task_id)
        self.run_cmd("git worktree prune")

        # 3. Создаем worktree с веткой feature/task-<id> от base_branch (-B сбрасывает ветку при повторе)
        cmd = f"git worktree add -B {branch_name} {wt_path} {base_branch}"
        code, out, err = self.run_cmd(cmd)
        if code != 0:
            logger.error(f"Не удалось создать worktree для #{task_id}: {err}")
            return False, wt_path, err

        logger.info(f"Worktree #{task_id} успешно создано: {wt_path} (ветка {branch_name})")
        return True, wt_path, branch_name

    def remove_worktree(self, task_id: int):
        """Очищает изолированное Worktree, выполняя git worktree remove и prune."""
        wt_path = self.worktrees_dir / f"task-{task_id}"
        branch_name = f"feature/task-{task_id}"
        if wt_path.exists():
            self.run_cmd(f"git worktree remove --force '{wt_path}'")
            shutil.rmtree(wt_path, ignore_errors=True)
        self.run_cmd("git worktree prune")
        logger.info(f"Worktree task-{task_id} удалено.")

    def commit_changes(self, wt_path: Path, task_id: int, commit_msg: str) -> Tuple[bool, str]:
        """Фиксирует изменения в рабочей ветке worktree."""
        self.run_cmd("git add -A", cwd=wt_path)
        # Проверяем, есть ли что коммитить
        code_diff, out_diff, _ = self.run_cmd("git status --porcelain", cwd=wt_path)
        if not out_diff.strip():
            logger.info(f"В task #{task_id} нет изменений для коммита.")
            return True, "No changes to commit"

        clean_msg = commit_msg.replace('"', '\\"').replace("\n", " ")[:80]
        code, out, err = self.run_cmd(f'git commit -m "feat(auto): #{task_id} {clean_msg}"', cwd=wt_path)
        if code == 0:
            _, diff, _ = self.run_cmd("git show --stat --oneline HEAD", cwd=wt_path)
            return True, diff.strip()
        return False, err.strip()

    def merge_to_main(self, task_id: int, base_branch: str = "main") -> Tuple[bool, str]:
        """
        Авто-мердж изолированной ветки feature/task-<id> в основную ветку main.
        """
        branch_name = f"feature/task-{task_id}"
        
        # Переключаемся на base_branch в основном репозитории
        code, out, err = self.run_cmd(f"git checkout {base_branch}", cwd=self.repo_path)
        if code != 0:
            logger.error(f"Не удалось переключиться на {base_branch}: {err}")
            return False, f"Checkout failed: {err}"

        # Мерджим ветку фичи
        merge_cmd = f'git merge --no-ff {branch_name} -m "merge(auto): feature/task-{task_id} into {base_branch}"'
        code, out, err = self.run_cmd(merge_cmd, cwd=self.repo_path)
        if code == 0:
            logger.info(f"Ветка {branch_name} успешно смерджена в {base_branch}")
            # Удаляем смердженную ветку
            self.run_cmd(f"git branch -d {branch_name}", cwd=self.repo_path)
            return True, "Merged successfully"
        else:
            logger.error(f"Конфликт авто-мерджа для #{task_id}: {err}")
            self.run_cmd("git merge --abort", cwd=self.repo_path)
            return False, f"Merge failed: {err or out}"
