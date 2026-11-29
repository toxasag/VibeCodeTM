import os
import re
import io
import shutil
import zipfile
import asyncio
import subprocess
from pathlib import Path
from typing import Optional, List, Dict, Any
from fastapi import FastAPI, Request, HTTPException, UploadFile, File, Form
from fastapi.responses import HTMLResponse
from fastapi.templating import Jinja2Templates
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from app.core.db import (
    init_db,
    create_task,
    get_all_tasks,
    get_task_by_id,
    approve_task_plan,
    replan_task
)
from app.services.account_pool import AntigravityAccountPool
from app.services.runner import PipelineRunner

BASE_DIR = Path(__file__).resolve().parent.parent
TEMPLATES_DIR = BASE_DIR / "templates"
DATA_DIR = BASE_DIR / "data"
STATIC_DIR = BASE_DIR / "static"
PROJECTS_DIR = DATA_DIR / "projects"
PROJECTS_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="VPS AI Pipeline Orchestrator")
templates = Jinja2Templates(directory=str(TEMPLATES_DIR))

# Монтируем статические файлы для Cursor Canvas DAG Layout & UsageBar
STATIC_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

# Пул из 5 аккаунтов (~/.agy_acc1 .. ~/.agy_acc5) с двумя независимыми пулами квот
account_pool = AntigravityAccountPool(accounts_count=5)
pipeline_runner = PipelineRunner(
    repo_path=BASE_DIR,
    worktrees_dir=DATA_DIR / "worktrees",
    account_pool=account_pool
)

class TaskCreateRequest(BaseModel):
    prompt: str
    mode: str = "plan" # plan | autopilot
    team_mode: str = "solo"
    model_name: str = "auto"

class TaskApproveRequest(BaseModel):
    updated_plan: Optional[str] = None
    model_name: Optional[str] = None

class TaskReplanRequest(BaseModel):
    feedback: str

class AccountRateLimitRequest(BaseModel):
    pool: str = "gemini" # gemini | claude_gpt

@app.on_event("startup")
async def on_startup():
    init_db()
    asyncio.create_task(pipeline_runner.run_loop())

@app.get("/", response_class=HTMLResponse)
async def index_view(request: Request):
    return templates.TemplateResponse(request=request, name="index.html")

@app.get("/api/tasks")
async def list_tasks():
    return get_all_tasks()

@app.post("/api/tasks")
async def add_task(payload: TaskCreateRequest):
    task_id = create_task(
        prompt=payload.prompt,
        mode=payload.mode,
        team_mode=payload.team_mode,
        model_name=payload.model_name
    )
    return {"status": "ok", "task_id": task_id}

