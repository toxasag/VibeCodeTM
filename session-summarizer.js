#!/usr/bin/env node
"use strict";

const fs = require("fs");
const http = require("http");
const https = require("https");
const path = require("path");
const { spawn } = require("child_process");
const { openMemoryDb } = require("./memory-db.js");

const AGY_BIN = fs.existsSync("/opt/vibecodetm-engines/bin/agy") ? "/opt/vibecodetm-engines/bin/agy" : "agy";
const LOCK_FILE = "/tmp/vibecodetm-summarizer.lock";
const BRIDGE_URL = process.env.VTM_BRIDGE_URL || "http://127.0.0.1:4835/v1/messages";
const BRIDGE_MODELS = ["claude-sonnet-4-5", "claude-opus-4-5"];
const AGY_FALLBACK_MODELS = ["Gemini Carbon (Low)", "Gemini Helium (Low)", "Gemini Hydrogen (Low)"];
const FAIL_COOLDOWN_MS = 15 * 60 * 1000;
const failedCooldowns = new Map();

let inMemoryRunning = false;

function acquireLock() {
  try {
    if (fs.existsSync(LOCK_FILE)) {
      const pid = parseInt(fs.readFileSync(LOCK_FILE, "utf8").trim(), 10);
      if (pid && !Number.isNaN(pid)) {
        try {
          process.kill(pid, 0);
          return false;
        } catch {
          // Stale lock
        }
      }
    }
    fs.writeFileSync(LOCK_FILE, String(process.pid), { mode: 0o644 });
    return true;
  } catch {
    return false;
  }
}

function releaseLock() {
  try {
    if (fs.existsSync(LOCK_FILE)) {
      const pid = parseInt(fs.readFileSync(LOCK_FILE, "utf8").trim(), 10);
      if (pid === process.pid) fs.unlinkSync(LOCK_FILE);
    }
  } catch {}
}

function safeJson(str, fallback) {
  try {
    return str ? JSON.parse(str) : fallback;
  } catch {
    return fallback;
  }
}

function fmtDate(ts) {
  if (!ts) return "—";
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return "—";
  const pad = n => String(n).padStart(2, "0");
  const msk = new Date(d.getTime() + 3 * 3600 * 1000);
  return `${msk.getUTCFullYear()}-${pad(msk.getUTCMonth() + 1)}-${pad(msk.getUTCDate())} ${pad(msk.getUTCHours())}:${pad(msk.getUTCMinutes())}`;
}

function invokeBridgePrompt(promptText, model, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(BRIDGE_URL);
    } catch (e) {
      return reject(new Error(`invalid BRIDGE_URL: ${BRIDGE_URL}`));
    }
    const payload = JSON.stringify({
      model,
      max_tokens: 1800,
      stream: false,
      messages: [{ role: "user", content: promptText }],
    });
    const headers = {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(payload),
    };
    if (process.env.ANTHROPIC_API_KEY) {
      headers["x-api-key"] = process.env.ANTHROPIC_API_KEY;
    }
    const client = parsedUrl.protocol === "https:" ? https : http;
    const req = client.request(
      {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (parsedUrl.protocol === "https:" ? 443 : 80),
        path: parsedUrl.pathname + (parsedUrl.search || ""),
        method: "POST",
        headers,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          if (res.statusCode < 200 || res.statusCode >= 300) {
            return reject(new Error(`bridge HTTP ${res.statusCode} (${model}): ${raw.slice(0, 180)}`));
          }
          try {
            const data = JSON.parse(raw);
            const text = Array.isArray(data.content)
              ? data.content.filter((b) => b && b.type === "text" && b.text).map((b) => b.text).join("\n").trim()
              : "";
            if (!text) return reject(new Error(`bridge empty response (${model})`));
            return resolve(text);
          } catch (e) {
            return reject(new Error(`bridge bad JSON (${model}): ${e.message}`));
          }
        });
      }
    );
    req.on("timeout", () => {
      req.destroy(new Error(`bridge timeout after ${Math.round(timeoutMs / 1000)}s (${model})`));
    });
    req.on("error", (err) => reject(err));
    req.write(payload);
    req.end();
  });
}

