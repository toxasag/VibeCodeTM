#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const readline = require("readline");
const { execFileSync } = require("child_process");
const {
  MEMORY_DB_FILE,
  openMemoryDb,
  buildFtsQuery,
  makeNodeId,
  upsertKgNode,
  upsertKgEdge,
  queryKnowledgeGraph
} = require("./memory-db.js");
const { verifyProjectChanges, formatVerifyReport } = require("./vtm-verify.js");

const PROJECTS_ROOT = "/home/vibecodetm/projects";

function fmtDate(ts) {
  if (!ts) return "—";
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return "—";
  const pad = n => String(n).padStart(2, "0");
  const msk = new Date(d.getTime() + 3 * 3600 * 1000);
  return `${msk.getUTCFullYear()}-${pad(msk.getUTCMonth() + 1)}-${pad(msk.getUTCDate())} ${pad(msk.getUTCHours())}:${pad(msk.getUTCMinutes())}`;
}

function safeJsonParse(str, fallback) {
  try {
    return str ? JSON.parse(str) : fallback;
  } catch {
    return fallback;
  }
}

function resolveProjectRoot(explicitPath) {
  const candidates = [];
  if (explicitPath && typeof explicitPath === "string" && explicitPath.trim()) {
    candidates.push(explicitPath.trim());
  }
  candidates.push(process.cwd());

  for (const raw of candidates) {
    let cur = path.resolve(raw);
    if (cur.includes("/worktrees/")) {
      try {
        const gitCommon = execFileSync("git", ["-C", cur, "rev-parse", "--git-common-dir"], {
          encoding: "utf8",
          timeout: 2000,
          stdio: ["ignore", "pipe", "ignore"]
        }).trim();
        if (gitCommon) {
          cur = path.dirname(path.resolve(cur, gitCommon));
        }
      } catch {}
    }

    if (cur.startsWith(PROJECTS_ROOT + path.sep)) {
      const rest = cur.slice(PROJECTS_ROOT.length + 1).split(path.sep).filter(Boolean);
      if (rest.length >= 1) {
        const root = path.join(PROJECTS_ROOT, rest[0]);
        if (fs.existsSync(root) && fs.statSync(root).isDirectory()) {
          return root;
        }
      }
    }
  }
  return null;
}

function freshnessBadge(freshness, note) {
  if (freshness === "has_newer_edits") return note ? `🟡 устарело (${note})` : "🟡 есть более свежие правки";
  if (freshness === "partial") return "⚪ частично/не завершено";
  if (freshness === "active") return "🟢 актуально";
  return "";
}

