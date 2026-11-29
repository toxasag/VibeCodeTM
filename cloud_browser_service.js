// Cloud Browser Service for VibeCode (Ego-Chromium CDP Screencast & Control)
const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const WebSocket = require("ws");

const PORT = 4826;
const CDP_PORT = 9222;
const STATIC_DIR = path.join(__dirname, "cloud-browser");
const PROFILE_DIR = "/home/vibecodetm/.local/share/vibecodetm/cloud-browser-profile";

class CloudBrowser {
  constructor() {
    this.chromeProcess = null;
    this.cdpWs = null;
    this.activeTab = null;
    this.reqId = 1;
    this.callbacks = new Map();
    this.currentUrl = "about:blank";
    this.currentTitle = "Cloud Browser";
    this.deviceMetrics = { width: 1280, height: 800 };
    this.lastFrame = null;
    this.clients = new Set();
    this.history = [];
    this.historyIdx = -1;
  }

  async init() {
    fs.mkdirSync(PROFILE_DIR, { recursive: true });
    await this.spawnChromium();
    await this.connectCDP();
  }

  async spawnChromium() {
    console.log("[CloudBrowser] Launching Chromium on port " + CDP_PORT);
    this.chromeProcess = spawn("/opt/citrolabs/ego-lite/ego", [
      "--headless=new",
      "--remote-debugging-port=" + CDP_PORT,
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--window-size=" + this.deviceMetrics.width + "," + this.deviceMetrics.height,
      "--user-data-dir=" + PROFILE_DIR,
      "--disable-background-networking",
      "--disable-default-apps",
      "--hide-scrollbars=false",
      "--user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36"
    ]);

    this.chromeProcess.on("exit", (code, sig) => {
      console.warn("[CloudBrowser] Chromium exited:", code, sig);
    });

    // Wait for CDP readiness
    let ready = false;
    for (let i = 0; i < 25; i++) {
      await new Promise(r => setTimeout(r, 200));
      try {
        await new Promise((res, rej) => {
          http.get("http://127.0.0.1:" + CDP_PORT + "/json/version", r => {
            if (r.statusCode === 200) { ready = true; res(); }
            else rej();
          }).on("error", rej);
        });
        if (ready) break;
      } catch {}
    }

    if (!ready) throw new Error("Chromium failed to start on port " + CDP_PORT);
    console.log("[CloudBrowser] Chromium is ready and listening");
  }

  async connectCDP() {
    let tabs = [];
    for (let i = 0; i < 20; i++) {
      tabs = await new Promise((res, rej) => {
        http.get("http://127.0.0.1:" + CDP_PORT + "/json/list", r => {
          let b = "";
          r.on("data", c => b += c);
          r.on("end", () => { try { res(JSON.parse(b)); } catch { res([]); } });
        }).on("error", rej);
      });
      this.activeTab = tabs.find(t => t.type === "page") || tabs[0];
      if (this.activeTab) break;
      await new Promise(r => setTimeout(r, 250));
    }
    if (!this.activeTab) throw new Error("No page tab available in Chromium");
    console.log("[CloudBrowser] Target tab:", this.activeTab.id, this.activeTab.url);

    this.cdpWs = new WebSocket(this.activeTab.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      this.cdpWs.on("open", res);
      this.cdpWs.on("error", rej);
    });

    this.cdpWs.on("message", raw => {
      try {
        const msg = JSON.parse(raw);
        if (msg.id && this.callbacks.has(msg.id)) {
          const cb = this.callbacks.get(msg.id);
          this.callbacks.delete(msg.id);
          if (msg.error) cb.reject(new Error(msg.error.message));
          else cb.resolve(msg.result);
          return;
        }

        if (msg.method === "Page.screencastFrame") {
          this.lastFrame = msg.params.data;
          this.cdpWs.send(JSON.stringify({
            id: this.reqId++,
            method: "Page.screencastFrameAck",
            params: { sessionId: msg.params.sessionId }
          }));

          const payload = JSON.stringify({
            type: "frame",
            data: msg.params.data,
            metadata: msg.params.metadata
          });
          for (const client of this.clients) {
            if (client.readyState === WebSocket.OPEN) client.send(payload);
          }
        } else if (msg.method === "Page.frameNavigated" && msg.params.frame.parentId === undefined) {
          this.currentUrl = msg.params.frame.url;
          this.broadcastStatus();
        } else if (msg.method === "Page.loadEventFired") {
          this.updateTitleAndStatus();
        }
      } catch (e) {
        console.error("[CDP Message Error]", e);
      }
    });