function invokeAgyPrompt(promptText, model, timeoutMs = 55000) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      AGY_BIN,
      ["--model", model, "--disable-slash-commands", "--output-format", "stream-json"],
      {
        cwd: "/tmp",
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
        env: { ...process.env, HOME: "/home/vibecodetm", AGY_CLI_DISABLE_AUTO_UPDATE: "true" }
      }
    );

    let ndjsonBuf = "";
    let streamedText = "";
    let finalResponse = "";
    let stderr = "";
    let settled = false;

    const killGroup = () => {
      if (child.pid) {
        try { process.kill(-child.pid, "SIGKILL"); } catch {
          try { child.kill("SIGKILL"); } catch {}
        }
      }
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killGroup();
      reject(new Error(`timeout after ${Math.round(timeoutMs / 1000)}s (${model})`));
    }, timeoutMs);

    const parseLine = (line) => {
      const t = line.trim();
      if (!t) return;
      try {
        const ev = JSON.parse(t);
        if (ev.step_update && ev.step_update.step_type === "agent_response" && typeof ev.step_update.text_delta === "string") {
          streamedText += ev.step_update.text_delta;
        } else if (ev.event === "result" && ev.result && typeof ev.result.response === "string") {
          finalResponse = ev.result.response;
        }
      } catch {}
    };

    child.stdout.on("data", (chunk) => {
      const s = chunk.toString("utf8");
      ndjsonBuf += s;
      let idx;
      while ((idx = ndjsonBuf.indexOf("\n")) !== -1) {
        parseLine(ndjsonBuf.slice(0, idx));
        ndjsonBuf = ndjsonBuf.slice(idx + 1);
      }
    });

    child.stderr.on("data", (chunk) => {
      if (stderr.length < 16384) stderr += chunk.toString("utf8");
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ndjsonBuf.trim()) parseLine(ndjsonBuf);
      const text = (finalResponse || streamedText).trim();
      if (code === 0 && text) return resolve(text);
      reject(new Error(`exit ${code}: ${(stderr || text).slice(0, 220)}`));
    });

    child.stdin.write(promptText);
    child.stdin.end();
  });
}

function extractJsonObject(raw) {
  let s = String(raw || "").trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const first = s.indexOf("{");
  const last = s.lastIndexOf("}");
  if (first === -1 || last <= first) {
    throw new Error("no JSON object found in model output");
  }
  return JSON.parse(s.slice(first, last + 1));
}

function buildTranscriptSnippet(msgs) {
  if (!msgs.length) return "(сообщений нет)";
  const formatted = msgs.map(m => `[seq=${m.seq} | ${m.role} | ${fmtDate(m.ts)}]\n${m.text.slice(0, 1800)}`);
  const full = formatted.join("\n\n");
  if (full.length <= 16000) return full;

  const head = [];
  let headLen = 0;
  for (const block of formatted) {
    if (headLen + block.length > 5500) break;
    head.push(block);
    headLen += block.length + 2;
  }

  const tail = [];
  let tailLen = 0;
  for (let i = formatted.length - 1; i >= head.length; i--) {
    if (tailLen + formatted[i].length > 9500) break;
    tail.unshift(formatted[i]);
    tailLen += formatted[i].length + 2;
  }

  return `${head.join("\n\n")}\n\n... [пропущена середина диалога: ${msgs.length - head.length - tail.length} реплик] ...\n\n${tail.join("\n\n")}`;
}

