chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === "vtm_ext_element_picked") {
    (async () => {
      try {
        const cfg = await chrome.storage.local.get({
          serverUrl: "https://vc.team-big.ru",
          token: ""
        });
        const baseUrl = String(cfg.serverUrl || "https://vc.team-big.ru").replace(/\/+$/, "");
        let screenshotBase64 = null;
        try {
          screenshotBase64 = await chrome.tabs.captureVisibleTab(sender.tab ? sender.tab.windowId : undefined, { format: "png" });
        } catch {}

        const headers = { "Content-Type": "application/json" };
        if (cfg.token) headers["x-vtm-token"] = cfg.token;

        const resp = await fetch(baseUrl + "/api/inspector/push", {
          method: "POST",
          headers,
          body: JSON.stringify({
            element: msg.element,
            url: msg.url,
            title: msg.title,
            screenshotBase64
          })
        });
        const data = await resp.json().catch(() => ({}));
        sendResponse({ ok: resp.ok && data.ok !== false, status: resp.status, error: data.error });
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command === "toggle-inspect") {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.id) {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["content.js"]
      });
    }
  }
});