    await this.send("Page.enable");
    await this.send("Network.enable");
    await this.send("Runtime.enable");
    await this.setResolution(this.deviceMetrics.width, this.deviceMetrics.height);
    await this.send("Page.startScreencast", { format: "jpeg", quality: 80, everyNthFrame: 1 });
    console.log("[CloudBrowser] Screencast active and streaming");
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (!this.cdpWs || this.cdpWs.readyState !== WebSocket.OPEN) {
        return reject(new Error("CDP WebSocket not connected"));
      }
      const id = this.reqId++;
      this.callbacks.set(id, { resolve, reject });
      this.cdpWs.send(JSON.stringify({ id, method, params }));
    });
  }

  async setResolution(width, height) {
    this.deviceMetrics = { width, height };
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width < 600
    });
    try {
      const shot = await this.send("Page.captureScreenshot", { format: "jpeg", quality: 80 });
      if (shot && shot.data) {
        this.lastFrame = shot.data;
        this.broadcastFrame(shot.data, { deviceWidth: width, deviceHeight: height });
      }
    } catch {}
    this.broadcastStatus();
  }

  async inspectPoint(x, y) {
    try {
      const res = await this.send("Runtime.evaluate", {
        expression: `
          (() => {
            const el = document.elementFromPoint(${x}, ${y});
            if (!el) return null;
            function getSelector(elem) {
              if (elem.id) return '#' + elem.id;
              let path = [];
              while (elem && elem.nodeType === Node.ELEMENT_NODE) {
                let selector = elem.nodeName.toLowerCase();
                if (elem.id) {
                  selector += '#' + elem.id;
                  path.unshift(selector);
                  break;
                } else {
                  let sib = elem, nth = 1;
                  while (sib = sib.previousElementSibling) {
                    if (sib.nodeName.toLowerCase() === selector) nth++;
                  }
                  if (nth !== 1) selector += ":nth-of-type(" + nth + ")";
                }
                path.unshift(selector);
                elem = elem.parentNode;
              }
              return path.join(" > ");
            }
            const rect = el.getBoundingClientRect();
            const selection = window.getSelection() ? window.getSelection().toString().trim() : '';
            return {
              tag: el.tagName.toLowerCase(),
              id: el.id || '',
              className: typeof el.className === 'string' ? el.className : '',
              selector: getSelector(el),
              text: (el.innerText || el.textContent || '').trim().slice(0, 150),
              selection: selection.slice(0, 300),
              html: (el.outerHTML || '').slice(0, 350),
              rect: { top: Math.round(rect.top), left: Math.round(rect.left), width: Math.round(rect.width), height: Math.round(rect.height) }
            };
          })()
        `,
        returnByValue: true
      });
      return res?.result?.value || null;
    } catch (e) {
      console.error("[Inspect Error]", e);
      return null;
    }
  }

  async navigate(url) {
    if (!url) return;
    if (!/^https?:\/\//i.test(url) && !url.startsWith("about:")) {
      url = "https://" + url;
    }
    console.log("[CloudBrowser] Navigating to:", url);
    await this.send("Page.navigate", { url });
    this.currentUrl = url;
    this.broadcastStatus();
  }

  async goBack() {
    try { await this.send("Runtime.evaluate", { expression: "history.back()" }); } catch {}
  }

  async goForward() {
    try { await this.send("Runtime.evaluate", { expression: "history.forward()" }); } catch {}
  }

  async reload() {
    try { await this.send("Page.reload", { ignoreCache: true }); } catch {}
  }

  async updateTitleAndStatus() {
    try {
      const res = await this.send("Runtime.evaluate", { expression: "document.title" });
      if (res && res.result && res.result.value) {
        this.currentTitle = res.result.value;
      }
    } catch {}
    this.broadcastStatus();
  }

  broadcastStatus() {
    const payload = JSON.stringify({
      type: "status",
      url: this.currentUrl,
      title: this.currentTitle,
      metrics: this.deviceMetrics
    });
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) client.send(payload);
    }
  }

  async getActivePageSnapshot() {
    let title = this.currentTitle;
    let url = this.currentUrl;
    let text = "";
    let screenshot = this.lastFrame;

    try {
      const res = await this.send("Runtime.evaluate", {
        expression: "document.body ? document.body.innerText.slice(0, 15000) : ''"
      });
      text = res?.result?.value || "";
    } catch {}

    if (!screenshot) {
      try {
        const shot = await this.send("Page.captureScreenshot", { format: "jpeg", quality: 80 });
        screenshot = shot.data;
      } catch {}
    }

    return { url, title, text, screenshotBase64: screenshot };
  }
}