function handleMemorySearch(db, projectPath, args) {
  const query = String(args.query || "").trim();
  const limit = Math.max(1, Math.min(30, Number(args.limit) || 10));
  const scope = ["all", "summaries", "files", "messages"].includes(args.scope) ? args.scope : "all";

  if (!query) {
    // Return latest sessions for quick orientation
    const latest = db.prepare(`
      SELECT sm.session_id, sm.short_id, sm.name, sm.status, sm.updated_at, sm.files_count, sm.files_json,
             ss.title_short, ss.summary, ss.freshness, ss.superseded_note
      FROM sessions_meta sm
      LEFT JOIN session_summaries ss ON ss.session_id = sm.session_id
      WHERE sm.project_path = ?
      ORDER BY sm.updated_at DESC
      LIMIT ?
    `).all(projectPath, limit);

    if (!latest.length) return `Для проекта ${path.basename(projectPath)} пока нет записей в memory.db.`;
    const lines = [`Последние сессии проекта ${path.basename(projectPath)} (${latest.length}):`];
    for (const r of latest) {
      const title = r.title_short || r.name || r.short_id;
      const badge = freshnessBadge(r.freshness, r.superseded_note);
      const files = safeJsonParse(r.files_json, []).slice(0, 4);
      lines.push(`- [${r.short_id}] ${fmtDate(r.updated_at)} | ${r.status || "?"}${badge ? " | " + badge : ""} | ${title}`);
      if (r.summary) lines.push(`  Суть: ${r.summary.slice(0, 180).replace(/\s+/g, " ")}`);
      if (files.length) lines.push(`  Файлы (${r.files_count}): ${files.join(", ")}`);
    }
    lines.push(`\nДальше: вызови memory_timeline(session_id) или memory_details(session_ids=[...], file_path="...")`);
    return lines.join("\n");
  }

  const out = [`Результаты memory_search("${query}") в проекте ${path.basename(projectPath)}:`];
  const seenSessions = new Set();
  const ftsQ = buildFtsQuery(query);

  // 1. Search observations/summaries + sessions
  if (scope === "all" || scope === "summaries") {
    const sessRows = [];
    if (ftsQ) {
      try {
        const rows = db.prepare(`
          SELECT sm.session_id, sm.short_id, sm.name, sm.status, sm.updated_at, sm.files_count, sm.files_json,
                 ss.title_short, ss.summary, ss.freshness, ss.superseded_note, bm25(fts_observations) AS rank
          FROM fts_observations
          JOIN sessions_meta sm ON sm.session_id = fts_observations.session_id
          LEFT JOIN session_summaries ss ON ss.session_id = sm.session_id
          WHERE fts_observations MATCH ? AND fts_observations.project_path = ?
          ORDER BY rank ASC, sm.updated_at DESC
          LIMIT ?
        `).all(ftsQ, projectPath, limit);
        sessRows.push(...rows);
      } catch {}
    }

    if (sessRows.length < limit) {
      const likePat = `%${query.toLowerCase()}%`;
      const extra = db.prepare(`
        SELECT sm.session_id, sm.short_id, sm.name, sm.status, sm.updated_at, sm.files_count, sm.files_json,
               ss.title_short, ss.summary, ss.freshness, ss.superseded_note
        FROM sessions_meta sm
        LEFT JOIN session_summaries ss ON ss.session_id = sm.session_id
        WHERE sm.project_path = ?
          AND (
            lower(COALESCE(sm.name, '')) LIKE ?
            OR lower(COALESCE(sm.files_json, '')) LIKE ?
            OR lower(COALESCE(ss.title_short, '')) LIKE ?
            OR lower(COALESCE(ss.summary, '')) LIKE ?
            OR lower(COALESCE(ss.contracts_json, '')) LIKE ?
          )
        ORDER BY sm.updated_at DESC
        LIMIT ?
      `).all(projectPath, likePat, likePat, likePat, likePat, likePat, limit);
      for (const r of extra) {
        if (!sessRows.some(x => x.session_id === r.session_id)) sessRows.push(r);
      }
    }

    if (sessRows.length) {
      out.push(`\n### Сессии и наблюдения (${Math.min(sessRows.length, limit)}):`);
      for (const r of sessRows.slice(0, limit)) {
        seenSessions.add(r.session_id);
        const title = r.title_short || r.name || r.short_id;
        const badge = freshnessBadge(r.freshness, r.superseded_note);
        const files = safeJsonParse(r.files_json, []).slice(0, 5);
        out.push(`- [${r.short_id}] ${fmtDate(r.updated_at)} | ${r.status || "?"}${badge ? " | " + badge : ""} | ${title}`);
        if (r.summary) out.push(`  Суть: ${r.summary.slice(0, 200).replace(/\s+/g, " ")}`);
        if (files.length) out.push(`  Файлы (${r.files_count}): ${files.join(", ")}`);
      }
    }
  }

  // 2. Search file_history & imported_by
  if (scope === "all" || scope === "files") {
    const likePat = `%${query.toLowerCase()}%`;
    const tokens = query.toLowerCase().split(/\s+/).filter(t => t.length >= 3).slice(0, 4);
    const fileMap = new Map();

    const addFileRows = (rows, type) => {
      for (const r of rows) {
        const key = r.file_path || r.target_file;
        if (!fileMap.has(key)) fileMap.set(key, { file: key, sessionsCount: 0, importersCount: 0, sessions: [], importers: [] });
        const entry = fileMap.get(key);
        if (type === "hist") {
          entry.sessionsCount = r.session_count;
          entry.sessions = safeJsonParse(r.sessions_json, []);
        } else {
          entry.importersCount = r.importers_count;
          entry.importers = safeJsonParse(r.importers_json, []);
        }
      }
    };

    addFileRows(
      db.prepare(`SELECT file_path, session_count, sessions_json FROM file_history WHERE project_path = ? AND lower(file_path) LIKE ? ORDER BY session_count DESC LIMIT 10`).all(projectPath, likePat),
      "hist"
    );
    addFileRows(
      db.prepare(`SELECT target_file, importers_count, importers_json FROM imported_by WHERE project_path = ? AND lower(target_file) LIKE ? ORDER BY importers_count DESC LIMIT 10`).all(projectPath, likePat),
      "imp"
    );
    if (fileMap.size === 0 && tokens.length > 0) {
      for (const tok of tokens) {
        const tp = `%${tok}%`;
        addFileRows(
          db.prepare(`SELECT file_path, session_count, sessions_json FROM file_history WHERE project_path = ? AND lower(file_path) LIKE ? ORDER BY session_count DESC LIMIT 5`).all(projectPath, tp),
          "hist"
        );
        addFileRows(
          db.prepare(`SELECT target_file, importers_count, importers_json FROM imported_by WHERE project_path = ? AND lower(target_file) LIKE ? ORDER BY importers_count DESC LIMIT 5`).all(projectPath, tp),
          "imp"
        );
      }
    }

    if (fileMap.size > 0) {
      out.push(`\n### Файлы и связи (${Math.min(fileMap.size, limit)}):`);
      for (const item of [...fileMap.values()].slice(0, limit)) {
        const sPreview = item.sessions.slice(0, 4).map(s => `${s.id}(${s.title})`).join(", ");
        const iPreview = item.importers.slice(0, 4).join(", ");
        out.push(`- ${item.file} | правок в сессиях: ${item.sessionsCount} | импортёров: ${item.importersCount}`);
        if (sPreview) out.push(`  Меняли: ${sPreview}`);
        if (iPreview) out.push(`  Импортируют: ${iPreview}`);
      }
    }
  }

  // 3. Search full-text messages
  if (scope === "messages" || (scope === "all" && seenSessions.size < limit)) {
    let msgHits = [];
    if (ftsQ) {
      try {
        msgHits = db.prepare(`
          SELECT session_id, short_id, seq, role, snippet(fts_messages, 5, '[', ']', '…', 18) AS snip
          FROM fts_messages
          WHERE fts_messages MATCH ? AND fts_messages.project_path = ?
          ORDER BY bm25(fts_messages) ASC
          LIMIT ?
        `).all(ftsQ, projectPath, limit * 2);
      } catch {}
    }
    if (!msgHits.length) {
      const likePat = `%${query.toLowerCase()}%`;
      msgHits = db.prepare(`
        SELECT session_id, short_id, seq, role, substr(text, 1, 160) AS snip
        FROM session_messages
        WHERE project_path = ? AND lower(text) LIKE ?
        ORDER BY id DESC
        LIMIT ?
      `).all(projectPath, likePat, limit);
    }

    const filteredHits = [];
    const perSess = new Map();
    for (const h of msgHits) {
      const c = perSess.get(h.session_id) || 0;
      if (c >= 2) continue;
      perSess.set(h.session_id, c + 1);
      filteredHits.push(h);
      if (filteredHits.length >= limit) break;
    }

    if (filteredHits.length) {
      out.push(`\n### Совпадения в репликах (${filteredHits.length}):`);
      for (const h of filteredHits) {
        out.push(`- [${h.short_id}] seq=${h.seq} (${h.role}): ${String(h.snip || "").replace(/\s+/g, " ").trim()}`);
      }
    }
  }

  if (out.length === 1) {
    return `Ничего не найдено по запросу "${query}" в проекте ${path.basename(projectPath)}.`;
  }
  out.push(`\nСледующий шаг: вызови memory_timeline(session_id) или memory_details(session_ids=[...], file_path="...")`);
  return out.join("\n");
}

