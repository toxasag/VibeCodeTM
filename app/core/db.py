import sqlite3
import json
from pathlib import Path
from typing import Optional, List, Dict, Any

DB_PATH = Path(__file__).resolve().parent.parent.parent / "data" / "pipeline.db"

def get_connection():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn

def init_db():
    conn = get_connection()
    c = conn.cursor()
    c.execute("""
    CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        prompt TEXT NOT NULL,
        mode TEXT DEFAULT 'plan', -- plan, autopilot, ask, review
        team_mode TEXT DEFAULT 'solo', -- solo, orchestrator, swarm, fusion
        profile TEXT, -- AGENTS-FRONTEND, AGENTS-BACKEND, AGENTS-BUGFIX, AGENTS-REFACTOR
        profile_reason TEXT,
        plan_summary TEXT,
        spec_content TEXT,
        status TEXT DEFAULT 'planning', -- planning, awaiting_approval, running, testing, success, failed
        branch_name TEXT,
        worktree_path TEXT,
        account_used TEXT,
        model_name TEXT DEFAULT 'auto',
        test_command TEXT DEFAULT 'pytest',
        retry_count INTEGER DEFAULT 0,
        error_log TEXT,
        diff_stat TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """)
    c.execute("""
    CREATE TABLE IF NOT EXISTS accounts (
        id INTEGER PRIMARY KEY,
        name TEXT UNIQUE NOT NULL,
        home_dir TEXT NOT NULL,
        status TEXT DEFAULT 'active',
        cooldown_until REAL DEFAULT 0.0,
        requests_count INTEGER DEFAULT 0,
        last_used REAL DEFAULT 0.0
    );
    """)
    conn.commit()

    # Migration helper for existing databases
    c.execute("PRAGMA table_info(tasks);")
    existing_cols = {r[1] for r in c.fetchall()}
    needed = [
        ("mode", "TEXT DEFAULT 'plan'"),
        ("team_mode", "TEXT DEFAULT 'solo'"),
        ("model_name", "TEXT DEFAULT 'auto'"),
        ("spec_content", "TEXT")
    ]
    for col, col_type in needed:
        if col not in existing_cols:
            c.execute(f"ALTER TABLE tasks ADD COLUMN {col} {col_type};")
    conn.commit()
    conn.close()

def create_task(prompt: str, mode: str = "plan", team_mode: str = "solo", model_name: str = "auto") -> int:
    conn = get_connection()
    c = conn.cursor()
    c.execute(
        "INSERT INTO tasks (prompt, mode, team_mode, model_name, status) VALUES (?, ?, ?, ?, 'planning')",
        (prompt, mode, team_mode, model_name)
    )
    task_id = c.lastrowid
    conn.commit()
    conn.close()
    return task_id

def update_task_plan(
    task_id: int,
    profile: str,
    reason: str,
    plan: str,
    status: str = "awaiting_approval",
    test_command: str = "pytest",
    spec_content: Optional[str] = None
):
    conn = get_connection()
    c = conn.cursor()
    c.execute("""
        UPDATE tasks 
        SET profile = ?, profile_reason = ?, plan_summary = ?, spec_content = ?, status = ?, test_command = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
    """, (profile, reason, plan, spec_content, status, test_command, task_id))
    conn.commit()
    conn.close()

def approve_task_plan(task_id: int, updated_plan: Optional[str] = None, model_name: Optional[str] = None):
    conn = get_connection()
    c = conn.cursor()
    if updated_plan and model_name:
        c.execute("UPDATE tasks SET status = 'approved', plan_summary = ?, model_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (updated_plan, model_name, task_id))
    elif updated_plan:
        c.execute("UPDATE tasks SET status = 'approved', plan_summary = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (updated_plan, task_id))
    elif model_name:
        c.execute("UPDATE tasks SET status = 'approved', model_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (model_name, task_id))
    else:
        c.execute("UPDATE tasks SET status = 'approved', updated_at = CURRENT_TIMESTAMP WHERE id = ?", (task_id,))
    conn.commit()
    conn.close()

def replan_task(task_id: int, user_feedback: str):
    conn = get_connection()
    c = conn.cursor()
    c.execute("""
        UPDATE tasks
        SET status = 'planning', prompt = prompt || ' [Уточнение: ' || ? || ']', updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
    """, (user_feedback, task_id))
    conn.commit()
    conn.close()

def update_task_status(task_id: int, status: str, **kwargs):
    conn = get_connection()
    c = conn.cursor()
    fields = ["status = ?", "updated_at = CURRENT_TIMESTAMP"]
    values = [status]
    for k, v in kwargs.items():
        fields.append(f"{k} = ?")
        values.append(v)
    values.append(task_id)
    query = f"UPDATE tasks SET {', '.join(fields)} WHERE id = ?"
    c.execute(query, tuple(values))
    conn.commit()
    conn.close()

def get_all_tasks(limit: int = 50) -> List[Dict[str, Any]]:
    conn = get_connection()
    c = conn.cursor()
    c.execute("SELECT * FROM tasks ORDER BY id DESC LIMIT ?", (limit,))
    rows = [dict(r) for r in c.fetchall()]
    conn.close()
    return rows

def get_task_by_id(task_id: int) -> Optional[Dict[str, Any]]:
    conn = get_connection()
    c = conn.cursor()
    c.execute("SELECT * FROM tasks WHERE id = ?", (task_id,))
    row = c.fetchone()
    conn.close()
    return dict(row) if row else None

def get_approved_or_autopilot_task() -> Optional[Dict[str, Any]]:
    conn = get_connection()
    c = conn.cursor()
    c.execute("SELECT * FROM tasks WHERE status = 'approved' ORDER BY id ASC LIMIT 1")
    row = c.fetchone()
    conn.close()
    return dict(row) if row else None

def get_unplanned_task() -> Optional[Dict[str, Any]]:
    conn = get_connection()
    c = conn.cursor()
    c.execute("SELECT * FROM tasks WHERE status = 'planning' ORDER BY id ASC LIMIT 1")
    row = c.fetchone()
    conn.close()
    return dict(row) if row else None
