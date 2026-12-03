#!/usr/bin/env node
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");
const {
  MEMORY_DB_FILE,
  openMemoryDb,
  makeNodeId,
  upsertKgNode,
  upsertKgEdge,
  queryKnowledgeGraph
} = require("./memory-db.js");

const PROJECTS_ROOT = "/home/vibecodetm/projects";
const GEMINI_API_BIN = fs.existsSync("/opt/vibecodetm-engines/bin/gemini-api")
  ? "/opt/vibecodetm-engines/bin/gemini-api"
  : "gemini-api";
const GITLEAKS_BIN = fs.existsSync("/opt/vibecodetm-engines/bin/gitleaks")
  ? "/opt/vibecodetm-engines/bin/gitleaks"
  : "gitleaks";

const IGNORE_PREFIXES = ["node_modules/", ".git/", "dist/", "build/", ".venv/", "__pycache__/"];
const IGNORE_BASENAMES = new Set(["server-bundle.cjs", "package-lock.json"]);

const SECRET_RULES = [
  { name: "Google API key", re: /AIzaSy[0-9A-Za-z_-]{25,}/g },
  { name: "Google AI Studio token", re: /AQ\.Ab8[0-9A-Za-z_-]{20,}/g },
  { name: "OpenAI/Anthropic key", re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{24,}/g },
  { name: "GitHub token", re: /\bgh[pousr]_[A-Za-z0-9]{25,}/g },
  { name: "Private key block", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g }
];

function safeGit(cwd, args, maxBytes = 1024 * 1024) {
  try {
    return execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      timeout: 8000,
      maxBuffer: maxBytes,
      stdio: ["ignore", "pipe", "pipe"]
    });
  } catch {
    return "";
  }
}

function hasGitHead(cwd) {
  try {
    execFileSync("git", ["-C", cwd, "rev-parse", "--verify", "HEAD"], {
      stdio: ["ignore", "ignore", "ignore"],
      timeout: 3000
    });
    return true;
  } catch {
    return false;
  }
}

function shouldSkipRel(rel) {
  if (!rel) return true;
  if (IGNORE_PREFIXES.some(p => rel.startsWith(p) || rel.includes("/" + p))) return true;
  const base = path.basename(rel);
  if (IGNORE_BASENAMES.has(base)) return true;
  if (/\.min\.js$/i.test(base) || /^app-bundle-.*\.js$/i.test(base)) return true;
  return false;
}

function collectChangedFiles(cwd, baseRef) {
  const files = new Set();
  const hasHead = Boolean(baseRef) || hasGitHead(cwd);

  if (hasHead) {
    const ref = baseRef || "HEAD";
    for (const ln of safeGit(cwd, ["diff", "--name-only", ref]).split(/\r?\n/)) {
      if (ln.trim()) files.add(ln.trim());
    }
  }
  for (const ln of safeGit(cwd, ["diff", "--cached", "--name-only"]).split(/\r?\n/)) {
    if (ln.trim()) files.add(ln.trim());
  }
  for (const ln of safeGit(cwd, ["ls-files", "--others", "--exclude-standard"]).split(/\r?\n/)) {
    if (ln.trim()) files.add(ln.trim());
  }
  return [...files].filter(f => !shouldSkipRel(f)).slice(0, 120);
}

