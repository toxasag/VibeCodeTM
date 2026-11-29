<p align="center">
  <img src="docs/images/vibecode-white.svg" alt="VibeCode Logo" width="140" height="140" />
</p>

<h1 align="center">VibeCode Studio</h1>

<p align="center">
  <b>Autonomous Server-Native AI Software Engineering Studio on Your Own VPS</b><br>
  Not an editor plugin. Not a browser chatbot. 24/7 agent orchestration, quota pool rotation, zero-collision Git Worktrees, and a multimodal AI prompt synthesizer.
</p>

<p align="center">
  <a href="README.md"><b>🇷🇺 Русский</b></a> •
  <a href="README.en.md"><b>🇬🇧 English</b></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Python-3.11+-3776AB?style=flat&logo=python&logoColor=white" alt="Python 3.11+" />
  <img src="https://img.shields.io/badge/Node.js-20+-339933?style=flat&logo=nodedotjs&logoColor=white" alt="Node.js 20+" />
  <img src="https://img.shields.io/badge/FastAPI-Production-009688?style=flat&logo=fastapi&logoColor=white" alt="FastAPI" />
  <img src="https://img.shields.io/badge/Nginx-Reverse%20Proxy-009639?style=flat&logo=nginx&logoColor=white" alt="Nginx" />
  <img src="https://img.shields.io/badge/Git-Worktrees%20Isolation-F05032?style=flat&logo=git&logoColor=white" alt="Git Worktrees" />
  <img src="https://img.shields.io/badge/Status-Production%20Active-brightgreen?style=flat" alt="Production" />
</p>

---

## 📸 Studio Interface

[![VibeCode Studio UI](docs/images/vibecode-main-ui.png)](docs/images/vibecode-main-ui.png)

---

## ⚡ The Fundamental Flaw of Typical AI Coding Tools

| Typical Tool | How It Actually Operates | The Daily Reality for Engineers |
|---|---|---|
| **Cursor / Copilot** | Local extension inside an open VS Code window on your laptop | Close your laptop lid — your task immediately dies. Single-key rate limits burn out in hours. Writes diffs straight into your working branch, breaking in-progress code. |
| **Claude Code / OpenCode CLI** | Headless terminal utility in a single shell session | No visual UI for branch triaging or diff inspection, zero side-by-side project management, complex web port forwarding. |
| **ChatGPT / Claude Web** | Text conversation in a browser tab | The LLM has zero execution environment access, cannot run test suites, cannot see active ports, and requires endless copy-pasting. |

**VibeCode solves this fundamentally:** it is a dedicated, self-hosted server orchestrator running on your own VPS. It manages sessions 24/7 in the background, isolates concurrent agents in independent Git Worktrees, and rigorously proves every step with live command execution.

---

## 🥊 Feature Matrix: VibeCode vs Industry Alternatives

| Feature / Criterion | VibeCode Studio | Cursor IDE | GitHub Copilot | Claude Code CLI |
|---|:---:|:---:|:---:|:---:|
| **24/7 VPS Background Execution** | ✅ **Yes** (persistent systemd) | ❌ No (local window only) | ❌ No (local only) | ❌ No (dies with SSH terminal) |
| **Quota Pool Rotator (Anti-429)** | ✅ **Yes** (5-profile round-robin) | ❌ No ($20/mo limit) | ❌ No (hard quotas) | ❌ No (single API token) |
| **Zero-Collision Branch Isolation** | ✅ **Yes** (native Git Worktrees) | ❌ No (mutates working dir) | ❌ No (inline completions) | ⚠️ Partial |
| **Multimodal AI Skills Advisor** | ✅ **Yes** (screenshot → spec) | ❌ No | ❌ No | ❌ No |
| **Built-in Live Preview Proxy** | ✅ **Yes** (WebSocket sub_filter) | ⚠️ Needs manual forwarding | ❌ No | ❌ No |
| **1-Click Project ZIP Import/Export**| ✅ **Yes** (native sidebar UI) | ❌ No | ❌ No | ❌ No |
| **Automated Live Proof Gates** | ✅ **Yes** (curl, pytest, systemd) | ⚠️ Manual developer run | ❌ No | ⚠️ Manual invocation |
| **100% Data & Code Ownership** | ✅ **Yes** (your private VPS) | ❌ Third-party telemetry | ❌ Microsoft Cloud | ⚠️ API Dependent |

---

## 🏗️ System Architecture

