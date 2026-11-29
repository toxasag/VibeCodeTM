(function () {
  if (window.__vtmExtActive) {
    if (typeof window.__vtmExtStop === "function") window.__vtmExtStop();
    return;
  }
  window.__vtmExtActive = true;

  const box = document.createElement("div");
  box.style.cssText = "position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #10b981;background:rgba(16,185,129,0.16);border-radius:4px;display:none;";
  const lbl = document.createElement("div");
  lbl.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;background:#09090b;color:#34d399;border:1px solid #10b981;font:600 11px/1.3 monospace;padding:3px 8px;border-radius:5px;display:none;max-width:340px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-shadow:0 4px 12px rgba(0,0,0,0.4);";
  document.documentElement.appendChild(box);
  document.documentElement.appendChild(lbl);
  const prevCursor = document.documentElement.style.cursor;
  document.documentElement.style.cursor = "crosshair";

  let hovered = null;

  function getSelector(el) {
    if (!el || el.nodeType !== 1) return "";
    if (el.id) return "#" + CSS.escape(el.id);
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement) {
      let sel = cur.nodeName.toLowerCase();
      if (cur.id) { sel += "#" + CSS.escape(cur.id); parts.unshift(sel); break; }
      let sib = cur, nth = 1;
      while ((sib = sib.previousElementSibling)) if (sib.nodeName.toLowerCase() === sel) nth++;
      if (nth > 1) sel += ":nth-of-type(" + nth + ")";
      parts.unshift(sel);
      cur = cur.parentElement;
    }
    return parts.join(" > ");
  }

  function showBanner(text, ok) {
    const t = document.createElement("div");
    t.textContent = text;
    t.style.cssText = `position:fixed;top:16px;right:16px;z-index:2147483647;background:${ok ? "#065f46" : "#991b1b"};color:#fff;padding:8px 14px;border-radius:8px;font:600 12px/1.4 system-ui,sans-serif;box-shadow:0 10px 25px rgba(0,0,0,0.35);`;
    document.documentElement.appendChild(t);
    setTimeout(() => t.remove(), 2600);
  }

  function stop() {
    window.__vtmExtActive = false;
    document.documentElement.style.cursor = prevCursor;
    document.removeEventListener("mousemove", onMove, true);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("keydown", onKey, true);
    box.remove();
    lbl.remove();
  }
  window.__vtmExtStop = stop;

  function onMove(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === box || el === lbl) return;
    hovered = el;
    const r = el.getBoundingClientRect();
    box.style.display = "block";
    box.style.left = r.left + "px";
    box.style.top = r.top + "px";
    box.style.width = r.width + "px";
    box.style.height = r.height + "px";
    const cls = typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : "";
    lbl.textContent = "<" + el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + cls + ">";
    lbl.style.display = "block";
    lbl.style.left = Math.max(4, Math.min(window.innerWidth - 240, r.left)) + "px";
    lbl.style.top = Math.max(4, r.top > 28 ? r.top - 26 : r.bottom + 4) + "px";
  }

  function onClick(e) {
    e.preventDefault();
    e.stopPropagation();
    const el = hovered || document.elementFromPoint(e.clientX, e.clientY);
    if (!el) { stop(); return; }
    const r = el.getBoundingClientRect();
    const sel = window.getSelection ? window.getSelection().toString().trim() : "";
    const payload = {
      type: "vtm_ext_element_picked",
      url: window.location.href,
      title: document.title || "Страница",
      element: {
        tag: el.tagName.toLowerCase(),
        id: el.id || "",
        className: typeof el.className === "string" ? el.className : "",
        selector: getSelector(el),
        text: (el.innerText || el.textContent || "").trim().slice(0, 200),
        selection: sel.slice(0, 300),
        html: (el.outerHTML || "").slice(0, 400),
        rect: { top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height) }
      }
    };
    stop();
    chrome.runtime.sendMessage(payload, (res) => {
      if (res && res.ok) showBanner("🎯 Элемент отправлен в VibeCode!", true);
      else showBanner("Ошибка отправки в VibeCode: " + ((res && (res.error || res.status)) || "проверьте URL/вход"), false);
    });
  }

  function onKey(e) {
    if (e.key === "Escape") { e.preventDefault(); stop(); }
  }

  document.addEventListener("mousemove", onMove, true);
  document.addEventListener("click", onClick, true);
  document.addEventListener("keydown", onKey, true);
})();