function findSessionRow(db, projectPath, sid) {
  const clean = String(sid || "").trim();
  if (!clean) return null;
  return db.prepare(`
    SELECT sm.*, ss.title_short, ss.summary, ss.freshness, ss.superseded_note
    FROM sessions_meta sm
    LEFT JOIN session_summaries ss ON ss.session_id = sm.session_id
    WHERE sm.project_path = ? AND (sm.session_id = ? OR sm.short_id = ? OR sm.session_id LIKE ?)
    LIMIT 1
  `).get(projectPath, clean, clean, `${clean}%`);
}

function handleMemoryTimeline(db, projectPath, args) {
  const sess = findSessionRow(db, projectPath, args.session_id);
  if (!sess) {
    return `Сессия "${args.session_id || ""}" не найдена в проекте ${path.basename(projectPath)}.`;
  }

  const allProjSess = db.prepare(`
    SELECT sm.session_id, sm.short_id, sm.name, sm.status, sm.updated_at,
           ss.title_short, ss.freshness
    FROM sessions_meta sm
    LEFT JOIN session_summaries ss ON ss.session_id = sm.session_id
    WHERE sm.project_path = ?
    ORDER BY sm.updated_at ASC
  `).all(projectPath);

  const curIdx = allProjSess.findIndex(x => x.session_id === sess.session_id);
  const start = Math.max(0, curIdx - 3);
  const end = Math.min(allProjSess.length, curIdx + 4);
  const neighbors = allProjSess.slice(start, end);

  const lines = [
    `Таймлайн для сессии [${sess.short_id}] (${sess.title_short || sess.name || sess.short_id})`,
    `Обновлена: ${fmtDate(sess.updated_at)} | Статус: ${sess.status || "?"}${sess.freshness ? " | " + freshnessBadge(sess.freshness, sess.superseded_note) : ""}`,
    ``,
    `### Хронология соседних сессий в ${path.basename(projectPath)}:`
  ];
  for (const n of neighbors) {
    const marker = n.session_id === sess.session_id ? "👉 " : "   ";
    lines.push(`${marker}[${n.short_id}] ${fmtDate(n.updated_at)} | ${n.status || "?"} | ${n.title_short || n.name || n.short_id}`);
  }

  const msgs = db.prepare(`
    SELECT seq, role, ts, text
    FROM session_messages
    WHERE session_id = ? AND project_path = ?
    ORDER BY seq ASC
  `).all(sess.session_id, projectPath);

  lines.push(``, `### Лента сообщений сессии [${sess.short_id}] (всего: ${msgs.length}):`);
  let windowMsgs = msgs;
  if (args.around_seq != null && Number.isFinite(Number(args.around_seq))) {
    const targetSeq = Number(args.around_seq);
    const before = Math.max(1, Math.min(20, Number(args.before) || 4));
    const after = Math.max(1, Math.min(20, Number(args.after) || 6));
    windowMsgs = msgs.filter(m => m.seq >= targetSeq - before && m.seq <= targetSeq + after);
  } else if (msgs.length > 20) {
    windowMsgs = [...msgs.slice(0, 6), null, ...msgs.slice(-12)];
  }

  for (const m of windowMsgs) {
    if (!m) {
      lines.push(`  ... пропущены промежуточные сообщения (используй around_seq или memory_details) ...`);
      continue;
    }
    const preview = m.text.replace(/\s+/g, " ").trim().slice(0, 170);
    lines.push(`- seq=${m.seq} (${fmtDate(m.ts)}) ${m.role}: ${preview}${m.text.length > 170 ? "…" : ""}`);
  }
  lines.push(`\nСледующий шаг: вызови memory_details(session_ids=["${sess.short_id}"], msg_from_seq=..., msg_limit=10)`);
  return lines.join("\n");
}