```mermaid
flowchart TD
    Client["🌐 User Browser (Desktop / Mobile)"] -->|HTTPS / WSS / Basic Auth| Nginx["🛡️ Nginx Web Server (150.241.98.133)"]
    
    subgraph Frontend["🖥️ VibeCode Frontend SPA"]
        SPA["Vite + React SPA Engine"]
        Advisor["✨ AI Skills Advisor (Twenty CRM UI)"]
        PreviewIframe["🖥️ Live Preview Iframe Container"]
    end
    
    subgraph Backend["⚙️ VPS Server Runtime"]
        CoreAPI["🚀 VibeCodeTM Core (Python/FastAPI :4820)"]
        CompanionAPI["🤝 Extended Companion (Node.js :4825)"]
        Rotator["🔄 Antigravity Account Pool (5 Profiles)"]
    end
    
    subgraph Storage["💾 Storage & Worktree Isolation"]
        GitTrees["🌿 Isolated Git Worktrees (/data/worktrees)"]
        SkillsDB["🧠 Engineering Skills & MCP Registry"]
        StaticRoot["📦 Versioned Static Assets (/static)"]
    end

    Nginx --> SPA
    SPA --> CoreAPI
    SPA --> CompanionAPI
    CompanionAPI --> Rotator
    CompanionAPI --> GitTrees
    CompanionAPI --> SkillsDB
    CoreAPI --> GitTrees
    Nginx -->|/preview/:port/ proxy| PreviewIframe
```

---

## 🌟 Key Capabilities

### 1. 🔄 Multi-Account Quota Pool (Zero-Downtime 429 Failover)
Eliminate `429 Too Many Requests` blockers. VibeCode orchestrates a pool of independent Google / Antigravity OAuth profiles:
- When quota exhausted on one profile, the runner seamlessly transitions execution to the next available account.
- Conversation context, memory trees, and branch state remain completely intact without interruption.

### 2. 🌿 Zero-Collision Git Worktree Isolation
Every session and concurrent worker executes within its own isolated worktree (`git worktree add data/worktrees/<task-id>`):
- Zero merge collisions between parallel background agents.
- The `main` branch remains clean and protected until verification passes.
- Auto-squashes or merges only after passing live test suites.

### 3. ✨ Multimodal AI Advisor (Twenty CRM Design System)
Integrated directly above the task composer, the advisor refines raw prompts into production-grade engineering requirements:

[![AI Advisor Widget](docs/images/ai-advisor-widget.png)](docs/images/ai-advisor-widget.png)

- **Drag-and-Drop Screenshots:** Paste UI bug screenshots or Figma mockups directly into the composer.
- **GAP Analysis:** Detects missing MCP tools, APIs, and libraries needed to solve the task.
- **Result-First Meta-Prompting:** Synthesizes raw ideas into structured 7-section engineering specifications with strict verification criteria.

### 4. 🌐 Real-Time Web Application Preview Proxy
Nginx reverse-proxies active local worker ports directly into a secure URL:
```
https://vibecode.team-big.ru/preview/<port>/
```
- Automatically rewrites static URLs and route prefixes.
- Full WebSocket proxying preserves Hot Module Replacement (HMR in Vite/Next.js/React).

### 5. 📦 1-Click ZIP Import & Export
- Click **"Загрузить .zip"** in the sidebar to unpack any existing project into an isolated branch without opening an SSH terminal.
- Export verified deliverables back into a pristine `.zip` archive at any moment.

---

## 🚀 Quickstart on Your VPS

### Prerequisites
- Ubuntu 22.04 LTS / Debian 12
- Python 3.10+ and Node.js 18+
- Nginx with an active SSL certificate
- Git

### 1. Clone the Repository
```bash
git clone https://github.com/toxasag/VibeCodeTM.git /opt/vibecodetm-server
cd /opt/vibecodetm-server
```

### 2. Set Up Virtual Environment
```bash
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
```

### 3. Configure Nginx
Copy and link the site configuration:
```bash
cp configs/vibecode.team-big.ru.conf /etc/nginx/sites-available/vibecode.conf
ln -s /etc/nginx/sites-available/vibecode.conf /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx
```

### 4. Create Basic Auth Credentials
```bash
htpasswd -c /etc/nginx/.vibecode_htpasswd artem
```

### 5. Launch Background Services (Systemd)
```bash
cp configs/vibecodetm-server.service /etc/systemd/system/
cp configs/vibecodetm-companion.service /etc/systemd/system/

systemctl daemon-reload
systemctl enable --now vibecodetm-server vibecodetm-companion
```

Verify service statuses:
```bash
systemctl is-active vibecodetm-server vibecodetm-companion
# Expected output:
# active
# active
```

---

## 🔒 Security & Reliability Guarantees

- **Zero Client-Side API Keys:** All LLM invocations and secret keys are stored and executed strictly on the backend.
- **Privilege Separation:** System services run under the dedicated, non-root `vibecodetm` user.
- **Result-First Verification Gate:** Tasks are not marked finished until real commands (`curl`, pytest, systemctl) prove live functionality.

---

## 📄 License

Distributed under the MIT License. See [LICENSE](LICENSE) for more information.

<p align="center">
  <b>Engineered for autonomous, resilient, and unstoppable software delivery.</b>
</p>
