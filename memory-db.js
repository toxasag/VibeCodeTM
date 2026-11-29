#!/usr/bin/env node
"use strict";

const path = require("path");
const fs = require("fs");
const Database = require("better-sqlite3");

const MEMORY_DB_FILE = "/home/vibecodetm/.local/share/vibecodetm/memory.db";

function openMemoryDb({ readonly = false } = {}) {
  const dir = path.dirname(MEMORY_DB_FILE);
  if (!readonly && !fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = new Database(MEMORY_DB_FILE, readonly ? { readonly: true, fileMustExist: true } : {});
  db.pragma("busy_timeout = 5000");
  if (!readonly) {
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
    ensureSchema(db);
  }
  return db;
}

function ensureSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions_meta (
      session_id TEXT PRIMARY KEY,
      short_id TEXT NOT NULL,
      project_path TEXT NOT NULL,
      project_name TEXT NOT NULL,
      name TEXT,
      mode TEXT,
      status TEXT,
      work_branch TEXT,
      engine TEXT,
      model_worker TEXT,
      created_at INTEGER,
      updated_at INTEGER,
      msg_count INTEGER DEFAULT 0,
      files_count INTEGER DEFAULT 0,
      files_json TEXT DEFAULT '[]',
      applied_json TEXT DEFAULT '[]',
      errors_json TEXT DEFAULT '[]',
      source_hash TEXT DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_sm_proj ON sessions_meta(project_path, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sm_short ON sessions_meta(project_path, short_id);

    CREATE TABLE IF NOT EXISTS session_summaries (
      session_id TEXT PRIMARY KEY,
      short_id TEXT NOT NULL,
      project_path TEXT NOT NULL,
      project_name TEXT NOT NULL,
      source_hash TEXT NOT NULL,
      title_short TEXT,
      summary TEXT,
      changes_json TEXT DEFAULT '[]',
      contracts_json TEXT DEFAULT '[]',
      fixes_and_risks_json TEXT DEFAULT '[]',
      entities_json TEXT DEFAULT '[]',
      outcome TEXT DEFAULT 'unknown',
      freshness TEXT DEFAULT 'active',
      superseded_by_json TEXT DEFAULT '[]',
      superseded_note TEXT DEFAULT '',
      model_used TEXT,
      summarized_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_ss_proj ON session_summaries(project_path, summarized_at DESC);

    CREATE TABLE IF NOT EXISTS session_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      project_path TEXT NOT NULL,
      short_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      role TEXT NOT NULL,
      ts INTEGER,
      text TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_msg_sess ON session_messages(session_id, seq);
    CREATE INDEX IF NOT EXISTS idx_msg_proj ON session_messages(project_path, session_id);

    CREATE TABLE IF NOT EXISTS file_history (
      project_path TEXT NOT NULL,
      file_path TEXT NOT NULL,
      session_count INTEGER DEFAULT 0,
      sessions_json TEXT DEFAULT '[]',
      PRIMARY KEY (project_path, file_path)
    );

    CREATE TABLE IF NOT EXISTS imported_by (
      project_path TEXT NOT NULL,
      target_file TEXT NOT NULL,
      importers_count INTEGER DEFAULT 0,
      importers_json TEXT DEFAULT '[]',
      PRIMARY KEY (project_path, target_file)
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS fts_observations USING fts5(
      session_id UNINDEXED,
      project_path UNINDEXED,
      short_id UNINDEXED,
      title,
      summary,
      changes,
      contracts,
      fixes_and_risks,
      entities,
      files,
      tokenize = 'unicode61'
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS fts_messages USING fts5(
      session_id UNINDEXED,
      project_path UNINDEXED,
      short_id UNINDEXED,
      seq UNINDEXED,
      role UNINDEXED,
      text,
      tokenize = 'unicode61'
    );
  `);
}

function buildFtsQuery(rawQuery) {
  const tokens = String(rawQuery || "")
    .toLowerCase()
    .split(/[^a-zа-яё0-9_]+/i)
    .map(t => t.trim())
    .filter(t => t.length >= 2)
    .slice(0, 10);
  if (!tokens.length) return "";
  return tokens.map(t => `"${t}"*`).join(" OR ");
}

module.exports = {
  MEMORY_DB_FILE,
  openMemoryDb,
  ensureSchema,
  buildFtsQuery
};