function handleMemoryDetails(db, projectPath, args) {
  const sessionIds = Array.isArray(args.session_ids)
    ? args.session_ids.slice(0, 5)
    : (args.session_id ? [args.session_id] : []);
  const filePath = typeof args.file_path === "string" ? args.file_path.trim() : "";
  const msgFromSeq = Math.max(0, Number(args.msg_from_seq) || 0);
  const msgLimit = Math.max(0, Math.min(25, args.msg_limit == null ? 8 : Number(args.msg_limit)));

  const out = [];

  for (const sid of sessionIds) {
    const row = db.prepare(`
      SELECT sm.*, ss.title_short, ss.summary, ss.changes_json, ss.contracts_json,
             ss.fixes_and_risks_json, ss.entities_json, ss.outcome, ss.freshness,
             ss.superseded_by_json, ss.superseded_note, ss.model_used, ss.summarized_at
      FROM sessions_meta sm
      LEFT JOIN session_summaries ss ON ss.session_id = sm.session_id
      WHERE sm.project_path = ? AND (sm.session_id = ? OR sm.short_id = ? OR sm.session_id LIKE ?)
      LIMIT 1
    `).get(projectPath, String(sid).trim(), String(sid).trim(), `${String(sid).trim()}%`);

    if (!row) {
      out.push(`### Сессия ${sid}: не найдена в проекте ${path.basename(projectPath)}`);
      continue;
    }

    const files = safeJsonParse(row.files_json, []);
    const applied = safeJsonParse(row.applied_json, []);
    const errors = safeJsonParse(row.errors_json, []);
    const changes = safeJsonParse(row.changes_json, []);
    const contracts = safeJsonParse(row.contracts_json, []);
    const fixes = safeJsonParse(row.fixes_and_risks_json, []);
    const entities = safeJsonParse(row.entities_json, []);

    out.push(`## Сессия [${row.short_id}] — ${row.title_short || row.name || row.short_id}`);
    out.push(`- Полный ID: \`${row.session_id}\``);
    out.push(`- Дата: ${fmtDate(row.created_at)} -> ${fmtDate(row.updated_at)} | Статус: ${row.status || "?"} | Ветка: \`${row.work_branch || "—"}\``);
    if (row.freshness) out.push(`- Актуальность: ${freshnessBadge(row.freshness, row.superseded_note)}`);
    if (applied.length) {
      const tailApp = applied.slice(-8).map(a => `${a.base}@${a.commit || "?"} (${a.files}ф)`).join("; ");
      out.push(`- Вмержено (${applied.length}x): ${applied.length > 8 ? `… +${applied.length - 8} ранее; ` : ""}${tailApp}`);
    }
    if (errors.length) out.push(`- Системные ошибки: ${errors.join(" | ")}`);

    if (row.summary) {
      out.push(`- AI-резюме (${row.model_used || "llm"}): ${row.summary}`);
      if (changes.length) out.push(`- Что изменено:\n  ${changes.map(c => `* ${c}`).join("\n  ")}`);
      if (contracts.length) out.push(`- Контракты/API/БД:\n  ${contracts.map(c => `* ${c}`).join("\n  ")}`);
      if (fixes.length) out.push(`- Фиксы и риски:\n  ${fixes.map(c => `* ${c}`).join("\n  ")}`);
      if (entities.length) out.push(`- Сущности: ${entities.join(", ")}`);
    } else {
      out.push(`- AI-резюме: ещё не сгенерировано (смотри сообщения ниже)`);
    }

    if (files.length) {
      out.push(`- Затронутые файлы (${files.length}): ${files.slice(0, 50).join(", ")}${files.length > 50 ? ` ... +${files.length - 50}` : ""}`);
    }

    if (msgLimit > 0) {
      const msgs = db.prepare(`
        SELECT seq, role, ts, text
        FROM session_messages
        WHERE session_id = ? AND project_path = ? AND seq >= ?
        ORDER BY seq ASC
        LIMIT ?
      `).all(row.session_id, projectPath, msgFromSeq, msgLimit);
      if (msgs.length) {
        out.push(`\n### Сообщения (с seq=${msgFromSeq}, показано ${msgs.length} из ${row.msg_count}):`);
        for (const m of msgs) {
          out.push(`**[seq=${m.seq}] ${m.role} (${fmtDate(m.ts)})**:\n${m.text.slice(0, 2000)}${m.text.length > 2000 ? "\n...[обрезано]" : ""}\n`);
        }
      }
    }
  }

  if (filePath) {
    const pat = `%${filePath.toLowerCase()}%`;
    const histRows = db.prepare(`
      SELECT file_path, session_count, sessions_json
      FROM file_history
      WHERE project_path = ? AND lower(file_path) LIKE ?
      ORDER BY CASE WHEN lower(file_path) = ? THEN 0 ELSE 1 END, session_count DESC
      LIMIT 5
    `).all(projectPath, pat, filePath.toLowerCase());

    const impRows = db.prepare(`
      SELECT target_file, importers_count, importers_json
      FROM imported_by
      WHERE project_path = ? AND lower(target_file) LIKE ?
      ORDER BY CASE WHEN lower(target_file) = ? THEN 0 ELSE 1 END, importers_count DESC
      LIMIT 5
    `).all(projectPath, pat, filePath.toLowerCase());

    out.push(`## Карта файла "${filePath}" в проекте ${path.basename(projectPath)}:`);
    if (histRows.length) {
      for (const h of histRows) {
        const sArr = safeJsonParse(h.sessions_json, []);
        out.push(`- FILE_HISTORY \`${h.file_path}\` (${h.session_count} сессий): ${sArr.slice(0, 10).map(x => `[${x.id}] ${x.title}`).join("; ")}`);
      }
    } else {
      out.push(`- FILE_HISTORY: изменений этого файла в прошлых сессиях не зафиксировано.`);
    }

    if (impRows.length) {
      for (const imp of impRows) {
        const iArr = safeJsonParse(imp.importers_json, []);
        out.push(`- IMPORTED_BY \`${imp.target_file}\` (${imp.importers_count} файлов его импортируют):\n  ${iArr.slice(0, 30).join(", ")}${iArr.length > 30 ? ` ... +${iArr.length - 30}` : ""}`);
      }
    } else {
      out.push(`- IMPORTED_BY: статических импортёров в индексе не найдено (дополнительно проверь grep/codegraph).`);
    }
  }

  if (!out.length) {
    return `Укажи session_ids и/или file_path.`;
  }
  return out.join("\n");
}