function collectDiffText(cwd, baseRef, files) {
  if (!files.length) return "";
  const ref = baseRef || (hasGitHead(cwd) ? "HEAD" : "");
  let diff = "";
  if (ref) {
    diff = safeGit(cwd, ["diff", "--unified=3", ref, "--", ...files.slice(0, 60)], 512 * 1024);
  } else {
    diff = safeGit(cwd, ["diff", "--cached", "--unified=3", "--", ...files.slice(0, 60)], 512 * 1024);
  }

  // Append previews of untracked files so both deterministic and LLM checks see them.
  const untracked = new Set(
    safeGit(cwd, ["ls-files", "--others", "--exclude-standard"]).split(/\r?\n/).map(s => s.trim()).filter(Boolean)
  );
  for (const rel of files) {
    if (!untracked.has(rel)) continue;
    const full = path.join(cwd, rel);
    try {
      const st = fs.statSync(full);
      if (!st.isFile() || st.size > 128 * 1024) continue;
      const body = fs.readFileSync(full, "utf8");
      const lines = body.split(/\r?\n/).slice(0, 200).map(l => `+${l}`).join("\n");
      diff += `\n--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${Math.min(200, body.split(/\r?\n/).length)} @@\n${lines}\n`;
    } catch {}
    if (diff.length > 220 * 1024) break;
  }
  return diff;
}

function runSyntaxCheck(cwd, rel) {
  const full = path.join(cwd, rel);
  if (!fs.existsSync(full)) return null;
  try {
    if (!fs.statSync(full).isFile()) return null;
  } catch {
    return null;
  }

  const ext = path.extname(rel).toLowerCase();
  let cmd = null;
  let args = null;
  if ([".js", ".mjs", ".cjs"].includes(ext)) {
    cmd = process.execPath;
    args = ["--check", full];
  } else if (ext === ".py") {
    cmd = "python3";
    args = ["-m", "py_compile", full];
  } else if (ext === ".sh") {
    cmd = "bash";
    args = ["-n", full];
  } else if (ext === ".json") {
    try {
      JSON.parse(fs.readFileSync(full, "utf8"));
      return { file: rel, kind: "json", ok: true };
    } catch (e) {
      return { file: rel, kind: "json", ok: false, error: e.message };
    }
  } else {
    return null;
  }

  const res = spawnSync(cmd, args, { encoding: "utf8", timeout: 8000 });
  if (res.status === 0) {
    return { file: rel, kind: ext.slice(1), ok: true };
  }
  const msg = (res.stderr || res.stdout || `exit ${res.status}`).trim().split(/\r?\n/).slice(0, 4).join(" | ");
  return { file: rel, kind: ext.slice(1), ok: false, error: msg.slice(0, 280) };
}

function maskToken(s) {
  if (s.length <= 12) return "***";
  return `${s.slice(0, 6)}...${s.slice(-4)}`;
}

