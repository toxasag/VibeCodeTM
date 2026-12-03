#!/usr/bin/env node
"use strict";

const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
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

    CREATE TABLE IF NOT EXISTS kg_nodes (
      project_path TEXT NOT NULL,
      node_id TEXT NOT NULL,
      node_type TEXT NOT NULL,
      label TEXT NOT NULL,
      meta_json TEXT DEFAULT '{}',
      origin TEXT DEFAULT 'auto',
      weight INTEGER DEFAULT 1,
      updated_at INTEGER DEFAULT 0,
      PRIMARY KEY (project_path, node_id)
    );
    CREATE INDEX IF NOT EXISTS idx_kgn_proj_type ON kg_nodes(project_path, node_type, weight DESC);
    CREATE INDEX IF NOT EXISTS idx_kgn_label ON kg_nodes(project_path, label);

    CREATE TABLE IF NOT EXISTS kg_edges (
      project_path TEXT NOT NULL,
      src_id TEXT NOT NULL,
      relation TEXT NOT NULL,
      dst_id TEXT NOT NULL,
      evidence TEXT DEFAULT '',
      origin TEXT DEFAULT 'auto',
      weight INTEGER DEFAULT 1,
      updated_at INTEGER DEFAULT 0,
      PRIMARY KEY (project_path, src_id, relation, dst_id)
    );
    CREATE INDEX IF NOT EXISTS idx_kge_src ON kg_edges(project_path, src_id);
    CREATE INDEX IF NOT EXISTS idx_kge_dst ON kg_edges(project_path, dst_id);
  `);
}

function safeJsonParseDb(str, fallback) {
  try {
    return str ? JSON.parse(str) : fallback;
  } catch {
    return fallback;
  }
}

function makeNodeId(type, rawKey) {
  const t = String(type || "entity").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "") || "entity";
  const raw = String(rawKey || "").trim();
  if (t === "file") {
    return `file:${raw.replace(/^\.?\//, "")}`;
  }
  if (t === "session") {
    return `session:${raw.slice(0, 16)}`;
  }
  if (t === "verify") {
    return `verify:${raw.replace(/[^a-zA-Z0-9_.:-]/g, "_").slice(0, 48)}`;
  }
  const h = crypto.createHash("sha1").update(`${t}:${raw.toLowerCase()}`).digest("hex").slice(0, 10);
  return `${t}:${h}`;
}

function upsertKgNode(db, { projectPath, nodeId, nodeType, label, meta = {}, origin = "auto", weightDelta = 1, updatedAt = Date.now() }) {
  if (!projectPath || !nodeId) return;
  db.prepare(`
    INSERT INTO kg_nodes(project_path, node_id, node_type, label, meta_json, origin, weight, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_path, node_id) DO UPDATE SET
      label = CASE WHEN length(excluded.label) > 0 THEN excluded.label ELSE kg_nodes.label END,
      meta_json = CASE WHEN excluded.meta_json != '{}' THEN excluded.meta_json ELSE kg_nodes.meta_json END,
      origin = CASE WHEN kg_nodes.origin IN ('manual', 'verifier') AND excluded.origin = 'auto' THEN kg_nodes.origin ELSE excluded.origin END,
      weight = kg_nodes.weight + ?,
      updated_at = MAX(kg_nodes.updated_at, excluded.updated_at)
  `).run(
    projectPath,
    nodeId,
    String(nodeType || "entity"),
    String(label || nodeId).slice(0, 320),
    JSON.stringify(meta || {}),
    String(origin || "auto"),
    Math.max(1, Number(weightDelta) || 1),
    Number(updatedAt) || Date.now(),
    Math.max(0, Number(weightDelta) || 1)
  );
}

