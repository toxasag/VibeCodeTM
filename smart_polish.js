const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PROJECTS_ROOT = '/home/vibecodetm/projects';

function getProjectContext(project) {
    if (!project || typeof project !== 'string') return '';
    const cleanName = path.basename(project.trim());
    if (!cleanName || cleanName === '.' || cleanName === '..') return '';
    const projDir = path.resolve(PROJECTS_ROOT, cleanName);
    if (!projDir.startsWith(PROJECTS_ROOT + path.sep)) return '';
    if (!fs.existsSync(projDir)) return `Проект: ${cleanName}`;

    const parts = [`Проект: ${cleanName}`];
    const keyFiles = ['AGENTS.md', 'README.md', 'package.json', 'requirements.txt', 'pyproject.toml', 'DESIGN.md', 'BRIEF.md'];
    for (const fn of keyFiles) {
        const fp = path.join(projDir, fn);
        if (fs.existsSync(fp)) {
            try {
                const snippet = fs.readFileSync(fp, 'utf8').trim().slice(0, 500);
                if (snippet) parts.push(`[${fn}]:\n${snippet}`);
                if (parts.length >= 3) break;
            } catch (e) {}
        }
    }

    try {
        const files = fs.readdirSync(projDir)
            .filter(f => !f.startsWith('.') && f !== 'node_modules' && f !== '.git')
            .slice(0, 15);
        if (files.length > 0) {
            parts.push(`Файлы в корне проекта: ${files.join(', ')}`);
        }
    } catch (e) {}

    return parts.join('\n\n');
}

function runAgyPolish(model, systemPrompt, timeoutMs = 25000) {
    return new Promise((resolve) => {
        const agyBin = fs.existsSync('/opt/vibecodetm-engines/bin/agy') ? '/opt/vibecodetm-engines/bin/agy' : 'agy';
        const child = spawn(agyBin, [
            '--model', model,
            '--disable-slash-commands',
            '--output-format', 'text'
        ], {
            detached: true,
            stdio: ['pipe', 'pipe', 'pipe'],
            env: {
                ...process.env,
                HOME: '/home/vibecodetm',
                PATH: '/opt/vibecodetm-engines/bin:/usr/local/bin:/usr/bin:/bin'
            }
        });

        let stdout = '';
        let stderr = '';
        let settled = false;

        const killGroup = () => {
            try {
                if (child.pid) process.kill(-child.pid, 'SIGKILL');
            } catch (e) {
                try { child.kill('SIGKILL'); } catch (_) {}
            }
        };

        const timer = setTimeout(() => {
            killGroup();
        }, timeoutMs);

        child.stdout.on('data', d => { stdout += d; });
        child.stderr.on('data', d => { stderr += d; });

        child.on('close', code => {
            clearTimeout(timer);
            if (settled) return;
            settled = true;
            let polished = stdout.trim();
            if (polished.startsWith('"') && polished.endsWith('"')) {
                polished = polished.slice(1, -1).trim();
            }
            if (polished.startsWith('«') && polished.endsWith('»')) {
                polished = polished.slice(1, -1).trim();
            }
            resolve({ code, polished, stderr });
        });

        child.on('error', err => {
            clearTimeout(timer);
            if (settled) return;
            settled = true;
            resolve({ code: -1, polished: '', stderr: err.message });
        });

        try {
            child.stdin.write(systemPrompt);
            child.stdin.end();
        } catch (e) {
            killGroup();
        }
    });
}

function polishText(rawText, projectName) {
    return (async () => {
        const text = (rawText || '').trim();
        if (!text) return '';

        const projectContext = getProjectContext(projectName);
        const systemPrompt = `Ты — умная подсистема речевого ввода в IDE (аналог речевой подсистемы Google Antigravity).
Пользователь надиктовал задачу голосом через микрофон.

${projectContext ? `Контекст проекта:\n${projectContext}\n\n` : ''}Сырой распознанный текст пользователя:
"${text}"

Задачи:
1. Расставь грамматически правильные знаки препинания: точки, запятые, двоеточия, тире, вопросительные знаки.
2. Раздели сплошной речевой поток на естественные предложения, оформи заглавные буквы.
3. Исправь опечатки и осмысли искажённые слова/термины с учётом контекста разработки и проекта (например: названия файлов, библиотек, функций, технологий, команд).
4. Сохраняй исходные мысли и формулировки автора. Не придумывай новые задачи и не удаляй смысл.
5. Верни ТОЛЬКО готовый исправленный текст. Никаких кавычек, никаких вступлений, никакого markdown вокруг.`;

        const primaryModel = process.env.VTM_POLISH_MODEL || 'claude-sonnet-4-6';
        const candidates = Array.from(new Set([primaryModel, 'gemini-4-hydrogen-high', 'gpt-oss-120b-medium', 'gemini-3.8-flash-low']));

        for (const model of candidates) {
            const res = await runAgyPolish(model, systemPrompt, 25000);
            if (res.code === 0 && res.polished.length > 0) {
                return res.polished;
            }
            console.warn(`[SmartPolish] model=${model} failed code=${res.code}:`, (res.stderr || '').slice(0, 200));
        }

        let fallback = text;
        fallback = fallback.charAt(0).toUpperCase() + fallback.slice(1);
        if (!/[.!?]$/.test(fallback)) fallback += '.';
        return fallback;
    })();
}

function handleSmartPolish(req, res) {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on('end', async () => {
        try {
            const { text, project } = JSON.parse(body || '{}');
            const polished = await polishText(text, project);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, original: text, polished }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e.message }));
        }
    });
}

module.exports = {
    polishText,
    handleSmartPolish
};
