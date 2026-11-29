/**
 * vibecode-enhancements.js - Professional UX/UI enhancements for VibeCode Team Big
 * 
 * 1. Dual-Theme Support (Light & Dark Theme adaptive matching https://vibecode.team-big.ru/):
 *    - Pure light canvas (no hardcoded black boxes in light mode).
 *    - Adaptive modals, sticky pinned sections, ghost action pills.
 * 
 * 2. Gesture-Driven Real Browser Reflow Zoom:
 *    - Two-finger touch pinch-to-scale gesture with instant layout & text reflow (not blurry bitmap).
 *    - Clean and completely widget-free (zero on-screen buttons covering chat input).
 *    - Persistent user scale preference stored in localStorage.
 *    - Keyboard shortcuts: Ctrl/Cmd + Plus/Minus/Zero.
 * 
 * 3. Queue Task Editing:
 *    - Injects "Изменить" action button (Lucide Pencil SVG) into queue items.
 *    - Opens Modal Dialog with full prompt, metadata & status badge.
 *    - Locks editing if task status !== "queued".
 *    - Instantly updates DOM + shows toast on save.
 * 
 * 4. Mobile Pinned Sessions & Actions:
 *    - Sticky top positioning with backdrop blur for pinned sessions block.
 *    - Touch-optimized tap targets and visible action buttons on mobile (< 1024px).
 * 
 * 5. Session Renaming:
 *    - Pencil action button in sidebar session cards.
 *    - Double-click trigger on session tabs and sidebar session titles.
 *    - Dual-sync: window.K.renameSession (WS) + POST /api/session/rename (SQLite).
 * 
 * 6. Project Block Refactoring:
 *    - Replaces awkward sentence "Ещё сессия здесь в" / "Новая сессия Где работать в"
 *      with a clean label: "Проект:" while preserving the dropdown popovers.
 */

