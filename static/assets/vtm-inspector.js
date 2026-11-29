(function () {
  if (window.__vtmInspectorLoaded) return;
  window.__vtmInspectorLoaded = true;

  let active = false;
  let overlay = null;
  let labelEl = null;
  let hovered = null;

  function ensureOverlay() {
    if (overlay) return;
    overlay = document.createElement('div');
    overlay.id = '__vtm_inspect_box';
    overlay.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #10b981;background:rgba(16,185,129,0.14);border-radius:4px;display:none;transition:all 0.05s ease;';
    labelEl = document.createElement('div');
    labelEl.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;background:#09090b;color:#34d399;border:1px solid #10b981;font:600 11px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;padding:2px 7px;border-radius:4px;display:none;max-width:320px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-shadow:0 4px 12px rgba(0,0,0,0.35);';
    document.documentElement.appendChild(overlay);
    document.documentElement.appendChild(labelEl);
  }

  function getSelector(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return '#' + CSS.escape(el.id);
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement) {
      let sel = cur.nodeName.toLowerCase();
      if (cur.id) {
        sel += '#' + CSS.escape(cur.id);
        parts.unshift(sel);
        break;
      }
      let sib = cur, nth = 1;
      while ((sib = sib.previousElementSibling)) {
        if (sib.nodeName.toLowerCase() === sel) nth++;
      }
      if (nth > 1) sel += ':nth-of-type(' + nth + ')';
      parts.unshift(sel);
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  }

  function formatLabel(el) {
    const tag = el.tagName.toLowerCase();
    const id = el.id ? '#' + el.id : '';
    const cls = typeof el.className === 'string' && el.className.trim()
      ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.')
      : '';
    return '<' + tag + id + cls + '>';
  }

  function setInspect(on) {
    active = Boolean(on);
    ensureOverlay();
    document.documentElement.style.cursor = active ? 'crosshair' : '';
    if (!active) {
      overlay.style.display = 'none';
      labelEl.style.display = 'none';
      hovered = null;
    }
    try {
      window.parent.postMessage({ type: 'vtm_inspect_state', active }, '*');
    } catch {}
  }

  document.addEventListener('mousemove', function (e) {
    if (!active) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === overlay || el === labelEl) return;
    hovered = el;
    const r = el.getBoundingClientRect();
    overlay.style.display = 'block';
    overlay.style.left = r.left + 'px';
    overlay.style.top = r.top + 'px';
    overlay.style.width = r.width + 'px';
    overlay.style.height = r.height + 'px';

    labelEl.textContent = formatLabel(el);
    labelEl.style.display = 'block';
    labelEl.style.left = Math.max(4, Math.min(window.innerWidth - 220, r.left)) + 'px';
    labelEl.style.top = Math.max(4, r.top > 26 ? r.top - 24 : r.bottom + 4) + 'px';
  }, true);

  document.addEventListener('click', function (e) {
    if (!active) return;
    e.preventDefault();
    e.stopPropagation();
    const el = hovered || document.elementFromPoint(e.clientX, e.clientY);
    if (!el) return;
    const r = el.getBoundingClientRect();
    const sel = window.getSelection ? window.getSelection().toString().trim() : '';
    const data = {
      tag: el.tagName.toLowerCase(),
      id: el.id || '',
      className: typeof el.className === 'string' ? el.className : '',
      selector: getSelector(el),
      text: (el.innerText || el.textContent || '').trim().slice(0, 200),
      selection: sel.slice(0, 300),
      html: (el.outerHTML || '').slice(0, 400),
      rect: { top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height) }
    };
    let pageUrl = window.location.href;
    if (pageUrl.includes('/live-proxy')) {
      try {
        const u = new URL(pageUrl);
        pageUrl = u.searchParams.get('url') || pageUrl;
      } catch {}
    }
    try {
      window.parent.postMessage({
        type: 'cloud_browser_element_selected',
        element: data,
        url: pageUrl,
        title: document.title || 'Страница'
      }, '*');
    } catch {}
    setInspect(false);
  }, true);

  document.addEventListener('keydown', function (e) {
    if (active && e.key === 'Escape') {
      e.preventDefault();
      setInspect(false);
    }
    if (e.altKey && e.shiftKey && (e.key === 'E' || e.key === 'e' || e.code === 'KeyE')) {
      e.preventDefault();
      setInspect(!active);
    }
  }, true);

  window.addEventListener('message', function (e) {
    if (!e.data || typeof e.data !== 'object') return;
    if (e.data.type === 'vtm_toggle_inspect') {
      setInspect(typeof e.data.active === 'boolean' ? e.data.active : !active);
    }
  });
})();