function buildSummarizerPrompt(sess, msgs) {
  const files = safeJson(sess.files_json, []).slice(0, 40);
  const applied = safeJson(sess.applied_json, []);
  const errors = safeJson(sess.errors_json, []).slice(0, 5);
  const transcript = buildTranscriptSnippet(msgs);

  return `Ты технический архивариус инженерной памяти проекта "${sess.project_name}".
Разбери одну сессию разработки [${sess.short_id}] и вытащи из неё плотную структурированную карточку на русском языке.
Запрещено выдумывать файлы, роуты или результаты, которых нет в данных ниже. Будь максимально конкретным: точные файлы, таблицы, API, причины багов.

МЕТАДАННЫЕ СЕССИИ:
- ID: ${sess.session_id} (${sess.short_id})
- Проект: ${sess.project_name}
- Название в UI: ${sess.name || "—"}
- Статус: ${sess.status || "—"} | Ветка: ${sess.work_branch || "—"}
- Создана -> обновлена: ${fmtDate(sess.created_at)} -> ${fmtDate(sess.updated_at)}
- Вмержено в основную ветку: ${applied.length ? applied.map(a => `${a.base}@${a.commit} (${a.files} файлов)`).join("; ") : "не мержилось"}
- Системные ошибки: ${errors.length ? errors.join(" | ") : "нет"}
- Изменённые файлы (${safeJson(sess.files_json, []).length}): ${files.length ? files.join(", ") : "нет"}

ДИАЛОГ СЕССИИ:
${transcript}

ВЕРНИ СТРОГО ОДИН JSON ОБЪЕКТ БЕЗ ПОЯСНЕНИЙ ВОКРУГ:
{
  "title_short": "Точное короткое название сути задачи до 72 символов",
  "summary": "2-4 предложения: что требовалось, что сделали по факту и какой итоговый статус.",
  "changes": ["2-6 конкретных пунктов что добавили/изменили/удалили с путями или модулями"],
  "contracts": ["изменённые API-эндпоинты, таблицы БД, общие компоненты, вебхуки, ENV (или пустой массив [])"],
  "fixes_and_risks": ["исправленные баги, регрессии, что хрупко или не доделано (или [])"],
  "entities": ["5-10 ключевых слов/идентификаторов: модули, таблицы, фичи"],
  "outcome": "done | partial | failed | qa_only"
}`;
}

function normalizeArr(v, maxItems = 8) {
  if (!Array.isArray(v)) return [];
  return v.map(x => String(x || "").trim()).filter(Boolean).slice(0, maxItems);
}

function recomputeProjectFreshness(db, projectPath) {
  const rows = db.prepare(`
    SELECT sm.session_id, sm.short_id, sm.updated_at, sm.status, sm.files_json, sm.applied_json,
           ss.outcome
    FROM sessions_meta sm
    JOIN session_summaries ss ON ss.session_id = sm.session_id
    WHERE sm.project_path = ?
    ORDER BY sm.updated_at DESC
  `).all(projectPath);

  const parsed = rows.map(r => ({
    ...r,
    files: new Set(safeJson(r.files_json, [])),
    isAppliedOrDone: r.outcome === "done" || safeJson(r.applied_json, []).length > 0
  }));

  const stmtUpd = db.prepare(`
    UPDATE session_summaries
    SET freshness = ?, superseded_by_json = ?, superseded_note = ?
    WHERE session_id = ?
  `);

  for (let i = 0; i < parsed.length; i++) {
    const cur = parsed[i];
    if (cur.outcome === "failed" || cur.outcome === "partial") {
      stmtUpd.run("partial", "[]", cur.outcome === "failed" ? "Сессия завершилась с ошибкой" : "Задача выполнена частично", cur.session_id);
      continue;
    }

    const newerMatches = [];
    if (cur.files.size > 0) {
      for (let j = 0; j < i; j++) {
        const newer = parsed[j];
        if (!newer.isAppliedOrDone || newer.files.size === 0) continue;
        let overlap = 0;
        for (const f of cur.files) {
          if (newer.files.has(f)) overlap++;
        }
        if (overlap >= 2 || (overlap >= 1 && cur.files.size <= 2)) {
          newerMatches.push({ id: newer.short_id, date: fmtDate(newer.updated_at), overlap });
        }
      }
    }

    if (newerMatches.length > 0) {
      const top = newerMatches[0];
      stmtUpd.run(
        "has_newer_edits",
        JSON.stringify(newerMatches.slice(0, 3)),
        `Более поздние правки (${top.overlap} общ. файлов) в [${top.id}] (${top.date})`,
        cur.session_id
      );
    } else {
      stmtUpd.run("active", "[]", "", cur.session_id);
    }
  }
}