(function() {
  console.log("[Vibecode Enhancements] Initializing UX/UI enhancements v2.2...");
  
  // 0. Universal Deep Purge for dead/deleted projects and ghost sessions from localStorage
  window.__vf_deepPurgeProject = function(targets) {
    try {
      const cleanList = (Array.isArray(targets) ? targets : [targets])
        .filter(Boolean)
        .map(x => String(x).trim())
        .filter(x => x.length > 0);

      function matchesTarget(str) {
        if (!str) return false;
        // Strictly protect GETVOXLY - NEVER match
        if (str === 'GETVOXLY' || str.includes('/projects/GETVOXLY') || str.includes('\"GETVOXLY\"')) {
          return false;
        }
        const lower = str.toLowerCase();
        for (const t of cleanList) {
          const tl = t.toLowerCase();
          if (tl === 'voxly' && (lower.includes('getvoxly') || str.includes('GETVOXLY'))) {
            continue;
          }
          if (str.includes(t) || lower.includes(tl)) return true;
        }
        return false;
      }

      function cleanVal(val) {
        if (!val) return val;
        if (Array.isArray(val)) {
          return val
            .filter(item => {
              if (!item) return false;
              if (typeof item === 'string') {
                return !matchesTarget(item);
              }
              const s = JSON.stringify(item);
              if (s.includes('/projects/GETVOXLY') || s.includes('\"GETVOXLY\"')) return true;
              return !matchesTarget(s);
            })
            .map(item => cleanVal(item));
        }
        if (typeof val === 'object') {
          const copy = {};
          for (const [k, v] of Object.entries(val)) {
            if (matchesTarget(k)) continue;
            if (typeof v === 'string' && matchesTarget(v)) continue;
            copy[k] = cleanVal(v);
          }
          return copy;
        }
        return val;
      }

      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        const raw = localStorage.getItem(k);
        if (!raw) continue;
        const hasAnyTarget = cleanList.some(t => {
          const tl = t.toLowerCase();
          const rawLower = raw.toLowerCase();
          if (tl === 'voxly') {
            const replaced = rawLower.replace(/getvoxly/g, '');
            return replaced.includes('voxly');
          }
          return raw.includes(t) || rawLower.includes(tl);
        });

        if (hasAnyTarget || matchesTarget(k)) {
          try {
            const parsed = JSON.parse(raw);
            const cleaned = cleanVal(parsed);
            localStorage.setItem(k, JSON.stringify(cleaned));
            console.log('[VibeCode] Deep-purged target from storage key:', k);
          } catch(e) {
            if (matchesTarget(raw)) {
              localStorage.removeItem(k);
            }
          }
        }
      }
    } catch(err) {
      console.warn('[VibeCode] deepPurgeProject error:', err);
    }
  };

  // Immediate synchronous purge on script evaluation
  try {
    window.__vf_deepPurgeProject(['CRM-PLUS', 'crm-plus', 'c96d1e9a', 'voxly', '/projects/CRM-PLUS', '/projects/voxly']);
  } catch(e) {}


  // Lucide SVG Icons (clean, no emoji)
  const PENCIL_SVG = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="vtm-icon-pencil shrink-0"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>`;
  const CHECK_SVG = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><polyline points="20 6 9 17 4 12"/></svg>`;
  const ALERT_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;

  // --- STYLES INJECTION (THEME ADAPTIVE: LIGHT DEFAULT + DARK OVERRIDES) ---
  function injectEnhancementStyles() {
    let style = document.getElementById("vtm-enhancements-css");
    if (!style) {
      style = document.createElement("style");
      style.id = "vtm-enhancements-css";
      document.head.appendChild(style);
    }
    style.textContent = `
      /* =========================================================================
         1. TOAST NOTIFICATIONS (THEME ADAPTIVE)
         ========================================================================= */
      .vtm-toast-container {
        position: fixed;
        bottom: 24px;
        right: 24px;
        z-index: 99999;
        display: flex;
        flex-direction: column;
        gap: 8px;
        pointer-events: none;
      }
      .vtm-toast {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 10px 14px;
        background: #ffffff;
        color: #09090b;
        border: 1px solid #e4e4e7;
        border-radius: 8px;
        font-size: 13px;
        font-weight: 500;
        box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.05);
        pointer-events: auto;
        opacity: 0;
        transform: translateY(12px) scale(0.97);
        transition: opacity 0.2s cubic-bezier(0.16, 1, 0.3, 1), transform 0.2s cubic-bezier(0.16, 1, 0.3, 1);
      }
      :root.dark .vtm-toast,
      html.dark .vtm-toast,
      .dark .vtm-toast {
        background: #18181b;
        color: #f4f4f5;
        border-color: rgba(255, 255, 255, 0.12);
        box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.5), 0 8px 10px -6px rgba(0, 0, 0, 0.3);
      }
      .vtm-toast.show {
        opacity: 1;
        transform: translateY(0) scale(1);
      }

      /* =========================================================================
         2. QUEUE & SESSION ACTION BUTTONS
         ========================================================================= */
      .vtm-queue-edit-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 7px;
        height: 22px;
        background: rgba(0, 0, 0, 0.04);
        border: 1px solid rgba(0, 0, 0, 0.08);
        border-radius: 4px;
        color: #52525b;
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
        transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
        line-height: 1;
      }
      .vtm-queue-edit-btn:hover {
        background: rgba(0, 0, 0, 0.08);
        color: #09090b;
        border-color: rgba(0, 0, 0, 0.15);
      }
      :root.dark .vtm-queue-edit-btn,
      html.dark .vtm-queue-edit-btn,
      .dark .vtm-queue-edit-btn {
        background: rgba(255, 255, 255, 0.05);
        border-color: rgba(255, 255, 255, 0.08);
        color: #a1a1aa;
      }
      :root.dark .vtm-queue-edit-btn:hover,
      html.dark .vtm-queue-edit-btn:hover,
      .dark .vtm-queue-edit-btn:hover {
        background: rgba(255, 255, 255, 0.1);
        color: #f4f4f5;
        border-color: rgba(255, 255, 255, 0.18);
      }

      .vtm-session-rename-btn {
        display: inline-flex !important;
        align-items: center !important;
        justify-content: center !important;
        width: 22px !important;
        height: 22px !important;
        background: transparent !important;
        border: none !important;
        border-radius: 4px !important;
        padding: 0 !important;
        color: #71717a !important;
        cursor: pointer !important;
        transition: background 0.12s ease, color 0.12s ease !important;
      }
      .vtm-session-rename-btn:hover {
        background: rgba(0, 0, 0, 0.06) !important;
        color: #09090b !important;
      }
      :root.dark .vtm-session-rename-btn:hover,
      html.dark .vtm-session-rename-btn:hover,
      .dark .vtm-session-rename-btn:hover {
        background: rgba(255, 255, 255, 0.12) !important;
        color: #ffffff !important;
      }

      /* =========================================================================
         3. PINNED SESSIONS & SIDEBAR SCROLL (UNIFIED NORMAL SCROLL FLOW)
         ========================================================================= */
      aside .min-h-0.flex-1.overflow-y-auto section,
      .vtm-pinned-section {
        position: static !important;
        top: auto !important;
        z-index: auto !important;
      }
      aside .min-h-0.flex-1.overflow-y-auto {
        -webkit-overflow-scrolling: touch !important;
        overscroll-behavior-y: contain !important;
      }
      @media (max-height: 620px) {
        .vtm-shell-col nav .vtm-dock-btn,
        .vtm-shell-col > .vtm-float.shrink-0 .vtm-dock-btn {
          padding-top: 3px !important;
          padding-bottom: 3px !important;
        }
      }
      @media (max-height: 540px) {
        .vtm-pane--left .vtm-shell-col {
          overflow-y: auto !important;
        }
        .vtm-pane--left aside.vtm-float {
          flex: 0 0 auto !important;
          min-height: 320px !important;
        }
        .vtm-pane--left aside .min-h-0.flex-1.overflow-y-auto {
          min-height: 180px !important;
          max-height: 60vh !important;
        }
      }

      /* =========================================================================
         4. SESSION ACTION PILLS (LIGHT THEME MATCHING VIBECODE)
         ========================================================================= */
      li.group > span.absolute,
      li.group > div.absolute,
      li[class*="group"] > span.absolute,
      li[class*="group"] > div.absolute {
        background: rgba(255, 255, 255, 0.95) !important;
        border: 1px solid #e4e4e7 !important;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08) !important;
        border-radius: 6px !important;
      }
      :root.dark li.group > span.absolute,
      :root.dark li.group > div.absolute,
      html.dark li.group > span.absolute,
      html.dark li.group > div.absolute,
      .dark li.group > span.absolute,
      .dark li.group > div.absolute {
        background: #27272a !important;
        border: 1px solid rgba(255, 255, 255, 0.12) !important;
        box-shadow: -4px 0 8px rgba(39, 39, 42, 0.95) !important;
      }

      /* Mobile touch visibility for action pills */
      @media (max-width: 1024px) {
        li.group > span.absolute,
        li.group > div.absolute,
        li[class*="group"] > span.absolute,
        li[class*="group"] > div.absolute,
        li.group:not(:hover):not(:focus-within) > span.absolute,
        li.group:not(:hover):not(:focus-within) > div.absolute,
        li[class*="group"]:not(:hover):not(:focus-within) > span.absolute,
        li[class*="group"]:not(:hover):not(:focus-within) > div.absolute {
          opacity: 0.95 !important;
          visibility: visible !important;
          pointer-events: auto !important;
          background: rgba(255, 255, 255, 0.95) !important;
          border: 1px solid #e4e4e7 !important;
          box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08) !important;
        }
        :root.dark li.group > span.absolute,
        html.dark li.group > span.absolute,
        .dark li.group > span.absolute,
        :root.dark li.group:not(:hover):not(:focus-within) > span.absolute,
        html.dark li.group:not(:hover):not(:focus-within) > span.absolute,
        .dark li.group:not(:hover):not(:focus-within) > span.absolute {
          background: rgba(39, 39, 42, 0.95) !important;
          border-color: rgba(255, 255, 255, 0.12) !important;
        }
        li.group span.absolute button,
        li.group div.absolute button,
        li[class*="group"] span.absolute button,
        li[class*="group"] div.absolute button {
          color: #71717a !important;
        }
        li.group span.absolute button:hover,
        li.group div.absolute button:hover,
        li[class*="group"] span.absolute button:hover,
        li[class*="group"] div.absolute button:hover {
          background: rgba(0, 0, 0, 0.06) !important;
          color: #09090b !important;
        }
        :root.dark li.group span.absolute button,
        html.dark li.group span.absolute button,
        .dark li.group span.absolute button {
          color: #a1a1aa !important;
        }
        :root.dark li.group span.absolute button:hover,
        html.dark li.group span.absolute button:hover,
        .dark li.group span.absolute button:hover {
          background: rgba(255, 255, 255, 0.12) !important;
          color: #ffffff !important;
        }
        li.group > button,
        li[class*="group"] > button {
          padding-right: 106px !important;
        }
        .min-h-0.flex-1.overflow-y-auto {
          -webkit-overflow-scrolling: touch !important;
          touch-action: pan-y !important;
        }
      }

      /* =========================================================================
         5. MODAL DIALOGS (THEME ADAPTIVE)
         ========================================================================= */
      .vtm-enh-modal-backdrop {
        position: fixed;
        inset: 0;
        background: rgba(0, 0, 0, 0.45);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        z-index: 99990;
        display: flex;
        align-items: center;
        justify-content: center;
        opacity: 0;
        transition: opacity 0.2s ease;
        padding: 16px;
      }
      :root.dark .vtm-enh-modal-backdrop,
      html.dark .vtm-enh-modal-backdrop,
      .dark .vtm-enh-modal-backdrop {
        background: rgba(0, 0, 0, 0.7);
      }
      .vtm-enh-modal-backdrop.show {
        opacity: 1;
      }
      .vtm-enh-modal {
        background: #ffffff;
        color: #09090b;
        border: 1px solid #e4e4e7;
        border-radius: 12px;
        width: 100%;
        max-width: 620px;
        max-height: 85vh;
        display: flex;
        flex-direction: column;
        box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.18);
        transform: scale(0.96) translateY(8px);
        transition: transform 0.2s cubic-bezier(0.16, 1, 0.3, 1);
        overflow: hidden;
      }
      :root.dark .vtm-enh-modal,
      html.dark .vtm-enh-modal,
      .dark .vtm-enh-modal {
        background: #141416;
        color: #f4f4f5;
        border-color: rgba(255, 255, 255, 0.12);
        box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.75);
      }
      .vtm-enh-modal-backdrop.show .vtm-enh-modal {
        transform: scale(1) translateY(0);
      }
      .vtm-enh-modal-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 16px 20px;
        border-bottom: 1px solid #f4f4f5;
      }
      :root.dark .vtm-enh-modal-header,
      html.dark .vtm-enh-modal-header,
      .dark .vtm-enh-modal-header {
        border-bottom-color: rgba(255, 255, 255, 0.08);
      }
      .vtm-enh-modal-title {
        font-size: 15px;
        font-weight: 600;
        color: #09090b;
        display: flex;
        align-items: center;
        gap: 10px;
      }
      :root.dark .vtm-enh-modal-title,
      html.dark .vtm-enh-modal-title,
      .dark .vtm-enh-modal-title {
        color: #f4f4f5;
      }
      .vtm-badge-queued {
        font-size: 11px;
        font-weight: 500;
        padding: 2px 8px;
        border-radius: 999px;
        background: #eff6ff;
        color: #2563eb;
        border: 1px solid #bfdbfe;
      }
      :root.dark .vtm-badge-queued,
      html.dark .vtm-badge-queued,
      .dark .vtm-badge-queued {
        background: rgba(59, 130, 246, 0.15);
        color: #60a5fa;
        border-color: rgba(59, 130, 246, 0.3);
      }
      .vtm-badge-locked {
        font-size: 11px;
        font-weight: 500;
        padding: 2px 8px;
        border-radius: 999px;
        background: #fffbeb;
        color: #d97706;
        border: 1px solid #fde68a;
      }
      :root.dark .vtm-badge-locked,
      html.dark .vtm-badge-locked,
      .dark .vtm-badge-locked {
        background: rgba(245, 158, 11, 0.15);
        color: #fbbf24;
        border-color: rgba(245, 158, 11, 0.3);
      }
      .vtm-enh-modal-close {
        background: transparent;
        border: none;
        color: #71717a;
        font-size: 20px;
        line-height: 1;
        cursor: pointer;
        padding: 4px;
        border-radius: 4px;
        transition: color 0.15s ease, background 0.15s ease;
      }
      .vtm-enh-modal-close:hover {
        color: #09090b;
        background: #f4f4f5;
      }
      :root.dark .vtm-enh-modal-close:hover,
      html.dark .vtm-enh-modal-close:hover,
      .dark .vtm-enh-modal-close:hover {
        color: #ffffff;
        background: rgba(255, 255, 255, 0.1);
      }
      .vtm-enh-modal-body {
        padding: 20px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 14px;
      }
      .vtm-enh-modal-meta {
        font-size: 12px;
        color: #475569;
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        border-radius: 6px;
        padding: 8px 12px;
        display: flex;
        flex-wrap: wrap;
        gap: 16px;
      }
      :root.dark .vtm-enh-modal-meta,
      html.dark .vtm-enh-modal-meta,
      .dark .vtm-enh-modal-meta {
        background: rgba(255, 255, 255, 0.03);
        border-color: rgba(255, 255, 255, 0.06);
        color: #a1a1aa;
      }
      .vtm-enh-textarea {
        width: 100%;
        min-height: 180px;
        max-height: 45vh;
        background: #ffffff;
        color: #09090b;
        border: 1px solid #cbd5e1;
        border-radius: 8px;
        padding: 12px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 13.5px;
        line-height: 1.55;
        resize: vertical;
        outline: none;
        box-sizing: border-box;
        transition: border-color 0.15s ease, box-shadow 0.15s ease;
      }
      .vtm-enh-textarea:focus {
        border-color: #2563eb;
        box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.15);
      }
      :root.dark .vtm-enh-textarea,
      html.dark .vtm-enh-textarea,
      .dark .vtm-enh-textarea {
        background: #09090b;
        color: #f4f4f5;
        border-color: rgba(255, 255, 255, 0.12);
      }
      :root.dark .vtm-enh-textarea:focus,
      html.dark .vtm-enh-textarea:focus,
      .dark .vtm-enh-textarea:focus {
        border-color: #3b82f6;
        box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.2);
      }
      .vtm-enh-input {
        width: 100%;
        background: #ffffff;
        color: #09090b;
        border: 1px solid #cbd5e1;
        border-radius: 8px;
        padding: 10px 12px;
        font-size: 14px;
        outline: none;
        box-sizing: border-box;
        transition: border-color 0.15s ease, box-shadow 0.15s ease;
      }
      .vtm-enh-input:focus {
        border-color: #2563eb;
        box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.15);
      }
      :root.dark .vtm-enh-input,
      html.dark .vtm-enh-input,
      .dark .vtm-enh-input {
        background: #09090b;
        color: #f4f4f5;
        border-color: rgba(255, 255, 255, 0.12);
      }
      :root.dark .vtm-enh-input:focus,
      html.dark .vtm-enh-input:focus,
      .dark .vtm-enh-input:focus {
        border-color: #3b82f6;
        box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.2);
      }
      .vtm-enh-modal-footer {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 10px;
        padding: 14px 20px;
        border-top: 1px solid #f1f5f9;
        background: #f8fafc;
      }
      :root.dark .vtm-enh-modal-footer,
      html.dark .vtm-enh-modal-footer,
      .dark .vtm-enh-modal-footer {
        border-top-color: rgba(255, 255, 255, 0.08);
        background: rgba(255, 255, 255, 0.01);
      }
      .vtm-btn-secondary {
        padding: 7px 14px;
        background: #ffffff;
        color: #334155;
        border: 1px solid #cbd5e1;
        border-radius: 6px;
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
        transition: background 0.15s ease, color 0.15s ease;
      }
      .vtm-btn-secondary:hover {
        background: #f1f5f9;
        color: #0f172a;
      }
      :root.dark .vtm-btn-secondary,
      html.dark .vtm-btn-secondary,
      .dark .vtm-btn-secondary {
        background: transparent;
        color: #d4d4d8;
        border-color: rgba(255, 255, 255, 0.12);
      }
      :root.dark .vtm-btn-secondary:hover,
      html.dark .vtm-btn-secondary:hover,
      .dark .vtm-btn-secondary:hover {
        background: rgba(255, 255, 255, 0.06);
        color: #ffffff;
      }
      .vtm-btn-primary {
        padding: 7px 16px;
        background: #2563eb;
        color: #ffffff;
        border: none;
        border-radius: 6px;
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
        transition: background 0.15s ease;
      }
      .vtm-btn-primary:hover:not(:disabled) {
        background: #1d4ed8;
      }
      .vtm-btn-primary:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }
      .vtm-alert-box {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        padding: 10px 12px;
        background: #fffbeb;
        border: 1px solid #fef3c7;
        border-radius: 6px;
        color: #92400e;
        font-size: 12.5px;
        line-height: 1.45;
      }
      :root.dark .vtm-alert-box,
      html.dark .vtm-alert-box,
      .dark .vtm-alert-box {
        background: rgba(245, 158, 11, 0.1);
        border-color: rgba(245, 158, 11, 0.25);
        color: #fbbf24;
      }

      /* =========================================================================
         6. PROJECT HEADER CLEAN LABEL
         ========================================================================= */
      .vtm-project-clean-label {
        font-size: 20px !important;
        font-weight: 600 !important;
        color: #52525b !important;
        margin-right: 6px !important;
        user-select: none !important;
        letter-spacing: -0.015em !important;
      }
      :root.dark .vtm-project-clean-label,
      html.dark .vtm-project-clean-label,
      .dark .vtm-project-clean-label {
        color: #a1a1aa !important;
      }

      /* Base mobile & tablet typography fix */
      @media (max-width: 768px) {
        .prose, [class*="prose"] {
          font-size: 14.5px !important;
          line-height: 1.6 !important;
        }
      }
    `;
  }

  // --- TOAST HELPER ---
  function showToast(message, type = "success") {
    let container = document.getElementById("vtm-toast-container");
    if (!container) {
      container = document.createElement("div");
      container.id = "vtm-toast-container";
      container.className = "vtm-toast-container";
      document.body.appendChild(container);
    }

    const toast = document.createElement("div");
    toast.className = "vtm-toast";
    toast.innerHTML = (type === "success" ? CHECK_SVG : ALERT_SVG) + `<span>${message}</span>`;
    container.appendChild(toast);

    requestAnimationFrame(() => {
      toast.classList.add("show");
    });

    setTimeout(() => {
      toast.classList.remove("show");
      setTimeout(() => toast.remove(), 250);
    }, 3200);
  }

  // =========================================================================
  // NODE 1: GESTURE-BASED REAL BROWSER REFLOW ZOOM (ZERO ON-SCREEN BUTTONS)
  // =========================================================================
  const ZOOM_STEPS = [0.85, 0.90, 1.0, 1.10, 1.20, 1.30, 1.40, 1.50, 1.65, 1.80];
  let currentZoom = 1.0;

  function setUiZoom(scale, persist = true) {
    scale = Math.round(scale * 100) / 100;
    scale = Math.min(1.85, Math.max(0.85, scale));
    currentZoom = scale;

    // Apply real reflow zoom via CSS
    document.body.style.zoom = scale;
    document.documentElement.style.setProperty("--vf-ui-zoom", scale);

    if (persist) {
      try {
        localStorage.setItem("vibecode_ui_zoom", scale.toString());
      } catch(e) {}
    }
  }

  function stepZoom(direction) {
    let closestIdx = 2; // index of 1.0
    let minDiff = 999;
    for (let i = 0; i < ZOOM_STEPS.length; i++) {
      const diff = Math.abs(ZOOM_STEPS[i] - currentZoom);
      if (diff < minDiff) {
        minDiff = diff;
        closestIdx = i;
      }
    }

    let nextIdx = closestIdx + direction;
    nextIdx = Math.max(0, Math.min(ZOOM_STEPS.length - 1, nextIdx));
    setUiZoom(ZOOM_STEPS[nextIdx], true);
    showToast(`Масштаб: ${Math.round(ZOOM_STEPS[nextIdx] * 100)}%`);
  }

  function initGestureZoomEngine() {
    // 1. Completely remove any old floating widget
    const pill = document.getElementById("vtm-zoom-controller");
    if (pill) pill.remove();

    if (window._vfGestureZoomHooked) return;
    window._vfGestureZoomHooked = true;

    // Check saved zoom or set mobile default
    let saved = null;
    try {
      saved = localStorage.getItem("vibecode_ui_zoom");
    } catch(e) {}

    let initial = 1.0;
    if (saved && !isNaN(parseFloat(saved))) {
      initial = parseFloat(saved);
    } else if (window.innerWidth <= 768) {
      initial = 1.15;
    }

    setUiZoom(initial, false);

    // Two-finger touch pinch-to-scale gesture handling (real text/layout reflow zoom)
    let pinchStartDist = 0;
    let pinchStartZoom = 1;
    let isPinching = false;

    window.addEventListener("touchstart", (e) => {
      if (e.touches.length === 2) {
        isPinching = true;
        pinchStartDist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        pinchStartZoom = currentZoom;
      }
    }, { passive: true });

    window.addEventListener("touchmove", (e) => {
      if (isPinching && e.touches.length === 2 && pinchStartDist > 0) {
        const dist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        const factor = dist / pinchStartDist;
        const targetZoom = Math.min(1.85, Math.max(0.85, Math.round(pinchStartZoom * factor * 20) / 20));
        setUiZoom(targetZoom, false);
      }
    }, { passive: true });

    window.addEventListener("touchend", (e) => {
      if (isPinching && e.touches.length < 2) {
        isPinching = false;
        pinchStartDist = 0;
        try {
          localStorage.setItem("vibecode_ui_zoom", currentZoom.toString());
        } catch(err) {}
        showToast(`Масштаб: ${Math.round(currentZoom * 100)}%`);
      }
    }, { passive: true });

    // iOS Safari gesture events (safeguards against browser viewport clipping)
    window.addEventListener("gesturestart", (e) => {
      e.preventDefault();
      isPinching = true;
      pinchStartZoom = currentZoom;
    }, { passive: false });

    window.addEventListener("gesturechange", (e) => {
      e.preventDefault();
      if (isPinching && e.scale) {
        const targetZoom = Math.min(1.85, Math.max(0.85, Math.round(pinchStartZoom * e.scale * 20) / 20));
        setUiZoom(targetZoom, false);
      }
    }, { passive: false });

    window.addEventListener("gestureend", (e) => {
      if (isPinching) {
        isPinching = false;
        try {
          localStorage.setItem("vibecode_ui_zoom", currentZoom.toString());
        } catch(err) {}
        showToast(`Масштаб: ${Math.round(currentZoom * 100)}%`);
      }
    }, { passive: false });

    // Keyboard shortcuts (Ctrl/Cmd + Plus / Minus / Zero)
    window.addEventListener("keydown", (e) => {
      if (e.ctrlKey || e.metaKey) {
        if (e.key === "=" || e.key === "+") {
          e.preventDefault();
          stepZoom(1);
        } else if (e.key === "-" || e.key === "_") {
          e.preventDefault();
          stepZoom(-1);
        } else if (e.key === "0") {
          e.preventDefault();
          setUiZoom(1.0, true);
          showToast("Масштаб: 100%");
        }
      }
    });
  }

  // =========================================================================
  // NODE 2: QUEUE TASK EDITING (Modal Dialog + Backend Sync)
  // =========================================================================

  function openQueueEditModal(taskItem, onSavedCallback) {
    const existing = document.getElementById("vtm-queue-edit-modal-bd");
    if (existing) existing.remove();

    const backdrop = document.createElement("div");
    backdrop.id = "vtm-queue-edit-modal-bd";
    backdrop.className = "vtm-enh-modal-backdrop";

    const isLocked = taskItem.status !== "queued";
    const statusText = isLocked ? `В работе / завершена (${taskItem.status})` : "В очереди";
    const statusBadgeClass = isLocked ? "vtm-badge-locked" : "vtm-badge-queued";

    const modal = document.createElement("div");
    modal.className = "vtm-enh-modal";
    modal.innerHTML = `
      <div class="vtm-enh-modal-header">
        <div class="vtm-enh-modal-title">
          <span>Редактирование задачи в очереди</span>
          <span class="${statusBadgeClass}">● ${statusText}</span>
        </div>
        <button type="button" class="vtm-enh-modal-close" title="Закрыть">&times;</button>
      </div>
      <div class="vtm-enh-modal-body">
        <div class="vtm-enh-modal-meta">
          <span><strong>ID:</strong> ${taskItem.id ? taskItem.id.slice(0, 8) + '...' : 'queue-task'}</span>
          <span><strong>Позиция:</strong> #${taskItem.position ?? 1}</span>
          <span><strong>Создана:</strong> ${new Date(taskItem.created_at || Date.now()).toLocaleTimeString()}</span>
        </div>
        ${isLocked ? `
          <div class="vtm-alert-box">
            ${ALERT_SVG}
            <div>
              <strong>Редактирование заблокировано:</strong> Задача уже взята в работу воркером или выполнена. Изменение текста невозможно во избежание рассинхронизации.
            </div>
          </div>
        ` : ""}
        <div>
          <label style="display:block;font-size:12px;font-weight:600;margin-bottom:6px;opacity:0.85;">
            Текст задачи (промпт):
          </label>
          <textarea class="vtm-enh-textarea" ${isLocked ? "disabled" : ""} placeholder="Введите текст задачи..."></textarea>
          <div style="display:flex;justify-content:space-between;font-size:11px;color:#71717a;margin-top:4px;">
            <span>Ctrl + Enter для сохранения · Esc для отмены</span>
            <span class="vtm-char-count">0 символов</span>
          </div>
        </div>
        <div class="vtm-error-msg" style="display:none;color:#ef4444;font-size:12px;background:rgba(239,68,68,0.1);padding:8px 12px;border-radius:6px;border:1px solid rgba(239,68,68,0.25);"></div>
      </div>
      <div class="vtm-enh-modal-footer">
        <button type="button" class="vtm-btn-secondary vtm-btn-cancel">Отмена</button>
        <button type="button" class="vtm-btn-primary vtm-btn-save" ${isLocked ? "disabled" : ""}>
          Сохранить изменения
        </button>
      </div>
    `;

    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    const textarea = modal.querySelector(".vtm-enh-textarea");
    const charCount = modal.querySelector(".vtm-char-count");
    const saveBtn = modal.querySelector(".vtm-btn-save");
    const cancelBtn = modal.querySelector(".vtm-btn-cancel");
    const closeBtn = modal.querySelector(".vtm-enh-modal-close");
    const errorBox = modal.querySelector(".vtm-error-msg");

    textarea.value = taskItem.goal || "";
    charCount.textContent = `${textarea.value.length} символов`;

    textarea.oninput = () => {
      charCount.textContent = `${textarea.value.length} символов`;
      if (!isLocked) {
        saveBtn.disabled = textarea.value.trim().length === 0;
      }
    };

    function closeModal() {
      backdrop.classList.remove("show");
      setTimeout(() => backdrop.remove(), 200);
      document.removeEventListener("keydown", handleKeydown);
    }

    function handleKeydown(e) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeModal();
      } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        if (!isLocked && !saveBtn.disabled) saveChanges();
      }
    }

    async function saveChanges() {
      const newGoal = textarea.value.trim();
      if (!newGoal) return;

      saveBtn.disabled = true;
      saveBtn.textContent = "Сохранение...";
      errorBox.style.display = "none";

      try {
        const resp = await fetch("/api/queue/update", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: taskItem.id, goal: newGoal })
        });
        const res = await resp.json();

        if (res.ok) {
          showToast("Задача в очереди успешно обновлена");
          if (typeof onSavedCallback === "function") {
            onSavedCallback(newGoal);
          }
          closeModal();
        } else {
          errorBox.textContent = res.error || "Ошибка сохранения задачи в очереди";
          errorBox.style.display = "block";
          saveBtn.disabled = false;
          saveBtn.textContent = "Сохранить изменения";
        }
      } catch (err) {
        errorBox.textContent = "Сетевая ошибка: " + err.message;
        errorBox.style.display = "block";
        saveBtn.disabled = false;
        saveBtn.textContent = "Сохранить изменения";
      }
    }

    cancelBtn.onclick = closeModal;
    closeBtn.onclick = closeModal;
    saveBtn.onclick = saveChanges;
    backdrop.onclick = (e) => {
      if (e.target === backdrop) closeModal();
    };

    document.addEventListener("keydown", handleKeydown);
    requestAnimationFrame(() => {
      backdrop.classList.add("show");
      if (!isLocked) textarea.focus();
    });
  }

  function hookQueueItems() {
    // 1. Hook Top Queue Bar Items (.mb-1.5.flex.flex-col.gap-1 or rows with 'chat.queue.now' / 'Сейчас')
    const queueRows = document.querySelectorAll(".mb-1\\.5.flex.flex-col.gap-1 > div, div:has(> button[title*='chat.queue.now']), div:has(> button[aria-label*='chat.queue.remove'])");
    queueRows.forEach(row => {
      if (row.dataset.vfQueueHooked) return;
      row.dataset.vfQueueHooked = "true";

      const nowBtn = row.querySelector("button[title*='chat.queue.now'], button:has(svg):not([aria-label*='remove'])") || 
                     Array.from(row.querySelectorAll("button")).find(b => (b.innerText || "").includes("Сейчас"));
      const removeBtn = row.querySelector("button[aria-label*='chat.queue.remove'], button[title*='remove' i]");

      if (nowBtn || removeBtn) {
        const targetBtn = nowBtn || removeBtn;
        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "vtm-queue-edit-btn";
        editBtn.title = "Изменить текст задачи";
        editBtn.innerHTML = `${PENCIL_SVG}<span>Изменить</span>`;

        editBtn.onclick = async (e) => {
          e.preventDefault();
          e.stopPropagation();

          const titleEl = row.querySelector("[title]");
          const promptText = titleEl ? (titleEl.getAttribute("title") || titleEl.innerText) : (row.innerText || "");

          let taskId = row.dataset.taskId;
          if (!taskId) {
            try {
              const fiberKey = Object.keys(row).find(k => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
              if (fiberKey && row[fiberKey]?.key) {
                taskId = row[fiberKey].key;
              }
            } catch(e) {}
          }

          const taskItem = {
            id: taskId || "queue-item",
            goal: promptText,
            status: "queued",
            position: 1,
            created_at: Date.now()
          };

          openQueueEditModal(taskItem, (newGoal) => {
            if (titleEl) {
              titleEl.setAttribute("title", newGoal);
              titleEl.textContent = newGoal;
            }
          });
        };

        targetBtn.parentNode.insertBefore(editBtn, targetBtn);
      }
    });

    // 2. Hook Board Pane Cards
    const boardCards = document.querySelectorAll(".vtm-board-card, div:has(> button[title*='work.board.dequeue'])");
    boardCards.forEach(card => {
      if (card.dataset.vfQueueHooked) return;
      card.dataset.vfQueueHooked = "true";

      const dequeueBtn = card.querySelector("button[title*='work.board.dequeue'], button[aria-label*='dequeue' i]");
      if (dequeueBtn) {
        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "vtm-queue-edit-btn";
        editBtn.title = "Изменить текст задачи";
        editBtn.innerHTML = `${PENCIL_SVG}<span>Изменить</span>`;
        editBtn.style.marginRight = "6px";

        editBtn.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();

          const promptEl = card.querySelector(".vtm-board-card-title, [class*='text-zinc-100']") || card;
          const promptText = promptEl.getAttribute("title") || promptEl.innerText || "";

          let taskId = card.dataset.taskId;
          if (!taskId) {
            try {
              const fiberKey = Object.keys(card).find(k => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
              if (fiberKey && card[fiberKey]?.key) {
                taskId = card[fiberKey].key;
              }
            } catch(e) {}
          }

          const taskItem = {
            id: taskId || "board-item",
            goal: promptText,
            status: "queued",
            position: 1,
            created_at: Date.now()
          };

          openQueueEditModal(taskItem, (newGoal) => {
            promptEl.textContent = newGoal;
            promptEl.setAttribute("title", newGoal);
          });
        };

        dequeueBtn.parentNode.insertBefore(editBtn, dequeueBtn);
      }
    });
  }

  // =========================================================================
  // NODE 3: SESSION RENAMING & DUAL-SYNC
  // =========================================================================

  function extractSessionId(el) {
    if (!el) return null;
    if (el.dataset?.sessionId) return el.dataset.sessionId;

    let cur = el;
    while (cur && cur !== document.body) {
      if (cur.dataset?.sessionId) return cur.dataset.sessionId;

      const fiberKey = Object.keys(cur).find(k => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
      if (fiberKey) {
        let fiber = cur[fiberKey];
        let depth = 0;
        while (fiber && depth < 16) {
          if (fiber.key && typeof fiber.key === "string" && fiber.key.length > 10 && !fiber.key.startsWith(".")) {
            return fiber.key;
          }
          const p = fiber.memoizedProps;
          if (p) {
            if (p.session?.id) return p.session.id;
            if (p.sessionId) return p.sessionId;
            if (p.id && typeof p.id === "string" && p.id.length > 10 && !p.id.startsWith(".")) return p.id;
          }
          fiber = fiber.return;
          depth++;
        }
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function openSessionRenameModal(sessionId, currentName, onRenamed, triggerElement) {
    const existing = document.getElementById("vtm-session-rename-modal-bd");
    if (existing) existing.remove();

    if (!sessionId && triggerElement) {
      sessionId = extractSessionId(triggerElement);
    }

    const backdrop = document.createElement("div");
    backdrop.id = "vtm-session-rename-modal-bd";
    backdrop.className = "vtm-enh-modal-backdrop";

    const modal = document.createElement("div");
    modal.className = "vtm-enh-modal";
    modal.style.maxWidth = "480px";
    modal.innerHTML = `
      <div class="vtm-enh-modal-header">
        <div class="vtm-enh-modal-title">
          ${PENCIL_SVG}
          <span>Переименовать сессию</span>
        </div>
        <button type="button" class="vtm-enh-modal-close" title="Закрыть">&times;</button>
      </div>
      <div class="vtm-enh-modal-body">
        <label style="display:block;font-size:12px;font-weight:600;margin-bottom:6px;opacity:0.85;">
          Название сессии:
        </label>
        <input type="text" class="vtm-enh-input" value="" placeholder="Введите название...">
        <div style="font-size:11px;color:#71717a;margin-top:2px;">
          Нажмите Enter для сохранения или Esc для отмены
        </div>
        <div class="vtm-rename-error" style="display:none;color:#ef4444;font-size:12px;margin-top:4px;"></div>
      </div>
      <div class="vtm-enh-modal-footer">
        <button type="button" class="vtm-btn-secondary vtm-btn-cancel">Отмена</button>
        <button type="button" class="vtm-btn-primary vtm-btn-save">Сохранить</button>
      </div>
    `;

    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    const input = modal.querySelector(".vtm-enh-input");
    const saveBtn = modal.querySelector(".vtm-btn-save");
    const cancelBtn = modal.querySelector(".vtm-btn-cancel");
    const closeBtn = modal.querySelector(".vtm-enh-modal-close");
    const errorBox = modal.querySelector(".vtm-rename-error");

    input.value = currentName || "";

    function closeModal() {
      backdrop.classList.remove("show");
      setTimeout(() => backdrop.remove(), 200);
      document.removeEventListener("keydown", handleKeydown);
    }

    function handleKeydown(e) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeModal();
      } else if (e.key === "Enter") {
        e.preventDefault();
        saveName();
      }
    }

    async function saveName() {
      const newName = input.value.trim();
      if (!newName) return;

      saveBtn.disabled = true;
      saveBtn.textContent = "Сохранение...";
      errorBox.style.display = "none";

      try {
        let targetSessionId = sessionId;
        if (!targetSessionId && triggerElement) {
          targetSessionId = extractSessionId(triggerElement);
        }

        // 1. Dual-sync: Native WebSocket rename
        if (targetSessionId && window.K && typeof window.K.renameSession === "function") {
          try { window.K.renameSession(targetSessionId, newName); } catch(e) {}
        }

        // 2. Dual-sync: HTTP persistence to SQLite (supports fallback by currentName)
        const resp = await fetch("/api/session/rename", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: targetSessionId, name: newName, currentName })
        });
        const res = await resp.json();

        if (res.ok) {
          const resolvedId = res.session?.id || targetSessionId;
          showToast("Сессия успешно переименована");
          if (typeof onRenamed === "function") {
            onRenamed(newName);
          }
          // Direct DOM updates for all matching tabs & cards
          document.querySelectorAll(`[role="tab"] span.truncate, li.group button span.truncate, [role="tab"], li.group button span`).forEach(span => {
            const text = span.textContent?.trim();
            if (text === currentName?.trim() || (resolvedId && span.closest(`[data-session-id="${resolvedId}"]`))) {
              span.textContent = newName;
            }
          });
          closeModal();
        } else {
          errorBox.textContent = res.error || "Ошибка переименования";
          errorBox.style.display = "block";
          saveBtn.disabled = false;
          saveBtn.textContent = "Сохранить";
        }
      } catch (err) {
        errorBox.textContent = "Сетевая ошибка: " + err.message;
        errorBox.style.display = "block";
        saveBtn.disabled = false;
        saveBtn.textContent = "Сохранить";
      }
    }

    cancelBtn.onclick = closeModal;
    closeBtn.onclick = closeModal;
    saveBtn.onclick = saveName;
    backdrop.onclick = (e) => {
      if (e.target === backdrop) closeModal();
    };

    document.addEventListener("keydown", handleKeydown);
    requestAnimationFrame(() => {
      backdrop.classList.add("show");
      input.focus();
      input.select();
    });
  }

  function hookSessionRenaming() {
    // 1. Inject Pencil icon into sidebar session cards
    const sessionCards = document.querySelectorAll("li.group");
    sessionCards.forEach(card => {
      if (card.dataset.vfRenameHooked) return;
      card.dataset.vfRenameHooked = "true";

      const actionsBar = card.querySelector("span.absolute, div.absolute");
      const titleSpan = card.querySelector("button span.truncate, button span[class*='truncate']");

      if (actionsBar && titleSpan) {
        const renameBtn = document.createElement("button");
        renameBtn.type = "button";
        renameBtn.className = "vtm-session-rename-btn";
        renameBtn.title = "Переименовать сессию";
        renameBtn.innerHTML = PENCIL_SVG;

        renameBtn.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          const curName = titleSpan.innerText.trim();
          const sId = extractSessionId(card) || extractSessionId(titleSpan);
          openSessionRenameModal(sId, curName, (newName) => {
            titleSpan.textContent = newName;
          }, card);
        };

        if (actionsBar.firstChild) {
          actionsBar.insertBefore(renameBtn, actionsBar.firstChild);
        } else {
          actionsBar.appendChild(renameBtn);
        }

        const mainBtn = card.querySelector("button:not(.vtm-session-rename-btn)");
        if (mainBtn) {
          mainBtn.addEventListener("dblclick", (e) => {
            e.preventDefault();
            e.stopPropagation();
            const curName = titleSpan.innerText.trim();
            const sId = extractSessionId(card) || extractSessionId(titleSpan);
            openSessionRenameModal(sId, curName, (newName) => {
              titleSpan.textContent = newName;
            }, card);
          });
        }
      }
    });

    // 2. Double-click on top tabs to rename
    const tabs = document.querySelectorAll('[role="tab"]');
    tabs.forEach(tab => {
      if (tab.dataset.vfTabRenameHooked) return;
      tab.dataset.vfTabRenameHooked = "true";

      tab.addEventListener("dblclick", (e) => {
        if (e.target.closest("button[title*='Закрыть'], button[aria-label*='Закрыть']")) return;
        e.preventDefault();
        e.stopPropagation();

        const titleSpan = tab.querySelector("span.truncate, span[class*='truncate']") || tab;
        const curName = titleSpan.innerText.replace("Закрыть вкладку", "").trim();
        const sId = extractSessionId(tab) || extractSessionId(titleSpan);

        openSessionRenameModal(sId, curName, (newName) => {
          titleSpan.textContent = newName;
        }, tab);
      });
    });
  }

  // =========================================================================
  // NODE 4: PROJECT BLOCK REFACTORING ("Ещё сессия здесь в" -> "Проект:")
  // =========================================================================

  function refactorProjectBlock() {
    const headings = document.querySelectorAll("h1.flex.flex-wrap, h1");
    headings.forEach(h1 => {
      const text = h1.textContent || "";
      if ((text.includes("Ещё сессия") || text.includes("Новая сессия")) && (text.includes("в") || text.includes("Папка проекта"))) {
        if (h1.dataset.vfProjectRefactored) return;
        h1.dataset.vfProjectRefactored = "true";

        for (let i = 0; i < h1.childNodes.length; i++) {
          const node = h1.childNodes[i];
          if (node.nodeType === Node.TEXT_NODE) {
            const val = node.nodeValue.trim();
            if (val === "Ещё сессия" || val === "Новая сессия") {
              const labelSpan = document.createElement("span");
              labelSpan.className = "vtm-project-clean-label";
              labelSpan.textContent = "Проект:";
              h1.replaceChild(labelSpan, node);
            } else if (val === "в") {
              node.nodeValue = " ";
            }
          }
        }

        const serverBadge = h1.querySelector('[aria-label="Где работать"]');
        if (serverBadge) {
          const wrapper = serverBadge.closest("[data-headline-menu]");
          if (wrapper) wrapper.style.display = "none";
        }
      }
    });
  }

  // =========================================================================
  // NODE 5: GHOST DOM SCRUBBER (Instantly cleans dead project UI artifacts)
  // =========================================================================

  function scrubGhostDom() {
    try {
      const deadTokens = ['CRM-PLUS', 'crm-plus', '/projects/CRM-PLUS', '/projects/voxly', 'c96d1e9a'];
      const candidateElements = document.querySelectorAll('button, div[role="button"], [data-project-path], div.cursor-pointer, li.group, div.group\\/repo, h1, span, a');
      candidateElements.forEach(el => {
        const text = el.textContent || '';
        const title = el.getAttribute('title') || '';
        const aria = el.getAttribute('aria-label') || '';
        const combo = (text + ' ' + title + ' ' + aria);
        if (combo.includes('GETVOXLY') || combo.includes('/projects/GETVOXLY')) return;

        if (deadTokens.some(t => combo.includes(t)) || combo.includes('Senior Staff Software Engineer & Technical Architect')) {
          const container = el.closest('div.group\\/repo, li.group, div[class*="rounded-"], div.border-zinc-800, section') || el;
          if (container && container.parentNode && !container.textContent.includes('GETVOXLY')) {
            container.remove();
          }
        }
      });
    } catch(e) {}
  }

  // =========================================================================
  // NODE 6: ANTIGRAVITY ACCOUNT HEALTH & CLI UPDATE NOTIFICATIONS
  // =========================================================================
  let lastAgyAlertCheckAt = 0;
  let agyAlertsInFlight = false;

  function escAlertHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function ensureAlertContainer() {
    let box = document.getElementById("vtm-agy-global-alerts");
    if (!box) {
      box = document.createElement("div");
      box.id = "vtm-agy-global-alerts";
      box.style.cssText = [
        "position:fixed",
        "bottom:16px",
        "right:16px",
        "z-index:99990",
        "max-width:420px",
        "width:calc(100vw - 32px)",
        "display:flex",
        "flex-direction:column",
        "gap:8px",
        "pointer-events:none"
      ].join(";");
      document.body.appendChild(box);
    }
    return box;
  }

  function renderAgyAlerts(blockedSlots, verStatus) {
    const box = ensureAlertContainer();
    const cards = [];

    const inlinePoolBlocked = document.getElementById("vtm-agy-blocked-alert");
    const isInlineVisible = inlinePoolBlocked && inlinePoolBlocked.offsetParent !== null && inlinePoolBlocked.style.display !== "none";

    if (!isInlineVisible && Array.isArray(blockedSlots) && blockedSlots.length > 0) {
      blockedSlots.forEach((b) => {
        const key = `vtm_dismiss_verify_${b.slot}_${b.email || ''}`;
        if (sessionStorage.getItem(key) === "1") return;
        cards.push(`
          <div style="pointer-events:auto;background:rgba(15,23,42,0.96);border:1px solid #ef4444;border-left:4px solid #ef4444;border-radius:10px;padding:10px 12px;color:#f8fafc;box-shadow:0 12px 30px rgba(0,0,0,0.45);font-size:12px;line-height:1.45;">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
              <div>
                <div style="font-weight:700;color:#fca5a5;">⚠️&nbsp;Нужна верификация Google (Слот #${b.slot})</div>
                <div style="color:#e2e8f0;margin-top:2px;"><b>${escAlertHtml(b.email || b.slotName)}</b> временно пропускается ротацией. Пройдите проверку Google и переподключите слот.</div>
              </div>
              <button type="button" class="vtm-alert-dismiss" data-dismiss-key="${escAlertHtml(key)}" style="background:none;border:none;color:#94a3b8;cursor:pointer;font-size:14px;padding:0 2px;">✕</button>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">
              <button type="button" class="vtm-alert-reauth" data-slot="${b.slot}" style="background:#ef4444;color:#fff;border:none;border-radius:5px;padding:4px 9px;font-size:11px;font-weight:600;cursor:pointer;">Переподключить</button>
              <button type="button" class="vtm-alert-check-slot" data-slot="${b.slot}" style="background:#1e293b;color:#cbd5e1;border:1px solid #475569;border-radius:5px;padding:4px 9px;font-size:11px;cursor:pointer;">Проверить сейчас</button>
            </div>
          </div>
        `);
      });
    }

    if (verStatus && verStatus.updateAvailable && verStatus.latestVersion) {
      const key = `vtm_dismiss_cli_upd_${verStatus.latestVersion}`;
      if (sessionStorage.getItem(key) !== "1") {
        cards.push(`
          <div style="pointer-events:auto;background:rgba(15,23,42,0.96);border:1px solid #f59e0b;border-left:4px solid #f59e0b;border-radius:10px;padding:10px 12px;color:#f8fafc;box-shadow:0 12px 30px rgba(0,0,0,0.45);font-size:12px;line-height:1.45;">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
              <div>
                <div style="font-weight:700;color:#fcd34d;">⬆️&nbsp;Вышло обновление Antigravity CLI</div>
                <div style="color:#e2e8f0;margin-top:2px;">Доступна <b>v${escAlertHtml(verStatus.latestVersion)}</b> (сейчас v${escAlertHtml(verStatus.currentVersion || '?')}). Автообновление выключено — установится вручную с автопатчем.</div>
              </div>
              <button type="button" class="vtm-alert-dismiss" data-dismiss-key="${escAlertHtml(key)}" style="background:none;border:none;color:#94a3b8;cursor:pointer;font-size:14px;padding:0 2px;">✕</button>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">
              <button type="button" id="vtm-alert-cli-update" style="background:#f59e0b;color:#000;border:none;border-radius:5px;padding:4px 10px;font-size:11px;font-weight:700;cursor:pointer;">Обновить + пропатчить</button>
            </div>
          </div>
        `);
      }
    }

    if (cards.length === 0) {
      box.innerHTML = "";
      box.style.display = "none";
      return;
    }
    box.style.display = "flex";
    box.innerHTML = cards.join("");

    box.querySelectorAll(".vtm-alert-dismiss").forEach((btn) => {
      btn.onclick = () => {
        const k = btn.dataset.dismissKey;
        if (k) sessionStorage.setItem(k, "1");
        refreshAgyAlerts(true);
      };
    });

    box.querySelectorAll(".vtm-alert-reauth").forEach((btn) => {
      btn.onclick = () => {
        const slot = parseInt(btn.dataset.slot, 10);
        if (typeof window.openAgyTokenModal === "function") {
          window.openAgyTokenModal(slot, () => refreshAgyAlerts(true));
        } else {
          showToast("Откройте Настройки → Окружение для переподключения слота #" + slot, "error");
        }
      };
    });

    box.querySelectorAll(".vtm-alert-check-slot").forEach((btn) => {
      btn.onclick = async () => {
        const slot = parseInt(btn.dataset.slot, 10);
        btn.disabled = true;
        btn.textContent = "⏳ Проверка...";
        try {
          const r = await fetch("/api/agy/check_slot", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ slot })
          });
          const res = await r.json();
          if (res && res.ok) {
            showToast(`Слот #${slot} (${res.email}) разблокирован!`, "success");
          } else {
            showToast(`Слот #${slot}: ${(res && (res.message || res.error)) || 'требует верификации Google'}`, "error");
          }
          refreshAgyAlerts(true);
        } catch (e) {
          btn.disabled = false;
          btn.textContent = "Проверить сейчас";
          showToast("Ошибка проверки слота: " + e.message, "error");
        }
      };
    });

    const updBtn = box.querySelector("#vtm-alert-cli-update");
    if (updBtn) {
      updBtn.onclick = async () => {
        updBtn.disabled = true;
        updBtn.textContent = "⏳ Скачиваю и патчу...";
        try {
          const r = await fetch("/api/agy/update", { method: "POST" });
          const res = await r.json();
          if (res && res.ok) {
            showToast(`Antigravity CLI обновлён до v${res.currentVersion} и пропатчен!`, "success");
            refreshAgyAlerts(true);
          } else {
            updBtn.disabled = false;
            updBtn.textContent = "Обновить + пропатчить";
            showToast("Ошибка обновления CLI: " + ((res && res.error) || "unknown"), "error");
          }
        } catch (e) {
          updBtn.disabled = false;
          updBtn.textContent = "Обновить + пропатчить";
          showToast("Ошибка сети: " + e.message, "error");
        }
      };
    }
  }

  async function refreshAgyAlerts(force = false) {
    const now = Date.now();
    if (agyAlertsInFlight) return;
    if (!force && lastAgyAlertCheckAt && (now - lastAgyAlertCheckAt) < 5 * 60 * 1000) return;
    agyAlertsInFlight = true;
    lastAgyAlertCheckAt = now;
    try {
      const [accRes, verRes] = await Promise.all([
        fetch("/api/agy/accounts").then(r => r.json()).catch(() => null),
        fetch("/api/agy/version-status").then(r => r.json()).catch(() => null)
      ]);
      renderAgyAlerts(accRes && accRes.blockedSlots ? accRes.blockedSlots : [], verRes);
    } finally {
      agyAlertsInFlight = false;
    }
  }

  // =========================================================================
  // EXPOSE ON WINDOW
  // =========================================================================
  window.openQueueEditModal = openQueueEditModal;
  window.openSessionRenameModal = openSessionRenameModal;
  window.showVibeToast = showToast;
  window.setUiZoom = setUiZoom;
  window.stepZoom = stepZoom;
  window.refreshAgyAlerts = refreshAgyAlerts;

  // =========================================================================
  // OBSERVER & LIFECYCLE
  // =========================================================================

  function runEnhancements() {
    try { injectEnhancementStyles(); } catch(e) {}
    try { initGestureZoomEngine(); } catch(e) {}
    try { hookQueueItems(); } catch(e) {}
    try { hookSessionRenaming(); } catch(e) {}
    try { refactorProjectBlock(); } catch(e) {}
    try { scrubGhostDom(); } catch(e) {}
  }

  function init() {
    runEnhancements();
    setTimeout(() => { refreshAgyAlerts(true); }, 1200);
    setInterval(() => { refreshAgyAlerts(false); }, 60000);
    setInterval(runEnhancements, 400);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