const browser = new CloudBrowser();

const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url, "http://localhost:" + PORT);
  const p = parsed.pathname;

  // CORS headers
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }

  if (p === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({
      status: "ok",
      url: browser.currentUrl,
      title: browser.currentTitle,
      clients: browser.clients.size
    }));
  }

  if (p === "/api/browser/current") {
    try {
      const snap = await browser.getActivePageSnapshot();
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(snap));
    } catch (e) {
      res.writeHead(500, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: e.message }));
    }
  }

  if (p === "/api/browser/navigate" && req.method === "POST") {
    let body = "";
    req.on("data", c => body += c);
    req.on("end", async () => {
      try {
        const json = JSON.parse(body || "{}");
        await browser.navigate(json.url);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, url: browser.currentUrl }));
      } catch (e) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  // Static files for /cloud-browser/
  let filePath = path.join(STATIC_DIR, p === "/" || p === "/cloud-browser" || p === "/cloud-browser/" ? "index.html" : p.replace(/^\/cloud-browser\//, ""));
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const ext = path.extname(filePath).toLowerCase();
    const mime = ext === ".html" ? "text/html" : ext === ".js" ? "application/javascript" : ext === ".css" ? "text/css" : "application/octet-stream";
    res.writeHead(200, { "Content-Type": mime });
    fs.createReadStream(filePath).pipe(res);
  } else {
    // Default fallback to index.html
    const idxPath = path.join(STATIC_DIR, "index.html");
    if (fs.existsSync(idxPath)) {
      res.writeHead(200, { "Content-Type": "text/html" });
      fs.createReadStream(idxPath).pipe(res);
    } else {
      res.writeHead(404);
      res.end("Not found");
    }
  }
});

const wss = new WebSocket.Server({ server });

wss.on("connection", async (ws, req) => {
  browser.clients.add(ws);
  console.log("[WS Client Connected] Total:", browser.clients.size);

  // Send current status immediately
  ws.send(JSON.stringify({
    type: "status",
    url: browser.currentUrl,
    title: browser.currentTitle,
    metrics: browser.deviceMetrics
  }));

  try {
    let frame = browser.lastFrame;
    if (!frame) {
      const snap = await browser.send("Page.captureScreenshot", { format: "jpeg", quality: 80 });
      if (snap && snap.data) {
        browser.lastFrame = snap.data;
        frame = snap.data;
      }
    }
    if (frame && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: "frame",
        data: frame,
        metadata: { deviceWidth: browser.deviceMetrics.width, deviceHeight: browser.deviceMetrics.height }
      }));
    }
  } catch (e) {
    console.warn("[CloudBrowser Initial Frame Warning]", e.message);
  }

  ws.on("message", async raw => {
    try {
      const msg = JSON.parse(raw);
      if (msg.type === "mouse") {
        await browser.send("Input.dispatchMouseEvent", msg.params);
      } else if (msg.type === "keyboard") {
        await browser.send("Input.dispatchKeyEvent", msg.params);
      } else if (msg.type === "navigate") {
        await browser.navigate(msg.url);
      } else if (msg.type === "back") {
        await browser.goBack();
      } else if (msg.type === "forward") {
        await browser.goForward();
      } else if (msg.type === "reload") {
        await browser.reload();
      } else if (msg.type === "resize") {
        await browser.setResolution(msg.width, msg.height);
      } else if (msg.type === "inspect") {
        const item = await browser.inspectPoint(msg.x, msg.y);
        ws.send(JSON.stringify({ type: "inspect_result", data: item }));
      }
    } catch (e) {
      console.error("[WS Client Action Error]", e);
    }
  });

  ws.on("close", () => {
    browser.clients.delete(ws);
    console.log("[WS Client Disconnected] Left:", browser.clients.size);
  });
});

async function main() {
  await browser.init();
  // Default landing page: freelance-hunter prod
  await browser.navigate("https://freelance-hunter.team-big.ru/");

  server.listen(PORT, "127.0.0.1", () => {
    console.log("[CloudBrowser Service] Listening on http://127.0.0.1:" + PORT);
  });
}

main().catch(err => {
  console.error("[CloudBrowser Fatal]", err);
  process.exit(1);
});