function upsertKgEdge(db, { projectPath, srcId, relation, dstId, evidence = "", origin = "auto", weightDelta = 1, updatedAt = Date.now() }) {
  if (!projectPath || !srcId || !relation || !dstId) return;
  db.prepare(`
    INSERT INTO kg_edges(project_path, src_id, relation, dst_id, evidence, origin, weight, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_path, src_id, relation, dst_id) DO UPDATE SET
      evidence = CASE WHEN length(excluded.evidence) > 0 THEN excluded.evidence ELSE kg_edges.evidence END,
      origin = CASE WHEN kg_edges.origin IN ('manual', 'verifier') AND excluded.origin = 'auto' THEN kg_edges.origin ELSE excluded.origin END,
      weight = kg_edges.weight + ?,
      updated_at = MAX(kg_edges.updated_at, excluded.updated_at)
  `).run(
    projectPath,
    srcId,
    String(relation),
    dstId,
    String(evidence || "").slice(0, 400),
    String(origin || "auto"),
    Math.max(1, Number(weightDelta) || 1),
    Number(updatedAt) || Date.now(),
    Math.max(0, Number(weightDelta) || 1)
  );
}

function rebuildProjectKnowledgeGraph(db, projectPath) {
  if (!projectPath) return { nodes: 0, edges: 0 };
  const now = Date.now();

  // Preserve manual and verifier knowledge while refreshing auto-derived topology.
  db.prepare(`DELETE FROM kg_edges WHERE project_path = ? AND origin = 'auto'`).run(projectPath);
  db.prepare(`DELETE FROM kg_nodes WHERE project_path = ? AND origin = 'auto'`).run(projectPath);

  let nodesCount = 0;
  let edgesCount = 0;

  const insNode = db.prepare(`
    INSERT INTO kg_nodes(project_path, node_id, node_type, label, meta_json, origin, weight, updated_at)
    VALUES (?, ?, ?, ?, ?, 'auto', ?, ?)
    ON CONFLICT(project_path, node_id) DO UPDATE SET
      label = CASE WHEN length(excluded.label) > 0 THEN excluded.label ELSE kg_nodes.label END,
      meta_json = CASE WHEN excluded.meta_json != '{}' THEN excluded.meta_json ELSE kg_nodes.meta_json END,
      weight = kg_nodes.weight + excluded.weight,
      updated_at = MAX(kg_nodes.updated_at, excluded.updated_at)
  `);
  const insEdge = db.prepare(`
    INSERT INTO kg_edges(project_path, src_id, relation, dst_id, evidence, origin, weight, updated_at)
    VALUES (?, ?, ?, ?, ?, 'auto', 1, ?)
    ON CONFLICT(project_path, src_id, relation, dst_id) DO UPDATE SET
      evidence = CASE WHEN length(excluded.evidence) > 0 THEN excluded.evidence ELSE kg_edges.evidence END,
      weight = kg_edges.weight + 1,
      updated_at = MAX(kg_edges.updated_at, excluded.updated_at)
  `);

  const addNode = (id, type, label, meta, weight = 1, ts = now) => {
    insNode.run(projectPath, id, type, String(label || id).slice(0, 320), JSON.stringify(meta || {}), weight, ts);
    nodesCount++;
  };
  const addEdge = (src, rel, dst, evidence = "", ts = now) => {
    insEdge.run(projectPath, src, rel, dst, String(evidence || "").slice(0, 400), ts);
    edgesCount++;
  };

  // 1. Reverse imports (capped at 5000 edges per project for speed)
  const impRows = db.prepare(`SELECT target_file, importers_json FROM imported_by WHERE project_path = ?`).all(projectPath);
  let impEdges = 0;
  for (const row of impRows) {
    if (impEdges >= 5000) break;
    const dstId = makeNodeId("file", row.target_file);
    addNode(dstId, "file", row.target_file, {}, 1, now);
    const importers = safeJsonParseDb(row.importers_json, []);
    for (const imp of importers) {
      if (impEdges >= 5000) break;
      const srcId = makeNodeId("file", imp);
      addNode(srcId, "file", imp, {}, 1, now);
      addEdge(srcId, "imports", dstId, "static import", now);
      impEdges++;
    }
  }

  // 2. Sessions, touched files, fixes, errors, contracts
  const sessions = db.prepare(`
    SELECT sm.session_id, sm.short_id, sm.name, sm.status, sm.updated_at, sm.files_json, sm.errors_json,
           ss.title_short, ss.outcome, ss.freshness, ss.fixes_and_risks_json, ss.contracts_json, ss.entities_json
    FROM sessions_meta sm
    LEFT JOIN session_summaries ss ON ss.session_id = sm.session_id
    WHERE sm.project_path = ?
    ORDER BY sm.updated_at DESC
    LIMIT 300
  `).all(projectPath);

  for (const s of sessions) {
    const ts = Number(s.updated_at || now);
    const sessId = makeNodeId("session", s.short_id);
    const sessLabel = s.title_short || s.name || s.short_id;
    addNode(sessId, "session", sessLabel, {
      short_id: s.short_id,
      status: s.status || "",
      freshness: s.freshness || "",
      outcome: s.outcome || ""
    }, 1, ts);

    const files = safeJsonParseDb(s.files_json, []).slice(0, 40);
    const fileNodes = [];
    for (const f of files) {
      const fid = makeNodeId("file", f);
      addNode(fid, "file", f, {}, 1, ts);
      addEdge(fid, "touched_in", sessId, s.short_id, ts);
      fileNodes.push({ rel: String(f), base: path.basename(String(f)), id: fid });
    }

    const fixes = safeJsonParseDb(s.fixes_and_risks_json, []).slice(0, 10);
    for (const fx of fixes) {
      const fxText = String(fx || "").trim();
      if (!fxText) continue;
      const fxId = makeNodeId("fix", fxText);
      addNode(fxId, "fix", fxText, { session: s.short_id }, 1, ts);
      addEdge(fxId, "fixed_in", sessId, s.short_id, ts);
      const lowerFx = fxText.toLowerCase();
      let matched = 0;
      for (const fn of fileNodes) {
        if (lowerFx.includes(fn.rel.toLowerCase()) || lowerFx.includes(fn.base.toLowerCase())) {
          addEdge(fxId, "affects_file", fn.id, fxText.slice(0, 120), ts);
          matched++;
        }
      }
      if (matched === 0 && fileNodes.length > 0 && fileNodes.length <= 5) {
        for (const fn of fileNodes) {
          addEdge(fxId, "affects_file", fn.id, `session ${s.short_id}`, ts);
        }
      }
    }

    const errs = safeJsonParseDb(s.errors_json, []).slice(0, 10);
    for (const er of errs) {
      const erText = String(er || "").trim();
      if (!erText) continue;
      const erId = makeNodeId("error", erText);
      addNode(erId, "error", erText, { session: s.short_id }, 1, ts);
      addEdge(sessId, "failed_with", erId, s.short_id, ts);
      if (fileNodes.length > 0 && fileNodes.length <= 4) {
        for (const fn of fileNodes) {
          addEdge(erId, "affects_file", fn.id, `session ${s.short_id}`, ts);
        }
      }
    }

    const contracts = safeJsonParseDb(s.contracts_json, []).slice(0, 10);
    for (const ct of contracts) {
      const ctText = String(ct || "").trim();
      if (!ctText) continue;
      const ctId = makeNodeId("contract", ctText);
      addNode(ctId, "contract", ctText, { session: s.short_id }, 1, ts);
      addEdge(sessId, "defines_contract", ctId, s.short_id, ts);
    }
  }

  return { nodes: nodesCount, edges: edgesCount };
}