function handleMemoryGraphQuery(db, projectPath, args) {
  const query = String(args.query || "").trim();
  const nodeType = String(args.node_type || "").trim();
  const depth = Math.max(1, Math.min(2, Number(args.depth) || 2));
  const limit = Math.max(1, Math.min(50, Number(args.limit) || 25));

  const res = queryKnowledgeGraph(db, projectPath, { query, nodeType, depth, limit });
  if (!res || res.empty) {
    return `В Knowledge Graph проекта ${path.basename(projectPath)} ничего не найдено по запросу "${query}".`;
  }

  const nodeById = new Map(res.nodes.map(n => [n.node_id, n]));
  const lines = [
    `Knowledge Graph проекта ${path.basename(projectPath)} (стартовых узлов: ${res.seedCount}, узлов: ${res.nodes.length}, связей: ${res.edges.length}):`
  ];

  const byRel = new Map();
  for (const e of res.edges) {
    if (!byRel.has(e.relation)) byRel.set(e.relation, []);
    byRel.get(e.relation).push(e);
  }

  const order = ["failed_with", "caused_by", "fixed_by", "affects_file", "verified_by", "defines_contract", "fixed_in", "touched_in", "imports", "relates_to"];
  const rels = [...byRel.keys()].sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  for (const rel of rels) {
    lines.push(`\n### Связи: ${rel}`);
    for (const e of byRel.get(rel).slice(0, 15)) {
      const src = nodeById.get(e.src_id);
      const dst = nodeById.get(e.dst_id);
      const srcLabel = src ? `[${src.node_type}] ${src.label}` : e.src_id;
      const dstLabel = dst ? `[${dst.node_type}] ${dst.label}` : e.dst_id;
      const tag = e.origin && e.origin !== "auto" ? ` (${e.origin})` : "";
      const ev = e.evidence ? ` — ${e.evidence}` : "";
      lines.push(`- ${srcLabel} -> ${dstLabel}${tag}${ev}`);
    }
  }

  return lines.join("\n");
}

