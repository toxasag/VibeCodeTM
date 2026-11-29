const urlInput = document.getElementById("serverUrl");
const tokInput = document.getElementById("token");
const statusEl = document.getElementById("status");

chrome.storage.local.get({ serverUrl: "https://vc.team-big.ru", token: "" }, (cfg) => {
  urlInput.value = cfg.serverUrl || "https://vc.team-big.ru";
  tokInput.value = cfg.token || "";
});

document.getElementById("saveBtn").onclick = () => {
  chrome.storage.local.set({
    serverUrl: urlInput.value.trim() || "https://vc.team-big.ru",
    token: tokInput.value.trim()
  }, () => {
    statusEl.textContent = "Настройки сохранены!";
  });
};

document.getElementById("pickBtn").onclick = async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.id) {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
    window.close();
  }
};
