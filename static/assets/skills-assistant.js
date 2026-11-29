/**
 * skills-assistant.js - Twenty CRM Style AI Skills Advisor & Meta-Prompt Synthesizer
 * 
 * Production-grade UI matching Twenty CRM design system:
 * - Minimalist monochromatic grayscale (#141416 / #18181b, rgba(255,255,255,0.08) borders)
 * - Inter/system typography, clean status chips with outline
 * - High-contrast Twenty primary action buttons
 * - Context-aware (detects project AGENTS.md & session history from DOM)
 * - Unlimited semantic skills (any count needed) & active MCP tools
 * - GAP-analysis (detects missing tools/APIs)
 * - Meta-Prompt 7-section prompt synthesis with Self-Critic
 * - Real-time keystroke tracking with instant state invalidation on prompt change
 * - MULTIMODAL: captures pasted/dragged screenshots in composer & passes them to Gemini 3.8 Flash
 */

(function() {
  console.log('[VibeSkills] Initializing Twenty CRM Style Multimodal AI Advisor v2.2...');

  let activeState = {
    isOpen: false,
    isSynthesizing: false,
    lastPrompt: '',
    lastResult: null,
    currentProject: '',
    currentSessionId: '',
    attachedImages: [] // array of data:image base64 strings
  };

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getComposerTextarea() {
    return document.querySelector('textarea.resize-none') || 
           document.querySelector('textarea[placeholder*="Enter"]') ||
           document.querySelector('textarea.block.w-full') ||
           document.querySelector('textarea');
  }

  function setComposerText(val) {
    const input = getComposerTextarea();
    if (!input) return false;
    try {
      const proto = Object.getPrototypeOf(input);
      const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set ||
                           Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
      if (nativeSetter) {
        nativeSetter.call(input, val);
      } else {
        input.value = val;
      }
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));

      // Auto-grow
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 400) + 'px';
      return true;
    } catch(err) {
      console.error('[VibeSkills] Failed to set text:', err);
      input.value = val;
      return true;
    }
  }

  function detectProjectAndSession() {
    let currentSessionId = '';
    let currentProject = '';
    let sessionName = '';

    try {
      // 0. REACT FIBER DIRECT INSPECTION (Наивысший приоритет, 100% достоверность из React)
      const composerEl = document.querySelector('textarea, [contenteditable="true"], form');
      const activeSidebarItem = document.querySelector(
        'aside [class*="bg-emerald"], aside [class*="text-emerald"], [class*="sidebar"] [class*="bg-emerald"]'
      );
      const activeTabEl = document.querySelector(
        'header .bg-emerald-500\\/10, header [class*="text-emerald"], [role="tablist"] [class*="bg-emerald"], .vtm-tab-current, [role="tab"][aria-selected="true"]'
      );

      const candidateEls = [composerEl, activeSidebarItem, activeTabEl].filter(Boolean);
      for (const el of candidateEls) {
        const fiberKey = Object.keys(el).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
        if (fiberKey) {
          let curr = el[fiberKey];
          let depth = 0;
          while (curr && depth < 35) {
            const memo = curr.memoizedProps;
            if (memo) {
              if (memo.session && (memo.session.id || memo.session.project_path || memo.session.projectPath)) {
                currentSessionId = memo.session.id || currentSessionId;
                sessionName = memo.session.name || sessionName;
                const p = memo.session.projectPath || memo.session.project_path || '';
                if (p) {
                  const m = p.match(/\/projects\/([^\/\s"']+)/);
                  if (m && m[1]) currentProject = m[1].trim();
                  else currentProject = p.trim();
                }
                break;
              }
              if (memo.activeSessionId && !currentSessionId) {
                currentSessionId = memo.activeSessionId;
              }
            }
            curr = curr.return;
            depth++;
          }
        }
        if (currentProject) break;
      }

      // 1. DIRECT STORE ACCESS: Absolute source of truth from VibeCode global app state
      if (!currentProject && typeof window.__vf_getAppState === 'function') {
        const state = window.__vf_getAppState();
        if (state) {
          const sid = state.activeSessionId;
          if (sid) {
            currentSessionId = sid;
            const all = [...(state.sessions || []), ...(state.serverSessions || []), ...(state.homeSessions || [])];
            const found = all.find(s => s && s.id === sid);
            if (found) {
              sessionName = found.name || sessionName;
              const pPath = found.projectPath || found.project_path || found.path || '';
              if (pPath) {
                const m = pPath.match(/\/projects\/([^\/\s"']+)/);
                if (m && m[1]) currentProject = m[1].trim();
                else if (!pPath.includes('/')) currentProject = pPath.trim();
              }
            }
          }
        }
      }

      // 2. SIDEBAR ACTIVE SESSION ITEM (По тексту "сервис центр \n Solo · voxly · 16м")
      if (activeSidebarItem) {
        const fullText = (activeSidebarItem.textContent || '').trim();
        if (!sessionName) {
          const lines = fullText.split('\n').map(l => l.trim()).filter(Boolean);
          if (lines.length > 0) sessionName = lines[0];
        }
        if (!currentProject) {
          const mDot = fullText.match(/(?:Solo|Orchestrator|Swarm|Fusion)\s*·\s*([a-zA-Z0-9_\-\.]+)\s*·/i);
          if (mDot && mDot[1]) {
            currentProject = mDot[1].trim();
          }
        }
      }

      // 3. ACTIVE SESSION TAB
      if (!sessionName && activeTabEl) {
        const cleanTabText = activeTabEl.textContent.replace(/×|\+/g, '').trim();
        if (cleanTabText) sessionName = cleanTabText;
      }

      // 4. NEW SESSION SCREEN (СТРОГО ТОЛЬКО ЕСЛИ ЧАТ НЕ ОТКРЫТ и пользователь реально на экране "Новая сессия")
      const isChatActive = Boolean(document.querySelector('textarea, [contenteditable="true"]'));
      if (!currentProject && !isChatActive) {
        const h1 = document.querySelector('h1.flex.flex-wrap, h1');
        if (h1 && (h1.textContent.includes('Проект:') || h1.textContent.includes('сессия') || h1.textContent.includes('Папка проекта'))) {
          const projBtn = h1.querySelector('button');
          if (projBtn) {
            const t = (projBtn.getAttribute('title') || '') + ' ' + (projBtn.textContent || '');
            if (t.includes('/home/vibecodetm/projects/')) {
              const m = t.match(/\/home\/vibecodetm\/projects\/([^\/\s"']+)/);
              if (m && m[1]) currentProject = m[1].trim();
            } else {
              const clean = projBtn.textContent.replace(/^📁\s*/, '').replace(/˅|▼|\^/g, '').trim();
              if (clean && clean !== 'Папка проекта' && !clean.includes('сессия')) {
                currentProject = clean;
              }
            }
          }
        }
      }

      // 5. Normalization: voxly -> GETVOXLY
      if (currentProject && currentProject.toLowerCase() === 'voxly') {
        currentProject = 'GETVOXLY';
      }

      if (currentProject) {
        window.__vf_detectedProject = currentProject;
        window.__vf_detectedProjectSid = currentSessionId || '';
        window.__vf_detectedSessionName = sessionName || '';
      }
    } catch(e) {
      console.warn('[detectProjectAndSession] error:', e);
    }

    activeState.currentProject = currentProject || '';
    activeState.currentSessionId = currentSessionId || '';
    activeState.currentSessionName = sessionName || '';
    return { project: activeState.currentProject, sessionId: activeState.currentSessionId, sessionName: activeState.currentSessionName };
  }

  const blobToDataUrlMap = new Map();
  const blobInFlightSet = new Set();
  let lastSeenDomChipCount = 0;

  function formatScreenshotCount(n) {
    const abs = Math.abs(n) % 100;
    const last = abs % 10;
    if (abs > 10 && abs < 20) return `${n} скриншотов`;
    if (last === 1) return `${n} скриншот`;
    if (last >= 2 && last <= 4) return `${n} скриншота`;
    return `${n} скриншотов`;
  }

  function isImageFilename(name) {
    if (!name || typeof name !== 'string') return false;
    return /\.(png|jpe?g|webp|gif|bmp|svg|avif|heic|tiff?)$/i.test(name.trim()) ||
           /^(screenshot|genadich|снимок|экран|screen|image|img|photo|paste)/i.test(name.trim());
  }

  function getComposerAttachmentChips() {
    const chips = [];
    try {
      const strips = Array.from(document.querySelectorAll('[data-testid="composer-attachments"], [data-testid="message-attachments"]'));
      for (const strip of strips) {
        if (strip.closest && strip.closest('aside, nav, header, #vtm-twenty-skills-advisor')) continue;
        
        // Find chip candidates: either direct children or descendants with title / remove button / img
        let itemDivs = Array.from(strip.querySelectorAll('div[title]')).filter(el => {
          return el !== strip && (el.querySelector('img') || el.querySelector('svg') || el.querySelector('button'));
        });
        
        if (itemDivs.length === 0) {
          const removeBtns = Array.from(strip.querySelectorAll('button')).filter(b => {
            const txt = (b.textContent || '').trim();
            const t = (b.getAttribute('title') || '').toLowerCase();
            return txt === '✕' || txt === '×' || t.includes('убрать') || t.includes('remove');
          });
          if (removeBtns.length > 0) {
            itemDivs = removeBtns.map(b => b.parentElement || b).filter(Boolean);
          } else {
            itemDivs = Array.from(strip.children || []).filter(el =>
              (!el.tagName || el.tagName === 'DIV') &&
              ((el.getAttribute && el.getAttribute('title')) || (el.querySelector && (el.querySelector('img') || el.querySelector('svg') || el.querySelector('p[title]'))))
            );
          }
        }

        for (const chip of itemDivs) {
          const pTitleEl = chip.querySelector ? (chip.querySelector('p[title]') || chip.querySelector('[title]')) : null;
          const rawTitle = (chip.getAttribute && chip.getAttribute('title')) ||
                           (pTitleEl && pTitleEl.getAttribute && pTitleEl.getAttribute('title')) ||
                           (pTitleEl && pTitleEl.textContent) || '';
          const title = String(rawTitle).trim();
          const imgEl = chip.querySelector ? chip.querySelector('img') : null;
          const svgEl = chip.querySelector ? chip.querySelector('svg') : null;
          const svgHtml = (chip.innerHTML || '') + (svgEl && svgEl.innerHTML ? svgEl.innerHTML : '');
          const hasImageSvg = svgHtml.includes('M4 17l5-5');
          const imgSrc = imgEl ? ((imgEl.getAttribute && imgEl.getAttribute('src')) || imgEl.src || '') : '';
          if (imgEl || isImageFilename(title) || hasImageSvg || imgSrc) {
            chips.push({
              element: chip,
              name: title || (imgEl && imgEl.getAttribute && imgEl.getAttribute('alt')) || '',
              imgSrc: imgSrc
            });
          }
        }
      }
    } catch(e) {}
    return chips;
  }

  function getAttachedImageNames() {
    const chips = getComposerAttachmentChips();
    const names = [];
    for (const c of chips) {
      if (c.name) names.push(c.name);
    }
    return names;
  }

  function convertBlobUrlToDataUrl(blobUrl) {
    if (!blobUrl || !blobUrl.startsWith('blob:')) return;
    if (blobToDataUrlMap.has(blobUrl) || blobInFlightSet.has(blobUrl)) return;
    blobInFlightSet.add(blobUrl);
    fetch(blobUrl)
      .then(r => r.blob())
      .then(blob => {
        const reader = new FileReader();
        reader.onload = ev => {
          const dataUrl = ev.target && ev.target.result;
          if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
            blobToDataUrlMap.set(blobUrl, dataUrl);
            if (!activeState.attachedImages.includes(dataUrl)) {
              activeState.attachedImages.push(dataUrl);
            }
            renderAttachedImagesBadge();
      ensureSendButtonDirectHook();
          }
        };
        reader.readAsDataURL(blob);
      })
      .catch(() => {})
      .finally(() => {
        blobInFlightSet.delete(blobUrl);
      });
  }

  function scanComposerDomImages() {
    const found = [];
    try {
      const chips = getComposerAttachmentChips();
      if (lastSeenDomChipCount > 0 && chips.length === 0) {
        activeState.attachedImages = [];
        blobToDataUrlMap.clear();
      }
      lastSeenDomChipCount = chips.length;

      for (const chip of chips) {
        if (chip.imgSrc) {
          if (chip.imgSrc.startsWith('data:image/')) {
            if (!found.includes(chip.imgSrc)) found.push(chip.imgSrc);
          } else if (chip.imgSrc.startsWith('blob:')) {
            if (blobToDataUrlMap.has(chip.imgSrc)) {
              const converted = blobToDataUrlMap.get(chip.imgSrc);
              if (converted && !found.includes(converted)) found.push(converted);
            } else {
              convertBlobUrlToDataUrl(chip.imgSrc);
            }
          }
        }
      }

      const textarea = getComposerTextarea();
      if (textarea) {
        const composer = textarea.closest('.vtm-composer-float') || textarea.closest('form') || (textarea.parentElement && textarea.parentElement.parentElement) || textarea.parentElement;
        if (composer) {
          const imgs = Array.from(composer.querySelectorAll('img[src^="data:image"], img[src^="blob:"]'));
          for (const img of imgs) {
            if (img.closest('aside, nav, header, [class*="avatar"], #vtm-twenty-skills-advisor')) continue;
            const src = img.src || img.getAttribute('src') || '';
            if (src.startsWith('data:image/')) {
              if (!found.includes(src)) found.push(src);
            } else if (src.startsWith('blob:')) {
              if (blobToDataUrlMap.has(src)) {
                const converted = blobToDataUrlMap.get(src);
                if (converted && !found.includes(converted)) found.push(converted);
              } else {
                convertBlobUrlToDataUrl(src);
              }
            }
          }
        }
      }
    } catch(e) {}
    return found;
  }

  function clearComposerDomAttachments() {
    try {
      const removeBtns = document.querySelectorAll('[data-testid="composer-attachments"] button[title*="Убрать"], [data-testid="composer-attachments"] button[aria-label*="Убрать"], [data-testid="composer-attachments"] button[title*="remove" i], .vtm-composer-float button[title*="Убрать"]');
      removeBtns.forEach(btn => {
        if (!btn.closest('#vtm-twenty-skills-advisor')) {
          try { btn.click(); } catch(e) {}
        }
      });
    } catch(e) {}
  }

  function resetAllState(reason = "submit") {
    activeState.lastPrompt = "";
    activeState.lastResult = null;
    activeState.attachedImages = [];
    blobToDataUrlMap.clear();
    lastSeenDomChipCount = 0;

    // Clear composer attachments in DOM if any
    clearComposerDomAttachments();

    // 1. Immediately hide image badge in Twenty AI Advisor bar
    const badge = document.getElementById("vtm-twenty-img-badge");
    if (badge) {
      badge.style.display = "none";
      badge.innerHTML = "";
    }

    // 2. Reset pills row back to placeholder
    const pillsRow = document.getElementById("vtm-twenty-pills-row");
    if (pillsRow) {
      pillsRow.innerHTML = '';
    }

    // 3. Reset drawer preview and metadata
    const previewBox = document.getElementById("vtm-twenty-preview-box");
    if (previewBox) {
      previewBox.textContent = "Нажмите «Синтезировать ТЗ» для создания глубокого промпта на основе текста, скриншотов и контекста проекта.";
    }

    const drawerTitle = document.getElementById("vtm-twenty-drawer-title");
    if (drawerTitle) {
      drawerTitle.textContent = "Готовое инженерное ТЗ (Meta-Prompt)";
    }

    const drawerMeta = document.getElementById("vtm-twenty-drawer-meta");
    if (drawerMeta) {
      drawerMeta.textContent = "7 блоков • Result-First • Live Proof";
    }

    const gapAlert = document.getElementById("vtm-twenty-gap-alert");
    if (gapAlert) {
      gapAlert.style.display = "none";
    }

    // 4. Close drawer
    setDrawerOpen(false);
  }

  function getAllAvailableImages() {
    const domImgs = scanComposerDomImages();
    const validBase64 = [...activeState.attachedImages, ...domImgs].filter(
      img => typeof img === 'string' && img.startsWith('data:image/')
    );
    const set = new Set(validBase64);
    const chips = getComposerAttachmentChips();
    const list = Array.from(set);
    if (chips.length > 0 && list.length > chips.length) {
      return list.slice(-chips.length);
    }
    return list.slice(0, 10);
  }

  function getAttachedScreenshotsCount() {
    const chips = getComposerAttachmentChips();
    const imgs = getAllAvailableImages();
    if (chips.length > 0) {
      return chips.length;
    }
    return imgs.length;
  }

  function renderAttachedImagesBadge() {
    const badge = document.getElementById('vtm-twenty-img-badge');
    if (!badge) return;
    scanComposerDomImages();
    const count = getAttachedScreenshotsCount();
    if (count > 0) {
      badge.innerHTML = `<span>🖼️</span><span>${formatScreenshotCount(count)}</span><span id="vtm-twenty-img-clear" style="margin-left:3px;cursor:pointer;opacity:0.7;">✕</span>`;
      badge.style.display = 'inline-flex';
      const clearBtn = document.getElementById('vtm-twenty-img-clear');
      if (clearBtn) {
        clearBtn.onclick = (e) => {
          e.stopPropagation();
          resetAllState("manual_badge_clear");
        };
      }
    } else {
      badge.style.display = 'none';
      badge.innerHTML = '';
    }
  }


  function ensureSkillsAdvisorStyles() {
    let style = document.getElementById('vtm-skills-advisor-theme-styles');
    if (!style) {
      style = document.createElement('style');
      style.id = 'vtm-skills-advisor-theme-styles';
      document.head.appendChild(style);
    }
    style.textContent = `
      /* =========================================================================
         VibeCode AI Advisor — Native Adaptive Theme & Sizing (https://vibecode.team-big.ru)
         ========================================================================= */

      /* 1. Base Container */
      #vtm-twenty-skills-advisor {
        margin-bottom: 8px !important;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Inter", sans-serif !important;
        background: #ffffff !important;
        border: 1px solid #e2e8f0 !important;
        border-radius: 12px !important;
        padding: 9px 13px !important;
        color: #0f172a !important;
        box-shadow: 0 4px 16px -2px rgba(15, 23, 42, 0.05), 0 1px 3px rgba(0, 0, 0, 0.03) !important;
        transition: all 0.2s cubic-bezier(0.16, 1, 0.3, 1) !important;
        font-size: 12px !important;
      }

      :root.dark #vtm-twenty-skills-advisor,
      html.dark #vtm-twenty-skills-advisor,
      .dark #vtm-twenty-skills-advisor {
        background: #18181b !important;
        border-color: rgba(255, 255, 255, 0.12) !important;
        color: #f4f4f5 !important;
        box-shadow: 0 4px 16px -2px rgba(0, 0, 0, 0.4) !important;
      }

      /* 2. Top Bar Title & Badges */
      .vtm-advisor-header {
        display: flex !important;
        align-items: center !important;
        justify-content: space-between !important;
        gap: 8px !important;
        flex-wrap: wrap !important;
      }

      .vtm-advisor-brand {
        display: flex !important;
        align-items: center !important;
        gap: 6px !important;
        font-weight: 700 !important;
        font-size: 12px !important;
        color: #0f172a !important;
        letter-spacing: -0.01em !important;
      }
      :root.dark .vtm-advisor-brand,
      html.dark .vtm-advisor-brand,
      .dark .vtm-advisor-brand {
        color: #ffffff !important;
      }

      #vtm-twenty-proj-badge {
        font-size: 10px !important;
        font-weight: 700 !important;
        color: #334155 !important;
        background: #f1f5f9 !important;
        border: 1px solid #cbd5e1 !important;
        border-radius: 5px !important;
        padding: 2px 7px !important;
        letter-spacing: 0.02em !important;
      }
      :root.dark #vtm-twenty-proj-badge,
      html.dark #vtm-twenty-proj-badge,
      .dark #vtm-twenty-proj-badge {
        color: #e4e4e7 !important;
        background: rgba(255, 255, 255, 0.08) !important;
        border-color: rgba(255, 255, 255, 0.15) !important;
      }

      #vtm-twenty-img-badge {
        font-size: 10px !important;
        font-weight: 600 !important;
        color: #0284c7 !important;
        background: #e0f2fe !important;
        border: 1px solid #bae6fd !important;
        border-radius: 5px !important;
        padding: 2px 7px !important;
        display: inline-flex !important;
        align-items: center !important;
        gap: 3px !important;
      }
      :root.dark #vtm-twenty-img-badge,
      html.dark #vtm-twenty-img-badge,
      .dark #vtm-twenty-img-badge {
        color: #38bdf8 !important;
        background: rgba(56, 189, 248, 0.12) !important;
        border-color: rgba(56, 189, 248, 0.3) !important;
      }

      .vtm-advisor-placeholder {
        font-size: 11px !important;
        color: #64748b !important;
        font-style: italic !important;
      }
      :root.dark .vtm-advisor-placeholder,
      html.dark .vtm-advisor-placeholder,
      .dark .vtm-advisor-placeholder {
        color: #71717a !important;
      }

      /* 3. Action Buttons in Header */
      #vtm-twenty-catalog-btn {
        background: #f8fafc !important;
        color: #1e293b !important;
        font-size: 11px !important;
        font-weight: 500 !important;
        padding: 5px 11px !important;
        border-radius: 7px !important;
        border: 1px solid #cbd5e1 !important;
        cursor: pointer !important;
        display: inline-flex !important;
        align-items: center !important;
        gap: 5px !important;
        box-shadow: 0 1px 2px rgba(0,0,0,0.03) !important;
        transition: all 0.15s ease !important;
      }
      #vtm-twenty-catalog-btn:hover {
        background: #f1f5f9 !important;
        border-color: #94a3b8 !important;
        color: #0f172a !important;
      }
      :root.dark #vtm-twenty-catalog-btn,
      html.dark #vtm-twenty-catalog-btn,
      .dark #vtm-twenty-catalog-btn {
        background: rgba(255, 255, 255, 0.06) !important;
        color: #f4f4f5 !important;
        border-color: rgba(255, 255, 255, 0.12) !important;
      }
      :root.dark #vtm-twenty-catalog-btn:hover,
      html.dark #vtm-twenty-catalog-btn:hover,
      .dark #vtm-twenty-catalog-btn:hover {
        background: rgba(255, 255, 255, 0.1) !important;
      }

      #vtm-twenty-synth-btn {
        background: linear-gradient(135deg, #10b981 0%, #059669 100%) !important;
        color: #ffffff !important;
        font-size: 11px !important;
        font-weight: 600 !important;
        padding: 5px 13px !important;
        border-radius: 7px !important;
        border: 1px solid #047857 !important;
        cursor: pointer !important;
        display: inline-flex !important;
        align-items: center !important;
        gap: 5px !important;
        box-shadow: 0 2px 6px rgba(16, 185, 129, 0.25) !important;
        transition: all 0.15s ease !important;
      }
      #vtm-twenty-synth-btn:hover {
        box-shadow: 0 4px 12px rgba(16, 185, 129, 0.35) !important;
        filter: brightness(1.05) !important;
      }
      :root.dark #vtm-twenty-synth-btn,
      html.dark #vtm-twenty-synth-btn,
      .dark #vtm-twenty-synth-btn {
        background: #ffffff !important;
        color: #09090b !important;
        border-color: rgba(255, 255, 255, 0.2) !important;
        box-shadow: 0 1px 3px rgba(0,0,0,0.2) !important;
      }

      #vtm-twenty-toggle-drawer {
        background: #f8fafc !important;
        color: #64748b !important;
        border: 1px solid #e2e8f0 !important;
        border-radius: 7px !important;
        padding: 5px 8px !important;
        cursor: pointer !important;
        font-size: 10px !important;
        display: inline-flex !important;
        align-items: center !important;
        transition: all 0.15s ease !important;
      }
      #vtm-twenty-toggle-drawer:hover {
        background: #f1f5f9 !important;
        color: #0f172a !important;
      }
      :root.dark #vtm-twenty-toggle-drawer,
      html.dark #vtm-twenty-toggle-drawer,
      .dark #vtm-twenty-toggle-drawer {
        background: rgba(255, 255, 255, 0.05) !important;
        color: #a1a1aa !important;
        border-color: rgba(255, 255, 255, 0.1) !important;
      }

      /* 4. Pills */
      .vtm-advisor-pill-skill {
        display: inline-flex !important;
        align-items: center !important;
        gap: 4px !important;
        background: #f8fafc !important;
        border: 1px solid #e2e8f0 !important;
        color: #0f172a !important;
        font-size: 11px !important;
        font-weight: 500 !important;
        border-radius: 6px !important;
        padding: 3px 8px !important;
        white-space: nowrap !important;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.02) !important;
        transition: all 0.15s ease !important;
      }
      .vtm-advisor-pill-skill:hover {
        background: #f1f5f9 !important;
        border-color: #cbd5e1 !important;
      }
      .vtm-advisor-pill-skill-rel {
        color: #64748b !important;
        font-size: 10px !important;
        font-weight: 600 !important;
      }
      :root.dark .vtm-advisor-pill-skill,
      html.dark .vtm-advisor-pill-skill,
      .dark .vtm-advisor-pill-skill {
        background: rgba(255, 255, 255, 0.05) !important;
        border-color: rgba(255, 255, 255, 0.12) !important;
        color: #f4f4f5 !important;
      }
      :root.dark .vtm-advisor-pill-skill-rel,
      html.dark .vtm-advisor-pill-skill-rel,
      .dark .vtm-advisor-pill-skill-rel {
        color: #a1a1aa !important;
      }

      .vtm-advisor-pill-mcp {
        display: inline-flex !important;
        align-items: center !important;
        gap: 3px !important;
        background: #eff6ff !important;
        border: 1px solid #bfdbfe !important;
        color: #1d4ed8 !important;
        font-size: 11px !important;
        font-weight: 500 !important;
        border-radius: 6px !important;
        padding: 3px 8px !important;
        white-space: nowrap !important;
        transition: all 0.15s ease !important;
      }
      .vtm-advisor-pill-mcp:hover {
        background: #dbeafe !important;
        border-color: #93c5fd !important;
      }
      :root.dark .vtm-advisor-pill-mcp,
      html.dark .vtm-advisor-pill-mcp,
      .dark .vtm-advisor-pill-mcp {
        background: rgba(59, 130, 246, 0.12) !important;
        border-color: rgba(59, 130, 246, 0.3) !important;
        color: #93c5fd !important;
      }

      .vtm-advisor-pill-gap {
        display: inline-flex !important;
        align-items: center !important;
        gap: 3px !important;
        background: #fffbeb !important;
        border: 1px solid #fde68a !important;
        color: #b45309 !important;
        font-size: 11px !important;
        font-weight: 500 !important;
        border-radius: 6px !important;
        padding: 3px 8px !important;
        cursor: pointer !important;
        transition: all 0.15s ease !important;
      }
      .vtm-advisor-pill-gap:hover {
        background: #fef3c7 !important;
        border-color: #fcd34d !important;
      }
      :root.dark .vtm-advisor-pill-gap,
      html.dark .vtm-advisor-pill-gap,
      .dark .vtm-advisor-pill-gap {
        background: rgba(245, 158, 11, 0.12) !important;
        border-color: rgba(245, 158, 11, 0.35) !important;
        color: #fcd34d !important;
      }

      /* 5. Drawer & Preview Box */
      #vtm-twenty-drawer {
        margin-top: 10px !important;
        border-top: 1px solid #e2e8f0 !important;
        padding-top: 10px !important;
        flex-direction: column !important;
        gap: 10px !important;
      }
      :root.dark #vtm-twenty-drawer,
      html.dark #vtm-twenty-drawer,
      .dark #vtm-twenty-drawer {
        border-top-color: rgba(255, 255, 255, 0.08) !important;
      }

      #vtm-twenty-gap-alert {
        background: #fffbeb !important;
        border: 1px solid #fde68a !important;
        border-radius: 8px !important;
        padding: 8px 12px !important;
        font-size: 11px !important;
        color: #92400e !important;
        display: flex !important;
        align-items: center !important;
        justify-content: space-between !important;
        gap: 8px !important;
      }
      :root.dark #vtm-twenty-gap-alert,
      html.dark #vtm-twenty-gap-alert,
      .dark #vtm-twenty-gap-alert {
        background: rgba(245, 158, 11, 0.12) !important;
        border-color: rgba(245, 158, 11, 0.35) !important;
        color: #fbbf24 !important;
      }

      #vtm-twenty-drawer-title {
        font-size: 13px !important;
        font-weight: 700 !important;
        color: #0f172a !important;
      }
      :root.dark #vtm-twenty-drawer-title,
      html.dark #vtm-twenty-drawer-title,
      .dark #vtm-twenty-drawer-title {
        color: #ffffff !important;
      }

      #vtm-twenty-drawer-meta {
        font-size: 11px !important;
        color: #64748b !important;
        font-weight: 500 !important;
      }
      :root.dark #vtm-twenty-drawer-meta,
      html.dark #vtm-twenty-drawer-meta,
      .dark #vtm-twenty-drawer-meta {
        color: #a1a1aa !important;
      }

      /* PREVIEW BOX — TALLER, COMFORTABLE TO READ, RESIZABLE */
      #vtm-twenty-preview-box {
        background: #f8fafc !important;
        border: 1px solid #cbd5e1 !important;
        border-radius: 10px !important;
        padding: 16px 18px !important;
        font-size: 12.5px !important;
        line-height: 1.65 !important;
        color: #0f172a !important;
        height: 480px !important;
        min-height: 320px !important;
        max-height: 82vh !important;
        resize: vertical !important;
        overflow-y: auto !important;
        white-space: pre-wrap !important;
        font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Monaco, Consolas, monospace !important;
        box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.03) !important;
      }
      :root.dark #vtm-twenty-preview-box,
      html.dark #vtm-twenty-preview-box,
      .dark #vtm-twenty-preview-box {
        background: #09090b !important;
        border-color: rgba(255, 255, 255, 0.12) !important;
        color: #f4f4f5 !important;
        box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.5) !important;
      }

      /* Expand Height Toggle Button */
      .vtm-advisor-expand-btn {
        background: #f1f5f9 !important;
        color: #475569 !important;
        border: 1px solid #cbd5e1 !important;
        font-size: 11px !important;
        font-weight: 500 !important;
        padding: 3px 8px !important;
        border-radius: 6px !important;
        cursor: pointer !important;
        display: inline-flex !important;
        align-items: center !important;
        gap: 4px !important;
        transition: all 0.15s ease !important;
      }
      .vtm-advisor-expand-btn:hover {
        background: #e2e8f0 !important;
        color: #0f172a !important;
      }
      :root.dark .vtm-advisor-expand-btn,
      html.dark .vtm-advisor-expand-btn,
      .dark .vtm-advisor-expand-btn {
        background: rgba(255, 255, 255, 0.06) !important;
        color: #a1a1aa !important;
        border-color: rgba(255, 255, 255, 0.12) !important;
      }
      :root.dark .vtm-advisor-expand-btn:hover,
      html.dark .vtm-advisor-expand-btn:hover,
      .dark .vtm-advisor-expand-btn:hover {
        background: rgba(255, 255, 255, 0.1) !important;
        color: #ffffff !important;
      }

      /* 6. Action Footer */
      #vtm-twenty-apply-btn {
        background: #10b981 !important;
        color: #ffffff !important;
        font-weight: 600 !important;
        font-size: 12px !important;
        padding: 7px 16px !important;
        border-radius: 8px !important;
        border: none !important;
        cursor: pointer !important;
        box-shadow: 0 2px 6px rgba(16, 185, 129, 0.25) !important;
        transition: all 0.15s ease !important;
      }
      #vtm-twenty-apply-btn:hover {
        background: #059669 !important;
        box-shadow: 0 4px 10px rgba(16, 185, 129, 0.35) !important;
      }

      #vtm-twenty-copy-btn {
        background: #f1f5f9 !important;
        color: #1e293b !important;
        font-size: 12px !important;
        font-weight: 500 !important;
        padding: 7px 14px !important;
        border-radius: 8px !important;
        border: 1px solid #cbd5e1 !important;
        cursor: pointer !important;
        transition: all 0.15s ease !important;
      }
      #vtm-twenty-copy-btn:hover {
        background: #e2e8f0 !important;
        color: #0f172a !important;
      }
      :root.dark #vtm-twenty-copy-btn,
      html.dark #vtm-twenty-copy-btn,
      .dark #vtm-twenty-copy-btn {
        background: rgba(255, 255, 255, 0.06) !important;
        color: #e4e4e7 !important;
        border-color: rgba(255, 255, 255, 0.12) !important;
      }
      :root.dark #vtm-twenty-copy-btn:hover,
      html.dark #vtm-twenty-copy-btn:hover,
      .dark #vtm-twenty-copy-btn:hover {
        background: rgba(255, 255, 255, 0.1) !important;
      }

      #vtm-twenty-close-drawer {
        background: transparent !important;
        color: #64748b !important;
        font-size: 12px !important;
        border: none !important;
        cursor: pointer !important;
        padding: 6px 10px !important;
        border-radius: 6px !important;
        transition: all 0.15s ease !important;
      }
      #vtm-twenty-close-drawer:hover {
        background: rgba(0, 0, 0, 0.05) !important;
        color: #0f172a !important;
      }
      :root.dark #vtm-twenty-close-drawer,
      html.dark #vtm-twenty-close-drawer,
      .dark #vtm-twenty-close-drawer {
        color: #71717a !important;
      }
      :root.dark #vtm-twenty-close-drawer:hover,
      html.dark #vtm-twenty-close-drawer:hover,
      .dark #vtm-twenty-close-drawer:hover {
        color: #f4f4f5 !important;
      }
    `;
  }

  function createOrGetContainer() {
    ensureSkillsAdvisorStyles();
    const taskInput = getComposerTextarea();
    if (!taskInput) return null;

    let existingBar = document.getElementById('vtm-twenty-skills-advisor');
    if (existingBar) return existingBar;

    const composerContainer = taskInput.closest('.vtm-composer-float') || 
                              taskInput.closest('form') || 
                              taskInput.parentElement;
    if (!composerContainer || !composerContainer.parentElement) return null;

    const bar = document.createElement('div');
    bar.id = 'vtm-twenty-skills-advisor';

    bar.innerHTML = `
      <!-- Top Row: Twenty CRM Header -->
      <div class="vtm-advisor-header">
        <!-- Left: Badge & Pills -->
        <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap; flex: 1; min-width: 0;">
          <div class="vtm-advisor-brand">
            <span style="font-size: 13px;">✨</span>
            <span>AI Advisor</span>
          </div>

          <span id="vtm-twenty-proj-badge" style="display: none;"></span>

          <span id="vtm-twenty-img-badge" style="display: none;"></span>

          <div id="vtm-twenty-pills-row" style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap;">
            
          </div>
        </div>

        <!-- Right: Action Buttons -->
        <div style="display: flex; align-items: center; gap: 6px;">
          <button id="vtm-twenty-catalog-btn" type="button" title="Открыть каталог навыков и мульти-селектор (/)">
            <span>📚</span>
            <span>Скиллы</span>
          </button>

          <button id="vtm-twenty-synth-btn" type="button" title="Превратить черновик и скриншоты в структурированное ТЗ (Meta-Prompt)">
            <span>✨</span>
            <span id="vtm-twenty-synth-label">Синтезировать ТЗ</span>
          </button>

          <button id="vtm-twenty-toggle-drawer" type="button" title="Свернуть / Развернуть панель ТЗ">
            <span id="vtm-twenty-chevron">▼</span>
          </button>
        </div>
      </div>

      <!-- Drawer Panel (Twenty Sheet Style) -->
      <div id="vtm-twenty-drawer" style="display: none;">
        <!-- Missing Tools / GAP Alert with 1-Click Install -->
        <div id="vtm-twenty-gap-alert" style="display: none;">
          <div style="display: flex; align-items: center; gap: 6px; flex: 1; min-width: 0;">
            <span style="font-size: 13px;">⚠️</span>
            <span id="vtm-twenty-gap-text" style="overflow: hidden; text-overflow: ellipsis; white-space: normal;">Рекомендуется доустановить инструмент</span>
          </div>
          <div style="display: flex; align-items: center; gap: 8px; flex-shrink: 0;">
            <a id="vtm-twenty-gap-link" href="#" target="_blank" style="color: #64748b; text-decoration: underline; font-size: 11px;">GitHub ↗</a>
            <button id="vtm-twenty-gap-install-btn" type="button" style="
              background: #f59e0b;
              border: none;
              color: #ffffff;
              font-size: 11px;
              font-weight: 600;
              padding: 4px 10px;
              border-radius: 6px;
              cursor: pointer;
              display: inline-flex;
              align-items: center;
              gap: 4px;
              transition: all 0.15s ease;
            ">
              <span id="vtm-twenty-gap-btn-icon">⚡</span>
              <span id="vtm-twenty-gap-btn-text">Установить</span>
            </button>
          </div>
        </div>

        <!-- Strategy Info Header with Height Toggle -->
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
          <div style="display: flex; align-items: center; gap: 8px;">
            <div id="vtm-twenty-drawer-title">Готовое инженерное ТЗ (Meta-Prompt)</div>
            <button id="vtm-twenty-expand-height-btn" type="button" class="vtm-advisor-expand-btn" title="Переключить высоту окна предпросмотра">
              <span>⤢</span>
              <span id="vtm-twenty-expand-label">Развернуть (680px)</span>
            </button>
          </div>
          <span id="vtm-twenty-drawer-meta">7 блоков • Result-First • Live Proof</span>
        </div>

        <!-- Preview Textarea / Code Box (TALL & RESIZABLE) -->
        <div id="vtm-twenty-preview-box">Нажмите «Синтезировать ТЗ» для создания глубокого промпта на основе текста, скриншотов и контекста проекта.</div>

        <!-- Drawer Action Footer -->
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
          <div style="display: flex; align-items: center; gap: 8px;">
            <button id="vtm-twenty-apply-btn" type="button">🚀 Вставить ТЗ в поле ввода</button>
            <button id="vtm-twenty-copy-btn" type="button">📋 Копировать</button>
          </div>

          <button id="vtm-twenty-close-drawer" type="button">✕ Свернуть</button>
        </div>
      </div>
    `;

    composerContainer.parentElement.insertBefore(bar, composerContainer);

    // Event Listeners
    const catalogBtn = bar.querySelector('#vtm-twenty-catalog-btn');
    const synthBtn = bar.querySelector('#vtm-twenty-synth-btn');
    const toggleBtn = bar.querySelector('#vtm-twenty-toggle-drawer');
    const closeBtn = bar.querySelector('#vtm-twenty-close-drawer');
    const applyBtn = bar.querySelector('#vtm-twenty-apply-btn');
    const copyBtn = bar.querySelector('#vtm-twenty-copy-btn');
    const expandBtn = bar.querySelector('#vtm-twenty-expand-height-btn');

    if (catalogBtn) {
      catalogBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openSkillsCatalogModal();
      });
    }

    synthBtn.addEventListener('click', triggerSynthesis);
    toggleBtn.addEventListener('click', toggleDrawer);
    closeBtn.addEventListener('click', () => setDrawerOpen(false));

    if (expandBtn) {
      expandBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const previewBox = document.getElementById('vtm-twenty-preview-box');
        const expandLabel = document.getElementById('vtm-twenty-expand-label');
        if (!previewBox) return;
        const currentH = parseInt(window.getComputedStyle(previewBox).height, 10);
        if (currentH < 620) {
          previewBox.style.setProperty('height', '680px', 'important');
          if (expandLabel) expandLabel.textContent = 'Сжать (480px)';
        } else {
          previewBox.style.setProperty('height', '480px', 'important');
          if (expandLabel) expandLabel.textContent = 'Развернуть (680px)';
        }
      });
    }

    applyBtn.addEventListener('click', () => {
      if (activeState.lastResult && activeState.lastResult.enhancedPrompt) {
        setComposerText(activeState.lastResult.enhancedPrompt);
        setDrawerOpen(false);
      } else {
        alert('Сначала нажмите «Синтезировать ТЗ» для формирования промпта.');
      }
    });

    copyBtn.addEventListener('click', () => {
      if (activeState.lastResult && activeState.lastResult.enhancedPrompt) {
        navigator.clipboard.writeText(activeState.lastResult.enhancedPrompt).then(() => {
          copyBtn.textContent = '✅ Скопировано!';
          setTimeout(() => { copyBtn.textContent = '📋 Копировать'; }, 2000);
        });
      }
    });

    return bar;
  }

  function setDrawerOpen(open) {
    activeState.isOpen = open;
    const drawer = document.getElementById('vtm-twenty-drawer');
    const chevron = document.getElementById('vtm-twenty-chevron');
    if (drawer) {
      drawer.style.display = open ? 'flex' : 'none';
    }
    if (chevron) {
      chevron.textContent = open ? '▲' : '▼';
    }
  }

  function toggleDrawer() {
    setDrawerOpen(!activeState.isOpen);
  }

  let recommendDebounce = null;
  function handleInputTextChange() {
    const textarea = getComposerTextarea();
    if (!textarea) return;
    const text = (textarea.value || '').trim();

    if (text === activeState.lastPrompt) return;

    if (activeState.lastPrompt.length > 0 && text.length === 0) {
      resetAllState("composer_text_cleared");
      return;
    }

    activeState.lastPrompt = text;

    // Reset stale synthesis immediately when user modifies input
    activeState.lastResult = null;
    const previewBox = document.getElementById('vtm-twenty-preview-box');
    if (previewBox && !activeState.isSynthesizing) {
      previewBox.textContent = '⚡ Новый запрос: нажмите «Синтезировать ТЗ» для создания глубокого Meta-Prompt под текущую задачу.';
    }
    const drawerTitle = document.getElementById('vtm-twenty-drawer-title');
    if (drawerTitle) drawerTitle.textContent = 'Готовое инженерное ТЗ (Meta-Prompt)';
    const drawerMeta = document.getElementById('vtm-twenty-drawer-meta');
    if (drawerMeta) drawerMeta.textContent = '7 блоков • Result-First • Live Proof';
    const gapAlert = document.getElementById('vtm-twenty-gap-alert');
    if (gapAlert) gapAlert.style.display = 'none';

    renderAttachedImagesBadge();

    if (text.length < 5) {
      renderPills([]);
      return;
    }

    clearTimeout(recommendDebounce);
    recommendDebounce = setTimeout(() => {
      fetchQuickSkills(text);
    }, 200);
  }

  function fetchQuickSkills(promptText) {
    const { project, sessionId, sessionName } = detectProjectAndSession();
    fetch('/api/skills/recommend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: promptText,
        project,
        sessionId,
        sessionName
      })
    })
    .then(r => r.json())
    .then(data => {
      if (data && data.recommendations) {
        // Collect single skill pills from recommendations
        const singleSkills = data.recommendations
          .filter(r => r.tier !== 'combo' && r.title)
          .map(r => ({
            title: r.title,
            icon: r.icon || '⚡',
            relevance: r.relevance || 95,
            why: r.why || ''
          }));

        // Also check if any MCP matched
        const mcps = (data.recommendations[0]?.mcpList || []).map(m => ({ name: m, type: 'mcp' }));

        renderPills(singleSkills, mcps, data.missingTools || []);
      }
    })
    .catch(err => {
      console.warn('[VibeSkills] Recommend error:', err);
    });
  }

  function renderPills(skills, mcps = [], missingTools = []) {
    const pillsRow = document.getElementById('vtm-twenty-pills-row');
    const projBadge = document.getElementById('vtm-twenty-proj-badge');
    if (!pillsRow) return;

    const { project } = detectProjectAndSession();
    if (project && projBadge) {
      projBadge.textContent = project.toUpperCase();
      projBadge.style.display = 'inline-block';
    } else if (projBadge) {
      projBadge.style.display = 'none';
    }

    renderAttachedImagesBadge();

    if (!skills.length && !mcps.length) {
      pillsRow.innerHTML = '';
      return;
    }

    let html = '';

    // Selected skills pills (Theme Adaptive Style)
    skills.slice(0, 6).forEach(s => {
      html += `
        <span class="vtm-advisor-pill-skill" title="${s.why}">
          <span>${s.icon}</span>
          <span>${s.title}</span>
          <span class="vtm-advisor-pill-skill-rel">${s.relevance}%</span>
        </span>
      `;
    });

    if (skills.length > 6) {
      html += `<span style="font-size: 10px; color: #64748b; font-weight: 500;">+${skills.length - 6} ещё</span>`;
    }

    // MCP Tools (Theme Adaptive Style)
    mcps.forEach(m => {
      html += `
        <span class="vtm-advisor-pill-mcp" title="MCP инструмент">
          <span>🛠️</span>
          <span>${m.name}</span>
        </span>
      `;
    });

    // GAP recommendation pill
    if (missingTools && missingTools.length > 0) {
      const first = missingTools[0];
      html += `
        <span id="vtm-twenty-gap-pill" class="vtm-advisor-pill-gap" title="${first.why}">
          <span>⚠️</span>
          <span>Доустановить: ${first.name}</span>
        </span>
      `;
    }

    pillsRow.innerHTML = html;

    const gapPill = document.getElementById('vtm-twenty-gap-pill');
    if (gapPill && missingTools && missingTools[0]) {
      const firstItem = missingTools[0];
      gapPill.addEventListener('click', (e) => {
        e.stopPropagation();
        setDrawerOpen(true);
        const gapAlert = document.getElementById('vtm-twenty-gap-alert');
        if (gapAlert) {
          gapAlert.style.display = 'flex';
          gapAlert.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          gapAlert.style.boxShadow = '0 0 14px rgba(245, 158, 11, 0.6)';
          setTimeout(() => { gapAlert.style.boxShadow = 'none'; }, 1500);
        }
      });
    }
  }

  function installMissingTool(item) {
    if (!item) return;
    const btn = document.getElementById('vtm-twenty-gap-install-btn');
    const btnText = document.getElementById('vtm-twenty-gap-btn-text');
    const btnIcon = document.getElementById('vtm-twenty-gap-btn-icon');
    const gapAlert = document.getElementById('vtm-twenty-gap-alert');
    const previewBox = document.getElementById('vtm-twenty-preview-box');

    if (btn) btn.disabled = true;
    if (btnText) btnText.textContent = 'Установка...';
    if (btnIcon) btnIcon.textContent = '⏳';

    fetch('/api/skills/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(item)
    })
    .then(r => r.json())
    .then(res => {
      if (res.ok) {
        if (btnText) btnText.textContent = 'Установлено!';
        if (btnIcon) btnIcon.textContent = '✅';

        const newSkill = {
          slug: res.slug || item.name,
          title: item.title || item.name,
          icon: item.icon || '📱',
          relevance: 98,
          why: item.why || 'Установленный инструмент для решения задачи.'
        };

        if (activeState.lastResult) {
          if (!activeState.lastResult.skills) activeState.lastResult.skills = [];
          if (!activeState.lastResult.skills.some(s => s.slug === newSkill.slug)) {
            activeState.lastResult.skills.push(newSkill);
          }
          activeState.lastResult.missingTools = (activeState.lastResult.missingTools || []).filter(m => m.name !== item.name && m.slug !== item.name);

          // Update Meta-Prompt in previewBox to include the newly installed skill
          if (activeState.lastResult.enhancedPrompt) {
            const skillLine = `- [${newSkill.icon} ${newSkill.title}]: ${newSkill.why}\n`;
            if (activeState.lastResult.enhancedPrompt.includes('Скиллы:')) {
              activeState.lastResult.enhancedPrompt = activeState.lastResult.enhancedPrompt.replace('Скиллы:\n', 'Скиллы:\n' + skillLine);
            } else if (activeState.lastResult.enhancedPrompt.includes('# АКТИВИРОВАННЫЕ СКИЛЛЫ')) {
              activeState.lastResult.enhancedPrompt = activeState.lastResult.enhancedPrompt.replace('# АКТИВИРОВАННЫЕ СКИЛЛЫ\n', '# АКТИВИРОВАННЫЕ СКИЛЛЫ\n' + skillLine);
            }
            if (previewBox) {
              previewBox.textContent = activeState.lastResult.enhancedPrompt;
            }
          }

          // Re-render pills (the yellow warning badge disappears, the new skill pill appears!)
          renderPills(activeState.lastResult.skills, activeState.lastResult.mcpServers || [], activeState.lastResult.missingTools || []);
        }

        setTimeout(() => {
          if (gapAlert) gapAlert.style.display = 'none';
        }, 1200);
      } else {
        alert('Ошибка при установке: ' + (res.error || 'Неизвестная ошибка'));
        if (btn) btn.disabled = false;
        if (btnText) btnText.textContent = 'Повторить';
        if (btnIcon) btnIcon.textContent = '⚠️';
      }
    })
    .catch(err => {
      alert('Сбой сети при установке: ' + err.message);
      if (btn) btn.disabled = false;
      if (btnText) btnText.textContent = 'Повторить';
      if (btnIcon) btnIcon.textContent = '⚠️';
    });
  }

  function triggerSynthesis() {
    const textarea = getComposerTextarea();
    if (!textarea) return;
    const text = (textarea.value || '').trim();
    const images = getAllAvailableImages();
    const attachedFileNames = getAttachedImageNames();
    const totalAttachedCount = Math.max(images.length, attachedFileNames.length);

    if ((!text || text.length < 5) && totalAttachedCount === 0) {
      alert('Пожалуйста, напишите задачу или прикрепите скриншот перед синтезом ТЗ.');
      return;
    }

    if (activeState.isSynthesizing) return;
    activeState.isSynthesizing = true;

    const synthLabel = document.getElementById('vtm-twenty-synth-label');
    const synthBtn = document.getElementById('vtm-twenty-synth-btn');
    if (synthLabel) synthLabel.textContent = 'Синтезирую...';
    if (synthBtn) synthBtn.style.opacity = '0.7';

    const { project, sessionId, sessionName } = detectProjectAndSession();

    setDrawerOpen(true);
    const previewBox = document.getElementById('vtm-twenty-preview-box');
    if (previewBox) {
      const displayProj = (project || 'GETVOXLY').toUpperCase();
      if (totalAttachedCount > 0) {
        previewBox.textContent = `⏳ Глубокий мультимодальный анализ задачи и скриншотов (${totalAttachedCount} шт.) в проекте [${displayProj}] через AI Engine...\nИзучается верстка, визуальное состояние виджета, текст ошибок и формируется 7-блочный Meta-Prompt...`;
      } else {
        previewBox.textContent = `⏳ Глубокий анализ задачи, стека проекта [${displayProj}] и истории сессии через AI Engine...\nПодбираются необходимые компетенции (без искусственных ограничений) и формируется 7-блочный Meta-Prompt...`;
      }
    }

    fetch('/api/skills/ai-synth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: text || 'Проанализируй прикрепленные скриншоты интерфейса/ошибки и составь ТЗ на исправление/доработку.',
        project,
        sessionId,
        sessionName,
        images: images,
        attachedFileNames: attachedFileNames
      })
    })
    .then(r => r.json())
    .then(data => {
      activeState.isSynthesizing = false;
      if (synthLabel) synthLabel.textContent = 'Синтезировать ТЗ';
      if (synthBtn) synthBtn.style.opacity = '1';

      if (!data || !data.enhancedPrompt) {
        const rawErr = (data && data.error) ? String(data.error) : 'не удалось сформировать ТЗ. Попробуйте еще раз.';
        const errMsg = rawErr.length > 300 ? rawErr.slice(0, 300) + '…' : rawErr;
        if (previewBox) previewBox.textContent = 'Ошибка: ' + errMsg;
        return;
      }

      activeState.lastResult = data;
      if (previewBox) {
        previewBox.textContent = data.enhancedPrompt;
      }

      const drawerTitle = document.getElementById('vtm-twenty-drawer-title');
      if (drawerTitle && data.comboTitle) {
        drawerTitle.textContent = data.comboTitle;
      }

      const drawerMeta = document.getElementById('vtm-twenty-drawer-meta');
      if (drawerMeta) {
        const skCount = (data.skills || []).length;
        const mcpCount = (data.mcpServers || []).length;
        const finalImgCount = Math.max(totalAttachedCount, data.analyzedScreenshotsCount || 0);
        const imgSuffix = finalImgCount > 0 ? ` • 🖼️ ${formatScreenshotCount(finalImgCount)}` : '';
        drawerMeta.textContent = `${skCount} скиллов • ${mcpCount} MCP • Meta-Prompt${imgSuffix}`;
      }

      // Check GAP alert with 1-Click Install
      const gapAlert = document.getElementById('vtm-twenty-gap-alert');
      const gapText = document.getElementById('vtm-twenty-gap-text');
      const gapLink = document.getElementById('vtm-twenty-gap-link');
      const gapBtn = document.getElementById('vtm-twenty-gap-install-btn');
      const gapBtnText = document.getElementById('vtm-twenty-gap-btn-text');
      const gapBtnIcon = document.getElementById('vtm-twenty-gap-btn-icon');

      if (data.missingTools && data.missingTools.length > 0) {
        const item = data.missingTools[0];
        if (gapAlert && gapText) {
          gapText.textContent = `Для 100% решения задачи рекомендуется инструмент: ${item.name} (${item.why})`;
          if (gapLink) {
            gapLink.href = item.repo || '#';
            gapLink.style.display = item.repo ? 'inline' : 'none';
          }
          if (gapBtn) {
            gapBtn.disabled = false;
            if (gapBtnText) gapBtnText.textContent = `Установить ${item.name}`;
            if (gapBtnIcon) gapBtnIcon.textContent = '⚡';
            gapBtn.onclick = (e) => {
              e.preventDefault();
              installMissingTool(item);
            };
          }
          gapAlert.style.display = 'flex';
        }
      } else if (gapAlert) {
        gapAlert.style.display = 'none';
      }

      // Re-render pills with all synthesized skills
      renderPills(data.skills || [], data.mcpServers || [], data.missingTools || []);
    })
    .catch(err => {
      activeState.isSynthesizing = false;
      if (synthLabel) synthLabel.textContent = 'Синтезировать ТЗ';
      if (synthBtn) synthBtn.style.opacity = '1';
      if (previewBox) previewBox.textContent = 'Сбой сети при синтезе: ' + err.message;
    });
  }

  function readImageFileIntoState(file) {
    if (!file) return;
    if ((file.type && file.type.startsWith('image/')) || isImageFilename(file.name || '')) {
      const reader = new FileReader();
      reader.onload = ev => {
        const dataUrl = ev.target && ev.target.result;
        if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/') && !activeState.attachedImages.includes(dataUrl)) {
          activeState.attachedImages.push(dataUrl);
          renderAttachedImagesBadge();
      ensureSendButtonDirectHook();
        }
      };
      reader.readAsDataURL(file);
    }
  }

  function handlePaste(e) {
    if (e.__vf_img_handled) return;
    e.__vf_img_handled = true;
    if (!e.clipboardData) return;
    if (e.clipboardData.items) {
      for (const item of e.clipboardData.items) {
        if (item.type && item.type.startsWith('image/')) {
          readImageFileIntoState(item.getAsFile());
        }
      }
    } else if (e.clipboardData.files) {
      for (const file of e.clipboardData.files) {
        readImageFileIntoState(file);
      }
    }
    setTimeout(renderAttachedImagesBadge, 80);
  }

  function handleDrop(e) {
    if (e.__vf_img_handled) return;
    e.__vf_img_handled = true;
    if (!e.dataTransfer || !e.dataTransfer.files) return;
    for (const file of e.dataTransfer.files) {
      readImageFileIntoState(file);
    }
    setTimeout(renderAttachedImagesBadge, 80);
  }

  if (!window.__vf_file_input_listener_bound) {
    window.__vf_file_input_listener_bound = true;
    document.addEventListener('change', (e) => {
      const target = e.target;
      if (!target || target.tagName !== 'INPUT' || target.type !== 'file' || !target.files) return;
      if (target.closest && target.closest('aside')) return;
      for (const file of Array.from(target.files)) {
        readImageFileIntoState(file);
      }
      setTimeout(renderAttachedImagesBadge, 80);
    }, true);
  }

  let lastKnownTextLength = 0;

  function bindComposerEvents(textarea) {
    if (!textarea || textarea.__vf_skills_bound) return;
    textarea.__vf_skills_bound = true;

    textarea.addEventListener('input', handleInputTextChange);
    textarea.addEventListener('paste', handlePaste);
    textarea.addEventListener('drop', handleDrop);

    // Intercept '/' key to suppress native cramped menu and show Twenty CRM catalog modal
    textarea.addEventListener('keydown', (e) => {
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const val = textarea.value || '';
        const selStart = textarea.selectionStart ?? val.length;
        const charBefore = selStart > 0 ? val[selStart - 1] : ' ';
        // Intercept if cursor is at start of line, empty, or preceded by whitespace
        if (selStart === 0 || /\s/.test(charBefore)) {
          e.preventDefault();
          e.stopPropagation();
          suppressNativeSlashPopup();
          const newVal = val.slice(0, selStart) + '/' + val.slice(selStart);
          setComposerText(newVal);
          try { textarea.setSelectionRange(selStart + 1, selStart + 1); } catch(_) {}
          openSkillsCatalogModal();
          return;
        }
      }

      // Enter keydown submits the message in VibeCode
      if (e.key === 'Enter' && !e.shiftKey) {
        setTimeout(() => {
          const ta = getComposerTextarea();
          if (!ta || !ta.value.trim() || ta.value.trim() !== activeState.lastPrompt) {
            resetAllState('enter_keydown');
            lastKnownTextLength = 0;
          }
        }, 120);
      }
    }, true);

    const composerFloat = textarea.closest('.vtm-composer-float') || textarea.parentElement;
    if (composerFloat && !composerFloat.__vf_drop_bound) {
      composerFloat.__vf_drop_bound = true;
      composerFloat.addEventListener('drop', handleDrop);
      composerFloat.addEventListener('paste', handlePaste);

      composerFloat.addEventListener('click', (e) => {
        const btn = e.target.closest('button');
        if (!btn || btn.closest('#vtm-twenty-skills-advisor')) return;
        setTimeout(() => {
          const ta = getComposerTextarea();
          if (!ta || !ta.value.trim()) {
            resetAllState('composer_button_click');
            lastKnownTextLength = 0;
          }
        }, 120);
      });
    }

    const form = textarea.closest('form');
    if (form && !form.__vf_submit_bound) {
      form.__vf_submit_bound = true;
      form.addEventListener('submit', () => {
        setTimeout(() => {
          resetAllState('form_submit');
          lastKnownTextLength = 0;
        }, 120);
      });
    }
  }

  /* ==========================================================================
     GUARANTEED PROMPT SEND BUTTON CLICK HANDLER (React Fiber + Multi-layer)
     ========================================================================== */

  let _lastComposerSendTimestamp = 0;

  function findSendButton(target) {
    if (!target) return null;
    try {
      // 1. Direct class match
      const sendBtn = target.closest('button.vtm-send, button[class*="vtm-send"]');
      if (sendBtn) return sendBtn;

      // 2. Button containing SVG or matching titles
      const btn = target.closest('button');
      if (btn) {
        if (btn.classList.contains('vtm-send')) return btn;
        if (btn.querySelector('svg path[d*="M12 19V5"], svg path[d*="M6 11l6-6"]')) return btn;
        const title = btn.getAttribute('title') || '';
        if (title.includes('chat.composer.send') || title.includes('Отправить')) return btn;
        const aria = btn.getAttribute('aria-label') || '';
        if (aria.includes('chat.composer.send') || aria.includes('Отправить')) return btn;
      }
    } catch(_) {}
    return null;
  }

  function triggerComposerSubmit(source = 'button_click') {
    const ta = getComposerTextarea();
    if (!ta) return false;
    const text = (ta.value || '').trim();
    if (!text) return false;

    const now = Date.now();
    if (now - _lastComposerSendTimestamp < 350) return false;
    _lastComposerSendTimestamp = now;

    console.log('[VibeSkills] Triggering guaranteed composer submit from:', source);

    let submitted = false;

    // LAYER 1: React Fiber onKeyDown directly on the textarea (IDENTICAL TO ENTER KEY)
    try {
      const taPropsKey = Object.keys(ta).find(k => k.startsWith('__reactProps$'));
      if (taPropsKey && ta[taPropsKey] && typeof ta[taPropsKey].onKeyDown === 'function') {
        const fakeEvt = {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          shiftKey: false,
          altKey: false,
          ctrlKey: false,
          metaKey: false,
          isComposing: false,
          nativeEvent: { isComposing: false, keyCode: 13, which: 13 },
          preventDefault: () => {},
          stopPropagation: () => {}
        };
        ta[taPropsKey].onKeyDown(fakeEvt);
        submitted = true;
        console.log('[VibeSkills] Submitted via ta.__reactProps.onKeyDown');
      }
    } catch(err) {
      console.warn('[VibeSkills] ta onKeyDown failed:', err);
    }

    // LAYER 2: React Fiber onClick directly on the send button
    if (!submitted) {
      try {
        const sendBtn = document.querySelector('button.vtm-send, button[class*="vtm-send"]');
        if (sendBtn) {
          const btnPropsKey = Object.keys(sendBtn).find(k => k.startsWith('__reactProps$'));
          if (btnPropsKey && sendBtn[btnPropsKey] && typeof sendBtn[btnPropsKey].onClick === 'function') {
            const fakeEvt = {
              preventDefault: () => {},
              stopPropagation: () => {},
              target: sendBtn,
              currentTarget: sendBtn
            };
            sendBtn[btnPropsKey].onClick(fakeEvt);
            submitted = true;
            console.log('[VibeSkills] Submitted via sendBtn.__reactProps.onClick');
          }
        }
      } catch(err) {
        console.warn('[VibeSkills] sendBtn onClick failed:', err);
      }
    }

    // LAYER 3: Native textarea focus + KeyboardEvent dispatch (only if Layer 1 and 2 failed)
    if (!submitted) {
      try {
        ta.focus();
        const enterEvt = new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true
        });
        ta.dispatchEvent(enterEvt);
      } catch(err) {
        console.warn('[VibeSkills] KeyboardEvent fallback failed:', err);
      }
    }

    // Clear state after submission completes
    setTimeout(() => {
      const curTa = getComposerTextarea();
      if (!curTa || !curTa.value.trim()) {
        resetAllState('submit_done');
        lastKnownTextLength = 0;
      }
    }, 120);

    return true;
  }

  // Single delegated click listener in capture phase to prevent double-submission
  document.addEventListener('click', (e) => {
    const btn = findSendButton(e.target);
    if (!btn || btn.closest('#vtm-twenty-skills-advisor')) return;
    if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return;

    const ta = getComposerTextarea();
    if (!ta || !(ta.value || '').trim()) return;

    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    triggerComposerSubmit('document_click_capture');
  }, true);

  function ensureSendButtonDirectHook() {}



  /* ==========================================================================
     TWENTY CRM MANUAL SKILLS CATALOG & MULTI-SELECTOR
     ========================================================================== */

  const BUILTIN_SKILLS_ONTOLOGY = {
    "hallmark": {
      title: "Hallmark Anti-AI-Slop Design Engine",
      icon: "🎨",
      category: "design",
      scope: "system",
      description: "Дизайн-система и анти-слоп движок верстки от Together AI. Исключает визуальные штампы ИИ (дешевые градиенты, карточки в карточках, сломанный мобильный экран, одинаковые шаблоны). Содержит каталог из 50 осязаемых тем/материалов, систему макроструктур, браузерный линтер sloplint (Puppeteer) и протокол неразрушающего редизайна.",
      capabilities: [
        "Каталог из 50 осязаемых тем/материалов без дешевых градиентов",
        "Система макроструктур для верстки экранов без шаблонизации",
        "Браузерный линтер sloplint через Headless Chromium для проверки верстки",
        "Протокол неразрушающего редизайна с сохранением контента"
      ],
      why: "Выбирается при разработке лендингов, веб-интерфейсов, редизайне сайтов и ликвидации AI-слопа.",
      triggers: ["дизайн", "верстка", "анти-слоп", "hallmark", "landing", "редизайн", "тема оформления", "frontend", "макет"],
      bans: []
    },
    "fastapi-backend": {
      title: "FastAPI High-Performance Backend",
      icon: "⚡",
      category: "code",
      scope: "user",
      description: "Проектирование и разработка высоконадежных REST/WebSocket бэкендов на Python с FastAPI, Pydantic v2 и асинхронным I/O. Стандарты архитектуры: Dependency Injection, Lifespan context managers, строгая типизация, guard clauses, SQLAlchemy 2.0 (asyncpg/aiomysql), обработка ошибок через HTTPException и защита от блокирующего I/O.",
      capabilities: [
        "Строгая валидация Pydantic v2 на границах системы",
        "Dependency Injection и Lifespan context managers",
        "SQLAlchemy 2.0 asyncpg/aiomysql с защитой от блокирующего I/O",
        "Четкие HTTP коды возврата и структурированные ошибки"
      ],
      why: "Выбирается при создании и расширении серверной логики, эндпоинтов, микросервисов и API-шлюзов.",
      triggers: ["fastapi", "бэкенд", "backend", "pydantic", "rest api", "эндпоинт", "sqlalchemy", "роутер"],
      bans: ["клиентская верстка", "дизайн без серверной части"]
    },
    "code-review": {
      title: "Code Review & Security Audit",
      icon: "🛡️",
      category: "code",
      scope: "system",
      description: "Двухфазное строгое ревью кода: поиск логических багов (edge cases, race conditions, утечки памяти) и проверка безопасности (инъекции, зашитые секреты, права доступа, валидация входных данных на границах). Проверяет отсутствие регрессий и соответствие архитектуре проекта.",
      capabilities: [
        "Поиск race conditions, deadlock и утечек ресурсов",
        "Аудит безопасности: SQL-инъекции, XSS, SSRF, утечки токенов",
        "Проверка граничных условий и валидации входных данных",
        "Анализ обратной совместимости и предотвращение регрессий"
      ],
      why: "Выбирается при аудите качества кода, поиске скрытых багов, проверке PR и анализе защищенности.",
      triggers: ["код-ревью", "review", "проверь код", "найди баги", "безопасность", "security audit", "bugbot", "утечки"],
      bans: []
    },
    "live-path-execution": {
      title: "Live Path Execution & Terminal Proof",
      icon: "🚀",
      category: "code",
      scope: "system",
      description: "Проживать путь до результата реальными действиями в терминале: настоящие git clone, install, check, запуск тестов, цепочка действие → ответ → следующий шаг, доводить до конечной ценности, а не до exit 0. Фиксация живого вывода консоли: пока результат не проверен вживую, шаг считается несделанным.",
      capabilities: [
        "Автономное выполнение полного сценария в терминале",
        "Проверка реального вывода и кодов возврата команд",
        "Изоляция и запуск проверочных spike-скриптов",
        "Восстановление и исправление ошибок на лету (recovery loop)"
      ],
      why: "Выбирается при внедрении функционала, запуске проектов, сквозном тестировании и верификации на сервере.",
      triggers: ["проверь вживую", "запусти", "проживи путь", "live proof", "проверка", "spike", "тест в терминале", "реальный запуск"],
      bans: ["теоретический анализ без доступа к терминалу"]
    },
    "telegram-bot-auth": {
      title: "Telegram Bot Auth & Deep Links",
      icon: "🤖",
      category: "code",
      scope: "code",
      description: "Production-grade passwordless and OTP authentication/registration flow via Telegram Bot deep links. Eliminates SMS costs, binds user's Telegram ID upfront, prevents spam, and provides seamless real-time polling state machine UX.",
      capabilities: [
        "Беспарольная авторизация через deep links Telegram бота",
        "Мгновенная привязка Telegram ID и верификация пользователя",
        "State machine конечного автомата с защитой от replay-атак",
        "Интеграция с WebSocket и polling статуса на клиенте"
      ],
      why: "Выбирается для авторизации, защиты от спама и регистрации пользователей через Telegram.",
      triggers: ["telegram bot auth", "телеграм бот авторизация", "диплинк", "deep link", "вход через телеграм", "otp", "telegram id"],
      bans: []
    },
    "browser-persistent-profile": {
      title: "Browser Persistent Profile & Automation",
      icon: "🌐",
      category: "code",
      scope: "user",
      description: "Production-grade persistent browser profile architecture for headless Playwright/Puppeteer automation, remote SOCKS5 GUI login, cookie/localStorage synchronization, SSO handoffs (Google/YouTube), and background session keep-alive.",
      capabilities: [
        "Постоянный профиль Chromium с сохранением кук и токенов",
        "Антидетект заголовки, Canvas/WebGL маскировка и SOCKS5 прокси",
        "SSO-авторизация в Google, YouTube, Telegram Web",
        "Фоновый keep-alive сессий и обход Cloudflare капч"
      ],
      why: "Выбирается при автоматизации браузера, парсинге закрытых сервисов и поддержании активных сессий.",
      triggers: ["playwright", "puppeteer", "persistent profile", "авторизация в браузере", "профиль браузера", "парсинг", "куки"],
      bans: []
    },
    "confirm-mechanics": {
      title: "Confirm Mechanics & Numerical Logic",
      icon: "⏱️",
      category: "code",
      scope: "user",
      description: "Перед анализом и кодом строго подтвердить механику и числа: сумма с каждого или всего, лимиты запросов, тайм-ауты, SLA, проценты, бизнес-часы и граничные условия. Защищает от неверной интерпретации требований.",
      capabilities: [
        "Фиксация числовых порогов, лимитов и тарифов",
        "Валидация бизнес-часов, SLA и часовых поясов",
        "Граничные проверки (0, отрицательные значения, переполнение)",
        "Четкое разделение ответственности между компонентами"
      ],
      why: "Выбирается при работе с деньгами, биллингом, лимитами, скорингом и SLA.",
      triggers: ["числа", "деньги", "лимит", "тариф", "sla", "процент", "таймаут", "сроки", "бюджет", "бизнес-часы"],
      bans: []
    },
    "split-to-prs": {
      title: "Split to Atomic Pull Requests",
      icon: "🔀",
      category: "deploy",
      scope: "user",
      description: "Разбиение большой пачки изменений или разросшейся ветки на серию небольших, независимых и легко проверяемых Pull Requests (PR). Исключает конфликты слияния и ускоряет ревью.",
      capabilities: [
        "Декомпозиция монолитного diff на атомарные логические коммиты",
        "Обеспечение независимой собираемости каждого PR",
        "Минимизация конфликтов с основной веткой",
        "Понятные changelog и инструкции по тестированию каждого шага"
      ],
      why: "Выбирается при подготовке крупных изменений к мерджу, разгрузке больших веток и рефакторинге.",
      triggers: ["разбей на pr", "декомпозиция изменений", "split pr", "серия pr", "большой diff", "атомарные коммиты"],
      bans: []
    },
    "prod-deploy-verifier": {
      title: "Production Deploy Verifier",
      icon: "🚀",
      category: "deploy",
      scope: "user",
      description: "Автоматическая и ручная верификация production-сервисов после деплоя: проверка systemd служб, Nginx и SSL, HTTP healthcheck эндпоинтов, целостности миграций БД, доступности JS/CSS статики и плана отката (zero-downtime rollback).",
      capabilities: [
        "Проверка статуса systemd юнитов и журналов journalctl",
        "Валидация Nginx конфигурации, upstream-прокси и SSL сертификатов",
        "HTTP healthcheck эндпоинтов с замером времени ответа",
        "План мгновенного отката при сбоях (rollback drill)"
      ],
      why: "Выбирается после любого деплоя на VPS для гарантии работоспособности сервиса.",
      triggers: ["проверь деплой", "проверь прод", "deploy verification", "smoke test prod", "проверка релиза", "systemd check"],
      bans: []
    },
    "port-and-delivery": {
      title: "Cross-Platform Port & Git Delivery",
      icon: "📦",
      category: "deploy",
      scope: "user",
      description: "Перенос проекта на другую ОС (обычно Windows) через platform-слой вместо if(isWindows) по коду + доставка изменений через git без прав на push: bundle, patch, zip, разбор ветки, merge-base, PR и merge.",
      capabilities: [
        "Кроссплатформенная абстракция путей и системных команд",
        "Сборка git bundle и git format-patch для доставки без прямого push",
        "Безопасное разрешение расхождений и синхронизация веток",
        "Тестирование на целевой ОС"
      ],
      why: "Выбирается при переносе софта между Linux и Windows, а также доставке патчей клиентам.",
      triggers: ["портировать", "cross-platform", "патч", "git bundle", "windows", "доставка изменений", "patch"],
      bans: []
    },
    "autopilot": {
      title: "Autopilot PR Merge-Ready Agent",
      icon: "✈️",
      category: "deploy",
      scope: "user",
      description: "Автономное доведение PR до состояния готовности к слиянию (merge-ready): триаж комментариев, разруливание конфликтов с base веткой и исправление упавшего CI в цикле.",
      capabilities: [
        "Автоматический разбор замечаний ревьюера",
        "Разруливание git merge конфликтов",
        "Исправление упавших тестов CI/CD в цикле",
        "Финальная проверка merge-ready состояния"
      ],
      why: "Выбирается для доведения PR до мерджа без ручной рутины.",
      triggers: ["добей pr", "доведи pr до мерджа", "почини ci", "autopilot", "merge-ready", "автопилот"],
      bans: []
    },
    "replica-recon": {
      title: "Replica Recon: Reverse-Engineering Map",
      icon: "🗺️",
      category: "research",
      scope: "user",
      description: "Reverse-engineers any app into a recon map: screen inventory, user flows, component list, inferred data model and a feature matrix, from public pages, screenshots, app store listings, help docs and the user's own account.",
      capabilities: [
        "Инвентаризация экранов и состояний интерфейса",
        "Реконструкция пользовательских сценариев (User Flows)",
        "Выявление скрытой модели данных и сущностей БД",
        "Матрица фич и приоритетов для точного клонирования"
      ],
      why: "Выбирается в самом начале клонирования сервиса или создания аналога по референсу.",
      triggers: ["клонируй приложение", "reverse engineer", "как устроен", "сделай клон", "recon map", "replica-recon", "разбери архитектуру сервиса"],
      bans: []
    },
    "replica-architect": {
      title: "Replica Architect: DB Schema & API",
      icon: "🏗️",
      category: "audit",
      scope: "user",
      description: "Plans the stack, database schema and API for an app clone, from the recon map replica-recon wrote. Picks boring, managed tech, turns the inferred data model into real SQL with indexes and access rules, lists every route by flow.",
      capabilities: [
        "Проектирование схемы SQL таблиц с внешними ключами и индексами",
        "Архитектура REST/GraphQL API маршрутов по пользовательским сценариям",
        "Правила доступа, роли и политика безопасности",
        "Выделение первого вертикального среза (Vertical Slice)"
      ],
      why: "Выбирается для проектирования фундамента клона: БД, индексы и API эндпоинты.",
      triggers: ["plan the clone", "спроектируй базу", "схема бд", "архитектура клона", "replica-architect", "дизайн api"],
      bans: []
    },
    "replica-design": {
      title: "Replica Design: Tokens & Components",
      icon: "🎨",
      category: "design",
      scope: "user",
      description: "Rebuilds an app's design system for a clone: colour roles, type scale, spacing, radius, shadows and every component with its states, as design tokens plus component specs, with original assets instead of the target's proprietary assets.",
      capabilities: [
        "Извлечение дизайн-токенов: цвета, типографика, радиусы, тени",
        "Спецификация компонентов со всеми интерактивными состояниями",
        "Проверка контраста WCAG AA/AAA",
        "Замена проприетарных ассетов на чистые векторные альтернативы"
      ],
      why: "Выбирается при воссоздании дизайн-системы и компонентов референса.",
      triggers: ["дизайн клона", "токены дизайна", "replica-design", "повтори стиль", "компоненты как у"],
      bans: []
    },
    "replica-build": {
      title: "Replica Build: Screen-by-Screen Builder",
      icon: "🔨",
      category: "code",
      scope: "user",
      description: "Rebuilds an app screen by screen from the recon map: app shell first, then the core flow as a vertical slice, then every screen with all its states, ticking off the feature matrix as it goes. Clean original code only.",
      capabilities: [
        "Поэкранная верстка и программирование логики интерфейса",
        "Интеграция каркаса приложения и роутинга",
        "Подключение стейт-менеджмента и API-клиента",
        "Покрытие всех состояний: loading, error, empty, active"
      ],
      why: "Выбирается для пошаговой сборки экранов приложения-клона.",
      triggers: ["собери экраны", "поэкранная сборка", "build screen", "replica-build", "реализуй экран"],
      bans: []
    },
    "replica-backend": {
      title: "Replica Backend: Auth, DB & Integrations",
      icon: "⚙️",
      category: "code",
      scope: "user",
      description: "Builds the backend of an app clone: auth, database migrations and access rules, payments with Stripe/Crypto, email, background jobs and third-party integrations through official APIs only, plus a security checklist.",
      capabilities: [
        "Система аутентификации и сессий пользователей",
        "Миграции базы данных и транзакционная целостность",
        "Интеграция платежных шлюзов и вебхуков",
        "Очереди фоновых задач и почтовые уведомления"
      ],
      why: "Выбирается для серверной части клона: авторизация, БД, платежи и вебхуки.",
      triggers: ["бэкенд клона", "добавь авторизацию", "replica-backend", "подключи оплату", "миграции бд"],
      bans: []
    },
    "replica-test": {
      title: "Replica Test: E2E Flows & Bug Hunter",
      icon: "🧪",
      category: "audit",
      scope: "user",
      description: "Clicks through every flow of an app clone and tests it for bugs: a test plan generated from the recon flows with happy paths and edge cases, Playwright end-to-end tests where possible, and structured bug reports.",
      capabilities: [
        "Сквозные E2E сценарии тестирования в Playwright",
        "Проверка граничных случаев и ошибок ввода",
        "Структурированные отчеты о багах с шагами воспроизведения",
        "Верификация соответствия матрице фич"
      ],
      why: "Выбирается для тестирования всех пользовательских путей клона перед сдачей.",
      triggers: ["протестируй клон", "e2e тесты", "replica-test", "клик-тест", "проверь все сценарии"],
      bans: []
    },
    "replica-diff": {
      title: "Replica Diff: Parity & Visual Layout Check",
      icon: "⚖️",
      category: "research",
      scope: "user",
      description: "Compares an app clone against the original: a feature parity score from the feature matrix (weighted by must, should, could) with the missing list in build order, plus layout comparison ignoring brand colors.",
      capabilities: [
        "Расчет Feature Parity Score (%) по сравнению с оригиналом",
        "Список недостающих фич в порядке приоритета сборки",
        "Сравнение геометрии и пропорций макета",
        "Отчет о полноте реализации"
      ],
      why: "Выбирается для замера процента готовности клона относительно оригинала.",
      triggers: ["насколько похож клон", "replica-diff", "сравни с оригиналом", "процент соответствия", "parity score"],
      bans: []
    },
    "replica-deploy": {
      title: "Replica Deploy: Production Domain & Infra",
      icon: "🚢",
      category: "deploy",
      scope: "user",
      description: "Ships an app clone live on the user's own domain: a preflight gate (tests green, parity must-haves done), production database and env vars, the host, DNS records, SSL, OAuth redirects and monitoring.",
      capabilities: [
        "Preflight проверка перед релизом на продакшн",
        "Настройка DNS записей, SSL сертификатов и Nginx",
        "Конфигурация продакшн окружения и секретов",
        "Мониторинг доступности и проверка живых запросов"
      ],
      why: "Выбирается для финальной публикации клона на боевом домене и VPS.",
      triggers: ["задеплой клон", "replica-deploy", "выкати на домен", "боевой запуск", "production release"],
      bans: []
    },
    "replica-entrepreneur": {
      title: "Replica Entrepreneur: Market Gap & Pain Research",
      icon: "💡",
      category: "research",
      scope: "user",
      description: "Researches the app being cloned and reads what real users say in public reviews (App Store, G2, Capterra, Reddit, Trustpilot). Ranks what they hate, what is missing, and turns it into a winning feature advantage.",
      capabilities: [
        "Сбор реальных жалоб пользователей на сервис-оригинал",
        "Ранжирование болей и нерешенных проблем",
        "Формирование уникального торгового преимущества (USP)",
        "План доработок, делающий клон привлекательнее оригинала"
      ],
      why: "Выбирается для поиска конкурентных преимуществ и анализа отзывов реальных клиентов.",
      triggers: ["что бесит в сервисе", "отзывы пользователей", "replica-entrepreneur", "как сделать лучше оригинала", "рыночный анализ"],
      bans: []
    },
    "replica-brand": {
      title: "Replica Brand: Naming, Voice & Sweep",
      icon: "🏷️",
      category: "deploy",
      scope: "user",
      description: "Names and rebrands an app clone so it is genuinely the user's own: trademark checks, domain and store handles, fresh color palette, logo brief, brand voice, and a code sweep tool removing any leftover original traces.",
      capabilities: [
        "Генерация уникального названия и проверка торговых марок",
        "Проверка доступности доменов и аккаунтов в соцсетях",
        "Создание цветовой палитры и айдентики бренда",
        "Автоматический sweep-аудит кодовой базы на отсутствие чужих брендов"
      ],
      why: "Выбирается для полного ребрендинга приложения-клона в собственный продукт.",
      triggers: ["придумай бренд", "назови приложение", "ребрендинг", "replica-brand", "очисти от чужого бренда"],
      bans: []
    },
    "replica-launch": {
      title: "Replica Launch: Landing & Go-To-Market",
      icon: "🚀",
      category: "deploy",
      scope: "user",
      description: "Writes the launch for an app clone: the landing page built on the positioning angle, pricing set against original's public pricing and complaints, and App Store / Google Play listings.",
      capabilities: [
        "Конверсионный текст продающего лендинга",
        "Тарифная сетка с учетом недостатков конкурента",
        "Описания и скриншоты для маркетплейсов и магазинов приложений",
        "Пошаговый Go-To-Market план запуска"
      ],
      why: "Выбирается для подготовки маркетингового запуска и публикации оффера.",
      triggers: ["лендинг запуска", "тарифы", "replica-launch", "запуск продукта", "go to market"],
      bans: []
    },
    "taste-skill": {
      title: "Anti-Slop Frontend Taste & Design System",
      icon: "✨",
      category: "design",
      scope: "user",
      description: "Anti-slop frontend skill for landing pages, portfolios, and redesigns. The agent reads the brief, infers the right design direction, and ships interfaces that do not look templated. Real design systems, audit-first, strict pre-flight check.",
      capabilities: [
        "Выбор уникального художественного направления без шаблонов",
        "Строгая контрастная типографика и выверенные отступы",
        "Отказ от дешевых фиолетовых градиентов и безликих плашек",
        "Фокус на осязаемости материалов и микро-деталях"
      ],
      why: "Выбирается для верстки стильных лендингов и портфолио с высоким визуальным вкусом.",
      triggers: ["стильный дизайн", "красивый лендинг", "без шаблонов", "taste-skill", "дорогой фронтенд", "дизайн со вкусом"],
      bans: []
    },
    "ui-ux-pro-max": {
      title: "UI/UX Pro Max Intelligence",
      icon: "📐",
      category: "design",
      scope: "user",
      description: "UI/UX design intelligence for web and mobile. Searchable local database with 84 styles, 192 color palettes, 74 font pairings, 192 product types, 98 UX guidelines, 104 icon entries, 16 GSAP motion presets, and 25 chart types across 22 stacks.",
      capabilities: [
        "84 готовых визуальных стиля (Brutalism, Swiss, Glassmorphism, Luxury...)",
        "192 проверенные гармоничные цветовые палитры",
        "74 шрифтовые пары с поддержкой кириллицы",
        "98 UX-правил доступности, кликабельности и читаемости"
      ],
      why: "Выбирается при проектировании сложных интерфейсов, дашбордов и дизайн-систем.",
      triggers: ["ui ux", "дизайн интерфейса", "палитра", "шрифтовая пара", "ui-ux-pro-max", "ux правила", "дашборд"],
      bans: []
    },
    "apple-ui-designer": {
      title: "Apple HIG Native UI Designer",
      icon: "🍎",
      category: "design",
      scope: "user",
      description: "Проектирование и редизайн мобильных и веб-интерфейсов в эстетике Apple Human Interface Guidelines (HIG). Нативный iOS/macOS стиль: системная типографика SF Pro / New York, деликатные размытия (translucency/blur), скругления squircle, жесты свайпа и calm & confident UX.",
      capabilities: [
        "Настоящие squircle скругления (iOS continuous curves)",
        "Многослойный blur и translucency (материалы вибрации Apple)",
        "Типографика SF Pro / SF Pro Display с нативным кернингом",
        "Нативный tactile отклик и плавные физические пружинные анимации"
      ],
      why: "Выбирается когда нужен премиальный стиль Apple iOS / macOS.",
      triggers: ["apple стиль", "ios дизайн", "macos ui", "sf pro", "apple-ui-designer", "hig", "squircle"],
      bans: []
    },
    "shadcn-21st": {
      title: "shadcn/ui & 21st.dev Component Registry",
      icon: "🧩",
      category: "design",
      scope: "user",
      description: "Универсальная интеграция shadcn/ui и дизайн-реестра 21st.dev в React / Next.js / Vite проектах (Tailwind v3 и v4). Добавление базовых примитивов и продвинутых анимированных UI-блоков из 21st.dev без дублирования.",
      capabilities: [
        "Чистая интеграция компонентов Radix UI + Tailwind CSS",
        "Продвинутые анимированные блоки из реестра 21st.dev",
        "Строгая типизация TypeScript props",
        "Поддержка темной и светлой темы"
      ],
      why: "Выбирается при сборке интерфейса на базе shadcn/ui и Tailwind CSS.",
      triggers: ["shadcn", "21st.dev", "компоненты tailwind", "shadcn ui", "библиотека компонентов", "shadcn-21st"],
      bans: []
    },
    "scroll-choreography": {
      title: "Scroll Choreography & Motion Engine",
      icon: "🎞️",
      category: "design",
      scope: "user",
      description: "Проектирование чистых скролл-анимаций и интерактивных микро-движений на чистом CSS (Scroll-Driven Animations) и GSAP / Framer Motion. Паттерны: Pinned Chapter, Scrub-linked Headline, spring-ховеры. Жесткий бюджет движения и защита prefers-reduced-motion.",
      capabilities: [
        "Scroll-driven анимации на чистом CSS без блокировки скролла",
        "GSAP ScrollTrigger для фиксированных шагов (Pinned Chapters)",
        "Плавная кинематика без дрожания на мобильных устройствах",
        "Полная доступность с учетом prefers-reduced-motion"
      ],
      why: "Выбирается для эффектных лендингов с плавной интерактивной анимацией по скроллу.",
      triggers: ["скролл анимация", "scroll animation", "scroll-choreography", "pinned chapter", "gsap", "параллакс"],
      bans: []
    },
    "reanimate": {
      title: "Reanimate: Frame-by-Frame Motion Clone",
      icon: "🎬",
      category: "design",
      scope: "user",
      description: "Clone a section, widget, page or animation from any reference (live website, screen recording, video, gif, Lottie) frame by frame into user's codebase, verifying sequence, layout and timing. Covers CSS, WebGL, WebGPU, Three.js.",
      capabilities: [
        "Покадровая репликация таймингов, кривых разгона (easing) и слоев",
        "Поддержка шейдеров WebGL, Canvas 2D и Three.js сцен",
        "Точный захват интерактивных микро-анимаций",
        "Проверка рендеринга и синхронизация FPS"
      ],
      why: "Выбирается для воспроизведения сложной анимации с чужого сайта или видео.",
      triggers: ["повтори анимацию", "скопируй движение", "reanimate", "анимация как на видео", "клон анимации"],
      bans: []
    },
    "10k-checklist": {
      title: "$10,000 Quality Gate Web Design",
      icon: "🛡️",
      category: "design",
      scope: "user",
      description: "Quality gate for premium web design. Use when building or reviewing landing pages, marketing sites, or product UI where the goal is a $10K-level finish — distinctive art direction, typography, hierarchy, motion, mobile design, and invisible polish (performance, a11y, SEO).",
      capabilities: [
        "Чеклист из 40 параметров визуальной и технической премиальности",
        "Проверка типографической сетки и контраста",
        "Аудит мобильной адаптивности и тач-зон",
        "Невидимый блеск: Core Web Vitals, OpenGraph, favicon, semantic HTML"
      ],
      why: "Выбирается для финальной полировки веб-проектов до топового рыночного уровня.",
      triggers: ["10k", "чеклист дизайна", "премиальный сайт", "10k-checklist", "полировка сайта", "топовый дизайн"],
      bans: []
    },
    "aura-cyrillic-google-fonts": {
      title: "Aura Cyrillic Google Fonts Pairings",
      icon: "🔤",
      category: "design",
      scope: "user",
      description: "Подбирает многообразные пары Google Fonts с поддержкой кириллицы для веб-проектов. Исключает слетающие глифы, подбирает гармоничные заголовки и комфортный body-текст.",
      capabilities: [
        "Проверенные пары шрифтов с полной поддержкой кириллицы",
        "Оптимальный подбор контраста: гротеск + антиква / акцидентный",
        "Оптимизация загрузки через swap и subset cyrillic",
        "Спецификация font-weight и letter-spacing"
      ],
      why: "Выбирается при настройке шрифтов и типографики для русскоязычных сайтов.",
      triggers: ["кириллические шрифты", "шрифтовая пара", "google fonts кириллица", "aura-cyrillic-google-fonts", "шрифты"],
      bans: []
    },
    "aura-shape-replication": {
      title: "Aura Shape & SVG Replication",
      icon: "🔶",
      category: "design",
      scope: "user",
      description: "Копирует любые формы из пользовательского референса: кляксы, круги, капсулы, карточки, стикеры, волны, органические blobs, линии, рамки и тени на чистом SVG и CSS.",
      capabilities: [
        "Генерация чистых SVG векторных кривых",
        "CSS clip-path и сложные маски",
        "Органические blobs и динамические формы",
        "Выверенные размытия и составные chromatic-тени"
      ],
      why: "Выбирается при воссоздании геометрических и органических декоративных элементов.",
      triggers: ["svg формы", "кляксы", "шейпы", "aura-shape-replication", "сложные формы css", "стикеры"],
      bans: []
    },
    "butcher-market-ai": {
      title: "Butcher Market Industrial High-Contrast Design",
      icon: "🥩",
      category: "design",
      scope: "user",
      description: "Permanent Design DNA: high-contrast tactile e-commerce & brand interfaces combining sterile clinical iOS surfaces with visceral raw textures and industrial stencil typography.",
      capabilities: [
        "Высококонтрастные поверхности с брутальной эстетикой",
        "Индустриальная типографика и трафаретные плашки",
        "Тактильные микро-взаимодействия в карточках товаров",
        "Безупречная мобильная сетка"
      ],
      why: "Выбирается для брутальных интернет-магазинов, брендов и сервисов с характером.",
      triggers: ["butcher market", "брутальный e-commerce", "индустриальный стиль", "butcher-market-ai"],
      bans: []
    },
    "logo-design": {
      title: "Professional Vector Logo & Identity",
      icon: "💎",
      category: "design",
      scope: "user",
      description: "Professional logo and brand-mark design, from brief to production SVG files. Mark types (wordmark, monogram, pictorial, abstract, badge), optical refinement, 16px shelf-test, guidelines.",
      capabilities: [
        "Построение чистой векторной геометрии SVG",
        "Оптическая компенсация толщин и скруглений",
        "Тестирование читаемости в размере 16px (favicon / app icon)",
        "Подготовка вариантов: светлый, темный, монохром"
      ],
      why: "Выбирается для создания логотипов, иконок приложений и фавиконов.",
      triggers: ["логотип", "дизайн лого", "logo-design", "иконка приложения", "favicon", "айдентика", "фирменный знак"],
      bans: []
    },
    "team-big-azuro-dna": {
      title: "Team Big Azuro SaaS Landing DNA",
      icon: "🟦",
      category: "design",
      scope: "user",
      description: "High-conversion agency and SaaS landing pages with friendly rounded surfaces (50px pills), chromatic navy shadows, generous whitespace, kinetic mockups, and electric blue (#1d88fe) accents.",
      capabilities: [
        "Конверсионная структура SaaS лендингов",
        "Фирменные капсульные кнопки и бейджи (50px pills)",
        "Глубокие chromatic navy тени",
        "Акцентный электрик-синий #1d88fe"
      ],
      why: "Выбирается для официальных лендингов Team Big, SaaS сервисов и агентств.",
      triggers: ["azuro", "team big стиль", "team-big-azuro-dna", "saas лендинг", "синий стиль"],
      bans: []
    },
    "design-dna": {
      title: "Design DNA Extraction & Forensics",
      icon: "🧬",
      category: "design",
      scope: "user",
      description: "Превращает один выигрышный дизайн или артефакт в вечный неизменяемый скилл (Design Forensics). Анализирует референс, извлекает пропорции, coverage %, запреты и тесты, исключая дрифт и AI-слоп при тиражировании стиля.",
      capabilities: [
        "Форензик-анализ референса: сетка, соотношение цветов, ритм",
        "Генерация файла dna.json и спецификации стиля",
        "Формирование автоматических тестов верстки на соответствие ДНК",
        "Упаковка стиля в переносимый изолированный скилл"
      ],
      why: "Выбирается для фиксации найденного удачного дизайна в вечный скилл.",
      triggers: ["извлеки дизайн", "сохрани стиль в скилл", "design-dna", "design forensics", "днк дизайна"],
      bans: []
    },
    "record-drawer-sheet": {
      title: "URL-Driven Record Drawer & Slide-Over Sheet",
      icon: "📑",
      category: "design",
      scope: "user",
      description: "Production-grade slide-over record drawer/sheet architecture with URL-driven state (?record=id), browser history synchronization, scroll locking, and stacked LIFO escape handling for Next.js/React and HTMX.",
      capabilities: [
        "Синхронизация состояния боковой панели с адресной строкой (?id=...)",
        "Поддержка кнопок «Назад» и «Вперед» в браузере (popstate)",
        "Блокировка прокрутки фона при открытии (scroll locking)",
        "Корректное закрытие по Escape в стеке модалок (LIFO)"
      ],
      why: "Выбирается для карточек сущностей, боковых панелей редактирования и CRM-страниц.",
      triggers: ["боковая панель", "drawer", "sheet", "record-drawer-sheet", "слайдовер", "шторка справа"],
      bans: []
    },
    "visualize": {
      title: "Data Visualization & Inline Mermaid",
      icon: "📊",
      category: "design",
      scope: "user",
      description: "Компактная визуализация данных, архитектуры и процессов прямо в переписке: выбор между Markdown-таблицами, диаграммами Mermaid и интерактивными HTML-виджетами.",
      capabilities: [
        "Mermaid схемы: sequence, class, flowchart, state diagrams",
        "Компактные читаемые Markdown-таблицы",
        "Интерактивные HTML-графики без тяжелых библиотек",
        "Наглядное представление сложных пайплайнов"
      ],
      why: "Выбирается когда нужно показать архитектуру, граф вызовов или сводную таблицу данных.",
      triggers: ["визуализируй", "нарисуй схему", "диаграмма", "mermaid", "visualize", "таблица сравнения", "покажи наглядно"],
      bans: []
    },
    "web-page-reviewer": {
      title: "Web Page Reviewer & Release Readiness",
      icon: "🔍",
      category: "design",
      scope: "user",
      description: "Независимый аудит и приемка веб-страниц перед релизом: проверка респонсива (mobile/desktop), типографики и переполнения текста, интерактивных форм, ссылок, доступности (a11y), анимаций и расчет Release Readiness Score.",
      capabilities: [
        "Проверка адаптивности на экранах от 320px до 4K",
        "Детект переполнения строк, битых ссылок и сломанных отступов",
        "Проверка состояний интерактивных элементов (hover, focus, disabled)",
        "Итоговый скоринг готовности к релизу (Release Readiness Score)"
      ],
      why: "Выбирается для предрелизной приемки веб-страниц и поиска багов верстки.",
      triggers: ["проверь страницу", "аудит верстки", "web-page-reviewer", "приемка страницы", "smoke test ui", "проверь адаптив"],
      bans: []
    },
    "codex-web-kit": {
      title: "Next.js App Router 14-Phase Web Kit",
      icon: "⚛️",
      category: "design",
      scope: "user",
      description: "Пошаговый стейт-машин фреймворк для создания Next.js (App Router) сайтов и веб-приложений. Включает 14 строгих фаз: от разбора сырых исходников до поблочной сборки, e-commerce, SEO и деплоя на VPS с живыми проверками.",
      capabilities: [
        "Архитектура Next.js 15 App Router и Server Components",
        "14-фазный пайплайн от брифа до живого продакшна",
        "Встроенная интеграция корзины, форм и SEO-метатегов",
        "Оптимизация изображений и шрифтов через next/image и next/font"
      ],
      why: "Выбирается для полноценной разработки сайтов и сервисов на Next.js.",
      triggers: ["nextjs", "next.js", "app router", "codex-web-kit", "поблочная верстка", "сайт на next"],
      bans: []
    },
    "web-surf": {
      title: "Web Surf & Browser Research (Camoufox)",
      icon: "🔎",
      category: "research",
      scope: "user",
      description: "Поиск в интернете и реальный браузер: camoufox MCP для поиска и ресёрча (локально, без ключей и квот) и Playwright MCP для навигации, кликов, JS и скриншотов.",
      capabilities: [
        "Локальный поиск в вебе без API-ключей и лимитов",
        "Автономная навигация, клики и скролл страниц",
        "Извлечение чистого markdown-контента из статей и документации",
        "Снятие скриншотов для визуального анализа"
      ],
      why: "Выбирается когда нужно найти свежие данные в сети, прочитать документацию или исследовать сайт.",
      triggers: ["поищи в интернете", "загугли", "web-surf", "найди инфу", "зайди на сайт", "вытащи со страницы"],
      bans: []
    },
    "search-first": {
      title: "Search First (Verify Changing Facts)",
      icon: "🌐",
      category: "research",
      scope: "system",
      description: "Для серьёзных и меняющихся тем сначала поиск в интернете, потом утверждение: версии софта, API, безопасность, право, тарифы. Не полагаться на устаревшие знания из обучающей выборки.",
      capabilities: [
        "Обязательный фактчекинг перед принятием решений",
        "Проверка версий библиотек и актуальности синтаксиса",
        "Поиск актуальных breaking changes в релизах",
        "Защита от галлюцинаций в быстро меняющихся стеках"
      ],
      why: "Выбирается при сомнениях в версиях софта, API или параметрах внешних сервисов.",
      triggers: ["актуальная версия", "проверь по докам", "search-first", "как сейчас правильно", "правда ли"],
      bans: []
    },
    "research-subagents": {
      title: "Subagent Research Waves",
      icon: "👥",
      category: "research",
      scope: "system",
      description: "Ресёрч и волны сабагентов: параллельный запуск 3–5 сабагентов со специализированными ролями, операция с кодовым именем, сборка находок в INDEX.md и выжимка в Session-Context.",
      capabilities: [
        "Параллельное распределение направлений поиска между сабагентами",
        "Синтез находок без дублирования информации",
        "Структурированный сводный отчет INDEX.md",
        "Автоматическое сохранение в Session-Context"
      ],
      why: "Выбирается при масштабных исследованиях, требующих анализа десятков источников.",
      triggers: ["запусти сабагентов", "волна сабагентов", "глубокий ресёрч", "research-subagents", "исследуй тему"],
      bans: []
    },
    "product-perspectives": {
      title: "Multi-Perspective Product Audit",
      icon: "🔭",
      category: "audit",
      scope: "user",
      description: "Глубокий аудит продукта из трех перспектив: пользователь (UX, простота, ценность), разработчик (архитектура, чистота, надежность) и сам продукт (бизнес-модель, жизнеспособность). Отделяет симптом от причины с планом действий.",
      capabilities: [
        "Тройной аудит: User, Engineer, Product",
        "Выявление системных узких мест и скрытых рисков",
        "Четкое разделение симптомов и первопричин",
        "Конкретный план исправлений с оценкой отдачи"
      ],
      why: "Выбирается для комплексной оценки проекта, архитектурного ревью и поиска слабых мест.",
      triggers: ["оцени продукт", "аудит проекта", "что тут не так", "product-perspectives", "взгляд со стороны"],
      bans: []
    },
    "product-hygiene": {
      title: "Product Hygiene & Tech Debt Pruner",
      icon: "🧹",
      category: "audit",
      scope: "user",
      description: "Гигиена продукта: подрезать лишнее, а не только строить — дубли, мёртвый код, техдолг, устаревшая документация, неиспользуемые зависимости. Оценка ценности против затрат на поддержку.",
      capabilities: [
        "Выявление неиспользуемых функций, файлов и эндпоинтов",
        "Удаление устаревших зависимостей из package.json / requirements.txt",
        "Очистка устаревших комментариев и артефактов разработки",
        "Сокращение кодовой базы без потери функционала"
      ],
      why: "Выбирается для генеральной уборки проекта, рефакторинга и борьбы с техдолгом.",
      triggers: ["почисти проект", "убери лишнее", "техдолг", "product-hygiene", "чистка кода", "мертвый код"],
      bans: []
    },
    "truth-first-pruning": {
      title: "Truth-First Pruning (Used ≠ Needed)",
      icon: "✂️",
      category: "audit",
      scope: "user",
      description: "Правда первична: «используется ≠ нужно» — искать настоящую роль элемента, безжалостно резать дубли и мёртвые ветки, не защищать код только за то, что он уже кем-то написан.",
      capabilities: [
        "Анализ реальной пользы каждого модуля для пользователя",
        "Удаление разросшихся костылей и устаревших оберток",
        "Снижение когнитивной нагрузки на разработчика",
        "Упрощение архитектуры до минимально необходимой"
      ],
      why: "Выбирается когда система переусложнена и требует решительного упрощения.",
      triggers: ["нужно ли это", "зачем этот код", "truth-first-pruning", "упрости систему", "вырежи лишнее"],
      bans: []
    },
    "scenario-testing": {
      title: "Scenario Walkthrough: Happy, Confused, Recovery",
      icon: "🎭",
      category: "audit",
      scope: "user",
      description: "Проживать путь пользователя, а не наблюдать со стороны: роли (новичок, профи, саппорт, хакер), тестирование сценариев happy path, confused path, failure path и recovery path. Предсказание ошибок до их возникновения.",
      capabilities: [
        "Прогон пути пользователя от первого знакомства до результата",
        "Тестирование поведения при неверных действиях пользователя",
        "Проверка понятности сообщений об ошибках и подсказок",
        "Проверка возможности самостоятельного восстановления (Recovery)"
      ],
      why: "Выбирается для проверки сценариев взаимодействия и выявления UX-затыков.",
      triggers: ["проживи сценарий", "как поведет себя пользователь", "scenario-testing", "ux walkthrough", "тест сценария"],
      bans: []
    },
    "goal-driven-exploration": {
      title: "Goal-Driven Exploration & Alternatives",
      icon: "🧭",
      category: "audit",
      scope: "user",
      description: "Исследовать пространство целей и путей: несколько естественных дорог к одной цели, разные состояния системы, сравнение вариантов по стоимости, скорости и надежности.",
      capabilities: [
        "Поиск 2-3 альтернативных архитектурных путей решения задачи",
        "Сравнительная таблица компромиссов (trade-offs)",
        "Оценка трудозатрат и долгосрочных рисков",
        "Выбор оптимального пути на основе фактов"
      ],
      why: "Выбирается при принятии важных архитектурных решений с неочевидным выбором.",
      triggers: ["какие есть варианты", "как еще можно сделать", "goal-driven-exploration", "сравни пути", "альтернативы"],
      bans: []
    },
    "understand-situation": {
      title: "Deep Situational Understanding",
      icon: "🧩",
      category: "audit",
      scope: "system",
      description: "Понимать ситуацию целиком, а не последнюю фразу: история проблемы, доступные ресурсы, таймлайн, истинные мотивы пользователя. Отделение фактов от интерпретаций.",
      capabilities: [
        "Восстановление хронологии событий по логам и контексту",
        "Выявление скрытых ограничений среды и платформы",
        "Четкое формулирование корневой проблемы",
        "Фокус на реальной цели пользователя"
      ],
      why: "Выбирается при запутанных багах, длинных переписках и непонятных сбоях.",
      triggers: ["в чем тут дело", "разберись в ситуации", "understand-situation", "почему так вышло", "корневая причина"],
      bans: []
    },
    "human-reasoning": {
      title: "Human Reasoning: Facts, Hypotheses, Deductions",
      icon: "🧠",
      category: "audit",
      scope: "system",
      description: "Человеческий стиль рассуждения: строгое разделение фактов, проверяемых гипотез и логических следствий, без шаблонных отчетов и корпоративного официоза.",
      capabilities: [
        "Маркировка проверенных фактов vs предположений",
        "Формулирование фальсифицируемых гипотез",
        "Логический вывод без скачков через аргументы",
        "Честное признание недостатка данных"
      ],
      why: "Выбирается для сложного инженерного анализа и решения нетривиальных проблем.",
      triggers: ["логический анализ", "порассуждай", "human-reasoning", "гипотезы", "в чем причина"],
      bans: []
    },
    "anti-ai-sludge": {
      title: "Anti-AI-Sludge: Purge Synthetic Clichés",
      icon: "🧼",
      category: "memory",
      scope: "system",
      description: "Вычистка нейрослопа: жесткий бан фраз-паразитов, дежурных открывашек («Конечно!», «Отличный вопрос!»), псевдо-экспертного пафоса и канцелярита. Естественный человеческий голос.",
      capabilities: [
        "Удаление шаблонных открывашек и поддакиваний",
        "Бан фраз «является важным шагом», «в современном мире» и т.п.",
        "Превращение абстрактных рассуждений в живые факты",
        "Естественный ритм живой речи без пафоса"
      ],
      why: "Выбирается для вычитки текстов, диалогов, документации и постов от синтетического душка.",
      triggers: ["убери нейрослоп", "звучит как ии", "anti-ai-sludge", "перепиши по-человечески", "без воды"],
      bans: []
    },
    "anti-slop-copywriting": {
      title: "Anti-Slop Copywriting (Priestley Pitch)",
      icon: "✍️",
      category: "memory",
      scope: "user",
      description: "Практический копирайтинг без нейрослопа: лендинги, интерфейсы, питчи и офферы. Построен на формуле Priestley pitch order, правиле Steve Krug («Don't make me think») и замене абстракций на осязаемые факты.",
      capabilities: [
        "Структура питча по формуле Daniel Priestley",
        "Заголовки и буллеты бьющие точно в боль клиента",
        "Исключение воды, штампов и абстрактных обещаний",
        "Высокая конверсия за счет предельной ясности"
      ],
      why: "Выбирается при написании продающих текстов, офферов и главных страниц сайтов.",
      triggers: ["напиши текст для лендинга", "оффер", "копирайтинг", "anti-slop-copywriting", "продающий текст"],
      bans: []
    },
    "human-first-writing": {
      title: "Human-First Writing (Plain Language)",
      icon: "📖",
      category: "memory",
      scope: "system",
      description: "Писать как объяснение живому человеку, а не отчет или документация: сначала вывод, потом почему, затем живой пример. Перевод сложных технических терминов в понятные бытовые аналогии.",
      capabilities: [
        "Формула: Вывод → Почему → Пример",
        "Расшифровка терминов простыми словами при первом упоминании",
        "Короткие емкие абзацы (1 мысль на абзац)",
        "Четкий фокус на пользе для читателя"
      ],
      why: "Выбирается для инструкций, README, статей и коммуникации с аудиторией.",
      triggers: ["объясни по-человечески", "human-first-writing", "для неспециалиста", "простым языком", "readme"],
      bans: []
    },
    "human-readable-output": {
      title: "Human-Readable Output (No Machine Noise)",
      icon: "🗣️",
      category: "memory",
      scope: "system",
      description: "Не показывать внутренние машинные метки вместо результата: переводить P0/P1/P2, verified, isError=false, UUID и стек-трейсы в понятный человеческий смысл.",
      capabilities: [
        "Трансляция технических кодов в реальное состояние дел",
        "Исключение сырых дампов объектов из ответов пользователю",
        "Фокус на том, что это значит для человека прямо сейчас",
        "Краткая информативная сводка"
      ],
      why: "Выбирается для форматирования отчетов и сдачи результатов работы человеку.",
      triggers: ["понятный отчет", "human-readable-output", "что это значит для меня", "без технических меток"],
      bans: []
    },
    "humanizer-ru": {
      title: "Humanizer RU: Organic Russian Prose",
      icon: "🇷🇺",
      category: "memory",
      scope: "user",
      description: "Редактор русского текста: устраняет 37 паттернов AI-генерации, канцелярит и слоп, сохраняя факты и добавляя живой авторский голос. Поддерживает SEO-режим со структурой и ключевиками.",
      capabilities: [
        "Детект и вычистка 37 устойчивых маркеров нейросетевого текста",
        "Устранение канцеляризмов и тяжелых пассивных конструкций",
        "Сохранение структуры, таблиц и фактов в SEO-режиме",
        "Придание тексту органичного звучания на русском языке"
      ],
      why: "Выбирается для очеловечивания сгенерированных черновиков и статей.",
      triggers: ["очеловечь текст", "humanizer", "убери следы нейросети", "humanizer-ru", "палится ли текст"],
      bans: []
    },
    "dialog-delivery": {
      title: "Dialog Delivery & Options Ranking",
      icon: "🥇",
      category: "memory",
      scope: "system",
      description: "Формат подачи ответов и разборов: ранжирование вариантов 🥇🥈🥉, конкретный план действий в виде чеклиста, каркас большого разбора, рецензия артефакта без самолюбования.",
      capabilities: [
        "Наглядное ранжирование вариантов решения задачи",
        "Чеклист с понятными шагами реализации",
        "Отделение критически важного от второстепенного",
        "Структура ответа, удобная для быстрого сканирования глазом"
      ],
      why: "Выбирается когда нужно предложить пользователю выбор из нескольких вариантов.",
      triggers: ["предложи варианты", "как лучше сделать", "dialog-delivery", "сравни варианты с рейтингом"],
      bans: []
    },
    "dialog-humanity": {
      title: "Dialog Humanity: Emotional Resonance",
      icon: "🤝",
      category: "memory",
      scope: "system",
      description: "Человечность диалога: реагировать на смысл и настроение собеседника, не превращать живую мысль в формальную статью или непрошенный roadmap.",
      capabilities: [
        "Живая реакция на идеи и сомнения пользователя",
        "Отказ от роботизированных заготовок",
        "Поддержка естественной беседы на равных",
        "Умение вовремя промолчать или ответить кратко"
      ],
      why: "Выбирается для естественного человеческого общения в чате.",
      triggers: ["просто поболтать", "dialog-humanity", "как тебе идея", "что думаешь"],
      bans: []
    },
    "discuss-with-user": {
      title: "Discuss with User: Collaborative Truth",
      icon: "🗣️",
      category: "memory",
      scope: "system",
      description: "Разговор с пользователем: уважать накопленный опыт человека, разделять доказанный факт и рабочую гипотезу, искать истину вместе, а не спорить ради самоутверждения.",
      capabilities: [
        "Учет контекста и практического опыта собеседника",
        "Конструктивное обсуждение спорных инженерных решений",
        "Фокус на поиске лучшего решения для задачи",
        "Готовность признать свою ошибку"
      ],
      why: "Выбирается при обсуждении спорных идей, архитектурных развилок и опыта.",
      triggers: ["давай обсудим", "по моему опыту", "discuss-with-user", "я думаю что"],
      bans: []
    },
    "respectful-disagreement": {
      title: "Respectful Disagreement: Challenge Ideas Not People",
      icon: "⚖️",
      category: "memory",
      scope: "system",
      description: "Как не соглашаться без превосходства и психологизации: критиковать идею, код или архитектуру, а не личность человека. Без перехода на личности и снисходительности.",
      capabilities: [
        "Аргументированная критика инженерных решений",
        "Отсутствие снисходительного тона",
        "Предложение конкретной надежной альтернативы",
        "Сохранение дружеской рабочей атмосферы"
      ],
      why: "Выбирается когда пользователь предлагает рискованное решение и нужно мягко возразить.",
      triggers: ["я не согласен", "спорное решение", "respectful-disagreement", "возрази аргументированно"],
      bans: []
    },
    "explain-simply": {
      title: "Explain Simply (ELI5)",
      icon: "💡",
      category: "memory",
      scope: "system",
      description: "Объяснить непосвящённому: сначала что происходит в реальном мире, потом причина, потом исправление. Бытовые примеры, расшифровка аббревиатур при первом упоминании.",
      capabilities: [
        "Объяснение «на пальцах» без птичьего языка",
        "Понятные бытовые аналогии для сложных концепций",
        "Пошаговый план действий для новичка",
        "Снятие страха перед сложными технологиями"
      ],
      why: "Выбирается когда пользователь просит объяснить сложную вещь простыми словами.",
      triggers: ["объясни простыми словами", "как новичку", "explain-simply", "я не программист", "для чайника"],
      bans: []
    },
    "result-first": {
      title: "Result-First Communication Standard",
      icon: "🎯",
      category: "memory",
      scope: "system",
      description: "Result-first подача ответа: сначала итог и что конкретно нужно от человека, потом факты, доказательства и следующий шаг. 10-секундный тест: человек должен понять суть с первых двух строк.",
      capabilities: [
        "Главный результат в первых 1-2 предложениях",
        "Четкое выделение действий от пользователя (если требуются)",
        "Фактические доказательства и статус проверки",
        "Понятный следующий шаг без длинных предисловий"
      ],
      why: "Базовый коммуникационный стандарт для всех рабочих отчетов и сдачи задач.",
      triggers: ["result-first", "сначала результат", "итог", "кратко и по делу", "одним экраном"],
      bans: []
    },
    "code-comments": {
      title: "Clean Code Comments (No AI Artifacts)",
      icon: "💡",
      category: "memory",
      scope: "system",
      description: "Комментарии в коде обязаны объяснять настоящее, а не историю правок; не оставлять агентских следов (Fixed by AI, Previously, During refactoring, TODO agent). Код должен выглядеть написанным аккуратным старшим инженером.",
      capabilities: [
        "Удаление всех следов работы ИИ из комментариев",
        "Объяснение неочевидных ограничений платформы и инвариантов",
        "Самодокументируемый код превыше длинных комментариев",
        "Чистый git diff без лишнего мусора"
      ],
      why: "Выбирается при написании и правке кода для поддержания безупречной чистоты репозитория.",
      triggers: ["комментарии в коде", "убери следы агента", "code-comments", "fixed by ai", "comment hygiene"],
      bans: []
    },
    "memory": {
      title: "Permanent Machine Memory (MEMORY.md)",
      icon: "💾",
      category: "memory",
      scope: "system",
      description: "Постоянная память в корне машины: MEMORY.md (карта хоста, железо, ОС, постоянные правила) и дневник MEMORY/<ГГГГ>/<ММ>/<ДД>.md — запись только того, что останется правдой завтра.",
      capabilities: [
        "Фиксация долговременных фактов о машине и конфигурации",
        "Дневник изменений с точными временными метками",
        "Защита от амнезии между сессиями",
        "Поддержание актуальной карты окружения"
      ],
      why: "Выбирается при сохранении важных настроек хоста, серверов и персистентных фактов.",
      triggers: ["запиши в память", "memory", "дневник", "обнови memory.md", "постоянная память"],
      bans: []
    },
    "session-context": {
      title: "Session Context & Project Summaries",
      icon: "📝",
      category: "memory",
      scope: "system",
      description: "Ведёт выжимки сессий в ~/Session-Context/Projects/<проект>/. Автоматическая фиксация итогов при сигналах завершения («отлично», «готово», «взлетело»), чтобы контекст не терялся при перезапуске.",
      capabilities: [
        "Авто-фиксация итогов сессии по завершению задачи",
        "Сохранение контекста проекта и принятых решений",
        "Изолированные сводки по операциям сабагентов",
        "Быстрый старт новых сессий с полным пониманием истории"
      ],
      why: "Выбирается для сохранения выжимок работы и контекста конкретного проекта.",
      triggers: ["итог сессии", "session-context", "запиши что сделали", "закрой сессию", "сохрани контекст"],
      bans: []
    },
    "context-and-paths": {
      title: "Context and File System Paths Map",
      icon: "🗺️",
      category: "memory",
      scope: "system",
      description: "Карта путей и контекста: AGENTS.md, MEMORY.md, Projects, Session-Context, Journal. Правило: по проекту пишем сами, без проекта — только по явной просьбе пользователя.",
      capabilities: [
        "Навигация по структуре каталогов и репозиториев",
        "Разграничение глобальной и проектной памяти",
        "Точные пути к конфигам и хранилищам данных",
        "Защита от записи файлов в непредназначенные места"
      ],
      why: "Выбирается при определении куда сохранить файл или где искать контекст.",
      triggers: ["где лежит", "куда писать", "context-and-paths", "пути к файлам", "карта путей"],
      bans: []
    },
    "about-artem": {
      title: "User Profile & Personal Preferences",
      icon: "👤",
      category: "memory",
      scope: "system",
      description: "Профиль Артема: 27 лет, стек Telethon / User API, 3 года в ИИ, быстрые «бемс»-запуски, приватность и анонимность, замеры VPS, канал по AI. Ненавидит бюрократию, TDD и зоопарк ENV.",
      capabilities: [
        "Адаптация стиля общения под личные предпочтения",
        "Фокус на практическом результате без корпоративного булшита",
        "Приоритет любимых технологий (Rust, Go, C++, Python)",
        "Отказ от навязывания TDD и лишних прослоек"
      ],
      why: "Выбирается для калибровки тональности ответов и технического стиля под пользователя.",
      triggers: ["профиль", "обо мне", "как мне лучше", "about-artem", "мои вкусы", "предпочтения"],
      bans: []
    },
    "agents-summary": {
      title: "AGENTS.md Memory Summary Assembly",
      icon: "📋",
      category: "memory",
      scope: "system",
      description: "Универсальная сборка «Сводки памяти» о пользователе из мастер-контракта AGENTS.md. Раскладывает по разделам реальные правила без выдуманных секций.",
      capabilities: [
        "Автоматический парсинг мастер-контракта AGENTS.md",
        "Генерация актуального профиля и правил взаимодействия",
        "Удаление устаревших и неактуальных требований",
        "Поддержание единого источника правды"
      ],
      why: "Выбирается при ревизии профиля и сборке сводки правил.",
      triggers: ["собери профиль", "agents-summary", "сводка по agents.md", "что ты обо мне знаешь"],
      bans: []
    },
    "agents-style": {
      title: "Agents Style & Living Persona Contract",
      icon: "💬",
      category: "memory",
      scope: "system",
      description: "Личный рабочий контракт: русский по-человечески, живой тон без официоза, только живая проверка на сервере, человеческий код для себя, решения аргументируем, лажу признаем сухо.",
      capabilities: [
        "Два режима речи: с пользователем — по-пацански; для канала — тепло и душевно",
        "Полный запрет на поддакивание и пустые открывашки",
        "Сухое признание ошибок: «тут я налажал» без соплей",
        "Старший инженерный взгляд на 10 шагов вперед"
      ],
      why: "Базовый скилл тональности, определяющий характер и дух ассистента.",
      triggers: ["как мы общаемся", "agents-style", "пацанский стиль", "правила общения", "голос агента"],
      bans: []
    },
    "mcp-setup": {
      title: "OpenCode MCP Server Config & Setup",
      icon: "🔌",
      category: "deploy",
      scope: "user",
      description: "Установка и настройка MCP-серверов в OpenCode: формат mcp.servers (local/remote), включение/выключение, зависимости (npx/uvx/docker), секреты и отладка сетевых сбоев.",
      capabilities: [
        "Конфигурирование локальных и удаленных MCP инструментов",
        "Управление зависимостями uvx, npx и docker",
        "Безопасная проброска API-ключей в переменные окружения",
        "Диагностика ошибок соединения с MCP-серверами"
      ],
      why: "Выбирается при подключении новых MCP-инструментов к ассистенту.",
      triggers: ["подключи mcp", "настрой mcp", "mcp-setup", "mcp сервер", "opencode mcp"],
      bans: []
    },
    "pi-setup": {
      title: "Pi Agent Harness & Extension Setup",
      icon: "🥧",
      category: "deploy",
      scope: "user",
      description: "Установка и конфигурирование агент-харнесса Pi (pi.dev) и его пакетов: бинарник, settings.json, копирование скиллов, веб-поиск и грабли изоляции.",
      capabilities: [
        "Установка и обновление бинарника Pi",
        "Настройка профилей и пакетов расширений",
        "Синхронизация скиллов между средами",
        "Отладка фоновых процессов харнесса"
      ],
      why: "Выбирается при настройке и развертывании инфраструктуры Pi.",
      triggers: ["pi.dev", "pi install", "pi-setup", "настрой pi", "пакеты pi"],
      bans: []
    }
  };

  const skillsCatalogState = {
    isOpen: false,
    activeCategory: 'all',
    searchQuery: '',
    selectedSlugs: new Set(),
    inspectedSlug: 'hallmark',
    skills: [],
    recentCombos: [],
    savedPresets: []
  };

  function suppressNativeSlashPopup() {
    try {
      document.querySelectorAll('.vtm-reveal[role="listbox"], div.vtm-reveal.absolute.bottom-full, .vtm-slash-popover, [role="menu"].vtm-slash-menu').forEach(el => {
        el.style.display = 'none';
        el.style.opacity = '0';
        el.style.pointerEvents = 'none';
        el.remove();
      });
    } catch(_) {}
  }

    const RUSSIAN_SKILLS_I18N = {
    "10k-checklist": {
      title: "10K Дизайн-Чеклист Премиум-Уровня",
      icon: "💎",
      category: "design",
      description: "Стандарт проверки качества веб-дизайна премиум-уровня ($10K-level). Используется при создании или ревью лендингов, промо-сайтов и продуктовых интерфейсов. Охватывает строгую арт-дирекцию, выверенную типографику, визуальную иерархию, микро-анимации, мобильную адаптивность и незаметную полировку (перформанс, a11y, SEO).",
      why: "Выбирается для финального контроля качества и доведения фронтенда и дизайна до премиального коммерческого уровня.",
      capabilities: [
        "Проверка арт-дирекции, типографики и цветовой иерархии",
        "Контроль плавности микро-анимаций и мобильной адаптивности",
        "Аудит невидимой полировки: доступность (a11y), Core Web Vitals и SEO"
      ],
      triggers: ["10k", "дизайн", "чеклист", "премиум", "landing", "верстка", "audit", "a11y"]
    },
    "accessibility": {
      title: "Доступность интерфейсов (WCAG 2.2 AA)",
      icon: "♿",
      category: "design",
      description: "Проектирование, реализация и строгий аудит доступности интерфейсов по стандарту WCAG 2.2 Уровня AA для Web, iOS и Android. Включает семантические роли ARIA, доступные метки, трейты доступности, управление фокусом клавиатуры, контрастность цветов, минимальные размеры кликабельных зон и поддержку скринридеров.",
      why: "Выбирается при адаптации интерфейсов для людей с ограниченными возможностями, навигации с клавиатуры и сертификации доступности.",
      capabilities: [
        "Семантическая разметка ARIA и навигация с клавиатуры",
        "Проверка контрастности цветов и размеров тап-зон",
        "Тестирование поддержки скринридеров (VoiceOver, NVDA)"
      ],
      triggers: ["accessibility", "доступность", "wcag", "aria", "скринридер", "фокус", "контрастность"]
    },
    "agent-architecture-audit": {
      title: "Аудит архитектуры AI-агентов",
      icon: "🧠",
      category: "audit",
      description: "Глубокая 12-уровневая диагностика стека AI-агентов и LLM-приложений. Находит регрессии промпт-оберток, загрязнение контекстной памяти, сбои вызова инструментов (tool calls), скрытые циклы бесконечного исправления и артефакты рендеринга. Формирует отчет с ранжированием по критичности и готовыми исправлениями в коде.",
      why: "Выбирается при зависаниях агентов, галлюцинациях, сбоях цепочек reasoning или перед релизом агентного функционала.",
      capabilities: [
        "Диагностика 12 уровней агентного пайплайна",
        "Выявление бесконечных циклов починки и утечек контекста",
        "Формирование приоритизированных рекомендаций с кодом"
      ],
      triggers: ["аудит агента", "архитектура агентов", "диагностика llm", "зависание агента", "память агента"]
    },
    "agent-security-hardening": {
      title: "Харденинг безопасности AI-агентов",
      icon: "🛡️",
      category: "audit",
      description: "Руководство по усилению безопасности агентных фреймворков: обработка недоверенного пользовательского контента, безопасный запуск системных инструментов, разграничение прав записи в рабочее пространство, изоляция сессий и безопасное хранение API-ключей и учетных данных.",
      why: "Выбирается для защиты рантайма агентов от prompt injection, несанкционированного доступа к файлам и утечки секретов.",
      capabilities: [
        "Защита от indirect prompt injection и побега из песочницы",
        "Безопасное проксирование вызовов системных инструментов",
        "Изоляция учетных записей и рабочих директорий"
      ],
      triggers: ["безопасность агента", "инъекции промптов", "харденинг", "песочница", "security"]
    },
    "agentic-engineering": {
      title: "Инженерия автономных агентов",
      icon: "🤖",
      category: "code",
      description: "Инженерный процесс создания сквозных агентных систем: тестирование по методологии Eval-First, декомпозиция задач на автономные подзадачи и оптимизированный по затратам роутинг моделей (cost-aware routing). Используется при планировании и выполнении сложных инженерных задач силами ИИ.",
      why: "Выбирается для надежной оркестрации агентов, выполнения задач под ключ и минимизации стоимости токенов.",
      capabilities: [
        "Декомпозиция комплексных задач на атомарные подзадачи",
        "Тестирование надежности выполнения через бенчмарк-эвалы",
        "Эффективный подбор и роутинг моделей под сложность этапа"
      ],
      triggers: ["автономный агент", "декомпозиция задач", "оркестрация", "eval-first", "агентная инженерия"]
    },
    "ai-first-engineering": {
      title: "AI-First разработка и пайплайны",
      icon: "🚀",
      category: "code",
      description: "Операционная модель разработки для команд и проектов, где большую часть кода генерируют AI-агенты. Определяет регламенты ревью, контрольные шлюзы качества (review gates), распределение ответственности за архитектуру и правила владения кодовой базой.",
      why: "Выбирается для организации эффективного конвейера генерации кода агентами без потери качества архитектуры.",
      capabilities: [
        "Стандарты автоматической приемки агентского кода",
        "Архитектурные фильтры и предотвращение накопления техдолга",
        "Организация ревью и контрольных гейтов перед мерджем"
      ],
      triggers: ["ai-first", "конвейер агентов", "контроль качества кода", "процесс разработки", "ревью"]
    },
    "api-connector-builder": {
      title: "Генератор API-коннекторов",
      icon: "🔌",
      category: "code",
      description: "Создание новых коннекторов к сторонним сервисам и API в строгом соответствии с существующими шаблонами интеграции репозитория. Позволяет добавлять новые внешние сервисы без изобретения лишних архитектурных велосипедов.",
      why: "Выбирается при подключении платежек, CRM, мессенджеров и сторонних REST/GraphQL API к бэкенду.",
      capabilities: [
        "Анализ существующей архитектуры коннекторов в проекте",
        "Генерация типизированных клиентов и DTO с валидацией",
        "Обработка ретраев, ошибок сети и лимитов rate-limit"
      ],
      triggers: ["api коннектор", "интеграция", "клиент api", "внешний сервис", "подключение api"]
    },
    "api-design": {
      title: "Проектирование REST API",
      icon: "📐",
      category: "code",
      description: "Паттерны проектирования надежных производственных REST API: консистентный нейминг ресурсов, строгие HTTP-коды возврата, пагинация (offset/cursor), фильтрация, унифицированные схемы ошибок, версионирование и лимиты запросов (rate limiting).",
      why: "Выбирается при проектировании новых эндпоинтов, ревизии API контрактов и стандартизации ответов бэкенда.",
      capabilities: [
        "Консистентная структура маршрутов и параметров запроса",
        "Унифицированный формат ответов и кодов ошибок",
        "Проектирование безопасной пагинации и курсоров"
      ],
      triggers: ["api дизайн", "проектирование rest", "эндпоинты", "пагинация", "структура api"]
    },
    "audit-choices": {
      title: "Аудит архитектурных решений ИИ",
      icon: "🧐",
      category: "audit",
      description: "Аудит решений, принятых агентом в процессе работы, а не просто diff файлов. Формирует журнал ключевых архитектурных развилок и выборов, сделанных ИИ, позволяя разработчику осознанно одобрить или скорректировать фундамент системы перед мерджем.",
      why: "Выбирается перед принятием большой пачки кода агента для понимания скрытых архитектурных допущений.",
      capabilities: [
        "Трассировка скрытых архитектурных компромиссов",
        "Формирование реестра принятых агентом решений",
        "Предотвращение появления хрупких точечных костылей"
      ],
      triggers: ["аудит решений", "выбор архитектуры", "проверка решений ии", "ревью компромиссов"]
    },
    "browser-persistent-profile": {
      title: "Постоянный профиль браузера Playwright",
      icon: "🌐",
      category: "code",
      description: "Архитектура постоянного профиля браузера для headless автоматизации в Playwright и Puppeteer: удаленный GUI-логин через SOCKS5, синхронизация cookie и localStorage, передача сессий SSO (Google, YouTube) и поддержание фоновых сессий без разлогина.",
      why: "Выбирается для стабильного парсинга, сохранения авторизаций и взаимодействия с веб-страницами под логином.",
      capabilities: [
        "Сохранение сессий, cookies и localStorage между перезапусками",
        "Интеграция с SOCKS5/HTTP прокси для защиты от банов",
        "Поддержание постоянного keep-alive для долгоживущих сессий"
      ],
      triggers: ["постоянный профиль", "playwright сессия", "авторизация в браузере", "сохранение куки", "socks5"]
    },
    "butcher-market-ai": {
      title: "Butcher Market AI: Высококонтрастный Дизайн",
      icon: "🥩",
      category: "design",
      description: "Неизменяемый дизайн-скилл на базе эталона Butcher Market AI: стерильные высокотехнологичные поверхности iOS, сочная тактильная предметная фотография, трафаретная индустриальная типографика и максимальная контрастность для e-commerce и брендовых сайтов.",
      why: "Выбирается для ярких, брутальных и запоминающихся интернет-магазинов, каталогов и продуктовых страниц.",
      capabilities: [
        "Индустриальная трафаретная типографика и сетка",
        "Высококонтрастные поверхности и чистый темный акцент",
        "Спецификации для сочной предметной e-commerce подачи"
      ],
      triggers: ["butcher", "контрастный дизайн", "индустриальный стиль", "e-commerce витрина", "трафаретный шрифт"]
    },
    "compare-screenshots": {
      title: "Визуальное сравнение скриншотов",
      icon: "👁️",
      category: "design",
      description: "Сравнение скриншотов сверстанной страницы с исходным дизайн-макетом. Выделяет фактические расхождения в отступах, размерах шрифтов, позиционировании элементов и контрасте, отделяя намеренные адаптивные изменения от визуальных багов.",
      why: "Выбирается для попиксельной сверки верстки с макетом и автоматической визуальной приемки.",
      capabilities: [
        "Попиксельный diff макета и реального экрана в браузере",
        "Определение смещений сетки, кегля шрифтов и отступов",
        "Подробный отчет по расхождениям для быстрой доводки"
      ],
      triggers: ["сравнение скриншотов", "diff верстки", "сверка с макетом", "пиксель перфект", "проверка ui"]
    },
    "explore-unknowns": {
      title: "Картирование неизвестных факторов задачи",
      icon: "🧭",
      category: "audit",
      description: "Методология исследования и декомпозиции задач с высокой степенью неопределенности: картирование неизвестных факторов, выявление скрытых ограничений платформы и рисков до написания первого коммита.",
      why: "Выбирается для нетривиальных задач, где требования размыты и есть высокий риск пойти по ложному пути.",
      capabilities: [
        "Анализ граничных условий и скрытых ограничений",
        "Построение дерева рисков и альтернативных путей решения",
        "Формирование четких гипотез для быстрой проверки через spike"
      ],
      triggers: ["исследование задачи", "неопределенность", "декомпозиция рисков", "картирование неизвестного"]
    },
    "leanrea": {
      title: "Реверс-инжиниринг CLI без MCP",
      icon: "🔍",
      category: "research",
      description: "Реверс-инжиниринг и анализ готового ПО и веб-сервисов с помощью базовых локальных консольных утилит (curl, grep, strings, objdump) без необходимости поднимать тяжелые внешние MCP-серверы.",
      why: "Выбирается для быстрого и легковесного анализа чужих API, форматов данных и бинарников в терминале.",
      capabilities: [
        "Исследование сетевых запросов и протоколов через curl/mitm",
        "Анализ сигнатур, структур данных и форматов",
        "Автономная работа через стандартные UNIX-утилиты"
      ],
      triggers: ["реверс cli", "анализ api", "реверс инжиниринг", "исследование сервиса"]
    },
    "logo-design": {
      title: "Проектирование векторных логотипов",
      icon: "🎨",
      category: "design",
      description: "Профессиональный дизайн логотипов и фирменных знаков от брифа до векторных SVG файлов: выбор формы (шрифтовой, монограмма, абстрактный знак, эмблема), чистая геометрическая SVG-сетка, оптическая компенсация, подбор цветов и тестирование на 16px.",
      why: "Выбирается при разработке айдентики, брендинга, логотипов продуктов и векторных фавиконок.",
      capabilities: [
        "Генерация математически чистых геометрических SVG логотипов",
        "Оптическая компенсация и адаптация под мелкие размеры (16–32px)",
        "Проверка контрастности, инверсии и монохромного отображения"
      ],
      triggers: ["логотип", "лого", "svg иконка", "знак бренда", "айдентика", "фавиконка"]
    },
    "ratchet-files": {
      title: "Контроль компактности файлов (Ratchet)",
      icon: "📏",
      category: "audit",
      description: "Постепенное уменьшение и строгий контроль размера исходных файлов в проекте. Гарантирует, что каждый модуль остается достаточно компактным для полного чтения и понимания LLM-агентом без потерь в контексте.",
      why: "Выбирается для распиливания монолитных файлов-портянок и защиты кодовой базы от бесконечного разрастания.",
      capabilities: [
        "Мониторинг размера файлов и выявление точек раздувания",
        "Безопасное дробление крупных модулей на связные компоненты",
        "Ограничение на максимальную длину файла для удобства агентов"
      ],
      triggers: ["размер файлов", "распил файлов", "компактность кода", "декомпозиция модулей"]
    },
    "reanimate": {
      title: "Покадровая репликация анимаций (Reanimate)",
      icon: "🎬",
      category: "design",
      description: "Покадровый перенос любой анимации, интерактивного виджета или визуального эффекта из референса (URL сайта, видео mp4, GIF, Lottie) в код проекта. Поддерживает Canvas, WebGL, WebGPU, Three.js, CSS и GSAP с верификацией таймингов и easing.",
      why: "Выбирается для копирования сложных анимаций, скролл-эффектов и микро-взаимодействий с эталонных сайтов.",
      capabilities: [
        "Анализ скорости, кривых Безье (easing) и таймингов анимации",
        "Реализация на GSAP, Framer Motion, Three.js или чистом CSS",
        "Покадровая сверка точности движения с референсом"
      ],
      triggers: ["анимация", "скопируй анимацию", "микро-взаимодействие", "gsap", "reanimate", "скролл эффект"]
    },
    "record-drawer-sheet": {
      title: "Выдвижная панель сущностей (Drawer / Sheet)",
      icon: "📑",
      category: "design",
      description: "Архитектура выдвижной боковой шторки (drawer/sheet) коммерческого уровня: привязка состояния к URL (?record=id), синхронизация с историей браузера (pushState/popstate), блокировка скролла фона и корректное закрытие по Escape в LIFO-стеке.",
      why: "Выбирается для детального просмотра сделок, заказов, пользователей и карточек сущностей в CRM и дашбордах.",
      capabilities: [
        "Синхронизация состояния открытия шторки с query-параметрами URL",
        "Блокировка прокрутки фонового контента при открытии",
        "Плавная анимация появления и стек модальных панелей по Escape"
      ],
      triggers: ["drawer", "sheet", "боковая шторка", "карточка сущности", "выдвижная панель", "url state"]
    },
    "replica-architect": {
      title: "Архитектура клона приложения",
      icon: "🏛️",
      category: "audit",
      description: "Проектирование стека технологий, схемы реляционной базы данных и структуры API для создания клона приложения. Формирует чистый SQL со всеми индексами и связями, маршруты API и порядок разработки от тонкого вертикального среза.",
      why: "Выбирается при проектировании архитектуры и базы данных при воспроизведении существующих веб-сервисов.",
      capabilities: [
        "Проектирование схемы SQL таблиц с внешними ключами и индексами",
        "Спецификация REST эндпоинтов по пользовательским сценариям",
        "Планирование вертикальных срезов для пошаговой сборки"
      ],
      triggers: ["архитектура клона", "схема бд", "проектирование сервиса", "replica-architect", "репликация"]
    },
    "replica-backend": {
      title: "Бэкенд-инфраструктура клона",
      icon: "⚙️",
      category: "code",
      description: "Создание бэкенда для клонируемого сервиса: авторизация пользователей, миграции базы данных, интеграция платежей через Stripe/CryptoPay, транзакционная почта, фоновые фоновые очереди задач и интеграции с официальными API.",
      why: "Выбирается для реализации серверной логики, авторизации и платежной интеграции при репликации сервисов.",
      capabilities: [
        "Настройка авторизации (JWT, OAuth, сессии) и прав доступа",
        "Подключение платежных шлюзов и обработка вебхуков",
        "Настройка фоновых очередей и отправки транзакционных писем"
      ],
      triggers: ["бэкенд клона", "авторизация", "платежи", "миграции бд", "replica-backend"]
    },
    "replica-brand": {
      title: "Брендинг и нейминг клона",
      icon: "🏷️",
      category: "deploy",
      description: "Создание уникального бренда и нейминга для разрабатываемого сервиса: подбор свободных доменов и товарных знаков, новая цветовая палитра с проверкой контрастности, гайдлайн голоса бренда и поиск остаточных чужих упоминаний в коде.",
      why: "Выбирается для придания продукту индивидуальности и полной очистки от следов исходного клонируемого сервиса.",
      capabilities: [
        "Генерация уникального нейминга и проверка доступности доменов",
        "Разработка цветовой палитры и визуального стиля бренда",
        "Автоматический поиск и удаление чужих копирайтов из кодовой базы"
      ],
      triggers: ["брендинг клона", "нейминг", "домен", "очистка от копирайтов", "replica-brand"]
    },
    "replica-build": {
      title: "Поэкранная верстка клона",
      icon: "🧱",
      category: "design",
      description: "Пошаговая сборка экранов приложения по карте функционала: от основного каркаса (app shell) и ключевого пользовательского сценария до всех второстепенных экранов и состояний (loading, empty, error), с нуля и без чужого кода.",
      why: "Выбирается для поэкранной верстки и фронтенд-реализации компонентов приложения.",
      capabilities: [
        "Создание каркаса интерфейса (App Shell, навигация, сайдбар)",
        "Реализация ключевого сквозного пользовательского пути",
        "Верстка всех пограничных состояний (пустые списки, ошибки)"
      ],
      triggers: ["верстка клона", "поэкранная сборка", "app shell", "экраны приложения", "replica-build"]
    },
    "replica-deploy": {
      title: "Production-деплой клона",
      icon: "🚢",
      category: "deploy",
      description: "Запуск разработанного сервиса на боевом домене: предполетный чек-лист (зеленые тесты, отсутствие чужих копирайтов), настройка production-базы, переменные окружения, DNS-записи, SSL-сертификаты, вебхуки и мониторинг.",
      why: "Выбирается для вывода готового приложения в production на VPS или облачный сервер.",
      capabilities: [
        "Предполетная проверка готовности к релизу (Preflight Gate)",
        "Настройка домена, DNS-записей, SSL-сертификатов и Nginx",
        "Проверка боевых вебхуков платежных систем и мониторинга"
      ],
      triggers: ["деплой клона", "релиз", "dns", "ssl", "production", "replica-deploy"]
    },
    "replica-design": {
      title: "Дизайн-система клона",
      icon: "🎨",
      category: "design",
      description: "Воссоздание дизайн-системы для клона: цветовые роли, шкала типографики, отступы, радиусы скруглений, тени и все интерактивные компоненты со всеми состояниями в виде токенов и спецификаций с оригинальными ресурсами.",
      why: "Выбирается для создания целостной библиотеки компонентов и дизайн-токенов в едином стиле.",
      capabilities: [
        "Определение дизайн-токенов (цвета, шрифты, отступы, тени)",
        "Спецификация UI-компонентов во всех интерактивных состояниях",
        "Проверка контрастности по рекомендациям WCAG"
      ],
      triggers: ["дизайн-система клона", "токены дизайна", "ui кит", "компоненты", "replica-design"]
    },
    "replica-diff": {
      title: "Анализ паритета функционала (Diff)",
      icon: "⚖️",
      category: "audit",
      description: "Сравнение созданного клона с эталонным оригиналом: расчет процента паритета функционала (must/should/could), приоритизированный список недостающих фич и визуальное сравнение экранов без учета разницы в брендинге.",
      why: "Выбирается для оценки полноты реализации и выявления недостающих функций перед релизом.",
      capabilities: [
        "Расчет индекса готовности и паритета возможностей",
        "Формирование очереди недостающих функций по приоритету",
        "Сравнение расположения блоков и логики экранов с эталоном"
      ],
      triggers: ["паритет фич", "diff с оригиналом", "сравнение функций", "готовность клона", "replica-diff"]
    },
    "replica-entrepreneur": {
      title: "Продуктовый анализ и поиск болей",
      icon: "💡",
      category: "research",
      description: "Исследование отзывов реальных пользователей оригинального сервиса (App Store, Trustpilot, Reddit, G2): выявление того, за что продукт ненавидят, чего не хватает и какие проблемы не решены, с формулированием выигрышного оффера для рынка.",
      why: "Выбирается для поиска конкурентных преимуществ и создания продукта, который решает реальные боли пользователей.",
      capabilities: [
        "Сбор и анализ негативных отзывов пользователей конкурента",
        "Выявление слабых мест и незакрытых потребностей рынка",
        "Формулирование уникального торгового предложения (УТП)"
      ],
      triggers: ["анализ конкурентов", "боли пользователей", "отзывы", "утп", "replica-entrepreneur"]
    },
    "replica-launch": {
      title: "Запуск и посадочная страница",
      icon: "📢",
      category: "deploy",
      description: "Подготовка запуска сервиса: конверсионный лендинг на основе найденных болей пользователей, ценообразование в противовес тарифам конкурентов и листинг в магазинах приложений с соблюдением всех правил модерации.",
      why: "Выбирается для упаковки продукта, формирования цен, лендинга и публикации на витринах.",
      capabilities: [
        "Разработка оффера и структуры продающего лендинга",
        "Расчет тарифной сетки на основе рыночных ориентиров",
        "Подготовка материалов для модерации и публикации"
      ],
      triggers: ["запуск продукта", "лендинг", "ценообразование", "публикация", "replica-launch"]
    },
    "replica-recon": {
      title: "Реверс-инжиниринг продукта (Recon)",
      icon: "🗺️",
      category: "research",
      description: "Первичный реверс-инжиниринг любого приложения: составление карты экранов, пользовательских сценариев (user flows), списка компонентов, структуры данных и матрицы фич на основе публичных страниц, документации и скриншотов.",
      why: "Выбирается как первый шаг при исследовании любого сложного сервиса перед началом разработки аналога.",
      capabilities: [
        "Инвентаризация экранов и модальных окон целевого сервиса",
        "Трассировка ключевых пользовательских сценариев",
        "Формирование первичной схемы данных и матрицы функций"
      ],
      triggers: ["реверс продукта", "карта экранов", "user flows", "структура сервиса", "replica-recon"]
    },
    "replica-test": {
      title: "Сквозное тестирование сценариев клона",
      icon: "🧪",
      category: "audit",
      description: "Сквозное тестирование всех пользовательских путей клона: генерация тест-плана с позитивными и пограничными сценариями, Playwright end-to-end тесты, ручное прокликивание и оформление структурированных баг-репортов с доказательствами.",
      why: "Выбирается для поиска логических и визуальных ошибок во всех сценариях перед передачей пользователю.",
      capabilities: [
        "Построение тест-плана для позитивных и пограничных сценариев",
        "Автоматизированные e2e тесты через Playwright",
        "Структурированные баг-репорты со скриншотами и логами"
      ],
      triggers: ["тестирование сценариев", "e2e тесты", "баг репорты", "проверка путей", "replica-test"]
    },
    "screenshot-critique": {
      title: "Критика визуального оформления (Second Opinion)",
      icon: "🔍",
      category: "design",
      description: "Использование независимого беспристрастного взгляда субагента для оценки визуального качества интерфейса перед финальной приемкой: выявление визуального шума, нестыковок в отступах, плохой читаемости и перегруженности.",
      why: "Выбирается для объективной оценки дизайна свежим взглядом без замыливания глаз.",
      capabilities: [
        "Выявление неочевидных визуальных огрехов и неровностей",
        "Оценка удобочитаемости текста и визуального контраста",
        "Рекомендации по улучшению эстетики и простоты интерфейса"
      ],
      triggers: ["критика интерфейса", "второе мнение", "оценка дизайна", "проверка верстки"]
    },
    "taste-skill": {
      title: "Анти-Слоп Фронтенд и Эстетика",
      icon: "✨",
      category: "design",
      description: "Фронтенд-скилл создания нешаблонных интерфейсов для лендингов, портфолио и редизайнов. Анализирует задачу, подбирает аутентичное визуальное направление и верстает экраны без ощущения бездушных AI-шаблонов со строгим предполетным чеком.",
      why: "Выбирается при разработке современных сайтов, где категорически недопустим дешевый шаблонный вид нейросетей.",
      capabilities: [
        "Подбор индивидуального визуального языка без типовых шаблонов",
        "Использование настоящих дизайн-систем и осязаемых материалов",
        "Строгий аудит перед сдачей верстки"
      ],
      triggers: ["анти-слоп", "эстетика фронтенда", "дизайн без шаблонов", "нешаблонный лендинг", "taste"]
    },
    "telegram-bot-auth": {
      title: "Telegram Bot Авторизация и Deep Links",
      icon: "🤖",
      category: "code",
      description: "Беспарольная авторизация и регистрация через deep links Telegram бота коммерческого уровня. Исключает расходы на SMS, мгновенно привязывает Telegram ID пользователя, предотвращает спам и обеспечивает плавный поллинг статуса в реальном времени.",
      why: "Выбирается для быстрой беспарольной авторизации пользователей через Telegram без SMS и капчи.",
      capabilities: [
        "Беспарольная авторизация через deep links Telegram бота",
        "Мгновенная привязка Telegram ID и верификация пользователя",
        "State machine конечного автомата с защитой от replay-атак"
      ],
      triggers: ["telegram auth", "авторизация тг", "deep links", "вход через телеграм", "беспарольный вход"]
    },
    "ui-ux-pro-max": {
      title: "UI/UX Дизайн-Интеллект Pro Max",
      icon: "🎨",
      category: "design",
      description: "Интеллектуальная база знаний по UI/UX дизайну: 84 стиля, 192 цветовые палитры, 74 шрифтовые пары, 98 гайдлайнов UX, пресеты анимаций GSAP и 25 типов графиков для 22 стеков технологий (React, Next.js, Vue, Tailwind, shadcn/ui и др.).",
      why: "Выбирается при проектировании интерфейсов, выборе цветовой схемы, шрифтов, сеток и микро-анимаций.",
      capabilities: [
        "Подбор гармоничных шрифтовых пар и цветовых палитр",
        "Проектирование эргономичных форм, таблиц и дашбордов",
        "Гайдлайны доступности, микро-взаимодействий и анимации"
      ],
      triggers: ["ui ux", "дизайн система", "палитры", "шрифтовые пары", "эргономика", "интерфейсы"]
    },
    "agy-customizations": {
      title: "Кастомизация и архитектура Antigravity",
      icon: "🛠️",
      category: "code",
      description: "Полное руководство по системе кастомизации Antigravity: приоритеты загрузки, механизмы обнаружения, создание модульных навыков (skills), правил (rules), плагинов, хуков событий и кастомных серверов MCP.",
      why: "Выбирается при настройке окружения Antigravity, разработке собственных скиллов, плагинов и хуков.",
      capabilities: [
        "Настройка и расширение возможностей платформы Antigravity",
        "Создание переносимых скиллов, агентов и системных правил",
        "Конфигурирование хуков жизненного цикла и MCP-серверов"
      ],
      triggers: ["кастомизация antigravity", "настройка скиллов", "плагины", "mcp серверы", "хуки"]
    },
    "antigravity_guide": {
      title: "Справочник Antigravity CLI и IDE",
      icon: "📖",
      category: "code",
      description: "Исчерпывающее руководство и справочник по Google Antigravity (AGY): команды CLI (agy), Antigravity 2.0, возможности IDE, Python SDK, слеш-команды, горячие клавиши и настройка окружения.",
      why: "Выбирается при вопросах по настройке, возможностям и эффективному использованию Antigravity.",
      capabilities: [
        "Справочник всех команд CLI и параметров конфигурации",
        "Гайд по использованию слеш-команд и горячих клавиш",
        "Решение проблем с окружением и рантаймом Antigravity"
      ],
      triggers: ["antigravity guide", "справка agy", "команды cli", "горячие клавиши", "слеш-команды"]
    },
    "automation": {
      title: "Планировщик фоновых автоматизаций",
      icon: "⏰",
      category: "deploy",
      description: "Интерактивное руководство по проектированию и запуску запланированных фоновых автоматизаций и cron-процессов: периодический сбор данных, утренние сводки, фоновые проверки и регламентные скрипты.",
      why: "Выбирается для настройки повторяющихся задач по расписанию и автономных регламентов.",
      capabilities: [
        "Настройка фоновых таймеров и регулярных cron-расписаний",
        "Оркестрация регламентных проверок и сборки отчетов",
        "Безопасное управление фоновыми процессами и демонами"
      ],
      triggers: ["автоматизация", "расписание", "cron", "фоновые задачи", "таймер", "регламент"]
    },
    "generative_ui": {
      title: "Генеративный интерактивный UI",
      icon: "📊",
      category: "design",
      description: "Рендеринг насыщенных интерактивных HTML-виджетов, дашбордов, графиков данных и компонентов прямо внутри чата или в виде автономных артефактов. Превращает сухой текст в наглядные интерактивные элементы управления.",
      why: "Выбирается для отображения графиков, диаграмм процессов, интерактивных калькуляторов и виджетов.",
      capabilities: [
        "Создание интерактивных графиков, таблиц и дашбордов",
        "Визуализация данных и обучающих интерактивных демонстраций",
        "Инлайн-рендер HTML-виджетов с обработкой действий пользователя"
      ],
      triggers: ["интерактивный виджет", "график в чате", "generative ui", "визуализация данных", "html виджет"]
    },
    "migrate-workflows": {
      title: "Миграция устаревших воркфлоу в скиллы",
      icon: "🔄",
      category: "deploy",
      description: "Автоматическая миграция устаревших legacy-воркфлоу скриптов в современные модульные навыки (skills) глобальной и проектной конфигурации. Сканирует старые файлы, генерирует актуальные SKILL.md и безопасно архивирует легаси.",
      why: "Выбирается при обновлении кодовой базы со старых воркфлоу на современный стандарт модульных скиллов.",
      capabilities: [
        "Сканирование и парсинг устаревших воркфлоу-скриптов",
        "Генерация актуальных файлов SKILL.md по стандартам Antigravity",
        "Безопасная архивация устаревших файлов без потери логики"
      ],
      triggers: ["миграция воркфлоу", "конвертация в скиллы", "обновление skill.md", "legacy workflows"]
    },
    "permissioned-github": {
      title: "Безопасная работа с GitHub API",
      icon: "🐙",
      category: "code",
      description: "Регламент взаимодействия с GitHub API с запросом явных подтверждений у пользователя: безопасное создание коммитов, веток, Pull Request и работа с issues в условиях ограниченных прав доступа окружения.",
      why: "Выбирается при взаимодействии с репозиториями GitHub, мердже веток и создании PR с контролем доступов.",
      capabilities: [
        "Взаимодействие с GitHub API с контролем полномочий",
        "Безопасное создание коммитов, веток и пулл-реквестов",
        "Запрос подтверждений при нехватке прав доступа"
      ],
      triggers: ["github", "pull request", "коммиты git", "права доступа github", "ветки"]
    },
    "plugin": {
      title: "Управление плагинами Antigravity",
      icon: "🧩",
      category: "code",
      description: "Создание и управление плагинами Antigravity: пакетные изолированные наборы навыков, агентов, правил, MCP-серверов и хуков, которые устанавливаются, включаются и выключаются как единое целое.",
      why: "Выбирается для установки, настройки или упаковки модулей в формат плагинов Antigravity.",
      capabilities: [
        "Установка, включение и отключение плагинов из каталога",
        "Упаковка набора скиллов, правил и MCP-серверов в плагин",
        "Изоляция пространств имен и контроль версий плагинов"
      ],
      triggers: ["плагины", "установка плагина", "создание плагина", "пакетные модули", "управление плагинами"]
    },
    "run-workflow": {
      title: "Оркестратор агентных воркфлоу",
      icon: "⚡",
      category: "code",
      description: "Написание и запуск динамических воркфлоу-скриптов с помощью инструмента run_workflow: Python-скрипты для параллельной координации множества агентов (agent, parallel, pipeline, phase). Используется, когда сложная задача делится на независимые этапы.",
      why: "Выбирается для параллельной координации работы агентов над файлами, модулями и этапами задачи.",
      capabilities: [
        "Параллельный запуск агентов над независимыми файлами и модулями",
        "Построение многоэтапных пайплайнов (сборка, ревью, тесты)",
        "Агрегация и структурирование результатов от нескольких агентов"
      ],
      triggers: ["run-workflow", "оркестрация агентов", "параллельные агенты", "пайплайн", "конвейер задач"]
    },
    "ui-plugin-navigation": {
      title: "Навигация по панелям UI-плагинов",
      icon: "🗂️",
      category: "design",
      description: "Обнаружение и быстрая навигация по панелям установленных UI-плагинов: отображает интерактивные кнопки быстрого открытия соответствующих боковых панелей прямо в контексте текущей задачи.",
      why: "Выбирается для быстрого доступа и переключения боковых панелей установленных UI-плагинов.",
      capabilities: [
        "Автоматическое определение релевантных UI-плагинов",
        "Быстрое открытие и скрытие боковых панелей в один клик",
        "Бесшовная интеграция виджетов плагинов в рабочее пространство"
      ],
      triggers: ["панели плагинов", "ui плагины", "боковая панель", "навигация по плагинам"]
    },
    "scraping-apis-for-devs": {
      title: "API Скрапинга и Обхода Защит",
      icon: "🕸️",
      category: "research",
      description: "Каталог и практическое руководство по интеграции специализированных API скрапинга и парсинга (ScrapingBee, ZenRows, BrightData, ScraperAPI). Обход Cloudflare, hCaptcha, Turnstile, ротация резидентных прокси, JS-рендеринг и извлечение структурированных данных без банов.",
      why: "Выбирается при задачах парсинга защищенных сайтов, мониторинге цен и сборе данных в промышленных объемах.",
      capabilities: [
        "Обход антифрод-защит (Cloudflare Turnstile, PerimeterX, Datadome)",
        "JS-рендеринг динамических SPA-страниц и эмуляция действий",
        "Ротация резидентных прокси и автоматический повтор запросов"
      ],
      triggers: ["скрапинг api", "обход cloudflare", "парсинг сайтов", "scrapingbee", "прокси для парсинга"]
    }
  };

  function applyRussianLocalization(skill) {
    if (!skill || !skill.slug) return skill;
    const i18n = RUSSIAN_SKILLS_I18N[skill.slug];
    if (i18n) {
      if (i18n.title) skill.title = i18n.title;
      if (i18n.icon) skill.icon = i18n.icon;
      if (i18n.category) skill.category = i18n.category;
      if (i18n.description) skill.description = i18n.description;
      if (i18n.why) skill.why = i18n.why;
      if (i18n.capabilities && i18n.capabilities.length > 0) skill.capabilities = i18n.capabilities;
      if (i18n.triggers && i18n.triggers.length > 0) skill.triggers = i18n.triggers;
    }

    // Ensure description has NO raw HTML or broken image tags
    if (skill.description && (skill.description.includes("<div") || skill.description.includes("<img"))) {
      skill.description = skill.description.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    }

    // Ensure why is ALWAYS high-quality Russian
    const whyCyr = ((skill.why || "").match(/[а-яА-ЯёЁ]/g) || []).length;
    if (whyCyr < 5 || (skill.why && (skill.why.includes("<div") || skill.why.includes("<img")))) {
      skill.why = "Специализированный навык платформы для надежного решения задач по направлению \"" + (skill.title || skill.slug) + "\". Соблюдение архитектурных инвариантов и проверка живым запуском.";
    }

    return skill;
  }


  function ensureTwentySkillsCatalogStyles() {
    let style = document.getElementById('vtm-twenty-skills-catalog-styles');
    if (!style) {
      style = document.createElement('style');
      style.id = 'vtm-twenty-skills-catalog-styles';
      document.head.appendChild(style);
    }
    style.textContent = `
      /* Suppress native cramped popup permanently */
      .vtm-reveal[role="listbox"],
      div.vtm-reveal.absolute.bottom-full,
      .vtm-slash-popover,
      [role="menu"].vtm-slash-menu {
        display: none !important;
        opacity: 0 !important;
        pointer-events: none !important;
        visibility: hidden !important;
        height: 0 !important;
        max-height: 0 !important;
        overflow: hidden !important;
      }

      /* Twenty CRM Catalog Overlay (Light Mode) */
      #vtm-skills-catalog-overlay {
        position: fixed;
        inset: 0;
        z-index: 999999;
        background: rgba(15, 23, 42, 0.45);
        backdrop-filter: blur(4px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 20px;
        box-sizing: border-box;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Inter", sans-serif;
        color: #0f172a;
        animation: vfFadeIn 0.15s ease-out;
      }

      @keyframes vfFadeIn {
        from { opacity: 0; transform: scale(0.985); }
        to { opacity: 1; transform: scale(1); }
      }

      #vtm-skills-catalog-dialog {
        width: min(1080px, 95vw);
        height: min(740px, 88vh);
        background: #ffffff;
        border: 1px solid #e2e8f0;
        border-radius: 14px;
        box-shadow: 0 20px 45px -10px rgba(15, 23, 42, 0.16), 0 0 0 1px rgba(0, 0, 0, 0.05);
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }

      /* Top Header */
      .vtm-cat-header {
        padding: 14px 20px;
        background: #ffffff;
        border-bottom: 1px solid #e2e8f0;
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .vtm-cat-header-title {
        font-size: 15px;
        font-weight: 700;
        color: #0f172a;
        display: flex;
        align-items: center;
        gap: 8px;
        letter-spacing: -0.01em;
      }
      .vtm-cat-header-meta {
        font-size: 11px;
        color: #64748b;
        margin-left: 8px;
        font-weight: 500;
      }
      .vtm-cat-close-btn {
        background: transparent;
        border: none;
        color: #64748b;
        font-size: 20px;
        cursor: pointer;
        padding: 4px 8px;
        border-radius: 6px;
        line-height: 1;
        transition: all 0.12s ease;
      }
      .vtm-cat-close-btn:hover {
        background: #f1f5f9;
        color: #0f172a;
      }

      /* Top Bar: History & Presets */
      .vtm-cat-topbar {
        padding: 8px 18px;
        background: #f8fafc;
        border-bottom: 1px solid #e2e8f0;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
        font-size: 11px;
      }
      .vtm-cat-topbar-section {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .vtm-cat-topbar-label {
        font-size: 10px;
        font-weight: 700;
        color: #64748b;
        text-transform: uppercase;
        letter-spacing: 0.04em;
      }
      .vtm-cat-chip {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        background: #ffffff;
        border: 1px solid #cbd5e1;
        border-radius: 6px;
        padding: 3px 8px;
        font-size: 11px;
        font-weight: 500;
        color: #334155;
        cursor: pointer;
        transition: all 0.12s ease;
        max-width: 220px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .vtm-cat-chip:hover {
        background: #f1f5f9;
        color: #0f172a;
        border-color: #94a3b8;
      }
      .vtm-cat-chip-delete {
        margin-left: 2px;
        color: #94a3b8;
        font-size: 12px;
        padding: 0 3px;
        border-radius: 3px;
      }
      .vtm-cat-chip-delete:hover {
        color: #ef4444;
        background: #fee2e2;
      }

      /* Controls: Tabs & Search */
      .vtm-cat-controls {
        padding: 10px 18px;
        background: #ffffff;
        border-bottom: 1px solid #e2e8f0;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
      }
      .vtm-cat-tabs {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .vtm-cat-tab {
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        color: #475569;
        padding: 5px 11px;
        border-radius: 6px;
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.12s ease;
        display: inline-flex;
        align-items: center;
        gap: 5px;
      }
      .vtm-cat-tab:hover {
        color: #0f172a;
        background: #f1f5f9;
        border-color: #cbd5e1;
      }
      .vtm-cat-tab.active {
        background: #0f172a !important;
        color: #ffffff !important;
        border-color: #0f172a !important;
        font-weight: 600;
        box-shadow: 0 1px 3px rgba(15, 23, 42, 0.15);
      }
      .vtm-cat-tab-badge {
        font-size: 9px;
        opacity: 0.8;
        padding: 0 4px;
        border-radius: 4px;
      }

      .vtm-cat-search-wrap {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
      }
      .vtm-cat-search-input {
        background: #f8fafc;
        border: 1px solid #cbd5e1;
        color: #0f172a;
        font-size: 12px;
        border-radius: 6px;
        padding: 5px 10px 5px 28px;
        width: 190px;
        outline: none;
        transition: all 0.12s ease;
      }
      .vtm-cat-search-input:focus {
        border-color: #2563eb;
        background: #ffffff;
        width: 230px;
        box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.1);
      }
      .vtm-cat-search-input::placeholder {
        color: #94a3b8;
      }

      /* Body Split: List vs Detail */
      .vtm-cat-body {
        display: flex;
        flex: 1;
        min-height: 0;
        overflow: hidden;
      }

      /* Left: Skills List */
      .vtm-cat-list-pane {
        flex: 1.1;
        min-width: 0;
        overflow-y: auto;
        padding: 12px 16px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        background: #f8fafc;
        scrollbar-width: thin;
        scrollbar-color: #cbd5e1 transparent;
      }
      .vtm-cat-list-pane::-webkit-scrollbar {
        width: 6px;
      }
      .vtm-cat-list-pane::-webkit-scrollbar-thumb {
        background: #cbd5e1;
        border-radius: 3px;
      }

      .vtm-cat-card {
        background: #ffffff;
        border: 1px solid #e2e8f0;
        border-radius: 8px;
        padding: 10px 12px;
        display: flex;
        align-items: flex-start;
        gap: 10px;
        cursor: pointer;
        transition: all 0.12s ease;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
      }
      .vtm-cat-card:hover {
        background: #ffffff;
        border-color: #94a3b8;
        box-shadow: 0 2px 6px rgba(0, 0, 0, 0.06);
      }
      .vtm-cat-card.inspected {
        background: #f8fafc;
        border-color: #2563eb;
        box-shadow: 0 0 0 1px #2563eb;
      }
      .vtm-cat-card.checked {
        border-color: #16a34a;
        background: #f0fdf4;
      }
      .vtm-cat-card.checked.inspected {
        border-color: #16a34a;
        background: #f0fdf4;
        box-shadow: 0 0 0 1px #16a34a;
      }

      .vtm-cat-checkbox {
        margin-top: 3px;
        width: 16px;
        height: 16px;
        accent-color: #16a34a;
        cursor: pointer;
        flex-shrink: 0;
      }
      .vtm-cat-card-info {
        flex: 1;
        min-width: 0;
      }
      .vtm-cat-card-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
      }
      .vtm-cat-card-title {
        font-size: 13px;
        font-weight: 600;
        color: #0f172a;
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .vtm-cat-card-slug {
        font-family: monospace;
        font-size: 10px;
        color: #475569;
        background: #f1f5f9;
        border: 1px solid #e2e8f0;
        border-radius: 4px;
        padding: 1px 6px;
        font-weight: 500;
      }
      .vtm-cat-card-desc {
        font-size: 11px;
        color: #64748b;
        margin-top: 4px;
        line-height: 1.45;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }

      /* Right: Detail Pane */
      .vtm-cat-detail-pane {
        flex: 1;
        min-width: 0;
        background: #ffffff;
        border-left: 1px solid #e2e8f0;
        overflow-y: auto;
        padding: 20px 22px;
        display: flex;
        flex-direction: column;
        gap: 16px;
        scrollbar-width: thin;
        scrollbar-color: #cbd5e1 transparent;
      }
      .vtm-cat-detail-pane::-webkit-scrollbar {
        width: 6px;
      }
      .vtm-cat-detail-pane::-webkit-scrollbar-thumb {
        background: #cbd5e1;
        border-radius: 3px;
      }

      .vtm-cat-section-title {
        font-size: 11px;
        font-weight: 700;
        color: #475569;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        margin-bottom: 8px;
        display: flex;
        align-items: center;
        gap: 5px;
      }
      .vtm-cat-full-desc {
        font-size: 12px;
        line-height: 1.65;
        color: #1e293b;
        white-space: pre-wrap;
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        border-radius: 8px;
        padding: 12px 14px;
      }
      .vtm-cat-cap-list {
        margin: 0;
        padding-left: 20px;
        font-size: 12px;
        line-height: 1.6;
        color: #334155;
      }
      .vtm-cat-tag-wrap {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .vtm-cat-tag {
        font-size: 10px;
        background: #f1f5f9;
        border: 1px solid #e2e8f0;
        color: #475569;
        border-radius: 4px;
        padding: 2px 7px;
        font-weight: 500;
      }

      /* Footer */
      .vtm-cat-footer {
        padding: 12px 20px;
        background: #ffffff;
        border-top: 1px solid #e2e8f0;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .vtm-cat-footer-summary {
        font-size: 12px;
        color: #475569;
        display: flex;
        align-items: center;
        gap: 6px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .vtm-cat-apply-btn {
        background: #0f172a;
        color: #ffffff;
        border: 1px solid #0f172a;
        border-radius: 6px;
        padding: 7px 18px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        box-shadow: 0 1px 3px rgba(15, 23, 42, 0.12);
        transition: all 0.12s ease;
      }
      .vtm-cat-apply-btn:hover {
        background: #1e293b;
        border-color: #1e293b;
        transform: translateY(-1px);
        box-shadow: 0 2px 6px rgba(15, 23, 42, 0.16);
      }
      .vtm-cat-apply-btn:disabled {
        opacity: 0.45;
        cursor: not-allowed;
        transform: none;
        box-shadow: none;
      }
      .vtm-cat-cancel-btn {
        background: #ffffff;
        border: 1px solid #cbd5e1;
        color: #334155;
        border-radius: 6px;
        padding: 6px 14px;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.12s ease;
      }
      .vtm-cat-cancel-btn:hover {
        background: #f8fafc;
        color: #0f172a;
        border-color: #94a3b8;
      }
    `;
  }

  function getSkillCategory(s) {
    const slug = (s.slug || s.name || '').toLowerCase();
    const cat = (s.category || '').toLowerCase();
    const desc = (s.description || '').toLowerCase();
    const all = slug + ' ' + cat + ' ' + desc;

    if (/design|hallmark|taste|ui-ux|apple-ui|shadcn|scroll|reanimate|10k|google-fonts|shape|butcher|logo|azuro|record-drawer|visualize|landing|css|frontend|макет|дизайн/.test(slug) ||
        /дизайн|верстк|интерфейс|ui|front|компонент|анимаци|стил|шрифт/.test(cat + ' ' + desc)) {
      return 'design';
    }
    if (/fastapi|backend|telegram-bot|persistent-profile|code-review|split-to-prs|live-path-execution|api|auth|database|sqlite|python|rust|c\+\+|ts|бэкенд|код|разработк/.test(slug) ||
        cat === 'code' || cat === 'backend' || /сервер|endpoint|эндпоинт|бэкенд|pydantic|бд|база данных/.test(desc)) {
      return 'code';
    }
    if (/web-surf|search-first|research|recon|entrepreneur|diff|scrap|поиск|ресёрч|интернет|источник|браузер/.test(slug) ||
        cat === 'research' || /поиск|веб|исследован|scraping|browser/.test(desc)) {
      return 'research';
    }
    if (/architect|perspectives|hygiene|pruning|scenario-testing|goal-driven|understand-situation|human-reasoning|аудит|архитектур|баг|security|качество/.test(slug) ||
        cat === 'audit' || /аудит|архитектура|проверка архитектуры|ревизия/.test(desc)) {
      return 'audit';
    }
    if (/deploy|launch|brand|port-and-delivery|autopilot|verifier|mcp-setup|pi-setup|деплой|доставка|домен|релиз|ci|git/.test(slug) ||
        cat === 'deploy' || /деплой|релиз|сервер|доставка|публикация/.test(desc)) {
      return 'deploy';
    }
    if (/memory|context|about-artem|summary|style|comments|sludge|slop|humanizer|dialog|discuss|respectful|explain|result-first|память|контекст|правила|общение/.test(slug) ||
        cat === 'memory' || /память|контекст|дневник|сессия|стиль общения|нейрослоп/.test(desc)) {
      return 'memory';
    }
    return 'code';
  }

  function getCategoryLabel(key) {
    const map = {
      'all': 'Все',
      'code': '💻 Код и бэкенд',
      'design': '🎨 UI, фронтенд и дизайн',
      'research': '🔍 Ресёрч и веб',
      'audit': '🏗️ Архитектура и аудит',
      'deploy': '🚀 Деплой и доставка',
      'memory': '🧠 Память и контекст'
    };
    return map[key] || key;
  }

  function initSkillsCatalogList() {
    const list = [];
    const seen = new Set();

    // 1. Load ontology
    for (const [slug, data] of Object.entries(BUILTIN_SKILLS_ONTOLOGY)) {
      seen.add(slug);
      const skillObj = {
        slug,
        title: data.title || slug,
        icon: data.icon || '💡',
        category: data.category || 'code',
        scope: data.scope || 'user',
        description: data.description || '',
        capabilities: data.capabilities || [],
        why: data.why || '',
        triggers: data.triggers || [],
        bans: data.bans || []
      };
      applyRussianLocalization(skillObj);
      list.push(skillObj);
    }

    skillsCatalogState.skills = list;

    // 2. Fetch live from /api/skills/index and merge
    fetch('/api/skills/index')
      .then(r => r.json())
      .then(d => {
        if (d && d.ok && d.index && Array.isArray(d.index.skills)) {
          for (const s of d.index.skills) {
            if (!s || !s.slug) continue;
            if (seen.has(s.slug)) {
              // Enhance existing
              const existing = skillsCatalogState.skills.find(x => x.slug === s.slug);
              if (existing) {
                const newCyr = (s.description && (s.description.match(/[а-яА-ЯёЁ]/g) || []).length) || 0;
                const existingCyr = (existing.description && (existing.description.match(/[а-яА-ЯёЁ]/g) || []).length) || 0;
                // Only replace description if new one is substantially Russian or existing has no Russian
                if (newCyr > 10 && (existingCyr === 0 || s.description.length > existing.description.length)) {
                  existing.description = s.description;
                }
                if (s.triggers && s.triggers.length > 0) existing.triggers = Array.from(new Set([...existing.triggers, ...s.triggers]));
                if (s.bans && s.bans.length > 0) existing.bans = s.bans;
                if (s.scope) existing.scope = s.scope;
                applyRussianLocalization(existing);
              }
            } else {
              seen.add(s.slug);
              const newSkill = {
                slug: s.slug,
                title: s.title || s.slug,
                icon: s.icon || '⚡',
                category: getSkillCategory(s),
                scope: s.scope || 'user',
                description: s.description || '',
                capabilities: s.capabilities || [
                  `Специализированная логика скилла ${s.slug}.`,
                  `Соблюдение архитектурных инвариантов проекта.`,
                  `Обязательная проверка живым запуском.`
                ],
                why: s.why || `Выбирается для надежного решения задачи ${s.slug}.`,
                triggers: s.triggers || [s.slug],
                bans: s.bans || []
              };
              applyRussianLocalization(newSkill);
              skillsCatalogState.skills.push(newSkill);
            }
          }
          if (skillsCatalogState.isOpen) {
            updateCatalogListAndDetail();
          }
        }
      })
      .catch(() => {});

    // Load recent combos
    try {
      const rec = JSON.parse(localStorage.getItem('vtm_recent_skill_combos') || '[]');
      if (Array.isArray(rec)) skillsCatalogState.recentCombos = rec.slice(0, 3);
    } catch(_) {}

    // Load presets
    try {
      const sp = JSON.parse(localStorage.getItem('vtm_saved_skill_presets') || '[]');
      if (Array.isArray(sp)) skillsCatalogState.savedPresets = sp;
    } catch(_) {}

    fetch('/api/skills/presets')
      .then(r => r.json())
      .then(d => {
        if (d && d.ok && Array.isArray(d.presets)) {
          // Merge presets
          const map = new Map();
          skillsCatalogState.savedPresets.forEach(p => map.set(p.id || p.name, p));
          d.presets.forEach(p => map.set(p.id || p.name, p));
          skillsCatalogState.savedPresets = Array.from(map.values());
          if (skillsCatalogState.isOpen) renderTopBarPresets();
        }
      })
      .catch(() => {});
  }

  function getFilteredSkills() {
    const q = skillsCatalogState.searchQuery.trim().toLowerCase();
    const cat = skillsCatalogState.activeCategory;

    return skillsCatalogState.skills.filter(s => {
      applyRussianLocalization(s);
      // Category filter
      if (cat !== 'all') {
        const sCat = getSkillCategory(s);
        if (sCat !== cat) return false;
      }

      // Search query filter
      if (q) {
        const inSlug = s.slug.toLowerCase().includes(q);
        const inTitle = (s.title || '').toLowerCase().includes(q);
        const inDesc = (s.description || '').toLowerCase().includes(q);
        const inTriggers = (s.triggers || []).some(t => t.toLowerCase().includes(q));
        return inSlug || inTitle || inDesc || inTriggers;
      }
      return true;
    });
  }

  function renderTopBarPresets() {
    const recContainer = document.getElementById('vtm-recent-combos-container');
    const presContainer = document.getElementById('vtm-saved-presets-container');

    if (recContainer) {
      if (skillsCatalogState.recentCombos.length === 0) {
        recContainer.innerHTML = '<span style="color:#94a3b8;font-style:italic;">нет истории</span>';
      } else {
        recContainer.innerHTML = skillsCatalogState.recentCombos.map(c => `
          <div class="vtm-cat-chip" data-recent-combo="${c.skills.join(',')}" title="Выбрать набор: ${c.skills.join(', ')}">
            <span>🕒</span>
            <span>${escapeHtml(c.label || c.skills.join(' + '))}</span>
          </div>
        `).join('');

        recContainer.querySelectorAll('[data-recent-combo]').forEach(el => {
          el.onclick = () => {
            const slugs = el.getAttribute('data-recent-combo').split(',').filter(Boolean);
            skillsCatalogState.selectedSlugs = new Set(slugs);
            if (slugs[0]) skillsCatalogState.inspectedSlug = slugs[0];
            updateCatalogListAndDetail();
          };
        });
      }
    }

    if (presContainer) {
      if (skillsCatalogState.savedPresets.length === 0) {
        presContainer.innerHTML = '';
      } else {
        presContainer.innerHTML = skillsCatalogState.savedPresets.map(p => `
          <div class="vtm-cat-chip" data-preset-id="${escapeHtml(p.id)}" title="Выбрать пресет: ${escapeHtml(p.name)}">
            <span>⭐</span>
            <span>${escapeHtml(p.name)} (${p.skills.length})</span>
            <span class="vtm-cat-chip-delete" title="Удалить пресет" data-delete-preset="${escapeHtml(p.id)}">&times;</span>
          </div>
        `).join('');

        presContainer.querySelectorAll('[data-preset-id]').forEach(el => {
          el.onclick = (e) => {
            if (e.target.closest('[data-delete-preset]')) return;
            const pId = el.getAttribute('data-preset-id');
            const p = skillsCatalogState.savedPresets.find(x => x.id === pId);
            if (p && Array.isArray(p.skills)) {
              skillsCatalogState.selectedSlugs = new Set(p.skills);
              if (p.skills[0]) skillsCatalogState.inspectedSlug = p.skills[0];
              updateCatalogListAndDetail();
            }
          };
        });

        presContainer.querySelectorAll('[data-delete-preset]').forEach(el => {
          el.onclick = (e) => {
            e.stopPropagation();
            const pId = el.getAttribute('data-delete-preset');
            skillsCatalogState.savedPresets = skillsCatalogState.savedPresets.filter(x => x.id !== pId);
            try { localStorage.setItem('vtm_saved_skill_presets', JSON.stringify(skillsCatalogState.savedPresets)); } catch(_) {}
            fetch('/api/skills/presets', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'delete', id: pId })
            }).catch(() => {});
            renderTopBarPresets();
          };
        });
      }
    }
  }

  function updateCatalogListAndDetail() {
    const listPane = document.getElementById('vtm-cat-list-pane');
    const detailPane = document.getElementById('vtm-cat-detail-pane');
    const summaryEl = document.getElementById('vtm-cat-summary');
    const applyCountEl = document.getElementById('vtm-cat-apply-count');
    const applyBtn = document.getElementById('vtm-cat-apply-btn');

    if (!listPane || !detailPane) return;

    const filtered = getFilteredSkills();

    // Check if inspected slug still exists in filtered list, else pick first
    if (!filtered.some(s => s.slug === skillsCatalogState.inspectedSlug)) {
      if (filtered.length > 0) {
        skillsCatalogState.inspectedSlug = filtered[0].slug;
      }
    }

    // Render left list
    if (filtered.length === 0) {
      listPane.innerHTML = `
        <div style="text-align: center; padding: 40px 20px; color: #71717a;">
          <div style="font-size: 24px; margin-bottom: 8px;">🔍</div>
          <div style="font-size: 13px; font-weight: 600; color: #0f172a;">Скиллы не найдены</div>
          <div style="font-size: 11px; margin-top: 4px; color: #64748b;">Попробуйте изменить запрос или переключить категорию</div>
        </div>
      `;
    } else {
      listPane.innerHTML = filtered.map(s => {
        applyRussianLocalization(s);
        const isChecked = skillsCatalogState.selectedSlugs.has(s.slug);
        const isInspected = s.slug === skillsCatalogState.inspectedSlug;
        return `
          <div class="vtm-cat-card ${isChecked ? 'checked' : ''} ${isInspected ? 'inspected' : ''}" data-skill-slug="${s.slug}">
            <input type="checkbox" class="vtm-cat-checkbox" ${isChecked ? 'checked' : ''} data-check-slug="${s.slug}" />
            <div class="vtm-cat-card-info">
              <div class="vtm-cat-card-top">
                <div class="vtm-cat-card-title">
                  <span>${s.icon || '⚡'}</span>
                  <span>${escapeHtml(s.title || s.slug)}</span>
                </div>
                <span class="vtm-cat-card-slug">/${s.slug}</span>
              </div>
              <div class="vtm-cat-card-desc">${escapeHtml(s.description || '')}</div>
            </div>
          </div>
        `;
      }).join('');

      // Bind card click & checkbox
      listPane.querySelectorAll('.vtm-cat-card').forEach(card => {
        const slug = card.getAttribute('data-skill-slug');
        card.onmouseenter = () => {
          if (skillsCatalogState.inspectedSlug !== slug) {
            skillsCatalogState.inspectedSlug = slug;
            renderDetailPane();
            listPane.querySelectorAll('.vtm-cat-card').forEach(c => {
              c.classList.toggle('inspected', c.getAttribute('data-skill-slug') === slug);
            });
          }
        };

        card.onclick = (e) => {
          if (e.target.tagName.toLowerCase() === 'input') return; // handled by checkbox onchange
          const chk = card.querySelector('.vtm-cat-checkbox');
          if (chk) {
            chk.checked = !chk.checked;
            toggleSkillSelection(slug, chk.checked);
          }
        };

        const chk = card.querySelector('.vtm-cat-checkbox');
        if (chk) {
          chk.onchange = (e) => {
            e.stopPropagation();
            toggleSkillSelection(slug, chk.checked);
          };
        }
      });
    }

    renderDetailPane();

    // Update footer summary
    const count = skillsCatalogState.selectedSlugs.size;
    if (applyCountEl) applyCountEl.textContent = count;
    if (applyBtn) applyBtn.disabled = count === 0;

    if (summaryEl) {
      if (count === 0) {
        summaryEl.innerHTML = '<span style="color:#71717a;">Скиллы не выбраны. Отметьте чекбоксами один или несколько навыков.</span>';
      } else {
        const chips = Array.from(skillsCatalogState.selectedSlugs).map(s => `
          <span style="font-family:monospace;font-size:11px;background:#f1f5f9;border:1px solid #cbd5e1;padding:1px 6px;border-radius:4px;color:#0f172a;font-weight:600;">/${s}</span>
        `).join(' ');
        summaryEl.innerHTML = `<span>Выбрано <strong>${count}</strong>:</span> ${chips}`;
      }
    }
  }

  function toggleSkillSelection(slug, isChecked) {
    if (isChecked) {
      skillsCatalogState.selectedSlugs.add(slug);
    } else {
      skillsCatalogState.selectedSlugs.delete(slug);
    }
    updateCatalogListAndDetail();
  }

  function renderDetailPane() {
    const detailPane = document.getElementById('vtm-cat-detail-pane');
    if (!detailPane) return;

    let skill = skillsCatalogState.skills.find(s => s.slug === skillsCatalogState.inspectedSlug);
    if (!skill) {
      detailPane.innerHTML = '<div style="padding:40px;text-align:center;color:#94a3b8;font-size:12px;">Выберите скилл слева для просмотра деталей</div>';
      return;
    }

    applyRussianLocalization(skill);

    const caps = (skill.capabilities && skill.capabilities.length > 0)
      ? skill.capabilities
      : [
          `Глубокая экспертиза и специфика скилла ${skill.slug}.`,
          `Соблюдение архитектурных инвариантов системы.`,
          `Обязательное живое подтверждение работоспособности.`
        ];

    const triggers = (skill.triggers && skill.triggers.length > 0) ? skill.triggers : [skill.slug];
    const bans = (skill.bans && skill.bans.length > 0) ? skill.bans : [];

    detailPane.innerHTML = `
      <!-- Header -->
      <div style="display:flex;align-items:flex-start;gap:12px;padding-bottom:14px;border-bottom:1px solid #e2e8f0;">
        <div style="font-size:32px;line-height:1;background:#f8fafc;border:1px solid #e2e8f0;padding:8px 10px;border-radius:10px;">${skill.icon || '⚡'}</div>
        <div style="flex:1;min-width:0;">
          <div style="font-size:16px;font-weight:700;color:#0f172a;letter-spacing:-0.01em;">${escapeHtml(skill.title || skill.slug)}</div>
          <div style="display:flex;align-items:center;gap:6px;margin-top:6px;flex-wrap:wrap;">
            <span style="font-family:monospace;font-size:11px;color:#475569;background:#f1f5f9;border:1px solid #e2e8f0;padding:2px 7px;border-radius:4px;font-weight:500;">/${skill.slug}</span>
            <span style="font-size:10px;color:#64748b;background:#f8fafc;border:1px solid #e2e8f0;padding:2px 7px;border-radius:4px;font-weight:500;">${escapeHtml(getCategoryLabel(getSkillCategory(skill)))}</span>
            ${skill.scope ? `<span style="font-size:10px;color:#0284c7;background:#e0f2fe;border:1px solid #bae6fd;padding:2px 7px;border-radius:4px;font-weight:600;">${skill.scope.toUpperCase()}</span>` : ''}
          </div>
        </div>
      </div>

      <!-- Full Description (NO TRUNCATION) -->
      <div>
        <div class="vtm-cat-section-title">📋 Полное описание (Без сокращений)</div>
        <div class="vtm-cat-full-desc">${escapeHtml(skill.description || 'Описание отсутствует.')}</div>
      </div>

      <!-- Capabilities & Tools -->
      <div>
        <div class="vtm-cat-section-title">⚡ Возможности и инструменты</div>
        <ul class="vtm-cat-cap-list">
          ${caps.map(c => `<li>${escapeHtml(c)}</li>`).join('')}
        </ul>
      </div>

      <!-- AI Advisor Principle & Triggers -->
      <div>
        <div class="vtm-cat-section-title">🎯 Принцип выбора AI Advisor</div>
        <div style="font-size:11px;line-height:1.55;color:#1e293b;background:#f8fafc;border:1px solid #e2e8f0;padding:10px 12px;border-radius:8px;margin-bottom:10px;">
          ${escapeHtml(skill.why || 'Специализированный навык ядра для надежного решения задачи.')}
        </div>

        <div style="font-size:10px;color:#64748b;margin-bottom:5px;font-weight:600;">Ключевые слова-триггеры онтологии:</div>
        <div class="vtm-cat-tag-wrap">
          ${triggers.map(t => `<span class="vtm-cat-tag">${escapeHtml(t)}</span>`).join('')}
        </div>

        ${bans.length > 0 ? `
          <div style="font-size:10px;color:#dc2626;margin-top:10px;margin-bottom:5px;font-weight:600;">Ограничения (Не загружать когда):</div>
          <div class="vtm-cat-tag-wrap">
            ${bans.map(b => `<span class="vtm-cat-tag" style="border-color:#fecaca;background:#fef2f2;color:#b91c1c;">${escapeHtml(b)}</span>`).join('')}
          </div>
        ` : ''}
      </div>
    `;
  }

  function openSkillsCatalogModal() {
    suppressNativeSlashPopup();
    ensureTwentySkillsCatalogStyles();

    let overlay = document.getElementById('vtm-skills-catalog-overlay');
    if (overlay) overlay.remove();

    if (skillsCatalogState.skills.length === 0) {
      initSkillsCatalogList();
    }

    overlay = document.createElement('div');
    overlay.id = 'vtm-skills-catalog-overlay';

    overlay.innerHTML = `
      <div id="vtm-skills-catalog-dialog">
        <!-- Top Header -->
        <div class="vtm-cat-header">
          <div class="vtm-cat-header-title">
            <span>📚</span>
            <span>Каталог навыков и агентов (Twenty CRM)</span>
            <span class="vtm-cat-header-meta">Всего: ${skillsCatalogState.skills.length} • Multi-Select</span>
          </div>
          <button id="vtm-cat-close-btn" class="vtm-cat-close-btn" title="Закрыть (Esc)">&times;</button>
        </div>

        <!-- Top Bar: History & Presets -->
        <div class="vtm-cat-topbar">
          <div class="vtm-cat-topbar-section">
            <span class="vtm-cat-topbar-label">История:</span>
            <div id="vtm-recent-combos-container" class="vtm-cat-topbar-section"></div>
          </div>
          <div class="vtm-cat-topbar-section">
            <div id="vtm-saved-presets-container" class="vtm-cat-topbar-section"></div>
            <button id="vtm-cat-save-preset-btn" type="button" class="vtm-cat-chip" style="color:#b45309;border-color:#fde68a;background:#fffbeb;">
              <span>⭐</span>
              <span>Сохранить набор</span>
            </button>
          </div>
        </div>

        <!-- Controls: Tabs & Search -->
        <div class="vtm-cat-controls">
          <div class="vtm-cat-tabs" id="vtm-cat-tabs-row">
            ${['all', 'code', 'design', 'research', 'audit', 'deploy', 'memory'].map(tab => {
              const label = getCategoryLabel(tab);
              return `
                <button type="button" class="vtm-cat-tab ${tab === skillsCatalogState.activeCategory ? 'active' : ''}" data-cat-tab="${tab}">
                  <span>${label}</span>
                </button>
              `;
            }).join('')}
          </div>

          <div class="vtm-cat-search-wrap">
            <div style="position:relative;display:flex;align-items:center;">
              <span style="position:absolute;left:8px;font-size:11px;color:#94a3b8;pointer-events:none;">🔍</span>
              <input type="text" id="vtm-cat-search-input" class="vtm-cat-search-input" placeholder="Поиск скилла..." value="${escapeHtml(skillsCatalogState.searchQuery)}" />
            </div>
            <button type="button" id="vtm-cat-btn-select-all" class="vtm-cat-cancel-btn" style="padding:3px 8px;font-size:10px;">Все</button>
            <button type="button" id="vtm-cat-btn-clear" class="vtm-cat-cancel-btn" style="padding:3px 8px;font-size:10px;">Сброс</button>
          </div>
        </div>

        <!-- Body: Split list & detail -->
        <div class="vtm-cat-body">
          <div id="vtm-cat-list-pane" class="vtm-cat-list-pane"></div>
          <div id="vtm-cat-detail-pane" class="vtm-cat-detail-pane"></div>
        </div>

        <!-- Footer -->
        <div class="vtm-cat-footer">
          <div id="vtm-cat-summary" class="vtm-cat-footer-summary"></div>
          <div style="display:flex;align-items:center;gap:8px;">
            <button type="button" id="vtm-cat-btn-cancel" class="vtm-cat-cancel-btn">Отмена</button>
            <button type="button" id="vtm-cat-apply-btn" class="vtm-cat-apply-btn">
              <span>Применить</span>
              <span id="vtm-cat-apply-count" style="background:rgba(255,255,255,0.25);color:#ffffff;padding:1px 6px;border-radius:10px;font-size:10px;margin-left:4px;">0</span>
            </button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);
    skillsCatalogState.isOpen = true;

    // Bind Close
    const closeBtn = overlay.querySelector('#vtm-cat-close-btn');
    const cancelBtn = overlay.querySelector('#vtm-cat-btn-cancel');
    const closeModal = () => {
      skillsCatalogState.isOpen = false;
      overlay.remove();
      const ta = getComposerTextarea();
      if (ta) ta.focus();
    };

    if (closeBtn) closeBtn.onclick = closeModal;
    if (cancelBtn) cancelBtn.onclick = closeModal;
    overlay.onclick = (e) => {
      if (e.target === overlay) closeModal();
    };

    // Tabs Click
    overlay.querySelectorAll('[data-cat-tab]').forEach(tabBtn => {
      tabBtn.onclick = () => {
        const cat = tabBtn.getAttribute('data-cat-tab');
        skillsCatalogState.activeCategory = cat;
        overlay.querySelectorAll('[data-cat-tab]').forEach(b => {
          b.classList.toggle('active', b.getAttribute('data-cat-tab') === cat);
        });
        updateCatalogListAndDetail();
      };
    });

    // Search Input
    const searchInput = overlay.querySelector('#vtm-cat-search-input');
    if (searchInput) {
      searchInput.oninput = () => {
        skillsCatalogState.searchQuery = searchInput.value;
        updateCatalogListAndDetail();
      };
    }

    // Select All / Clear
    const selectAllBtn = overlay.querySelector('#vtm-cat-btn-select-all');
    if (selectAllBtn) {
      selectAllBtn.onclick = () => {
        const filtered = getFilteredSkills();
        filtered.forEach(s => skillsCatalogState.selectedSlugs.add(s.slug));
        updateCatalogListAndDetail();
      };
    }

    const clearBtn = overlay.querySelector('#vtm-cat-btn-clear');
    if (clearBtn) {
      clearBtn.onclick = () => {
        skillsCatalogState.selectedSlugs.clear();
        updateCatalogListAndDetail();
      };
    }

    // Save Preset Button
    const savePresetBtn = overlay.querySelector('#vtm-cat-save-preset-btn');
    if (savePresetBtn) {
      savePresetBtn.onclick = () => {
        if (skillsCatalogState.selectedSlugs.size === 0) {
          alert('Сначала выберите хотя бы один скилл для сохранения в набор.');
          return;
        }
        const name = prompt('Введите название набора (например, "Бэкенд + Проверка"):', '');
        if (!name || !name.trim()) return;

        const preset = {
          id: 'preset_' + Date.now(),
          name: name.trim(),
          skills: Array.from(skillsCatalogState.selectedSlugs)
        };

        skillsCatalogState.savedPresets = skillsCatalogState.savedPresets.filter(p => p.name !== preset.name);
        skillsCatalogState.savedPresets.unshift(preset);
        try { localStorage.setItem('vtm_saved_skill_presets', JSON.stringify(skillsCatalogState.savedPresets)); } catch(_) {}

        fetch('/api/skills/presets', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'save', preset })
        }).catch(() => {});

        renderTopBarPresets();
      };
    }

    // Apply Button
    const applyBtn = overlay.querySelector('#vtm-cat-apply-btn');
    if (applyBtn) {
      applyBtn.onclick = () => {
        applySelectedSkillsAndClose();
      };
    }

    // Keyboard Navigation
    const keyHandler = (e) => {
      if (!skillsCatalogState.isOpen) {
        window.removeEventListener('keydown', keyHandler);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeModal();
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || document.activeElement !== searchInput)) {
        e.preventDefault();
        applySelectedSkillsAndClose();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const filtered = getFilteredSkills();
        if (filtered.length === 0) return;
        const curIdx = filtered.findIndex(s => s.slug === skillsCatalogState.inspectedSlug);
        let nextIdx = 0;
        if (e.key === 'ArrowDown') {
          nextIdx = (curIdx + 1) % filtered.length;
        } else {
          nextIdx = (curIdx - 1 + filtered.length) % filtered.length;
        }
        skillsCatalogState.inspectedSlug = filtered[nextIdx].slug;
        renderDetailPane();
        const listPane = document.getElementById('vtm-cat-list-pane');
        if (listPane) {
          listPane.querySelectorAll('.vtm-cat-card').forEach(c => {
            const isMatch = c.getAttribute('data-skill-slug') === skillsCatalogState.inspectedSlug;
            c.classList.toggle('inspected', isMatch);
            if (isMatch) c.scrollIntoView({ block: 'nearest' });
          });
        }
      } else if (e.key === ' ' && document.activeElement !== searchInput) {
        e.preventDefault();
        const slug = skillsCatalogState.inspectedSlug;
        if (slug) {
          const isChecked = skillsCatalogState.selectedSlugs.has(slug);
          toggleSkillSelection(slug, !isChecked);
        }
      }
    };
    window.addEventListener('keydown', keyHandler);

    renderTopBarPresets();
    updateCatalogListAndDetail();

    if (searchInput) {
      setTimeout(() => searchInput.focus(), 50);
    }
  }

  function applySelectedSkillsAndClose() {
    const selected = Array.from(skillsCatalogState.selectedSlugs);
    if (selected.length === 0) {
      alert('Выберите хотя бы один навык.');
      return;
    }

    const ta = getComposerTextarea();
    if (ta) {
      let cur = ta.value || '';
      // If trailing slash, remove it
      if (cur.endsWith('/')) {
        cur = cur.slice(0, -1);
      }
      const slashTokens = selected.map(s => '/' + s).join(' ');
      const newText = (cur ? cur.trim() + ' ' : '') + slashTokens + ' ';
      setComposerText(newText);
    }

    // Update Pills Row
    const chosenObjects = selected.map(slug => {
      const s = skillsCatalogState.skills.find(x => x.slug === slug) || {};
      return {
        slug,
        title: s.title || slug,
        icon: s.icon || '⚡',
        why: s.why || 'Выбран вручную из каталога Twenty CRM',
        relevance: 100
      };
    });
    renderPills(chosenObjects);

    // Save to Recent Combos (History of 3)
    const comboLabel = selected.slice(0, 3).join(' + ') + (selected.length > 3 ? ` +${selected.length - 3}` : '');
    const newRecent = [
      { label: comboLabel, skills: selected, timestamp: Date.now() },
      ...skillsCatalogState.recentCombos.filter(c => c.skills.join(',') !== selected.join(','))
    ].slice(0, 3);
    skillsCatalogState.recentCombos = newRecent;
    try { localStorage.setItem('vtm_recent_skill_combos', JSON.stringify(newRecent)); } catch(_) {}

    // Learning Loop: send feedback record
    fetch('/api/skills/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        task: 'manual_catalog_selection',
        prompt: ta ? ta.value : '',
        skills: selected,
        skill: selected.join('+'),
        choice: 'manual_catalog',
        tier: 'combo',
        timestamp: Date.now()
      })
    }).catch(() => {});

    // Close modal
    skillsCatalogState.isOpen = false;
    const overlay = document.getElementById('vtm-skills-catalog-overlay');
    if (overlay) overlay.remove();
    if (ta) ta.focus();
  }

  window.openSkillsCatalogModal = openSkillsCatalogModal;


  /* ==========================================================================
     CLAUDE CODE CC-SWITCH UI (Settings Card & Quick Modal)
     ========================================================================== */

  let ccCachedConfig = null;
  function fetchCcSwitchStartup() {
    fetch('/api/config/cc-switch')
      .then(r => r.json())
      .then(d => {
        if (d && d.ok && d.config) {
          ccCachedConfig = d.config;
          window.__vf_ccSwitchConfig = d.config;
          if (window.__vf_syncCcSwitch) {
            window.__vf_syncCcSwitch(d.config);
          }
        }
      })
      .catch(() => {});
  }
  fetchCcSwitchStartup();
  let ccCachedModels = [];
  let isFetchingCcModels = false;

  function ensureCcStyles() {
    if (document.getElementById('vtm-cc-switch-styles')) return;
    const style = document.createElement('style');
    style.id = 'vtm-cc-switch-styles';
    style.textContent = `
      .vtm-cc-card {
        background: #18181b;
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 12px;
        padding: 20px;
        margin-bottom: 24px;
        font-family: inherit;
        color: #f4f4f5;
        box-shadow: 0 4px 20px rgba(0,0,0,0.25);
      }
      :root:not(.dark) .vtm-cc-card, html:not(.dark) .vtm-cc-card {
        background: #ffffff;
        border-color: #e4e4e7;
        color: #18181b;
        box-shadow: 0 4px 16px rgba(0,0,0,0.06);
      }
      .vtm-cc-header {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        margin-bottom: 18px;
        flex-wrap: wrap;
        gap: 12px;
      }
      .vtm-cc-title {
        font-size: 15px;
        font-weight: 700;
        display: flex;
        align-items: center;
        gap: 8px;
        color: #f4f4f5;
      }
      :root:not(.dark) .vtm-cc-title, html:not(.dark) .vtm-cc-title {
        color: #09090b;
      }
      .vtm-cc-subtitle {
        font-size: 12px;
        color: #a1a1aa;
        margin-top: 4px;
        line-height: 1.4;
      }
      :root:not(.dark) .vtm-cc-subtitle, html:not(.dark) .vtm-cc-subtitle {
        color: #71717a;
      }
      .vtm-cc-badge-active {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        background: rgba(16, 185, 129, 0.12);
        color: #10b981;
        border: 1px solid rgba(16, 185, 129, 0.3);
        padding: 3px 9px;
        border-radius: 9999px;
        font-size: 11px;
        font-weight: 600;
      }
      .vtm-cc-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #10b981;
        box-shadow: 0 0 6px #10b981;
      }
      .vtm-cc-grid-fields {
        display: grid;
        grid-template-columns: 1fr;
        gap: 16px;
        margin-bottom: 20px;
      }
      @media (min-width: 640px) {
        .vtm-cc-grid-fields {
          grid-template-columns: 1fr;
        }
      }
      .vtm-cc-field {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .vtm-cc-label {
        font-size: 12px;
        font-weight: 600;
        color: #e4e4e7;
      }
      :root:not(.dark) .vtm-cc-label, html:not(.dark) .vtm-cc-label {
        color: #27272a;
      }
      .vtm-cc-input-wrap {
        position: relative;
        display: flex;
        align-items: center;
      }
      .vtm-cc-input {
        width: 100%;
        background: #09090b;
        border: 1px solid #27272a;
        color: #f4f4f5;
        border-radius: 8px;
        padding: 8px 12px;
        font-size: 13px;
        font-family: inherit;
        outline: none;
        transition: border-color 0.15s ease, box-shadow 0.15s ease;
      }
      :root:not(.dark) .vtm-cc-input, html:not(.dark) .vtm-cc-input {
        background: #f4f4f5;
        border-color: #d4d4d8;
        color: #09090b;
      }
      .vtm-cc-input:focus {
        border-color: #10b981;
        box-shadow: 0 0 0 1px #10b981;
      }
      .vtm-cc-btn-toggle-eye {
        position: absolute;
        right: 8px;
        background: transparent;
        border: none;
        color: #a1a1aa;
        cursor: pointer;
        padding: 4px;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 14px;
        border-radius: 4px;
      }
      .vtm-cc-btn-toggle-eye:hover {
        color: #f4f4f5;
      }
      .vtm-cc-hint-box {
        background: rgba(245, 158, 11, 0.08);
        border: 1px solid rgba(245, 158, 11, 0.25);
        color: #fbbf24;
        border-radius: 6px;
        padding: 6px 10px;
        font-size: 11.5px;
        display: flex;
        align-items: center;
        gap: 6px;
      }
      :root:not(.dark) .vtm-cc-hint-box, html:not(.dark) .vtm-cc-hint-box {
        background: #fef3c7;
        border-color: #fcd34d;
        color: #92400e;
      }
      .vtm-cc-mapping-header {
        display: flex;
        justify-content: space-between;
        align-items: flex-end;
        margin-top: 10px;
        margin-bottom: 12px;
        flex-wrap: wrap;
        gap: 10px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
        padding-top: 16px;
      }
      :root:not(.dark) .vtm-cc-mapping-header, html:not(.dark) .vtm-cc-mapping-header {
        border-top-color: #e4e4e7;
      }
      .vtm-cc-mapping-title {
        font-size: 13.5px;
        font-weight: 700;
        color: #f4f4f5;
      }
      :root:not(.dark) .vtm-cc-mapping-title, html:not(.dark) .vtm-cc-mapping-title {
        color: #09090b;
      }
      .vtm-cc-mapping-desc {
        font-size: 11.5px;
        color: #a1a1aa;
        margin-top: 2px;
        max-width: 600px;
        line-height: 1.4;
      }
      :root:not(.dark) .vtm-cc-mapping-desc, html:not(.dark) .vtm-cc-mapping-desc {
        color: #71717a;
      }
      .vtm-cc-btn-fetch {
        background: #27272a;
        color: #f4f4f5;
        border: 1px solid #3f3f46;
        border-radius: 7px;
        padding: 6px 12px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        transition: all 0.15s ease;
      }
      :root:not(.dark) .vtm-cc-btn-fetch, html:not(.dark) .vtm-cc-btn-fetch {
        background: #f4f4f5;
        border-color: #d4d4d8;
        color: #18181b;
      }
      .vtm-cc-btn-fetch:hover {
        background: #3f3f46;
        border-color: #52525b;
      }
      :root:not(.dark) .vtm-cc-btn-fetch:hover, html:not(.dark) .vtm-cc-btn-fetch:hover {
        background: #e4e4e7;
      }
      .vtm-cc-table {
        width: 100%;
        border-collapse: separate;
        border-spacing: 0 6px;
        font-size: 12px;
      }
      .vtm-cc-table th {
        text-align: left;
        padding: 4px 8px;
        font-size: 11px;
        font-weight: 600;
        color: #a1a1aa;
        text-transform: uppercase;
        letter-spacing: 0.04em;
      }
      :root:not(.dark) .vtm-cc-table th, html:not(.dark) .vtm-cc-table th {
        color: #71717a;
      }
      .vtm-cc-table td {
        padding: 4px 6px;
        vertical-align: middle;
      }
      .vtm-cc-role-badge {
        display: inline-block;
        background: rgba(255, 255, 255, 0.05);
        border: 1px solid rgba(255, 255, 255, 0.1);
        padding: 6px 12px;
        border-radius: 6px;
        font-weight: 600;
        color: #f4f4f5;
        font-size: 12px;
        min-width: 60px;
        text-align: center;
      }
      :root:not(.dark) .vtm-cc-role-badge, html:not(.dark) .vtm-cc-role-badge {
        background: #f4f4f5;
        border-color: #d4d4d8;
        color: #18181b;
      }
      .vtm-cc-role-opus {
        border-color: rgba(16, 185, 129, 0.3);
        color: #10b981;
        background: rgba(16, 185, 129, 0.1);
      }
      .vtm-cc-select-wrap {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .vtm-cc-dropdown {
        background: #09090b;
        border: 1px solid #27272a;
        color: #f4f4f5;
        border-radius: 6px;
        padding: 7px 10px;
        font-size: 12px;
        outline: none;
        cursor: pointer;
        max-width: 180px;
      }
      :root:not(.dark) .vtm-cc-dropdown, html:not(.dark) .vtm-cc-dropdown {
        background: #f4f4f5;
        border-color: #d4d4d8;
        color: #18181b;
      }
      .vtm-cc-1m-label {
        display: flex;
        align-items: center;
        gap: 5px;
        cursor: pointer;
        user-select: none;
        font-weight: 500;
        color: #d4d4d8;
      }
      :root:not(.dark) .vtm-cc-1m-label, html:not(.dark) .vtm-cc-1m-label {
        color: #27272a;
      }
      .vtm-cc-footer {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-top: 18px;
        padding-top: 16px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
        flex-wrap: wrap;
        gap: 12px;
      }
      :root:not(.dark) .vtm-cc-footer, html:not(.dark) .vtm-cc-footer {
        border-top-color: #e4e4e7;
      }
      .vtm-cc-btn-save {
        background: #10b981;
        color: #000000;
        border: none;
        border-radius: 8px;
        padding: 9px 20px;
        font-size: 13px;
        font-weight: 700;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        transition: transform 0.1s ease, filter 0.15s ease;
      }
      .vtm-cc-btn-save:hover {
        filter: brightness(1.08);
      }
      .vtm-cc-btn-save:active {
        transform: scale(0.98);
      }
      .vtm-cc-status {
        font-size: 12px;
        font-weight: 500;
        color: #a1a1aa;
      }
    `;
    document.head.appendChild(style);
  }

  function renderCcSwitchCardHtml(cfg, models) {
    const endpoint = (cfg && cfg.endpoint) || 'https://api.xpiki.com';
    const apiKey = (cfg && cfg.apiKey) || '';
    const modelsMap = (cfg && cfg.models) || {
      opus: 'claude-opus-5-5',
      sonnet: 'claude-sonnet-5-5',
      haiku: 'claude-haiku-5-5',
      fable: 'claude-fable-5-1'
    };
    const displayNames = (cfg && cfg.displayNames) || {
      sonnet: 'gpt-5.6-terra/Sonnet',
      opus: 'gpt-5.6-sol/Opus',
      fable: 'gpt-6-astra/Fable',
      haiku: 'gpt-5.6-luna/Haiku'
    };
    const declare1M = (cfg && cfg.declare1M) || {
      sonnet: true,
      opus: true,
      fable: true,
      haiku: true
    };

    let datalistOptions = '';
    let selectOptions = '<option value="">-- Выбрать модель из API --</option>';
    if (models && models.length > 0) {
      models.forEach(m => {
        const id = m.id || m;
        const name = m.name || id;
        datalistOptions += `<option value="${id}">${name}</option>`;
        selectOptions += `<option value="${id}">${name} (${id})</option>`;
      });
    }

    const roles = [
      { key: 'sonnet', label: 'Sonnet', isOpus: false },
      { key: 'opus', label: 'Opus', isOpus: true },
      { key: 'fable', label: 'Fable', isOpus: false },
      { key: 'haiku', label: 'Haiku', isOpus: false }
    ];

    let rowsHtml = '';
    roles.forEach(r => {
      const curReq = modelsMap[r.key] || '';
      const curDisp = displayNames[r.key] || '';
      const is1M = declare1M[r.key] !== false;

      rowsHtml += `
        <tr>
          <td style="width: 80px;">
            <span class="vtm-cc-role-badge ${r.isOpus ? 'vtm-cc-role-opus' : ''}">${r.label}</span>
          </td>
          <td style="width: 32%;">
            <input type="text" class="vtm-cc-input" id="vtm-cc-disp-${r.key}" value="${curDisp}" placeholder="e.g. gpt-5.6-terra/Sonnet" />
          </td>
          <td>
            <div class="vtm-cc-select-wrap">
              <input type="text" list="vtm-cc-models-list" class="vtm-cc-input" id="vtm-cc-req-${r.key}" value="${curReq}" placeholder="e.g. claude-opus-5-5" style="flex: 1;" />
              <select class="vtm-cc-dropdown" id="vtm-cc-sel-${r.key}" title="Быстрый выбор из списка">${selectOptions}</select>
            </div>
          </td>
          <td style="width: 70px; text-align: center;">
            <label class="vtm-cc-1m-label">
              <input type="checkbox" id="vtm-cc-1m-${r.key}" ${is1M ? 'checked' : ''} style="cursor: pointer;" />
              1M
            </label>
          </td>
        </tr>
      `;
    });

    return `
      <div id="vtm-cc-switch-card" class="vtm-cc-card">
        <datalist id="vtm-cc-models-list">${datalistOptions}</datalist>

        <div class="vtm-cc-header">
          <div>
            <div class="vtm-cc-title">
              <span>⚡ Claude Code & CC-Switch Provider</span>
              <span class="vtm-cc-badge-active"><span class="vtm-cc-dot"></span> CLI Engine v2.1 (Active)</span>
            </div>
            <div class="vtm-cc-subtitle">
              Персональный API-ключ, прокси-эндпоинт и сопоставление моделей для фонового движка Claude Code CLI. Контекст сохраняется на 100% без сбросов.
            </div>
          </div>
        </div>

        <div class="vtm-cc-grid-fields">
          <div class="vtm-cc-field">
            <label class="vtm-cc-label" for="vtm-cc-api-key">API Key</label>
            <div class="vtm-cc-input-wrap">
              <input type="password" class="vtm-cc-input" id="vtm-cc-api-key" value="${apiKey}" placeholder="sk-..." autocomplete="off" style="padding-right: 36px;" />
              <button type="button" id="vtm-cc-toggle-key-eye" class="vtm-cc-btn-toggle-eye" title="Показать/скрыть ключ">👁️</button>
            </div>
            <div style="font-size: 11px; color: #a1a1aa; margin-top: 2px;">
              💡 Сохраняется локально в <code>~/.claude/cc-switch.json</code> и сразу применяется при следующем запросе.
            </div>
          </div>

          <div class="vtm-cc-field">
            <label class="vtm-cc-label" for="vtm-cc-endpoint">API Endpoint</label>
            <input type="text" class="vtm-cc-input" id="vtm-cc-endpoint" value="${endpoint}" placeholder="https://api.xpiki.com" />
            <div class="vtm-cc-hint-box">
              💡 Эндпоинт сервиса Claude / OpenAI Chat Completions (без слеша в конце). По умолчанию: <strong>https://api.xpiki.com</strong>
            </div>
          </div>
        </div>

        <div class="vtm-cc-mapping-header">
          <div>
            <div class="vtm-cc-mapping-title">Model mapping (Сопоставление моделей)</div>
            <div class="vtm-cc-mapping-desc">
              Задайте фактическую модель для каждого тира Sonnet, Opus, Fable и Haiku. Кнопка <strong>Fetch Models</strong> опрашивает API и подгружает актуальный список моделей с сервера.
            </div>
          </div>
          <button type="button" id="vtm-cc-btn-fetch-models" class="vtm-cc-btn-fetch">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
            Fetch Models
          </button>
        </div>

        <div style="overflow-x: auto;">
          <table class="vtm-cc-table">
            <thead>
              <tr>
                <th>Model role</th>
                <th>Menu display name</th>
                <th>Requested model</th>
                <th style="text-align: center;">Declare 1M</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>
        </div>

        <div class="vtm-cc-footer">
          <button type="button" id="vtm-cc-btn-save-cfg" class="vtm-cc-btn-save">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg>
            Сохранить настройки CC-Switch
          </button>
          <div id="vtm-cc-status-msg" class="vtm-cc-status"></div>
        </div>
      </div>
    `;
  }

  function bindCcSwitchEvents(container) {
    if (!container) return;

    // 1. Password eye toggle
    const eyeBtn = container.querySelector('#vtm-cc-toggle-key-eye');
    const keyInput = container.querySelector('#vtm-cc-api-key');
    if (eyeBtn && keyInput) {
      eyeBtn.onclick = () => {
        if (keyInput.type === 'password') {
          keyInput.type = 'text';
          eyeBtn.textContent = '🔒';
        } else {
          keyInput.type = 'password';
          eyeBtn.textContent = '👁️';
        }
      };
    }

    // 2. Dropdown select handlers
    ['sonnet', 'opus', 'fable', 'haiku'].forEach(role => {
      const sel = container.querySelector(`#vtm-cc-sel-${role}`);
      const reqInput = container.querySelector(`#vtm-cc-req-${role}`);
      if (sel && reqInput) {
        sel.onchange = () => {
          if (sel.value) {
            reqInput.value = sel.value;
            reqInput.dispatchEvent(new Event('input', { bubbles: true }));
          }
        };
      }
    });

    // 3. Fetch Models button
    const fetchBtn = container.querySelector('#vtm-cc-btn-fetch-models');
    const statusMsg = container.querySelector('#vtm-cc-status-msg');
    if (fetchBtn) {
      fetchBtn.onclick = () => {
        const ep = (container.querySelector('#vtm-cc-endpoint')?.value || '').trim();
        const key = (container.querySelector('#vtm-cc-api-key')?.value || '').trim();

        fetchBtn.disabled = true;
        fetchBtn.innerHTML = `⏳ Опрос API...`;
        if (statusMsg) statusMsg.innerHTML = `<span style="color: #38bdf8;">Запрос списка моделей с ${ep || 'api.xpiki.com'}...</span>`;

        fetch('/api/config/cc-switch/fetch-models', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: ep, apiKey: key })
        })
          .then(r => r.json())
          .then(data => {
            fetchBtn.disabled = false;
            fetchBtn.innerHTML = `⤓ Fetch Models`;
            if (data.ok && data.models) {
              ccCachedModels = data.models;

              // Populate datalist
              const dl = container.querySelector('#vtm-cc-models-list');
              if (dl) {
                dl.innerHTML = data.models.map(m => `<option value="${m.id}">${m.name}</option>`).join('');
              }

              // Populate dropdowns
              ['sonnet', 'opus', 'fable', 'haiku'].forEach(role => {
                const sel = container.querySelector(`#vtm-cc-sel-${role}`);
                if (sel) {
                  const curVal = sel.value;
                  let opts = '<option value="">-- Выбрать модель --</option>';
                  data.models.forEach(m => {
                    opts += `<option value="${m.id}">${m.name} (${m.id})</option>`;
                  });
                  sel.innerHTML = opts;
                  if (curVal) sel.value = curVal;
                }
              });

              if (statusMsg) {
                statusMsg.innerHTML = `<span style="color: #4ade80;">✅ Загружено ${data.models.length} моделей! Выберите нужную в таблице.</span>`;
              }
            } else {
              if (statusMsg) {
                statusMsg.innerHTML = `<span style="color: #f87171;">❌ Ошибка: ${data.error || 'Не удалось получить модели'}</span>`;
              }
            }
          })
          .catch(err => {
            fetchBtn.disabled = false;
            fetchBtn.innerHTML = `⤓ Fetch Models`;
            if (statusMsg) statusMsg.innerHTML = `<span style="color: #f87171;">❌ Ошибка сети: ${err.message}</span>`;
          });
      };
    }

    // 4. Save button
    const saveBtn = container.querySelector('#vtm-cc-btn-save-cfg');
    if (saveBtn) {
      saveBtn.onclick = () => {
        const endpoint = (container.querySelector('#vtm-cc-endpoint')?.value || '').trim();
        const apiKey = (container.querySelector('#vtm-cc-api-key')?.value || '').trim();

        const models = {};
        const displayNames = {};
        const declare1M = {};

        ['sonnet', 'opus', 'fable', 'haiku'].forEach(role => {
          models[role] = (container.querySelector(`#vtm-cc-req-${role}`)?.value || '').trim();
          displayNames[role] = (container.querySelector(`#vtm-cc-disp-${role}`)?.value || '').trim();
          declare1M[role] = !!container.querySelector(`#vtm-cc-1m-${role}`)?.checked;
        });

        saveBtn.disabled = true;
        saveBtn.innerHTML = `⏳ Сохранение...`;
        if (statusMsg) statusMsg.innerHTML = `<span style="color: #38bdf8;">Запись конфигурации...</span>`;

        fetch('/api/config/cc-switch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint, apiKey, models, displayNames, declare1M })
        })
          .then(r => r.json())
          .then(res => {
            saveBtn.disabled = false;
            saveBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg> Сохранить настройки CC-Switch`;
            if (res.ok) {
              ccCachedConfig = { endpoint, apiKey, models, displayNames, declare1M };
              window.__vf_ccSwitchConfig = ccCachedConfig;
              if (window.__vf_syncCcSwitch) {
                window.__vf_syncCcSwitch(ccCachedConfig);
              }
              if (statusMsg) {
                statusMsg.innerHTML = `<span style="color: #4ade80; font-weight: 600;">✅ Настройки сохранены! Действуют моментально для Claude Code.</span>`;
              }
              // Toast
              showCcToast('✅ Настройки CC-Switch сохранены!');
            } else {
              if (statusMsg) statusMsg.innerHTML = `<span style="color: #f87171;">Ошибка: ${res.error || 'не удалось сохранить'}</span>`;
            }
          })
          .catch(err => {
            saveBtn.disabled = false;
            saveBtn.innerHTML = `Сохранить настройки CC-Switch`;
            if (statusMsg) statusMsg.innerHTML = `<span style="color: #f87171;">Ошибка сети: ${err.message}</span>`;
          });
      };
    }
  }

  function showCcToast(msg) {
    let toast = document.getElementById('vtm-cc-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'vtm-cc-toast';
      toast.style.cssText = 'position:fixed;bottom:24px;right:24px;background:#10b981;color:#000;padding:10px 18px;border-radius:8px;font-weight:700;font-size:13px;z-index:999999;box-shadow:0 8px 24px rgba(0,0,0,0.3);transition:opacity 0.2s ease;';
      document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.style.opacity = '1';
    setTimeout(() => {
      toast.style.opacity = '0';
    }, 3000);
  }

  window.openCcSwitchModal = function() {
    ensureCcStyles();
    const existing = document.getElementById('vtm-cc-modal-overlay');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'vtm-cc-modal-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.75);backdrop-filter:blur(4px);z-index:99999;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;';

    const modalBox = document.createElement('div');
    modalBox.style.cssText = 'width:100%;max-width:760px;max-height:90vh;overflow-y:auto;position:relative;background:#18181b;border-radius:14px;border:1px solid #27272a;box-shadow:0 20px 40px rgba(0,0,0,0.5);padding:8px;';

    const closeBtn = document.createElement('button');
    closeBtn.innerHTML = '&times;';
    closeBtn.style.cssText = 'position:absolute;top:16px;right:16px;background:transparent;border:none;color:#a1a1aa;font-size:24px;cursor:pointer;line-height:1;z-index:10;';
    closeBtn.onclick = () => overlay.remove();
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };

    modalBox.appendChild(closeBtn);
    modalBox.insertAdjacentHTML('beforeend', renderCcSwitchCardHtml(ccCachedConfig, ccCachedModels));
    overlay.appendChild(modalBox);
    document.body.appendChild(overlay);

    const card = modalBox.querySelector('#vtm-cc-switch-card');
    bindCcSwitchEvents(card);

    if (!ccCachedConfig) {
      fetch('/api/config/cc-switch')
        .then(r => r.json())
        .then(d => {
          if (d.ok && d.config) {
            ccCachedConfig = d.config;
            modalBox.innerHTML = '';
            modalBox.appendChild(closeBtn);
            modalBox.insertAdjacentHTML('beforeend', renderCcSwitchCardHtml(ccCachedConfig, ccCachedModels));
            bindCcSwitchEvents(modalBox.querySelector('#vtm-cc-switch-card'));
          }
        });
    }
  };

  function injectCcSwitchInClaudeCard() {
    ensureCcStyles();

    // 1. Purge all unwanted buttons from previous iterations
    const quickBtn = document.getElementById('vtm-btn-ccswitch-quick');
    if (quickBtn) quickBtn.remove();

    const navBtn = document.getElementById('vtm-nav-cc-switch');
    if (navBtn) navBtn.remove();

    const oldStandaloneCard = document.getElementById('vtm-cc-switch-card');
    if (oldStandaloneCard && !oldStandaloneCard.closest('#vtm-cc-modal-overlay')) {
      oldStandaloneCard.remove();
    }

    // 2. Locate the Claude card in Environment tab
    const panelSwap = document.querySelector('main .vtm-panel-swap') || document.querySelector('.vtm-panel-swap');
    if (!panelSwap) return;

    // Search for all elements inside panelSwap that contain "Claude — модели Anthropic"
    const allEls = Array.from(panelSwap.querySelectorAll('div, span, h3, h4, p'));
    const claudeEl = allEls.find(el => {
      const t = (el.textContent || '').trim();
      return t.startsWith('Claude — модели Anthropic') || (t.includes('Claude') && t.includes('модели Anthropic'));
    });

    if (!claudeEl) return;

    // Find the enclosing card container
    const card = claudeEl.closest('.rounded-lg, .rounded-xl, .border, [class*="border"], div:has(button)') || claudeEl.parentElement?.parentElement;
    if (!card) return;

    // Inside this card, find the action button group (containing 'Запомнить' or 'Отвязать')
    const buttons = Array.from(card.querySelectorAll('button'));
    const targetBtn = buttons.find(b => {
      const t = (b.textContent || '').trim();
      return t === 'Запомнить' || t === 'Отвязать' || t === 'Войти в другой';
    });

    if (!targetBtn || !targetBtn.parentNode) return;

    // Check if our button is already injected in this card
    if (card.querySelector('#vtm-btn-claude-ccswitch')) return;

    const btn = document.createElement('button');
    btn.id = 'vtm-btn-claude-ccswitch';
    btn.type = 'button';
    btn.className = targetBtn.className;
    btn.title = 'Настройки Claude Code CC-Switch (API-ключ и сопоставление моделей)';
    btn.innerHTML = '⚡ CC-Switch';
    btn.style.color = '#10b981';
    btn.style.fontWeight = '600';
    btn.style.borderColor = 'rgba(16, 185, 129, 0.45)';
    btn.style.cursor = 'pointer';

    btn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      window.openCcSwitchModal();
    };

    // Insert right before 'Запомнить'
    targetBtn.parentNode.insertBefore(btn, targetBtn);
  }

  function sanitizeNotificationBanners() {
    document.querySelectorAll('[role=status].vtm-reveal, .vtm-reveal[role=status]').forEach(banner => {
      if (banner.textContent && banner.textContent.includes('VibeCodeTM')) {
        banner.querySelectorAll('*').forEach(el => {
          if (el.children.length === 0 && el.textContent.includes('VibeCodeTM')) {
            el.textContent = el.textContent.replace(/VibeCodeTM/g, 'VibeCode Team-Big');
          }
        });
      }

      if (!banner.querySelector('.vtm-banner-dismiss-x')) {
        const xBtn = document.createElement('button');
        xBtn.className = 'vtm-banner-dismiss-x';
        xBtn.type = 'button';
        xBtn.title = 'Закрыть уведомление';
        xBtn.innerHTML = '&times;';
        xBtn.style.cssText = 'background:transparent;border:none;color:#a1a1aa;font-size:16px;cursor:pointer;padding:0 8px;margin-left:auto;line-height:1;border-radius:4px;transition:color 0.15s ease;display:inline-flex;align-items:center;justify-content:center;';
        xBtn.onmouseover = () => xBtn.style.color = '#ffffff';
        xBtn.onmouseout = () => xBtn.style.color = '#a1a1aa';
        xBtn.onclick = (e) => {
          e.stopPropagation();
          const nativeBtn = banner.querySelector('button:not(.vtm-banner-dismiss-x)');
          if (nativeBtn) nativeBtn.click();
          banner.style.display = 'none';
        };
        banner.appendChild(xBtn);
      }
    });
  }

  function initObserver() {
    setInterval(() => {
      const container = createOrGetContainer();
      if (container) {
        const textarea = getComposerTextarea();
        if (textarea) {
          bindComposerEvents(textarea);

          const currentLen = (textarea.value || '').trim().length;
          // Detect transition: textarea had text, now empty -> message was sent!
          if (lastKnownTextLength > 0 && currentLen === 0) {
            resetAllState('textarea_emptied_polling');
          }
          lastKnownTextLength = currentLen;
        }
      }
      renderAttachedImagesBadge();
      ensureSendButtonDirectHook();

      // Keep project badge strictly in sync with the active session
      try {
        const { project } = detectProjectAndSession();
        const projBadge = document.getElementById('vtm-twenty-proj-badge');
        if (projBadge) {
          if (project) {
            const expectedText = project.toUpperCase();
            if (projBadge.textContent !== expectedText) {
              projBadge.textContent = expectedText;
            }
            if (projBadge.style.display !== 'inline-block') {
              projBadge.style.display = 'inline-block';
            }
          } else {
            if (projBadge.style.display !== 'none') {
              projBadge.style.display = 'none';
            }
          }
        }
      } catch(e) {}

      // CC-Switch UI Hook: strictly inside Claude card only
      try { injectCcSwitchInClaudeCard(); } catch(e) {}
      try { sanitizeNotificationBanners(); } catch(e) {}
    }, 400);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initObserver);
  } else {
    initObserver();
  }
})();