function runGitleaksOnFiles(cwd, files) {
  let stageRoot = "";
  try {
    stageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vtm-gl-"));
    const scanDir = path.join(stageRoot, "files");
    const reportPath = path.join(stageRoot, "gl-report.json");
    fs.mkdirSync(scanDir, { recursive: true });

    let copied = 0;
    for (const rel of files.slice(0, 60)) {
      const src = path.join(cwd, rel);
      try {
        const st = fs.statSync(src);
        if (!st.isFile() || st.size > 1024 * 1024) continue;
        const dst = path.join(scanDir, rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
        copied++;
      } catch {}
    }

    if (copied === 0) {
      return { available: true, findingsCount: 0, blockers: [] };
    }

    const res = spawnSync(
      GITLEAKS_BIN,
      ["dir", scanDir, "--no-banner", "--redact=80", "--report-format", "json", "--report-path", reportPath, "--exit-code", "0"],
      { encoding: "utf8", timeout: 10000 }
    );
    if (res.error || res.status !== 0) {
      return { available: false, findingsCount: 0, blockers: [] };
    }

    let findings = [];
    if (fs.existsSync(reportPath)) {
      const raw = fs.readFileSync(reportPath, "utf8").trim();
      if (raw) findings = JSON.parse(raw);
    }
    if (!Array.isArray(findings)) findings = [];

    const blockers = findings.slice(0, 15).map(item => {
      const rule = item.RuleID || "secret";
      const fileRel = String(item.File || "").replace(scanDir + path.sep, "") || String(item.File || "");
      const lineNo = item.StartLine ? `:${item.StartLine}` : "";
      const sec = item.Secret ? ` (${maskToken(String(item.Secret))})` : "";
      return `Gitleaks [${rule}] в ${fileRel}${lineNo}${sec}`;
    });
    return { available: true, findingsCount: findings.length, blockers };
  } catch {
    return { available: false, findingsCount: 0, blockers: [] };
  } finally {
    if (stageRoot) {
      try { fs.rmSync(stageRoot, { recursive: true, force: true }); } catch {}
    }
  }
}

function scanDiffDeterministically(diffText, { skipSecrets = false } = {}) {
  const blockers = [];
  const warnings = [];
  let currentFile = "";
  let removedAsserts = 0;
  let addedAsserts = 0;

  const lines = String(diffText || "").split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6).trim();
      continue;
    }
    const isTestFile = /(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[jt]sx?$|test_.*\.py$/i.test(currentFile);

    if (line.startsWith("+") && !line.startsWith("+++")) {
      const content = line.slice(1);
      if (/^(<{7}|>{7})/.test(content)) {
        blockers.push(`Маркер конфликта Git в ${currentFile || "diff"}: ${content.slice(0, 40)}`);
      }
      if (!skipSecrets) {
        for (const rule of SECRET_RULES) {
          rule.re.lastIndex = 0;
          const m = rule.re.exec(content);
          if (m) {
            blockers.push(`Обнаружен потенциальный секрет (${rule.name}: ${maskToken(m[0])}) в ${currentFile || "diff"}`);
          }
        }
      }
      if (isTestFile && /\b(assert|expect\s*\(|test\s*\(|it\s*\(|def\s+test_)/.test(content)) {
        addedAsserts++;
      }
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      const content = line.slice(1);
      if (isTestFile && /\b(assert|expect\s*\(|test\s*\(|it\s*\(|def\s+test_)/.test(content)) {
        removedAsserts++;
      }
    }
  }

  if (removedAsserts > addedAsserts && removedAsserts > 0) {
    warnings.push(`Ослабление тестов: удалено проверок (${removedAsserts}) больше, чем добавлено (${addedAsserts}).`);
  }

  return { blockers, warnings };
}

function resolveProjectRootForVerify(cwd) {
  let cur = path.resolve(cwd);
  if (cur.includes("/worktrees/")) {
    const common = safeGit(cur, ["rev-parse", "--git-common-dir"]).trim();
    if (common) cur = path.dirname(path.resolve(cur, common));
  }
  if (cur.startsWith(PROJECTS_ROOT + path.sep)) {
    const rest = cur.slice(PROJECTS_ROOT.length + 1).split(path.sep).filter(Boolean);
    if (rest.length >= 1) {
      const root = path.join(PROJECTS_ROOT, rest[0]);
      if (fs.existsSync(root)) return root;
    }
  }
  return null;
}

function loadGraphContextForFiles(projectPath, files) {
  const ctx = { importers: {}, pastIssues: [] };
  if (!projectPath || !fs.existsSync(MEMORY_DB_FILE)) return ctx;
  let db;
  try {
    db = openMemoryDb({ readonly: true });
    for (const rel of files.slice(0, 12)) {
      const row = db.prepare(`SELECT importers_json FROM imported_by WHERE project_path = ? AND target_file = ?`).get(projectPath, rel);
      if (row && row.importers_json) {
        try {
          const arr = JSON.parse(row.importers_json);
          if (Array.isArray(arr) && arr.length) ctx.importers[rel] = arr.slice(0, 10);
        } catch {}
      }
      const g = queryKnowledgeGraph(db, projectPath, { query: rel, depth: 1, limit: 10 });
      if (g && !g.empty) {
        for (const n of g.nodes) {
          if (n.node_type === "error" || n.node_type === "fix") {
            ctx.pastIssues.push({ file: rel, type: n.node_type, label: n.label });
          }
        }
      }
    }
  } catch {
  } finally {
    if (db) try { db.close(); } catch {}
  }
  const seen = new Set();
  ctx.pastIssues = ctx.pastIssues.filter(x => {
    const k = `${x.type}:${x.label}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, 10);
  return ctx;
}

function extractJsonObject(raw) {
  let s = String(raw || "").trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const first = s.indexOf("{");
  const last = s.lastIndexOf("}");
  if (first === -1 || last <= first) throw new Error("no JSON object in verifier output");
  return JSON.parse(s.slice(first, last + 1));
}

function runAgenticEval({ files, diffText, graphContext, model }) {
  const truncatedDiff = diffText.length > 14000 ? `${diffText.slice(0, 14000)}\n... [truncated ${diffText.length - 14000} chars]` : diffText;
  const prompt = [
    "Ты — независимый код-верификатор (Agentic Eval) в системе VibeCodeTM.",
    "Проанализируй git diff и контекст зависимостей. Ищи ТОЛЬКО реальные баги: поломку контрактов/импортов, гонки, инъекции, необработанные ошибки, утечки секретов, сломанную логику.",
    "НЕ придирайся к стилю кода, комментариям или отсутствию тестов, если всё остальное корректно.",
    "",
    `Изменённые файлы (${files.length}): ${files.join(", ")}`,
    Object.keys(graphContext.importers).length
      ? `Blast radius (кто импортирует эти файлы): ${JSON.stringify(graphContext.importers)}`
      : "",
    graphContext.pastIssues.length
      ? `Прошлые ошибки/фиксы из Knowledge Graph по этим файлам: ${JSON.stringify(graphContext.pastIssues)}`
      : "",
    "",
    "Diff:",
    truncatedDiff,
    "",
    "Верни СТРОГО один JSON-объект без markdown вокруг:",
    '{"verdict":"pass|warn|fail","summary":"1-2 предложения на русском","blockers":["..."],"warnings":["..."],"suggested_checks":["..."]}'
  ].filter(Boolean).join("\n");

  try {
    const res = spawnSync(
      GEMINI_API_BIN,
      [
        "generate",
        "-m", model,
        "--stream=false",
        "--no-interactive",
        "--stdin",
        "--body", JSON.stringify({ store: false })
      ],
      {
        input: prompt,
        encoding: "utf8",
        timeout: 45000,
        env: { ...process.env, PATH: `/opt/vibecodetm-engines/bin:${process.env.PATH || "/usr/local/bin:/usr/bin:/bin"}` }
      }
    );
    if (res.status !== 0) {
      return {
        status: "error",
        error: (res.stderr || res.stdout || `exit ${res.status}`).trim().slice(0, 220)
      };
    }
    const parsed = extractJsonObject(res.stdout);
    const verdict = ["pass", "warn", "fail"].includes(parsed.verdict) ? parsed.verdict : "warn";
    return {
      status: "ok",
      model,
      verdict,
      summary: String(parsed.summary || "").slice(0, 400),
      blockers: Array.isArray(parsed.blockers) ? parsed.blockers.map(String).slice(0, 10) : [],
      warnings: Array.isArray(parsed.warnings) ? parsed.warnings.map(String).slice(0, 10) : [],
      suggested_checks: Array.isArray(parsed.suggested_checks) ? parsed.suggested_checks.map(String).slice(0, 6) : []
    };
  } catch (err) {
    return { status: "error", error: err.message.slice(0, 220) };
  }
}

function recordVerificationInGraph(projectPath, report) {
  if (!projectPath || !fs.existsSync(MEMORY_DB_FILE)) return false;
  let db;
  try {
    db = openMemoryDb();
    const now = Date.now();
    const verifyId = makeNodeId("verify", String(now));
    upsertKgNode(db, {
      projectPath,
      nodeId: verifyId,
      nodeType: "verify",
      label: `vtm-verify: ${report.verdict.toUpperCase()} (${report.files.length} files)`,
      meta: {
        verdict: report.verdict,
        blockersCount: report.blockers.length,
        warningsCount: report.warnings.length,
        llmStatus: report.llm.status
      },
      origin: "verifier",
      weightDelta: 1,
      updatedAt: now
    });

    for (const rel of report.files.slice(0, 25)) {
      const fid = makeNodeId("file", rel);
      upsertKgNode(db, {
        projectPath,
        nodeId: fid,
        nodeType: "file",
        label: rel,
        origin: "verifier",
        weightDelta: 0,
        updatedAt: now
      });
      upsertKgEdge(db, {
        projectPath,
        srcId: fid,
        relation: "verified_by",
        dstId: verifyId,
        evidence: report.verdict,
        origin: "verifier",
        weightDelta: 1,
        updatedAt: now
      });
    }

    for (const blk of report.blockers.slice(0, 8)) {
      const eid = makeNodeId("error", blk);
      upsertKgNode(db, {
        projectPath,
        nodeId: eid,
        nodeType: "error",
        label: blk,
        origin: "verifier",
        weightDelta: 1,
        updatedAt: now
      });
      upsertKgEdge(db, {
        projectPath,
        srcId: verifyId,
        relation: "failed_with",
        dstId: eid,
        evidence: "vtm-verify blocker",
        origin: "verifier",
        weightDelta: 1,
        updatedAt: now
      });
    }
    return true;
  } catch {
    return false;
  } finally {
    if (db) try { db.close(); } catch {}
  }
}

function verifyProjectChanges({
  cwd = process.cwd(),
  baseRef = "",
  useLlm = true,
  model = "gemini-3.5-flash-lite",
  record = true,
  projectPath = null
} = {}) {
  const absCwd = path.resolve(cwd);
  const top = safeGit(absCwd, ["rev-parse", "--show-toplevel"]).trim() || absCwd;
  const files = collectChangedFiles(top, baseRef);
  const resolvedProject = projectPath || resolveProjectRootForVerify(top);

  if (!files.length) {
    return {
      ok: true,
      verdict: "pass",
      cwd: top,
      projectPath: resolvedProject,
      files: [],
      syntaxChecks: [],
      gitleaks: { available: false, findingsCount: 0 },
      blockers: [],
      warnings: [],
      graphContext: { importers: {}, pastIssues: [] },
      llm: { status: "skipped", reason: "no_changes" },
      recordedInGraph: false
    };
  }

  const syntaxChecks = [];
  const blockers = [];
  const warnings = [];

  for (const rel of files) {
    const chk = runSyntaxCheck(top, rel);
    if (chk) {
      syntaxChecks.push(chk);
      if (!chk.ok) blockers.push(`Синтаксическая ошибка в ${chk.file}: ${chk.error}`);
    }
  }

  const gl = runGitleaksOnFiles(top, files);
  if (gl.available && gl.blockers.length) {
    blockers.push(...gl.blockers);
  }

  const diffText = collectDiffText(top, baseRef, files);
  const det = scanDiffDeterministically(diffText, { skipSecrets: gl.available });
  blockers.push(...det.blockers);
  warnings.push(...det.warnings);

  const graphContext = loadGraphContextForFiles(resolvedProject, files);
  let llm = { status: "skipped", reason: useLlm ? "no_diff" : "disabled" };

  if (useLlm && diffText.trim()) {
    llm = runAgenticEval({ files, diffText, graphContext, model });
    if (llm.status === "ok") {
      if (llm.verdict === "fail" && llm.blockers && llm.blockers.length) {
        for (const b of llm.blockers) blockers.push(`[Agentic Eval] ${b}`);
      } else if (llm.blockers && llm.blockers.length) {
        for (const b of llm.blockers) warnings.push(`[Agentic Eval] ${b}`);
      }
      if (llm.warnings && llm.warnings.length) {
        for (const w of llm.warnings) warnings.push(`[Agentic Eval] ${w}`);
      }
    } else if (llm.status === "error") {
      warnings.push(`Agentic Eval пропущен (${llm.error})`);
    }
  }

  const verdict = blockers.length > 0 ? "fail" : (warnings.length > 0 ? "warn" : "pass");
  const report = {
    ok: verdict !== "fail",
    verdict,
    cwd: top,
    projectPath: resolvedProject,
    files,
    syntaxChecks,
    gitleaks: { available: gl.available, findingsCount: gl.findingsCount },
    blockers,
    warnings,
    graphContext,
    llm,
    recordedInGraph: false
  };

  if (record && resolvedProject) {
    report.recordedInGraph = recordVerificationInGraph(resolvedProject, report);
  }
  return report;
}

function formatVerifyReport(r) {
  const icon = r.verdict === "pass" ? "✅ PASS" : (r.verdict === "warn" ? "⚠️ WARN" : "❌ FAIL");
  const lines = [
    `Итог верификации: ${icon} (файлов: ${r.files.length}, блокеры: ${r.blockers.length}, предупреждения: ${r.warnings.length})`,
    `Каталог: ${r.cwd}`
  ];
  if (!r.files.length) {
    lines.push("Незакоммиченных изменений не найдено.");
    return lines.join("\n");
  }
  if (r.syntaxChecks.length) {
    const okCnt = r.syntaxChecks.filter(c => c.ok).length;
    lines.push(`Синтаксис: ${okCnt}/${r.syntaxChecks.length} OK`);
  }
  if (r.gitleaks && r.gitleaks.available) {
    lines.push(`Gitleaks: ${r.gitleaks.findingsCount === 0 ? "секретов не найдено" : `найдено ${r.gitleaks.findingsCount}`}`);
  }
  if (r.blockers.length) {
    lines.push("\nБлокеры:");
    for (const b of r.blockers) lines.push(`- ${b}`);
  }
  if (r.warnings.length) {
    lines.push("\nПредупреждения:");
    for (const w of r.warnings) lines.push(`- ${w}`);
  }
  if (r.llm && r.llm.status === "ok") {
    lines.push(`\nAgentic Eval (${r.llm.model}): ${r.llm.summary || r.llm.verdict}`);
    if (r.llm.suggested_checks && r.llm.suggested_checks.length) {
      lines.push(`Рекомендуемые проверки: ${r.llm.suggested_checks.join("; ")}`);
    }
  }
  const impKeys = Object.keys(r.graphContext.importers || {});
  if (impKeys.length) {
    lines.push("\nBlast radius (импортёры из Knowledge Graph):");
    for (const f of impKeys) {
      lines.push(`- ${f} <- ${r.graphContext.importers[f].join(", ")}`);
    }
  }
  if (r.graphContext.pastIssues && r.graphContext.pastIssues.length) {
    lines.push("\nПрошлые ошибки/фиксы по этим файлам:");
    for (const p of r.graphContext.pastIssues.slice(0, 5)) {
      lines.push(`- [${p.type}] ${p.label}`);
    }
  }
  if (r.recordedInGraph) {
    lines.push("\nРезультат записан в Knowledge Graph (memory.db).");
  }
  return lines.join("\n");
}

module.exports = { verifyProjectChanges, formatVerifyReport };

if (require.main === module) {
  const args = process.argv.slice(2);
  const getArg = (flag) => {
    const i = args.indexOf(flag);
    return i !== -1 && args[i + 1] ? args[i + 1] : "";
  };
  const cwd = getArg("--cwd") || process.cwd();
  const baseRef = getArg("--base") || "";
  const model = getArg("--model") || "gemini-3.5-flash-lite";
  const useLlm = !args.includes("--no-llm");
  const record = !args.includes("--no-record");
  const asJson = args.includes("--json");

  const report = verifyProjectChanges({ cwd, baseRef, useLlm, model, record });
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatVerifyReport(report));
  }
  process.exit(report.verdict === "fail" ? 1 : 0);
}