function edgePriority(edge) {
  let score = 0;
  if (edge.origin === "manual" || edge.origin === "verifier") score += 100;
  const rel = edge.relation;
  if (rel === "caused_by" || rel === "fixed_by" || rel === "failed_with") score += 60;
  else if (rel === "affects_file" || rel === "verified_by" || rel === "defines_contract") score += 45;
  else if (rel === "fixed_in" || rel === "touched_in") score += 25;
  else if (rel === "imports") score += 5;
  return score + Math.min(20, Number(edge.weight || 1));
}

function queryKnowledgeGraph(db, projectPath, { query = "", nodeType = "", depth = 2, limit = 25 } = {}) {
  const hasTable = db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='kg_nodes'`).get();
  if (!hasTable) {
    return { ok: true, empty: true, seedCount: 0, nodes: [], edges: [] };
  }

  const maxLimit = Math.max(1, Math.min(60, Number(limit) || 25));
  const hopDepth = Math.max(1, Math.min(2, Number(depth) || 2));
  const q = String(query || "").trim();
  const nt = String(nodeType || "").trim();

  let seeds = [];
  if (!q) {
    const sql = nt
      ? `SELECT * FROM kg_nodes WHERE project_path = ? AND node_type = ? ORDER BY weight DESC, updated_at DESC LIMIT ?`
      : `SELECT * FROM kg_nodes WHERE project_path = ? ORDER BY (CASE WHEN origin != 'auto' THEN 1 ELSE 0 END) DESC, weight DESC, updated_at DESC LIMIT ?`;
    seeds = nt
      ? db.prepare(sql).all(projectPath, nt, Math.min(10, maxLimit))
      : db.prepare(sql).all(projectPath, Math.min(10, maxLimit));
  } else {
    const pat = `%${q.toLowerCase()}%`;
    const filePat = `file:%${q.replace(/^\.?\//, "").toLowerCase()}%`;
    const sql = nt
      ? `SELECT * FROM kg_nodes WHERE project_path = ? AND node_type = ? AND (lower(label) LIKE ? OR lower(node_id) LIKE ?) ORDER BY (CASE WHEN lower(label) = lower(?) OR lower(node_id) = lower(?) THEN 1 ELSE 0 END) DESC, weight DESC, updated_at DESC LIMIT 10`
      : `SELECT * FROM kg_nodes WHERE project_path = ? AND (lower(label) LIKE ? OR lower(node_id) LIKE ? OR lower(node_id) LIKE ?) ORDER BY (CASE WHEN lower(label) = lower(?) OR lower(node_id) = lower(?) THEN 1 ELSE 0 END) DESC, (CASE WHEN node_type IN ('error','fix','verify','file') THEN 1 ELSE 0 END) DESC, weight DESC, updated_at DESC LIMIT 10`;
    seeds = nt
      ? db.prepare(sql).all(projectPath, nt, pat, pat, q, q)
      : db.prepare(sql).all(projectPath, pat, pat, filePat, q, q);
  }

  if (!seeds.length) {
    return { ok: true, empty: true, seedCount: 0, nodes: [], edges: [] };
  }

  const nodeMap = new Map();
  for (const n of seeds) nodeMap.set(n.node_id, n);
  const edgeMap = new Map();
  let frontier = seeds.map(n => n.node_id);

  const stmtOut = db.prepare(`SELECT * FROM kg_edges WHERE project_path = ? AND src_id = ? LIMIT 80`);
  const stmtIn = db.prepare(`SELECT * FROM kg_edges WHERE project_path = ? AND dst_id = ? LIMIT 80`);
  const stmtNode = db.prepare(`SELECT * FROM kg_nodes WHERE project_path = ? AND node_id = ?`);

  for (let hop = 0; hop < hopDepth && frontier.length > 0; hop++) {
    const nextIds = new Set();
    const hopEdges = [];
    for (const id of frontier) {
      hopEdges.push(...stmtOut.all(projectPath, id));
      hopEdges.push(...stmtIn.all(projectPath, id));
    }
    hopEdges.sort((a, b) => edgePriority(b) - edgePriority(a) || Number(b.updated_at || 0) - Number(a.updated_at || 0));

    for (const e of hopEdges.slice(0, maxLimit * 2)) {
      const ek = `${e.src_id}|${e.relation}|${e.dst_id}`;
      if (!edgeMap.has(ek)) edgeMap.set(ek, e);
      if (!nodeMap.has(e.src_id)) {
        const sn = stmtNode.get(projectPath, e.src_id);
        if (sn) {
          nodeMap.set(sn.node_id, sn);
          nextIds.add(sn.node_id);
        }
      }
      if (!nodeMap.has(e.dst_id)) {
        const dn = stmtNode.get(projectPath, e.dst_id);
        if (dn) {
          nodeMap.set(dn.node_id, dn);
          nextIds.add(dn.node_id);
        }
      }
    }
    frontier = [...nextIds].slice(0, 15);
  }

  const allEdges = [...edgeMap.values()]
    .sort((a, b) => edgePriority(b) - edgePriority(a) || Number(b.updated_at || 0) - Number(a.updated_at || 0))
    .slice(0, maxLimit);

  return {
    ok: true,
    empty: false,
    seedCount: seeds.length,
    seeds: seeds.map(n => n.node_id),
    nodes: [...nodeMap.values()],
    edges: allEdges
  };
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
  buildFtsQuery,
  makeNodeId,
  upsertKgNode,
  upsertKgEdge,
  rebuildProjectKnowledgeGraph,
  queryKnowledgeGraph
};