@app.get("/api/tasks/{task_id}")
async def get_task_details(task_id: int):
    task = get_task_by_id(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    return task

@app.post("/api/tasks/{task_id}/approve")
async def approve_task(task_id: int, payload: Optional[TaskApproveRequest] = None):
    task = get_task_by_id(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    updated_plan = payload.updated_plan if payload else None
    model_name = payload.model_name if payload else None
    approve_task_plan(task_id, updated_plan=updated_plan, model_name=model_name)
    return {"status": "ok", "message": f"Task #{task_id} approved for execution"}

@app.post("/api/tasks/{task_id}/replan")
async def request_replan(task_id: int, payload: TaskReplanRequest):
    task = get_task_by_id(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    replan_task(task_id, user_feedback=payload.feedback)
    return {"status": "ok", "message": f"Task #{task_id} sent back for replanning"}

@app.get("/api/accounts")
async def get_accounts_status():
    """Возвращает статус всех 5 аккаунтов и их двух пулов квот для фронтенда."""
    return account_pool.get_status_list()

@app.post("/api/accounts/{account_id}/rate-limit")
async def simulate_rate_limit(account_id: int, payload: AccountRateLimitRequest):
    """Имитация 429 Rate Limit для проверки переключения на второй пул или следующий аккаунт."""
    account_pool.mark_rate_limited(account_id, pool=payload.pool)
    return {
        "status": "ok",
        "message": f"Account #{account_id} pool {payload.pool} placed on cooldown",
        "accounts": account_pool.get_status_list()
    }

@app.get("/api/pipeline/dag")
async def get_pipeline_dag(task_id: Optional[int] = None):
    """Возвращает топологию узлов DAG-графа и статус активной ноды (Cursor Canvas DAG Layout)."""
    active_step = "planning"
    if task_id:
        task = get_task_by_id(task_id)
        if task:
            st = task.get("status", "pending")
            if st in ["awaiting_approval", "planning"]:
                active_step = "planning"
            elif st == "running":
                active_step = "codegen"
            elif st == "testing":
                active_step = "testing"
            elif st == "success":
                active_step = "merge"
            elif st == "failed":
                active_step = "testing"
    
    return {
        "active_step": active_step,
        "nodes": [
            {"id": "planning", "label": "1. Grill-me & Spec", "icon": "📋"},
            {"id": "worktree", "label": "2. Git Worktree", "icon": "🌿"},
            {"id": "codegen", "label": "3. Agent Codegen", "icon": "⚡"},
            {"id": "testing", "label": "4. Shadow Test & Lint", "icon": "🧪"},
            {"id": "merge", "label": "5. Auto-Merge Main", "icon": "🚀"}
        ],
        "edges": [
            {"from": "planning", "to": "worktree"},
            {"from": "worktree", "to": "codegen"},
            {"from": "codegen", "to": "testing"},
            {"from": "testing", "to": "merge"},
            {"from": "testing", "to": "codegen", "label": "Shadow Auto-Fix"}
        ]
    }

def safe_extract_zip(zip_bytes: bytes, target_dir: Path) -> int:
    """Безопасная распаковка zip архива с защитой от Zip Slip."""
    target_dir.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
        resolved_target = target_dir.resolve()
        for member in zf.infolist():
            member_path = (target_dir / member.filename).resolve()
            if not str(member_path).startswith(str(resolved_target)):
                raise ValueError(f"Небезопасный путь в архиве: {member.filename}")
        zf.extractall(target_dir)
        return len(zf.namelist())

@app.post("/api/projects/upload")
async def upload_project_zip(
    file: UploadFile = File(...),
    project_name: Optional[str] = Form(None),
    init_git: bool = Form(True)
):
    """
    Загружает .zip архив с проектом, распаковывает в data/projects/<project_name>
    и инициализирует Git-репозиторий для изоляции веток и работы агентов.
    """
    if not file.filename.lower().endswith(".zip"):
        raise HTTPException(status_code=400, detail="Поддерживаются только архивы в формате .zip")

    # Формируем имя проекта
    clean_name = project_name.strip() if project_name and project_name.strip() else Path(file.filename).stem
    clean_name = re.sub(r'[^a-zA-Z0-9_\-\.]', '_', clean_name)
    target_project_dir = PROJECTS_DIR / clean_name

    # Если уже существует - создаем инкрементное имя
    counter = 1
    orig_name = clean_name
    while target_project_dir.exists() and any(target_project_dir.iterdir()):
        clean_name = f"{orig_name}_{counter}"
        target_project_dir = PROJECTS_DIR / clean_name
        counter += 1

    content = await file.read()
    if len(content) == 0:
        raise HTTPException(status_code=400, detail="Архив пуст")

    try:
        files_count = safe_extract_zip(content, target_project_dir)
    except Exception as e:
        shutil.rmtree(target_project_dir, ignore_errors=True)
        raise HTTPException(status_code=400, detail=f"Ошибка распаковки архива: {e}")

    # Проверяем: если внутри архива оказалась одна единственная папка, поднимаем файлы на уровень вверх
    subdirs = [p for p in target_project_dir.iterdir() if p.is_dir() and not p.name.startswith('.')]
    subfiles = [p for p in target_project_dir.iterdir() if p.is_file() and not p.name.startswith('.')]
    if len(subdirs) == 1 and len(subfiles) == 0:
        single_dir = subdirs[0]
        temp_dir = PROJECTS_DIR / f"{clean_name}__tmp"
        single_dir.rename(temp_dir)
        target_project_dir.rmdir()
        temp_dir.rename(target_project_dir)

    git_initialized = False
    if init_git:
        git_dir = target_project_dir / ".git"
        if not git_dir.exists():
            try:
                subprocess.run(["git", "init"], cwd=target_project_dir, check=True, capture_output=True)
                subprocess.run(["git", "config", "user.name", "VibeCodeTM Agent"], cwd=target_project_dir, check=True, capture_output=True)
                subprocess.run(["git", "config", "user.email", "agent@vibecodetm.local"], cwd=target_project_dir, check=True, capture_output=True)
                subprocess.run(["git", "add", "-A"], cwd=target_project_dir, check=True, capture_output=True)
                subprocess.run(["git", "commit", "-m", "feat: initial commit from uploaded zip archive"], cwd=target_project_dir, check=True, capture_output=True)
                git_initialized = True
            except Exception:
                pass

    # Переключаем рабочий репозиторий PipelineRunner на загруженный проект
    pipeline_runner.repo_path = target_project_dir.resolve()
    pipeline_runner.worktree_mgr.repo_path = target_project_dir.resolve()

    return {
        "status": "ok",
        "message": f"Проект '{clean_name}' успешно загружен и распакован на VPS",
        "project_name": clean_name,
        "path": str(target_project_dir.resolve()),
        "files_count": files_count,
        "git_initialized": git_initialized
    }

@app.get("/api/projects")
async def list_projects():
    """Возвращает список всех проектов в хранилище data/projects/."""
    projects = []
    if PROJECTS_DIR.exists():
        for p in PROJECTS_DIR.iterdir():
            if p.is_dir() and not p.name.startswith('.'):
                has_git = (p / ".git").exists()
                file_count = sum(len(files) for _, _, files in os.walk(p) if '.git' not in _)
                is_active = (p.resolve() == pipeline_runner.repo_path.resolve())
                projects.append({
                    "name": p.name,
                    "path": str(p.resolve()),
                    "files_count": file_count,
                    "has_git": has_git,
                    "is_active": is_active
                })
    return sorted(projects, key=lambda x: x["name"])

@app.post("/api/projects/select")
async def select_active_project(payload: Dict[str, str]):
    """Переключает активный проект для агентов и оркестратора."""
    project_name = payload.get("project_name")
    if not project_name:
        raise HTTPException(status_code=400, detail="Не указано project_name")
    target_dir = PROJECTS_DIR / project_name
    if not target_dir.exists() or not target_dir.is_dir():
        raise HTTPException(status_code=404, detail="Проект не найден")

    pipeline_runner.repo_path = target_dir.resolve()
    pipeline_runner.worktree_mgr.repo_path = target_dir.resolve()
    return {
        "status": "ok",
        "message": f"Активный проект переключен на '{project_name}'",
        "path": str(target_dir.resolve())
    }