function handleMemoryGraphRecord(db, projectPath, args) {
  const srcType = String(args.src_type || "error").trim().toLowerCase();
  const srcLabel = String(args.src_label || "").trim();
  const relation = String(args.relation || "relates_to").trim().toLowerCase();
  const dstType = String(args.dst_type || "file").trim().toLowerCase();
  const dstLabel = String(args.dst_label || "").trim();
  const evidence = String(args.evidence || "").trim();

  if (!srcLabel || !dstLabel) {
    return "Ошибка: нужны непустые src_label и dst_label.";
  }

  const now = Date.now();
  const srcId = makeNodeId(srcType, srcLabel);
  const dstId = makeNodeId(dstType, dstLabel);

  const tx = db.transaction(() => {
    upsertKgNode(db, { projectPath, nodeId: srcId, nodeType: srcType, label: srcLabel, origin: "manual", weightDelta: 1, updatedAt: now });
    upsertKgNode(db, { projectPath, nodeId: dstId, nodeType: dstType, label: dstLabel, origin: "manual", weightDelta: 1, updatedAt: now });
    upsertKgEdge(db, { projectPath, srcId, relation, dstId, evidence, origin: "manual", weightDelta: 1, updatedAt: now });
  });
  tx();

  return `Записано в Knowledge Graph (${path.basename(projectPath)}):\n- [${srcType}] ${srcLabel} --(${relation})--> [${dstType}] ${dstLabel}${evidence ? `\n- Обоснование: ${evidence}` : ""}`;
}

