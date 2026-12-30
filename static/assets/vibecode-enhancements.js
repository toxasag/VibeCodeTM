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
        // Strictly protect voxly and GETVOXLY - NEVER match
        const lower = str.toLowerCase();
        if (lower.includes('voxly') || lower.includes('getvoxly')) {
          return false;
        }
        for (const t of cleanList) {
          const tl = t.toLowerCase();
          if (tl === 'voxly' || tl === 'getvoxly') continue;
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
              if (s.toLowerCase().includes('voxly') || s.includes('GETVOXLY')) return true;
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
        const rawLower = raw.toLowerCase();
        if (rawLower.includes('voxly') || rawLower.includes('getvoxly')) continue;
        const hasAnyTarget = cleanList.some(t => {
          const tl = t.toLowerCase();
          if (tl === 'voxly' || tl === 'getvoxly') return false;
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
    window.__vf_deepPurgeProject(['CRM-PLUS', 'crm-plus', 'c96d1e9a', '/projects/CRM-PLUS']);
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
      .vtm-toast.vtm-toast-error {
        border-color: rgba(239, 68, 68, 0.45);
        max-width: 440px;
        white-space: normal;
        line-height: 1.4;
        align-items: flex-start;
      }
      :root.dark .vtm-toast.vtm-toast-error,
      html.dark .vtm-toast.vtm-toast-error,
      .dark .vtm-toast.vtm-toast-error {
        border-color: rgba(248, 113, 113, 0.45);
      }
      .vtm-toast.vtm-toast-error svg {
        stroke: #ef4444;
        margin-top: 2px;
      }

      /* Live upload progress bar on composer attachment chip */
      .vtm-upload-chip-host {
        position: relative !important;
        overflow: hidden !important;
        padding-bottom: 18px !important;
      }
      .vtm-upload-live-meta {
        position: absolute;
        left: 8px;
        right: 8px;
        bottom: 5px;
        font-size: 10px;
        line-height: 1.1;
        font-variant-numeric: tabular-nums;
        color: #0369a1;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        pointer-events: none;
        font-weight: 600;
      }
      :root.dark .vtm-upload-live-meta,
      html.dark .vtm-upload-live-meta,
      .dark .vtm-upload-live-meta {
        color: #38bdf8;
      }
      .vtm-upload-live-bar-track {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        height: 3px;
        background: rgba(14, 165, 233, 0.18);
        overflow: hidden;
        pointer-events: none;
      }
      .vtm-upload-live-bar-fill {
        height: 100%;
        width: 0%;
        background: linear-gradient(90deg, #0ea5e9, #10b981);
        transition: width 0.2s linear;
      }
      @keyframes vtmUploadShimmer {
        0% { filter: brightness(1); }
        50% { filter: brightness(1.22); }
        100% { filter: brightness(1); }
      }
      .vtm-upload-live-bar-fill.is-saving {
        animation: vtmUploadShimmer 1s ease-in-out infinite;
      }

      /* Passive anti-laziness stub banner under finished code blocks */
      .vtm-lazy-stub-banner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        margin: 4px 0 10px;
        padding: 6px 10px;
        border-radius: 7px;
        border: 1px solid rgba(245, 158, 11, 0.4);
        background: rgba(245, 158, 11, 0.08);
        color: #92400e;
        font-size: 11.5px;
        line-height: 1.35;
      }
      :root.dark .vtm-lazy-stub-banner,
      html.dark .vtm-lazy-stub-banner,
      .dark .vtm-lazy-stub-banner {
        background: rgba(245, 158, 11, 0.12);
        color: #fcd34d;
        border-color: rgba(251, 191, 36, 0.35);
      }
      .vtm-lazy-stub-btn {
        border: 1px solid rgba(217, 119, 6, 0.45);
        background: rgba(245, 158, 11, 0.18);
        color: inherit;
        font-size: 11px;
        font-weight: 600;
        border-radius: 5px;
        padding: 3px 9px;
        cursor: pointer;
        white-space: nowrap;
      }
      .vtm-lazy-stub-btn:hover {
        background: rgba(245, 158, 11, 0.3);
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
         6. PROJECT HEADER CLEAN LABEL & AGENT / ENGINE CONTROLS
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

      .vtm-h1-controls {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        margin-left: 8px;
        vertical-align: middle;
      }
      .vtm-h1-dropdown-wrap {
        position: relative;
        display: inline-flex;
      }
      .vtm-h1-pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        height: 28px;
        border-radius: 8px;
        font-size: 12.5px;
        font-weight: 500;
        cursor: pointer;
        border: 1px solid rgba(63, 63, 70, 0.7);
        background: rgba(39, 39, 42, 0.65);
        color: #e4e4e7;
        transition: all 0.15s ease;
        user-select: none;
        white-space: nowrap;
      }
      .vtm-h1-pill:hover {
        background: rgba(63, 63, 70, 0.9);
        border-color: rgba(113, 113, 122, 0.95);
        color: #ffffff;
      }
      .vtm-h1-pill:active {
        transform: scale(0.98);
      }
      .vtm-h1-pill-icon {
        font-size: 13px;
        line-height: 1;
      }
      .vtm-h1-pill-label {
        font-weight: 500;
      }
      .vtm-h1-pill-arrow {
        color: #71717a;
        transition: transform 0.15s ease;
      }
      .vtm-h1-dropdown-wrap.open .vtm-h1-pill-arrow {
        transform: rotate(180deg);
      }
      .vtm-h1-menu {
        position: absolute;
        top: calc(100% + 6px);
        left: 0;
        min-width: 290px;
        background: rgba(24, 24, 27, 0.98);
        border: 1px solid rgba(63, 63, 70, 0.9);
        border-radius: 12px;
        box-shadow: 0 16px 36px -4px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(255, 255, 255, 0.05);
        padding: 6px;
        z-index: 9999;
        backdrop-filter: blur(16px);
        display: flex;
        flex-direction: column;
        gap: 3px;
      }
      .vtm-h1-menu-item {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        padding: 8px 10px;
        border-radius: 8px;
        cursor: pointer;
        transition: background 0.12s ease;
        color: #d4d4d8;
      }
      .vtm-h1-menu-item:hover {
        background: rgba(63, 63, 70, 0.65);
        color: #ffffff;
      }
      .vtm-h1-menu-item.active {
        background: rgba(16, 185, 129, 0.12);
        border: 1px solid rgba(16, 185, 129, 0.28);
        color: #6ee7b7;
      }
      .vtm-h1-menu-item-icon {
        font-size: 15px;
        line-height: 1.2;
        margin-top: 1px;
      }
      .vtm-h1-menu-item-content {
        display: flex;
        flex-direction: column;
        gap: 2px;
        flex: 1;
      }
      .vtm-h1-menu-item-title {
        font-size: 12.5px;
        font-weight: 600;
        line-height: 1.2;
      }
      .vtm-h1-menu-item-desc {
        font-size: 11px;
        color: #71717a;
        line-height: 1.3;
      }
      .vtm-h1-menu-item.active .vtm-h1-menu-item-desc {
        color: #34d399;
        opacity: 0.85;
      }
      .vtm-h1-menu-item-check {
        margin-left: auto;
        color: #10b981;
        font-size: 13px;
        font-weight: 700;
      }

      /* Light theme overrides */
      :root:not(.dark) .vtm-h1-pill {
        background: rgba(244, 244, 245, 0.95);
        border-color: rgba(212, 212, 216, 0.95);
        color: #27272a;
      }
      :root:not(.dark) .vtm-h1-pill:hover {
        background: #ffffff;
        border-color: #a1a1aa;
        color: #09090b;
      }
      :root:not(.dark) .vtm-h1-menu {
        background: rgba(255, 255, 255, 0.99);
        border-color: rgba(212, 212, 216, 0.95);
        box-shadow: 0 16px 36px -4px rgba(0, 0, 0, 0.15);
      }
      :root:not(.dark) .vtm-h1-menu-item {
        color: #3f3f46;
      }
      :root:not(.dark) .vtm-h1-menu-item:hover {
        background: rgba(244, 244, 245, 0.95);
        color: #09090b;
      }
      :root:not(.dark) .vtm-h1-menu-item.active {
        background: rgba(16, 185, 129, 0.1);
        color: #059669;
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
  function showToast(message, type = "success", durationMs = 3200) {
    let container = document.getElementById("vtm-toast-container");
    if (!container) {
      container = document.createElement("div");
      container.id = "vtm-toast-container";
      container.className = "vtm-toast-container";
      document.body.appendChild(container);
    }

    const toast = document.createElement("div");
    toast.className = "vtm-toast" + (type !== "success" ? " vtm-toast-error" : "");
    toast.innerHTML = type === "success" ? CHECK_SVG : ALERT_SVG;
    const textEl = document.createElement("span");
    textEl.textContent = String(message ?? "");
    toast.appendChild(textEl);
    container.appendChild(toast);

    requestAnimationFrame(() => {
      toast.classList.add("show");
    });

    setTimeout(() => {
      toast.classList.remove("show");
      setTimeout(() => toast.remove(), 250);
    }, durationMs);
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
          if (resolvedId && resolvedId !== targetSessionId && window.K && typeof window.K.renameSession === "function") {
            try { window.K.renameSession(resolvedId, newName); } catch(e) {}
          }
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
  // NODE 4: PROJECT BLOCK CONTROLS (PROJECT, AGENT SYSTEM, ENGINE)
  // =========================================================================

  const AGENT_SYSTEM_OPTIONS = [
    { id: 'auto', label: 'AI Advisor', icon: '✨', title: 'AI Advisor (Автономный)', desc: 'Авто-стратегия, подбор скиллов, динамический запуск' },
    { id: 'solo', label: 'Solo', icon: '⚡', title: 'Solo (Один агент)', desc: 'Прямое выполнение задачи одним агентом' },
    { id: 'orchestrator', label: 'Orchestrator', icon: '🎭', title: 'Orchestrator (Архитектор + Воркеры)', desc: 'Планировщик строит план, воркеры пишут код' },
    { id: 'swarm', label: 'Swarm', icon: '🐝', title: 'Swarm (Рой агентов)', desc: 'Параллельный рой агентов на одной задаче' },
    { id: 'fusion', label: 'Fusion', icon: '🔮', title: 'Fusion (Параллельный синтез)', desc: 'Синтез решений нескольких независимых моделей' }
  ];

  const ENGINE_OPTIONS = [
    { id: 'antigravity-cli', label: 'Antigravity CLI', icon: '🤖', title: 'Antigravity CLI (Google Gemini)', desc: 'Gemini 3.8 Pro/Flash · Ротация Google-аккаунтов' },
    { id: 'claude-code', label: 'Claude Code', icon: '🟣', title: 'Claude Code (Anthropic)', desc: 'Claude 3.5 Sonnet / 3.7 с инструментами' },
    { id: 'codex', label: 'Codex / OpenAI', icon: '🟢', title: 'Codex (OpenAI)', desc: 'GPT-4o, o1, o3-mini' },
    { id: 'api', label: 'Direct API', icon: '⚡', title: 'Direct API', desc: 'Прямые запросы к LLM без CLI' }
  ];

  function getCurrentMode() {
    if (window.__vf_activeMode) return window.__vf_activeMode;
    const toolbarMenus = document.querySelectorAll('[data-toolbar-menu]');
    for (const menu of toolbarMenus) {
      const btn = menu.querySelector('button');
      if (!btn) continue;
      const key = Object.keys(btn).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
      if (!key) continue;
      let fiber = btn[key];
      while (fiber) {
        if (fiber.memoizedProps && Array.isArray(fiber.memoizedProps.options)) {
          const hasModes = fiber.memoizedProps.options.some(o => o.value === 'solo' || o.value === 'orchestrator' || o.value === 'swarm');
          if (hasModes) {
            return fiber.memoizedProps.value || 'auto';
          }
        }
        fiber = fiber.return;
      }
    }
    if (document.body.textContent.includes('Авто начнёт с:')) return 'auto';
    return 'auto';
  }

  function getCurrentEngine() {
    if (window.__vf_activeEngine) return window.__vf_activeEngine;
    const stored = localStorage.getItem('vtm_preferred_engine');
    if (stored) return stored;
    const engineBtn = document.querySelector('[aria-label="Движок"], [aria-label="session.engine"]');
    if (engineBtn) {
      const txt = engineBtn.textContent.trim();
      if (txt) {
        if (txt.toLowerCase().includes('antigravity')) return 'antigravity-cli';
        if (txt.toLowerCase().includes('claude')) return 'claude-code';
        if (txt.toLowerCase().includes('codex') || txt.toLowerCase().includes('openai')) return 'codex';
        if (txt.toLowerCase().includes('api')) return 'api';
        return txt;
      }
    }
    return 'antigravity-cli';
  }

  function setNativeMode(modeId) {
    window.__vf_activeMode = modeId;
    let updated = false;

    // Direct React Fiber setter
    const toolbarMenus = document.querySelectorAll('[data-toolbar-menu]');
    for (const menu of toolbarMenus) {
      const btn = menu.querySelector('button');
      if (!btn) continue;
      const key = Object.keys(btn).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
      if (!key) continue;
      let fiber = btn[key];
      while (fiber) {
        if (fiber.memoizedProps && typeof fiber.memoizedProps.onChange === 'function' && Array.isArray(fiber.memoizedProps.options)) {
          const hasModes = fiber.memoizedProps.options.some(o => o.value === 'solo' || o.value === 'orchestrator' || o.value === 'swarm');
          if (hasModes) {
            console.log('[VibeCode] Found mode onChange on fiber! Switching to:', modeId);
            fiber.memoizedProps.onChange(modeId);
            updated = true;
            break;
          }
        }
        fiber = fiber.return;
      }
      if (updated) break;
    }

    // Fallback: DOM click
    if (!updated) {
      for (const menu of toolbarMenus) {
        const btn = menu.querySelector('button');
        if (!btn) continue;
        const aria = btn.getAttribute('aria-label') || '';
        if (aria.includes('Режим') || aria.includes('mode') || btn.querySelector('svg')) {
          btn.click();
          setTimeout(() => {
            const menuItems = document.querySelectorAll('div[role="menu"] button, div[role="listbox"] button');
            for (const item of menuItems) {
              const text = item.textContent.toLowerCase();
              if ((modeId === 'solo' && text.includes('solo')) ||
                  (modeId === 'orchestrator' && text.includes('orchestrator')) ||
                  (modeId === 'swarm' && text.includes('swarm')) ||
                  (modeId === 'fusion' && text.includes('fusion')) ||
                  (modeId === 'auto' && (text.includes('auto') || text.includes('advisor')))) {
                item.click();
                return;
              }
            }
            btn.click();
          }, 60);
          break;
        }
      }
    }

    updateH1ControlsUI();
    closeH1Menus();
    const opt = AGENT_SYSTEM_OPTIONS.find(o => o.id === modeId);
    showToast('Агентная система: ' + (opt ? opt.title : modeId), 'success');
  }

  function setNativeEngine(engineId) {
    window.__vf_activeEngine = engineId;
    localStorage.setItem('vtm_preferred_engine', engineId);

    const nativeEngineBtn = document.querySelector('[aria-label="Движок"], [aria-label="session.engine"]');
    if (nativeEngineBtn) {
      const key = Object.keys(nativeEngineBtn).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
      if (key) {
        let fiber = nativeEngineBtn[key];
        while (fiber) {
          if (fiber.memoizedProps && typeof fiber.memoizedProps.onPick === 'function') {
            console.log('[VibeCode] Calling onPick on engine fiber:', engineId);
            fiber.memoizedProps.onPick(engineId);
            break;
          }
          fiber = fiber.return;
        }
      }
    }

    updateH1ControlsUI();
    closeH1Menus();
    const opt = ENGINE_OPTIONS.find(o => o.id === engineId);
    showToast('Движок: ' + (opt ? opt.title : engineId), 'success');
  }

  function closeH1Menus() {
    document.querySelectorAll('.vtm-h1-menu').forEach(m => { m.style.display = 'none'; });
    document.querySelectorAll('.vtm-h1-dropdown-wrap').forEach(w => { w.classList.remove('open'); });
  }

  function updateH1ControlsUI() {
    const curMode = getCurrentMode();
    const curEngine = getCurrentEngine();

    const agentPill = document.getElementById('vtm-h1-agent-pill');
    if (agentPill) {
      const opt = AGENT_SYSTEM_OPTIONS.find(o => o.id === curMode) || AGENT_SYSTEM_OPTIONS[0];
      const iconSpan = agentPill.querySelector('.vtm-h1-pill-icon');
      const labelSpan = agentPill.querySelector('.vtm-h1-pill-label');
      if (iconSpan) iconSpan.textContent = opt.icon;
      if (labelSpan) labelSpan.textContent = opt.label;
    }

    const agentMenu = document.getElementById('vtm-h1-agent-menu');
    if (agentMenu) {
      agentMenu.querySelectorAll('.vtm-h1-menu-item').forEach(el => {
        if (el.dataset.mode === curMode) {
          el.classList.add('active');
          if (!el.querySelector('.vtm-h1-menu-item-check')) {
            const check = document.createElement('span');
            check.className = 'vtm-h1-menu-item-check';
            check.textContent = '✓';
            el.appendChild(check);
          }
        } else {
          el.classList.remove('active');
          const check = el.querySelector('.vtm-h1-menu-item-check');
          if (check) check.remove();
        }
      });
    }

    const enginePill = document.getElementById('vtm-h1-engine-pill');
    if (enginePill) {
      const opt = ENGINE_OPTIONS.find(o => o.id === curEngine || curEngine.includes(o.id.replace('-cli', ''))) || ENGINE_OPTIONS[0];
      const iconSpan = enginePill.querySelector('.vtm-h1-pill-icon');
      const labelSpan = enginePill.querySelector('.vtm-h1-pill-label');
      if (iconSpan) iconSpan.textContent = opt.icon;
      if (labelSpan) labelSpan.textContent = opt.label;
    }

    const engineMenu = document.getElementById('vtm-h1-engine-menu');
    if (engineMenu) {
      engineMenu.querySelectorAll('.vtm-h1-menu-item').forEach(el => {
        if (el.dataset.engine === curEngine || curEngine.includes(el.dataset.engine.replace('-cli', ''))) {
          el.classList.add('active');
          if (!el.querySelector('.vtm-h1-menu-item-check')) {
            const check = document.createElement('span');
            check.className = 'vtm-h1-menu-item-check';
            check.textContent = '✓';
            el.appendChild(check);
          }
        } else {
          el.classList.remove('active');
          const check = el.querySelector('.vtm-h1-menu-item-check');
          if (check) check.remove();
        }
      });
    }
  }

  function refactorProjectBlock() {
    const headings = document.querySelectorAll("h1.flex.flex-wrap, h1");
    headings.forEach(h1 => {
      const text = h1.textContent || "";
      const projectMenu = h1.querySelector('[aria-label*="проекта" i], [aria-label*="project" i], [data-headline-menu]');
      const isNewSessionHeading = text.includes("Ещё сессия") || text.includes("Новая сессия") || text.includes("Проект:") || !!projectMenu;

      if (!isNewSessionHeading) return;

      for (let i = 0; i < h1.childNodes.length; i++) {
        const node = h1.childNodes[i];
        if (node.nodeType === Node.TEXT_NODE) {
          const val = node.nodeValue.trim();
          if (val === "Ещё сессия" || val === "Новая сессия") {
            const labelSpan = document.createElement("span");
            labelSpan.className = "vtm-project-clean-label";
            labelSpan.textContent = "Проект:";
            h1.replaceChild(labelSpan, node);
          } else if (val === "в" || val === "с") {
            node.nodeValue = " ";
          }
        }
      }

      const serverBadge = h1.querySelector('[aria-label="Где работать"], [aria-label*="session.where" i]');
      if (serverBadge) {
        const wrapper = serverBadge.closest("[data-headline-menu]") || serverBadge;
        if (wrapper) wrapper.style.display = "none";
      }

      // Mount or refresh the Agent System & Engine controls container
      let controls = h1.querySelector("#vtm-h1-controls");
      if (!controls) {
        controls = document.createElement("div");
        controls.id = "vtm-h1-controls";
        controls.className = "vtm-h1-controls";

        // 1. Agent System Pill
        const curMode = getCurrentMode();
        const modeOpt = AGENT_SYSTEM_OPTIONS.find(o => o.id === curMode) || AGENT_SYSTEM_OPTIONS[0];

        const agentWrap = document.createElement("div");
        agentWrap.className = "vtm-h1-dropdown-wrap";
        agentWrap.id = "vtm-h1-agent-wrap";

        const agentBtn = document.createElement("button");
        agentBtn.type = "button";
        agentBtn.className = "vtm-h1-pill";
        agentBtn.id = "vtm-h1-agent-pill";
        agentBtn.title = "Выбор агентной системы (Solo, Orchestrator, Swarm, Fusion, AI Advisor)";
        agentBtn.innerHTML = `
          <span class="vtm-h1-pill-icon">${modeOpt.icon}</span>
          <span class="vtm-h1-pill-label">${modeOpt.label}</span>
          <svg class="vtm-h1-pill-arrow" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 9 6 6 6-6"/></svg>
        `;

        const agentMenu = document.createElement("div");
        agentMenu.className = "vtm-h1-menu";
        agentMenu.id = "vtm-h1-agent-menu";
        agentMenu.style.display = "none";

        AGENT_SYSTEM_OPTIONS.forEach(opt => {
          const item = document.createElement("div");
          item.className = "vtm-h1-menu-item" + (opt.id === curMode ? " active" : "");
          item.dataset.mode = opt.id;
          item.innerHTML = `
            <span class="vtm-h1-menu-item-icon">${opt.icon}</span>
            <div class="vtm-h1-menu-item-content">
              <span class="vtm-h1-menu-item-title">${opt.title}</span>
              <span class="vtm-h1-menu-item-desc">${opt.desc}</span>
            </div>
            ${opt.id === curMode ? '<span class="vtm-h1-menu-item-check">✓</span>' : ''}
          `;
          item.addEventListener("click", (e) => {
            e.stopPropagation();
            setNativeMode(opt.id);
          });
          agentMenu.appendChild(item);
        });

        agentBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          const isOpen = agentMenu.style.display === "flex";
          closeH1Menus();
          if (!isOpen) {
            agentMenu.style.display = "flex";
            agentWrap.classList.add("open");
          }
        });

        agentWrap.appendChild(agentBtn);
        agentWrap.appendChild(agentMenu);
        controls.appendChild(agentWrap);

        // 2. Engine Pill
        const curEngine = getCurrentEngine();
        const engineOpt = ENGINE_OPTIONS.find(o => o.id === curEngine || curEngine.includes(o.id.replace('-cli', ''))) || ENGINE_OPTIONS[0];

        const engineWrap = document.createElement("div");
        engineWrap.className = "vtm-h1-dropdown-wrap";
        engineWrap.id = "vtm-h1-engine-wrap";

        const engineBtn = document.createElement("button");
        engineBtn.type = "button";
        engineBtn.className = "vtm-h1-pill";
        engineBtn.id = "vtm-h1-engine-pill";
        engineBtn.title = "Выбор движка (Antigravity CLI, Claude Code, Codex, Direct API)";
        engineBtn.innerHTML = `
          <span class="vtm-h1-pill-icon">${engineOpt.icon}</span>
          <span class="vtm-h1-pill-label">${engineOpt.label}</span>
          <svg class="vtm-h1-pill-arrow" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 9 6 6 6-6"/></svg>
        `;

        const engineMenu = document.createElement("div");
        engineMenu.className = "vtm-h1-menu";
        engineMenu.id = "vtm-h1-engine-menu";
        engineMenu.style.display = "none";

        ENGINE_OPTIONS.forEach(opt => {
          const isAct = opt.id === curEngine || curEngine.includes(opt.id.replace('-cli', ''));
          const item = document.createElement("div");
          item.className = "vtm-h1-menu-item" + (isAct ? " active" : "");
          item.dataset.engine = opt.id;
          item.innerHTML = `
            <span class="vtm-h1-menu-item-icon">${opt.icon}</span>
            <div class="vtm-h1-menu-item-content">
              <span class="vtm-h1-menu-item-title">${opt.title}</span>
              <span class="vtm-h1-menu-item-desc">${opt.desc}</span>
            </div>
            ${isAct ? '<span class="vtm-h1-menu-item-check">✓</span>' : ''}
          `;
          item.addEventListener("click", (e) => {
            e.stopPropagation();
            setNativeEngine(opt.id);
          });
          engineMenu.appendChild(item);
        });

        engineBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          const isOpen = engineMenu.style.display === "flex";
          closeH1Menus();
          if (!isOpen) {
            engineMenu.style.display = "flex";
            engineWrap.classList.add("open");
          }
        });

        engineWrap.appendChild(engineBtn);
        engineWrap.appendChild(engineMenu);
        controls.appendChild(engineWrap);

        // Append controls right after project headline menu
        const pMenu = h1.querySelector('[aria-label="Папка проекта"], [aria-label="session.project"], [aria-label*="project" i]');
        if (pMenu) {
          const projectWrapper = pMenu.closest("[data-headline-menu]") || pMenu;
          if (projectWrapper && projectWrapper.nextSibling) {
            h1.insertBefore(controls, projectWrapper.nextSibling);
          } else if (projectWrapper) {
            projectWrapper.after(controls);
          } else {
            h1.appendChild(controls);
          }
        } else {
          h1.appendChild(controls);
        }
      } else {
        // If controls already mounted, keep values in sync
        updateH1ControlsUI();
      }
    });
  }

  // Close menus on outside click or Escape
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#vtm-h1-controls")) {
      closeH1Menus();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeH1Menus();
    }
  });

  // =========================================================================
  // NODE 4.1: GUARANTEED GIT MODE SELECTION & "ПОЕХАЛИ →" LAUNCH HANDLER
  // =========================================================================

  function autoEnsureGitChoice() {
    // 1. Radio groups inside warning card
    const gitRadioGroups = document.querySelectorAll('div[role="radiogroup"]');
    gitRadioGroups.forEach(group => {
      const radios = group.querySelectorAll('button[role="radio"], button, [tabindex]');
      if (radios.length > 0) {
        const hasChecked = Array.from(radios).some(r => r.getAttribute('aria-checked') === 'true' || r.getAttribute('data-state') === 'checked');
        if (!hasChecked) {
          radios[0].click();
          try {
            const rKey = Object.keys(radios[0]).find(k => k.startsWith('__reactProps$'));
            if (rKey && radios[0][rKey] && typeof radios[0][rKey].onClick === 'function') {
              radios[0][rKey].onClick({ preventDefault: () => {}, stopPropagation: () => {} });
            }
          } catch(e) {}
        }
      }
    });

    // 2. Direct warning card buttons (Включить контроль версий / Работать без git)
    const gitCards = Array.from(document.querySelectorAll('button, div[role="radio"], div[tabindex]')).filter(el => {
      const txt = (el.textContent || '').trim();
      return txt.includes('Включить контроль версий') || txt.includes('Работать без git');
    });
    if (gitCards.length > 0) {
      const hasChecked = gitCards.some(r => r.getAttribute('aria-checked') === 'true' || r.getAttribute('data-state') === 'checked' || r.classList.contains('border-emerald-500'));
      if (!hasChecked) {
        gitCards[0].click();
        try {
          const rKey = Object.keys(gitCards[0]).find(k => k.startsWith('__reactProps$'));
          if (rKey && gitCards[0][rKey]?.onClick) gitCards[0][rKey].onClick({ preventDefault: () => {}, stopPropagation: () => {} });
        } catch(e) {}
      }
    }
  }

  function hookNewSessionGitAndSubmit() {
    autoEnsureGitChoice();

    // 2. Unblock & Guarantee «Поехали →» button
    const allButtons = Array.from(document.querySelectorAll('button'));
    const goButtons = allButtons.filter(btn => {
      if (btn.getAttribute('data-testid') === 'new-session-launch') return true;
      const t = (btn.textContent || '').trim();
      return t.includes('Поехали') || t === 'Start' || t === 'Launch';
    });

    goButtons.forEach(btn => {
      const ta = document.querySelector('textarea');
      const hasContent = (ta && ta.value.trim().length > 0) || document.querySelector('[data-attachment-status="attached"]');

      if (hasContent && btn.disabled) {
        autoEnsureGitChoice();
        btn.disabled = false;
        btn.removeAttribute('disabled');
      }

      if (btn.dataset.vfLaunchHooked) return;
      btn.dataset.vfLaunchHooked = "true";

      btn.addEventListener('click', function(e) {
        console.log('[VibeCode] «Поехали →» clicked! Validating and guaranteeing submit...');
        autoEnsureGitChoice();

        // Trigger native submit via React Fiber props
        const btnPropsKey = Object.keys(btn).find(k => k.startsWith('__reactProps$'));
        if (btnPropsKey && btn[btnPropsKey] && typeof btn[btnPropsKey].onClick === 'function') {
          try {
            btn[btnPropsKey].onClick({
              preventDefault: () => {},
              stopPropagation: () => {},
              target: btn,
              currentTarget: btn
            });
            console.log('[VibeCode] Triggered launch via btn.__reactProps.onClick');
          } catch(err) {
            console.warn('[VibeCode] Error in launch onClick:', err);
          }
        }
      }, true); // capturing phase
    });
  }

  // Delegated capture listener for «Поехали →» button anywhere in the DOM
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const txt = (btn.textContent || '').trim();
    if (txt.includes('Поехали') || txt === 'Start' || txt === 'Launch') {
      autoEnsureGitChoice();
      const btnPropsKey = Object.keys(btn).find(k => k.startsWith('__reactProps$'));
      if (btnPropsKey && btn[btnPropsKey] && typeof btn[btnPropsKey].onClick === 'function') {
        try {
          btn[btnPropsKey].onClick({
            preventDefault: () => {},
            stopPropagation: () => {},
            target: btn,
            currentTarget: btn
          });
        } catch(err) {}
      }
    }
  }, true);

  // =========================================================================
  // NODE 5: GHOST DOM SCRUBBER (Instantly cleans dead project UI artifacts)
  // =========================================================================

  function scrubGhostDom() {
    try {
      const deadTokens = ['crm-plus', '/projects/crm-plus', 'c96d1e9a'];
      const candidateElements = document.querySelectorAll('aside div.group\\/repo, nav div.group\\/repo');
      candidateElements.forEach(el => {
        const text = el.textContent || '';
        const title = el.getAttribute('title') || '';
        const combo = (text + ' ' + title).toLowerCase();
        if (combo.includes('voxly') || combo.includes('getvoxly')) return;

        if (deadTokens.some(t => combo.includes(t))) {
          el.remove();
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
        const key = `vtm_dismiss_verify_${b.slot}_${b.email || ''}_${b.blockReason || ''}`;
        if (sessionStorage.getItem(key) === "1") return;
        const isNoLicense = b.blockReason === "no_license";
        const titleText = isNoLicense
          ? `⚠️&nbsp;Нет лицензии Antigravity (Слот #${b.slot})`
          : `⚠️&nbsp;Нужна верификация Google (Слот #${b.slot})`;
        const descText = isNoLicense
          ? `<b>${escAlertHtml(b.email || b.slotName)}</b> получил отказ Google (#3501 — нет активного тира/лицензии) и пропускается ротацией. Замените аккаунт или удалите слот.`
          : `<b>${escAlertHtml(b.email || b.slotName)}</b> временно пропускается ротацией. ${b.validationUrl ? 'Откройте ссылку верификации Google и затем нажмите «Проверить сейчас».' : 'Нажмите «Проверить сейчас» для получения ссылки или переподключите слот.'}`;
        cards.push(`
          <div style="pointer-events:auto;background:rgba(15,23,42,0.96);border:1px solid #ef4444;border-left:4px solid #ef4444;border-radius:10px;padding:10px 12px;color:#f8fafc;box-shadow:0 12px 30px rgba(0,0,0,0.45);font-size:12px;line-height:1.45;">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
              <div>
                <div style="font-weight:700;color:#fca5a5;">${titleText}</div>
                <div style="color:#e2e8f0;margin-top:2px;">${descText}</div>
              </div>
              <button type="button" class="vtm-alert-dismiss" data-dismiss-key="${escAlertHtml(key)}" style="background:none;border:none;color:#94a3b8;cursor:pointer;font-size:14px;padding:0 2px;">✕</button>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">
              ${b.validationUrl ? `<a href="${escAlertHtml(b.validationUrl)}" target="_blank" rel="noopener noreferrer" style="background:#2563eb;color:#fff;text-decoration:none;border-radius:5px;padding:4px 9px;font-size:11px;font-weight:600;display:inline-flex;align-items:center;">Пройти верификацию</a>` : ''}
              <button type="button" class="vtm-alert-reauth" data-slot="${b.slot}" style="background:${isNoLicense ? '#334155' : '#ef4444'};color:#fff;border:none;border-radius:5px;padding:4px 9px;font-size:11px;font-weight:600;cursor:pointer;">${isNoLicense ? 'Заменить' : 'Переподключить'}</button>
              <button type="button" class="vtm-alert-check-slot" data-slot="${b.slot}" style="background:#1e293b;color:#cbd5e1;border:1px solid #475569;border-radius:5px;padding:4px 9px;font-size:11px;cursor:pointer;">Проверить сейчас</button>
              <button type="button" class="vtm-alert-delete-slot" data-slot="${b.slot}" data-email="${escAlertHtml(b.email || '')}" style="background:transparent;color:#fca5a5;border:1px solid rgba(239,68,68,0.5);border-radius:5px;padding:4px 9px;font-size:11px;cursor:pointer;">Удалить слот</button>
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

    box.querySelectorAll(".vtm-alert-delete-slot").forEach((btn) => {
      btn.onclick = async () => {
        const slot = parseInt(btn.dataset.slot, 10);
        const email = btn.dataset.email || `Слот #${slot}`;
        if (!confirm(`Удалить аккаунт ${email} из Слота #${slot}?`)) return;
        btn.disabled = true;
        btn.textContent = "⏳ Удаление...";
        try {
          const r = await fetch("/api/agy/delete", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ slot })
          });
          const res = await r.json();
          if (res && res.ok) {
            showToast(`Слот #${slot} (${res.email || email}) удалён.`, "success");
            refreshAgyAlerts(true);
          } else {
            btn.disabled = false;
            btn.textContent = "Удалить слот";
            showToast("Ошибка удаления: " + ((res && res.error) || "unknown"), "error");
          }
        } catch (e) {
          btn.disabled = false;
          btn.textContent = "Удалить слот";
          showToast("Ошибка удаления: " + e.message, "error");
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
  // 7. CLOUD BROWSER / EGO-STREAMING SYNC & AI CAPTURE
  // =========================================================================
  let cloudBrowserHooked = false;
  function initCloudBrowserSync() {
    if (cloudBrowserHooked) return;
    cloudBrowserHooked = true;
    initInspectorOverlayAndBridge();
  }

  function applySelectedElementToPrompt(payload) {
    const el = payload && payload.element;
    if (!el) return;
    const tag = el.tag || "элемент";
    const label = el.text ? `"${el.text.slice(0, 30)}"` : `<${tag}>`;
    showToast(`🎯 Элемент ${label} передан в чат!`, "success");
    try {
      const textarea = document.querySelector("textarea[placeholder*='очередь'], textarea[placeholder*='Что сделать'], textarea[placeholder*='Спросить'], textarea[placeholder*='промпт'], textarea");
      if (textarea) {
        const cleanHtml = (el.html || '').replace(/[\r\n\t]+/g, ' ').slice(0, 220);
        const contextText = `[Правка элемента на странице: "${payload.title || 'Страница'}" (${payload.url || ''})]\n` +
          `• Селектор: ${el.selector}\n` +
          `• HTML: ${cleanHtml}\n` +
          (el.selection ? `• Выделенный текст: "${el.selection}"\n` : '') +
          `Что сделать: `;

        const proto = window.HTMLTextAreaElement.prototype;
        const setVal = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setVal) {
          setVal.call(textarea, contextText);
        } else {
          textarea.value = contextText;
        }
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
        textarea.dispatchEvent(new Event("change", { bubbles: true }));
        textarea.focus();
        try {
          textarea.setSelectionRange(contextText.length, contextText.length);
        } catch(e) {}

        if (payload.screenshotBase64 && typeof DataTransfer !== 'undefined') {
          try {
            const b64 = payload.screenshotBase64.replace(/^data:image\/\w+;base64,/, '');
            const bin = atob(b64);
            const arr = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
            const file = new File([arr], 'element-preview.png', { type: 'image/png' });
            const dt = new DataTransfer();
            dt.items.add(file);
            const ev = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
            (textarea.closest('form') || textarea.parentElement || textarea).dispatchEvent(ev);
          } catch {}
        }
      }
    } catch(err) {}
  }

  function initInspectorOverlayAndBridge() {
    window.addEventListener("message", (e) => {
      if (!e.data || typeof e.data !== "object") return;
      if (e.data.type === "cloud_browser_captured") {
        showToast("📸 Экран зафиксирован! ИИ видит страницу: " + (e.data.title || e.data.url), "success");
        try {
          const textarea = document.querySelector("textarea[placeholder*='Что сделать'], textarea[placeholder*='Спросить'], textarea");
          if (textarea) {
            const contextText = `[Текущая страница в браузере: "${e.data.title || 'Страница'}" (${e.data.url})]\n`;
            if (!textarea.value.includes(e.data.url)) {
              textarea.value = contextText + textarea.value;
              textarea.dispatchEvent(new Event("input", { bubbles: true }));
              textarea.focus();
            }
          }
        } catch(err) {}
      } else if (e.data.type === "cloud_browser_element_selected") {
        applySelectedElementToPrompt(e.data);
      } else if (e.data.type === "vtm_inspect_state") {
        const btn = document.getElementById("vtm-native-inspect-btn");
        if (btn) {
          btn.style.background = e.data.active ? "#059669" : "#18181b";
          btn.style.color = "#ffffff";
          btn.textContent = e.data.active ? "🎯 Кликните по элементу..." : "🎯 Выбрать элемент";
        }
      }
    });

    // Floating quick bar for native preview iframes (no double browser)
    setInterval(() => {
      const iframe = document.querySelector("iframe[src*='/preview/'], iframe[src*='/live-proxy']");
      let bar = document.getElementById("vtm-native-inspect-bar");
      if (!iframe || !iframe.offsetParent) {
        if (bar) bar.style.display = "none";
        return;
      }
      if (!bar) {
        bar = document.createElement("div");
        bar.id = "vtm-native-inspect-bar";
        bar.style.cssText = "position:fixed;right:18px;bottom:18px;z-index:9999;display:flex;gap:6px;align-items:center;background:rgba(24,24,27,0.92);border:1px solid rgba(255,255,255,0.14);padding:6px 8px;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,0.3);backdrop-filter:blur(8px);";
        bar.innerHTML = `<button id="vtm-native-inspect-btn" type="button" style="background:#18181b;color:#fff;border:1px solid #3f3f46;border-radius:7px;padding:5px 10px;font-size:12px;font-weight:600;cursor:pointer;">🎯 Выбрать элемент</button><a href="/vtm-chrome-extension.zip" download style="color:#a1a1aa;font-size:11px;text-decoration:none;padding:4px 6px;border-radius:6px;border:1px solid transparent;" title="Расширение для вашего обычного Chrome">🧩 Расширение Chrome</a>`;
        document.body.appendChild(bar);
        bar.querySelector("#vtm-native-inspect-btn").onclick = () => {
          const curFrame = document.querySelector("iframe[src*='/preview/'], iframe[src*='/live-proxy']");
          if (curFrame && curFrame.contentWindow) {
            curFrame.contentWindow.postMessage({ type: "vtm_toggle_inspect" }, "*");
          }
        };
      }
      bar.style.display = "flex";
    }, 800);

    // Poll external Chrome Extension selections
    setInterval(() => {
      if (document.visibilityState !== "visible") return;
      fetch("/api/inspector/poll")
        .then(r => r.ok ? r.json() : null)
        .then(d => {
          if (d && d.ok && Array.isArray(d.items) && d.items.length > 0) {
            for (const item of d.items) applySelectedElementToPrompt(item);
          }
        })
        .catch(() => {});
    }, 2000);
  }

  initInspectorOverlayAndBridge();

  // =========================================================================
  // SETTINGS -> CONNECTION -> GEMINI API KEY POOL
  // =========================================================================
  function injectSettingsGeminiPoolTab() {
    if (!document.getElementById("vtm-gemini-pool-styles")) {
      const st = document.createElement("style");
      st.id = "vtm-gemini-pool-styles";
      st.textContent = `
        #vtm-settings-gemini-tab-btn.vtm-active {
          background: rgba(16, 185, 129, 0.14) !important;
          color: #10b981 !important;
          border: 1px solid rgba(16, 185, 129, 0.35) !important;
          font-weight: 600 !important;
        }
        #vtm-settings-gemini-panel {
          padding: 4px 2px 32px;
          color: inherit;
          max-width: 100%;
          box-sizing: border-box;
        }
        .vtm-gpool-box {
          padding: 12px 14px;
          border-radius: 10px;
          border: 1px solid rgba(128, 128, 128, 0.22);
          background: rgba(128, 128, 128, 0.05);
          margin-bottom: 12px;
        }
        .vtm-gpool-btn {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          height: 30px;
          padding: 0 11px;
          border-radius: 7px;
          font-size: 12px;
          font-weight: 500;
          border: 1px solid rgba(128, 128, 128, 0.28);
          background: rgba(128, 128, 128, 0.08);
          color: inherit;
          cursor: pointer;
          white-space: nowrap;
        }
        .vtm-gpool-btn:hover { background: rgba(128, 128, 128, 0.16); }
        .vtm-gpool-btn:disabled { opacity: 0.55; cursor: not-allowed; }
        .vtm-gpool-btn-primary {
          border-color: rgba(16, 185, 129, 0.45);
          color: #10b981;
          background: rgba(16, 185, 129, 0.12);
          font-weight: 600;
        }
        .vtm-gpool-btn-primary:hover { background: rgba(16, 185, 129, 0.22); }
        .vtm-gpool-btn-danger {
          border-color: rgba(239, 68, 68, 0.45);
          color: #ef4444;
          background: rgba(239, 68, 68, 0.08);
        }
        .vtm-gpool-btn-danger:hover { background: rgba(239, 68, 68, 0.16); }
        .vtm-gpool-input, .vtm-gpool-select {
          width: 100%;
          box-sizing: border-box;
          border-radius: 8px;
          border: 1px solid rgba(128, 128, 128, 0.28);
          background: rgba(0, 0, 0, 0.18);
          color: inherit;
          padding: 8px 10px;
          font-size: 12px;
          font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        }
        .vtm-gpool-card {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 10px;
          padding: 10px 12px;
          border-radius: 9px;
          border: 1px solid rgba(128, 128, 128, 0.22);
          background: rgba(128, 128, 128, 0.04);
          margin-bottom: 8px;
        }
        .vtm-gpool-badge {
          display: inline-flex;
          align-items: center;
          padding: 1px 7px;
          border-radius: 999px;
          font-size: 11px;
          font-weight: 600;
          border: 1px solid rgba(128, 128, 128, 0.3);
        }
        .vtm-gpool-badge--ok { color: #10b981; border-color: rgba(16, 185, 129, 0.4); background: rgba(16, 185, 129, 0.08); }
        .vtm-gpool-badge--warn { color: #f59e0b; border-color: rgba(245, 158, 11, 0.45); background: rgba(245, 158, 11, 0.08); }
        .vtm-gpool-badge--off { opacity: 0.65; }
      `;
      document.head.appendChild(st);
    }

    const allBtns = Array.from(document.querySelectorAll("aside button, nav button, .max-w-5xl button, main button"));
    const anchorBtn = allBtns.find(b => {
      if (b.id === "vtm-settings-gemini-tab-btn" || b.id === "vtm-settings-projects-tab-btn") return false;
      const t = (b.textContent || "").trim();
      return t === "Интеграции" || t === "Integrations";
    }) || allBtns.find(b => {
      if (b.id === "vtm-settings-gemini-tab-btn" || b.id === "vtm-settings-projects-tab-btn") return false;
      return (b.textContent || "").trim() === "GitHub";
    });
    if (!anchorBtn || !anchorBtn.parentElement) return;

    const navContainer = anchorBtn.parentElement;
    let sidebarRoot = navContainer;
    let contentPane = null;
    for (let i = 0; i < 6 && sidebarRoot && sidebarRoot.parentElement; i++) {
      const parent = sidebarRoot.parentElement;
      const children = Array.from(parent.children).filter(
        el => el.nodeType === 1 && el.tagName !== "STYLE" &&
              el.id !== "vtm-settings-projects-panel" && el.id !== "vtm-settings-gemini-panel"
      );
      if (children.length >= 2) {
        const other = children.find(el => el !== sidebarRoot && el.getBoundingClientRect().width > 240);
        if (other) {
          contentPane = other;
          break;
        }
      }
      sidebarRoot = parent;
    }
    if (!contentPane) return;

    const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));
    const fmtAgo = (sec) => {
      if (!sec) return "не использовался";
      const diff = Math.max(0, Math.floor(Date.now() / 1000) - Number(sec));
      if (diff < 60) return `${diff}с назад`;
      if (diff < 3600) return `${Math.floor(diff / 60)}м назад`;
      return new Date(Number(sec) * 1000).toLocaleString("ru-RU", { day:"2-digit", month:"2-digit", hour:"2-digit", minute:"2-digit" });
    };

    async function apiCall(url, payload) {
      const res = await fetch(url, {
        method: payload ? "POST" : "GET",
        headers: payload ? { "Content-Type": "application/json" } : undefined,
        body: payload ? JSON.stringify(payload) : undefined
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      return data;
    }

    async function renderGeminiPoolPanel(panel) {
      if (!panel) return;
      if (!panel.dataset.loadedOnce) {
        panel.innerHTML = `<div style="font-size:13px;opacity:0.7;padding:12px 0;">Загрузка пула ключей GEMINI_API_KEY...</div>`;
      }

      try {
        const data = await apiCall("/api/config/gemini-keys");
        panel.dataset.loadedOnce = "1";

        const binBadge = data.binaryInstalled
          ? `<span class="vtm-gpool-badge vtm-gpool-badge--ok">gemini-api ${esc(data.binaryVersion || "v0.5.1")}</span>`
          : `<span class="vtm-gpool-badge vtm-gpool-badge--warn">CLI не установлен</span>`;

        const envWarning = data.hasEnvOverride ? `
          <div class="vtm-gpool-box" style="border-color:rgba(245,158,11,0.45);background:rgba(245,158,11,0.08);display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
            <div style="font-size:12px;line-height:1.45;">
              ⚠️ В <code>/etc/vibecodetm-server.env</code> задан одиночный <code>GEMINI_API_KEY</code> — он перекрывает ротацию пула.
            </div>
            <button type="button" class="vtm-gpool-btn vtm-gpool-btn-danger" data-action="clear-env">Убрать из env</button>
          </div>` : "";

        const keysHtml = (data.keys && data.keys.length > 0)
          ? data.keys.map((k, idx) => {
              let badge = `<span class="vtm-gpool-badge vtm-gpool-badge--ok">Активен</span>`;
              if (!k.enabled) {
                badge = `<span class="vtm-gpool-badge vtm-gpool-badge--off">Отключён</span>`;
              } else if (k.cooldownLeftSec > 0) {
                badge = `<span class="vtm-gpool-badge vtm-gpool-badge--warn">Cooldown ${k.cooldownLeftSec}с</span>`;
              }
              const isNext = data.strategy === "round_robin" && (idx === (data.activeIndex % data.keys.length));
              return `
                <div class="vtm-gpool-card">
                  <div style="min-width:200px;flex:1;">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <strong style="font-size:13px;">${esc(k.label)}</strong>
                      <code style="font-size:11px;opacity:0.8;">${esc(k.maskedKey)}</code>
                      ${badge}
                      ${isNext && k.enabled ? `<span class="vtm-gpool-badge" style="color:#38bdf8;border-color:rgba(56,189,248,0.4);">Следующий</span>` : ""}
                    </div>
                    <div style="font-size:11px;opacity:0.68;margin-top:4px;display:flex;gap:10px;flex-wrap:wrap;">
                      <span>OK: ${Number(k.successCount || 0)}</span>
                      <span>Ошибок: ${Number(k.errorCount || 0)}</span>
                      <span>Исп.: ${esc(fmtAgo(k.lastUsedAt))}</span>
                    </div>
                    ${k.lastError ? `<div style="font-size:11px;color:#f87171;margin-top:4px;word-break:break-word;">${esc(k.lastError)}</div>` : ""}
                  </div>
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <button type="button" class="vtm-gpool-btn" data-act="test" data-id="${esc(k.id)}">Проверить</button>
                    <button type="button" class="vtm-gpool-btn" data-act="rename" data-id="${esc(k.id)}" data-label="${esc(k.label)}">Имя</button>
                    <button type="button" class="vtm-gpool-btn" data-act="toggle" data-id="${esc(k.id)}" data-enabled="${k.enabled ? "1" : "0"}">${k.enabled ? "Выкл" : "Вкл"}</button>
                    ${k.cooldownLeftSec > 0 ? `<button type="button" class="vtm-gpool-btn" data-act="reset" data-id="${esc(k.id)}">Сброс</button>` : ""}
                    <button type="button" class="vtm-gpool-btn vtm-gpool-btn-danger" data-act="delete" data-id="${esc(k.id)}" data-label="${esc(k.label)}">Удалить</button>
                  </div>
                </div>`;
            }).join("")
          : `<div style="font-size:13px;opacity:0.68;padding:8px 0;">Ключей в пуле пока нет. Добавьте хотя бы один ключ Google AI Studio ниже — <code>gemini-api</code> начнёт использовать его сразу.</div>`;

        panel.innerHTML = `
          <div style="display:flex;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
            <div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <h2 style="font-size:18px;font-weight:600;margin:0;">Пул ключей GEMINI_API_KEY</h2>
                ${binBadge}
              </div>
              <p style="font-size:12px;opacity:0.72;margin:4px 0 0;">
                Автоматическая ротация ключей при 429/квотах для <code>gemini-api</code> (медиа, TTS, транскрибация, PDF, Deep Research).
                Активно: <b>${Number(data.activeCount || 0)}</b> из <b>${Number(data.totalCount || 0)}</b>.
              </p>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <button type="button" class="vtm-gpool-btn" data-action="test-all" ${data.totalCount ? "" : "disabled"}>Проверить все</button>
              <button type="button" class="vtm-gpool-btn" data-action="refresh">Обновить</button>
            </div>
          </div>

          ${envWarning}

          <div class="vtm-gpool-box">
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
              <div>
                <div style="font-size:13px;font-weight:600;">Стратегия ротации</div>
                <div style="font-size:11px;opacity:0.68;margin-top:2px;">
                  <b>Round-Robin</b> распределяет нагрузку по очереди; <b>Failover</b> держит основной ключ до ошибки 429/авторизации.
                </div>
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <select id="vtm-gpool-strategy" class="vtm-gpool-select" style="width:auto;min-width:190px;height:30px;padding:0 10px;">
                  <option value="round_robin" ${data.strategy === "round_robin" ? "selected" : ""}>Round-Robin (по очереди)</option>
                  <option value="failover" ${data.strategy === "failover" ? "selected" : ""}>Failover (до 429 / ошибки)</option>
                </select>
                <button type="button" class="vtm-gpool-btn" data-action="reset-all">Сбросить cooldown</button>
              </div>
            </div>
          </div>

          <div class="vtm-gpool-box">
            <div style="font-size:13px;font-weight:600;margin-bottom:6px;">Добавить ключи в пул</div>
            <textarea id="vtm-gpool-keys-input" class="vtm-gpool-input" rows="3" placeholder="Вставьте один или несколько ключей (по одному на строку):&#10;AIzaSy...&#10;Проект 1: AIzaSy...&#10;GEMINI_API_KEY=AIzaSy..."></textarea>
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:8px;">
              <span style="font-size:11px;opacity:0.68;">Ключи сохраняются в <code>~/.config/gemini-api/keys_pool.json</code> (права 600) и действуют сразу без перезапуска сессий.</span>
              <button type="button" class="vtm-gpool-btn vtm-gpool-btn-primary" data-action="add-keys">+ Добавить в пул</button>
            </div>
          </div>

          <div id="vtm-gpool-status" style="font-size:12px;margin-bottom:8px;min-height:16px;"></div>

          <div>
            <div style="font-size:12px;font-weight:600;text-transform:uppercase;opacity:0.65;margin-bottom:8px;">Список ключей (${Number(data.totalCount || 0)})</div>
            ${keysHtml}
          </div>
        `;

        const statusEl = panel.querySelector("#vtm-gpool-status");
        const setMsg = (msg, isErr = false) => {
          if (statusEl) statusEl.innerHTML = `<span style="color:${isErr ? "#f87171" : "#10b981"};">${esc(msg)}</span>`;
        };

        panel.querySelector("[data-action=refresh]")?.addEventListener("click", () => renderGeminiPoolPanel(panel));

        panel.querySelector("#vtm-gpool-strategy")?.addEventListener("change", async (e) => {
          try {
            await apiCall("/api/config/gemini-keys", { action: "set_strategy", strategy: e.target.value });
            showToast("Стратегия ротации обновлена");
            await renderGeminiPoolPanel(panel);
          } catch (err) {
            setMsg(err.message, true);
          }
        });

        panel.querySelector("[data-action=reset-all]")?.addEventListener("click", async () => {
          try {
            await apiCall("/api/config/gemini-keys", { action: "reset_cooldown", all: true });
            showToast("Cooldown сброшен для всех ключей");
            await renderGeminiPoolPanel(panel);
          } catch (err) {
            setMsg(err.message, true);
          }
        });

        panel.querySelector("[data-action=clear-env]")?.addEventListener("click", async () => {
          try {
            await apiCall("/api/config/gemini-keys", { action: "clear_env_override" });
            showToast("Одиночный GEMINI_API_KEY удалён из env");
            await renderGeminiPoolPanel(panel);
          } catch (err) {
            setMsg(err.message, true);
          }
        });

        panel.querySelector("[data-action=add-keys]")?.addEventListener("click", async () => {
          const ta = panel.querySelector("#vtm-gpool-keys-input");
          const rawKeys = ta ? ta.value.trim() : "";
          if (!rawKeys) {
            setMsg("Вставьте хотя бы один ключ GEMINI_API_KEY", true);
            return;
          }
          try {
            const res = await apiCall("/api/config/gemini-keys", { action: "add", rawKeys });
            showToast(`Добавлено: ${res.added}${res.skipped ? `, пропущено дублей: ${res.skipped}` : ""}`);
            await renderGeminiPoolPanel(panel);
          } catch (err) {
            setMsg(err.message, true);
          }
        });

        panel.querySelector("[data-action=test-all]")?.addEventListener("click", async (ev) => {
          const btn = ev.currentTarget;
          btn.disabled = true;
          btn.textContent = "Проверка...";
          try {
            const res = await apiCall("/api/config/gemini-keys/test", { all: true });
            const okCnt = (res.results || []).filter(r => r.valid).length;
            showToast(`Проверено: ${okCnt}/${(res.results || []).length} рабочих`);
            await renderGeminiPoolPanel(panel);
          } catch (err) {
            btn.disabled = false;
            btn.textContent = "Проверить все";
            setMsg(err.message, true);
          }
        });

        panel.querySelectorAll("[data-act]").forEach(btn => {
          btn.addEventListener("click", async () => {
            const act = btn.dataset.act;
            const id = btn.dataset.id;
            try {
              if (act === "test") {
                btn.disabled = true;
                btn.textContent = "...";
                const res = await apiCall("/api/config/gemini-keys/test", { id });
                const r0 = (res.results || [])[0];
                if (r0 && r0.valid) showToast("Ключ работает" + (r0.sampleModel ? ` (${r0.sampleModel})` : ""));
                else showToast((r0 && r0.error) || "Ключ не прошёл проверку", "error");
                await renderGeminiPoolPanel(panel);
              } else if (act === "toggle") {
                await apiCall("/api/config/gemini-keys", { action: "toggle", id, enabled: btn.dataset.enabled !== "1" });
                await renderGeminiPoolPanel(panel);
              } else if (act === "reset") {
                await apiCall("/api/config/gemini-keys", { action: "reset_cooldown", id });
                await renderGeminiPoolPanel(panel);
              } else if (act === "rename") {
                const nextLabel = window.prompt("Новое название ключа:", btn.dataset.label || "");
                if (nextLabel && nextLabel.trim()) {
                  await apiCall("/api/config/gemini-keys", { action: "rename", id, label: nextLabel.trim() });
                  await renderGeminiPoolPanel(panel);
                }
              } else if (act === "delete") {
                if (window.confirm(`Удалить ключ «${btn.dataset.label || id}» из пула?`)) {
                  await apiCall("/api/config/gemini-keys", { action: "delete", id });
                  showToast("Ключ удалён");
                  await renderGeminiPoolPanel(panel);
                }
              }
            } catch (err) {
              setMsg(err.message, true);
            }
          });
        });
      } catch (err) {
        panel.innerHTML = `<div style="color:#ef4444;font-size:13px;">Не удалось загрузить пул ключей: ${esc(err.message)}</div>`;
      }
    }

    let gemBtn = document.getElementById("vtm-settings-gemini-tab-btn");
    if (!gemBtn) {
      gemBtn = anchorBtn.cloneNode(true);
      gemBtn.id = "vtm-settings-gemini-tab-btn";
      gemBtn.textContent = "Gemini API";
      gemBtn.className = (anchorBtn.className || "").replace(/bg-[^\s]+|text-emerald[^\s]+|border-emerald[^\s]+|font-semibold|vtm-active/g, "");
      if (anchorBtn.nextSibling) {
        navContainer.insertBefore(gemBtn, anchorBtn.nextSibling);
      } else {
        navContainer.appendChild(gemBtn);
      }

      gemBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();

        const projBtn = document.getElementById("vtm-settings-projects-tab-btn");
        if (projBtn) projBtn.classList.remove("vtm-active");
        const projPanel = document.getElementById("vtm-settings-projects-panel");
        if (projPanel) projPanel.style.display = "none";

        gemBtn.classList.add("vtm-active");

        let panel = document.getElementById("vtm-settings-gemini-panel");
        if (!panel) {
          panel = document.createElement("div");
          panel.id = "vtm-settings-gemini-panel";
          panel.className = contentPane.className || "";
          contentPane.parentElement.insertBefore(panel, contentPane.nextSibling);
        }
        contentPane.style.display = "none";
        panel.style.display = "";
        renderGeminiPoolPanel(panel);
      });

      if (!sidebarRoot.dataset.vtmGeminiListener) {
        sidebarRoot.dataset.vtmGeminiListener = "1";
        sidebarRoot.addEventListener("click", (ev) => {
          const btn = ev.target && ev.target.closest ? ev.target.closest("button") : null;
          if (!btn || btn.id === "vtm-settings-gemini-tab-btn") return;
          const gBtn = document.getElementById("vtm-settings-gemini-tab-btn");
          if (gBtn) gBtn.classList.remove("vtm-active");
          const gPanel = document.getElementById("vtm-settings-gemini-panel");
          if (gPanel) gPanel.style.display = "none";
          if (btn.id !== "vtm-settings-projects-tab-btn" && contentPane) {
            contentPane.style.display = "";
          }
        }, true);
      }
    }
  }

  // =========================================================================
  // COMPOSER ATTACHMENT GUARD (SIZE <= 500 MB, LIVE PROGRESS BAR, 30 MIN)
  // =========================================================================
  const MAX_COMPOSER_FILE_MB = 500;
  const MAX_COMPOSER_FILE_BYTES = MAX_COMPOSER_FILE_MB * 1024 * 1024;
  const COMPOSER_UPLOAD_TIMEOUT_MS = 30 * 60 * 1000;
  const MACOS_BUNDLE_RE = /\.(app|bundle|framework|xcodeproj|xcworkspace|kext|plugin)$/i;
  const UPLOADING_LABEL_RE = /(загрузка|uploading)/i;

  function formatFileSizeMb(bytes) {
    return (bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "");
  }

  function formatSpeedHuman(bps) {
    if (!Number.isFinite(bps) || bps <= 0) return "—";
    if (bps < 1024) return `${Math.round(bps)} Б/с`;
    if (bps < 1024 * 1024) return `${Math.round(bps / 1024)} КБ/с`;
    return `${(bps / (1024 * 1024)).toFixed(1)} МБ/с`;
  }

  function formatEtaHuman(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return "";
    if (sec < 60) return `~${Math.max(1, Math.round(sec))}с`;
    if (sec < 3600) {
      const m = Math.floor(sec / 60);
      const s = Math.round(sec % 60);
      return s > 0 ? `~${m}м ${s}с` : `~${m}м`;
    }
    const h = Math.floor(sec / 3600);
    const m = Math.round((sec % 3600) / 60);
    return `~${h}ч ${m}м`;
  }

  function updateRollingSpeed(tracker, loaded, total) {
    const now = Date.now();
    tracker.loaded = loaded;
    if (total > 0) tracker.total = total;
    tracker.samples.push({ t: now, b: loaded });
    const cutoff = now - 4000;
    while (tracker.samples.length > 2 && tracker.samples[0].t < cutoff) {
      tracker.samples.shift();
    }
    const first = tracker.samples[0];
    const dt = (now - first.t) / 1000;
    const db = loaded - first.b;
    if (dt >= 0.25 && db >= 0) {
      tracker.speedBps = db / dt;
    } else if (now - tracker.startedAt >= 500) {
      tracker.speedBps = loaded / ((now - tracker.startedAt) / 1000);
    }
    const denom = tracker.total > 0 ? tracker.total : 1;
    tracker.pct = Math.max(0, Math.min(100, (loaded / denom) * 100));
    tracker.saving = tracker.total > 0 && loaded >= tracker.total;
    if (!tracker.saving && tracker.speedBps > 0 && tracker.total > loaded) {
      tracker.etaSec = (tracker.total - loaded) / tracker.speedBps;
    } else {
      tracker.etaSec = null;
    }
  }

  function findUploadChipHost(el) {
    let cur = el;
    for (let depth = 0; depth < 5 && cur && cur !== document.body; depth++) {
      const rect = cur.getBoundingClientRect ? cur.getBoundingClientRect() : null;
      const hasRemoveBtn = cur.querySelector && cur.querySelector('button[aria-label*="Убрать"], button[title*="Убрать"], button[aria-label*="Remove"], button[title*="Remove"]');
      if (hasRemoveBtn && rect && rect.height >= 24 && rect.height <= 140 && rect.width >= 90 && rect.width <= 600) {
        return cur;
      }
      cur = cur.parentElement;
    }
    cur = el.parentElement;
    for (let depth = 0; depth < 3 && cur && cur !== document.body; depth++) {
      const rect = cur.getBoundingClientRect ? cur.getBoundingClientRect() : null;
      if (rect && rect.height >= 28 && rect.height <= 110 && rect.width >= 100 && rect.width <= 520) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function formatTrackerStatus(tracker) {
    if (!tracker) return "";
    if (tracker.saving) return "99% · сохранение на сервере…";
    const pctStr = `${Math.round(tracker.pct)}%`;
    const sizeStr = tracker.total > 0
      ? `${formatFileSizeMb(tracker.loaded)} / ${formatFileSizeMb(tracker.total)} МБ`
      : `${formatFileSizeMb(tracker.loaded)} МБ`;
    const speedStr = tracker.speedBps > 0 ? formatSpeedHuman(tracker.speedBps) : "";
    const etaStr = tracker.etaSec ? formatEtaHuman(tracker.etaSec) : "";
    return [pctStr, sizeStr, speedStr, etaStr].filter(Boolean).join(" · ");
  }

  function syncUploadChipProgressUI() {
    const active = Array.isArray(window.__vtmActiveUploads) ? window.__vtmActiveUploads : [];
    const seenHosts = new Set();

    if (active.length > 0) {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const val = node.nodeValue || "";
        if (!val || val.length > 60 || !UPLOADING_LABEL_RE.test(val)) continue;
        const parent = node.parentElement;
        if (!parent || parent.closest(".vtm-upload-live-meta, #vtm-project-upload-modal, textarea, input, script, style")) continue;
        const host = findUploadChipHost(parent);
        if (!host || seenHosts.has(host)) continue;
        seenHosts.add(host);

        const hostText = (host.textContent || "").toLowerCase();
        let tracker = active.find((t) => t.names.some((n) => n && hostText.includes(n.slice(0, 14).toLowerCase())));
        if (!tracker) tracker = active[0];

        host.classList.add("vtm-upload-chip-host");
        let meta = host.querySelector(":scope > .vtm-upload-live-meta");
        if (!meta) {
          meta = document.createElement("div");
          meta.className = "vtm-upload-live-meta";
          host.appendChild(meta);
        }
        let track = host.querySelector(":scope > .vtm-upload-live-bar-track");
        let fill;
        if (!track) {
          track = document.createElement("div");
          track.className = "vtm-upload-live-bar-track";
          fill = document.createElement("div");
          fill.className = "vtm-upload-live-bar-fill";
          track.appendChild(fill);
          host.appendChild(track);
        } else {
          fill = track.querySelector(".vtm-upload-live-bar-fill");
        }
        meta.textContent = formatTrackerStatus(tracker);
        if (fill) {
          fill.style.width = `${tracker.saving ? 99 : Math.max(2, tracker.pct)}%`;
          fill.classList.toggle("is-saving", Boolean(tracker.saving));
        }
      }
    }

    document.querySelectorAll(".vtm-upload-chip-host").forEach((host) => {
      const stillUploading = seenHosts.has(host) && active.length > 0 && UPLOADING_LABEL_RE.test(host.textContent || "");
      if (!stillUploading) {
        host.classList.remove("vtm-upload-chip-host");
        const meta = host.querySelector(":scope > .vtm-upload-live-meta");
        if (meta) meta.remove();
        const track = host.querySelector(":scope > .vtm-upload-live-bar-track");
        if (track) track.remove();
      }
    });
  }

  function getInvalidFileReason(file) {
    if (!file) return null;
    const name = String(file.name || "файл");
    if (MACOS_BUNDLE_RE.test(name)) {
      return `«${name}» — это папка/пакет macOS (.app). Браузер не умеет отправлять директории: сожмите нужные файлы в .zip (до ${MAX_COMPOSER_FILE_MB} МБ) или передайте путь локально.`;
    }
    const size = typeof file.size === "number" ? file.size : 0;
    if (size === 0) {
      return `«${name}» пустой (0 Б) или является папкой — отправка невозможна.`;
    }
    if (size > MAX_COMPOSER_FILE_BYTES) {
      return `«${name}» (${formatFileSizeMb(size)} МБ) больше лимита сервера ${MAX_COMPOSER_FILE_MB} МБ.`;
    }
    return null;
  }

  function isZipProjectUploadTarget(el) {
    if (!el) return false;
    if (el.closest && el.closest("aside, #vf-zip-dropzone, #vtm-project-upload-modal")) return true;
    const id = String(el.id || "").toLowerCase();
    if (id.includes("zip") || id.includes("project") || id.includes("upload")) return true;
    const accept = String(el.accept || "").toLowerCase();
    if (accept === ".zip") return true;
    return false;
  }

  function formatRejectedSummary(reasons) {
    if (!reasons.length) return "";
    if (reasons.length === 1) return reasons[0];
    return `${reasons[0]} (и ещё ${reasons.length - 1} файл(ов) отклонено)`;
  }

  function initComposerAttachmentGuard() {
    if (!Array.isArray(window.__vtmActiveUploads)) {
      window.__vtmActiveUploads = [];
    }

    if (!window.__vtm_xhr_upload_timeout_hooked && typeof XMLHttpRequest === "function") {
      window.__vtm_xhr_upload_timeout_hooked = true;
      const origOpen = XMLHttpRequest.prototype.open;
      const origSend = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function(method, url, ...rest) {
        try {
          this.__vtmIsFileUpload =
            String(method || "").toUpperCase() === "POST" &&
            typeof url === "string" &&
            /\/api\/files(?:\?|$|\/)/.test(url);
        } catch (_) {
          this.__vtmIsFileUpload = false;
        }
        return origOpen.call(this, method, url, ...rest);
      };
      XMLHttpRequest.prototype.send = function(body) {
        if (this.__vtmIsFileUpload) {
          try {
            if (!this.timeout || this.timeout < COMPOSER_UPLOAD_TIMEOUT_MS) {
              this.timeout = COMPOSER_UPLOAD_TIMEOUT_MS;
            }
          } catch (_) {}

          const names = [];
          let totalBytes = 0;
          try {
            if (typeof FormData !== "undefined" && body instanceof FormData) {
              for (const [, val] of body.entries()) {
                if (val && typeof val === "object" && typeof val.size === "number") {
                  names.push(String(val.name || ""));
                  totalBytes += val.size;
                }
              }
            }
          } catch (_) {}

          const tracker = {
            id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            names,
            total: totalBytes,
            loaded: 0,
            pct: 0,
            speedBps: 0,
            etaSec: null,
            startedAt: Date.now(),
            samples: [{ t: Date.now(), b: 0 }],
            saving: false,
          };
          window.__vtmActiveUploads.push(tracker);

          const removeTracker = () => {
            const list = window.__vtmActiveUploads || [];
            const idx = list.indexOf(tracker);
            if (idx !== -1) list.splice(idx, 1);
            setTimeout(() => { try { syncUploadChipProgressUI(); } catch (_) {} }, 100);
          };

          try {
            if (this.upload && typeof this.upload.addEventListener === "function") {
              this.upload.addEventListener("progress", (ev) => {
                const total = ev.lengthComputable && ev.total > 0 ? ev.total : tracker.total;
                updateRollingSpeed(tracker, ev.loaded || 0, total);
                try { syncUploadChipProgressUI(); } catch (_) {}
              });
            }
            this.addEventListener("load", removeTracker);
            this.addEventListener("error", removeTracker);
            this.addEventListener("abort", removeTracker);
            this.addEventListener("timeout", removeTracker);
          } catch (_) {}

          setTimeout(() => { try { syncUploadChipProgressUI(); } catch (_) {} }, 80);
        }
        return origSend.call(this, body);
      };
    }

    if (window.__vtm_attach_guard_bound) return;
    window.__vtm_attach_guard_bound = true;

    document.addEventListener("change", (e) => {
      const target = e.target;
      if (!target || target.tagName !== "INPUT" || target.type !== "file") return;
      if (isZipProjectUploadTarget(target)) return;

      const files = Array.from(target.files || []);
      if (!files.length) return;

      const valid = [];
      const reasons = [];
      for (const f of files) {
        const reason = getInvalidFileReason(f);
        if (reason) reasons.push(reason);
        else valid.push(f);
      }
      if (!reasons.length) return;

      showToast(formatRejectedSummary(reasons), "error", 6500);

      if (valid.length === 0) {
        e.preventDefault();
        e.stopImmediatePropagation();
        try { target.value = ""; } catch(_) {}
        return;
      }

      try {
        const dt = new DataTransfer();
        for (const vf of valid) dt.items.add(vf);
        target.files = dt.files;
      } catch(_) {
        e.preventDefault();
        e.stopImmediatePropagation();
        try { target.value = ""; } catch(__) {}
      }
    }, true);

    document.addEventListener("drop", (e) => {
      const target = e.target;
      if (target && target.closest && target.closest("aside, #vf-zip-dropzone, [id*='upload']")) return;
      const dt = e.dataTransfer;
      if (!dt) return;

      const reasons = [];
      const items = dt.items ? Array.from(dt.items) : [];
      let dirCount = 0;
      for (const item of items) {
        if (item.kind !== "file") continue;
        try {
          const entry = item.webkitGetAsEntry && item.webkitGetAsEntry();
          if (entry && entry.isDirectory) {
            dirCount++;
            reasons.push(`«${entry.name || "Папка"}» — это папка/пакет. Браузер не умеет отправлять директории: сожмите нужные файлы в .zip (до ${MAX_COMPOSER_FILE_MB} МБ).`);
          }
        } catch(_) {}
      }

      const files = Array.from(dt.files || []);
      if (!files.length && !dirCount) return;

      const valid = [];
      for (const f of files) {
        if (dirCount && MACOS_BUNDLE_RE.test(String(f.name || ""))) continue;
        const reason = getInvalidFileReason(f);
        if (reason) reasons.push(reason);
        else valid.push(f);
      }

      if (!reasons.length) return;
      if (dirCount > 0 || valid.length === 0) {
        e.preventDefault();
        e.stopImmediatePropagation();
        showToast(formatRejectedSummary(reasons), "error", 6500);
      }
    }, true);
  }

  function updateAttachButtonTooltip() {
    const btns = document.querySelectorAll('button[title*="Прикрепить"], button[title*="Attach"]');
    btns.forEach((btn) => {
      if (btn.closest && btn.closest("aside")) return;
      if (btn.dataset.vtmAttachTip === "1") return;
      const base = btn.getAttribute("title") || "";
      if (base && !base.includes(`${MAX_COMPOSER_FILE_MB} МБ`)) {
        btn.setAttribute("title", `${base} (до ${MAX_COMPOSER_FILE_MB} МБ, только файлы — не папки и не .app)`);
      }
      btn.dataset.vtmAttachTip = "1";
    });
  }

  // =========================================================================
  // PROJECT RESUMABLE FILE UPLOAD & RSYNC MODAL
  // =========================================================================
  function insertPathIntoComposer(fullPath) {
    const ta = document.querySelector("textarea");
    if (!ta) {
      try { navigator.clipboard.writeText(fullPath); } catch (_) {}
      showToast("Путь скопирован в буфер (чат не открыт)", "success");
      return;
    }
    const cur = ta.value || "";
    const sep = cur && !/\s$/.test(cur) ? "\n" : "";
    const next = cur + sep + fullPath;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
    setter.call(ta, next);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    ta.focus();
    showToast("Путь вставлен в поле чата", "success");
  }

  function escapeAttr(s) {
    return String(s || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function openProjectFileUploadModal(initialProject = "") {
    const old = document.getElementById("vtm-project-upload-modal");
    if (old) old.remove();

    const isDark = document.documentElement.classList.contains("dark") || document.body.classList.contains("dark");
    const bg = isDark ? "#18181b" : "#ffffff";
    const cardBg = isDark ? "#202024" : "#f4f4f5";
    const border = isDark ? "#2f2f35" : "#e4e4e7";
    const fg = isDark ? "#f4f4f5" : "#18181b";
    const muted = isDark ? "#a1a1aa" : "#71717a";

    const overlay = document.createElement("div");
    overlay.id = "vtm-project-upload-modal";
    overlay.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,0.68);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;z-index:999999;padding:16px;";

    overlay.innerHTML = `
      <div style="width:100%;max-width:560px;background:${bg};color:${fg};border:1px solid ${border};border-radius:12px;box-shadow:0 24px 60px rgba(0,0,0,0.5);overflow:hidden;font-family:inherit;">
        <div style="display:flex;align-items:center;justify-content:space-between;padding:14px 18px;border-bottom:1px solid ${border};">
          <div style="font-size:15px;font-weight:700;">Загрузить файл в проект</div>
          <button type="button" id="vtm-pu-close" style="background:none;border:none;color:${muted};font-size:18px;cursor:pointer;padding:2px 6px;">✕</button>
        </div>
        <div style="padding:16px 18px;display:flex;flex-direction:column;gap:12px;">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
            <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:${muted};">
              Проект
              <select id="vtm-pu-project" style="background:${cardBg};color:${fg};border:1px solid ${border};border-radius:7px;padding:7px 9px;font-size:13px;"></select>
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:${muted};">
              Подпапка (необязательно)
              <input id="vtm-pu-subdir" type="text" placeholder="например: apk" style="background:${cardBg};color:${fg};border:1px solid ${border};border-radius:7px;padding:7px 9px;font-size:13px;" />
            </label>
          </div>
          <div style="display:flex;gap:6px;background:${cardBg};padding:4px;border-radius:8px;border:1px solid ${border};">
            <button type="button" id="vtm-pu-tab-browser" style="flex:1;padding:6px 10px;border-radius:6px;border:none;font-size:12.5px;font-weight:600;cursor:pointer;background:#0ea5e9;color:#fff;">Браузер (с докачкой)</button>
            <button type="button" id="vtm-pu-tab-rsync" style="flex:1;padding:6px 10px;border-radius:6px;border:none;font-size:12.5px;font-weight:600;cursor:pointer;background:transparent;color:${muted};">Терминал (rsync)</button>
          </div>

          <div id="vtm-pu-pane-browser" style="display:flex;flex-direction:column;gap:10px;">
            <div id="vtm-pu-drop" style="border:1.5px dashed ${border};border-radius:10px;padding:18px;text-align:center;cursor:pointer;background:${cardBg};">
              <div id="vtm-pu-drop-label" style="font-size:13px;font-weight:500;">Нажмите или перетащите файл (до 2 ГБ, чанки по 2 МБ)</div>
              <div style="font-size:11.5px;color:${muted};margin-top:4px;">Если оборвётся связь — просто выберите тот же файл снова, докачка продолжится с места обрыва</div>
              <input id="vtm-pu-file" type="file" style="display:none;" />
            </div>
            <div id="vtm-pu-resume-note" style="display:none;font-size:12px;color:#0ea5e9;background:rgba(14,165,233,0.1);border:1px solid rgba(14,165,233,0.3);border-radius:7px;padding:7px 10px;"></div>
            <div id="vtm-pu-progress-wrap" style="display:none;flex-direction:column;gap:6px;">
              <div style="display:flex;justify-content:space-between;font-size:12px;font-variant-numeric:tabular-nums;">
                <span id="vtm-pu-status-text">Подготовка…</span>
                <span id="vtm-pu-pct-text" style="font-weight:700;color:#0ea5e9;">0%</span>
              </div>
              <div style="height:7px;background:${border};border-radius:999px;overflow:hidden;">
                <div id="vtm-pu-bar" style="height:100%;width:0%;background:linear-gradient(90deg,#0ea5e9,#10b981);transition:width 0.15s linear;"></div>
              </div>
              <div id="vtm-pu-meta" style="font-size:11.5px;color:${muted};font-variant-numeric:tabular-nums;"></div>
            </div>
            <div id="vtm-pu-done-box" style="display:none;flex-direction:column;gap:8px;background:rgba(16,185,129,0.1);border:1px solid rgba(16,185,129,0.35);border-radius:8px;padding:10px 12px;">
              <div style="font-size:12.5px;font-weight:700;color:#10b981;">Файл загружен в проект</div>
              <code id="vtm-pu-done-path" style="font-size:11.5px;word-break:break-all;background:${cardBg};padding:6px 8px;border-radius:6px;border:1px solid ${border};"></code>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" id="vtm-pu-copy-path" style="padding:6px 12px;border-radius:6px;border:1px solid ${border};background:${bg};color:${fg};font-size:12px;font-weight:600;cursor:pointer;">Скопировать путь</button>
                <button type="button" id="vtm-pu-insert-path" style="padding:6px 12px;border-radius:6px;border:none;background:#10b981;color:#fff;font-size:12px;font-weight:600;cursor:pointer;">Вставить путь в чат</button>
              </div>
            </div>
            <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;">
              <button type="button" id="vtm-pu-cancel" style="display:none;padding:7px 12px;border-radius:7px;border:1px solid rgba(239,68,68,0.45);background:transparent;color:#ef4444;font-size:12.5px;font-weight:600;cursor:pointer;">Отменить и удалить часть</button>
              <button type="button" id="vtm-pu-pause" style="display:none;padding:7px 12px;border-radius:7px;border:1px solid ${border};background:${cardBg};color:${fg};font-size:12.5px;font-weight:600;cursor:pointer;">Пауза</button>
              <button type="button" id="vtm-pu-start" disabled style="padding:7px 16px;border-radius:7px;border:none;background:#0ea5e9;color:#fff;font-size:12.5px;font-weight:600;cursor:pointer;opacity:0.55;">Загрузить</button>
            </div>
          </div>

          <div id="vtm-pu-pane-rsync" style="display:none;flex-direction:column;gap:10px;">
            <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:${muted};">
              Путь к файлу на вашем компьютере
              <input id="vtm-pu-local-path" type="text" value="~/Downloads/file.apk" style="background:${cardBg};color:${fg};border:1px solid ${border};border-radius:7px;padding:7px 9px;font-size:12.5px;font-family:ui-monospace,monospace;" />
            </label>
            <div style="display:flex;gap:6px;flex-wrap:wrap;" id="vtm-pu-host-pills">
              <button type="button" data-host="alias" style="padding:4px 10px;border-radius:999px;border:1px solid #0ea5e9;background:rgba(14,165,233,0.15);color:#0ea5e9;font-size:11.5px;font-weight:600;cursor:pointer;">svodkapress-vps</button>
              <button type="button" data-host="directUser" style="padding:4px 10px;border-radius:999px;border:1px solid ${border};background:transparent;color:${muted};font-size:11.5px;font-weight:600;cursor:pointer;">vibecodetm@144.31.141.17</button>
              <button type="button" data-host="directRoot" style="padding:4px 10px;border-radius:999px;border:1px solid ${border};background:transparent;color:${muted};font-size:11.5px;font-weight:600;cursor:pointer;">root@144.31.141.17</button>
            </div>
            <pre id="vtm-pu-rsync-cmd" style="margin:0;padding:10px 12px;border-radius:8px;background:${cardBg};border:1px solid ${border};font-size:11.5px;font-family:ui-monospace,monospace;white-space:pre-wrap;word-break:break-all;color:${fg};">Загрузка…</pre>
            <div style="font-size:11.5px;color:${muted};">Флаги <code>--partial --append-verify</code> докачивают файл с места обрыва и сверяют контрольную сумму при повторном запуске команды.</div>
            <div style="display:flex;justify-content:flex-end;">
              <button type="button" id="vtm-pu-copy-rsync" style="padding:7px 16px;border-radius:7px;border:none;background:#0ea5e9;color:#fff;font-size:12.5px;font-weight:600;cursor:pointer;">Скопировать команду</button>
            </div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const selProject = overlay.querySelector("#vtm-pu-project");
    const inpSubdir = overlay.querySelector("#vtm-pu-subdir");
    const tabBrowser = overlay.querySelector("#vtm-pu-tab-browser");
    const tabRsync = overlay.querySelector("#vtm-pu-tab-rsync");
    const paneBrowser = overlay.querySelector("#vtm-pu-pane-browser");
    const paneRsync = overlay.querySelector("#vtm-pu-pane-rsync");
    const dropEl = overlay.querySelector("#vtm-pu-drop");
    const dropLabel = overlay.querySelector("#vtm-pu-drop-label");
    const fileInput = overlay.querySelector("#vtm-pu-file");
    const resumeNote = overlay.querySelector("#vtm-pu-resume-note");
    const progWrap = overlay.querySelector("#vtm-pu-progress-wrap");
    const statusText = overlay.querySelector("#vtm-pu-status-text");
    const pctText = overlay.querySelector("#vtm-pu-pct-text");
    const barEl = overlay.querySelector("#vtm-pu-bar");
    const metaEl = overlay.querySelector("#vtm-pu-meta");
    const doneBox = overlay.querySelector("#vtm-pu-done-box");
    const donePath = overlay.querySelector("#vtm-pu-done-path");
    const btnStart = overlay.querySelector("#vtm-pu-start");
    const btnPause = overlay.querySelector("#vtm-pu-pause");
    const btnCancel = overlay.querySelector("#vtm-pu-cancel");
    const inpLocalPath = overlay.querySelector("#vtm-pu-local-path");
    const rsyncCmdEl = overlay.querySelector("#vtm-pu-rsync-cmd");

    let selectedFile = null;
    let uploadMeta = null;
    let activeXhr = null;
    let paused = false;
    let cancelled = false;
    let uploading = false;
    let hostKey = "alias";
    let rsyncInfo = null;
    let completedFullPath = "";

    const closeModal = () => {
      paused = true;
      if (activeXhr) { try { activeXhr.abort(); } catch (_) {} }
      overlay.remove();
    };
    overlay.querySelector("#vtm-pu-close").onclick = closeModal;
    overlay.addEventListener("click", (e) => { if (e.target === overlay && !uploading) closeModal(); });

    const setTab = (tab) => {
      const isB = tab === "browser";
      paneBrowser.style.display = isB ? "flex" : "none";
      paneRsync.style.display = isB ? "none" : "flex";
      tabBrowser.style.background = isB ? "#0ea5e9" : "transparent";
      tabBrowser.style.color = isB ? "#fff" : muted;
      tabRsync.style.background = !isB ? "#0ea5e9" : "transparent";
      tabRsync.style.color = !isB ? "#fff" : muted;
      if (!isB) refreshRsyncInfo();
    };
    tabBrowser.onclick = () => setTab("browser");
    tabRsync.onclick = () => setTab("rsync");

    const renderRsyncCmd = () => {
      if (!rsyncInfo || !rsyncInfo.commands) {
        rsyncCmdEl.textContent = "Выберите проект…";
        return;
      }
      const lp = (inpLocalPath.value || "~/Downloads/file.apk").trim() || "~/Downloads/file.apk";
      const tmpl = rsyncInfo.commands[hostKey] || rsyncInfo.commands.alias;
      rsyncCmdEl.textContent = tmpl.replace("<LOCAL_PATH>", lp);
    };

    const refreshRsyncInfo = async () => {
      const proj = selProject.value;
      if (!proj) return;
      const sub = (inpSubdir.value || "").trim();
      try {
        const res = await fetch(`/api/projects/files/rsync-info?project=${encodeURIComponent(proj)}&subdir=${encodeURIComponent(sub)}`);
        const data = await res.json();
        if (data.ok) {
          rsyncInfo = data;
          renderRsyncCmd();
        } else {
          rsyncCmdEl.textContent = "Ошибка: " + (data.error || "unknown");
        }
      } catch (e) {
        rsyncCmdEl.textContent = "Ошибка сети: " + e.message;
      }
    };

    overlay.querySelectorAll("#vtm-pu-host-pills button").forEach((pill) => {
      pill.onclick = () => {
        hostKey = pill.dataset.host;
        overlay.querySelectorAll("#vtm-pu-host-pills button").forEach((p) => {
          const active = p === pill;
          p.style.borderColor = active ? "#0ea5e9" : border;
          p.style.background = active ? "rgba(14,165,233,0.15)" : "transparent";
          p.style.color = active ? "#0ea5e9" : muted;
        });
        renderRsyncCmd();
      };
    });
    inpLocalPath.oninput = renderRsyncCmd;
    overlay.querySelector("#vtm-pu-copy-rsync").onclick = () => {
      navigator.clipboard.writeText(rsyncCmdEl.textContent || "").then(() => {
        showToast("Команда rsync скопирована", "success");
      }).catch(() => {});
    };

    const previewInit = async () => {
      resumeNote.style.display = "none";
      doneBox.style.display = "none";
      uploadMeta = null;
      if (!selectedFile || !selProject.value) {
        btnStart.disabled = true;
        btnStart.style.opacity = "0.55";
        return;
      }
      try {
        const res = await fetch("/api/projects/files/init", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            project: selProject.value,
            subdir: (inpSubdir.value || "").trim(),
            filename: selectedFile.name,
            size: selectedFile.size,
            lastModified: selectedFile.lastModified || 0,
          }),
        });
        const data = await res.json();
        if (!data.ok) {
          resumeNote.style.display = "block";
          resumeNote.textContent = "Ошибка: " + (data.error || "не удалось подготовить загрузку");
          btnStart.disabled = true;
          btnStart.style.opacity = "0.55";
          return;
        }
        uploadMeta = data;
        btnStart.disabled = false;
        btnStart.style.opacity = "1";
        if (data.resumed && data.offset > 0) {
          resumeNote.style.display = "block";
          resumeNote.textContent = `Найдена недокачанная часть: ${formatFileSizeMb(data.offset)} / ${formatFileSizeMb(data.totalSize)} МБ — продолжим с места обрыва.`;
          btnStart.textContent = "Продолжить";
        } else {
          btnStart.textContent = "Загрузить";
        }
      } catch (e) {
        resumeNote.style.display = "block";
        resumeNote.textContent = "Ошибка сети: " + e.message;
      }
    };

    const handlePickFile = (file) => {
      if (!file) return;
      selectedFile = file;
      dropLabel.textContent = `${file.name} (${formatFileSizeMb(file.size)} МБ)`;
      inpLocalPath.value = `~/Downloads/${file.name}`;
      previewInit();
    };

    dropEl.onclick = () => fileInput.click();
    fileInput.onchange = () => { if (fileInput.files && fileInput.files[0]) handlePickFile(fileInput.files[0]); };
    dropEl.ondragover = (e) => { e.preventDefault(); dropEl.style.borderColor = "#0ea5e9"; };
    dropEl.ondragleave = () => { dropEl.style.borderColor = border; };
    dropEl.ondrop = (e) => {
      e.preventDefault();
      dropEl.style.borderColor = border;
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
        handlePickFile(e.dataTransfer.files[0]);
      }
    };

    selProject.onchange = () => { refreshRsyncInfo(); previewInit(); };
    inpSubdir.onchange = () => { refreshRsyncInfo(); previewInit(); };

    const sendChunkXhr = (uploadId, offset, blob, onProgress) => new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      activeXhr = xhr;
      xhr.open("POST", `/api/projects/files/chunk?uploadId=${encodeURIComponent(uploadId)}&offset=${offset}`, true);
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      xhr.timeout = 5 * 60 * 1000;
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && onProgress) onProgress(ev.loaded);
      };
      xhr.onload = () => {
        activeXhr = null;
        let json = null;
        try { json = JSON.parse(xhr.responseText || "{}"); } catch (_) {}
        resolve({ status: xhr.status, json });
      };
      xhr.onerror = () => { activeXhr = null; reject(new Error("Ошибка сети")); };
      xhr.ontimeout = () => { activeXhr = null; reject(new Error("Таймаут чанка")); };
      xhr.onabort = () => { activeXhr = null; const e = new Error("ABORTED"); e.aborted = true; reject(e); };
      xhr.send(blob);
    });

    const runUploadLoop = async () => {
      if (!selectedFile) return;
      if (!uploadMeta) await previewInit();
      if (!uploadMeta) return;

      paused = false;
      cancelled = false;
      uploading = true;
      btnStart.style.display = "none";
      btnPause.style.display = "inline-flex";
      btnPause.textContent = "Пауза";
      btnCancel.style.display = "inline-flex";
      progWrap.style.display = "flex";
      doneBox.style.display = "none";

      let offset = uploadMeta.offset || 0;
      const total = selectedFile.size;
      const chunkSize = uploadMeta.chunkSize || 2 * 1024 * 1024;
      const totalChunks = Math.ceil(total / chunkSize);
      const speedTracker = { startedAt: Date.now(), samples: [{ t: Date.now(), b: offset }], loaded: offset, total };
      let retries = 0;

      const paintProgress = (loadedNow, textOverride) => {
        updateRollingSpeed(speedTracker, loadedNow, total);
        const pct = Math.min(100, (loadedNow / total) * 100);
        const chunkIdx = Math.min(totalChunks, Math.floor(loadedNow / chunkSize) + 1);
        pctText.textContent = `${Math.round(pct)}%`;
        barEl.style.width = `${pct}%`;
        statusText.textContent = textOverride || `Чанк ${chunkIdx} / ${totalChunks}`;
        const eta = speedTracker.etaSec ? formatEtaHuman(speedTracker.etaSec) : "";
        metaEl.textContent = [
          `${formatFileSizeMb(loadedNow)} / ${formatFileSizeMb(total)} МБ`,
          speedTracker.speedBps > 0 ? formatSpeedHuman(speedTracker.speedBps) : "",
          eta,
        ].filter(Boolean).join(" · ");
      };

      while (offset < total && !paused && !cancelled) {
        const end = Math.min(total, offset + chunkSize);
        const blob = selectedFile.slice(offset, end);
        try {
          const resp = await sendChunkXhr(uploadMeta.uploadId, offset, blob, (chunkLoaded) => {
            paintProgress(offset + chunkLoaded);
          });
          if (resp.status === 200 && resp.json && resp.json.ok) {
            offset = resp.json.offset;
            uploadMeta.offset = offset;
            retries = 0;
            paintProgress(offset);
          } else if (resp.status === 409 && resp.json && Number.isInteger(resp.json.expectedOffset)) {
            offset = resp.json.expectedOffset;
            uploadMeta.offset = offset;
            retries = 0;
            paintProgress(offset, "Синхронизация позиции…");
          } else {
            throw new Error((resp.json && resp.json.error) || `HTTP ${resp.status}`);
          }
        } catch (err) {
          if (err && err.aborted) break;
          retries++;
          if (retries > 10) {
            statusText.textContent = `Остановлено после 10 повторов: ${err.message}. Можно нажать «Продолжить».`;
            paused = true;
            break;
          }
          const delayMs = Math.min(10000, retries * 1000);
          statusText.textContent = `Сбой (${err.message}), повтор #${retries} через ${Math.round(delayMs / 1000)}с…`;
          await new Promise((r) => setTimeout(r, delayMs));
        }
      }

      uploading = false;
      if (cancelled) {
        progWrap.style.display = "none";
        btnStart.style.display = "inline-flex";
        btnStart.textContent = "Загрузить";
        btnPause.style.display = "none";
        btnCancel.style.display = "none";
        return;
      }
      if (paused) {
        btnStart.style.display = "inline-flex";
        btnStart.textContent = "Продолжить";
        btnPause.style.display = "none";
        if (offset < total) statusText.textContent = `Пауза на ${formatFileSizeMb(offset)} / ${formatFileSizeMb(total)} МБ`;
        return;
      }

      statusText.textContent = "Финализация файла…";
      try {
        const res = await fetch("/api/projects/files/complete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ uploadId: uploadMeta.uploadId }),
        });
        const data = await res.json();
        if (!data.ok) throw new Error(data.error || "Ошибка финализации");
        completedFullPath = data.fullPath;
        donePath.textContent = data.fullPath;
        doneBox.style.display = "flex";
        statusText.textContent = "Готово";
        pctText.textContent = "100%";
        barEl.style.width = "100%";
        btnPause.style.display = "none";
        btnCancel.style.display = "none";
        btnStart.style.display = "inline-flex";
        btnStart.textContent = "Загрузить ещё";
        uploadMeta = null;
        showToast(`Файл сохранён: ${data.relPath}`, "success");
      } catch (e) {
        statusText.textContent = "Ошибка: " + e.message;
        btnStart.style.display = "inline-flex";
        btnStart.textContent = "Повторить";
        btnPause.style.display = "none";
      }
    };

    btnStart.onclick = runUploadLoop;
    btnPause.onclick = () => {
      paused = true;
      if (activeXhr) { try { activeXhr.abort(); } catch (_) {} }
    };
    btnCancel.onclick = async () => {
      cancelled = true;
      paused = true;
      if (activeXhr) { try { activeXhr.abort(); } catch (_) {} }
      if (uploadMeta && uploadMeta.uploadId) {
        try {
          await fetch("/api/projects/files/cancel", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ uploadId: uploadMeta.uploadId }),
          });
        } catch (_) {}
      }
      uploadMeta = null;
      resumeNote.style.display = "none";
      showToast("Загрузка отменена, временная часть удалена", "success");
    };

    overlay.querySelector("#vtm-pu-copy-path").onclick = () => {
      navigator.clipboard.writeText(completedFullPath).then(() => showToast("Путь скопирован", "success")).catch(() => {});
    };
    overlay.querySelector("#vtm-pu-insert-path").onclick = () => {
      insertPathIntoComposer(completedFullPath);
      closeModal();
    };

    fetch("/api/projects/list")
      .then((r) => r.json())
      .then((res) => {
        const list = (res && res.projects) || [];
        selProject.innerHTML = list.map((p) => `<option value="${escapeAttr(p.name)}">${escapeAttr(p.name)}</option>`).join("");
        if (initialProject) {
          const hit = list.find((p) => p.name.toLowerCase() === String(initialProject).toLowerCase());
          if (hit) selProject.value = hit.name;
        }
        refreshRsyncInfo();
      })
      .catch(() => {
        selProject.innerHTML = initialProject ? `<option value="${escapeAttr(initialProject)}">${escapeAttr(initialProject)}</option>` : "";
      });
  }

  function hookProjectFileUploadEntries() {
    // 1. Wrap window.openProjectMenu once available to inject "Загрузить файл (докачка / rsync)"
    if (typeof window.openProjectMenu === "function" && !window.openProjectMenu.__vtmUploadWrapped) {
      const origMenu = window.openProjectMenu;
      const wrapped = function(anchorEl, projectName, projectDir) {
        const out = origMenu.call(this, anchorEl, projectName, projectDir);
        setTimeout(() => {
          const menu = document.getElementById("vtm-project-actions-dropdown");
          if (!menu || menu.querySelector("#vtm-menu-item-upload-file")) return;
          let folder = "";
          if (projectDir && typeof projectDir === "string") {
            folder = projectDir.trim().replace(/\/+$/, "").split("/").filter(Boolean).pop() || "";
          }
          if (!folder && projectName) folder = String(projectName).trim();

          const isDark = document.documentElement.classList.contains("dark") || document.body.classList.contains("dark");
          const item = document.createElement("button");
          item.id = "vtm-menu-item-upload-file";
          item.type = "button";
          item.style.cssText = `display:flex;align-items:center;gap:8px;width:100%;text-align:left;padding:6px 8px;border-radius:6px;border:none;background:transparent;color:${isDark ? "#e4e4e7" : "#3f3f46"};font-size:12.5px;font-weight:500;cursor:pointer;transition:all 0.12s;`;
          item.onmouseover = () => {
            item.style.background = isDark ? "#27272a" : "#f4f4f5";
            item.style.color = isDark ? "#ffffff" : "#09090b";
          };
          item.onmouseout = () => {
            item.style.background = "transparent";
            item.style.color = isDark ? "#e4e4e7" : "#3f3f46";
          };
          item.innerHTML = `<span style="font-size:13px;width:16px;text-align:center;">⬆️</span><span style="flex:1;">Загрузить файл (докачка / rsync)</span>`;
          item.onclick = (ev) => {
            ev.stopPropagation();
            menu.remove();
            document.querySelectorAll(".vtm-project-menu-btn.active").forEach((b) => b.classList.remove("active"));
            openProjectFileUploadModal(folder);
          };
          const header = menu.firstElementChild;
          if (header) header.insertAdjacentElement("afterend", item);
          else menu.prepend(item);
        }, 0);
        return out;
      };
      wrapped.__vtmUploadWrapped = true;
      window.openProjectMenu = wrapped;
    }

    // 2. Sidebar dock button right after #vtm-sidebar-upload-btn (desktop only)
    const existingBtn = document.getElementById("vtm-sidebar-project-upload-btn");
    if (window.innerWidth <= 1024) {
      if (existingBtn) existingBtn.remove();
      return;
    }
    const zipBtn = document.getElementById("vtm-sidebar-upload-btn");
    if (zipBtn && !existingBtn) {
      const btn = document.createElement("button");
      btn.id = "vtm-sidebar-project-upload-btn";
      btn.type = "button";
      btn.className = "vtm-dock-btn";
      btn.title = "Загрузить файл в проект с докачкой (чанки / rsync)";
      btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;color:#10b981;"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Загрузить файл</span>`;
      btn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        openProjectFileUploadModal("");
      };
      zipBtn.insertAdjacentElement("afterend", btn);
    }
  }

  // =========================================================================
  // EXPOSE ON WINDOW
  // =========================================================================
  window.openQueueEditModal = openQueueEditModal;
  window.openSessionRenameModal = openSessionRenameModal;
  window.openProjectFileUploadModal = openProjectFileUploadModal;
  window.showVibeToast = showToast;
  window.setUiZoom = setUiZoom;
  window.stepZoom = stepZoom;
  window.refreshAgyAlerts = refreshAgyAlerts;

  // =========================================================================
  // OBSERVER & LIFECYCLE
  // =========================================================================

  // =========================================================================
  // PASSIVE ANTI-LAZINESS STUB DETECTOR (HIGH-PRECISION, POST-STREAM ONLY)
  // =========================================================================
  const LAZY_STUB_RES = [
    /\/\/\s*(?:\.\.\.|…)\s*(?:existing|rest of|unchanged|same as|remaining|more code|остальной код|код без изменений|далее аналогично|остальная часть)/i,
    /\/\*\s*(?:\.\.\.|…)\s*(?:existing|rest of|unchanged|остальной код|без изменений)/i,
    /#\s*(?:\.\.\.|…)\s*(?:existing|rest of|unchanged|остальной код|без изменений)/i,
    /(?:\/\/|#)\s*TODO\s*:\s*(?:implement|add logic|fill in|complete this|реализовать|дописать|добавить логику)/i,
    /\bpass\s*#\s*TODO\b/i,
  ];

  function scanCodeBlocksForLazyStubs() {
    const now = Date.now();
    const blocks = document.querySelectorAll("pre");
    for (const pre of blocks) {
      if (pre.dataset.vtmStubChecked === "1") continue;
      if (pre.closest("aside, #vtm-project-upload-modal, #vtm-settings-gemini-panel, #vtm-upload-zip-modal")) continue;
      const text = pre.textContent || "";
      const len = text.length;
      if (len < 40 || len > 120000) continue;

      if (pre.dataset.vtmStubLen !== String(len)) {
        pre.dataset.vtmStubLen = String(len);
        pre.dataset.vtmStubTs = String(now);
        continue;
      }
      const stableMs = now - Number(pre.dataset.vtmStubTs || now);
      if (stableMs < 2000) continue;

      pre.dataset.vtmStubChecked = "1";
      let hit = "";
      for (const re of LAZY_STUB_RES) {
        const m = text.match(re);
        if (m && m[0]) {
          hit = m[0].trim().slice(0, 64);
          break;
        }
      }
      if (!hit) continue;
      if (pre.nextElementSibling && pre.nextElementSibling.classList.contains("vtm-lazy-stub-banner")) continue;

      const banner = document.createElement("div");
      banner.className = "vtm-lazy-stub-banner";
      const label = document.createElement("span");
      label.textContent = `Найдена заглушка в коде: «${hit}»`;
      const actions = document.createElement("span");
      actions.style.cssText = "display:inline-flex;align-items:center;gap:6px;";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "vtm-lazy-stub-btn";
      btn.textContent = "Дописать без заглушек";
      btn.onclick = () => {
        insertPathIntoComposer("Допиши код полностью без заглушек («TODO» / «остальной код без изменений» / сокращений) — выдай полный рабочий вариант.");
      };
      const dismiss = document.createElement("button");
      dismiss.type = "button";
      dismiss.style.cssText = "background:none;border:none;color:inherit;cursor:pointer;font-size:13px;padding:0 3px;opacity:0.75;";
      dismiss.textContent = "✕";
      dismiss.onclick = () => banner.remove();
      actions.appendChild(btn);
      actions.appendChild(dismiss);
      banner.appendChild(label);
      banner.appendChild(actions);
      pre.insertAdjacentElement("afterend", banner);
    }
  }

  function runEnhancements() {
    try { injectEnhancementStyles(); } catch(e) {}
    try { initGestureZoomEngine(); } catch(e) {}
    try { initComposerAttachmentGuard(); } catch(e) {}
    try { syncUploadChipProgressUI(); } catch(e) {}
    try { updateAttachButtonTooltip(); } catch(e) {}
    try { hookProjectFileUploadEntries(); } catch(e) {}
    try { scanCodeBlocksForLazyStubs(); } catch(e) {}
    try { hookQueueItems(); } catch(e) {}
    try { hookSessionRenaming(); } catch(e) {}
    try { refactorProjectBlock(); } catch(e) {}
    try { hookNewSessionGitAndSubmit(); } catch(e) {}
    try { scrubGhostDom(); } catch(e) {}
    try { initCloudBrowserSync(); } catch(e) {}
    try { injectSettingsGeminiPoolTab(); } catch(e) {}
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