function updateObservationFts(db, sessionId) {
  const r = db.prepare(`
    SELECT sm.session_id, sm.project_path, sm.short_id, sm.name, sm.files_json,
           ss.title_short, ss.summary, ss.changes_json, ss.contracts_json, ss.fixes_and_risks_json, ss.entities_json
    FROM sessions_meta sm
    LEFT JOIN session_summaries ss ON ss.session_id = sm.session_id
    WHERE sm.session_id = ?
  `).get(sessionId);
  if (!r) return;

  db.prepare(`DELETE FROM fts_observations WHERE session_id = ?`).run(sessionId);
  db.prepare(`
    INSERT INTO fts_observations(session_id, project_path, short_id, title, summary, changes, contracts, fixes_and_risks, entities, files)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    r.session_id,
    r.project_path,
    r.short_id,
    [r.title_short, r.name].filter(Boolean).join(" | "),
    r.summary || "",
    safeJson(r.changes_json, []).join("\n"),
    safeJson(r.contracts_json, []).join("\n"),
    safeJson(r.fixes_and_risks_json, []).join("\n"),
    safeJson(r.entities_json, []).join(" "),
    safeJson(r.files_json, []).join(" ")
  );
}

async function summarizeOneSession(db, sess) {
  const msgs = db.prepare(`
    SELECT seq, role, ts, text
    FROM session_messages
    WHERE session_id = ?
    ORDER BY seq ASC
  `).all(sess.session_id);

  if (!msgs.length) return { ok: false, skipped: true, reason: "no messages" };

  const prompt = buildSummarizerPrompt(sess, msgs);
  let parsed = null;
  let modelUsed = "";
  const errors = [];

  for (const model of BRIDGE_MODELS) {
    try {
      const raw = await invokeBridgePrompt(prompt, model, 45000);
      parsed = extractJsonObject(raw);
      modelUsed = `bridge:${model}`;
      break;
    } catch (e) {
      errors.push(`bridge:${model}=${e.message}`);
    }
  }

  if (!parsed) {
    for (const model of AGY_FALLBACK_MODELS) {
      try {
        const raw = await invokeAgyPrompt(prompt, model, 65000);
        parsed = extractJsonObject(raw);
        modelUsed = `agy:${model}`;
        break;
      } catch (e) {
        errors.push(`agy:${model}=${e.message}`);
      }
    }
  }

  if (!parsed) {
    return {
      ok: false,
      shortId: sess.short_id,
      project: sess.project_name,
      error: errors.join(" ; ").slice(0, 500) || "all models failed",
    };
  }

  const outcome = ["done", "partial", "failed", "qa_only"].includes(parsed.outcome) ? parsed.outcome : "done";
  db.prepare(`
    INSERT INTO session_summaries(
      session_id, short_id, project_path, project_name, source_hash,
      title_short, summary, changes_json, contracts_json, fixes_and_risks_json,
      entities_json, outcome, freshness, superseded_by_json, superseded_note, model_used, summarized_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', '[]', '', ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET
      source_hash = excluded.source_hash,
      title_short = excluded.title_short,
      summary = excluded.summary,
      changes_json = excluded.changes_json,
      contracts_json = excluded.contracts_json,
      fixes_and_risks_json = excluded.fixes_and_risks_json,
      entities_json = excluded.entities_json,
      outcome = excluded.outcome,
      model_used = excluded.model_used,
      summarized_at = excluded.summarized_at
  `).run(
    sess.session_id,
    sess.short_id,
    sess.project_path,
    sess.project_name,
    sess.source_hash,
    String(parsed.title_short || sess.name || sess.short_id).slice(0, 120),
    String(parsed.summary || "").slice(0, 2000),
    JSON.stringify(normalizeArr(parsed.changes, 8)),
    JSON.stringify(normalizeArr(parsed.contracts, 8)),
    JSON.stringify(normalizeArr(parsed.fixes_and_risks, 8)),
    JSON.stringify(normalizeArr(parsed.entities, 14)),
    outcome,
    modelUsed,
    Date.now()
  );

  recomputeProjectFreshness(db, sess.project_path);
  updateObservationFts(db, sess.session_id);
  return { ok: true, shortId: sess.short_id, project: sess.project_name, modelUsed, title: parsed.title_short };
}

async function summarizePendingSessions({ maxPerRun = 2, projectFilter = null, sessionFilter = null, ignoreCooldown = false } = {}) {
  if (inMemoryRunning) return { ok: true, skipped: "already_running" };
  if (!acquireLock()) return { ok: true, skipped: "lock_held" };
  inMemoryRunning = true;

  let db;
  try {
    db = openMemoryDb();
    const quietBefore = Date.now() - 120000;
    const fetchLimit = Math.max(maxPerRun * 5, 20);
    let sql = `
      SELECT sm.*
      FROM sessions_meta sm
      LEFT JOIN session_summaries ss ON ss.session_id = sm.session_id
      WHERE sm.msg_count > 0
        AND (ss.session_id IS NULL OR ss.source_hash != sm.source_hash)
        AND NOT (COALESCE(sm.status, '') = 'running' AND COALESCE(sm.updated_at, 0) > ?)
    `;
    const params = [quietBefore];
    if (projectFilter) {
      sql += ` AND lower(sm.project_name) = lower(?)`;
      params.push(projectFilter);
    }
    if (sessionFilter) {
      sql += ` AND (sm.session_id = ? OR sm.short_id = ?)`;
      params.push(sessionFilter, sessionFilter);
    }
    sql += ` ORDER BY sm.updated_at DESC LIMIT ?`;
    params.push(fetchLimit);

    const candidates = db.prepare(sql).all(...params);
    const now = Date.now();
    const queue = [];
    for (const cand of candidates) {
      if (queue.length >= maxPerRun) break;
      const key = `${cand.session_id}:${cand.source_hash}`;
      const cdUntil = failedCooldowns.get(key) || 0;
      if (!ignoreCooldown && cdUntil > now) continue;
      queue.push(cand);
    }

    if (!queue.length) {
      return { ok: true, processed: 0, results: [] };
    }

    const results = [];
    const touchedProjects = new Set();
    for (const sess of queue) {
      const r = await summarizeOneSession(db, sess);
      results.push(r);
      const key = `${sess.session_id}:${sess.source_hash}`;
      if (r.ok) {
        failedCooldowns.delete(key);
        touchedProjects.add(sess.project_path);
      } else if (!r.skipped) {
        failedCooldowns.set(key, Date.now() + FAIL_COOLDOWN_MS);
      }
    }

    db.close();
    db = null;

    if (touchedProjects.size > 0) {
      try {
        const { syncAllProjectsMemory } = require("./sync-project-memory.js");
        for (const pp of touchedProjects) {
          syncAllProjectsMemory({ force: true, projectFilter: path.basename(pp) });
        }
      } catch (e) {
        console.error("[Summarizer] re-sync error:", e.message);
      }
    }

    return { ok: true, processed: results.filter(r => r.ok).length, results };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
    inMemoryRunning = false;
    releaseLock();
  }
}

module.exports = {
  summarizePendingSessions,
  extractJsonObject,
  buildTranscriptSnippet,
  _resetCooldowns: () => failedCooldowns.clear(),
};

if (require.main === module) {
  const args = process.argv.slice(2);
  const getArg = (flag) => {
    const idx = args.indexOf(flag);
    return idx !== -1 && args[idx + 1] ? args[idx + 1] : null;
  };
  const backfill = args.includes("--backfill");
  const limit = Number(getArg("--limit")) || (backfill ? 200 : 3);
  const projectFilter = getArg("--project");
  const sessionFilter = getArg("--session");

  summarizePendingSessions({ maxPerRun: limit, projectFilter, sessionFilter, ignoreCooldown: backfill })
    .then(res => {
      console.log(JSON.stringify(res, null, 2));
      process.exit(res.ok ? 0 : 1);
    })
    .catch(err => {
      console.error(err);
      process.exit(1);
    });
}