const TOOLS = [
  {
    name: "memory_search",
    description:
      "Step 1 (Progressive Disclosure): fast FTS5/entity search across the CURRENT project's VibeCodeTM session summaries, touched files (FILE_HISTORY), reverse imports (IMPORTED_BY), and transcripts. Strictly isolated to the current project. Always call this first before reading large .vibecodetm-memory/*.md files.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Keywords, feature name, API route, error text, or file path. Leave empty to list recent sessions."
        },
        limit: {
          type: "number",
          description: "Max results per section (default 10, max 30)."
        },
        scope: {
          type: "string",
          enum: ["all", "summaries", "files", "messages"],
          description: "Narrow search scope if needed."
        },
        project_path: {
          type: "string",
          description: "Optional project or worktree path; defaults to current working directory."
        }
      }
    }
  },
  {
    name: "memory_timeline",
    description:
      "Step 2: view chronological context around a specific session — neighboring sessions before/after it in the same project, plus a compact message index with seq numbers to pick which messages to expand.",
    inputSchema: {
      type: "object",
      required: ["session_id"],
      properties: {
        session_id: { type: "string", description: "Session ID or 8-char short ID (e.g. '2ef4f5ae')." },
        around_seq: { type: "number", description: "Optional message seq to center the window around." },
        before: { type: "number", description: "Messages before around_seq (default 4)." },
        after: { type: "number", description: "Messages after around_seq (default 6)." },
        project_path: { type: "string", description: "Optional project or worktree path." }
      }
    }
  },
  {
    name: "memory_details",
    description:
      "Step 3: fetch full structured AI observations, changed contracts/APIs, fixes, touched files, full transcript slice by seq, and complete FILE_HISTORY + IMPORTED_BY map for specific session IDs and/or file_path.",
    inputSchema: {
      type: "object",
      properties: {
        session_ids: {
          type: "array",
          items: { type: "string" },
          description: "1-5 session IDs or 8-char short IDs from memory_search."
        },
        file_path: {
          type: "string",
          description: "Optional file path or substring to inspect full FILE_HISTORY and IMPORTED_BY."
        },
        msg_from_seq: { type: "number", description: "Start message seq (default 0)." },
        msg_limit: { type: "number", description: "Max messages per session to include (default 8, max 25; 0 to skip messages)." },
        project_path: { type: "string", description: "Optional project or worktree path." }
      }
    }
  },
  {
    name: "memory_graph_query",
    description:
      "Query the project's Knowledge Graph (kg_nodes / kg_edges) to inspect past errors, verified fixes, contracts, verification history, and file import dependencies (blast radius) before editing.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "File path, module name, error keyword, or topic. Leave empty for top weighted nodes."
        },
        node_type: {
          type: "string",
          enum: ["file", "session", "fix", "error", "contract", "verify", "entity"],
          description: "Optional filter by node type."
        },
        depth: { type: "number", description: "BFS hop depth (1 or 2, default 2)." },
        limit: { type: "number", description: "Max edges returned (default 25, max 50)." },
        project_path: { type: "string", description: "Optional project or worktree path." }
      }
    }
  },
  {
    name: "memory_graph_record",
    description:
      "Record a verified knowledge link (e.g. error -> fixed_by -> fix, fix -> affects_file -> file, or contract) into the project's persistent Knowledge Graph so future sessions remember it.",
    inputSchema: {
      type: "object",
      required: ["src_type", "src_label", "relation", "dst_type", "dst_label"],
      properties: {
        src_type: { type: "string", enum: ["file", "error", "fix", "contract", "entity", "session"] },
        src_label: { type: "string", description: "Source node name (e.g. file relative path or error summary)." },
        relation: {
          type: "string",
          enum: ["caused_by", "fixed_by", "affects_file", "defines_contract", "failed_with", "relates_to"]
        },
        dst_type: { type: "string", enum: ["file", "error", "fix", "contract", "entity", "session"] },
        dst_label: { type: "string", description: "Target node name." },
        evidence: { type: "string", description: "Short proof/command/commit note." },
        project_path: { type: "string", description: "Optional project or worktree path." }
      }
    }
  },
  {
    name: "verify_changes",
    description:
      "Run two-stage automated verification (vtm-verify) on uncommitted/staged changes: Stage 1 deterministic syntax/secret/conflict/test-weakening checks + Knowledge Graph blast-radius; Stage 2 Agentic Eval review via gemini-api; records verdict in Knowledge Graph.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string", description: "Working directory or worktree path (defaults to current working directory)." },
        base_ref: { type: "string", description: "Optional git ref to diff against (defaults to HEAD)." },
        use_llm: { type: "boolean", description: "Run Stage 2 Agentic Eval via gemini-api (default true)." },
        model: { type: "string", description: "Model for Agentic Eval (default gemini-3.5-flash-lite)." },
        project_path: { type: "string", description: "Optional project root path." }
      }
    }
  }
];

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function handleMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  const { id, method, params } = msg;

  // Notifications have no id
  if (id === undefined || id === null) return;

  try {
    if (method === "initialize") {
      return send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: (params && params.protocolVersion) || "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "vibecodetm-memory", version: "1.1.0" }
        }
      });
    }

    if (method === "ping") {
      return send({ jsonrpc: "2.0", id, result: {} });
    }

    if (method === "tools/list") {
      return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    }

    if (method === "tools/call") {
      const toolName = params && params.name;
      const args = (params && params.arguments) || {};
      const projectPath = resolveProjectRoot(args.project_path || args.cwd);

      if (toolName === "verify_changes") {
        const report = verifyProjectChanges({
          cwd: args.cwd || process.cwd(),
          baseRef: args.base_ref || "",
          useLlm: args.use_llm !== false,
          model: args.model || "gemini-3.5-flash-lite",
          record: Boolean(projectPath),
          projectPath
        });
        return send({
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: formatVerifyReport(report) }] }
        });
      }

      if (!projectPath) {
        return send({
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [{
              type: "text",
              text: `Не удалось определить проект внутри ${PROJECTS_ROOT} (cwd=${process.cwd()}). Передай project_path или запускай в каталоге проекта.`
            }]
          }
        });
      }

      if (!fs.existsSync(MEMORY_DB_FILE) && toolName !== "memory_graph_record") {
        return send({
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [{ type: "text", text: `База памяти ${MEMORY_DB_FILE} ещё не создана.` }]
          }
        });
      }

      const needsWrite = toolName === "memory_graph_record";
      const db = openMemoryDb({ readonly: !needsWrite });
      try {
        let text = "";
        if (toolName === "memory_search") {
          text = handleMemorySearch(db, projectPath, args);
        } else if (toolName === "memory_timeline") {
          text = handleMemoryTimeline(db, projectPath, args);
        } else if (toolName === "memory_details") {
          text = handleMemoryDetails(db, projectPath, args);
        } else if (toolName === "memory_graph_query") {
          text = handleMemoryGraphQuery(db, projectPath, args);
        } else if (toolName === "memory_graph_record") {
          text = handleMemoryGraphRecord(db, projectPath, args);
        } else {
          return send({
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Unknown tool: ${toolName}` }
          });
        }
        return send({
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text }] }
        });
      } finally {
        try { db.close(); } catch {}
      }
    }

    return send({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` }
    });
  } catch (err) {
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        isError: true,
        content: [{ type: "text", text: `Ошибка vibecodetm-memory: ${err.message}` }]
      }
    });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("Content-Length:")) return;
  try {
    const msg = JSON.parse(trimmed);
    handleMessage(msg);
  } catch {}
});
